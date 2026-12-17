import { addHours, isAfter } from 'date-fns'
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import {
  answersNeeded,
  cityNameCase,
  CIVIC_PANEL_JOIN_LINE,
  CIVIC_PANEL_JOIN_LINES,
  findCivicPanelJoinLine,
  findCivicPanelLeaveLine,
  managedCivicPanelHeadsUpPost,
  panelGoalMembers,
  type ApproveManagedCivicPanelInput,
  type ManagedCivicPanel,
  type ManagedCivicPanelResponse,
  type UpdateManagedCivicPanelInput,
} from '@goodparty_org/contracts'
import {
  CivicPanelStatus,
  ContactStatusField,
  ManagedCivicPanelStatus,
  Organization,
  Prisma,
} from '../../generated/prisma'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { isUniqueConstraintError } from '@/prisma/util/prismaErrors.util'
import { ContactStatusService } from '@/contactInteraction/services/contactStatus.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { assertServeSmsLockedLines } from '@/outreach/util/serveSmsLockedLines.util'
import { assertManagedFirstSendDateAllowed } from '@/outreach/services/outreachServeSmsCreate.service'
import {
  CENSUS_COMPOSITION_SOURCE,
  type CensusCompositionSource,
} from '@/priorities/services/censusComposition'
import { adultAgeBandShares } from '@/priorities/util/censusSexAge.util'
import { AnalyticsService } from '@/analytics/analytics.service'
import { trackForOffice } from '@/priorities/util/priorityAnalytics.util'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { managedPanelStatusChanged } from '../utils/managedPanelAnalytics.util'
import { ContactsService } from './contacts.service'
import { CensusTractNameService } from './censusTractName.service'
import {
  managedPanelNextWaveAt,
  managedPanelSchedule,
} from '../utils/managedPanelSchedule.util'
import { managedInviteDraftWhere } from '@/outreach/util/managedInviteDraft.util'
import { managedPanelCampaignRowData } from '@/outreach/util/managedPanelCampaignRow.util'

const WAVES_INCLUDE = {
  waves: {
    select: {
      wave: true,
      sentAt: true,
      replyWindowEndsAt: true,
      outreach: { select: { scheduledLocalDate: true } },
    },
  },
} as const

type Row = Prisma.ManagedCivicPanelGetPayload<{
  include: typeof WAVES_INCLUDE
}>

type Action = UpdateManagedCivicPanelInput['action']

const DISTRICT_PLACE_TTL_HOURS = 24

// Which statuses each action may leave from. A ready or exhausted panel has
// nothing left to send, so there is nothing to pause or resume.
const ALLOWED_FROM: Record<Action, ManagedCivicPanelStatus[]> = {
  pause: [ManagedCivicPanelStatus.building],
  resume: [ManagedCivicPanelStatus.paused],
}

// The civic panel GoodParty builds for an office in the official's name.
// See the contacts AGENTS.md, "Managed civic panel".
@Injectable()
export class ManagedCivicPanelService extends createPrismaBase(
  MODELS.ManagedCivicPanel,
) {
  constructor(
    private readonly contactsService: ContactsService,
    private readonly contactStatusService: ContactStatusService,
    @Inject(CENSUS_COMPOSITION_SOURCE)
    private readonly census: CensusCompositionSource,
    private readonly tractNames: CensusTractNameService,
    private readonly organizations: OrganizationsService,
    private readonly analytics: AnalyticsService,
  ) {
    super()
  }

  private readonly placeCache = new Map<
    string,
    { place: string; expiresAt: Date }
  >()

  async read(organization: Organization): Promise<ManagedCivicPanelResponse> {
    assertServeOrg(organization)
    const row = await this.model.findUnique({
      where: { organizationSlug: organization.slug },
      include: WAVES_INCLUDE,
    })
    return { panel: row ? await this.toResponse(organization, row) : null }
  }

  // Idempotent per office: an existing enrollment comes back unchanged
  // unless it was stopped, which this approval starts again.
  async approve(
    organization: Organization,
    input: ApproveManagedCivicPanelInput,
    userId: number,
  ): Promise<ManagedCivicPanelResponse> {
    assertServeOrg(organization)
    assertManagedPanelInvite(input.inviteMessage)
    if (input.firstSendDate !== undefined) {
      assertManagedFirstSendDateAllowed(input.firstSendDate)
    }
    const existing = await this.model.findUnique({
      where: { organizationSlug: organization.slug },
      select: { id: true, status: true },
    })
    if (existing && existing.status !== ManagedCivicPanelStatus.stopped) {
      await this.client.$transaction([
        this.deletePlan(organization.slug),
        this.deleteInviteDraft(organization.slug),
      ])
      return this.read(organization)
    }
    const approval = {
      status: ManagedCivicPanelStatus.building,
      inviteMessage: input.inviteMessage,
      consentVersion: input.consentVersion,
      approvedAt: new Date(),
      firstSendDate: input.firstSendDate ?? null,
      approvedByUserId: userId,
      goalMembers: panelGoalMembers(
        await this.districtAnswersNeeded(organization),
      ),
    }
    if (existing) {
      // Conditional on stopped, so of two racing re-approvals one writes.
      // The outreach row takes the new words in the same transaction, since
      // a retry finds the panel no longer stopped and would not repair it.
      const count = await this.client.$transaction(async (tx) => {
        const { count } = await tx.managedCivicPanel.updateMany({
          where: {
            organizationSlug: organization.slug,
            status: ManagedCivicPanelStatus.stopped,
          },
          data: {
            ...approval,
            readyAt: null,
            pausedAt: null,
            stoppedAt: null,
          },
        })
        if (count === 0) return count
        await tx.outreach.upsert({
          where: { managedCivicPanelId: existing.id },
          create: {
            ...managedPanelCampaignRowData(
              organization.slug,
              input.inviteMessage,
            ),
            managedCivicPanelId: existing.id,
          },
          update: { message: input.inviteMessage, archivedAt: null },
        })
        await tx.managedCivicPanelPlan.deleteMany({
          where: { organizationSlug: organization.slug },
        })
        await tx.outreach.deleteMany({
          where: managedInviteDraftWhere(organization.slug),
        })
        return count
      })
      if (count === 0) return this.read(organization)
      this.nameDistrictTracts(organization)
      return this.approved(organization, true)
    }
    try {
      await this.client.$transaction([
        this.model.create({
          data: {
            ...approval,
            organizationSlug: organization.slug,
            campaignRow: {
              create: managedPanelCampaignRowData(
                organization.slug,
                input.inviteMessage,
              ),
            },
          },
        }),
        this.deletePlan(organization.slug),
        this.deleteInviteDraft(organization.slug),
      ])
      this.nameDistrictTracts(organization)
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err
      return this.read(organization)
    }
    return this.approved(organization, false)
  }

  // An approval uses up the office's saved plan (ManagedCivicPanelPlan): it
  // goes in the approval's own transaction, so a plan cannot be confirmed
  // twice, and an office with a panel never keeps one.
  private deletePlan(organizationSlug: string) {
    return this.client.managedCivicPanelPlan.deleteMany({
      where: { organizationSlug },
    })
  }

  // The invite saved while it was being written. Once approved, the panel
  // holds the invite, so the draft would only sit in the outreach history.
  private deleteInviteDraft(organizationSlug: string) {
    return this.client.outreach.deleteMany({
      where: managedInviteDraftWhere(organizationSlug),
    })
  }

  // The approval that this call made, not one it found, is the one tracked.
  private async approved(
    organization: Organization,
    reapproval: boolean,
  ): Promise<ManagedCivicPanelResponse> {
    const response = await this.read(organization)
    const { panel } = response
    if (panel) {
      void trackForOffice(
        this.client,
        this.analytics,
        { organizationSlug: organization.slug },
        [
          [
            EVENTS.Contacts.CivicPanelInviteApproved,
            {
              goalMembers: panel.goalMembers,
              freeTextCap: panel.freeTextCap,
              firstSendDate: panel.progress.firstSendDate,
              reapproval,
              product: 'serve',
            },
          ],
          ...(reapproval
            ? [
                managedPanelStatusChanged({
                  from: ManagedCivicPanelStatus.stopped,
                  to: ManagedCivicPanelStatus.building,
                  members: panel.progress.members,
                  changedBy: 'official',
                }),
              ]
            : []),
        ],
      )
    }
    return response
  }

  // What the Chief of Staff's explanation names: the place, the seats, and
  // the share of the district's adults 65 or older. Each read that fails
  // leaves its part unknown rather than failing the explanation.
  async explainerFacts(organization: Organization): Promise<{
    place: string | null
    goalMembers: number
    olderShare: number | null
  }> {
    assertServeOrg(organization)
    const [place, row, olderShare] = await Promise.all([
      this.districtPlace(organization),
      this.model.findUnique({
        where: { organizationSlug: organization.slug },
        select: { status: true, goalMembers: true },
      }),
      this.districtOlderShare(organization),
    ])
    const goalMembers =
      row && row.status !== ManagedCivicPanelStatus.stopped
        ? row.goalMembers
        : panelGoalMembers(await this.districtAnswersNeeded(organization))
    return { place, goalMembers, olderShare }
  }

  // The heads-up post the official shares before the first invites go out,
  // signed with their name and office, as the home's card writes it.
  async headsUpPost(
    organization: Organization,
    name: string | null,
  ): Promise<{ place: string | null; post: string }> {
    assertServeOrg(organization)
    const [place, { positionName }] = await Promise.all([
      this.districtPlace(organization),
      this.organizations.getCrmCompanyOrgContextByOrgSlug(organization.slug),
    ])
    return {
      place,
      post: managedCivicPanelHeadsUpPost({
        place,
        name,
        office: positionName,
      }),
    }
  }

  // "Asheville", the way Serve copy names the office's place, or null.
  // Cached per process: the place behind an office changes only when its
  // position or district override does, and both are in the key.
  async districtPlace(organization: Organization): Promise<string | null> {
    const key = [
      organization.slug,
      organization.positionId,
      organization.overrideDistrictId,
    ].join(':')
    const now = new Date()
    const cached = this.placeCache.get(key)
    if (cached && isAfter(cached.expiresAt, now)) return cached.place
    try {
      const district = await this.organizations.getDistrictForOrgSlug(
        organization.slug,
      )
      const city = district?.l2Name
        ? OrganizationsService.extractCityFromDistrictName(district.l2Name)
        : null
      const place = city ? cityNameCase(city) : null
      if (place) {
        this.placeCache.set(key, {
          place,
          expiresAt: addHours(now, DISTRICT_PLACE_TTL_HOURS),
        })
      }
      return place
    } catch {
      return null
    }
  }

  private async districtOlderShare(
    organization: Organization,
  ): Promise<number | null> {
    try {
      const district =
        await this.contactsService.resolveEligibleDistrict(organization)
      const inputs = await this.census.weightingInputs({
        ...district,
        personIds: [],
      })
      return inputs
        ? (adultAgeBandShares(inputs.census.district)?.['65plus'] ?? null)
        : null
    } catch {
      return null
    }
  }

  // Names every tract in the district in the background, so the panel page
  // shows names, not numbers, by the time the official first opens it. The
  // summary read still fills any it missed.
  private nameDistrictTracts(organization: Organization): void {
    void (async () => {
      const district =
        await this.contactsService.resolveEligibleDistrict(organization)
      const inputs = await this.census.weightingInputs({
        ...district,
        personIds: [],
      })
      const tracts = [...(inputs?.census.tractAdults.keys() ?? [])]
      if (tracts.length > 0) await this.tractNames.fillMissing(district, tracts)
    })().catch(() => undefined)
  }

  async update(
    organization: Organization,
    action: Action,
  ): Promise<ManagedCivicPanelResponse> {
    assertServeOrg(organization)
    const now = new Date()
    const before = await this.model.findUnique({
      where: { organizationSlug: organization.slug },
      select: { status: true },
    })
    const data: Prisma.ManagedCivicPanelUpdateManyMutationInput =
      action === 'pause'
        ? { status: ManagedCivicPanelStatus.paused, pausedAt: now }
        : { status: ManagedCivicPanelStatus.building, pausedAt: null }
    // Conditional on the status read, so a transition never lands on a
    // status that changed underneath it.
    const { count } = await this.model.updateMany({
      where: {
        organizationSlug: organization.slug,
        status: { in: ALLOWED_FROM[action] },
      },
      data,
    })
    if (count === 0) {
      const existing = await this.model.findUnique({
        where: { organizationSlug: organization.slug },
        select: { status: true },
      })
      if (!existing) {
        throw new NotFoundException('This office has no managed civic panel')
      }
      throw new ConflictException(
        `A ${existing.status} civic panel can't ${action}`,
      )
    }
    const response = await this.read(organization)
    if (before && response.panel) {
      void trackForOffice(
        this.client,
        this.analytics,
        { organizationSlug: organization.slug },
        [
          managedPanelStatusChanged({
            from: before.status,
            to: response.panel.status,
            members: response.panel.progress.members,
            changedBy: 'official',
          }),
        ],
      )
    }
    return response
  }

  private async toResponse(
    organization: Organization,
    row: Row,
  ): Promise<ManagedCivicPanel> {
    const members = await this.contactStatusService.personIdsByFieldValue(
      organization.slug,
      ContactStatusField.civic_panel,
      [CivicPanelStatus.member],
    )
    const sentAt = (w: Row['waves'][number]) => w.sentAt?.getTime() ?? -1
    const sent = row.waves.filter((w) => w.sentAt !== null)
    const latest = [...sent].sort((a, b) => sentAt(b) - sentAt(a))[0]
    return {
      id: row.id,
      status: row.status,
      inviteMessage: row.inviteMessage,
      consentVersion: row.consentVersion,
      approvedAt: row.approvedAt,
      approvedByUserId: row.approvedByUserId,
      goalMembers: row.goalMembers,
      freeTextCap: row.freeTextCap,
      freeTextsUsed: row.freeTextsUsed,
      readyAt: row.readyAt,
      pausedAt: row.pausedAt,
      stoppedAt: row.stoppedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      progress: {
        members: members.length,
        goalMembers: row.goalMembers,
        wavesSent: sent.length,
        nextWaveAt:
          row.status === ManagedCivicPanelStatus.building &&
          latest?.replyWindowEndsAt
            ? managedPanelNextWaveAt(latest.replyWindowEndsAt, new Date())
            : null,
        ...managedPanelSchedule(
          row.approvedAt,
          row.waves.find((w) => w.wave === 1)?.outreach?.scheduledLocalDate ??
            null,
          row.firstSendDate,
        ),
      },
    }
  }

  // The goal's source: the answers a good read of the district
  // needs, or the most any district needs when it cannot be read.
  private async districtAnswersNeeded(
    organization: Organization,
  ): Promise<number> {
    try {
      const district =
        await this.contactsService.resolveEligibleDistrict(organization)
      return (
        (await this.census.districtAnswersNeeded(district)) ?? answersNeeded()
      )
    } catch {
      return answersNeeded()
    }
  }
}

export const assertServeOrg = (organization: Organization): void => {
  if (!organization.slug.startsWith('eo-')) {
    throw new BadRequestException(
      'The civic panel is not available for this organization',
    )
  }
}

// A draft written before the JOIN line's last rewrite still approves, but
// never one that names the panel by its earlier name: every wave texts it.
const APPROVABLE_JOIN_LINES: readonly string[] = CIVIC_PANEL_JOIN_LINES.filter(
  (line) => !line.includes('citizens'),
)

// The build_citizens_panel text's locked lines: a civic panel JOIN line, the
// STOP opt-out, and no second panel line. Every wave sends these words, so
// the reply reader must recognize the JOIN line.
export const assertManagedPanelInvite = (message: string): void => {
  const joinLine = findCivicPanelJoinLine(message)?.text
  if (joinLine === undefined || !APPROVABLE_JOIN_LINES.includes(joinLine)) {
    throw new BadRequestException(
      `Your invite is missing its join line. Add "${CIVIC_PANEL_JOIN_LINE}" and try again.`,
    )
  }
  if (findCivicPanelLeaveLine(message) !== null) {
    throw new BadRequestException(
      "An invite doesn't offer a way to leave the panel. Remove that line and try again.",
    )
  }
  assertServeSmsLockedLines(message)
}
