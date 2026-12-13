import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import {
  CreateOutreachDraftRequest,
  OutreachDetail,
  UpdateOutreachDraftRequest,
} from '@goodparty_org/contracts'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { isSerializationError } from '@/prisma/util/prismaErrors.util'
import { VoterFileFilterService } from '@/voters/services/voterFileFilter.service'
import { OutreachCreditsService } from '@/outreachCredits/services/outreachCredits.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { serializeError } from 'serialize-error'
import { ASSET_DOMAIN } from '@/shared/util/appEnvironment.util'
import {
  Campaign,
  ElectedOffice,
  Outreach,
  OutreachEmail,
  OutreachRobocall,
  OutreachStatus,
  OutreachType,
  Prisma,
  RobocallSettleState,
} from '../../generated/prisma'
import { OutreachSocialService } from './outreachSocial.service'
import { RobocallComplianceResultService } from './robocallComplianceResult.service'
import { requireBoundPassingCompliance } from '../util/robocallComplianceGate.util'
import {
  proposalHolderRefusal,
  UNBOOKED_STATUSES,
  UNSENT_PROPOSAL_STATUSES,
} from '../util/createUnderProposalKey.util'
import { resolveProposalLink } from '@/priorities/util/proposalLink.util'
import {
  isManagedInviteDraftState,
  MANAGED_INVITE_DRAFT_STATE,
  managedInviteDraftWhere,
} from '../util/managedInviteDraft.util'

class DraftAlreadyConverted extends Error {}

export type DraftRowWithRobocall = Outreach & {
  robocall: OutreachRobocall | null
  email?: Pick<OutreachEmail, 'imageUrl'> | null
}

const DRAFT_OUTREACH_TYPES: Record<
  CreateOutreachDraftRequest['outreachType'],
  OutreachType
> = {
  p2p: OutreachType.p2p,
  text: OutreachType.text,
  robocall: OutreachType.robocall,
  socialMedia: OutreachType.socialMedia,
  nativePhoneBanking: OutreachType.nativePhoneBanking,
  nativeDoorKnocking: OutreachType.nativeDoorKnocking,
  poll: OutreachType.poll,
}

export type FlowDraftType =
  | 'socialMedia'
  | 'nativePhoneBanking'
  | 'nativeDoorKnocking'
  | 'poll'

export const isFlowDraftType = (
  outreachType: CreateOutreachDraftRequest['outreachType'],
): outreachType is FlowDraftType =>
  outreachType === 'socialMedia' ||
  outreachType === 'nativePhoneBanking' ||
  outreachType === 'nativeDoorKnocking' ||
  outreachType === 'poll'

// Who a social, phone banking or door knocking draft belongs to. A Win draft is the
// campaign's; a Serve draft is the elected official's org, pinned to
// campaignId null so it never lands in (or reads) a Win campaign's history.
export type DraftOwner =
  | { kind: 'win'; campaign: Campaign }
  | { kind: 'serve'; organizationSlug: string }

const ownerScope = (
  owner: DraftOwner,
): { campaignId: number } | { organizationSlug: string; campaignId: null } =>
  owner.kind === 'win'
    ? { campaignId: owner.campaign.id }
    : { organizationSlug: owner.organizationSlug, campaignId: null }

type P2pDraftFields = {
  name: string
  script: string | undefined
  message: string | undefined
  imageUrl: string
  // Always set: the request schema requires a list on a texting draft.
  voterFileFilterId: number | undefined
  trackerTaskId: string | undefined
  plannedSendAt: Date | undefined
  plannedRecipientCount: number | undefined
}

// A free campaign keeps one draft per channel, so the wizard resumes it rather
// than stacking half-built sends. A paid one saves a draft for every send it
// builds ahead of time.
const capsDrafts = (campaign: Campaign): boolean => !campaign.isPro

const draftNoLongerDraft = (): ConflictException =>
  new ConflictException('This draft is already being sent')

const draftConflict = (existingId: number): ConflictException =>
  new ConflictException({ message: 'A draft already exists', existingId })

// Null for a URL this route did not write: the expiry job calls the teardown
// on every draft row, including legacy ones whose image lives elsewhere, and
// a blind `replace` would hand S3 a whole URL as an object key.
const keyFromAssetUrl = (imageUrl: string): string | null => {
  const prefix = `https://${ASSET_DOMAIN}/`
  return imageUrl.startsWith(prefix) ? imageUrl.slice(prefix.length) : null
}

// A draft holds what the candidate built and nothing the send needs: no date,
// no phone list, no Peerly identity, no billing. Those are derived at resume,
// when the row is converted in place.
@Injectable()
export class OutreachDraftService extends createPrismaBase(MODELS.Outreach) {
  constructor(
    private readonly s3: S3Service,
    private readonly complianceResults: RobocallComplianceResultService,
    private readonly socialService: OutreachSocialService,
    private readonly voterFileFilters: VoterFileFilterService,
    private readonly credits: OutreachCreditsService,
  ) {
    super()
    const bucket = process.env.ROBOCALL_AUDIO_BUCKET
    if (!bucket) throw new Error('ROBOCALL_AUDIO_BUCKET is not configured')
    this.audioBucket = bucket
  }

  private readonly audioBucket: string

  // The campaign's own slot: a draft written from a chat card holds a
  // proposal key and has its slot under that key, so it never counts here.
  findActiveDraft(
    campaignId: number,
    outreachType: OutreachType,
  ): Promise<Outreach | null> {
    return this.findFirst({
      where: {
        campaignId,
        outreachType,
        status: OutreachStatus.draft,
        proposalKey: null,
      },
    })
  }

  // The cheap rejections, run BEFORE the controller uploads the p2p image so a
  // capped or unauthorized create never leaves an orphaned S3 object. Not the
  // guarantee — createDraftRow's in-transaction re-check is.
  async preflight(
    campaign: Campaign,
    input: CreateOutreachDraftRequest,
  ): Promise<void> {
    // A keyed draft is resolved by its key inside the write, not capped.
    if (!input.proposalKey && capsDrafts(campaign)) {
      await this.assertNoActiveDraft(
        campaign.id,
        DRAFT_OUTREACH_TYPES[input.outreachType],
      )
    }
    await this.requireOwnFilter(campaign, input.voterFileFilterId)
  }

  // A social, phone banking or door knocking draft: the envelope with its
  // flow in `draftState`, and no satellite, list or turf until it finishes.
  // A Serve official is never capped; a Win campaign is, as its texts are.
  async createFlowDraft(
    owner: DraftOwner,
    flowType: FlowDraftType,
    input: CreateOutreachDraftRequest,
  ): Promise<OutreachDetail> {
    const organizationSlug =
      owner.kind === 'win'
        ? owner.campaign.organizationSlug
        : owner.organizationSlug
    await this.requireOrgFilter(organizationSlug, input.voterFileFilterId)
    const outreachType = DRAFT_OUTREACH_TYPES[flowType]
    const data: Prisma.OutreachUncheckedCreateInput = {
      ...ownerScope(owner),
      organizationSlug,
      outreachType,
      status: OutreachStatus.draft,
      ...this.flowDraftFields(owner, input),
    }
    const id =
      owner.kind === 'win'
        ? (
            await this.createDraftRow(owner.campaign, outreachType, (tx) =>
              tx.outreach.create({ data, select: { id: true } }),
            )
          ).id
        : (await this.model.create({ data, select: { id: true } })).id
    return this.socialService.findDetail(ownerScope(owner), id)
  }

  async updateFlowDraft(
    owner: DraftOwner,
    flowType: FlowDraftType,
    id: number,
    input: UpdateOutreachDraftRequest,
  ): Promise<OutreachDetail> {
    const scope = ownerScope(owner)
    const row = await this.model.findFirst({ where: { id, ...scope } })
    if (!row || row.outreachType !== DRAFT_OUTREACH_TYPES[flowType]) {
      throw new NotFoundException('Draft not found')
    }
    if (row.status !== OutreachStatus.draft) throw draftNoLongerDraft()
    await this.requireOrgFilter(row.organizationSlug, input.voterFileFilterId)
    await this.writeDraftFields(id, this.flowDraftFields(owner, input))
    return this.socialService.findDetail(scope, id)
  }

  // A full replace, so a field the flow no longer has is cleared. The
  // tracker task is Win's alone: a Serve official's flow has none.
  private flowDraftFields(
    owner: DraftOwner,
    input: CreateOutreachDraftRequest,
  ): {
    name: string
    script: string | null
    voterFileFilterId: number | null
    plannedSendAt: Date | null
    plannedRecipientCount: number | null
    trackerTaskId: string | null
    draftState: Prisma.InputJsonValue | typeof Prisma.DbNull
  } {
    const state = input.draftState
    return {
      name: input.name,
      script:
        state?.channel === 'phoneBanking'
          ? state.script
          : state?.channel === 'social'
            ? state.message
            : state?.channel === 'doorKnocking' && state.talkingPoints
              ? state.talkingPoints
              : state?.channel === 'poll' && state.question.trim()
                ? state.question.trim()
                : null,
      voterFileFilterId: input.voterFileFilterId ?? null,
      plannedSendAt: input.plannedSendAt ?? null,
      plannedRecipientCount: input.plannedRecipientCount ?? null,
      trackerTaskId:
        owner.kind === 'win' ? (input.trackerTaskId ?? null) : null,
      draftState: state ?? Prisma.DbNull,
    }
  }

  // A Serve official's draft, scoped to the org with no campaign.
  async deleteServeDraft(organizationSlug: string, id: number): Promise<void> {
    const row = await this.model.findFirst({
      where: { id, organizationSlug, campaignId: null },
      include: { robocall: true, email: { select: { imageUrl: true } } },
    })
    if (!row) throw new NotFoundException('Outreach not found')
    if (row.status !== OutreachStatus.draft) {
      throw new ConflictException('Only drafts can be deleted')
    }
    await this.deleteDraftRow(row)
  }

  // An elected official's text: the send's own columns, never `textCount`
  // or `scheduledLocalDate`, which the purchase prices from and the send
  // reads. Returns the id once committed; reading it back is the caller's.
  async createServeTextDraft(
    electedOffice: Pick<ElectedOffice, 'id' | 'organizationSlug'>,
    input: CreateOutreachDraftRequest,
    imageUrl: string,
  ): Promise<number> {
    const { organizationSlug } = electedOffice
    await this.requireOrgFilter(organizationSlug, input.voterFileFilterId)
    const card = input.draftState?.channel === 'text' ? input.draftState : null
    // The card's check is the one its send will put out, so it has to be a
    // check on this office's own priority, exactly as the send requires.
    if (card) {
      await resolveProposalLink(
        this.client,
        {
          proposalKey: input.proposalKey,
          priorityId: card.priorityId,
          stepId: card.stepId,
          side: card.side,
        },
        electedOffice.id,
      )
    }
    const fields = {
      imageUrl,
      ...this.serveTextDraftFields(input),
      draftState: card ?? Prisma.DbNull,
    }
    if (input.proposalKey) {
      return this.saveProposalServeTextDraft(
        organizationSlug,
        input.proposalKey,
        fields,
      )
    }
    const created = await this.model.create({
      data: {
        campaignId: null,
        organizationSlug,
        outreachType: OutreachType.text,
        status: OutreachStatus.draft,
        ...fields,
      },
      select: { id: true },
    })
    return created.id
  }

  // An official's text written from a chat card holds that card's key, the
  // way a Win card's text does (saveProposalP2pDraft): saving the card's text
  // again updates its own draft, a card whose earlier text was canceled or
  // left unpaid hands the key to this draft, and a text already paid for is
  // a 409. The key stays on the draft until the send built from it is paid.
  private async saveProposalServeTextDraft(
    organizationSlug: string,
    proposalKey: string,
    fields: Omit<
      Prisma.OutreachUncheckedCreateInput,
      'organizationSlug' | 'outreachType' | 'status'
    > & { imageUrl: string },
  ): Promise<number> {
    const attempt = async (): Promise<{
      id: number
      replacedImageUrl: string | null
    }> =>
      this.client.$transaction(async (tx) => {
        const holder = await tx.outreach.findUnique({
          where: { proposalKey },
          select: {
            id: true,
            organizationSlug: true,
            outreachType: true,
            status: true,
            imageUrl: true,
            campaignId: true,
          },
        })
        if (holder) {
          const refusal =
            holder.campaignId !== null
              ? new ConflictException('Proposal key is already in use')
              : proposalHolderRefusal(
                  holder,
                  organizationSlug,
                  OutreachType.text,
                )
          if (refusal) throw refusal
          if (holder.status === OutreachStatus.draft) {
            const { count } = await tx.outreach.updateMany({
              where: { id: holder.id, status: OutreachStatus.draft },
              data: fields,
            })
            if (count === 0) {
              throw new ConflictException('This proposal is already being sent')
            }
            return { id: holder.id, replacedImageUrl: holder.imageUrl }
          }
          await tx.outreach.update({
            where: { id: holder.id },
            data: { proposalKey: null },
          })
        }
        const created = await tx.outreach.create({
          data: {
            ...fields,
            campaignId: null,
            organizationSlug,
            outreachType: OutreachType.text,
            status: OutreachStatus.draft,
            proposalKey,
          },
          select: { id: true },
        })
        return { id: created.id, replacedImageUrl: null }
      })
    let saved: Awaited<ReturnType<typeof attempt>>
    try {
      saved = await attempt()
    } catch (err) {
      // Two saves raced past the read and the unique index let one through.
      // The row that won holds the key now, so this one updates it.
      if (
        !(err instanceof Prisma.PrismaClientKnownRequestError) ||
        err.code !== 'P2002'
      ) {
        throw err
      }
      saved = await attempt()
    }
    if (saved.replacedImageUrl && saved.replacedImageUrl !== fields.imageUrl) {
      await this.deleteReplacedImage(saved.id, saved.replacedImageUrl)
    }
    return saved.id
  }

  // A paid send takes its card's key, so the card reads as sent from then
  // on. Until now the key sat on whatever row last held it for that card:
  // its saved draft, or an unpaid send another tab started. A draft holding
  // it goes, since the paid send replaces it; an unpaid send just gives it
  // up. Idempotent, so a redelivery can run it again.
  async takeCardKey(outreachId: number): Promise<void> {
    const draftHolderId = await this.client.$transaction(async (tx) => {
      const paid = await tx.outreach.findUniqueOrThrow({
        where: { id: outreachId },
        select: {
          organizationSlug: true,
          cardProposalKey: true,
          proposalKey: true,
          status: true,
        },
      })
      const key = paid.cardProposalKey
      // A redelivery can reach a send that has since failed or been
      // canceled; it must not take the card back from the work after it.
      if (
        key === null ||
        paid.proposalKey === key ||
        UNBOOKED_STATUSES.some((status) => status === paid.status)
      ) {
        return null
      }
      const holder = await tx.outreach.findUnique({
        where: { proposalKey: key },
        select: { id: true, organizationSlug: true, status: true },
      })
      if (holder) {
        if (
          holder.organizationSlug !== paid.organizationSlug ||
          !UNSENT_PROPOSAL_STATUSES.some((status) => status === holder.status)
        ) {
          return null
        }
        // The holder keeps the card, so a tab still on it is tied to it
        // even if the teardown below never lands.
        await tx.outreach.update({
          where: { id: holder.id },
          data: { proposalKey: null, cardProposalKey: key },
        })
      }
      await tx.outreach.updateMany({
        where: { id: outreachId, proposalKey: null },
        data: { proposalKey: key },
      })
      return holder?.status === OutreachStatus.draft ? holder.id : null
    })
    // A draft holder goes through the full teardown, so its image and any
    // reserved credit go with it. Best effort: the paid send stands.
    if (draftHolderId === null) return
    try {
      const row = await this.model.findFirst({
        where: { id: draftHolderId, status: OutreachStatus.draft },
        include: { robocall: true, email: { select: { imageUrl: true } } },
      })
      if (row) await this.deleteDraftRow(row)
    } catch (error) {
      this.logger.error(
        { error: serializeError(error), outreachId: draftHolderId },
        "a paid card send left the card's draft behind",
      )
    }
  }

  // The office's one civic panel invite draft. Saving again updates it, so
  // the chat card and the hub always open the same words. The lock keeps two
  // first saves from writing two rows.
  async saveManagedInviteDraft(
    organizationSlug: string,
    input: CreateOutreachDraftRequest,
  ): Promise<number> {
    const fields = {
      ...this.serveTextDraftFields(input),
      voterFileFilterId: null,
      plannedRecipientCount: null,
      imageUrl: null,
      draftState: MANAGED_INVITE_DRAFT_STATE,
    }
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`managed_invite:${organizationSlug}`}))`
      const existing = await tx.outreach.findFirst({
        where: managedInviteDraftWhere(organizationSlug),
        select: { id: true },
      })
      if (existing) {
        await tx.outreach.update({ where: { id: existing.id }, data: fields })
        return existing.id
      }
      const created = await tx.outreach.create({
        data: {
          ...fields,
          campaignId: null,
          organizationSlug,
          outreachType: OutreachType.text,
          status: OutreachStatus.draft,
        },
        select: { id: true },
      })
      return created.id
    })
  }

  async findManagedInviteDraft(
    organizationSlug: string,
  ): Promise<OutreachDetail | null> {
    const row = await this.model.findFirst({
      where: managedInviteDraftWhere(organizationSlug),
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    })
    return row ? this.findServeDraftDetail(organizationSlug, row.id) : null
  }

  // A full replace on every save. The image stays unless a new one rides
  // along, and the old one goes once the row points at the new one.
  async updateServeTextDraft(
    organizationSlug: string,
    id: number,
    input: UpdateOutreachDraftRequest,
    imageUrl: string | undefined,
  ): Promise<void> {
    const row = await this.model.findFirst({
      where: { id, organizationSlug, campaignId: null },
    })
    if (!row || row.outreachType !== OutreachType.text) {
      throw new NotFoundException('Draft not found')
    }
    // The invite and an ordinary text never turn into each other.
    if (
      isManagedInviteDraftState(row.draftState) !==
      (input.draftState?.channel === 'managed_invite')
    ) {
      throw new NotFoundException('Draft not found')
    }
    if (row.status !== OutreachStatus.draft) throw draftNoLongerDraft()
    await this.requireOrgFilter(organizationSlug, input.voterFileFilterId)
    await this.writeDraftFields(id, {
      ...this.serveTextDraftFields(input),
      ...(imageUrl ? { imageUrl } : {}),
    })
    if (imageUrl && row.imageUrl && row.imageUrl !== imageUrl) {
      await this.deleteReplacedImage(id, row.imageUrl)
    }
  }

  private serveTextDraftFields(input: CreateOutreachDraftRequest): {
    name: string
    script: string | null
    message: string | null
    voterFileFilterId: number | null
    plannedSendAt: Date | null
    plannedRecipientCount: number | null
  } {
    return {
      name: input.name,
      script: input.script ?? null,
      message: input.script ?? null,
      voterFileFilterId: input.voterFileFilterId ?? null,
      plannedSendAt: input.plannedSendAt ?? null,
      plannedRecipientCount: input.plannedRecipientCount ?? null,
    }
  }

  findServeDraftDetail(
    organizationSlug: string,
    id: number,
  ): Promise<OutreachDetail> {
    return this.socialService.findDetail(
      { organizationSlug, campaignId: null },
      id,
    )
  }

  // Returns the row's id once it is committed; reading it back is the
  // caller's, so a failure there is not mistaken for a failed write.
  async createP2pDraft(
    campaign: Campaign,
    input: CreateOutreachDraftRequest,
    imageUrl: string,
  ): Promise<number> {
    await this.requireOwnFilter(campaign, input.voterFileFilterId)
    const fields = {
      name: input.name,
      // Both columns, the way the send path writes them, so a resume
      // reads back the candidate's own text from either.
      script: input.script,
      message: input.script,
      imageUrl,
      voterFileFilterId: input.voterFileFilterId,
      trackerTaskId: input.trackerTaskId,
      plannedSendAt: input.plannedSendAt,
      plannedRecipientCount: input.plannedRecipientCount,
    }
    return input.proposalKey
      ? await this.saveProposalP2pDraft(campaign, input.proposalKey, fields)
      : (
          await this.createDraftRow(campaign, OutreachType.p2p, (tx) =>
            tx.outreach.create({
              data: this.newP2pDraftData(campaign, fields),
            }),
          )
        ).id
  }

  findDraftDetail(campaign: Campaign, id: number): Promise<OutreachDetail> {
    return this.socialService.findDetail({ campaignId: campaign.id }, id)
  }

  private newP2pDraftData(
    campaign: Campaign,
    fields: P2pDraftFields,
  ): Prisma.OutreachUncheckedCreateInput {
    return {
      campaignId: campaign.id,
      organizationSlug: campaign.organizationSlug,
      outreachType: OutreachType.p2p,
      status: OutreachStatus.draft,
      title: 'Text message',
      ...fields,
    }
  }

  // A text written from a chat card holds that card's key, and the key is
  // the draft's slot: the candidate's hub draft stays where it is, and saving
  // the card's text again updates its own draft in place rather than
  // stacking a second one or 409ing into the hub's. The superseded image is
  // the only thing that goes, and only once the row points at the new one.
  // A card's earlier unpaid text (checkout abandoned, or canceled) hands the
  // key to this draft, as every create under a key does.
  private async saveProposalP2pDraft(
    campaign: Campaign,
    proposalKey: string,
    fields: P2pDraftFields,
  ): Promise<number> {
    const { organizationSlug } = campaign
    if (!organizationSlug) throw new NotFoundException('Voter list not found')
    const attempt = async (): Promise<{
      id: number
      replacedImageUrl: string | null
    }> =>
      this.client.$transaction(async (tx) => {
        const holder = await tx.outreach.findUnique({
          where: { proposalKey },
          select: {
            id: true,
            organizationSlug: true,
            outreachType: true,
            status: true,
            imageUrl: true,
          },
        })
        if (holder) {
          const refusal = proposalHolderRefusal(
            holder,
            organizationSlug,
            OutreachType.p2p,
          )
          if (refusal) throw refusal
          if (holder.status === OutreachStatus.draft) {
            const { count } = await tx.outreach.updateMany({
              where: { id: holder.id, status: OutreachStatus.draft },
              data: fields,
            })
            // Converted to a send since the read: it is no longer a draft
            // to update, and its key is the proposal going out.
            if (count === 0) {
              throw new ConflictException('This proposal is already being sent')
            }
            return { id: holder.id, replacedImageUrl: holder.imageUrl }
          }
          await tx.outreach.update({
            where: { id: holder.id },
            data: { proposalKey: null },
          })
        }
        const created = await tx.outreach.create({
          data: { ...this.newP2pDraftData(campaign, fields), proposalKey },
          select: { id: true },
        })
        return { id: created.id, replacedImageUrl: null }
      })
    let saved: Awaited<ReturnType<typeof attempt>>
    try {
      saved = await attempt()
    } catch (err) {
      // Two taps raced past the read and the unique index let one through.
      // The row that won holds the key now, so this one updates it.
      if (
        !(err instanceof Prisma.PrismaClientKnownRequestError) ||
        err.code !== 'P2002'
      ) {
        throw err
      }
      saved = await attempt()
    }
    if (saved.replacedImageUrl && saved.replacedImageUrl !== fields.imageUrl) {
      await this.deleteReplacedImage(saved.id, saved.replacedImageUrl)
    }
    return saved.id
  }

  // The row already points at the new image, so a failure here leaves one
  // orphaned object, the lesser harm, and is logged rather than thrown.
  private async deleteReplacedImage(
    outreachId: number,
    imageUrl: string,
  ): Promise<void> {
    const key = keyFromAssetUrl(imageUrl)
    if (!key) return
    try {
      await this.s3.deleteObject(ASSET_DOMAIN, key)
    } catch (error) {
      this.logger.error(
        { error: serializeError(error), outreachId },
        'draft updated but its previous image was not deleted',
      )
    }
  }

  async createRobocallDraft(
    campaign: Campaign,
    input: CreateOutreachDraftRequest,
    audioKey: string,
    callbackNumber: string,
  ): Promise<OutreachDetail> {
    await this.requireOwnFilter(campaign, input.voterFileFilterId)
    const compliance = await requireBoundPassingCompliance(audioKey, {
      s3: this.s3,
      complianceResults: this.complianceResults,
      audioBucket: this.audioBucket,
    })
    const id = await this.claimRecording(audioKey, () =>
      this.createDraftRow(campaign, OutreachType.robocall, async (tx) => {
        const spine = await tx.outreach.create({
          data: {
            campaignId: campaign.id,
            organizationSlug: campaign.organizationSlug,
            outreachType: OutreachType.robocall,
            status: OutreachStatus.draft,
            name: input.name,
            script: input.script,
            voterFileFilterId: input.voterFileFilterId,
            trackerTaskId: input.trackerTaskId,
            plannedSendAt: input.plannedSendAt,
            plannedRecipientCount: input.plannedRecipientCount,
          },
        })
        await tx.outreachRobocall.create({
          data: {
            outreachId: spine.id,
            audioKey,
            callbackNumber,
            compliancePassedAt: compliance.checkedAt,
            complianceAudioEtag: compliance.audioEtag,
            settleState: RobocallSettleState.draft,
          },
        })
        return spine.id
      }),
    )
    return this.socialService.findDetail({ campaignId: campaign.id }, id)
  }

  // A recording belongs to one row (unique audio_key). A paid campaign has no
  // draft cap to stop a second save of the same clip (a double click, a retry
  // after a save that landed), so the index is what stops it: answered as the
  // same 409 the cap gives, naming the row that holds the clip.
  private async claimRecording<T>(
    audioKey: string,
    write: () => Promise<T>,
  ): Promise<T> {
    try {
      return await write()
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const holder = await this.client.outreachRobocall.findUnique({
          where: { audioKey },
          select: { outreachId: true },
        })
        if (holder) throw draftConflict(holder.outreachId)
      }
      throw err
    }
  }

  // The flow saves its draft again on every step and on Exit. A full replace
  // of what the candidate built, guarded on the row still being a draft: one
  // converted to a send since the read is no longer the flow's to rewrite.
  // Returns once the row is written, and reading it back is the caller's: a
  // failure after the write must not be taken for a failed write, which would
  // delete the image the row now points at.
  async updateP2pDraft(
    campaign: Campaign,
    id: number,
    input: UpdateOutreachDraftRequest,
    imageUrl: string | undefined,
  ): Promise<void> {
    const row = await this.requireOwnDraft(campaign, id, OutreachType.p2p)
    await this.requireOwnFilter(campaign, input.voterFileFilterId)
    await this.writeDraftFields(id, {
      name: input.name,
      script: input.script,
      message: input.script,
      voterFileFilterId: input.voterFileFilterId,
      trackerTaskId: input.trackerTaskId,
      plannedSendAt: input.plannedSendAt ?? null,
      plannedRecipientCount: input.plannedRecipientCount ?? null,
      ...(imageUrl ? { imageUrl } : {}),
    })
    if (imageUrl && row.imageUrl && row.imageUrl !== imageUrl) {
      await this.deleteReplacedImage(id, row.imageUrl)
    }
  }

  // A new recording is checked the way a new draft's is, and the old one is
  // removed once the row points at the new one.
  async updateRobocallDraft(
    campaign: Campaign,
    id: number,
    input: UpdateOutreachDraftRequest,
    audioKey: string,
    callbackNumber: string,
  ): Promise<OutreachDetail> {
    const row = await this.requireOwnDraft(campaign, id, OutreachType.robocall)
    await this.requireOwnFilter(campaign, input.voterFileFilterId)
    const previousAudioKey = row.robocall?.audioKey ?? null
    const newRecording = audioKey !== previousAudioKey
    const compliance = newRecording
      ? await requireBoundPassingCompliance(audioKey, {
          s3: this.s3,
          complianceResults: this.complianceResults,
          audioBucket: this.audioBucket,
        })
      : null
    await this.claimRecording(audioKey, () =>
      this.client.$transaction(async (tx) => {
        const { count } = await tx.outreach.updateMany({
          where: { id, status: OutreachStatus.draft },
          data: {
            name: input.name,
            script: input.script,
            voterFileFilterId: input.voterFileFilterId,
            trackerTaskId: input.trackerTaskId,
            plannedSendAt: input.plannedSendAt ?? null,
            plannedRecipientCount: input.plannedRecipientCount ?? null,
          },
        })
        if (count === 0) throw draftNoLongerDraft()
        await tx.outreachRobocall.update({
          where: { outreachId: id },
          data: {
            callbackNumber,
            ...(compliance
              ? {
                  audioKey,
                  compliancePassedAt: compliance.checkedAt,
                  complianceAudioEtag: compliance.audioEtag,
                }
              : {}),
          },
        })
      }),
    )
    if (newRecording && previousAudioKey) {
      try {
        await this.s3.deleteObject(this.audioBucket, previousAudioKey)
        await this.complianceResults.deleteByAudioKey(previousAudioKey)
      } catch (error) {
        this.logger.error(
          { error: serializeError(error), outreachId: id },
          'draft updated but its previous recording was not deleted',
        )
      }
    }
    return this.findDraftDetail(campaign, id)
  }

  private async requireOwnDraft(
    campaign: Campaign,
    id: number,
    outreachType: OutreachType,
  ): Promise<DraftRowWithRobocall> {
    const row = await this.model.findFirst({
      where: { id, campaignId: campaign.id },
      include: { robocall: true },
    })
    if (!row || row.outreachType !== outreachType) {
      throw new NotFoundException('Draft not found')
    }
    if (row.status !== OutreachStatus.draft) throw draftNoLongerDraft()
    return row
  }

  private async writeDraftFields(
    id: number,
    data: Prisma.OutreachUncheckedUpdateManyInput,
  ): Promise<void> {
    const { count } = await this.model.updateMany({
      where: { id, status: OutreachStatus.draft },
      data,
    })
    if (count === 0) throw draftNoLongerDraft()
  }

  // A booked text's source draft. Best effort: the send is already paid and
  // booked, so a failure here is logged and the draft stays, as it would have
  // without the link.
  async deleteSourceDraft(campaignId: number, id: number): Promise<void> {
    try {
      const row = await this.model.findFirst({
        where: {
          id,
          campaignId,
          outreachType: OutreachType.p2p,
          status: OutreachStatus.draft,
        },
        include: { robocall: true, email: { select: { imageUrl: true } } },
      })
      if (row) await this.deleteDraftRow(row)
    } catch (error) {
      this.logger.error(
        { error: serializeError(error), outreachId: id },
        'booked text left its source draft behind',
      )
    }
  }

  // A paid Serve text's source draft, scoped to the office's org. Best
  // effort for the same reason as Win's: the send already stands.
  async deleteServeSourceDraft(
    organizationSlug: string,
    id: number,
    outreachType: OutreachType,
  ): Promise<void> {
    try {
      const row = await this.model.findFirst({
        where: {
          id,
          organizationSlug,
          campaignId: null,
          outreachType,
          status: OutreachStatus.draft,
        },
        include: { robocall: true, email: { select: { imageUrl: true } } },
      })
      if (row) await this.deleteDraftRow(row)
    } catch (error) {
      this.logger.error(
        { error: serializeError(error), outreachId: id },
        'paid Serve send left its source draft behind',
      )
    }
  }

  async deleteDraft(campaign: Campaign, id: number): Promise<void> {
    const row = await this.model.findFirst({
      where: { id, campaignId: campaign.id },
      include: { robocall: true, email: { select: { imageUrl: true } } },
    })
    if (!row) throw new NotFoundException('Outreach not found')
    if (row.status !== OutreachStatus.draft) {
      throw new ConflictException('Only drafts can be deleted')
    }
    await this.deleteDraftRow(row)
  }

  // Shared with the expiry job, whose scan-then-delete has a resume race: a
  // candidate can convert this row (draft -> pending_payment) between the
  // scan and this call. The status-guarded delete runs FIRST and is the only
  // irreversible step gated on it — a 0 count means the row is already live
  // (someone else's image/audio now), so nothing else may touch it. Only
  // once that guard succeeds do we clean up the satellite's external
  // resources (the row itself cascades via the FK). This does trade away the
  // old "S3 first, so a failed object delete leaves the row for a retry"
  // property: an S3 failure after a successful guarded delete now orphans
  // bytes instead. That's the safer direction — a live row's assets must
  // never be destroyed, and an orphaned object is a lesser, recoverable harm.
  // For the same reason a cleanup failure is logged, not thrown: the row is
  // already gone, so surfacing it made the route 500 and the drawer say the
  // draft could not be deleted while the list no longer showed it.
  async deleteDraftRow(row: DraftRowWithRobocall): Promise<void> {
    // A declined email confirm leaves its credit reserved on the draft, and the
    // delete would take the reserve with the row. Released in the delete's
    // transaction, and rolled back when the draft was converted underneath us.
    const count = await this.client
      .$transaction(async (tx) => {
        await this.credits.release(row.id, tx)
        const deleted = await tx.outreach.deleteMany({
          where: { id: row.id, status: OutreachStatus.draft },
        })
        if (deleted.count === 0) throw new DraftAlreadyConverted()
        return deleted.count
      })
      .catch((err) => {
        if (err instanceof DraftAlreadyConverted) return 0
        throw err
      })
    if (count === 0) {
      this.logger.info(
        { outreachId: row.id },
        'draft already converted; skipping teardown',
      )
      return
    }
    try {
      await this.tearDownDraftAssets(row)
    } catch (error) {
      this.logger.error(
        { error: serializeError(error), outreachId: row.id },
        'draft deleted but its assets were not; leaving them orphaned',
      )
    }
  }

  private async tearDownDraftAssets(row: DraftRowWithRobocall): Promise<void> {
    const imageUrl = row.imageUrl ?? row.email?.imageUrl
    if (imageUrl) {
      const imageKey = keyFromAssetUrl(imageUrl)
      if (imageKey) {
        await this.s3.deleteObject(ASSET_DOMAIN, imageKey)
      } else {
        this.logger.warn(
          { outreachId: row.id, imageUrl },
          'draft image is not on the asset domain; leaving the object',
        )
      }
    }
    if (row.robocall) {
      await this.s3.deleteObject(this.audioBucket, row.robocall.audioKey)
      await this.complianceResults.deleteByAudioKey(row.robocall.audioKey)
    }
  }

  // The cap's actual enforcement. A plain read-then-write lets two concurrent
  // POSTs both find no draft and both insert, and there is no unique index to
  // fall back on (`status` is not part of any constraint, and one per
  // campaign+type only holds for `draft` rows). Serializable + the
  // in-transaction re-check makes the loser fail rather than insert: it either
  // sees the winner's row, or Postgres aborts it with 40001 (Prisma P2034) —
  // both are the same 409 to the client, which then resumes the winner. The
  // robocall path additionally has unique(audio_key) behind this.
  private async createDraftRow<T>(
    campaign: Campaign,
    outreachType: OutreachType,
    create: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const campaignId = campaign.id
    if (!capsDrafts(campaign)) {
      return this.client.$transaction((tx) => create(tx))
    }
    try {
      return await this.client.$transaction(
        async (tx) => {
          const existing = await tx.outreach.findFirst({
            where: {
              campaignId,
              outreachType,
              status: OutreachStatus.draft,
              proposalKey: null,
            },
            select: { id: true },
          })
          if (existing) throw draftConflict(existing.id)
          return create(tx)
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      )
    } catch (err) {
      if (isSerializationError(err)) {
        const winner = await this.findActiveDraft(campaignId, outreachType)
        if (winner) throw draftConflict(winner.id)
      }
      throw err
    }
  }

  // One active draft per type from the hub: the wizard resumes the existing
  // one rather than accumulating half-built sends, so the id rides the 409
  // for the client to switch to resume. A card's keyed draft is outside it.
  private async assertNoActiveDraft(
    campaignId: number,
    outreachType: OutreachType,
  ): Promise<void> {
    const existing = await this.findActiveDraft(campaignId, outreachType)
    if (existing) throw draftConflict(existing.id)
  }

  // Ownership only: a free candidate owns their saved lists, so this is
  // deliberately not the Pro-gated filterAccessCheck. A draft with no list
  // yet (social, or a call draft before its list is picked) has none to check.
  private requireOwnFilter(
    campaign: Campaign,
    voterFileFilterId: number | undefined,
  ): Promise<void> {
    return this.requireOrgFilter(campaign.organizationSlug, voterFileFilterId)
  }

  private async requireOrgFilter(
    organizationSlug: string | null,
    voterFileFilterId: number | undefined,
  ): Promise<void> {
    if (voterFileFilterId === undefined) return
    if (!organizationSlug) {
      throw new NotFoundException('Voter list not found')
    }
    const filter = await this.voterFileFilters.findByIdAndOrganizationSlug(
      voterFileFilterId,
      organizationSlug,
    )
    if (!filter) throw new NotFoundException('Voter list not found')
  }
}
