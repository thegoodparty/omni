import {
  BRIEFING_IMMINENCE_WINDOW_DAYS,
  BriefingDispatchPreview,
  type StatedFirstMeeting,
} from '@goodparty_org/contracts'
import { AgentsService } from '@/agents/agents.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import {
  MeetingBriefingFull,
  MeetingSchedule,
  MeetingScheduleFound,
} from '@/generated/agent-job-contracts'
import { LlmService } from '@/llm/services/llm.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { ISO_DATE_ONLY_RE, parseIsoDateAsUTC } from '@/shared/util/date.util'
import { isInactiveUser } from '@/shared/util/userActivity.util'
import { getUserFullName } from '@/users/util/users.util'
import { EVENTS } from '@/vendors/segment/segment.types'
import {
  BadGatewayException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { WrapperType } from '@/shared/types/utility.types'
import {
  AgentRunStatus,
  ElectedOffice,
  ElectedOfficeWinSource,
  MeetingResourceLocationType,
  Prisma,
} from '../../generated/prisma'
import { differenceInCalendarDays, isBefore } from 'date-fns'
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'
import { type LlmMessage } from '@/llm/types/llmMessages.types'
import { v7 as uuidv7 } from 'uuid'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { DashboardCardsService } from '@/dashboardCards/services/dashboardCards.service'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { isTestUser } from '@/users/util/users.util'
import {
  type MeetingScheduleOutput,
  type StoredMeetingSchedule,
  isUsableFoundSchedule,
  jurisdictionMatchesDistrict,
  StoredMeetingScheduleSchema,
  toMeetingSchedule,
} from '../meetingScheduleAgent/meetingSchedule.schema'
import { BriefingItemLinksService } from './briefingItemLinks.service'
import { StatedFirstMeetingService } from './statedFirstMeeting.service'
import { meetingOccurrencesInWindow } from '../util/meetingRecurrence.util'
import {
  dayInZone,
  type MeetingOnDay,
  meetingsInWindow,
  recurrenceDays,
  shiftDay,
  stateTimezone,
} from '../util/meetingWindow.util'

const SCHEDULE_EXPERIMENT_TYPE = 'meeting_schedule'
const BRIEFING_EXPERIMENT_TYPE = 'meeting_briefing'

// Maximum prose length we persist for a discovered location hint. Mirrors the
// original contract so the DB row matches what the schema validator allows.
const DISCOVERED_LOCATION_MAX = 2000

const readStringField = (obj: unknown, key: string): string | null => {
  if (
    typeof obj !== 'object' ||
    obj === null ||
    Array.isArray(obj) ||
    !(key in obj)
  ) {
    return null
  }
  const value: unknown = Reflect.get(obj, key)
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.slice(0, DISCOVERED_LOCATION_MAX)
}

const extractDiscoveredAgendaLocation = (artifact: unknown): string | null => {
  if (
    typeof artifact !== 'object' ||
    artifact === null ||
    Array.isArray(artifact) ||
    !('run_metadata' in artifact)
  ) {
    return null
  }
  return readStringField(
    Reflect.get(artifact, 'run_metadata'),
    'discovered_agenda_location',
  )
}

// agenda_availability values under which a ready artifact may become a row.
// partial, not_published, and inferred_from_prior mean this meeting's agenda
// was not read; the instruction maps them to awaiting_agenda and this file
// refuses them if the agent did not.
const PUBLISHABLE_AGENDA_AVAILABILITY: ReadonlySet<string> = new Set([
  'full_packet',
  'html_agenda',
])
// A user-pasted packet whose stated date is this far from the target meeting
// is treated as a different meeting. Holiday shifts of a day or two pass.
const PACKET_DATE_TOLERANCE_DAYS = 3
// Matches the user_agenda_upload.refusal_reason column width.
const REFUSAL_REASON_MAX = 200

// The unique key of an official's upload row for one meeting date.
const uploadRowKey = (electedOfficeId: string, dateString: string) => ({
  electedOfficeId,
  meetingDate: parseIsoDateAsUTC(dateString),
})

// The meeting date the run was dispatched for, falling back to the
// artifact's own date for runs dispatched without one. The PMF Engine keeps the
// dispatch fields on the run's `params` and gp-api's engine keeps the same
// fields, under the same names, on its `input`, so one reader serves both.
const targetDateFor = (
  run: { input: unknown },
  artifactDate: string,
): string => {
  const fromInput = readStringField(run.input, 'meetingDate')
  return fromInput !== null && ISO_DATE_ONLY_RE.test(fromInput)
    ? fromInput
    : artifactDate
}

// The date the agenda document states, as the artifact recorded it, and
// whether it points at a meeting other than the target: an agent-reported
// mismatch, or a well-formed date more than the tolerance away. A malformed
// date counts as unread, the same as null.
const packetDateCheck = (
  runMetadata: PrismaJson.MeetingBriefingArtifact['run_metadata'],
  targetDate: string,
): { statedDate: string | null; statesAnotherMeeting: boolean } => {
  const statedDateRaw = readStringField(
    runMetadata,
    'packet_stated_meeting_date',
  )
  const statedDate =
    statedDateRaw !== null && ISO_DATE_ONLY_RE.test(statedDateRaw)
      ? statedDateRaw
      : null
  const statesAnotherMeeting =
    readStringField(runMetadata, 'packet_date_verification') === 'mismatched' ||
    (statedDate !== null &&
      Math.abs(
        differenceInCalendarDays(
          parseIsoDateAsUTC(statedDate),
          parseIsoDateAsUTC(targetDate),
        ),
      ) > PACKET_DATE_TOLERANCE_DAYS)
  return { statedDate, statesAnotherMeeting }
}

// A user-provided run that ends as a placeholder has nothing to publish, but
// the official still needs to know why. When the artifact's own packet date is
// another meeting's, the reason names that date; anything else carries the
// status.
const placeholderRefusalReason = (
  run: BriefingRun,
  briefingStatus: string,
  artifact: PrismaJson.MeetingBriefingArtifact,
): string => {
  const targetDate = targetDateFor(run, artifact.meeting_date ?? '')
  if (ISO_DATE_ONLY_RE.test(targetDate)) {
    const { statedDate, statesAnotherMeeting } = packetDateCheck(
      artifact.run_metadata,
      targetDate,
    )
    if (statesAnotherMeeting) {
      return `packet_date_mismatch:${statedDate ?? 'unknown'}:${targetDate}`
    }
  }
  return `no_briefing:${briefingStatus}`
}

const isAutomationEnabled = () =>
  process.env.MEETINGS_AUTOMATION_ENABLED === 'true'

// One briefing run. The artifact lives on the run's own row and the run's
// dispatch fields on its `input`; everything below the artifact is written
// once, against this.
//
// `createdAt` is when the run started, and it is what orders two runs that
// finish out of order for one slot.
export type BriefingRun = {
  runId: string
  organizationSlug: string
  input: unknown
  createdAt: Date
  authorizedOfficeBinding?: {
    ownerId: number
    positionId: string | null
    overrideDistrictId: string | null
  }
}

// The column naming the run that produced a row.
type BriefingProvenance = { agentRunId: string }

// The run a briefing row's artifact came from, and the submission it was
// dispatched for when the user supplied the document. A submission outlives the
// run that read it: gp-api's engine retires a run whose manifest shape changed
// and starts a successor from the same input, so the successor carries the same
// submission id while the row's run-id column names the run the engine
// retired.
type BriefingRunIdentity = BriefingProvenance & { submissionId: string | null }

// The submission id a run carries, if any.
const submissionIdOf = (input: unknown): string | null =>
  readStringField(input, 'submissionId')

// The upload row a run belongs to, as a Prisma where-clause fragment. A
// submission wins when the run carries one, because a successor inherits it
// while the row's run-id column still names the run the engine retired.
type UploadRowMatch = { submissionId: string } | { agentRunId: string }

const uploadRowMatch = (identity: BriefingRunIdentity): UploadRowMatch =>
  identity.submissionId !== null
    ? { submissionId: identity.submissionId }
    : { agentRunId: identity.agentRunId }

// The same question asked of a row already read.
const uploadRowMatchesRun = (
  row: { submissionId: string | null; agentRunId: string | null },
  identity: BriefingRunIdentity,
): boolean =>
  identity.submissionId !== null
    ? row.submissionId === identity.submissionId
    : row.agentRunId === identity.agentRunId

// What a completed run's artifact did to its slot. `lost_slot` is the one the
// steps after it must not ignore: a run that lost its slot to a replacement
// publishes nothing, refuses nothing, and changes no demand-side pointer,
// because everything it carries describes a briefing no reader will see.
type BriefingWriteOutcome = 'published' | 'refused' | 'lost_slot'

// A briefing run's input. Nothing about an uploaded file travels here: the
// agent reads the file from the UserAgendaUpload row bound to this run.
export type NativeBriefingInput = {
  organizationSlug: string
  officialName: string
  state: string
  meetingDate: string
  positionName?: string
  meetingTime?: string
  meetingTimezone?: string
  l2DistrictType?: string
  l2DistrictName?: string
  knownAgendaLocation?: string
  agendaPacketUrl?: string
  submissionId?: string
}

export type ManualDispatchKind = 'schedule' | 'briefing'

export type ProjectArgs = {
  schedule: MeetingSchedule
  from: Date
  to: Date
}

type DispatchContext = {
  electedOfficeId: string
  organizationSlug: string
  clerkUserId: string
  officialName: string
  state: string
  positionName: string
  l2DistrictType?: string
  l2DistrictName?: string
  isServeIcp?: boolean | null
  lastVisitedMs?: number
}

// Briefings are dispatched only when the official's next meeting falls
// inside this window: it has not started, and its day is at most this many
// calendar days after today on the meeting's own clock (meetingsInWindow).
// Outside the window we skip — the agent's run would either bail to a
// placeholder (no packet published yet) or repeat work we'll redo when the
// meeting gets closer.
const IMMINENCE_WINDOW_DAYS = BRIEFING_IMMINENCE_WINDOW_DAYS

// Ungated manual dispatches ("brief now" / admin override) project this far
// out instead, so an operator can pre-brief any office.
const MANUAL_DISPATCH_WINDOW_DAYS = 60

type TargetMeeting = {
  meetingDate: string // YYYY-MM-DD
  meetingTime?: string // HH:MM (optional — user-supplied agenda path leaves it to the agent)
  meetingTimezone?: string // IANA (optional — same reason)
  meetingName?: string // official meeting-body name from the schedule (same reason)
}

type MeetingPlan = {
  electedOfficeId: string
  schedule: MeetingScheduleFound | null
  stated: StatedFirstMeeting | null
  timezone: string
}

export type BriefingDispatchOutcome = {
  dispatched: boolean
  // A meeting_briefing run for this office is queued or running — either just
  // dispatched by this call or already in flight from an earlier one. The
  // caller (on-demand endpoint) uses this to decide whether to show a
  // "generating your briefing" banner.
  inFlight: boolean
  meetingDate: string | null
}

@Injectable()
export class MeetingBriefingsService extends createPrismaBase(
  MODELS.MeetingBriefing,
) {
  constructor(
    private readonly organizations: OrganizationsService,
    // The registry imports the schedule agent, whose onArtifact is this
    // service, so the file cycle leaves AgentsService undefined when SWC
    // captures design:paramtypes. forwardRef defers resolution.
    @Inject(forwardRef(() => AgentsService))
    private readonly agents: WrapperType<AgentsService>,
    private readonly analytics: AnalyticsService,
    private readonly llm: LlmService,
    private readonly dashboardCards: DashboardCardsService,
    private readonly briefingItemLinks: BriefingItemLinksService,
    private readonly jobs: JobsService,
    private readonly statedFirstMeetings: StatedFirstMeetingService,
  ) {
    super()
  }

  async loadLatestScheduleForOrg(
    organizationSlug: string,
  ): Promise<MeetingSchedule | null> {
    // The row is the product's own copy of the schedule, and it is the only
    // place a schedule is read from.
    const row = await this.client.meetingSchedule.findFirst({
      where: { electedOffice: { organizationSlug } },
      orderBy: { sourceRunCreatedAt: Prisma.SortOrder.desc },
      select: { artifact: true },
    })
    if (!row) return null

    const parsed = StoredMeetingScheduleSchema.safeParse(row.artifact)
    if (!parsed.success) {
      this.logger.error(
        { organizationSlug },
        'meeting_schedule row artifact is not a schedule',
      )
      return null
    }
    return toMeetingSchedule(parsed.data)
  }

  // The validated
  // artifact is what the product serves, and the run only names where it came
  // from. The ordering comparison and the write are one statement, because two
  // completions that land together would otherwise both read the row they mean
  // to replace and the older one could commit last. True means this run's
  // schedule is the row's; false means the artifact was unusable or a newer
  // run already wrote it, and the caller must not chain a briefing or move the
  // location hint.
  private async upsertMeetingSchedule(args: {
    electedOfficeId: string
    artifact: StoredMeetingSchedule
    sourceRunId: string
    sourceRunCreatedAt: Date
  }): Promise<boolean> {
    if (
      args.artifact.status === 'found' &&
      !isUsableFoundSchedule(args.artifact)
    ) {
      this.logger.error(
        { runId: args.sourceRunId },
        'meeting_schedule artifact cannot be projected; not writing',
      )
      return false
    }
    const written = await this.client.$queryRaw<Array<{ id: string }>>`
      INSERT INTO meeting_schedule (
        id, elected_office_id, artifact, source_run_id,
        source_run_created_at, created_at, updated_at
      )
      VALUES (
        ${uuidv7()}, ${args.electedOfficeId},
        ${JSON.stringify(args.artifact)}::jsonb, ${args.sourceRunId},
        ${args.sourceRunCreatedAt.toISOString()}::timestamp(3), now(), now()
      )
      ON CONFLICT (elected_office_id) DO UPDATE
        SET artifact = EXCLUDED.artifact,
            source_run_id = EXCLUDED.source_run_id,
            source_run_created_at = EXCLUDED.source_run_created_at,
            updated_at = now()
        WHERE meeting_schedule.source_run_created_at <
          EXCLUDED.source_run_created_at
          OR meeting_schedule.source_run_id = EXCLUDED.source_run_id
      RETURNING id
    `
    if (written.length === 0) {
      this.logger.info(
        {
          electedOfficeId: args.electedOfficeId,
          sourceRunId: args.sourceRunId,
        },
        'meeting_schedule is not newer than the row, or belongs to another run; not replacing',
      )
    }
    return written.length > 0
  }

  projectMeetingDates({ schedule, from, to }: ProjectArgs): string[] {
    if (schedule.status === 'not_found') return []

    try {
      const anchorDay = formatInTimeZone(from, schedule.timezone, 'yyyy-MM-dd')
      return meetingOccurrencesInWindow(schedule, anchorDay, from, to).map(
        (d) => formatInTimeZone(d, 'UTC', 'yyyy-MM-dd'),
      )
    } catch {
      return []
    }
  }

  async onElectedOfficeCreated(electedOffice: ElectedOffice): Promise<void> {
    if (!isAutomationEnabled()) {
      this.logger.info(
        { electedOfficeId: electedOffice.id },
        'meetings automation disabled; skipping auto dispatch',
      )
      return
    }

    // The elected-office create returns the existing row on retry / concurrent
    // race and re-invokes this hook. A dispatch is not idempotent, so skip when
    // the office already has a usable result or an active run. A completed run
    // whose stored result is unusable must not block rediscovery.
    const schedule = await this.loadLatestScheduleForOrg(
      electedOffice.organizationSlug,
    )
    const hasUsableSchedule =
      schedule?.status === 'not_found' ||
      (schedule?.status === 'found' && isUsableFoundSchedule(schedule))
    if (
      hasUsableSchedule ||
      (await this.existingScheduleRunForOrg(electedOffice.organizationSlug))
    ) {
      this.logger.info(
        { electedOfficeId: electedOffice.id },
        'schedule or schedule run already exists for org; skipping re-dispatch',
      )
      return
    }

    const ctx = await this.resolveDispatchContext(electedOffice)
    if (!ctx) return

    // Only the schedule fires here. When the schedule run completes,
    // `onScheduleArtifact` checks the imminence gate and dispatches the
    // briefing if a meeting falls inside the window. This guarantees we never
    // run a briefing without a fresh schedule.
    await this.dispatchSchedule(ctx)
  }

  private async existingScheduleRunForOrg(
    organizationSlug: string,
  ): Promise<{ id: string } | null> {
    return this.client.agentRun.findFirst({
      where: {
        organizationSlug,
        agentName: SCHEDULE_EXPERIMENT_TYPE,
        status: {
          in: [AgentRunStatus.queued, AgentRunStatus.running],
        },
      },
      select: { id: true },
    })
  }

  // A briefing run for this org that has not reached a terminal state. Its
  // target meeting date is what the caller's banner names.
  private async findInFlightBriefingRun(
    organizationSlug: string,
  ): Promise<{ meetingDate: string | null } | null> {
    const run = await this.client.agentRun.findFirst({
      where: {
        organizationSlug,
        agentName: BRIEFING_EXPERIMENT_TYPE,
        status: { in: [AgentRunStatus.queued, AgentRunStatus.running] },
      },
      orderBy: { createdAt: Prisma.SortOrder.desc },
      select: { input: true },
    })
    return run
      ? { meetingDate: readStringField(run.input, 'meetingDate') }
      : null
  }

  private async loadLocationHint(
    electedOfficeId: string,
    type: MeetingResourceLocationType,
  ): Promise<string | null> {
    const row = await this.client.meetingResourceLocation.findUnique({
      where: { electedOfficeId_type: { electedOfficeId, type } },
      select: { description: true },
    })
    return row?.description ?? null
  }

  private async dispatchSchedule(ctx: DispatchContext): Promise<void> {
    if (!(await this.isDispatchAllowedForOrg(ctx.organizationSlug))) return
    const hint = await this.loadLocationHint(
      ctx.electedOfficeId,
      MeetingResourceLocationType.SCHEDULE,
    )
    await this.agents.run(SCHEDULE_EXPERIMENT_TYPE, {
      organizationSlug: ctx.organizationSlug,
      state: ctx.state,
      office: ctx.positionName,
      ...(ctx.l2DistrictType ? { l2DistrictType: ctx.l2DistrictType } : {}),
      ...(ctx.l2DistrictName ? { l2DistrictName: ctx.l2DistrictName } : {}),
      ...(hint ? { knownScheduleLocation: hint } : {}),
      today: formatInTimeZone(new Date(), 'UTC', 'yyyy-MM-dd'),
    })
  }

  private async dispatchBriefing(
    ctx: DispatchContext,
    meeting: TargetMeeting,
    options: {
      // URL-paste path: user gave us a URL to an agenda. Travels in the run's
      // input as an ordinary string the agent reads + cites.
      agendaPacketUrl?: string
      // The caller's transaction, when its own row has to commit with the run.
      tx?: Prisma.TransactionClient
    } = {},
  ): Promise<{ runId: string } | undefined> {
    if (!(await this.isDispatchAllowedForOrg(ctx.organizationSlug))) {
      return undefined
    }
    const hint = await this.loadLocationHint(
      ctx.electedOfficeId,
      MeetingResourceLocationType.AGENDA,
    )
    return this.agents.run(
      BRIEFING_EXPERIMENT_TYPE,
      this.briefingInput(ctx, meeting, hint, options),
      options.tx ? { tx: options.tx } : {},
    )
  }

  // A briefing run's input. The run's owner is here because the engine takes it
  // from the input, and — on the user-agenda path — the submission it was
  // dispatched for. Everything here is JSON, because it is the run's stored
  // input and its first message.
  private briefingInput(
    ctx: DispatchContext,
    meeting: TargetMeeting,
    hint: string | null,
    options: { agendaPacketUrl?: string; submissionId?: string },
  ): NativeBriefingInput {
    return {
      organizationSlug: ctx.organizationSlug,
      officialName: ctx.officialName,
      state: ctx.state,
      positionName: ctx.positionName,
      meetingDate: meeting.meetingDate,
      ...(meeting.meetingTime ? { meetingTime: meeting.meetingTime } : {}),
      ...(meeting.meetingTimezone
        ? { meetingTimezone: meeting.meetingTimezone }
        : {}),
      ...(ctx.l2DistrictType ? { l2DistrictType: ctx.l2DistrictType } : {}),
      ...(ctx.l2DistrictName ? { l2DistrictName: ctx.l2DistrictName } : {}),
      ...(hint ? { knownAgendaLocation: hint } : {}),
      ...(options.agendaPacketUrl
        ? { agendaPacketUrl: options.agendaPacketUrl }
        : {}),
      ...(options.submissionId ? { submissionId: options.submissionId } : {}),
    }
  }

  /**
   * Public entry point for user-supplied agenda runs. Bypasses the imminence
   * gate and the schedule lookup — the user is telling us "brief THIS meeting
   * with THIS agenda." We still resolve the dispatch context (officialName,
   * state, etc.) the normal way; `agendaPacketUrl` is the URL-paste path and
   * `meetingTime`/`meetingTimezone` are left to the agent to discover from the
   * platform (we don't reliably know them for arbitrary user-supplied dates).
   *
   * The caller supplies `agendaPacketUrl` only for the URL-paste path; on the
   * upload path the agent reads the file through the UserAgendaUpload row.
   */
  async dispatchBriefingWithUserAgenda(args: {
    electedOfficeId: string
    meetingDate: string
    agendaPacketUrl?: string
  }): Promise<{ runId: string }> {
    const ctx = await this.resolveUserAgendaDispatchContext(
      args.electedOfficeId,
    )
    const result = await this.dispatchBriefing(
      ctx,
      { meetingDate: args.meetingDate },
      {
        ...(args.agendaPacketUrl
          ? { agendaPacketUrl: args.agendaPacketUrl }
          : {}),
      },
    )
    if (!result) {
      throw new BadGatewayException(
        'dispatch queue not configured; briefing run was not enqueued',
      )
    }
    return result
  }

  async resolveUserAgendaDispatchContext(
    electedOfficeId: string,
  ): Promise<DispatchContext> {
    const electedOffice = await this.client.electedOffice.findUnique({
      where: { id: electedOfficeId },
    })
    if (!electedOffice) {
      throw new NotFoundException(`electedOffice not found: ${electedOfficeId}`)
    }
    const ctx = await this.resolveDispatchContext(electedOffice)
    if (!ctx) {
      throw new NotFoundException(
        `could not resolve dispatch context for electedOffice ${electedOfficeId}`,
      )
    }
    return ctx
  }

  // Everything a user-agenda run needs, resolved BEFORE any transaction opens.
  // `resolveDispatchContext` reads the elected office and then the separate
  // election database over the network, which is unbounded latency and takes
  // its own pool connection; doing that inside the finalize transaction would
  // spend Prisma's five-second interactive budget while the caller's row is
  // unwritten. Null means the organization may not spend a paid run at all.
  async prepareUserAgendaBriefing(args: {
    electedOfficeId: string
    meetingDate: string
    submissionId: string
    agendaPacketUrl?: string
  }): Promise<{ input: NativeBriefingInput } | null> {
    const ctx = await this.resolveUserAgendaDispatchContext(
      args.electedOfficeId,
    )
    const hint = await this.loadLocationHint(
      ctx.electedOfficeId,
      MeetingResourceLocationType.AGENDA,
    )
    const input = this.briefingInput(
      ctx,
      { meetingDate: args.meetingDate },
      hint,
      {
        submissionId: args.submissionId,
        ...(args.agendaPacketUrl
          ? { agendaPacketUrl: args.agendaPacketUrl }
          : {}),
      },
    )
    if (!(await this.isDispatchAllowedForOrg(ctx.organizationSlug))) {
      return null
    }
    return { input }
  }

  // The row-to-run link a user-supplied agenda needs, inside the caller's
  // transaction: the run and the row that names it commit together or not at
  // all, so no run reads a document that was never recorded and no row points
  // at a run that was never dispatched. The job insert goes through the same
  // transaction.
  async startPreparedUserAgendaBriefing(
    prepared: { input: NativeBriefingInput },
    tx: Prisma.TransactionClient,
  ): Promise<{ runId: string }> {
    return this.agents.run(BRIEFING_EXPERIMENT_TYPE, prepared.input, { tx })
  }

  // `AgentsService.run` does not refuse a test-user or test-mode org, so the
  // check is here — and it runs before a transaction opens, not inside one.
  private async isDispatchAllowedForOrg(
    organizationSlug: string,
  ): Promise<boolean> {
    const organization = await this.client.organization.findUnique({
      where: { slug: organizationSlug },
      select: {
        owner: { select: { email: true } },
        testModeCreatedAt: true,
      },
    })
    if (
      isTestUser({ email: organization?.owner.email ?? '' }) ||
      organization?.testModeCreatedAt
    ) {
      this.logger.info(
        { organizationSlug },
        'Skipping agent run for test-user org',
      )
      return false
    }
    return true
  }

  /**
   * The zone a meeting's clock is read in: the schedule's when it found one,
   * else the predominant zone of the office's state (Eastern when the state
   * is unknown). Only an official's stated first meeting can need the second.
   */
  async meetingTimezone(
    organizationSlug: string,
    schedule: MeetingSchedule | null,
  ): Promise<string> {
    if (schedule?.status === 'found') return schedule.timezone
    const organization = await this.client.organization.findUnique({
      where: { slug: organizationSlug },
    })
    const serveContext = organization
      ? await this.organizations.resolveServeContext(organization)
      : null
    return stateTimezone(serveContext?.state)
  }

  /**
   * What an office's upcoming meetings are worked out from: its latest
   * schedule, the first meeting the official stated, and the zone both are
   * read in. Null when it has neither a found schedule nor a stated meeting.
   */
  private async loadMeetingPlan(
    organizationSlug: string,
    electedOfficeId: string,
    // The schedule the caller already holds. onArtifact passes the run's own
    // output, because a gp-api AgentRun is only marked completed after
    // onArtifact returns and a reader would not see it yet.
    knownSchedule?: MeetingSchedule,
  ): Promise<MeetingPlan | null> {
    const schedule =
      knownSchedule ?? (await this.loadLatestScheduleForOrg(organizationSlug))
    const found =
      schedule?.status === 'found' && isUsableFoundSchedule(schedule)
        ? schedule
        : null
    const stated = await this.statedFirstMeetings.forOffice(electedOfficeId)
    if (!found && !stated) {
      this.logger.info(
        { electedOfficeId, scheduleStatus: schedule?.status ?? null },
        'skipping briefing: no found meeting_schedule and no stated first meeting',
      )
      return null
    }
    return {
      electedOfficeId,
      schedule: found,
      stated,
      timezone: await this.meetingTimezone(organizationSlug, found),
    }
  }

  /**
   * The next meeting inside a window of `windowDays`, or null. The cron uses
   * IMMINENCE_WINDOW_DAYS; manual dispatches use a wider window (60) so a
   * user clicking "brief now" can override the gate.
   */
  private nextMeetingInWindow(
    plan: MeetingPlan,
    now: Date,
    windowDays: number,
  ): TargetMeeting | null {
    const { schedule, stated, timezone, electedOfficeId } = plan
    const next = this.meetingsAhead(plan, now, windowDays)[0]
    if (!next) {
      this.logger.info(
        { electedOfficeId, windowDays, hasStated: stated !== null },
        'skipping briefing: no meeting inside window',
      )
      return null
    }
    return {
      ...next,
      meetingTimezone: timezone,
      meetingName: schedule?.meeting_name,
    }
  }

  // A schedule whose recurrence or timezone cannot be read projects no
  // meetings, so its office would never be briefed and nothing else would say
  // so: the error line is what surfaces it. It must not throw, or one bad
  // artifact would dead-letter that office's job every day.
  private meetingsAhead(
    { schedule, stated, timezone, electedOfficeId }: MeetingPlan,
    now: Date,
    windowDays: number,
  ): MeetingOnDay[] {
    try {
      const today = dayInZone(now, timezone)
      return meetingsInWindow({
        scheduled: schedule
          ? recurrenceDays(schedule, today, shiftDay(today, windowDays)).map(
              (meetingDate) => ({ meetingDate, meetingTime: schedule.time }),
            )
          : [],
        stated,
        timezone,
        now,
        windowDays,
      })
    } catch (err) {
      this.logger.error(
        { err, electedOfficeId, rrule: schedule?.rrule, timezone },
        'meeting schedule could not be projected',
      )
      return []
    }
  }

  private async resolveTargetMeeting(
    organizationSlug: string,
    electedOfficeId: string,
    now: Date,
    windowDays: number,
    knownSchedule?: MeetingSchedule,
  ): Promise<TargetMeeting | null> {
    const plan = await this.loadMeetingPlan(
      organizationSlug,
      electedOfficeId,
      knownSchedule,
    )
    return plan ? this.nextMeetingInWindow(plan, now, windowDays) : null
  }

  async dispatchManual(
    electedOfficeId: string,
    kind: ManualDispatchKind,
    useImminenceGate = false,
    requestingUserId?: number,
  ): Promise<{ dispatched: boolean }> {
    const electedOffice = await this.client.electedOffice.findUnique({
      where: { id: electedOfficeId },
    })
    if (!electedOffice) return { dispatched: false }

    // A user session may only dispatch for an office it owns; M2M callers pass
    // no requestingUserId and are trusted to dispatch for any office.
    if (
      requestingUserId !== undefined &&
      electedOffice.userId !== requestingUserId
    ) {
      throw new ForbiddenException(
        'You do not have access to this elected office',
      )
    }

    const ctx = await this.resolveDispatchContext(electedOffice)
    if (!ctx) return { dispatched: false }

    if (kind === 'schedule') {
      await this.dispatchSchedule(ctx)
      return { dispatched: true }
    }

    // A briefing needs a meetingDate from the schedule. With the imminence
    // gate on, match the daily cron exactly: skip if a future briefing already
    // covers the official, and only dispatch when the next meeting falls
    // inside the 3-day window. With the gate off (the UI "brief now" button)
    // widen to 60 days so an operator can pre-brief any office.
    const now = new Date()
    if (useImminenceGate) {
      const futureBriefing = await this.model.findFirst({
        where: { electedOfficeId, meetingDate: { gte: now } },
        select: { id: true },
      })
      if (futureBriefing) return { dispatched: false }
    }

    const target = await this.resolveTargetMeeting(
      ctx.organizationSlug,
      ctx.electedOfficeId,
      now,
      useImminenceGate ? IMMINENCE_WINDOW_DAYS : MANUAL_DISPATCH_WINDOW_DAYS,
    )
    if (!target) return { dispatched: false }

    // dispatchBriefing returns undefined when the run wasn't enqueued (queue
    // not configured); don't report success in that case.
    const result = await this.dispatchBriefing(ctx, target)
    return { dispatched: !!result }
  }

  async previewManualDispatch(
    electedOfficeId: string,
    requestingUserId?: number,
  ): Promise<BriefingDispatchPreview> {
    const electedOffice = await this.client.electedOffice.findUnique({
      where: { id: electedOfficeId },
    })
    if (!electedOffice) {
      throw new NotFoundException(`electedOffice not found: ${electedOfficeId}`)
    }
    if (
      requestingUserId !== undefined &&
      electedOffice.userId !== requestingUserId
    ) {
      throw new ForbiddenException(
        'You do not have access to this elected office',
      )
    }

    const ctx = await this.resolveDispatchContext(electedOffice)
    const now = new Date()

    const futureBriefing = await this.model.findFirst({
      where: { electedOfficeId, meetingDate: { gte: now } },
      orderBy: { meetingDate: Prisma.SortOrder.asc },
      select: { meetingDate: true },
    })
    const coveredByBriefingDate = futureBriefing
      ? formatInTimeZone(futureBriefing.meetingDate, 'UTC', 'yyyy-MM-dd')
      : null

    const plan = ctx
      ? await this.loadMeetingPlan(ctx.organizationSlug, electedOfficeId)
      : null

    const imminentMeetingDate = plan
      ? (this.nextMeetingInWindow(plan, now, IMMINENCE_WINDOW_DAYS)
          ?.meetingDate ?? null)
      : null
    const nextMeetingDate = plan
      ? (this.nextMeetingInWindow(plan, now, MANUAL_DISPATCH_WINDOW_DAYS)
          ?.meetingDate ?? null)
      : null

    return {
      contextOk: ctx !== null,
      isServeIcp: ctx?.isServeIcp ?? null,
      scheduleKnown: !!plan?.schedule,
      nextMeetingDate,
      imminentMeetingDate,
      coveredByBriefingDate,
      gateWouldDispatch:
        ctx !== null && !futureBriefing && imminentMeetingDate !== null,
      overrideWouldDispatch: ctx !== null && nextMeetingDate !== null,
    }
  }

  // The briefing agent's `onArtifact`: the run keeps its artifact on its own
  // row and publishes no object, so the validated output arrives here. It runs
  // before the run is marked complete — a reader that waited for `completed`
  // would not see this run yet — and it can run twice for one run, so every
  // step below is safe to repeat.
  async onBriefingArtifact(
    run: {
      runId: string
      organizationSlug: string
      assertDistrict?: () => Promise<void>
    },
    artifact: PrismaJson.MeetingBriefingArtifact,
  ): Promise<void> {
    const [electedOffice, agentRun] = await Promise.all([
      this.client.electedOffice.findUnique({
        where: { organizationSlug: run.organizationSlug },
        select: { id: true, userId: true },
      }),
      this.client.agentRun.findUnique({
        where: { id: run.runId },
        select: { input: true, createdAt: true },
      }),
    ])
    if (!electedOffice) {
      this.logger.error(
        { runId: run.runId, organizationSlug: run.organizationSlug },
        'meeting_briefing completed but no ElectedOffice for the org',
      )
      return
    }
    if (!agentRun) {
      this.logger.error(
        { runId: run.runId },
        'meeting_briefing artifact arrived for a run that does not exist',
      )
      return
    }

    const authorizedOfficeBinding = run.assertDistrict
      ? await this.client.organization.findUniqueOrThrow({
          where: { slug: run.organizationSlug },
          select: { ownerId: true, positionId: true, overrideDistrictId: true },
        })
      : null
    await run.assertDistrict?.()
    await this.completeBriefingRun(
      {
        runId: run.runId,
        organizationSlug: run.organizationSlug,
        input: agentRun.input,
        createdAt: agentRun.createdAt,
        ...(authorizedOfficeBinding && { authorizedOfficeBinding }),
      },
      electedOffice,
      artifact,
      { agentRunId: run.runId, submissionId: submissionIdOf(agentRun.input) },
    )
  }

  // Everything a completed briefing run does to the product. The artifact is
  // already resolved.
  private async completeBriefingRun(
    run: BriefingRun,
    electedOffice: { id: string; userId: number },
    artifact: PrismaJson.MeetingBriefingArtifact,
    identity: BriefingRunIdentity,
  ): Promise<void> {
    // Critical work first (the briefing row). Location persistence comes
    // after so a hint-upsert failure can't block the row write. Location
    // persists regardless of briefing_status (writeBriefingRowFromArtifact
    // early-returns on placeholder statuses), so placeholder runs still
    // capture the hint.
    const written = await this.writeBriefingRowFromArtifact(
      run,
      electedOffice,
      artifact,
      identity,
    )
    // A run that lost its slot to a newer one describes a briefing no reader
    // will see, so it publishes nothing, refuses nothing and moves no hint onto
    // the slot. Its own upload row still gets a terminal refusal above, so a
    // pasted agenda is never left reading "Finishing up".
    if (written === 'lost_slot') return
    // Dashboard cards and item links are projections of the briefing row.
    // They sync only when this run's artifact became the row: a refused or
    // placeholder artifact must not rewrite the links of a briefing that is
    // still on screen. A sync failure must not block the row write either,
    // mirroring the location hint-upsert ordering above.
    if (written === 'published') {
      await this.syncDashboardCardsForBriefing(electedOffice.id, artifact)
      await this.syncBriefingItemLinks(
        electedOffice.id,
        run.organizationSlug,
        artifact,
      )
    }
    if (identity.submissionId === null) {
      await this.persistAgendaLocationFromArtifact(
        electedOffice.id,
        artifact,
        identity,
      )
    }
  }

  private async syncDashboardCardsForBriefing(
    electedOfficeId: string,
    artifact: PrismaJson.MeetingBriefingArtifact,
  ): Promise<void> {
    const dateString =
      typeof artifact.meeting_date === 'string' ? artifact.meeting_date : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) return

    try {
      const briefing = await this.model.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId,
            meetingDate: parseIsoDateAsUTC(dateString),
          },
        },
      })
      if (!briefing) return
      await this.dashboardCards.syncFromBriefing(briefing)
    } catch (err) {
      this.logger.error(
        { err, electedOfficeId, meetingDate: dateString },
        'dashboard card sync failed; continuing without blocking briefing',
      )
    }
  }

  private async syncBriefingItemLinks(
    electedOfficeId: string,
    organizationSlug: string,
    artifact: PrismaJson.MeetingBriefingArtifact,
  ): Promise<void> {
    const dateString =
      typeof artifact.meeting_date === 'string' ? artifact.meeting_date : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) return

    try {
      const briefing = await this.model.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId,
            meetingDate: parseIsoDateAsUTC(dateString),
          },
        },
        select: { id: true },
      })
      if (!briefing) return
      // MeetingBriefingArtifact is a loose JSONB type; cast to the
      // generated contract shape that carries executive_summary.items[].
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const full = artifact as unknown as MeetingBriefingFull
      await this.briefingItemLinks.syncLinksFromArtifact(
        briefing.id,
        organizationSlug,
        full,
      )
    } catch (err) {
      this.logger.error(
        { err, organizationSlug, meetingDate: dateString },
        'briefing item link sync failed; continuing without blocking briefing',
      )
    }
  }

  private async upsertResourceLocation(args: {
    electedOfficeId: string
    type: MeetingResourceLocationType
    description: string
    agentRunId?: string | null
  }): Promise<void> {
    const { electedOfficeId, type, description, agentRunId } = args
    await this.client.meetingResourceLocation.upsert({
      where: { electedOfficeId_type: { electedOfficeId, type } },
      create: {
        electedOfficeId,
        type,
        description,
        agentRunId,
      },
      // A hint names the run that discovered it. A retired engine's pointer
      // left in place would credit a run that found nothing, so it is cleared
      // rather than carried onto a row a gp-api run now owns.
      update: {
        description,
        experimentRunId: null,
        agentRunId: agentRunId ?? null,
      },
    })
  }

  // The meeting_schedule agent's `onArtifact`: write the office's schedule row,
  // chain a briefing if the office is due one, then record the location hint —
  // in that order, because a hint-upsert failure must not cost a briefing. It
  // can run twice for one run, so both steps are safe to repeat. A run that
  // loses the row to a newer one chains nothing and leaves the hint alone, and
  // it passes no known schedule to the gate: the row is what the office's
  // briefing must be built from, not this run's older artifact.
  async onScheduleArtifact(
    run: { runId: string; organizationSlug: string },
    schedule: MeetingScheduleOutput,
  ): Promise<void> {
    const eo = await this.client.electedOffice.findUnique({
      where: { organizationSlug: run.organizationSlug },
      select: {
        id: true,
        organizationSlug: true,
        userId: true,
        onboardingCompletedAt: true,
      },
    })
    if (!eo) {
      this.logger.warn(
        { runId: run.runId },
        'schedule run completed for an organization with no elected office',
      )
      return
    }

    const agentRun = await this.client.agentRun.findUnique({
      where: { id: run.runId },
      select: { createdAt: true },
    })
    if (!agentRun) {
      this.logger.error(
        { runId: run.runId },
        'meeting_schedule artifact arrived for a run that does not exist',
      )
      return
    }
    const organization = await this.client.organization.findUnique({
      where: { slug: run.organizationSlug },
    })
    const serveContext = organization
      ? await this.organizations.resolveServeContext(organization)
      : null
    if (
      schedule.status === 'found' &&
      serveContext?.l2DistrictName &&
      !jurisdictionMatchesDistrict(
        schedule.jurisdiction,
        serveContext.l2DistrictName,
        serveContext.state,
        serveContext.l2DistrictType,
      )
    ) {
      this.logger.error(
        {
          runId: run.runId,
          jurisdiction: schedule.jurisdiction,
          districtName: serveContext.l2DistrictName,
        },
        'meeting_schedule jurisdiction does not match the office district; not writing',
      )
      return
    }
    const written = await this.upsertMeetingSchedule({
      electedOfficeId: eo.id,
      artifact: schedule,
      sourceRunId: run.runId,
      sourceRunCreatedAt: agentRun.createdAt,
    })
    if (!written) {
      this.logger.info(
        { runId: run.runId, electedOfficeId: eo.id },
        'meeting_schedule did not write its row; skipping the briefing chain and location hint',
      )
      return
    }

    if (isAutomationEnabled() && eo.onboardingCompletedAt) {
      await this.dispatchBriefingIfNeeded(eo, new Date(), {
        skipActivityGate: true,
        knownSchedule: toMeetingSchedule(schedule),
      }).catch((err: unknown) => {
        this.logger.error(
          { err, electedOfficeId: eo.id, scheduleRunId: run.runId },
          'dispatchBriefingIfNeeded failed after schedule completion',
        )
      })
    }

    const description = schedule.discovered_schedule_location
    if (!description) return
    await this.upsertResourceLocation({
      electedOfficeId: eo.id,
      type: MeetingResourceLocationType.SCHEDULE,
      description,
    })
  }

  // The meetingBriefingsDaily schedule's worker (src/jobs/jobs.registry.ts).
  // Sends one meetingBriefingDispatch job per candidate office; the key pins
  // each to its office and UTC day, so a second run that day sends nothing
  // new while the first run's jobs are still queued.
  async fanOutDailyBriefings(): Promise<void> {
    if (!isAutomationEnabled()) {
      this.logger.info(
        'meetings automation disabled; skipping daily briefing cron',
      )
      return
    }

    const now = new Date()

    // DB-side pre-filter: skip offices that provably can never dispatch, so
    // only candidates get a job instead of every elected office.
    // Offices that haven't finished Serve onboarding are skipped by policy:
    // nobody has opened them, and a briefing is a paid agent run. The other
    // two predicates are strictly necessary conditions for dispatch, so they
    // never drop an office that dispatchBriefingIfNeeded would have briefed:
    //   1. The imminence gate calls resolveTargetMeeting ->
    //      loadLatestScheduleForOrg, which reads the office's MeetingSchedule
    //      row. No row => resolveTargetMeeting returns null => skip.
    //   2. Coverage dedupe skips any office already covered by a future
    //      briefing (meetingDate >= now).
    // The remaining gates (activity, imminence window, in-flight dedupe) depend
    // on the schedule's artifact / user metadata and can't be expressed here,
    // so they stay in the per-office job.
    // An office with a schedule row, or a first meeting the official stated,
    // which is a meeting to brief with or without a schedule.
    const offices = await this.client.electedOffice.findMany({
      where: {
        onboardingCompletedAt: { not: null },
        OR: [
          { meetingSchedule: { isNot: null } },
          { statedFirstMeeting: { isNot: null } },
        ],
        meetingBriefings: { none: { meetingDate: { gte: now } } },
      },
      select: { id: true },
    })

    const day = now.toISOString().slice(0, 10)
    await this.jobs.sendMany(
      'meetingBriefingDispatch',
      offices.map(({ id }) => ({
        data: { electedOfficeId: id },
        key: `${id}:${day}`,
      })),
    )
    this.logger.info(
      { offices: offices.length },
      'Daily meeting briefings fanned out',
    )
  }

  // The meetingBriefingDispatch job's worker: the daily cron's gates for one
  // office, activity gate included.
  async dispatchDailyBriefing(
    job: JobRun<{ electedOfficeId: string }>,
  ): Promise<void> {
    const eo = await this.client.electedOffice.findUnique({
      where: { id: job.data.electedOfficeId },
      select: {
        id: true,
        organizationSlug: true,
        userId: true,
        onboardingCompletedAt: true,
      },
    })
    if (!eo?.onboardingCompletedAt) return
    await this.dispatchBriefingIfNeeded(eo, new Date())
  }

  /**
   * On-demand landing catch-up: dispatch the caller's own briefing if the
   * cron's gates would allow it, skipping only the activity gate — landing
   * on the dashboard already proves the user is active. Reuses the exact
   * same eligibility function as the cron (`dispatchBriefingIfNeeded`).
   */
  async dispatchBriefingIfDue(
    electedOffice: ElectedOffice,
  ): Promise<BriefingDispatchOutcome> {
    return this.dispatchBriefingIfNeeded(
      {
        id: electedOffice.id,
        organizationSlug: electedOffice.organizationSlug,
        userId: electedOffice.userId,
      },
      new Date(),
      { skipActivityGate: true },
    )
  }

  private async dispatchBriefingIfNeeded(
    eo: { id: string; organizationSlug: string; userId: number },
    now: Date,
    options: {
      skipActivityGate?: boolean
      knownSchedule?: MeetingSchedule
    } = {},
  ): Promise<BriefingDispatchOutcome> {
    const notDispatched: BriefingDispatchOutcome = {
      dispatched: false,
      inFlight: false,
      meetingDate: null,
    }

    // Coverage dedupe: skip if a briefing already covers an upcoming meeting.
    const futureBriefing = await this.model.findFirst({
      where: { electedOfficeId: eo.id, meetingDate: { gte: now } },
      select: { id: true },
    })
    if (futureBriefing) return notDispatched

    // In-flight dedupe: a briefing run for this office was already dispatched
    // and hasn't completed yet (no MeetingBriefing row exists yet to catch
    // above). Without this, calling the on-demand path repeatedly while a
    // cron-dispatched run is still processing would double-dispatch.
    //
    // `agent_run` is the only table a run lives in, so the gate reads it alone
    // (docs/adr/2026-12-05-the-pmf-engine-is-retired.md).
    const inFlightRun = await this.findInFlightBriefingRun(eo.organizationSlug)
    if (inFlightRun) {
      return {
        dispatched: false,
        inFlight: true,
        meetingDate: inFlightRun.meetingDate,
      }
    }

    // Imminence gate: only dispatch when the schedule shows a meeting
    // within IMMINENCE_WINDOW_DAYS. No schedule → no briefing.
    const target = await this.resolveTargetMeeting(
      eo.organizationSlug,
      eo.id,
      now,
      IMMINENCE_WINDOW_DAYS,
      options.knownSchedule,
    )
    if (!target) return notDispatched

    // `eo` already carries the id / organizationSlug / userId that
    // resolveDispatchContext needs, so we skip the redundant full-row
    // findUnique the loop used to do per office (fetch once, up top).
    const ctx = await this.resolveDispatchContext(eo)
    if (!ctx) return notDispatched

    // Activity gate: skip on the cron path when the user hasn't opened the
    // product within INACTIVITY_THRESHOLD_DAYS, firing a re-engagement
    // signal instead. The on-demand path sets skipActivityGate so a user
    // who just landed on the dashboard isn't blocked by their own stale
    // lastVisited from before this request.
    if (!options.skipActivityGate && isInactiveUser(ctx.lastVisitedMs, now)) {
      await this.trackBriefingDispatchSkippedInactive({
        userId: eo.userId,
        electedOfficeId: eo.id,
        target,
        lastVisitedMs: ctx.lastVisitedMs,
        now,
      })
      return notDispatched
    }

    await this.dispatchBriefing(ctx, target)
    return { dispatched: true, inFlight: true, meetingDate: target.meetingDate }
  }

  private async resolveDispatchContext(
    electedOffice: Pick<ElectedOffice, 'id' | 'organizationSlug' | 'userId'>,
  ): Promise<DispatchContext | null> {
    const [user, organization] = await Promise.all([
      this.client.user.findUnique({
        where: { id: electedOffice.userId },
      }),
      this.client.organization.findUnique({
        where: { slug: electedOffice.organizationSlug },
      }),
    ])

    if (!user?.clerkId) {
      this.logger.warn(
        { electedOfficeId: electedOffice.id },
        'skipping dispatch: user has no clerkId',
      )
      return null
    }

    const officialName = getUserFullName(user)
    const serveCtx = organization
      ? await this.organizations.resolveServeContext(organization)
      : null

    if (!serveCtx || !officialName) {
      this.logger.warn(
        {
          electedOfficeId: electedOffice.id,
          missing: {
            state: !serveCtx?.state,
            positionName: !serveCtx?.positionName,
            officialName: !officialName,
          },
        },
        'skipping dispatch: missing required context',
      )
      return null
    }

    return {
      electedOfficeId: electedOffice.id,
      organizationSlug: electedOffice.organizationSlug,
      clerkUserId: user.clerkId,
      officialName,
      state: serveCtx.state,
      positionName: serveCtx.positionName,
      l2DistrictType: serveCtx.l2DistrictType,
      l2DistrictName: serveCtx.l2DistrictName,
      isServeIcp: serveCtx.isServeIcp,
      lastVisitedMs: user.metaData?.lastVisited,
    }
  }

  private async trackBriefingDispatchSkippedInactive(args: {
    userId: number
    electedOfficeId: string
    target: TargetMeeting
    lastVisitedMs: number | undefined
    now: Date
  }): Promise<void> {
    const { userId, electedOfficeId, target, lastVisitedMs, now } = args
    try {
      await this.analytics.track(
        userId,
        EVENTS.BriefingAssistant.DispatchSkipped,
        {
          electedOfficeId,
          meetingDate: parseIsoDateAsUTC(target.meetingDate).getTime(),
          meetingName: target.meetingName ?? null,
          daysUntilMeeting: differenceInCalendarDays(
            parseIsoDateAsUTC(target.meetingDate),
            parseIsoDateAsUTC(formatInTimeZone(now, 'UTC', 'yyyy-MM-dd')),
          ),
          lastVisitedAt: lastVisitedMs ?? null,
          daysSinceLastVisit: lastVisitedMs
            ? differenceInCalendarDays(now, new Date(lastVisitedMs))
            : null,
        },
      )
    } catch (err) {
      this.logger.error(
        { err, userId },
        '[SEGMENT] Failed to track Briefing Assistant - Dispatch Skipped',
      )
    }
  }

  private async persistAgendaLocationFromArtifact(
    electedOfficeId: string,
    artifact: PrismaJson.MeetingBriefingArtifact,
    identity: BriefingProvenance,
  ): Promise<void> {
    const description = extractDiscoveredAgendaLocation(artifact)
    if (!description) return
    await this.upsertResourceLocation({
      electedOfficeId,
      type: MeetingResourceLocationType.AGENDA,
      description,
      ...identity,
    })
  }

  // Resolve the (meetingTime, meetingTimezone) to persist. The platform path
  // requires a valid HH:MM time and a timezone and returns null (skip the row)
  // when either is malformed. The user-agenda path dispatches without those
  // PARAMS — the meeting often isn't on any platform for the agent to read a
  // time from (ad-hoc / small-jurisdiction meetings are the whole point of
  // letting a user supply the packet) — so it persists with empty values
  // rather than skipping. Blocking there would strand the user on a perpetual
  // "processing" pill for exactly the meetings this feature targets.
  private resolveMeetingTimeFields(
    artifact: PrismaJson.MeetingBriefingArtifact,
    userSuppliedAgenda: boolean,
    runId: string,
  ): { meetingTime: string; meetingTimezone: string } | null {
    const rawTime =
      typeof artifact.meeting_time === 'string' ? artifact.meeting_time : ''
    const timeValid = /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(rawTime)
    if (!timeValid && !userSuppliedAgenda) {
      this.logger.error(
        { runId, meetingTime: rawTime },
        'meeting_briefing artifact has invalid meeting_time',
      )
      return null
    }

    const rawTimezone =
      typeof artifact.meeting_timezone === 'string'
        ? artifact.meeting_timezone
        : ''
    if (!rawTimezone && !userSuppliedAgenda) {
      this.logger.error(
        { runId },
        'meeting_briefing artifact missing meeting_timezone',
      )
      return null
    }

    return {
      meetingTime: timeValid ? rawTime : '',
      meetingTimezone: rawTimezone,
    }
  }

  private async writeBriefingRowFromArtifact(
    run: BriefingRun,
    electedOffice: { id: string; userId: number },
    artifact: PrismaJson.MeetingBriefingArtifact,
    identity: BriefingRunIdentity,
  ): Promise<BriefingWriteOutcome> {
    const briefingStatus = artifact.briefing_status
    if (briefingStatus === undefined) {
      this.logger.error(
        { runId: run.runId },
        'meeting_briefing artifact missing briefing_status field',
      )
      return 'refused'
    }
    if (briefingStatus === 'error') {
      this.logger.error(
        { runId: run.runId, briefingStatus },
        'meeting_briefing artifact reports an unrecoverable error; skipping row write',
      )
      return 'refused'
    }
    if (
      briefingStatus !== 'briefing_ready' &&
      briefingStatus !== 'agenda_provided_by_user'
    ) {
      this.logger.info(
        { runId: run.runId, briefingStatus },
        'meeting_briefing produced a placeholder; skipping row write so the next cron run retries',
      )
      const reason = placeholderRefusalReason(run, briefingStatus, artifact)
      const recorded = await this.recordUploadRefusal(
        electedOffice.id,
        identity,
        reason,
      )
      await this.trackAgendaNotCreated(
        run,
        electedOffice,
        briefingStatus,
        artifact,
        recorded ? reason : undefined,
      )
      return 'refused'
    }

    const dateString =
      typeof artifact.meeting_date === 'string' ? artifact.meeting_date : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
      this.logger.error(
        { runId: run.runId, dateString },
        'meeting_briefing artifact has invalid meeting_date',
      )
      return 'refused'
    }

    const refusal = await this.assessPublishability(
      run,
      electedOffice.id,
      briefingStatus,
      dateString,
      artifact,
      identity,
    )
    if (refusal) {
      this.logger.warn(
        {
          runId: run.runId,
          briefingStatus,
          refusal: refusal.slice(0, REFUSAL_REASON_MAX),
        },
        'meeting_briefing refused as ready; slot stays open for a retry',
      )
      await this.recordUploadRefusal(electedOffice.id, identity, refusal)
      await this.trackAgendaNotCreated(
        run,
        electedOffice,
        'awaiting_agenda',
        artifact,
        refusal.slice(0, REFUSAL_REASON_MAX),
      )
      return 'refused'
    }

    const resolved = this.resolveMeetingTimeFields(
      artifact,
      briefingStatus === 'agenda_provided_by_user',
      run.runId,
    )
    if (!resolved) return 'refused'
    const { meetingTime, meetingTimezone } = resolved

    const electedOfficeId = electedOffice.id
    const published = await this.publishToSlot({
      run,
      electedOfficeId,
      dateString,
      meetingTime,
      meetingTimezone,
      artifact,
      identity,
    })
    if (published === 'lost_slot') {
      this.logger.warn(
        { runId: run.runId, electedOfficeId, meetingDate: dateString },
        'meeting_briefing finished after a newer run took its slot; not publishing',
      )
      // Its own upload row still gets a terminal reason, so the official is
      // never left watching a run that has nothing to publish.
      await this.recordUploadRefusal(
        electedOffice.id,
        identity,
        `superseded_by_newer_run:${dateString}`,
      )
      return 'lost_slot'
    }

    if (published === 'written') {
      await this.trackAgendaPickedUp({
        userId: electedOffice.userId,
        electedOfficeId,
        artifact,
        dateString,
        meetingTime,
        meetingTimezone,
      })
    }
    return 'published'
  }

  // The lock serializes comparing the current slot owner with replacing it.
  private async publishToSlot(args: {
    run: BriefingRun
    electedOfficeId: string
    dateString: string
    meetingTime: string
    meetingTimezone: string
    artifact: PrismaJson.MeetingBriefingArtifact
    identity: BriefingRunIdentity
  }): Promise<'written' | 'retry' | 'lost_slot'> {
    const {
      run,
      electedOfficeId,
      dateString,
      meetingTime,
      meetingTimezone,
      artifact,
      identity: { submissionId, ...provenance },
    } = args

    return this.client.$transaction(async (tx) => {
      const slotLockKey = `briefing-slot:${electedOfficeId}:${dateString}`
      const lockSlot = () =>
        tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${slotLockKey}))`
      // Match the old writers' lock order while both versions are live:
      // native submissions lock the upload explicitly before the slot lock;
      // legacy runs take the slot lock before the publication trigger runs.
      if (submissionId === null) await lockSlot()

      let uploadId: string | undefined
      if (artifact.briefing_status === 'agenda_provided_by_user') {
        const ownership =
          submissionId !== null
            ? Prisma.sql`submission_id = ${submissionId}`
            : Prisma.sql`agent_run_id = ${provenance.agentRunId}`
        const [upload] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM user_agenda_upload
          WHERE elected_office_id = ${electedOfficeId}
            AND meeting_date = ${targetDateFor(run, dateString)}::date
            AND ${ownership}
            AND (source_url <> '' OR upload_key <> '')
          FOR UPDATE
        `
        if (!upload) return 'lost_slot'
        uploadId = upload.id
      }

      if (submissionId !== null) await lockSlot()
      const binding = run.authorizedOfficeBinding
      if (binding) {
        const authorized = await tx.$queryRaw<Array<{ slug: string }>>`
          SELECT o.slug FROM organization o
          JOIN elected_office eo ON eo.organization_slug = o.slug
          WHERE o.slug = ${run.organizationSlug}
            AND eo.id = ${electedOfficeId}
            AND o.owner_id = ${binding.ownerId}
            AND o.position_id IS NOT DISTINCT FROM ${binding.positionId}
            AND o.override_district_id IS NOT DISTINCT FROM
              ${binding.overrideDistrictId}
            AND eo.win_source::text IS DISTINCT FROM
              ${ElectedOfficeWinSource.pending}
          FOR SHARE OF o, eo
        `
        if (!authorized.length) {
          throw new Error('The briefing district is no longer authorized')
        }
      }

      const slotKey = uploadRowKey(electedOfficeId, dateString)
      const held = await tx.meetingBriefing.findUnique({
        where: { electedOfficeId_meetingDate: slotKey },
        select: {
          agentRunId: true,
          sourceRunCreatedAt: true,
        },
      })
      if (held && held.agentRunId === provenance.agentRunId) return 'retry'
      // The migration reconciles old stamps from existing run links so
      // ordering no longer needs to look up the run behind a slot.
      if (
        held?.sourceRunCreatedAt &&
        isBefore(run.createdAt, held.sourceRunCreatedAt)
      ) {
        return 'lost_slot'
      }

      const sourceRunCreatedAt = run.createdAt
      await tx.meetingBriefing.upsert({
        where: { electedOfficeId_meetingDate: slotKey },
        create: {
          ...slotKey,
          meetingTime,
          meetingTimezone,
          ...provenance,
          artifact,
          sourceRunCreatedAt,
        },
        update: {
          meetingTime,
          meetingTimezone,
          ...provenance,
          experimentRunId: null,
          artifactBucket: null,
          artifactKey: null,
          artifact,
          sourceRunCreatedAt,
        },
      })
      if (uploadId) {
        await tx.userAgendaUpload.update({
          where: { id: uploadId },
          data: {
            refusalReason: null,
            publishedAt: new Date(),
            publishedMeetingDate: slotKey.meetingDate,
          },
        })
      }
      return 'written'
    })
  }

  /**
   * Leave the refusal reason on the upload row that dispatched this run, so
   * the Briefings page can say why the pasted agenda did not become a
   * briefing. Automatic runs have no upload row and this is a no-op for them.
   */
  // Matched by the submission it was dispatched for, falling back to the run id
  // for a row that has none (a row from before the column existed, and every
  // PMF Engine row). Matching by run alone would be wrong for a native run: a
  // manifest shape change starts a successor that inherits the submission but
  // not the retired run's id.
  private async recordUploadRefusal(
    electedOfficeId: string,
    identity: BriefingRunIdentity,
    reason: string,
  ): Promise<boolean> {
    const { count } = await this.client.userAgendaUpload.updateMany({
      where: { electedOfficeId, ...uploadRowMatch(identity) },
      data: { refusalReason: reason.slice(0, REFUSAL_REASON_MAX) },
    })
    return count > 0
  }

  /**
   * Decide whether a ready or user-provided artifact may become a briefing
   * row. Returns null when it may, otherwise a short machine-readable reason.
   *
   * The agent's own agenda_availability value is the first signal: the
   * instruction forbids a ready briefing when this meeting's agenda was
   * unavailable, and this is where that rule is enforced rather than trusted.
   * The date the agenda document itself states is the second. For a pasted
   * or uploaded packet, a stated date more than PACKET_DATE_TOLERANCE_DAYS
   * from the target, or an agent-reported mismatch, is a refusal: the
   * official chose the slot, so a packet for another meeting is a wrong link
   * or a wrong slot, and the reason is stored on the upload row so the page
   * can say so. For a discovered agenda the same condition is only logged,
   * because in the review date heuristics refused good briefings; it becomes
   * a refusal in the dated follow-up once live runs show the rate. A
   * user-provided run must also have its upload row for this run.
   *
   * An artifact without agenda_availability (produced before the field
   * existed) is published with a warning log; that allowance closes in the
   * same follow-up once every live run records the field.
   */
  private async assessPublishability(
    run: BriefingRun,
    electedOfficeId: string,
    briefingStatus: 'briefing_ready' | 'agenda_provided_by_user',
    dateString: string,
    artifact: PrismaJson.MeetingBriefingArtifact,
    identity: BriefingRunIdentity,
  ): Promise<string | null> {
    const runMetadata = artifact.run_metadata
    const availability = readStringField(runMetadata, 'agenda_availability')
    if (availability === null) {
      this.logger.warn(
        { runId: run.runId, briefingStatus },
        'meeting_briefing has no agenda_availability; publishing unchecked',
      )
    } else if (!PUBLISHABLE_AGENDA_AVAILABILITY.has(availability)) {
      return `agenda_unavailable:${availability}`
    }

    // The slot the run was dispatched for. The artifact's meeting_date is
    // supposed to echo it but has not always, and the agent writes both the
    // stated date and meeting_date, so comparing those two would let a
    // packet for another meeting through whenever it copied the packet's date.
    const targetDate = targetDateFor(run, dateString)
    const { statedDate, statesAnotherMeeting } = packetDateCheck(
      runMetadata,
      targetDate,
    )

    if (briefingStatus === 'briefing_ready') {
      if (identity.submissionId !== null) return 'user_agenda_not_used'
      if (statesAnotherMeeting) {
        this.logger.warn(
          {
            runId: run.runId,
            briefingStatus,
            statedDate,
            targetDate,
            dateString,
          },
          'meeting_briefing discovered agenda states another meeting date; publishing',
        )
      }
      return null
    }

    const upload = await this.client.userAgendaUpload.findUnique({
      where: {
        electedOfficeId_meetingDate: uploadRowKey(electedOfficeId, targetDate),
      },
      select: {
        submissionId: true,
        agentRunId: true,
        sourceUrl: true,
        uploadKey: true,
      },
    })
    // The row names the submission that dispatched this run. A row a newer
    // submission has rewritten no longer matches, which is the same refusal as
    // a missing row: its document is not the one this artifact read.
    if (
      !upload ||
      !uploadRowMatchesRun(upload, identity) ||
      (!upload.sourceUrl && !upload.uploadKey)
    ) {
      return 'no_user_agenda_upload_for_run'
    }
    return statesAnotherMeeting
      ? `packet_date_mismatch:${statedDate ?? 'unknown'}:${targetDate}`
      : null
  }

  // The lookup's target date comes from the dispatch params (the
  // imminence-gate / next-occurrence date the run was asked to brief);
  // the artifact's meeting_date is the fallback for runs dispatched
  // without one. Both UTC midnights in the diff keep daysUntilMeeting
  // independent of the server's local timezone.
  private async trackAgendaNotCreated(
    run: BriefingRun,
    electedOffice: { id: string; userId: number },
    briefingStatus: 'awaiting_agenda' | 'no_meeting_found',
    artifact: PrismaJson.MeetingBriefingArtifact,
    refusalReason?: string,
  ): Promise<void> {
    const targetDate =
      readStringField(run.input, 'meetingDate') ??
      (typeof artifact.meeting_date === 'string' ? artifact.meeting_date : null)
    const validDate =
      targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) ? targetDate : null

    try {
      await this.analytics.track(
        electedOffice.userId,
        EVENTS.BriefingAssistant.AgendaNotCreated,
        {
          electedOfficeId: electedOffice.id,
          agentRunId: run.runId,
          briefingStatus,
          // Set when gp-api refused a ready artifact, or when a placeholder
          // ended a user-provided run, so dashboards can tell those from an
          // automatic run's placeholder.
          ...(refusalReason ? { refusalReason } : {}),
          ...(validDate
            ? {
                meetingDate: parseIsoDateAsUTC(validDate).getTime(),
                daysUntilMeeting: differenceInCalendarDays(
                  parseIsoDateAsUTC(validDate),
                  parseIsoDateAsUTC(
                    formatInTimeZone(new Date(), 'UTC', 'yyyy-MM-dd'),
                  ),
                ),
              }
            : {}),
        },
      )
    } catch (err) {
      this.logger.error(
        { err, userId: electedOffice.userId },
        '[SEGMENT] Failed to track Briefing Assistant - Agenda Not Created',
      )
    }
  }

  // True once per office: on the first briefing-ready event after its holder
  // asked for a text. HubSpot sends the text off that event, so the yes must
  // not ride on a second one. One conditional write claims it, so two
  // briefings finishing together cannot both carry it. The reminder rides on
  // an analytics call and is best-effort like it: this runs after the
  // briefing row is written and before its syncs, and the queue consumer does
  // not retry a throw. A failed claim leaves the yes unspent for the next
  // briefing-ready event.
  private async claimTextReminder(electedOfficeId: string): Promise<boolean> {
    try {
      const { count } = await this.client.electedOffice.updateMany({
        where: {
          id: electedOfficeId,
          briefingTextReminderAt: { not: null },
          briefingTextReminderSentAt: null,
        },
        data: { briefingTextReminderSentAt: new Date() },
      })
      return count === 1
    } catch (err) {
      this.logger.error(
        { err, electedOfficeId },
        'text reminder claim failed; sending the event without it',
      )
      return false
    }
  }

  // The event that carried the yes was not sent, so the yes is still owed:
  // the next briefing-ready event may claim it again.
  private async releaseTextReminder(electedOfficeId: string): Promise<void> {
    try {
      await this.client.electedOffice.updateMany({
        where: {
          id: electedOfficeId,
          briefingTextReminderSentAt: { not: null },
        },
        data: { briefingTextReminderSentAt: null },
      })
    } catch (err) {
      this.logger.error(
        { err, electedOfficeId },
        'text reminder release failed; the yes stays spent with no text sent',
      )
    }
  }

  private async trackAgendaPickedUp({
    userId,
    electedOfficeId,
    artifact,
    dateString,
    meetingTime,
    meetingTimezone,
  }: {
    userId: number
    electedOfficeId: string
    artifact: PrismaJson.MeetingBriefingArtifact
    dateString: string
    meetingTime: string
    meetingTimezone: string
  }): Promise<void> {
    const meetingType = artifact.meeting_name ?? ''
    const topItems = readTopAgendaItems(artifact, 3)
    const execSummary = await this.generateAgendaHook({
      userId,
      meetingType,
      meetingDate: dateString,
      topItems,
      leadInFallback: readLeadIn(artifact),
    })

    // The user-agenda path persists empty meetingTime/meetingTimezone, which
    // would make fromZonedTime produce NaN. Only emit the exact-instant
    // property when both are present so HubSpot's datetime field stays valid.
    const meetingDateTime =
      meetingTime && meetingTimezone
        ? fromZonedTime(
            `${dateString}T${meetingTime}:00`,
            meetingTimezone,
          ).getTime()
        : null

    const textReminder = await this.claimTextReminder(electedOfficeId)

    try {
      await this.analytics.track(
        userId,
        EVENTS.BriefingAssistant.AgendaCreated,
        {
          textReminder,
          agendaId: dateString,
          meetingDate: parseIsoDateAsUTC(dateString).getTime(),
          ...(meetingDateTime !== null ? { meetingDateTime } : {}),
          meetingTime,
          meetingTimezone,
          meetingPlace: artifact.location ?? '',
          meetingType,
          execSummary,
          ...flattenTopAgendaItems(topItems),
        },
      )
    } catch (err) {
      this.logger.error(
        { err, userId, textReminder },
        '[SEGMENT] Failed to track Briefing Assistant - Agenda Created',
      )
      if (textReminder) await this.releaseTextReminder(electedOfficeId)
    }
  }

  private async generateAgendaHook({
    userId,
    meetingType,
    meetingDate,
    topItems,
    leadInFallback,
  }: {
    userId: number
    meetingType: string
    meetingDate: string
    topItems: { title: string; overview: string }[]
    leadInFallback: string
  }): Promise<string> {
    if (topItems.length === 0) return leadInFallback

    const itemsBlock = topItems
      .map(
        (it, i) =>
          `${i + 1}. ${it.title}${it.overview ? `\n   ${it.overview}` : ''}`,
      )
      .join('\n')

    const messages: LlmMessage[] = [
      {
        role: 'system',
        content:
          'You write short, attention-grabbing previews that get a sitting elected official to open their meeting briefing. Lead with what is at stake. Be concrete, never breathless. No greetings, no meta ("this briefing covers..."), no hedging. Maximum 2 sentences, ideally 1. Second person ("you"). Plain language. End with a period.',
      },
      {
        role: 'user',
        content: `Meeting: ${meetingType || 'Upcoming meeting'} on ${meetingDate}\n\nTop 3 items (in order of importance):\n${itemsBlock}\n\nWrite a 1-2 sentence hook that previews what this meeting is really about, based on these three items only. Focus on the votes or decisions, not procedure.`,
      },
    ]

    try {
      const result = await this.llm.chatCompletion({
        messages,
        temperature: 0.4,
        maxTokens: 200,
        userId: String(userId),
      })
      const hook = result.content.trim()
      return hook || leadInFallback
    } catch (err) {
      this.logger.error(
        { err, userId, meetingDate },
        'Failed to generate Briefing Assistant - Agenda Created hook; falling back to lead_in',
      )
      return leadInFallback
    }
  }
}

const isRecord = (
  value: Prisma.JsonValue | undefined,
): value is { [key: string]: Prisma.JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readLeadIn = (artifact: PrismaJson.MeetingBriefingArtifact): string => {
  const es = artifact['executive_summary']
  if (!isRecord(es)) return ''
  const leadIn = es['lead_in']
  return typeof leadIn === 'string' ? leadIn : ''
}

const flattenTopAgendaItems = (
  items: { title: string; overview: string }[],
): Record<string, string> => {
  const flat: Record<string, string> = {}
  items.forEach((item, idx) => {
    const n = idx + 1
    flat[`agendaItem${n}Name`] = item.title
    flat[`agendaItem${n}Description`] = item.overview
  })
  return flat
}

const readTopAgendaItems = (
  artifact: PrismaJson.MeetingBriefingArtifact,
  limit: number,
): { title: string; overview: string }[] => {
  const items = artifact['items']
  if (!Array.isArray(items)) return []
  const summaryItems = readExecutiveSummaryItems(artifact)
  return items
    .slice(0, limit)
    .map((item) => {
      if (!isRecord(item)) return { title: '', overview: '' }
      const title = typeof item['title'] === 'string' ? item['title'] : ''
      const itemId = typeof item['id'] === 'string' ? item['id'] : ''
      const overview = itemId ? (summaryItems.get(itemId) ?? '') : ''
      return { title, overview }
    })
    .filter((it) => it.title.length > 0)
}

const readExecutiveSummaryItems = (
  artifact: PrismaJson.MeetingBriefingArtifact,
): Map<string, string> => {
  const map = new Map<string, string>()
  const es = artifact['executive_summary']
  if (!isRecord(es)) return map
  const items = es['items']
  if (!Array.isArray(items)) return map
  for (const item of items) {
    if (!isRecord(item)) continue
    const itemId = item['item_id']
    const overview = item['overview']
    if (typeof itemId === 'string' && typeof overview === 'string') {
      map.set(itemId, overview)
    }
  }
  return map
}
