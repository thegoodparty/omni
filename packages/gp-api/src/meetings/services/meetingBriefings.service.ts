import { BriefingDispatchPreview } from '@goodparty_org/contracts'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { runsOnGpApi } from '@/agents/agents.registry'
import { AgentsService } from '@/agents/agents.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import {
  MeetingBriefingFull,
  MeetingSchedule,
} from '@/generated/agent-job-contracts'
import { LlmService } from '@/llm/services/llm.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { ISO_DATE_ONLY_RE, parseIsoDateAsUTC } from '@/shared/util/date.util'
import { isInactiveUser } from '@/shared/util/userActivity.util'
import { getUserFullName } from '@/users/util/users.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { BraintrustService } from '@/vendors/braintrust/braintrust.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import {
  BadGatewayException,
  ConflictException,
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
  ExperimentRun,
  ExperimentRunStatus,
  MeetingResourceLocationType,
  Prisma,
} from '../../generated/prisma'
import { addDays, differenceInCalendarDays, isAfter, isBefore } from 'date-fns'
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'
import { type LlmMessage } from '@/llm/types/llmMessages.types'
import { rrulestr } from 'rrule'
import { z } from 'zod'
import { PrismaService } from '@/prisma/prisma.service'
import { isJsonObject } from '@/shared/util/objects.util'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { DashboardCardsService } from '@/dashboardCards/services/dashboardCards.service'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { isTestUser } from '@/users/util/users.util'
import {
  type MeetingScheduleOutput,
  MeetingScheduleOutputSchema,
  toMeetingSchedule,
} from '../meetingScheduleAgent/meetingSchedule.schema'
import { MeetingBriefingInputSchema } from '../meetingBriefingAgent/meetingBriefing.schema'
import { BriefingItemLinksService } from './briefingItemLinks.service'

const parseBriefingArtifact = (
  raw: string,
): PrismaJson.MeetingBriefingArtifact =>
  // JSON.parse returns unknown — no way to infer parsed shape at compile time
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  JSON.parse(raw) as PrismaJson.MeetingBriefingArtifact
const parseSchedule = (raw: string): MeetingSchedule =>
  // JSON.parse returns unknown — no way to infer parsed shape at compile time
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  JSON.parse(raw) as MeetingSchedule

const SCHEDULE_EXPERIMENT_TYPE = 'meeting_schedule'
const BRIEFING_EXPERIMENT_TYPE = 'meeting_briefing'

/**
 * Extract the `elected_office_id` field from an ExperimentRun's params
 * JSONB column without an unsafe cast. Returns null if the params is
 * not an object, the key is missing, or the value isn't a string.
 */
const extractElectedOfficeId = (params: unknown): string | null => {
  if (
    typeof params !== 'object' ||
    params === null ||
    Array.isArray(params) ||
    !('elected_office_id' in params)
  ) {
    return null
  }
  const value: unknown = params.elected_office_id
  return typeof value === 'string' ? value : null
}

// Maximum prose length we persist for a discovered location hint. Mirrors the
// runbooks manifests so the DB row matches what the schema validator allows.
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

const extractDiscoveredScheduleLocation = (schedule: unknown): string | null =>
  readStringField(schedule, 'discovered_schedule_location')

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
// artifact's own date for runs dispatched without one. `source` is whichever
// engine's run it is: the PMF Engine's params and gp-api's input carry the
// same field under the same name, and the artifact is the same shape either
// way.
const targetDateFor = (
  source: { params?: unknown; input?: unknown },
  artifactDate: string,
): string => {
  const fromRun = readStringField(source.params ?? source.input, 'meetingDate')
  return fromRun !== null && ISO_DATE_ONLY_RE.test(fromRun)
    ? fromRun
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
// Why an artifact did not become a briefing, as the machine string the
// Briefings page turns into a label.
//
// The two families are different promises and must not read alike. A
// `awaiting_agenda` artifact from a user-supplied agenda says the DOCUMENT the
// official gave us was not usable — it had no substantive items, or it was
// another meeting's — and `upload_incomplete:<status>` is what tells the page
// to ask them for a different file. A discovered-agenda placeholder says the
// run looked and the agenda is not published yet, which is `no_briefing:<status>`
// and nothing the official did. Folding the first into the second is what left
// a pasted agenda reading "Finishing up" forever.
const placeholderRefusalReason = (
  run: BriefingRun,
  briefingStatus: string,
  artifact: PrismaJson.MeetingBriefingArtifact,
  userSuppliedAgenda: boolean,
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
  return userSuppliedAgenda
    ? `upload_incomplete:${briefingStatus}`
    : `no_briefing:${briefingStatus}`
}

// Whether a run was dispatched with a document the official supplied. The
// pasted URL rides in the input; the uploaded file rides in the dispatch
// envelope. Either means the run's artifact is about a submission, which the
// slot row identifies by its submission id.
const dispatchedWithUserDocument = (run: BriefingRun): boolean => {
  // gp-api keeps the dispatch input; the PMF Engine keeps the same fields in
  // its run's params. Either carries the user's URL or the upload envelope
  // when the official supplied a document, and neither carries one when the
  // run is the cron's.
  //
  // `submissionId` is the native upload's only mark. The PMF Engine names a
  // file by the storage coordinates in `_input_files`, which a native run must
  // never carry, so an uploaded document on this engine is identified by the
  // submission it was dispatched for rather than by a location.
  for (const source of [run.input, run.params]) {
    if (!isJsonObject(source)) continue
    if (typeof source['agendaPacketUrl'] === 'string') return true
    if (typeof source['submissionId'] === 'string') return true
    const files = source['_input_files']
    if (Array.isArray(files) && files.length > 0) return true
  }
  return false
}

// The one lock every writer of a briefing slot takes, keyed on the office and
// the meeting date rather than on the upload row.
//
// Publication and finalize both take it, and in the same order (before touching
// anything else), so an upload and a completed run for one slot serialize
// against each other instead of interleaving. It has to be an advisory lock and
// not `... FOR UPDATE` on `user_agenda_upload`: an automatic or discovered run
// has no row there, so a row lock would serialize nothing for exactly the writes
// most likely to collide — a cron briefing landing while a manual one finishes.
export const briefingSlotLockKey = (
  electedOfficeId: string,
  meetingDateIso: string,
): string => `briefing-slot:${electedOfficeId}:${meetingDateIso}`

export const lockBriefingSlot = async (
  tx: Prisma.TransactionClient,
  electedOfficeId: string,
  meetingDateIso: string,
): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${briefingSlotLockKey(electedOfficeId, meetingDateIso)}))`
}

const briefingHintLockKey = (electedOfficeId: string): string =>
  `briefing-agenda-hint:${electedOfficeId}`

const lockBriefingHint = async (
  tx: Prisma.TransactionClient,
  electedOfficeId: string,
): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${briefingHintLockKey(electedOfficeId)}))`
}

const isAutomationEnabled = () =>
  process.env.MEETINGS_AUTOMATION_ENABLED === 'true'

// One briefing run, from whichever engine produced it. gp-api's agents keep
// the artifact on the run and the PMF Engine publishes it to S3, so a caller
// resolves the body first and hands it here; everything below the artifact is
// engine-agnostic. The row's S3 pointer pair is set only by the engines that
// publish — a native row leaves it null and carries the artifact in its JSONB
// column — and every reader takes the column first, which is why the two
// engines' rows share one shape.
// What a completed run's artifact did to its slot. `lost_slot` is the one the
// location hint must not ignore: nothing the run carries describes the briefing
// a reader will see.
type BriefingWriteOutcome = 'published' | 'refused' | 'lost_slot'

type BriefingRun = {
  runId: string
  organizationSlug: string
  // The run's own params (PMF Engine) or input (gp-api). Read for the target
  // meeting date; never for a storage location.
  params?: unknown
  input?: unknown
  // Set only by the engines that publish an object (the PMF Engine, and the
  // seed). A native run leaves both null and stores the artifact in the row.
  artifactBucket?: string | null
  artifactKey?: string | null
  // When this run started. A row is unordered-arrival prone — two runs for one
  // slot on two engines can finish in either order — so a write only lands if
  // the row it would replace came from an older run.
  createdAt: Date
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

// Briefings are dispatched only when the official's next scheduled meeting
// falls inside this window. Outside the window we skip — the agent's
// run would either bail to a placeholder (no packet published yet) or
// repeat work we'll redo when the meeting gets closer.
const IMMINENCE_WINDOW_DAYS = 3

// Ungated manual dispatches ("brief now" / admin override) project this far
// out instead, so an operator can pre-brief any office.
const MANUAL_DISPATCH_WINDOW_DAYS = 60

type TargetMeeting = {
  meetingDate: string // YYYY-MM-DD
  meetingTime?: string // HH:MM (optional — user-supplied agenda path leaves it to the agent)
  meetingTimezone?: string // IANA (optional — same reason)
  meetingName?: string // official meeting-body name from the schedule (same reason)
}

// One engine's newest completed schedule run. `read` is deferred so the reader
// only pays for the winner's artifact — an S3 GET for the PMF Engine.
type ScheduleCandidate = {
  createdAt: Date
  read: () => Promise<MeetingSchedule | null>
}

export type BriefingDispatchOutcome = {
  dispatched: boolean
  // A meeting_briefing run for this office is QUEUED/RUNNING/AWAITING_RESUME
  // — either just dispatched by this call or already in flight from an
  // earlier one. The caller (on-demand endpoint) uses this to decide whether
  // to show a "generating your briefing" banner.
  inFlight: boolean
  meetingDate: string | null
}

@Injectable()
export class MeetingBriefingsService extends createPrismaBase(
  MODELS.MeetingBriefing,
) {
  constructor(
    private readonly s3: S3Service,
    private readonly organizations: OrganizationsService,
    private readonly experimentRuns: ExperimentRunsService,
    // The registry imports the schedule agent, whose onArtifact is this
    // service, so the file cycle leaves AgentsService undefined when SWC
    // captures design:paramtypes. forwardRef defers resolution.
    @Inject(forwardRef(() => AgentsService))
    private readonly agents: WrapperType<AgentsService>,
    private readonly analytics: AnalyticsService,
    private readonly llm: LlmService,
    private readonly braintrust: BraintrustService,
    private readonly dashboardCards: DashboardCardsService,
    private readonly briefingItemLinks: BriefingItemLinksService,
    private readonly jobs: JobsService,
  ) {
    super()
  }

  async loadLatestScheduleForOrg(
    organizationSlug: string,
  ): Promise<MeetingSchedule | null> {
    // Both tables answer, and the newer run wins. A run dispatched before the
    // switch flipped keeps its artifact where it was — gp-api's agents on the
    // AgentRun row, the PMF Engine in S3 — so a reader that trusted the switch
    // would call an office with a real schedule scheduleless, emptying its
    // meetings list, its imminence gate and its briefing dispatch. Nothing
    // re-dispatches a schedule for an office that already exists, so that would
    // not recover on its own.
    //
    // Newest wins rather than the switched-to engine, because an office can
    // hold a completed schedule in both tables: the manual re-dispatch path
    // does not check for an existing run, so a re-dispatch after the flip
    // leaves a newer `AgentRun` beside the older published one, and a revert
    // that preferred the published row would serve the stale schedule. The
    // switch only breaks a tie. Removed at teardown.
    const [onGpApi, onPmf] = await Promise.all([
      this.scheduleCandidateOnGpApi(organizationSlug),
      this.scheduleCandidateOnPmf(organizationSlug),
    ])
    if (!onGpApi) return onPmf ? onPmf.read() : null
    if (!onPmf) return onGpApi.read()

    const [preferred, other] = runsOnGpApi(SCHEDULE_EXPERIMENT_TYPE)
      ? [onGpApi, onPmf]
      : [onPmf, onGpApi]
    return isAfter(other.createdAt, preferred.createdAt)
      ? other.read()
      : preferred.read()
  }

  private async scheduleCandidateOnGpApi(
    organizationSlug: string,
  ): Promise<ScheduleCandidate | null> {
    const run = await this.client.agentRun.findFirst({
      where: {
        organizationSlug,
        agentName: SCHEDULE_EXPERIMENT_TYPE,
        status: AgentRunStatus.completed,
        artifact: { not: Prisma.DbNull },
      },
      orderBy: { createdAt: Prisma.SortOrder.desc },
      select: { id: true, artifact: true, createdAt: true },
    })
    if (!run) return null

    return {
      createdAt: run.createdAt,
      read: async () => {
        const parsed = MeetingScheduleOutputSchema.safeParse(run.artifact)
        if (!parsed.success) {
          this.logger.error(
            { organizationSlug, runId: run.id },
            'meeting_schedule AgentRun artifact is not a schedule',
          )
          return null
        }
        return toMeetingSchedule(parsed.data)
      },
    }
  }

  private async scheduleCandidateOnPmf(
    organizationSlug: string,
  ): Promise<ScheduleCandidate | null> {
    const run = await this.client.experimentRun.findFirst({
      where: {
        organizationSlug,
        experimentType: SCHEDULE_EXPERIMENT_TYPE,
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: { not: null },
        artifactKey: { not: null },
      },
      orderBy: { createdAt: Prisma.SortOrder.desc },
    })
    if (!run || !run.artifactBucket || !run.artifactKey) return null
    const { artifactBucket, artifactKey } = run

    return {
      createdAt: run.createdAt,
      read: async () => {
        const raw = await this.s3.getFile(artifactBucket, artifactKey)
        if (!raw) return null

        try {
          return parseSchedule(raw)
        } catch {
          this.logger.error(
            { organizationSlug, runId: run.runId },
            'meeting_schedule artifact is not valid JSON',
          )
          return null
        }
      },
    }
  }

  projectMeetingDates({ schedule, from, to }: ProjectArgs): string[] {
    if (schedule.status === 'not_found') return []

    try {
      const anchorDate = formatInTimeZone(from, schedule.timezone, 'yyyyMMdd')
      const anchorTime = schedule.time.replace(':', '') + '00'

      const rule = rrulestr(
        `DTSTART:${anchorDate}T${anchorTime}\nRRULE:${schedule.rrule}`,
      )

      return rule
        .between(from, to, true)
        .map((d) => formatInTimeZone(d, 'UTC', 'yyyy-MM-dd'))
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
    // race and re-invokes this hook. A dispatch is not idempotent, so skip
    // when an active or successful schedule run already exists — otherwise a
    // retry spawns a duplicate live run. A FAILED-only run is
    // not blocking: the first attempt did not succeed and nothing else
    // re-dispatches it (a dead run is only marked FAILED by the gp-ai
    // ECS task-reaper, which does not re-dispatch).
    //
    // Both engines' tables answer, not the switch's: an office whose schedule
    // already ran on the PMF Engine has an `ExperimentRun`, and after the flip
    // reads only `AgentRun` it would look like it never ran. A run dispatched
    // before the flip is the same case an in-flight one is.
    const existingScheduleRun = await this.existingScheduleRunForOrg(
      electedOffice.organizationSlug,
    )
    if (existingScheduleRun) {
      this.logger.info(
        { electedOfficeId: electedOffice.id },
        'schedule run already exists for org; skipping re-dispatch',
      )
      return
    }

    const ctx = await this.resolveDispatchContext(electedOffice)
    if (!ctx) return

    // Only the schedule fires here. When the schedule run completes,
    // `onExperimentRunCompleted` checks the imminence gate and dispatches
    // the briefing if a meeting falls inside the window. This guarantees
    // we never run a briefing without a fresh schedule.
    await this.dispatchSchedule(ctx)
  }

  private async existingScheduleRunForOrg(
    organizationSlug: string,
  ): Promise<{ id: string } | null> {
    const onGpApi = await this.client.agentRun.findFirst({
      where: {
        organizationSlug,
        agentName: SCHEDULE_EXPERIMENT_TYPE,
        status: {
          in: [
            AgentRunStatus.queued,
            AgentRunStatus.running,
            AgentRunStatus.completed,
          ],
        },
      },
      select: { id: true },
    })
    if (onGpApi) return onGpApi
    const onPmf = await this.client.experimentRun.findFirst({
      where: {
        organizationSlug,
        experimentType: SCHEDULE_EXPERIMENT_TYPE,
        status: {
          in: [
            ExperimentRunStatus.QUEUED,
            ExperimentRunStatus.RUNNING,
            ExperimentRunStatus.AWAITING_RESUME,
            ExperimentRunStatus.COMPLETED,
          ],
        },
      },
      select: { runId: true },
    })
    return onPmf ? { id: onPmf.runId } : null
  }

  // A briefing run for this org that has not reached a terminal state, on
  // either engine. Its target meeting date is what the caller's banner names,
  // so it is read from whichever field that engine keeps it in.
  private async findInFlightBriefingRun(
    organizationSlug: string,
  ): Promise<{ meetingDate: string | null } | null> {
    const [onGpApi, onPmf] = await Promise.all([
      this.client.agentRun.findFirst({
        where: {
          organizationSlug,
          agentName: BRIEFING_EXPERIMENT_TYPE,
          status: {
            in: [AgentRunStatus.queued, AgentRunStatus.running],
          },
        },
        select: { input: true },
      }),
      this.client.experimentRun.findFirst({
        where: {
          organizationSlug,
          experimentType: BRIEFING_EXPERIMENT_TYPE,
          status: {
            in: [
              ExperimentRunStatus.QUEUED,
              ExperimentRunStatus.RUNNING,
              ExperimentRunStatus.AWAITING_RESUME,
            ],
          },
        },
        select: { params: true },
      }),
    ])
    if (onGpApi) {
      return { meetingDate: readStringField(onGpApi.input, 'meetingDate') }
    }
    if (onPmf) {
      return { meetingDate: readStringField(onPmf.params, 'meetingDate') }
    }
    return null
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
    if (runsOnGpApi(SCHEDULE_EXPERIMENT_TYPE)) {
      await this.startScheduleRun(ctx)
      return
    }
    const hint = await this.loadLocationHint(
      ctx.electedOfficeId,
      MeetingResourceLocationType.SCHEDULE,
    )
    await this.experimentRuns.dispatchRun({
      type: SCHEDULE_EXPERIMENT_TYPE,
      organizationSlug: ctx.organizationSlug,
      clerkUserId: ctx.clerkUserId,
      priority: 'HIGH',
      params: {
        elected_office_id: ctx.electedOfficeId,
        state: ctx.state,
        office: ctx.positionName,
        ...(hint ? { known_schedule_location: hint } : {}),
      },
    })
  }

  // The engine's own run, on the same input the PMF Engine's params carry.
  // The PMF Engine's dispatchRun is the one place that refuses a test-user or
  // test-mode org; AgentsService.run does not, so the check is here.
  private async startScheduleRun(ctx: DispatchContext): Promise<void> {
    const organization = await this.client.organization.findUnique({
      where: { slug: ctx.organizationSlug },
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
        { organizationSlug: ctx.organizationSlug },
        'Skipping agent run for test-user org',
      )
      return
    }
    const hint = await this.loadLocationHint(
      ctx.electedOfficeId,
      MeetingResourceLocationType.SCHEDULE,
    )
    await this.agents.run(SCHEDULE_EXPERIMENT_TYPE, {
      organizationSlug: ctx.organizationSlug,
      state: ctx.state,
      office: ctx.positionName,
      ...(hint ? { knownScheduleLocation: hint } : {}),
      today: formatInTimeZone(new Date(), 'UTC', 'yyyy-MM-dd'),
    })
  }

  // The briefing's own inputs, shared by both dispatchers so the two engines'
  // runs read one shape. The upload path's file never travels here: gp-api's
  // engine reads it from the UserAgendaUpload row bound to the run, and the
  // PMF Engine takes it as a pre-fetch envelope. Neither is a location the
  // model can name.
  private briefingInput(
    ctx: DispatchContext,
    meeting: TargetMeeting,
    hint: string | null,
    options: { agendaPacketUrl?: string; submissionId?: string },
  ): Omit<z.infer<typeof MeetingBriefingInputSchema>, 'organizationSlug'> {
    return {
      officialName: ctx.officialName,
      state: ctx.state,
      meetingDate: meeting.meetingDate,
      ...(ctx.positionName ? { positionName: ctx.positionName } : {}),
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
      // The only mark a native upload run keeps after its row is rewritten.
      ...(options.submissionId ? { submissionId: options.submissionId } : {}),
    }
  }

  private async dispatchBriefing(
    ctx: DispatchContext,
    meeting: TargetMeeting,
    options: {
      // URL-paste path: user gave us a URL to an agenda. An ordinary string
      // the run reads and cites on either engine.
      agendaPacketUrl?: string
      // UPLOAD path: user uploaded a file. Travels in params under the
      // reserved `_input_files` envelope key; the PMF Engine's dispatch
      // handler strips it out of params before agent validation/PARAMS_JSON
      // and uses it to tell the runner to pre-fetch via the broker. gp-api's
      // engine reads the same object through the run's UserAgendaUpload row.
      inputFiles?: Array<{ bucket: string; key: string; dest: string }>
    } = {},
  ): Promise<{ runId: string } | undefined> {
    if (runsOnGpApi(BRIEFING_EXPERIMENT_TYPE)) {
      return this.startBriefingRun(ctx, meeting, options)
    }

    const hint = await this.loadLocationHint(
      ctx.electedOfficeId,
      MeetingResourceLocationType.AGENDA,
    )
    const run = await this.experimentRuns.dispatchRun({
      type: BRIEFING_EXPERIMENT_TYPE,
      organizationSlug: ctx.organizationSlug,
      clerkUserId: ctx.clerkUserId,
      priority: 'HIGH',
      params: {
        ...this.briefingInput(ctx, meeting, hint, options),
        ...(options.inputFiles && options.inputFiles.length > 0
          ? { _input_files: options.inputFiles }
          : {}),
      },
    })
    return run ? { runId: run.runId } : undefined
  }

  // The engine's own run, on the same input the PMF Engine's params carry. The
  // PMF Engine's dispatchRun is the one place that refuses a test-user or
  // test-mode org; AgentsService.run does not, so the check is here.
  private async startBriefingRun(
    ctx: DispatchContext,
    meeting: TargetMeeting,
    options: { agendaPacketUrl?: string },
  ): Promise<{ runId: string } | undefined> {
    return this.startUserAgendaRun(ctx, meeting, options, null)
  }

  // The one place a briefing run is started on gp-api's engine, so the
  // test-user refusal cannot be reached on one path and skipped on another.
  // `tx` is the caller's transaction when its own row has to commit with the
  // run; null means the run commits on its own, as the cron's does.
  private async startUserAgendaRun(
    ctx: DispatchContext,
    meeting: TargetMeeting,
    options: { agendaPacketUrl?: string; submissionId?: string },
    tx: Prisma.TransactionClient | PrismaService | null,
  ): Promise<{ runId: string } | undefined> {
    if (!(await this.isDispatchAllowedForOrg(ctx.organizationSlug))) {
      return undefined
    }
    const hint = await this.loadLocationHint(
      ctx.electedOfficeId,
      MeetingResourceLocationType.AGENDA,
    )
    const input = {
      organizationSlug: ctx.organizationSlug,
      ...this.briefingInput(ctx, meeting, hint, options),
    }
    return tx === null
      ? this.agents.run(BRIEFING_EXPERIMENT_TYPE, input)
      : this.agents.runInTransaction(BRIEFING_EXPERIMENT_TYPE, input, tx)
  }

  /**
   * Public entry point for user-supplied agenda runs. Bypasses the imminence
   * gate and the schedule lookup — the user is telling us "brief THIS meeting
   * with THIS agenda." We still resolve the dispatch context (officialName,
   * state, etc.) the normal way; the only PARAMS differences are
   * `agendaPacketUrl` or `_input_files` set and `meetingTime`/`meetingTimezone`
   * left to the agent to discover from the platform (we don't reliably know
   * them for arbitrary user-supplied dates).
   *
   * Caller supplies exactly one of `agendaPacketUrl` (URL-paste path; user's
   * own URL — never a presigned one) or `inputFiles` (UPLOAD path; runner
   * pre-fetches via the broker before the agent boots). Not validated here:
   * the caller is the upload service, which always sets exactly one.
   */
  async dispatchBriefingWithUserAgenda(args: {
    electedOfficeId: string
    meetingDate: string
    agendaPacketUrl?: string
    inputFiles?: Array<{ bucket: string; key: string; dest: string }>
  }): Promise<{ runId: string }> {
    const electedOffice = await this.client.electedOffice.findUnique({
      where: { id: args.electedOfficeId },
    })
    if (!electedOffice) {
      throw new NotFoundException(
        `electedOffice not found: ${args.electedOfficeId}`,
      )
    }
    const ctx = await this.resolveDispatchContext(electedOffice)
    if (!ctx) {
      throw new NotFoundException(
        `could not resolve dispatch context for electedOffice ${args.electedOfficeId}`,
      )
    }
    const result = await this.dispatchBriefing(
      ctx,
      { meetingDate: args.meetingDate },
      {
        ...(args.agendaPacketUrl
          ? { agendaPacketUrl: args.agendaPacketUrl }
          : {}),
        ...(args.inputFiles ? { inputFiles: args.inputFiles } : {}),
      },
    )
    if (!result) {
      throw new BadGatewayException(
        'dispatch queue not configured; briefing run was not enqueued',
      )
    }
    return result
  }

  // The gp-api half of `dispatchBriefingWithUserAgenda`, on a caller's
  // transaction. A user-supplied agenda is bound to the run that reads it, and
  // that binding has to commit with the run: this creates and enqueues the run
  // through `tx` (the job is inserted through it too) and leaves the caller to
  // write the row that names it, so neither can be visible without the other.
  //
  // It refuses the same organizations the non-transactional path refuses, and
  // for the same reason: a test-user or test-mode org never gets a paid run.
  // Everything the dispatch needs, resolved BEFORE any transaction opens.
  //
  // `resolveDispatchContext` reads the elected office and then
  // `organizations.resolveServeContext`, which queries the separate election
  // database — network round trips of unbounded latency that also take their own
  // pool connection. Doing that inside the finalize transaction burned Prisma's
  // 5s interactive-transaction budget while the slot's advisory lock was held:
  // a slow or reset election-DB call failed the official's upload after its
  // bytes were already stored, and stalled every other writer of the slot.
  async resolveUserAgendaDispatch(args: {
    electedOfficeId: string
    meetingDate: string
    agendaPacketUrl?: string
    submissionId: string
  }): Promise<{
    input: { organizationSlug: string } & Record<string, unknown>
  }> {
    const electedOffice = await this.client.electedOffice.findUnique({
      where: { id: args.electedOfficeId },
    })
    if (!electedOffice) {
      throw new NotFoundException(
        `electedOffice not found: ${args.electedOfficeId}`,
      )
    }
    const ctx = await this.resolveDispatchContext(electedOffice)
    if (!ctx) {
      throw new NotFoundException(
        `could not resolve dispatch context for electedOffice ${args.electedOfficeId}`,
      )
    }
    // The test-user refusal is a product decision to spend nothing, surfaced to
    // the caller as a conflict rather than a silent success with no run.
    if (!(await this.isDispatchAllowedForOrg(ctx.organizationSlug))) {
      throw new ConflictException(
        'briefing dispatch is disabled for a test-user or test-mode organization',
      )
    }
    const hint = await this.loadLocationHint(
      ctx.electedOfficeId,
      MeetingResourceLocationType.AGENDA,
    )
    const meeting: TargetMeeting = { meetingDate: args.meetingDate }
    return {
      input: {
        organizationSlug: ctx.organizationSlug,
        ...this.briefingInput(ctx, meeting, hint, {
          ...(args.agendaPacketUrl
            ? { agendaPacketUrl: args.agendaPacketUrl }
            : {}),
          submissionId: args.submissionId,
        }),
      },
    }
  }

  // The write half, on the caller's transaction: create and enqueue the run.
  // Nothing here reads outside the transaction.
  async startResolvedUserAgendaRun(
    input: { organizationSlug: string } & Record<string, unknown>,
    tx: Prisma.TransactionClient | PrismaService,
  ): Promise<{ runId: string }> {
    return this.agents.runInTransaction(BRIEFING_EXPERIMENT_TYPE, input, tx)
  }

  private async isDispatchAllowedForOrg(
    organizationSlug: string,
  ): Promise<boolean> {
    const organization = await this.client.organization.findUnique({
      where: { slug: organizationSlug },
      select: { owner: { select: { email: true } }, testModeCreatedAt: true },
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
   * Look up the official's latest meeting_schedule, project the next
   * meeting from its RRULE, and return the target meeting payload — or
   * null if no schedule exists, the schedule was not_found, or no
   * meeting falls inside the window.
   *
   * Callers pass `windowDays` to bound how far out to project. The cron
   * uses IMMINENCE_WINDOW_DAYS; manual dispatches use a wider window
   * (e.g. 60) so a user clicking "brief now" can override the gate.
   */
  private async resolveTargetMeeting(
    organizationSlug: string,
    electedOfficeId: string,
    now: Date,
    windowDays: number,
    // The schedule the caller already holds. onArtifact passes the run's own
    // output, because a gp-api AgentRun is only marked completed after
    // onArtifact returns and a reader would not see it yet.
    knownSchedule?: MeetingSchedule,
  ): Promise<TargetMeeting | null> {
    const schedule =
      knownSchedule ?? (await this.loadLatestScheduleForOrg(organizationSlug))
    if (!schedule) {
      this.logger.info(
        { electedOfficeId },
        'skipping briefing: no meeting_schedule available for org',
      )
      return null
    }
    if (schedule.status === 'not_found') {
      this.logger.info(
        { electedOfficeId },
        'skipping briefing: meeting_schedule is not_found',
      )
      return null
    }
    const windowEnd = addDays(now, windowDays)
    const upcoming = this.projectMeetingDates({
      schedule,
      from: now,
      to: windowEnd,
    })
    const [meetingDate] = upcoming
    if (!meetingDate) {
      this.logger.info(
        { electedOfficeId, windowDays },
        'skipping briefing: no projected meeting inside window',
      )
      return null
    }
    return {
      meetingDate,
      meetingTime: schedule.time,
      meetingTimezone: schedule.timezone,
      meetingName: schedule.meeting_name,
    }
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

    const schedule = ctx
      ? await this.loadLatestScheduleForOrg(ctx.organizationSlug)
      : null
    const knownSchedule = schedule?.status === 'found' ? schedule : null

    const imminentMeetingDate = knownSchedule
      ? (this.projectMeetingDates({
          schedule: knownSchedule,
          from: now,
          to: addDays(now, IMMINENCE_WINDOW_DAYS),
        })[0] ?? null)
      : null
    const nextMeetingDate = knownSchedule
      ? (this.projectMeetingDates({
          schedule: knownSchedule,
          from: now,
          to: addDays(now, MANUAL_DISPATCH_WINDOW_DAYS),
        })[0] ?? null)
      : null

    return {
      contextOk: ctx !== null,
      isServeIcp: ctx?.isServeIcp ?? null,
      scheduleKnown: knownSchedule !== null,
      nextMeetingDate,
      imminentMeetingDate,
      coveredByBriefingDate,
      gateWouldDispatch:
        ctx !== null && !futureBriefing && imminentMeetingDate !== null,
      overrideWouldDispatch: ctx !== null && nextMeetingDate !== null,
    }
  }

  async onExperimentRunCompleted(run: ExperimentRun): Promise<void> {
    if (run.status !== ExperimentRunStatus.COMPLETED) return

    if (run.experimentType === BRIEFING_EXPERIMENT_TYPE) {
      await this.handleBriefingCompletion(run)
      return
    }

    if (run.experimentType === SCHEDULE_EXPERIMENT_TYPE) {
      // Critical work first (cron chain). Hint persistence is a best-effort
      // optimization and must not gate the briefing dispatch — the queue
      // consumer swallows throws from this handler without retry.
      await this.maybeDispatchBriefingAfterSchedule(run)
      await this.persistScheduleLocationFromRun(run)
    }
  }

  private async handleBriefingCompletion(run: ExperimentRun): Promise<void> {
    if (!run.artifactBucket || !run.artifactKey) {
      this.logger.error(
        { runId: run.runId },
        'meeting_briefing completed without artifact pointers',
      )
      return
    }
    const electedOffice = await this.electedOfficeForRun(run)
    if (!electedOffice) return

    const raw = await this.s3.getFile(run.artifactBucket, run.artifactKey)
    if (!raw) {
      this.logger.error(
        { runId: run.runId },
        'meeting_briefing artifact missing from S3',
      )
      return
    }
    let artifact: PrismaJson.MeetingBriefingArtifact
    try {
      artifact = parseBriefingArtifact(raw)
    } catch {
      this.logger.error(
        { runId: run.runId },
        'meeting_briefing artifact is not valid JSON',
      )
      return
    }

    await this.completeBriefing(
      {
        runId: run.runId,
        organizationSlug: run.organizationSlug,
        params: run.params,
        artifactBucket: run.artifactBucket,
        artifactKey: run.artifactKey,
        createdAt: run.createdAt,
      },
      artifact,
      electedOffice,
      { experimentRunId: run.runId },
    )
  }

  // The briefing agent's onArtifact (src/agents). The PMF Engine's completion
  // path above and this one do the same things in the same order, on the same
  // code: read the artifact, make it the row, sync the row's projections, then
  // persist the location hint last so a hint-upsert failure cannot cost a
  // briefing. The one thing this path adds is publishing the artifact to S3
  // first, because a MeetingBriefing row is a promise that an object exists and
  // every reader GETs it.
  //
  // It can run twice for one run (a crash after it, before the run is marked
  // complete), so every step is an upsert or idempotent sync.
  async onBriefingArtifact(
    run: { runId: string; organizationSlug: string },
    artifact: PrismaJson.MeetingBriefingArtifact,
  ): Promise<void> {
    const electedOffice = await this.electedOfficeForRun(run)
    if (!electedOffice) return

    // Ownership first, and before the upload: a run this org does not own is
    // not this org's to publish, and there is nothing to publish for it.
    const owned = await this.loadOwnedRun(run)
    if (!owned) return

    // A superseded run has a successor for its slot. Publishing it would race
    // that successor into the same row, from a document the official has since
    // replaced — the exact case the dispatcher marks when an upload loses its
    // claim. A placeholder from such a run is just as wrong: it would tell the
    // next cron the agenda is unpublished when the winner is mid-run.
    if (owned.superseded) {
      this.logger.info(
        { runId: run.runId },
        'meeting_briefing run was superseded; its artifact is not published',
      )
      return
    }

    // No object is written. The row's JSONB column is the artifact for a gp-api
    // run, and every reader takes it first; the S3 pointer pair stays null and
    // remains the PMF Engine's and the seed's alone. One store per run is what
    // keeps a retry from leaving an object nothing points at.
    await this.completeBriefing(
      {
        runId: run.runId,
        organizationSlug: run.organizationSlug,
        input: owned.input,
        artifactBucket: null,
        artifactKey: null,
        createdAt: owned.createdAt,
      },
      artifact,
      electedOffice,
      { agentRunId: run.runId },
    )
  }

  private async electedOfficeForRun(run: {
    runId: string
    organizationSlug: string
  }): Promise<{ id: string; userId: number } | null> {
    const electedOffice = await this.client.electedOffice.findUnique({
      where: { organizationSlug: run.organizationSlug },
      select: { id: true, userId: true },
    })
    if (!electedOffice) {
      this.logger.error(
        { runId: run.runId, organizationSlug: run.organizationSlug },
        'meeting_briefing completed but no ElectedOffice for the org',
      )
    }
    return electedOffice
  }

  // The run's own row, read by id. A briefing's target date lives on it, and
  // the refusal reasons above read it through `targetDateFor`.
  //
  // It is also the authority on which org the run belongs to: a caller passes
  // an org string, the row carries the real one, and a mismatch means this is
  // not that org's run to complete. Reading it once serves both purposes.
  private async loadOwnedRun(run: {
    runId: string
    organizationSlug: string
  }): Promise<{
    input: unknown
    superseded: boolean
    createdAt: Date
  } | null> {
    const row = await this.client.agentRun.findUnique({
      where: { id: run.runId },
      select: {
        input: true,
        organizationSlug: true,
        status: true,
        createdAt: true,
      },
    })
    if (!row) {
      this.logger.error(
        { runId: run.runId },
        'meeting_briefing completion names a run that does not exist',
      )
      return null
    }
    if (row.organizationSlug !== run.organizationSlug) {
      this.logger.error(
        {
          runId: run.runId,
          runOrganizationSlug: row.organizationSlug,
          organizationSlug: run.organizationSlug,
        },
        'meeting_briefing completion names an org that does not own the run',
      )
      return null
    }
    return {
      input: row.input,
      superseded: row.status === AgentRunStatus.superseded,
      createdAt: row.createdAt,
    }
  }

  // The shared tail of both completion paths: make the artifact the briefing
  // row, sync the row's projections, then persist the location hint.
  private async completeBriefing(
    run: BriefingRun,
    artifact: PrismaJson.MeetingBriefingArtifact,
    electedOffice: { id: string; userId: number },
    runPointer: { experimentRunId: string } | { agentRunId: string },
  ): Promise<void> {
    // Nothing below this line may be published until the run is proven to be
    // the one the slot is waiting for. A run that read a document the official
    // has since replaced would otherwise write a briefing, a refusal reason or
    // a location hint for a submission nobody is waiting on. This covers every
    // product write, placeholders and hints included, and it is the boundary
    // the engine's status cannot be: `execute` marks a run `running` on every
    // attempt, so a superseded row can be resurrected underneath it.
    if (!(await this.runOwnsItsSubmission(run, runPointer))) return

    const written = await this.writeBriefingRowFromArtifact(
      run,
      electedOffice,
      artifact,
      runPointer,
    )
    // Dashboard cards and item links are projections of the briefing row.
    // They sync only when this run's artifact became the row: a refused or
    // placeholder artifact must not rewrite the links of a briefing that is
    // still on screen. A sync failure must not block the row write either,
    // mirroring the location hint-upsert ordering below.
    if (written === 'published') {
      await this.syncDashboardCardsForBriefing(electedOffice.id, artifact)
      await this.syncBriefingItemLinks(
        electedOffice.id,
        run.organizationSlug,
        artifact,
      )
    }
    // The hint follows the slot. A run that lost it publishes nothing, so its
    // hint describes a briefing nobody will see; an artifact that was merely
    // unpublishable still leaves a useful location for the next attempt.
    if (written === 'lost_slot') return
    await this.persistAgendaLocationFromArtifact({
      run,
      electedOfficeId: electedOffice.id,
      artifact,
      runPointer,
      slotDateIso: targetDateFor(run, String(artifact.meeting_date ?? '')),
    })
  }

  // Whether this run still owns the submission it was dispatched for.
  //
  // A run dispatched for a user-supplied agenda is bound to a submission id,
  // which is minted per finalize and never reused — the slot row is upserted,
  // so its id alone cannot tell a replaced document from the current one. The
  // binding is checked for BOTH kinds of input, the pasted URL and the uploaded
  // file, because either can be replaced in place.
  //
  // A run the official never supplied a document to is not bound to anything:
  // the cron and the manual dispatch read whatever the platform publishes, and
  // an unrelated row on some other date must not block them.
  private async runOwnsItsSubmission(
    run: BriefingRun,
    runPointer: { experimentRunId: string } | { agentRunId: string },
  ): Promise<boolean> {
    const by =
      'agentRunId' in runPointer
        ? { agentRunId: run.runId }
        : { experimentRunId: run.runId }
    const bound = await this.client.userAgendaUpload.findFirst({
      where: by,
      select: { id: true, submissionId: true },
    })
    if (bound !== null) {
      // A row minted before submission ids existed cannot be told apart from
      // its own replacement, so it is taken at its word; the binding this was
      // added for is on every row written since.
      if (bound.submissionId === null) return true
      const owner = await this.client.userAgendaUpload.findFirst({
        where: { id: bound.id, submissionId: bound.submissionId, ...by },
        select: { id: true },
      })
      return owner !== null
    }

    // No row names this run. An auto or discovered run never had one, and its
    // input is the dispatch shape with no document in it. A run that read a
    // user-supplied document carried that document in its own input — the
    // pasted URL, or the upload envelope — so a missing row means a newer
    // submission rewrote the slot underneath it.
    return !dispatchedWithUserDocument(run)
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
    runPointer?:
      | { experimentRunId: string }
      | { agentRunId: string }
      | Record<string, never>
  }): Promise<void> {
    const { electedOfficeId, type, description, runPointer = {} } = args
    // A hint one engine wrote names no run on the other, and leaving the old
    // pointer in place would credit the wrong run. Both columns are nullable,
    // so an omitted id has to clear it rather than leave the previous run's
    // pointer behind.
    const experimentRunId =
      'experimentRunId' in runPointer ? runPointer.experimentRunId : null
    const agentRunId = 'agentRunId' in runPointer ? runPointer.agentRunId : null
    await this.client.meetingResourceLocation.upsert({
      where: { electedOfficeId_type: { electedOfficeId, type } },
      create: {
        electedOfficeId,
        type,
        description,
        experimentRunId,
        agentRunId,
      },
      update: { description, experimentRunId, agentRunId },
    })
  }

  // The meeting_schedule agent's onArtifact (src/agents): the schedule half of
  // onExperimentRunCompleted, on a run that keeps its artifact itself. Same two
  // steps in the same order, the briefing chain before the hint, because a
  // hint-upsert failure must not cost a briefing. It can also run twice for
  // one run, so both steps are safe to repeat.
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
      runPointer: { agentRunId: run.runId },
    })
  }

  private async persistScheduleLocationFromRun(
    run: ExperimentRun,
  ): Promise<void> {
    if (!run.artifactBucket || !run.artifactKey) return

    const raw = await this.s3.getFile(run.artifactBucket, run.artifactKey)
    if (!raw) return

    let schedule: unknown
    try {
      schedule = JSON.parse(raw)
    } catch {
      return
    }

    const description = extractDiscoveredScheduleLocation(schedule)
    if (!description) return

    const electedOfficeId = extractElectedOfficeId(run.params)
    if (!electedOfficeId) {
      this.logger.warn(
        { runId: run.runId },
        'schedule run completed without elected_office_id in params; cannot persist location hint',
      )
      return
    }

    await this.upsertResourceLocation({
      electedOfficeId,
      type: MeetingResourceLocationType.SCHEDULE,
      description,
      runPointer: { experimentRunId: run.runId },
    })
  }

  /**
   * When a meeting_schedule run completes, check whether that office now
   * qualifies for a meeting_briefing dispatch (imminence gate + coverage
   * dedupe). This is the path that fires the first briefing for a newly
   * created elected office: onElectedOfficeCreated dispatches only the
   * schedule; this hook dispatches the briefing once the schedule lands.
   */
  private async maybeDispatchBriefingAfterSchedule(
    run: ExperimentRun,
  ): Promise<void> {
    if (!isAutomationEnabled()) return

    // The schedule run's params include `elected_office_id` (snake_case);
    // see dispatchSchedule(). Narrow Prisma's JsonValue to a string field.
    const electedOfficeId = extractElectedOfficeId(run.params)
    if (!electedOfficeId) {
      this.logger.warn(
        { runId: run.runId },
        'schedule run completed without elected_office_id in params; cannot chain to briefing',
      )
      return
    }

    const eo = await this.client.electedOffice.findUnique({
      where: { id: electedOfficeId },
      select: {
        id: true,
        organizationSlug: true,
        userId: true,
        onboardingCompletedAt: true,
      },
    })
    // An office still in Serve onboarding gets its first briefing from the
    // dashboard landing catch-up or the daily cron once onboarding finishes.
    if (!eo?.onboardingCompletedAt) return

    await this.dispatchBriefingIfNeeded(eo, new Date(), {
      skipActivityGate: true,
    }).catch((err: unknown) => {
      this.logger.error(
        { err, electedOfficeId, scheduleRunId: run.runId },
        'dispatchBriefingIfNeeded failed after schedule completion',
      )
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
    //   1. The imminence gate calls resolveTargetMeeting -> loadLatestScheduleForOrg,
    //      which requires a completed meeting_schedule run holding an artifact:
    //      a gp-api AgentRun with one, or a PMF Engine run with S3 pointers.
    //      No such run => resolveTargetMeeting returns null => skip.
    //   2. Coverage dedupe skips any office already covered by a future
    //      briefing (meetingDate >= now).
    // The remaining gates (activity, imminence window, in-flight dedupe)
    // depend on the S3 schedule artifact / user metadata and can't be
    // expressed here, so they stay in the per-office job.
    // The schedule may live in either engine's table, so both prongs are
    // asked. Reading only the PMF Engine's would drop every office whose
    // schedule is a gp-api AgentRun the moment the switch flips, and the cron
    // is the only path that retries after the one-time chain and the landing
    // catch-up: such an office would be briefed once and never again.
    const offices = await this.client.electedOffice.findMany({
      where: {
        onboardingCompletedAt: { not: null },
        organization: {
          OR: [
            {
              experimentRuns: {
                some: {
                  experimentType: SCHEDULE_EXPERIMENT_TYPE,
                  status: ExperimentRunStatus.COMPLETED,
                  artifactBucket: { not: null },
                  artifactKey: { not: null },
                },
              },
            },
            {
              agentRuns: {
                some: {
                  agentName: SCHEDULE_EXPERIMENT_TYPE,
                  status: AgentRunStatus.completed,
                  artifact: { not: Prisma.DbNull },
                },
              },
            },
          ],
        },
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
    // Both engines' tables answer, not the switch's: a run dispatched before
    // the switch flipped lives on the other table, and after the flip a gate
    // that read one table would find nothing and dispatch a second paid run.
    // That is what makes reverting the switch a working rollback
    // (docs/adr/2026-11-25-an-agent-migration-is-one-judged-on-the-pr.md).
    const inFlight = await this.findInFlightBriefingRun(eo.organizationSlug)
    if (inFlight) {
      return {
        dispatched: false,
        inFlight: true,
        meetingDate: inFlight.meetingDate,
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

    // `dispatchBriefing` returns undefined when nothing was enqueued — the queue
    // is unconfigured, or the org is one the test-user guard refuses. Reporting
    // success there tells the caller a run exists and leaves the UI polling a
    // slot nothing will fill.
    const dispatched = await this.dispatchBriefing(ctx, target)
    return dispatched
      ? { dispatched: true, inFlight: true, meetingDate: target.meetingDate }
      : notDispatched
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

  // Decided under locks, in one order — slot, then the office's hint — because
  // two dates' runs hold different slot locks and a finalize can replace the
  // submission after the row write returned. Nothing external runs inside it.
  private async persistAgendaLocationFromArtifact(args: {
    run: BriefingRun
    electedOfficeId: string
    artifact: PrismaJson.MeetingBriefingArtifact
    runPointer: { experimentRunId: string } | { agentRunId: string }
    slotDateIso: string
  }): Promise<void> {
    const { run, electedOfficeId, artifact, runPointer, slotDateIso } = args
    const description = extractDiscoveredAgendaLocation(artifact)
    if (!description) return
    const slotDate = parseIsoDateAsUTC(slotDateIso)

    await this.client.$transaction(async (tx) => {
      await lockBriefingSlot(tx, electedOfficeId, slotDateIso)

      // A finalize can have replaced the submission since the row write. An
      // auto run carried no document, so it owns nothing to check.
      if (dispatchedWithUserDocument(run)) {
        const owns = await tx.userAgendaUpload.findFirst({
          where: {
            electedOfficeId,
            meetingDate: slotDate,
            ...('agentRunId' in runPointer
              ? { agentRunId: runPointer.agentRunId }
              : { experimentRunId: runPointer.experimentRunId }),
          },
          select: { id: true },
        })
        if (owns === null) return
      }

      // And the briefing on this slot must be this run's or newer.
      const incumbent = await tx.meetingBriefing.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId,
            meetingDate: slotDate,
          },
        },
        select: {
          createdAt: true,
          agentRun: { select: { createdAt: true } },
          experimentRun: { select: { createdAt: true } },
        },
      })
      if (incumbent !== null) {
        const incumbentStartedAt =
          incumbent.agentRun?.createdAt ??
          incumbent.experimentRun?.createdAt ??
          incumbent.createdAt
        if (isBefore(run.createdAt, incumbentStartedAt)) return
      }

      // Second, so every writer of this row agrees on slot-then-hint.
      await lockBriefingHint(tx, electedOfficeId)

      const existing = await tx.meetingResourceLocation.findUnique({
        where: {
          electedOfficeId_type: {
            electedOfficeId,
            type: MeetingResourceLocationType.AGENDA,
          },
        },
        select: {
          agentRun: { select: { createdAt: true } },
          experimentRun: { select: { createdAt: true } },
        },
      })
      const existingStartedAt =
        existing?.agentRun?.createdAt ?? existing?.experimentRun?.createdAt
      if (
        existingStartedAt !== undefined &&
        isBefore(run.createdAt, existingStartedAt)
      ) {
        this.logger.info(
          { electedOfficeId, slotDateIso },
          'agenda hint not written: a newer run already wrote one',
        )
        return
      }

      const experimentRunId =
        'experimentRunId' in runPointer ? runPointer.experimentRunId : null
      const agentRunId =
        'agentRunId' in runPointer ? runPointer.agentRunId : null
      await tx.meetingResourceLocation.upsert({
        where: {
          electedOfficeId_type: {
            electedOfficeId,
            type: MeetingResourceLocationType.AGENDA,
          },
        },
        create: {
          electedOfficeId,
          type: MeetingResourceLocationType.AGENDA,
          description,
          experimentRunId,
          agentRunId,
        },
        update: { description, experimentRunId, agentRunId },
      })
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

  /** Returns true when this run's artifact became the briefing row. */
  private async writeBriefingRowFromArtifact(
    run: BriefingRun,
    electedOffice: { id: string; userId: number },
    artifact: PrismaJson.MeetingBriefingArtifact,
    runPointer: { experimentRunId: string } | { agentRunId: string },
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
      const reason = placeholderRefusalReason(
        run,
        briefingStatus,
        artifact,
        await this.hasUserAgendaUpload(electedOffice.id, run.runId),
      )
      const recorded = await this.recordUploadRefusal(
        electedOffice.id,
        run.runId,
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
      await this.recordUploadRefusal(electedOffice.id, run.runId, refusal)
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

    // `assessPublishability` refused any artifact whose date is not the
    // dispatched slot, so this is that date and the artifact is stored as the
    // run produced it.
    const slotDateIso = targetDateFor(run, dateString)
    const slotDate = parseIsoDateAsUTC(slotDateIso)

    // One transaction, one lock, everything after it read from inside the lock.
    //
    // Two runs can write one slot in either order, and a finalize can rewrite
    // the slot's submission between this run's earlier checks and this write.
    // Only a statement that holds the slot can decide which of them wins, so
    // the incumbent, the binding and the write are all inside the same
    // transaction, after `lockBriefingSlot`. The ordering rule is the run's own
    // start time — the row is written when its run finishes, so its `createdAt`
    // is strictly later than the run's start and would make any older run look
    // newer. Both engines' run timestamps are read for the same reason.
    const wrote = await this.client.$transaction(async (tx) => {
      await lockBriefingSlot(tx, electedOfficeId, slotDateIso)

      const stillOwns = await tx.userAgendaUpload.findFirst({
        where: {
          electedOfficeId,
          meetingDate: slotDate,
          ...('agentRunId' in runPointer
            ? { agentRunId: runPointer.agentRunId }
            : { experimentRunId: runPointer.experimentRunId }),
        },
        select: { id: true },
      })
      // Still unowned by this run, and this run carried a document: the slot
      // has moved on. A run with no document is the auto path and writes.
      if (stillOwns === null && dispatchedWithUserDocument(run))
        return 'lost_slot'

      const incumbent = await tx.meetingBriefing.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId,
            meetingDate: slotDate,
          },
        },
        select: {
          artifact: true,
          createdAt: true,
          agentRun: { select: { createdAt: true } },
          experimentRun: { select: { createdAt: true } },
        },
      })
      if (incumbent !== null) {
        const incumbentStartedAt =
          incumbent.agentRun?.createdAt ??
          incumbent.experimentRun?.createdAt ??
          incumbent.createdAt
        if (isBefore(run.createdAt, incumbentStartedAt)) {
          this.logger.info(
            {
              runId: run.runId,
              runStartedAt: run.createdAt,
              incumbentStartedAt,
            },
            'meeting_briefing run is older than the row it would replace; leaving the newer briefing',
          )
          return 'refused'
        }
      }

      // Exactly one provenance column is set and the other is cleared, through
      // `runPointer`: a revert deploys this writer against rows an AgentRun
      // wrote, and a leftover id would name a run that produced none of what
      // the row now holds.
      await tx.meetingBriefing.upsert({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId,
            meetingDate: slotDate,
          },
        },
        create: {
          electedOfficeId,
          meetingDate: slotDate,
          meetingTime,
          meetingTimezone,
          // Exactly one provenance column is set, and the other is cleared
          // explicitly: the row is this run's, so a pointer left on the other
          // engine's table would credit a run that published nothing here.
          experimentRunId:
            'experimentRunId' in runPointer ? runPointer.experimentRunId : null,
          agentRunId: 'agentRunId' in runPointer ? runPointer.agentRunId : null,
          artifactBucket: run.artifactBucket,
          artifactKey: run.artifactKey,
          artifact,
        },
        update: {
          meetingTime,
          meetingTimezone,
          experimentRunId:
            'experimentRunId' in runPointer ? runPointer.experimentRunId : null,
          agentRunId: 'agentRunId' in runPointer ? runPointer.agentRunId : null,
          artifactBucket: run.artifactBucket,
          artifactKey: run.artifactKey,
          artifact,
        },
      })
      return 'published'
    })
    // `wrote` is the outcome, not a boolean: a string is always truthy, so
    // `!wrote` never fired and `lost_slot` was reported as `refused` — which
    // kept the pickup analytics and the location hint running for a run that
    // had lost its slot.
    if (wrote !== 'published') {
      this.logger.info(
        { runId: run.runId, outcome: wrote },
        wrote === 'lost_slot'
          ? "briefing row not written: the slot's submission is no longer this run's"
          : 'briefing row not written: the artifact was not publishable',
      )
      return wrote
    }

    await this.trackAgendaPickedUp({
      userId: electedOffice.userId,
      artifact,
      dateString: slotDateIso,
      meetingTime,
      meetingTimezone,
    })
    return 'published'
  }

  // Whether this run is the one an official's own agenda dispatched. The
  // refusal reason reads differently for it, and the briefing row it never
  // writes would otherwise look like a discovered agenda that is simply not
  // published yet.
  private async hasUserAgendaUpload(
    electedOfficeId: string,
    runId: string,
  ): Promise<boolean> {
    const upload = await this.client.userAgendaUpload.findFirst({
      where: {
        electedOfficeId,
        OR: [{ experimentRunId: runId }, { agentRunId: runId }],
      },
      select: { id: true },
    })
    return upload !== null
  }

  /**
   * Leave the refusal reason on the upload row that dispatched this run, so
   * the Briefings page can say why the pasted agenda did not become a
   * briefing. Automatic runs have no upload row and this is a no-op for them.
   */
  // Matched by run alone: a dispatched run belongs to one upload row, and a
  // placeholder artifact may carry no usable date to key on.
  private async recordUploadRefusal(
    electedOfficeId: string,
    runId: string,
    reason: string,
  ): Promise<boolean> {
    // Either provenance column can be the one that names this run: gp-api's
    // agents record agentRunId, the PMF Engine records experimentRunId.
    const { count } = await this.client.userAgendaUpload.updateMany({
      where: {
        electedOfficeId,
        OR: [{ experimentRunId: runId }, { agentRunId: runId }],
      },
      data: { refusalReason: reason.slice(0, REFUSAL_REASON_MAX) },
    })
    return count > 0
  }

  /**
   * Decide whether a ready or user-provided artifact may become a briefing
   * row. Returns null when it may, otherwise a short machine-readable reason.
   *
   * The artifact's own `meeting_date` is the first check: an artifact for
   * another meeting is refused outright, because storing it under this slot's
   * date would publish the wrong meeting's content under the right one.
   *
   * The agent's own agenda_availability value is the next: the instruction
   * forbids a ready briefing when this meeting's agenda was unavailable, and
   * this is where that rule is enforced rather than trusted. The date the
   * agenda document itself states is a different signal. For a pasted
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

    const targetDate = targetDateFor(run, dateString)

    // The artifact's own date must be the slot it was dispatched for. Relabeling
    // it would publish one meeting's content under another meeting's date, so a
    // mismatch is refused outright rather than stored under the target. This is
    // separate from `packet_stated_meeting_date`: that is the date the document
    // claims, and a discovered agenda's claim is still only logged.
    if (dateString !== targetDate) {
      return `artifact_date_mismatch:${dateString}:${targetDate}`
    }

    const { statedDate, statesAnotherMeeting } = packetDateCheck(
      runMetadata,
      targetDate,
    )

    if (briefingStatus === 'briefing_ready') {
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
        experimentRunId: true,
        agentRunId: true,
        sourceUrl: true,
        uploadKey: true,
      },
    })
    // The upload row must be THIS run's, on whichever engine ran it. Either
    // provenance column can be the one that names it.
    const ownedByRun =
      upload !== null &&
      (upload.experimentRunId === run.runId || upload.agentRunId === run.runId)
    if (!upload || !ownedByRun || (!upload.sourceUrl && !upload.uploadKey)) {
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
      readStringField(run.params, 'meetingDate') ??
      (typeof artifact.meeting_date === 'string' ? artifact.meeting_date : null)
    const validDate =
      targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) ? targetDate : null

    try {
      await this.analytics.track(
        electedOffice.userId,
        EVENTS.BriefingAssistant.AgendaNotCreated,
        {
          electedOfficeId: electedOffice.id,
          experimentRunId: run.runId,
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

  private async trackAgendaPickedUp({
    userId,
    artifact,
    dateString,
    meetingTime,
    meetingTimezone,
  }: {
    userId: number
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

    try {
      await this.analytics.track(
        userId,
        EVENTS.BriefingAssistant.AgendaCreated,
        {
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
        { err, userId },
        '[SEGMENT] Failed to track Briefing Assistant - Agenda Created',
      )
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
      const result = await this.braintrust.traced(
        'agenda-picked-up-hook',
        () =>
          this.llm.chatCompletion({
            messages,
            temperature: 0.4,
            maxTokens: 200,
            userId: String(userId),
          }),
        {
          input: { meetingType, meetingDate, topItems },
          metadata: { userId, feature: 'agenda_picked_up' },
        },
      )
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
