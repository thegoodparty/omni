import { OutreachCreditsService } from 'src/outreachCredits/services/outreachCredits.service'
import { OutreachManagedPanelRowService } from './outreachManagedPanelRow.service'
import { notAManagedPanelSend } from '../util/managedPanelCampaignRow.util'
import { OutreachDraftService } from './outreachDraft.service'
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common'
import {
  OutreachReceipt,
  P2P_SCRIPT_MAX_LENGTH,
} from '@goodparty_org/contracts'
import {
  Campaign,
  Outreach,
  OutreachStatus,
  OutreachType,
  OutreachReviewTrigger,
  PollIndividualMessageSender,
  Prisma,
  RobocallSettleState,
  User,
} from '../../generated/prisma'
import { OutreachSmsReviewJobService } from './outreachSmsReviewJob.service'
import { FREE_TEXTS_OFFER } from 'src/shared/constants/freeTextsOffer'
import { AreaCodeFromZipService } from 'src/ai/util/areaCodeFromZip.util'
import { CampaignTcrComplianceService } from 'src/campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import { addHours, isBefore, parseISO } from 'date-fns'
import {
  checkSmsStandards,
  findSmsRestrictedWords,
  type SmsOutreachResults,
  type SmsStandardsRule,
} from '@goodparty_org/contracts'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { EmailService } from 'src/email/email.service'
import { ASSET_DOMAIN, WEBAPP_ROOT } from 'src/shared/util/appEnvironment.util'
import { DateFormats, formatDate } from 'src/shared/util/date.util'
import {
  WIN_SMS_AUTO_APPROVE_FLAG,
  WIN_SMS_AUTO_REVIEW_FLAG,
  WIN_SMS_HOLD_BILLING_FLAG,
} from 'src/shared/util/winSmsHold.util'
import { smsLeadTimeHours } from '../util/smsLeadTime.util'
import { FeaturesService } from '@/features/services/features.service'
import { GooglePlacesService } from 'src/vendors/google/services/google-places.service'
import { S3Service } from 'src/vendors/aws/services/s3.service'
import { StripeService } from 'src/vendors/stripe/services/stripe.service'
import { PeerlyP2pJobService } from 'src/vendors/peerly/services/peerlyP2pJob.service'
import { PeerlyJob } from 'src/vendors/peerly/peerly.types'
import { VoterFileFilterService } from 'src/voters/services/voterFileFilter.service'
import { CreateOutreachSchema } from '../schemas/createOutreachSchema'
import {
  resolveP2pJobGeography as resolveP2pJobGeographyUtil,
  type P2pJobGeographyResult,
} from '../util/campaignGeography.util'
import { hasPeerlyCanvassersBooked } from '../util/peerlyCanvassersBooked.util'
import { OutreachStepError } from '../types/outreachStepError'
import {
  createUnderProposalKey,
  sameLineage,
  UNBOOKED_STATUSES,
  UNSENT_PROPOSAL_STATUSES,
} from '../util/createUnderProposalKey.util'
import { OutreachMaterializationService } from './outreachMaterialization.service'
import { OutreachPeerlyAgentService } from './outreachPeerlyAgent.service'
import { OutreachNotificationService } from './outreachNotification.service'
import { OutreachRobocallCancelService } from './outreachRobocallCancel.service'
import { OutreachP2pSmsCancelService } from './outreachP2pSmsCancel.service'
import { collapseDoorKnockingCampaigns } from '../util/collapseDoorKnockingCampaigns.util'

export type { P2pJobGeographyResult } from '../util/campaignGeography.util'

/**
 * Which product a read of the outreach spine belongs to.
 *
 * Win rows carry BOTH campaignId and organizationSlug (createRecord copies
 * the campaign org's slug), so the Serve branch pins `campaignId: null` —
 * otherwise an org that holds a Campaign and an ElectedOffice (the
 * post-election transition) would read its Win history through a Serve route
 * (ENG-10976). Every scoped reader on this service takes this one type so
 * the two branches can never drift apart.
 */
export type OutreachScope =
  | { campaignId: number }
  | { organizationSlug: string; campaignId: null }

const paymentFailedEmailBody = (user: User, sendDate: Date | null) => {
  const greeting = user.firstName ? `Hi ${user.firstName},` : 'Hi,'
  const when = sendDate
    ? ` scheduled for ${formatDate(sendDate, DateFormats.usDate)}`
    : ''
  return [
    greeting,
    '',
    `Your bank payment for the text${when} did not go through, ` +
      'so those texts were not sent and you were not charged.',
    '',
    'To send them, schedule the text again with a different payment ' +
      `method at ${WEBAPP_ROOT}/dashboard/outreach.`,
    '',
    'Questions? Email help@goodparty.org.',
  ].join('\n')
}

const SMS_STANDARDS_FIXES: Record<SmsStandardsRule, string> = {
  opt_out_line: 'add an opt-out line ("Reply STOP to opt out.")',
  first_name_token: 'use the {first_name} personalization token',
  candidate_name: "include the candidate's name",
  paid_for_by: 'include "Paid for by <your committee name>"',
  length: 'shorten the message to fit the length limit',
  link_shortener:
    'use the full link instead of a shortener like bit.ly — our texting ' +
    'provider rejects shortened links',
  // requireCompliantScript names the words it found instead; this is the
  // fallback the record needs.
  restricted_word: 'remove the words our texting provider rejects',
  invalid_url:
    'fix the invalid URL (remove any punctuation right after it and use ' +
    'the full web address)',
}

export type FinalizeOutcome = 'finalized' | 'deferred' | 'duplicate_refused'

@Injectable()
export class OutreachService extends createPrismaBase(MODELS.Outreach) {
  constructor(
    private readonly placesService: GooglePlacesService,
    private readonly areaCodeFromZipService: AreaCodeFromZipService,
    private readonly tcrComplianceService: CampaignTcrComplianceService,
    private readonly peerlyP2pJobService: PeerlyP2pJobService,
    private readonly notificationService: OutreachNotificationService,
    private readonly voterFileFilterService: VoterFileFilterService,
    private readonly materializationService: OutreachMaterializationService,
    private readonly s3: S3Service,
    private readonly stripeService: StripeService,
    private readonly emailService: EmailService,
    private readonly analytics: AnalyticsService,
    private readonly robocallCancel: OutreachRobocallCancelService,
    private readonly p2pSmsCancel: OutreachP2pSmsCancelService,
    private readonly features: FeaturesService,
    private readonly credits: OutreachCreditsService,
    private readonly drafts: OutreachDraftService,
    private readonly smsReviewJob: OutreachSmsReviewJobService,
    private readonly peerlyAgents: OutreachPeerlyAgentService,
    private readonly managedPanelRows: OutreachManagedPanelRowService,
  ) {
    super()
  }

  private async requirePeerlyIdentityId(campaign: Campaign): Promise<string> {
    let peerlyIdentityId: string | null
    let internalTestingAt: Date | null
    try {
      ;({ peerlyIdentityId, internalTestingAt } =
        await this.tcrComplianceService.findFirstOrThrow({
          where: { campaignId: campaign.id },
        }))
    } catch (err) {
      throw new OutreachStepError('tcrLookup', err)
    }

    if (internalTestingAt) {
      throw new BadRequestException(
        'Campaign is 10DLC-approved for internal testing only; ' +
          'real P2P sends are disabled',
      )
    }

    if (!peerlyIdentityId) {
      throw new BadRequestException(
        'TCR Compliance Peerly identity ID is required for P2P outreach',
      )
    }

    return peerlyIdentityId
  }

  private async requireCompliantScript(
    campaign: Campaign,
    script: string,
  ): Promise<void> {
    const tcr = await this.tcrComplianceService.findFirst({
      where: { campaignId: campaign.id },
    })
    const user = await this.client.user.findUnique({
      where: { id: campaign.userId ?? -1 },
    })
    const accountName = user
      ? `${(user.firstName ?? '').trim()} ${(user.lastName ?? '').trim()}`.trim()
      : ''
    const verdict = checkSmsStandards(script, {
      candidateNames: [accountName, tcr?.candidateName].filter(
        (name): name is string => !!name,
      ),
      committeeName: tcr?.committeeName ?? null,
    })
    if (verdict.passed) return
    const restricted = findSmsRestrictedWords(script)
    const fixes = verdict.failures
      .map((rule) =>
        rule === 'restricted_word'
          ? `remove ${restricted.map((word) => `"${word}"`).join(' and ')} — ` +
            'our texting provider rejects messages that contain it'
          : SMS_STANDARDS_FIXES[rule],
      )
      .filter((fix): fix is string => !!fix)
    throw new BadRequestException(
      `The message does not meet texting compliance standards: ${fixes.join(
        '; ',
      )}`,
    )
  }

  private async resolveP2pCreateInputs(
    campaign: Campaign,
    createOutreachDto: CreateOutreachSchema,
    script: string,
  ) {
    const peerlyIdentityId = await this.requirePeerlyIdentityId(campaign)

    // The name carries the candidate's calendar day (the payload's offset-
    // annotated datetime starts with it). Formatting the instant would use
    // the server's UTC and name the next day for an evening US send — the
    // Peerly job title read 10/06 for an Oct 5 7 PM Pacific text.
    const name = `${campaign.slug}${
      createOutreachDto.date
        ? ` - ${formatDate(
            parseISO(createOutreachDto.date.slice(0, 10)),
            DateFormats.usIsoSlashes,
          )}`
        : ''
    }`

    const resolvedScriptText = script.replace(/\r\n/g, '\n')

    // The CRLF-normalized text is what Peerly enforces its limit on, and it
    // must be rejected here, before payment (ENG-10665).
    if (resolvedScriptText.length > P2P_SCRIPT_MAX_LENGTH) {
      throw new BadRequestException(
        `Script cannot exceed ${P2P_SCRIPT_MAX_LENGTH} characters for ` +
          `P2P outreach (got ${resolvedScriptText.length})`,
      )
    }

    // Compliance is enforced at scheduling, deterministically (product
    // decision 2026-09-02): a message missing a required element never
    // becomes a scheduled campaign. Admin approval stays advisory-only.
    await this.requireCompliantScript(campaign, resolvedScriptText)

    // The list id is what the send goes out to and what the purchase is
    // priced from, so it has to name a list THIS campaign uploaded. Checked
    // before anything is written, so a rejected create leaves no row.
    if (createOutreachDto.phoneListId !== undefined) {
      const phoneList = await this.client.peerlyPhoneList.findFirst({
        where: {
          peerlyListId: createOutreachDto.phoneListId,
          campaignId: campaign.id,
        },
        select: { id: true },
      })
      if (!phoneList) {
        throw new BadRequestException('Phone list not found for this campaign')
      }
    }

    let resolvedGeography: P2pJobGeographyResult
    try {
      resolvedGeography = await this.resolveP2pJobGeography(campaign)
    } catch (err) {
      throw new OutreachStepError('geographyResolution', err)
    }
    const didState = createOutreachDto.didState ?? resolvedGeography.didState
    const didNpaSubset =
      createOutreachDto.didNpaSubset ?? resolvedGeography.didNpaSubset

    return {
      peerlyIdentityId,
      name,
      resolvedScriptText,
      didState,
      didNpaSubset,
    }
  }

  // Persists everything the payment-webhook finalize will need: the browser
  // (and its request) may be gone by the time payment settles, so the row must
  // be self-contained — resolved script, identity, name, and geography.
  private async createP2pDraft(
    campaign: Campaign,
    createOutreachDto: CreateOutreachSchema & { cardProposalKey?: string },
    imageUrl: string,
    script: string,
  ) {
    const {
      peerlyIdentityId,
      name,
      resolvedScriptText,
      didState,
      didNpaSubset,
    } = await this.resolveP2pCreateInputs(campaign, createOutreachDto, script)

    return await this.createRecord(
      campaign,
      {
        ...createOutreachDto,
        script: resolvedScriptText,
        status: OutreachStatus.pending_payment,
        name,
        didState,
        didNpaSubset,
        // The payload's offset-annotated datetime starts with the user's
        // local calendar day; the DateTime column loses that offset, and
        // finalize needs the local day for Peerly's start/end dates.
        scheduledLocalDate: createOutreachDto.date?.slice(0, 10),
      },
      imageUrl,
      peerlyIdentityId,
    )
  }

  // Resume: the candidate built this row while they could not send and is Pro
  // (and texting-cleared) now, so the SAME row becomes the payable draft —
  // inserting a second one would leave the saved image and script behind and
  // let the expiry job delete the audience the candidate is paying for.
  private async convertP2pDraft(
    user: User,
    campaign: Campaign,
    createOutreachDto: CreateOutreachSchema,
    draftOutreachId: number,
    script: string,
  ) {
    const draft = await this.model.findFirst({
      where: {
        id: draftOutreachId,
        campaignId: campaign.id,
        outreachType: OutreachType.p2p,
      },
    })
    if (!draft) {
      throw new NotFoundException('Outreach draft not found')
    }
    if (draft.status !== OutreachStatus.draft) {
      throw new ConflictException('This outreach is no longer a draft')
    }

    // Win SMS hold pay-before-build, RESUME SIDE: a draft created while the
    // flag was ON for this user may carry no phoneListId yet (pay-before-
    // build — the build-ready edge stamps it later). The flag is per-user
    // and evaluated fresh at every entry, so it can differ at RESUME/pay
    // time from what it was at create time — never trust the earlier
    // decision. A resume that would otherwise take the immediate-charge path
    // (flag now OFF for this user) MUST already have a usable phoneListId,
    // or the draft pays and then submitDraftToPeerly fails post-payment —
    // charged, nothing sent. Mirrors the fresh-create guard in `create()`.
    const effectivePhoneListId =
      createOutreachDto.phoneListId ?? draft.phoneListId
    if (!effectivePhoneListId) {
      const holdBillingEnabled = await this.features.isFeatureEnabled({
        user,
        feature: WIN_SMS_HOLD_BILLING_FLAG,
      })
      if (!holdBillingEnabled) {
        throw new BadRequestException(
          'Phone list ID is required for P2P outreach',
        )
      }
    }

    const {
      peerlyIdentityId,
      name,
      resolvedScriptText,
      didState,
      didNpaSubset,
    } = await this.resolveP2pCreateInputs(campaign, createOutreachDto, script)

    // The status transition is the claim: two resume submits both clear the
    // read above, so the `draft` guard here is what makes exactly one of them
    // the scheduling write instead of letting the last one win silently.
    const claimed = await this.model.updateMany({
      where: { id: draft.id, status: OutreachStatus.draft },
      data: {
        status: OutreachStatus.pending_payment,
        // A draft converted in place stays tied to its card and to the
        // sends built from it, so the duplicate guards see both.
        sourceDraftOutreachId: draft.id,
        ...(draft.proposalKey !== null && {
          cardProposalKey: draft.proposalKey,
        }),
        phoneListId: createOutreachDto.phoneListId,
        // The audience the resume was priced and scheduled against; left
        // untouched when the client sends none.
        voterFileFilterId: createOutreachDto.voterFileFilterId,
        date: createOutreachDto.date,
        // The payload's offset-annotated datetime starts with the user's
        // local calendar day; the DateTime column loses that offset, and
        // finalize needs the local day for Peerly's start/end dates.
        scheduledLocalDate: createOutreachDto.date?.slice(0, 10),
        scheduledLocalTime: createOutreachDto.scheduledLocalTime,
        textCount: createOutreachDto.textCount,
        billableTextCount: createOutreachDto.billableTextCount,
        campaignPlanDueDate: createOutreachDto.campaignPlanDueDate,
        trackerTaskId: createOutreachDto.trackerTaskId,
        script: resolvedScriptText,
        message: resolvedScriptText,
        aiDraft: createOutreachDto.aiDraft ?? null,
        name,
        didState,
        didNpaSubset,
        identityId: peerlyIdentityId,
      },
    })
    if (claimed.count === 0) {
      throw new ConflictException('This draft was already scheduled')
    }

    return await this.model.findUniqueOrThrow({
      where: { id: draft.id },
      include: { voterFileFilter: true },
    })
  }

  // The payload's date is an offset-annotated instant, so it compares to
  // now directly; the floor is Peerly's review window plus, unless the text is
  // reviewed and auto-approved, the staff step. Both flags are read for the
  // campaign owner, as the review job reads them, not for the requester: a
  // campaign admin can create for a campaign they do not own.
  async assertP2pLeadTime(ownerId: number, date: string | undefined) {
    if (!date) return
    const [reviewed, autoApprove] = await Promise.all([
      this.features.isFeatureEnabled({
        user: ownerId,
        feature: WIN_SMS_AUTO_REVIEW_FLAG,
      }),
      this.features.isFeatureEnabled({
        user: ownerId,
        feature: WIN_SMS_AUTO_APPROVE_FLAG,
      }),
    ])
    const hours = smsLeadTimeHours(reviewed && autoApprove)
    if (isBefore(parseISO(date), addHours(new Date(), hours))) {
      throw new BadRequestException(
        `A text needs at least ${hours} hours' notice to be scheduled`,
      )
    }
  }

  /**
   * Single entry point for creating outreach (text or P2P).
   * On success, fires the CAS Slack notification inline (awaited, with
   * internal try/catch so a Slack failure can't break the response).
   */
  async create(
    user: User,
    campaign: Campaign,
    createOutreachDto: CreateOutreachSchema,
    imageUrl?: string,
  ) {
    if (createOutreachDto.voterFileFilterId) {
      await this.voterFileFilterService.filterAccessCheck(
        campaign.organizationSlug,
      )
      const filter =
        await this.voterFileFilterService.findByIdAndOrganizationSlug(
          createOutreachDto.voterFileFilterId,
          campaign.organizationSlug,
        )
      if (!filter) {
        throw new NotFoundException('Voter file filter not found')
      }
    }

    // A priority belongs to an elected office, which belongs to exactly one
    // organization — so the caller's own org is the whole tenancy boundary.
    if (createOutreachDto.priorityId) {
      const priority = await this.client.priority.findFirst({
        where: {
          id: createOutreachDto.priorityId,
          electedOffice: { organizationSlug: campaign.organizationSlug },
        },
        select: { id: true },
      })
      if (!priority) {
        throw new NotFoundException('Priority not found')
      }
    }

    const isP2p = createOutreachDto.outreachType === OutreachType.p2p

    if (isP2p) {
      await this.assertP2pLeadTime(campaign.userId, createOutreachDto.date)
    }

    // A resume carries no image and no Peerly job of its own: the draft row
    // already holds the image, and the job is created at finalize like any
    // other pending_payment draft. So this branches before the create guards.
    if (isP2p && createOutreachDto.draftOutreachId) {
      if (!createOutreachDto.script) {
        throw new BadRequestException('Script is required for P2P outreach')
      }
      return await this.convertP2pDraft(
        user,
        campaign,
        createOutreachDto,
        createOutreachDto.draftOutreachId,
        createOutreachDto.script,
      )
    }

    if (isP2p) {
      if (!imageUrl) {
        throw new BadRequestException('imageUrl is required for P2P outreach')
      }
      if (!createOutreachDto.script) {
        throw new BadRequestException('Script is required for P2P outreach')
      }
      // Win SMS hold pay-before-build (D2a): under the managed flag
      // (per-user, evaluated HERE at entry — the create request always has a
      // resolvable user) a p2p draft can be created and paid while its
      // phone-list build is still in progress — R1's build-ready finalize
      // edge stamps the numeric phoneListId and submits the send once the
      // list exists. Flag off, the list must already be built (unchanged).
      // This is the single enforcement point — the request schema has no
      // user to evaluate the flag against, so it never requires phoneListId.
      if (!createOutreachDto.phoneListId) {
        const holdBillingEnabled = await this.features.isFeatureEnabled({
          user,
          feature: WIN_SMS_HOLD_BILLING_FLAG,
        })
        if (!holdBillingEnabled) {
          throw new BadRequestException(
            'Phone list ID is required for P2P outreach',
          )
        }
      }

      // Only a draft of this campaign's own is linked: any other id would
      // let this send delete a row it was never built from. A draft
      // converted in place still names its card.
      const named =
        createOutreachDto.sourceDraftOutreachId === undefined
          ? null
          : await this.model.findFirst({
              where: {
                id: createOutreachDto.sourceDraftOutreachId,
                campaignId: campaign.id,
                outreachType: OutreachType.p2p,
              },
              select: {
                id: true,
                status: true,
                proposalKey: true,
                cardProposalKey: true,
              },
            })
      const sourceDraft = named?.status === OutreachStatus.draft ? named : null
      // A second tab can still name a draft another send has replaced or
      // been booked from (and deleted). It keeps that draft's link and card,
      // which the sends built from it hold, so the duplicate guards see it.
      const siblings =
        createOutreachDto.sourceDraftOutreachId === undefined || sourceDraft
          ? []
          : await this.model.findMany({
              where: {
                campaignId: campaign.id,
                sourceDraftOutreachId: createOutreachDto.sourceDraftOutreachId,
              },
              select: { cardProposalKey: true },
            })
      // A draft gone with nothing naming it was deleted, or paid and its
      // card moved on; a send from it could not be tied to its card.
      if (
        createOutreachDto.sourceDraftOutreachId !== undefined &&
        !named &&
        siblings.length === 0
      ) {
        throw new ConflictException('This draft is gone. Start the text again.')
      }
      const lineage = {
        sourceDraftOutreachId:
          sourceDraft?.id ??
          (siblings.length > 0
            ? (createOutreachDto.sourceDraftOutreachId ?? null)
            : null),
        cardProposalKey:
          named?.cardProposalKey ??
          named?.proposalKey ??
          siblings.find(({ cardProposalKey }) => cardProposalKey !== null)
            ?.cardProposalKey ??
          null,
      }
      const sent =
        sameLineage(lineage).length === 0
          ? null
          : await this.model.findFirst({
              where: {
                campaignId: campaign.id,
                status: { notIn: UNBOOKED_STATUSES },
                OR: sameLineage(lineage),
              },
              select: { id: true },
            })
      if (sent) {
        throw new ConflictException(
          'A send built from this card or draft already went out',
        )
      }

      return await this.createP2pDraft(
        campaign,
        {
          ...createOutreachDto,
          sourceDraftOutreachId: lineage.sourceDraftOutreachId ?? undefined,
          ...(lineage.cardProposalKey !== null && {
            cardProposalKey: lineage.cardProposalKey,
          }),
        },
        imageUrl,
        createOutreachDto.script,
      )
    }

    const outreach = await this.createRecord(
      campaign,
      createOutreachDto,
      imageUrl,
    )
    await this.tryNotifySuccess(user, campaign, outreach, createOutreachDto)
    await this.tryMaterializeOutreach(campaign, outreach)
    return outreach
  }

  /**
   * Submits a paid draft to Peerly. Invoked by the TEXT post-purchase handler,
   * which runs from BOTH the client's complete-checkout-session call and the
   * Stripe webhook — the status claim in claimDraftForFinalize is the DB lock
   * that makes the race harmless. Throwing here is deliberate:
   * completeCheckoutSession only stamps its idempotency marker after handler
   * success, so a throw makes Stripe retry, and the revert re-arms the claim
   * for that retry. campaignId scopes the claim to the paying campaign —
   * outreachId arrives via client-influenced checkout metadata and must not
   * finalize another campaign's draft.
   */
  async finalizeOutreachPurchase(
    outreachId: number,
    campaignId: number,
    // What paid for this send: the Stripe checkout session on the paid path, a
    // free-purchase marker on the zero-amount one. Carried only so the failure
    // line below names it. Whoever answers the paid-but-not-scheduled alert has
    // to decide whether to refund, and the draft row does not record a charge
    // that never produced a send.
    chargeRef?: string,
  ): Promise<FinalizeOutcome> {
    // Win SMS hold pre-build rendezvous: a p2p draft paid before its
    // phone-list build finished carries no numeric phoneListId yet, and
    // submitDraftToPeerly needs it. Defer finalize to the build-ready edge
    // (OutreachP2pSmsCaptureService.finalizeDraftsForReadyList), which stamps
    // phoneListId once the list exists and re-enters here. The
    // build-before-pay flow always has phoneListId on the draft and never
    // defers, so the current flow is unchanged. Peeking before the claim keeps a
    // deferred draft at pending_payment (never transitioned), and phoneListId
    // only ever goes null -> set, so a build that finishes between this peek and
    // the claim simply finalizes from the build-ready edge instead.
    //
    // SATELLITE-gated, not flag-gated: deferral is scoped to a draft whose
    // satellite is already linked to its building list (`peerlyPhoneListId`,
    // stamped by recordHold on the paid path) — a satellite link only exists
    // if entry decided to place a hold, so this never depends on a fresh flag
    // read and a flag flip after entry can't affect it. A draft with no link
    // — notably the free ($0) path, which places no hold and seeds no link —
    // is NOT deferred, so it is never silently stranded waiting for an edge
    // that cannot find it.
    const draft = await this.model.findFirst({
      where: { id: outreachId, campaignId },
      select: {
        phoneListId: true,
        outreachType: true,
        sourceDraftOutreachId: true,
        cardProposalKey: true,
        proposalKey: true,
        p2pSms: { select: { peerlyPhoneListId: true } },
      },
    })
    if (
      draft?.outreachType === OutreachType.p2p &&
      draft.phoneListId === null &&
      draft.p2pSms?.peerlyPhoneListId != null
    ) {
      this.logger.info(
        { outreachId, campaignId },
        'p2p finalize deferred: phone-list build not ready; the build-ready edge will finalize',
      )
      return 'deferred'
    }

    const sourceDraftId = draft?.sourceDraftOutreachId ?? null
    const claimed = await this.claimDraftForFinalize(
      outreachId,
      campaignId,
      chargeRef,
      {
        sourceDraftOutreachId: sourceDraftId,
        // A card's draft converted in place holds the key itself.
        cardProposalKey: draft?.cardProposalKey ?? draft?.proposalKey ?? null,
      },
    )
    // A redelivery of a draft the duplicate guard already refused: nothing is
    // left to record or redeem, the same outcome the first delivery returned.
    if (claimed === 'canceled') return 'duplicate_refused'
    if (!claimed) {
      // The send is booked. A failure after booking left the card's hand-off
      // undone, and only a redelivery reaches here to finish it.
      await this.drafts.takeCardKey(outreachId)
      if (sourceDraftId !== null) {
        await this.drafts.deleteSourceDraft(campaignId, sourceDraftId)
      }
      return 'deferred'
    }

    let outreach
    let duplicateOfId
    try {
      outreach = await this.model.findUniqueOrThrow({
        where: { id: outreachId },
        include: {
          voterFileFilter: true,
          campaign: { include: { user: true } },
        },
      })
      duplicateOfId =
        claimed.bookedSiblingId ?? (await this.findLiveDuplicateId(outreach))
    } catch (err) {
      // Hand the claim back: the stranded-draft sweep skips `pending`, and a
      // redelivery would only wait out the poll and throw.
      await this.model.updateMany({
        where: {
          id: outreachId,
          status: OutreachStatus.pending,
          projectId: null,
        },
        data: { status: OutreachStatus.pending_payment },
      })
      throw err
    }
    // The claim above matched a real campaignId — text/p2p finalize never
    // reaches an org-only (social) row, the only kind with no campaign.
    const campaign = outreach.campaign!
    const user = campaign.user

    if (duplicateOfId !== null) {
      await this.refuseDuplicateFinalize(outreach, duplicateOfId, chargeRef)
      return 'duplicate_refused'
    }

    let jobId: string
    try {
      jobId = await this.submitDraftToPeerly(outreach)
    } catch (err) {
      await this.model.updateMany({
        where: {
          id: outreachId,
          status: OutreachStatus.pending,
          projectId: null,
        },
        data: { status: OutreachStatus.pending_payment },
      })
      this.logger.error(
        { err, outreachId, campaignId: campaign.id, chargeRef },
        'P2P outreach finalize failed after payment',
      )
      if (user) {
        try {
          await this.notificationService.notifyFailure({
            user,
            campaign,
            createOutreachDto: {
              outreachType: outreach.outreachType,
              script: outreach.script ?? undefined,
              date: outreach.date?.toISOString(),
            },
            // Mirror OutreachNotificationInterceptor.classifyFailure: a 400
            // content rejection is the user's to fix, so CAS sees it labeled
            // validation, not as a vendor-step failure. Still notified — on
            // the paid path money was captured with nothing scheduled.
            step:
              err instanceof OutreachStepError
                ? err.step
                : err instanceof BadRequestException
                  ? 'validation'
                  : 'peerlyJobCreation',
            error: err,
          })
        } catch (notifyErr) {
          this.logger.error(
            { err: notifyErr, outreachId },
            'Finalize failure notification failed',
          )
        }
      }
      throw err
    }

    await this.model.update({
      where: { id: outreachId },
      data: { projectId: jobId },
    })
    await this.smsReviewJob.enqueue(outreachId, OutreachReviewTrigger.finalize)

    // A Campaign Manager card's key moves to the booked send, so the card
    // reads as sent. Last, so a failure here skips none of the launch steps
    // above it; a redelivery finishes it.
    const handOffCard = async () => {
      await this.drafts.takeCardKey(outreachId)
      if (outreach.sourceDraftOutreachId !== null) {
        await this.drafts.deleteSourceDraft(
          campaign.id,
          outreach.sourceDraftOutreachId,
        )
      }
    }

    await this.tryTrackCampaignScheduled(
      campaign.userId,
      outreachId,
      outreach.textCount,
    )

    const finalized = { ...outreach, projectId: jobId }
    // Materialization needs no user — a missing user record must not skip
    // the filter lock and interaction rows for a paid launch.
    await this.tryMaterializeOutreach(campaign, finalized)

    if (!user) {
      this.logger.error(
        { outreachId, campaignId: campaign.id },
        'Campaign has no user — skipping finalize notifications',
      )
      await handOffCard()
      return 'finalized'
    }

    await this.tryNotifySuccess(user, campaign, finalized, {
      audienceRequest: outreach.audienceRequest ?? undefined,
      campaignPlanDueDate: outreach.campaignPlanDueDate ?? undefined,
      textCount: outreach.textCount ?? undefined,
      billableTextCount: outreach.billableTextCount ?? undefined,
    })

    await handOffCard()
    return 'finalized'
  }

  /**
   * The campaign's other live send of the same message, if any. A retry after a
   * post-payment failure creates a second draft while the first is still
   * payable: Stripe later redelivers the first payment and both would reach
   * Peerly (ENG-11510). "Live" means already submitted (projectId stamped) and
   * not canceled or failed, so two drafts finalizing at once cannot both see
   * the other mid-claim and both refuse.
   */
  private async findLiveDuplicateId(
    outreach: Pick<
      Outreach,
      | 'id'
      | 'campaignId'
      | 'outreachType'
      | 'phoneListId'
      | 'script'
      | 'message'
      | 'date'
    >,
  ): Promise<number | null> {
    if (
      outreach.outreachType !== OutreachType.p2p ||
      outreach.campaignId === null ||
      outreach.phoneListId === null
    ) {
      return null
    }
    const duplicate = await this.model.findFirst({
      where: {
        id: { not: outreach.id },
        campaignId: outreach.campaignId,
        outreachType: OutreachType.p2p,
        phoneListId: outreach.phoneListId,
        script: outreach.script,
        message: outreach.message,
        date: outreach.date,
        projectId: { not: null },
        status: {
          in: [
            OutreachStatus.pending,
            OutreachStatus.in_progress,
            OutreachStatus.completed,
          ],
        },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    })
    return duplicate?.id ?? null
  }

  /**
   * Cancels a draft that would be a second copy of a live send, releasing the
   * payment (void the hold, or refund the charge) through the normal cancel
   * path. The claim is handed back on failure so a Stripe redelivery retries
   * the guard instead of leaving the draft stuck in `pending`.
   */
  private async refuseDuplicateFinalize(
    outreach: { id: number; campaignId: number | null },
    duplicateOfId: number,
    chargeRef?: string,
  ): Promise<void> {
    const campaignId = outreach.campaignId!
    this.logger.error(
      { outreachId: outreach.id, campaignId, duplicateOfId, chargeRef },
      'CRITICAL win sms duplicate send refused: the campaign already has a ' +
        'live send with the same script, phone list and date; releasing the ' +
        'payment instead of submitting a second copy (win-sms-critical alert)',
    )
    try {
      // The cancel refund resolves off the stored session, which the
      // post-purchase handler records only after finalize returns.
      if (chargeRef?.startsWith('cs_')) {
        await this.recordCheckoutSession(outreach.id, campaignId, chargeRef)
      }
      await this.cancelOutreach(outreach.id, campaignId, {
        canceledBy: `system:duplicate-send-guard:${duplicateOfId}`,
        byAdmin: true,
        // Finalize refuses before redemption, so this draft never applied
        // the offer; the live send owns the campaign's redemption.
        restoreFreeTexts: false,
      })
    } catch (err) {
      await this.model.updateMany({
        where: {
          id: outreach.id,
          status: OutreachStatus.pending,
          projectId: null,
        },
        data: { status: OutreachStatus.pending_payment },
      })
      this.logger.error(
        { err, outreachId: outreach.id, campaignId, duplicateOfId, chargeRef },
        'CRITICAL win sms duplicate send refusal could not release the ' +
          'payment; draft re-armed so a redelivery retries (win-sms-critical alert)',
      )
      throw err
    }
  }

  /**
   * Stamped BEFORE redemption, from the server's own numbers: the row's
   * billableTextCount is client-supplied at draft time and can be stale
   * (a browser that missed a promo restore sends the full count), and the
   * cancel path's promo restore keys on billable < textCount to tie
   * consumption to THIS row. Running the stamp first makes the invariant
   * one-directional — a consumed promo is always a stamped row — because
   * a stamp failure skips redemption and the webhook retry re-runs both.
   */
  async markFreeTextsConsumed(
    outreachId: number,
    campaignId: number,
  ): Promise<boolean> {
    const row = await this.model.findFirst({
      where: { id: outreachId, campaignId },
    })
    if (!row) {
      this.logger.error(
        { outreachId, campaignId },
        'markFreeTextsConsumed: no such row for this campaign — ' +
          'redemption must not proceed unstamped',
      )
      return false
    }
    if (row.textCount === null) {
      this.logger.error(
        { outreachId, campaignId },
        'markFreeTextsConsumed: textCount is null — billableTextCount ' +
          'cannot be stamped; redemption must not proceed unstamped',
      )
      return false
    }
    await this.model.update({
      where: { id: outreachId },
      data: {
        billableTextCount: Math.max(0, row.textCount - FREE_TEXTS_OFFER.COUNT),
      },
    })
    return true
  }

  /**
   * Takes the draft, or explains why this call has no work to do.
   *
   * True means this call owns the draft and must submit it. False means a
   * concurrent finalize already stamped a Peerly job, so the purchase is
   * fulfilled. `'canceled'` means the duplicate guard already refused it. Anything else throws, because a lost claim is not evidence the
   * work happened and the payment layer must not mark the purchase processed
   * on the strength of a lost race.
   *
   * The takeover is the case that used to be reported as a bare retryable
   * failure. A draft handed back to pending_payment means the winner failed
   * and released it, and the release is indistinguishable from a winner that
   * died mid-submission — so the old code threw an error naming neither, the
   * webhook answered Stripe 502, and the redelivery a few seconds later took
   * the draft and produced the real answer. Taking it here instead gets that
   * real answer in the same request: a vendor refusing the candidate's script
   * is permanent and acknowledges the webhook, while a genuinely transient
   * failure still throws and is still redelivered (ENG incident 94).
   */
  private async claimDraftForFinalize(
    outreachId: number,
    campaignId: number,
    chargeRef: string | undefined,
    lineage: Pick<Outreach, 'sourceDraftOutreachId' | 'cardProposalKey'>,
  ): Promise<{ bookedSiblingId: number | null } | false | 'canceled'> {
    const where = {
      id: outreachId,
      campaignId,
      status: OutreachStatus.pending_payment,
    }
    const data = { status: OutreachStatus.pending }
    // Two sends built from one card or saved draft can both be paid (a
    // second tab, a card reopened on its draft). Their claims are
    // serialized per card, else per draft, and a send claimed after a
    // sibling is refused as a duplicate.
    const lineageWhere = sameLineage(lineage)
    // Both locks, in a fixed order: a send from before cardProposalKey
    // existed locks only its draft, and must still serialize against a
    // newer send of the same draft that also carries the card.
    const lockKeys = [
      ...(lineage.sourceDraftOutreachId !== null
        ? [`source_draft:${lineage.sourceDraftOutreachId}`]
        : []),
      ...(lineage.cardProposalKey !== null
        ? [`card:${lineage.cardProposalKey}`]
        : []),
    ]
    const claim = () =>
      lineageWhere.length === 0
        ? this.model
            .updateMany({ where, data })
            .then(({ count }) => ({ count, bookedSiblingId: null }))
        : this.client.$transaction(async (tx) => {
            for (const lockKey of lockKeys) {
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`
            }
            const sibling = await tx.outreach.findFirst({
              where: {
                campaignId,
                OR: lineageWhere,
                id: { not: outreachId },
                status: { notIn: UNBOOKED_STATUSES },
              },
              select: { id: true },
            })
            const { count } = await tx.outreach.updateMany({ where, data })
            return { count, bookedSiblingId: sibling?.id ?? null }
          })
    // One takeover only. A second lost claim means something else is racing
    // us, and a redelivery is a better place to resolve that than a loop.
    for (let takeovers = 0; ; takeovers++) {
      const claimed = await claim()
      if (claimed.count > 0) {
        return { bookedSiblingId: claimed.bookedSiblingId }
      }

      const observed = await this.awaitConcurrentFinalize(
        outreachId,
        campaignId,
      )
      if (observed === 'finalized') return false
      if (observed === 'canceled') return 'canceled'
      if (observed === 'rearmed' && takeovers === 0) continue

      this.logger.error(
        { outreachId, campaignId, observed, chargeRef },
        'P2P outreach finalize failed after payment',
      )
      throw new OutreachStepError(
        'peerlyJobCreation',
        new Error(
          `Outreach ${outreachId} was not finalized (${observed}): ` +
            (observed === 'missing'
              ? `no draft with this id belongs to campaign ${campaignId}`
              : observed === 'rearmed'
                ? 'a concurrent finalize failed and the retake lost the claim too'
                : 'a concurrent finalize is still in flight'),
        ),
      )
    }
  }

  /**
   * Watches the draft while whoever won the claim works on it.
   *
   * `finalized` — a stamped projectId, the only proof of fulfillment.
   * `rearmed`   — back at pending_payment: the winner failed and released it.
   * `canceled`  — terminal: the duplicate guard refused it and released the
   *               payment, so a redelivery has nothing left to do.
   * `missing`   — no such draft for this campaign (a client-supplied id).
   * `inFlight`  — still held after the poll window.
   */
  private async awaitConcurrentFinalize(
    outreachId: number,
    campaignId: number,
  ): Promise<'finalized' | 'canceled' | 'rearmed' | 'missing' | 'inFlight'> {
    // Covers the winner's inline Peerly submission (~10s worst case observed).
    const POLL_ATTEMPTS = 30
    const POLL_INTERVAL_MS = 1000

    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
      const row = await this.model.findFirst({
        where: { id: outreachId, campaignId },
        select: { status: true, projectId: true },
      })
      if (!row) return 'missing'
      if (row.projectId) return 'finalized'
      if (row.status === OutreachStatus.canceled) return 'canceled'
      if (row.status === OutreachStatus.pending_payment) return 'rearmed'
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    }

    return 'inFlight'
  }

  // Also the CAS console's resubmit (OutreachSmsAdminService.resubmit): a
  // send whose every message failed is rebuilt here from the same stored row.
  async submitDraftToPeerly(outreach: Outreach): Promise<string> {
    if (
      !outreach.imageUrl ||
      !outreach.phoneListId ||
      !outreach.script ||
      !outreach.identityId
    ) {
      throw new OutreachStepError(
        'validation',
        new Error('Draft outreach is missing fields required for Peerly'),
      )
    }

    const imageKey = decodeURIComponent(
      new URL(outreach.imageUrl).pathname.slice(1),
    )
    const image = await this.s3.getFileBytesWithContentType(
      ASSET_DOMAIN,
      imageKey,
    )
    if (!image) {
      throw new OutreachStepError(
        'peerlyMediaUpload',
        new Error(`Draft image not found in S3: ${imageKey}`),
      )
    }

    const agentIds = await this.peerlyAgents.agentIdsForCampaign(
      outreach.campaignId!,
    )

    try {
      return await this.peerlyP2pJobService.createPeerlyP2pJob({
        // p2p drafts are always campaign-scoped — only social outreach can
        // be org-only (outreach.prisma).
        campaignId: outreach.campaignId!,
        listId: outreach.phoneListId,
        imageInfo: {
          fileStream: image.bytes,
          fileName: imageKey.split('/').pop() ?? 'outreach-image',
          mimeType: image.contentType ?? 'image/jpeg',
          title: outreach.title ?? undefined,
        },
        scriptText: outreach.script,
        identityId: outreach.identityId,
        name: outreach.name ?? undefined,
        didState: outreach.didState ?? undefined,
        didNpaSubset: outreach.didNpaSubset,
        // Legacy drafts created before scheduledLocalDate existed carry
        // only the UTC instant, whose sliced day is one late for evening
        // US sends — unscheduled (Peerly holds P2P jobs for canvassers
        // anyway) beats a wrong-day send for that transient set.
        scheduledDate: outreach.scheduledLocalDate ?? undefined,
        scheduledStartTime: outreach.scheduledLocalTime ?? undefined,
        agentIds,
      })
    } catch (err) {
      // Peerly content rejections (400) are the user's to fix — propagate
      // as their natural HttpException per outreachStepError.ts.
      if (err instanceof BadRequestException) {
        throw err
      }
      throw new OutreachStepError('peerlyJobCreation', err)
    }
  }

  // The send terminal for the SMS channel, emitted once per purchase: the
  // pending_payment -> pending claim in finalizeOutreachPurchase already
  // returned for every replay, so a Stripe webhook retry never reaches this.
  // Keyed on campaign.userId rather than the loaded `user` relation, so a
  // missing user record does not silently drop the OKR signal the way it
  // skips the notifications. Awaited with the catch inside (the house pattern
  // here and in the robocall services) rather than left floating: a floating
  // emit resolves after the caller returns, which makes the event's own tests
  // race the assertion. A Segment failure still cannot fail the request.
  private async tryTrackCampaignScheduled(
    userId: number,
    outreachId: number,
    textCount: number | null,
  ) {
    try {
      await this.analytics.track(
        userId,
        EVENTS.Outreach.CampaignScheduled,
        {
          channel: 'sms',
          // `medium` is the cross-event channel vocabulary (contracts'
          // TaskChannel). `channel` stays for the charts already on it.
          medium: 'text',
          outreachId,
          recipientCount: textCount ?? undefined,
        },
        undefined,
        `${outreachId}:campaign_scheduled`,
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId },
        'Outreach campaign scheduled emit failed',
      )
    }
  }

  // Materializes the outreach's resolved saved filter into per-recipient
  // ContactInteraction<channel> rows and locks the filter. Best-effort like
  // tryNotifySuccess: the rows are the audit trail, but a materialization
  // failure must not fail the outreach that was already persisted.
  private async tryMaterializeOutreach(
    campaign: Campaign,
    outreach: Awaited<ReturnType<OutreachService['createRecord']>>,
  ) {
    try {
      await this.materializationService.materializeOutreach(campaign, outreach)
    } catch (err) {
      this.logger.error(
        {
          err,
          outreachId: outreach.id,
          filterId: outreach.voterFileFilterId,
        },
        'Outreach list materialization failed',
      )
    }
  }

  private async tryNotifySuccess(
    user: User,
    campaign: Campaign,
    outreach: Awaited<ReturnType<OutreachService['createRecord']>>,
    notificationMeta: Pick<
      CreateOutreachSchema,
      | 'audienceRequest'
      | 'campaignPlanDueDate'
      | 'textCount'
      | 'billableTextCount'
    >,
  ) {
    try {
      await this.notificationService.notifySuccess({
        user,
        campaign,
        outreach,
        audienceRequest: notificationMeta.audienceRequest,
        campaignPlanDueDate: notificationMeta.campaignPlanDueDate,
        textCount: notificationMeta.textCount,
        billableTextCount: notificationMeta.billableTextCount,
      })
    } catch (err) {
      this.logger.error(
        { err, outreachId: outreach.id, campaignId: campaign.id },
        'CAS success notification failed',
      )
    }
  }

  /** Persists a single outreach record. Used by both non-P2P and P2P flows. */
  private async createRecord(
    campaign: Campaign,
    // scheduledLocalDate is server-derived at draft creation, never client
    // input — hence the widening rather than a schema field.
    createOutreachDto: CreateOutreachSchema & {
      scheduledLocalDate?: string
      cardProposalKey?: string
    },
    imageUrl?: string,
    identityId?: string,
  ) {
    // draft is a flow selector, not an Outreach column.
    const outreachData = { ...createOutreachDto }
    delete outreachData.draft
    // draftOutreachId likewise: the resume path consumes it, and Prisma would
    // reject it as an unknown column.
    delete outreachData.draftOutreachId
    const data = {
      ...outreachData,
      organizationSlug: campaign.organizationSlug,
      ...(imageUrl ? { imageUrl } : {}),
      ...(identityId ? { identityId } : {}),
      ...(outreachData.proposalKey !== undefined && {
        cardProposalKey: outreachData.proposalKey,
      }),
    }
    const include = { voterFileFilter: true }
    return outreachData.proposalKey === undefined
      ? await this.model.create({ data, include })
      : await createUnderProposalKey(
          this.client,
          {
            proposalKey: outreachData.proposalKey,
            organizationSlug: campaign.organizationSlug,
            outreachType: outreachData.outreachType,
          },
          (tx, supersededDraftId) =>
            tx.outreach.create({
              data: {
                ...data,
                ...(supersededDraftId !== null && {
                  sourceDraftOutreachId: supersededDraftId,
                }),
              },
              include,
            }),
          (id) => this.model.findUniqueOrThrow({ where: { id }, include }),
        )
  }

  // Scoped by organizationSlug, not campaignId: archiving is an
  // organization-level action on the history drawer, and the response reads
  // back the persisted row rather than trusting the request's `archived`
  // flag.
  async setArchived(
    id: number,
    organizationSlug: string,
    archived: boolean,
  ): Promise<{ id: number; archivedAt: Date | null }> {
    const claimed = await this.model.updateMany({
      // A LEGACY row carries a null `organizationSlug` and resolves its org
      // through the campaign join instead — the schema says so on that column
      // ("legacy rows resolve their org via the campaignId join; no
      // backfill"), and `voterFileFilter.service.ts` already scopes this way.
      //
      // Scoping on the column alone matched zero rows for every one of them,
      // so archive 404'd on exactly the population that needs it: a
      // pre-VO-2.0 request submitted, never fulfilled, and now unremovable.
      // Tenancy is unchanged — a null-slug row still has to hang off a
      // campaign in the caller's own org.
      where: {
        id,
        OR: [
          { organizationSlug },
          { organizationSlug: null, campaign: { organizationSlug } },
        ],
      },
      data: { archivedAt: archived ? new Date() : null },
    })
    if (claimed.count === 0) {
      throw new NotFoundException('Outreach not found')
    }
    return this.model.findUniqueOrThrow({
      where: { id },
      select: { id: true, archivedAt: true },
    })
  }

  /**
   * The failure counterpart of finalizeOutreachPurchase, reached from the
   * checkout.session.async_payment_failed webhook: a delayed payment (ACH)
   * behind a checkout that completed 'unpaid' will never settle, so the draft
   * the completion deferred would otherwise sit hidden in pending_payment
   * forever. Claimed with the same CAS shape as finalize and additionally
   * guarded on projectId, so a draft a concurrent finalize already sent to
   * Peerly is never marked failed; a redelivery finds no row to claim and
   * notifies nobody twice.
   */
  async failOutreachPurchase(
    outreachId: number,
    campaignId: number,
    checkoutSessionId: string,
  ): Promise<void> {
    const claimed = await this.model.updateMany({
      where: {
        id: outreachId,
        campaignId,
        status: OutreachStatus.pending_payment,
        projectId: null,
      },
      data: { status: OutreachStatus.failed },
    })
    if (claimed.count === 0) {
      return
    }

    const outreach = await this.model.findUniqueOrThrow({
      where: { id: outreachId },
      include: { campaign: { include: { user: true } } },
    })
    // The claim matched a real campaignId, so this is a p2p draft with a
    // campaign; only org-only social rows have none.
    const campaign = outreach.campaign!
    const user = campaign.user
    if (!user) {
      return
    }

    try {
      await this.notificationService.notifyFailure({
        user,
        campaign,
        createOutreachDto: {
          outreachType: outreach.outreachType,
          script: outreach.script ?? undefined,
          date: outreach.date?.toISOString(),
        },
        step: 'payment',
        error: new Error(
          `Bank payment did not settle for checkout session ${checkoutSessionId}`,
        ),
      })
    } catch (err) {
      this.logger.error(
        { err, outreachId, campaignId },
        'Payment-failed CAS notification failed',
      )
    }

    try {
      await this.emailService.sendEmail({
        to: user.email,
        subject: 'Your text payment did not go through',
        message: paymentFailedEmailBody(user, outreach.date),
      })
    } catch (err) {
      this.logger.error(
        { err, outreachId, campaignId },
        'Payment-failed candidate email failed',
      )
    }
  }

  // Durable payment link for cancel-before-send. Idempotent by shape (same
  // session id on every webhook retry); scoped to the paying campaign like
  // finalize, since outreachId rides in client-influenced metadata.
  async recordCheckoutSession(
    outreachId: number,
    campaignId: number,
    checkoutSessionId: string,
  ): Promise<void> {
    await this.model.updateMany({
      where: { id: outreachId, campaignId },
      data: { stripeCheckoutSessionId: checkoutSessionId },
    })
  }

  /**
   * The zero-amount counterpart of recordCheckoutSession: a send the
   * free-texts offer covered has no Stripe session, so nothing on the row
   * would otherwise distinguish it from a draft nobody ever purchased. The
   * CAS approval gate reads this, so it has to be a written fact.
   */
  async recordFreePurchase(
    outreachId: number,
    campaignId: number,
    freeSessionId: string,
  ): Promise<void> {
    await this.model.updateMany({
      where: { id: outreachId, campaignId },
      data: { freePurchaseSessionId: freeSessionId },
    })
  }

  /**
   * Cancel-before-send (product decision: permanent, vendor job deleted,
   * automatic refund). Cancelable = status `pending` (the
   * scheduled-not-started state finalize leaves a paid campaign in), plus
   * an UNBOOKED p2p row the completion sweep ratcheted to `in_progress` on
   * its send day — nothing sends without a booking, so it is no more
   * started than a pending row. Staff (`attribution.byAdmin`) may also
   * cancel a booked send at any point before it completes; a candidate may
   * not once its send time arrives. A `completed` row is never refundable
   * here.
   *
   * Ordering is the failure policy. The row is CLAIMED first (finalize's
   * updateMany-as-CAS pattern, its current status → `canceled`), so the
   * hourly completion sweep can never advance it mid-cancel — canceled rows
   * are outside the sweep's candidate set. The vendor delete runs second —
   * if it fails, the claim is reverted and the user keeps their campaign.
   * The refund runs third — if IT fails, the claim is reverted too, so the
   * row deliberately reads its original status: the cancel CTA stays live,
   * and a retry re-runs every step safely (the claim is atomic, the vendor
   * delete treats already-deleted as done, and the refund's idempotency key
   * is stable per outreach, so it can neither be lost nor doubled).
   */
  async cancelOutreach(
    outreachId: number,
    campaignId: number,
    attribution?: {
      canceledBy: string
      byAdmin: boolean
      // False when the caller knows this send never applied the free-texts
      // offer (the duplicate guard cancels before redemption), so the
      // shared-body promo restore must not hand one back off the campaign's
      // redeemed state, which another send of the campaign may own.
      restoreFreeTexts?: boolean
    },
  ): Promise<{ outreach: Outreach; refunded: boolean }> {
    const outreach = await this.model.findFirst({
      where: { id: outreachId, campaignId },
    })
    if (!outreach) {
      throw new NotFoundException('Outreach not found')
    }
    // A robocall's send/capture lifecycle runs off its satellite settleState,
    // not the spine status, so canceling means unwinding the hold and marking
    // the satellite, not just flipping the spine — delegated to
    // OutreachRobocallCancelService, which voids the hold, restores the promo
    // and refuses a run that has already dialed.
    if (outreach.outreachType === OutreachType.robocall) {
      return this.robocallCancel.cancel(outreachId, campaignId, attribution)
    }
    // Win SMS hold model: a p2p row that carries an OutreachP2pSms satellite runs
    // its money off the satellite settleState (hold → capture → refund), so
    // canceling means voiding the hold or refunding the captured charge off the
    // satellite intent — not the shared checkout-session refund below. Delegated
    // like the robocall branch, never a fork of the shared body (which would
    // regress Serve + the immediate-charge path). Gated on the satellite's
    // EXISTENCE, not the flag: once a row IS a hold its money guards apply even
    // if `win_sms_hold_billing` is since turned off for this user, so the flag
    // can never strand held money. A non-satellite p2p row has no satellite
    // here and falls through to the unchanged shared body.
    if (outreach.outreachType === OutreachType.p2p) {
      const satellite = await this.client.outreachP2pSms.findUnique({
        where: { outreachId },
        select: { outreachId: true },
      })
      if (satellite) {
        return this.p2pSmsCancel.cancel(outreachId, campaignId, attribution)
      }
    }
    if (outreach.status === OutreachStatus.canceled) {
      return { outreach, refunded: false }
    }
    const byAdmin = attribution?.byAdmin === true
    const bookedToSend =
      outreach.approvedAt !== null || outreach.canvassRequestedAt !== null
    // The completion sweep moves a p2p row to `in_progress` at the UTC start
    // of its send day whether or not it was booked, which would otherwise
    // defeat the unbooked-row rule below on exactly the day staff need it
    // (prod outreach 85286, 2026-10-15). Staff cancel booked sends from the
    // console too: they unbook through our portal, not Peerly, so the
    // booking refusals below are the candidate's alone. Scoped to p2p: a
    // Serve text reads `in_progress` once its delivery handoff has claimed
    // the send.
    const cancelableInProgress =
      outreach.status === OutreachStatus.in_progress &&
      outreach.outreachType === OutreachType.p2p &&
      (byAdmin || !bookedToSend)
    if (outreach.status !== OutreachStatus.pending && !cancelableInProgress) {
      throw new BadRequestException('Only scheduled texts can be canceled')
    }
    if (!byAdmin) {
      // Cancel is available up to the scheduled send, not through it: once
      // the send time arrives canvassers may be texting, and a candidate
      // deleting the vendor job mid-send is not a cancel, it is a mess
      // (product decision 2026-09-02). That mess is only possible for a
      // BOOKED send — nothing sends without the approve gate's canvasser
      // booking — so an unbooked row past its date is dead, not mid-send,
      // and must stay cancelable: the guard otherwise strands it in Awaiting
      // Review with the payment unrefundable (QA 2026-09-10, outreach 81412).
      if (
        bookedToSend &&
        outreach.date &&
        !isBefore(new Date(), outreach.date)
      ) {
        throw new BadRequestException(
          'This text has reached its send time and can no longer be ' +
            'canceled',
        )
      }
      // Staff can book canvassers by hand in Peerly, which stamps nothing on
      // this row, so past the send time the live job decides. A failed read
      // refuses: deleting a job we could not check may be deleting a live
      // send. A dateless row counts as past it: the sweep only moves a row to
      // `in_progress` once Peerly's start day has begun, so a dateless one is
      // on its send day with no time of ours to compare, possibly hand-booked.
      const pastSendTime =
        outreach.date === null || !isBefore(new Date(), outreach.date)
      if (cancelableInProgress && outreach.projectId && pastSendTime) {
        let job: PeerlyJob
        try {
          job = await this.peerlyP2pJobService.getJob(outreach.projectId)
        } catch (err) {
          this.logger.error(
            { err, outreachId },
            'Cancel could not read the Peerly job to confirm it is unbooked',
          )
          throw new BadGatewayException(
            'Could not confirm with the texting vendor that this text ' +
              'is not booked to send. Try canceling again.',
          )
        }
        if (hasPeerlyCanvassersBooked(job)) {
          throw new BadRequestException(
            'This text has reached its send time and can no longer be ' +
              'canceled',
          )
        }
      }
    }

    const claimedFrom = cancelableInProgress
      ? OutreachStatus.in_progress
      : OutreachStatus.pending
    // For a candidate the booking guard keeps an approve that lands after
    // the read above from being canceled out from under it mid-send. Staff
    // may cancel a booked send, so their claim only serializes on status.
    const claimed = await this.model.updateMany({
      where: {
        id: outreachId,
        status: claimedFrom,
        ...(cancelableInProgress && !byAdmin
          ? { approvedAt: null, canvassRequestedAt: null }
          : {}),
      },
      data: {
        status: OutreachStatus.canceled,
        canceledAt: new Date(),
        canceledBy: attribution?.canceledBy ?? null,
        canceledByAdmin: attribution?.byAdmin ?? false,
      },
    })
    if (claimed.count === 0) {
      const current = await this.model.findFirstOrThrow({
        where: { id: outreachId, campaignId },
      })
      if (current.status === OutreachStatus.canceled) {
        return { outreach: current, refunded: false }
      }
      throw new BadRequestException('Only scheduled texts can be canceled')
    }

    // A revert failure must never replace the error that triggered it: the
    // row would sit `canceled` with the cancel unfinished, and the
    // idempotent early-return would make every retry silently succeed —
    // for the refund path, with the user's money never returned.
    const revertClaim = async (cause: string) => {
      try {
        await this.model.update({
          where: { id: outreachId },
          data: {
            status: claimedFrom,
            canceledAt: null,
            canceledBy: null,
            canceledByAdmin: false,
          },
        })
      } catch (revertErr) {
        this.logger.error(
          { err: revertErr },
          `revertClaim failed for outreach ${outreachId} after ${cause}; ` +
            'row is stuck canceled with the cancel unfinished — manual ' +
            'intervention required',
        )
      }
    }

    if (outreach.projectId) {
      try {
        await this.peerlyP2pJobService.deleteJob(outreach.projectId)
      } catch (error) {
        await revertClaim('vendor delete failure')
        throw error
      }
    }

    let refunded = false
    if (outreach.stripeCheckoutSessionId) {
      try {
        const session = await this.stripeService.retrieveCheckoutSession(
          outreach.stripeCheckoutSessionId,
        )
        const paymentIntentId =
          typeof session.payment_intent === 'string'
            ? session.payment_intent
            : session.payment_intent?.id
        if (paymentIntentId) {
          // Keyed on the payment: outreach ids repeat across PR previews,
          // which share one Stripe account.
          await this.stripeService.refundPaymentIntent(
            paymentIntentId,
            `outreach-cancel-${paymentIntentId}`,
          )
          refunded = true
        }
      } catch (error) {
        this.logger.error(
          { err: error },
          `Refund failed canceling outreach ${outreachId}; claim reverted so cancel can retry`,
        )
        await revertClaim('refund failure')
        throw new BadGatewayException(
          'The refund could not be processed. Try canceling again.',
        )
      }
    }

    // Canceling returns what the send consumed: a row whose billable count
    // ran below its text count spent free-promo texts, so the offer is
    // restored for the campaign's next send (product decision 2026-09-03).
    // Guarded on the redeemed state, so a cancel retry cannot double-grant,
    // and a later full-price campaign (billable == textCount) never
    // triggers it. A restore failure reverts the claim and rethrows like
    // the refund path: a cancelled row cannot be retried (the idempotent
    // early-return wins), so swallowing here would lose the promo for
    // good. The vendor delete and refund are idempotent on retry.
    const consumedFreeTexts =
      attribution?.restoreFreeTexts !== false &&
      outreach.textCount !== null &&
      outreach.billableTextCount !== null &&
      outreach.billableTextCount < outreach.textCount
    if (consumedFreeTexts) {
      try {
        await this.client.campaign.updateMany({
          where: {
            id: campaignId,
            hasFreeTextsOffer: false,
            freeTextsOfferRedeemedAt: { not: null },
          },
          data: {
            hasFreeTextsOffer: true,
            freeTextsOfferRedeemedAt: null,
          },
        })
      } catch (err) {
        this.logger.error(
          { err, outreachId, campaignId },
          `Free-texts restore failed canceling outreach ${outreachId}; ` +
            'claim reverted so cancel can retry',
        )
        await revertClaim('promo restore failure')
        throw err
      }
    }

    // Plan credit reserved for the send goes back with the refund. A no-op
    // for a send that reserved none; a failure reverts the claim like the
    // restore above, since a cancelled row cannot be retried.
    try {
      await this.credits.release(outreachId)
    } catch (err) {
      this.logger.error(
        { err, outreachId, campaignId },
        `Credit release failed canceling outreach ${outreachId}; ` +
          'claim reverted so cancel can retry',
      )
      await revertClaim('credit release failure')
      throw err
    }

    // The cancel notice (CAS request 2026-09-09), covering both the
    // candidate route and the admin console: best-effort, after the cancel
    // fully committed — a Slack failure must never fail or retry a
    // completed cancel.
    try {
      const notifRow = await this.model.findFirst({
        where: { id: outreachId },
        include: { voterFileFilter: true },
      })
      const campaignWithUser = await this.client.campaign.findFirst({
        where: { id: campaignId },
        include: { user: true },
      })
      if (notifRow && campaignWithUser?.user) {
        await this.notificationService.notifyCanceled({
          user: campaignWithUser.user,
          campaign: campaignWithUser,
          outreach: notifRow,
          textCount: notifRow.textCount ?? undefined,
          billableTextCount: notifRow.billableTextCount ?? undefined,
          canceledByAdmin: attribution?.byAdmin ?? false,
        })
      }
    } catch (err) {
      this.logger.error(
        { err, outreachId, campaignId },
        'Cancel Slack notice failed; the cancel itself is unaffected',
      )
    }

    const updated = await this.model.findFirstOrThrow({
      where: { id: outreachId, campaignId },
    })
    return { outreach: updated, refunded }
  }

  /**
   * Live receipt read for a paid campaign. No local payment snapshot
   * exists — the row only stores the checkout session id — so the card and
   * receipt URL come from Stripe on every read. Free-texts rows never
   * record a session, so they 404 here; a Stripe failure is a 502, never
   * an empty receipt.
   */
  async getOutreachReceipt(
    outreachId: number,
    campaignId: number,
  ): Promise<OutreachReceipt> {
    const outreach = await this.model.findFirst({
      where: { id: outreachId, campaignId },
    })
    if (!outreach?.stripeCheckoutSessionId) {
      throw new NotFoundException('No receipt for this outreach')
    }
    let session: Awaited<
      ReturnType<StripeService['retrieveCheckoutSessionWithCharge']>
    >
    try {
      session = await this.stripeService.retrieveCheckoutSessionWithCharge(
        outreach.stripeCheckoutSessionId,
      )
    } catch (error) {
      this.logger.error(
        { err: error },
        `Receipt read failed for outreach ${outreachId}`,
      )
      throw new BadGatewayException('Could not load the receipt from Stripe')
    }
    const paymentIntent =
      typeof session.payment_intent === 'object' ? session.payment_intent : null
    const charge =
      paymentIntent && typeof paymentIntent.latest_charge === 'object'
        ? paymentIntent.latest_charge
        : null
    const card = charge?.payment_method_details?.card
    // A session without an amount is not a $0 receipt — the UI reads 0 as
    // "Free". The documented contract is 502-or-real-receipt.
    if (session.amount_total == null) {
      throw new BadGatewayException(
        'Stripe session has no amount; receipt unavailable',
      )
    }
    return {
      // DOLLARS, matching the checkout-session endpoint convention.
      amount: session.amount_total / 100,
      cardBrand: card?.brand ?? null,
      cardLast4: card?.last4 ?? null,
      receiptUrl: charge?.receipt_url ?? null,
      paidAt: charge?.created
        ? new Date(charge.created * 1000).toISOString()
        : null,
    }
  }

  // Counts only (reply content never leaves the CRM). The per-recipient
  // interaction rows are the source when they exist; a campaign that
  // predates recipient capture falls back to the purchase-time count.
  //
  // Scoped the way findByScope below is scoped, for the same reason: a Win
  // row carries BOTH campaignId and organizationSlug, so the Serve scope has
  // to pin `campaignId: null` or an org that holds a Campaign and an
  // ElectedOffice would read its Win results through the Serve route
  // (ENG-10976). The counts themselves need no surface branch —
  // ContactInteractionText is organizationSlug-scoped already and the shared
  // ingest writes both products' reply and opt-out events onto it.
  async getSmsResults(
    outreachId: number,
    scope: OutreachScope,
  ): Promise<SmsOutreachResults> {
    const outreach = await this.model.findFirst({
      where: { id: outreachId, ...scope },
    })
    if (!outreach) {
      throw new NotFoundException('Outreach not found')
    }
    if (
      outreach.outreachType !== OutreachType.p2p &&
      outreach.outreachType !== OutreachType.text
    ) {
      throw new BadRequestException(
        'Results are only available for text campaigns',
      )
    }
    if (outreach.managedCivicPanelId !== null) {
      return this.managedPanelResults(outreach.managedCivicPanelId)
    }
    const [recipients, responded, optedOut, delivery] = await Promise.all([
      this.client.contactInteractionText.count({ where: { outreachId } }),
      // One status per person, their last: an opt-out ends the conversation,
      // so anyone who opted out counts there and nowhere else.
      this.client.contactInteractionText.count({
        where: { outreachId, respondedAt: { not: null }, optedOutAt: null },
      }),
      this.client.contactInteractionText.count({
        where: { outreachId, optedOutAt: { not: null } },
      }),
      this.client.outreachSmsDelivery.findUnique({ where: { outreachId } }),
    ])
    const contacts =
      recipients > 0
        ? recipients
        : (outreach.billableTextCount ?? outreach.textCount ?? 0)
    // Peerly reports receipts per message, for the whole job, and never per
    // person, while a send's messages include every follow-up. So the share of
    // messages that failed is applied to the people texted, and capped at the
    // people with no reply and no opt-out, since anyone who wrote back was
    // reached.
    const receipts = delivery
      ? delivery.delivered + delivery.failed + delivery.unconfirmed
      : 0
    const notDelivered = delivery
      ? Math.min(
          receipts > 0
            ? Math.round((contacts * delivery.failed) / receipts)
            : 0,
          Math.max(0, contacts - responded - optedOut),
        )
      : null
    return { contacts, responded, optedOut, notDelivered }
  }

  // A managed civic panel's row counts every wave's send as one campaign.
  // Serve texts have no delivery receipts, so notDelivered is unknown.
  private async managedPanelResults(
    managedCivicPanelId: string,
  ): Promise<SmsOutreachResults> {
    const sendIds = await this.managedPanelRows.sendIds(managedCivicPanelId)
    const outreachId = { in: sendIds }
    const [contacts, responded, optedOut] = await Promise.all([
      this.client.contactInteractionText.count({ where: { outreachId } }),
      this.client.contactInteractionText.count({
        where: { outreachId, respondedAt: { not: null }, optedOutAt: null },
      }),
      this.client.contactInteractionText.count({
        where: { outreachId, optedOutAt: { not: null } },
      }),
    ])
    return { contacts, responded, optedOut, notDelivered: null }
  }

  // Shared list query behind both scoped list readers below. Win rows carry
  // BOTH campaignId and organizationSlug (createRecord copies the campaign
  // org's slug), so the Serve scope must pin campaignId: null — an org that
  // holds a Campaign and an ElectedOffice (the post-election transition)
  // would otherwise leak its Win history onto the Serve list (ENG-10976).
  //
  // Door-knocking rows collapse into their campaign anchor (many turfs → one
  // history row) after the base query: an anchor points at itself via
  // `campaignOutreachId IS NULL` and siblings point at that anchor's id, so
  // grouping by `COALESCE(campaignOutreachId, id)` reads both. The anchor
  // row is kept whole (name, dates, script), and its response carries a
  // `turfCount` alongside — the history badge reads that.
  private async findByScope(scope: OutreachScope) {
    const rows = await this.findMany({
      where: {
        ...scope,
        ...notAManagedPanelSend,
        // Unpaid drafts are an implementation detail of the purchase flow.
        // Prisma's `not` also excludes NULL, so nullable legacy rows need the
        // explicit OR branch. The hold_failed branch is the one exception: a
        // robocall whose hold was declined sits at pending_payment but is a
        // real, recoverable send — the candidate updates their card and
        // resends from here — so it has to surface in history rather than hide
        // like an abandoned draft.
        OR: [
          { status: { not: OutreachStatus.pending_payment } },
          { status: null },
          { robocall: { settleState: RobocallSettleState.hold_failed } },
        ],
      },
      // Select only the detail's minimal robocall block
      // (OutreachRobocallDetailSchema) rather than loading the satellite's
      // billing/settlement columns onto every history row: the row needs
      // settleState to flag a failed payment and the resume fields to re-enter
      // the flow, nothing else.
      include: {
        voterFileFilter: true,
        robocall: {
          select: {
            audioKey: true,
            callbackNumber: true,
            billableCount: true,
            settleState: true,
          },
        },
        // A paused email keeps its spine at in_progress, so the history label
        // needs the satellite's pauseReason to read Paused rather than
        // Sending (ENG-11894).
        email: { select: { pauseReason: true } },
      },
    })

    // When each text's first reply came in. Fulfilment can text before the
    // day a send was scheduled for, and a reply proves it was out, so the
    // history dates a send no later than its first reply.
    const textIds = rows
      .filter(
        (row) =>
          row.outreachType === OutreachType.text ||
          row.outreachType === OutreachType.p2p,
      )
      .map((row) => row.id)
    const firstReplies =
      textIds.length === 0
        ? []
        : await this.client.pollIndividualMessage.groupBy({
            by: ['outreachId'],
            where: {
              outreachId: { in: textIds },
              sender: PollIndividualMessageSender.CONSTITUENT,
            },
            _min: { sentAt: true },
          })
    const firstReplyAt = new Map(
      firstReplies.map((group) => [group.outreachId, group._min.sentAt]),
    )

    // Prisma yields `null` for a row with no robocall or email satellite; the
    // list contract carries both blocks as optional, so normalize null to
    // undefined.
    const panelViews = await this.managedPanelRows.views(rows)
    const withRobocall = rows.map(({ robocall, email, ...row }) => ({
      ...row,
      ...panelViews.get(row.id),
      firstReplyAt: firstReplyAt.get(row.id) ?? null,
      robocall: robocall ?? undefined,
      email: email ?? undefined,
    }))

    return collapseDoorKnockingCampaigns(withRobocall)
  }

  async findByCampaignId(campaignId: number) {
    const outreachCampaigns = await this.findByScope({ campaignId })

    if (!outreachCampaigns.length) {
      throw new NotFoundException(
        `No outreach campaigns found for campaign ID ${campaignId}`,
      )
    }

    return outreachCampaigns
  }

  // Serve list: no "empty is 404" quirk (a fresh org legitimately has no
  // history yet) and no p2pJob decoration (Serve never runs P2P texting) —
  // the Win controller keeps that decoration on top of the shared query.
  async findByOrganizationSlug(organizationSlug: string) {
    return this.findByScope({ organizationSlug, campaignId: null })
  }

  // Scoped by organizationSlug rather than campaignId: a proposal can come
  // out of either product's chat, and a Serve row carries no campaign at all.
  // No legacy null-slug branch the way setArchived needs one — proposalKey
  // only exists on rows written after the column did.
  // A text holds its key from the draft on, and is not sent until it is
  // paid for, so an unpaid draft reads as nothing sent yet. Win's build-mode
  // `draft` is unpaid too.
  async findByProposalKey(proposalKey: string, organizationSlug: string) {
    return this.model.findFirst({
      where: {
        proposalKey,
        organizationSlug,
        status: { notIn: UNSENT_PROPOSAL_STATUSES },
      },
      include: { voterFileFilter: true },
    })
  }

  // A card's saved text: the draft holds the key until the send built from
  // it is paid for.
  async findDraftByProposalKey(proposalKey: string, organizationSlug: string) {
    return this.model.findFirst({
      where: {
        proposalKey,
        organizationSlug,
        status: OutreachStatus.draft,
      },
      include: { voterFileFilter: true },
    })
  }

  /**
   * Idempotent create behind a chat card's Send button. The key is minted
   * from the tool call, so a double click, a reload and a retry all arrive
   * with the same one and must all resolve to the same row.
   *
   * `create` is the channel's own real create — this wrapper never writes the
   * row itself. It must put `proposalKey` into the INSERT it already makes,
   * because the unique index is the only thing that makes two simultaneous
   * sends produce one artifact: a key stamped on afterwards would leave the
   * loser's list or draft standing with nothing pointing at it.
   *
   * The probe handles the common repeat; the index handles two callers that
   * clear that probe at the same instant.
   *
   * Guarding on the key alone, rather than the usual `(key, status)` breadth,
   * is what the constraint already forces: the index leaves no second row for
   * a terminally-failed send to be retried into, so narrowing the guard by
   * status would only build an insert the database then rejects. A retry
   * after a failed send mints a fresh key.
   */
  async createWithProposalKey(
    proposalKey: string,
    organizationSlug: string,
    create: () => Promise<void>,
  ) {
    const existing = await this.findByProposalKey(proposalKey, organizationSlug)
    if (existing) {
      return existing
    }

    try {
      await create()
    } catch (err) {
      if (
        !(err instanceof Prisma.PrismaClientKnownRequestError) ||
        err.code !== 'P2002'
      ) {
        throw err
      }
    }

    const outreach = await this.model.findUnique({
      where: { proposalKey },
      include: { voterFileFilter: true },
    })
    if (!outreach) {
      throw new InternalServerErrorException(
        'Outreach create did not persist its proposal key',
      )
    }
    // Reached either by losing the race or by the key belonging to another
    // organization all along. Both answer the same way, and neither hands
    // back a row the caller cannot see.
    if (outreach.organizationSlug !== organizationSlug) {
      throw new ConflictException('Proposal key is already in use')
    }
    return outreach
  }

  async resolveP2pJobGeography(
    campaign: Campaign,
  ): Promise<P2pJobGeographyResult> {
    return resolveP2pJobGeographyUtil(campaign, {
      placesService: this.placesService,
      areaCodeFromZipService: this.areaCodeFromZipService,
      logger: this.logger,
    })
  }
}
