import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import {
  addDays,
  differenceInCalendarDays,
  differenceInCalendarWeeks,
  format,
  isAfter,
  isBefore,
  subDays,
} from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { z } from 'zod'
import {
  Campaign,
  CampaignTaskType,
  ExperimentRun,
  ExperimentRunStatus,
  OutreachStatus,
  Prisma,
} from '../../../generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import {
  CAMPAIGN_TASK_CATALOG,
  campaignPhaseWindows,
  canPutOffTask,
  canSetTaskAsideForGood,
  resolveTrackerTaskDate,
  SmsComplianceWindow,
  TEXT_SEND_ROBOCALL_SWAPS,
  timelineElectionDate,
  trackerTaskPutOffDate,
  trackerTimelineStart,
  VOTER_CONTACT_SCHEDULE,
  type TaskTiming,
  type TrackerTaskSkipReason,
} from '@goodparty_org/contracts'
import {
  CENTRAL_TIMEZONE,
  mondayOfWeekUtc,
  nextMondayUtcMidnight,
  getMidnightForDate,
  parseIsoDateAsUTC,
} from 'src/shared/util/date.util'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { ModuleRef } from '@nestjs/core'
import { isTestUser } from '@/users/util/users.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { SlackService } from '@/vendors/slack/services/slack.service'
import {
  SlackChannel,
  SlackMessageType,
} from '@/vendors/slack/slackService.types'
import { AgentJobContracts } from '@/generated/agent-job-contracts'
import { CampaignWith } from '@/campaigns/campaigns.types'
import { getUserFullName } from '@/users/util/users.util'
import { serializeWebsiteIssues } from '@/websites/util/serializeWebsiteIssues.util'
import { serializeWebsiteBio } from '@/websites/util/serializeWebsiteBio.util'
import { CampaignStoryStateService } from '@/campaignStory/services/campaignStoryState.service'
import { smsComplianceWindow } from '@/campaigns/util/eligibility.util'
import {
  TRACKER_GENERATION_ADVISORY_LOCK_KEY,
  TRACKER_STATIC_TASKS_ADVISORY_LOCK_KEY,
  VOTER_GOALS_ADVISORY_LOCK_KEY,
} from '../../campaigns.consts'
import { CompleteTaskBodySchema } from '../../tasks/schemas/completeTaskBody.schema'
import { RescheduleTaskBody } from '../schemas/rescheduleTaskBody.schema'
import {
  BALLOT_ACCESS_TASK_TITLES,
  buildBallotAccessTrackerTaskRows,
  buildCampaignStoryTrackerTaskRows,
  buildOutreachTrackerTaskRows,
  buildStaticTrackerTaskRows,
  CAMPAIGN_STORY_TASK_TITLES,
  needsBallotAccessTasks,
} from './staticTrackerTasks.util'
import {
  CAMPAIGN_TRACKER_EXPERIMENT_TYPE,
  CHANNEL_TO_FLOW_TYPE,
} from '../campaignTracker.consts'
import { hasTrackerCoverage } from './campaignTrackerRun'

type TrackerParams = AgentJobContracts['campaign_tracker_tasks']['Input']

// Outreach in these states hasn't been scheduled, so it completes no task.
// `in_progress` is deliberately absent: a call list or a door-knocking walk
// is created in it, and its task ("Create your call list", "Plan your door
// knocking") is the setting up, which that create finishes.
const NOT_SCHEDULED_OUTREACH_STATUSES: OutreachStatus[] = [
  OutreachStatus.draft,
  OutreachStatus.pending_payment,
  OutreachStatus.canceled,
  OutreachStatus.denied,
  OutreachStatus.failed,
]

// Runtime guard over the CAP artifact — the manifest output_schema in Zod form.
// Also the gp-api agent's output schema, so both engines' artifacts are held to
// one contract.
export const trackerArtifactSchema = z.object({
  generated_at: z.string(),
  tasks: z
    .array(
      z.object({
        kind: z.enum(['task', 'event']),
        catalog_id: z.string().nullable().optional(),
        title: z.string(),
        description: z.string(),
        phase: z.enum(['preLaunch', 'launch', 'active', 'gotv']),
        channel: z.string(),
        date: z.string().nullable().optional(),
        address: z.string().nullable().optional(),
        url: z.string().nullable().optional(),
      }),
    )
    .max(12),
})

// Campaign Tracker tasks live in their own table (campaign_tracker_tasks) so the
// new tracker coexists with existing users' campaign_task rows. The completion
// flow mirrors CampaignTasksService against the new model.
// The plan's voter-contact sends, which follow their own compressed schedule.
const VOTER_CONTACT_IDS = new Set<string>(
  VOTER_CONTACT_SCHEDULE.map((send) => send.catalogId),
)

// The timing kinds dated from the timeline's start rather than the election,
// which alignTrackerTaskDates keeps on the timeline.
const TIMELINE_DATED_KINDS = new Set<TaskTiming['kind']>([
  'asap',
  'onboardingWeek',
  'preLaunch',
  'launch',
  'jurisdiction',
  'recurring',
  'perItem',
])

@Injectable()
export class CampaignTrackerTasksService extends createPrismaBase(
  MODELS.CampaignTrackerTask,
) {
  constructor(
    private readonly experimentRuns: ExperimentRunsService,
    private readonly moduleRef: ModuleRef,
    private readonly s3: S3Service,
    private readonly slack: SlackService,
    private readonly storyState: CampaignStoryStateService,
  ) {
    super()
  }

  listCampaignTrackerTasks({ id: campaignId }: Campaign) {
    const where: Prisma.CampaignTrackerTaskWhereInput = { campaignId }

    return this.model.findMany({
      where,
      orderBy: [
        { week: Prisma.SortOrder.desc },
        { date: Prisma.SortOrder.asc },
        { id: Prisma.SortOrder.asc },
      ],
    })
  }

  // The tracker read, for both readers: the GET endpoint and the weekly
  // agent's prior-tasks tool. Work finished on other surfaces has to show up in
  // both, so the rows are brought up to date on the way out. Each step is
  // best-effort — a failure must not take the task list down with it.
  async readTrackerTasks(campaign: Campaign) {
    // The story is finished on other surfaces (the story page, the manager
    // chat), so tick its task here rather than leaving the list disagreeing
    // with them until the next generation. Costs one indexed count once the
    // task is already ticked.
    await this.completeCampaignStoryTaskIfDone(campaign).catch((err: unknown) =>
      this.logger.error(
        { err, campaignId: campaign.id },
        'campaign story task sync failed, serving tasks as-is',
      ),
    )
    // A task whose outreach has since been scheduled is done.
    await this.completeTasksWithScheduledOutreach(campaign).catch(
      (err: unknown) =>
        this.logger.error(
          { err, campaignId: campaign.id },
          'scheduled outreach task sync failed, serving tasks as-is',
        ),
    )
    // Rows dated before the plan became a timeline (or before the race
    // changed) move onto it.
    await this.alignTrackerTaskDates(campaign).catch((err: unknown) =>
      this.logger.error(
        { err, campaignId: campaign.id },
        'tracker task date alignment failed, serving tasks as-is',
      ),
    )
    return this.listCampaignTrackerTasks(campaign)
  }

  // Create the static (global) launch/pre-launch rows from the catalog so the
  // tracker can render immediately. Idempotent and race-safe: the plan endpoint
  // that triggers this at generation start is polled, so an advisory lock keyed
  // on the campaign serializes concurrent first-loads (the count check alone
  // isn't atomic, so two callers could both read zero and each insert the rows).
  async materializeStaticTasks(campaign: Campaign): Promise<number> {
    const { complete: storyComplete } = await this.storyState.read(campaign.id)
    const smsClosed = await this.isSmsClosed(campaign)
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TRACKER_STATIC_TASKS_ADVISORY_LOCK_KEY}::integer, ${campaign.id}::integer)`

      const existing = await tx.campaignTrackerTask.count({
        where: { campaignId: campaign.id, isDefaultTask: true },
      })
      if (existing > 0) return 0

      // Anchor the relative (asap / onboarding / preLaunch / launch) static tasks
      // to the upcoming Monday (the same week the initial dynamic generation is
      // dated to), so a freshly-bootstrapped campaign schedules them for the
      // coming week instead of relative to its creation date. That matters most
      // for an existing campaign onboarded long ago, whose createdAt-anchored
      // tasks would otherwise all land in the past. Stamped once (idempotent);
      // election-relative tasks still key off the election date.
      const start = nextMondayUtcMidnight(new Date(), CENTRAL_TIMEZONE)
      const electionDate = this.resolveElectionDate(campaign)
      const rows = [
        // Ballot access is skipped outright for a candidate who told us in
        // onboarding they are already on the ballot.
        ...buildStaticTrackerTaskRows(
          campaign.id,
          start,
          electionDate,
          needsBallotAccessTasks(campaign),
        ),
        // The plan's 7 text/robocall sends are deterministic, not agent-picked.
        // Suppressed entirely if the candidate lost their primary.
        ...buildOutreachTrackerTaskRows(
          campaign.id,
          start,
          electionDate,
          campaign.primaryResult === 'lost',
          smsClosed,
        ),
        // Always materialized, ticked or not: the row is the record of this
        // work, and its completion mirrors the story rather than its
        // existence. Shares the anchor with its pre-launch siblings so it
        // closes out that block.
        ...buildCampaignStoryTrackerTaskRows(
          campaign.id,
          start,
          electionDate,
        ).map((row) => ({ ...row, completed: storyComplete })),
      ]
      const { count } = await tx.campaignTrackerTask.createMany({ data: rows })
      return count
    })
  }

  // Bring the ballot-access rows in line with the candidate's CURRENT ballot
  // status. The static rows are materialized once, so without this a candidate
  // who tells us after onboarding that they have not actually filed never gets
  // the steps, and one who has since filed keeps being told to collect
  // signatures. Called on every generation (initial, weekly cron, manual) and
  // as soon as a campaign update changes ballotStatus, under the same advisory
  // lock as materializeStaticTasks so a reconcile racing the bootstrap cannot
  // double-insert.
  async reconcileBallotAccessTasks(campaign: Campaign): Promise<number> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TRACKER_STATIC_TASKS_ADVISORY_LOCK_KEY}::integer, ${campaign.id}::integer)`

      // Nothing to reconcile before the static rows exist — materialization
      // owns the first decision, and adding rows here would strand a campaign
      // with ballot access and nothing else.
      const bootstrapped = await tx.campaignTrackerTask.count({
        where: { campaignId: campaign.id, isDefaultTask: true },
      })
      if (bootstrapped === 0) return 0

      const where = {
        campaignId: campaign.id,
        isDefaultTask: true,
        title: { in: BALLOT_ACCESS_TASK_TITLES },
      }

      if (!needsBallotAccessTasks(campaign)) {
        const { count } = await tx.campaignTrackerTask.deleteMany({ where })
        return count
      }

      const existing = await tx.campaignTrackerTask.findMany({
        where,
        select: { title: true },
      })
      const present = new Set(existing.map((row) => row.title))
      // Re-added rows anchor to the upcoming Monday (their catalog timing is
      // jurisdiction-kind, so it has no date of its own), which is right: the
      // work became relevant now, not at bootstrap.
      const missing = buildBallotAccessTrackerTaskRows(
        campaign.id,
        nextMondayUtcMidnight(new Date(), CENTRAL_TIMEZONE),
        this.resolveElectionDate(campaign),
      ).filter((row) => !present.has(row.title))
      if (missing.length === 0) return 0

      const { count } = await tx.campaignTrackerTask.createMany({
        data: missing,
      })
      return count
    })
  }

  // Bring the story row in line with the candidate's CURRENT story state, the
  // same arrangement as reconcileBallotAccessTasks and under the same advisory
  // lock.
  //
  // The row is never deleted and never hand-checked: its `completed` mirrors
  // whether the story is finished, in both directions. That is what makes the
  // tracker the single source of truth for this work — finishing the story on
  // any other surface ticks the task, and emptying it again reopens it, so the
  // task can never disagree with the card pinned above the rail.
  async reconcileCampaignStoryTask(campaign: Campaign): Promise<number> {
    const { complete } = await this.storyState.read(campaign.id)

    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TRACKER_STATIC_TASKS_ADVISORY_LOCK_KEY}::integer, ${campaign.id}::integer)`

      // Nothing to reconcile before the static rows exist — materialization
      // owns the first decision, and adding the row here would strand a
      // campaign with a story task and nothing else.
      const bootstrapped = await tx.campaignTrackerTask.count({
        where: { campaignId: campaign.id, isDefaultTask: true },
      })
      if (bootstrapped === 0) return 0

      const where = {
        campaignId: campaign.id,
        isDefaultTask: true,
        title: { in: CAMPAIGN_STORY_TASK_TITLES },
      }

      const existing = await tx.campaignTrackerTask.findMany({
        where,
        select: { id: true, completed: true },
      })
      if (existing.length === 0) {
        // Recover the anchor the campaign's static rows were materialized
        // with, rather than taking a fresh one: a row re-added months later
        // has to land with its pre-launch siblings, not a week out from today.
        // The block's earliest row IS that anchor (its `asap` tasks resolve to
        // it), so the min stands in for a value we never stored.
        const earliest = await tx.campaignTrackerTask.findFirst({
          where: {
            campaignId: campaign.id,
            isDefaultTask: true,
            phase: 'preLaunch',
          },
          orderBy: { date: Prisma.SortOrder.asc },
          select: { date: true },
        })
        const rows = buildCampaignStoryTrackerTaskRows(
          campaign.id,
          earliest?.date ?? nextMondayUtcMidnight(new Date(), CENTRAL_TIMEZONE),
          this.resolveElectionDate(campaign),
        ).map((row) => ({ ...row, completed: complete }))
        const { count } = await tx.campaignTrackerTask.createMany({
          data: rows,
        })
        return count
      }

      const stale = existing.filter((row) => row.completed !== complete)
      if (stale.length === 0) return 0
      const { count } = await tx.campaignTrackerTask.updateMany({
        where: { id: { in: stale.map((row) => row.id) } },
        data: { completed: complete },
      })
      return count
    })
  }

  // The cheap half of the reconcile above, for the tracker read. Completing
  // the story anywhere — the story page, the manager chat — has to tick this
  // task without waiting for the next generation, or the tracker stops being
  // the one place a candidate can trust about what is left to do.
  //
  // Only the open->complete direction, and only when there is an open row to
  // tick: once it is ticked this costs a single indexed count, so polling the
  // task list does not pay for a story read it cannot use. The full reconcile
  // on every generation still handles the reverse.
  async completeCampaignStoryTaskIfDone(campaign: Campaign): Promise<boolean> {
    const where = {
      campaignId: campaign.id,
      isDefaultTask: true,
      completed: false,
      title: { in: CAMPAIGN_STORY_TASK_TITLES },
    }
    if ((await this.model.count({ where })) === 0) return false

    const { complete } = await this.storyState.read(campaign.id)
    if (!complete) return false

    const { count } = await this.model.updateMany({
      where,
      data: { completed: true },
    })
    return count > 0
  }

  // A task whose button launched an outreach (a text, a robocall, a call
  // list, a social post, door knocking) is done once that outreach is
  // scheduled: the candidate did the work, and sending it is on us. The
  // outreach carries the task's id from the flow; this ticks the task on the
  // next read and clears the link in the same transaction, so it happens
  // once and a later "Mark not done" sticks. Until it is paid for (or while
  // it is a draft, or once it is canceled, denied or failed) it is not
  // scheduled, and the task stays open.
  async completeTasksWithScheduledOutreach(
    campaign: Campaign,
  ): Promise<number> {
    const sends = await this.client.outreach.findMany({
      where: {
        campaignId: campaign.id,
        trackerTaskId: { not: null },
        status: { notIn: NOT_SCHEDULED_OUTREACH_STATUSES },
      },
      select: { id: true, trackerTaskId: true },
    })
    if (sends.length === 0) return 0

    const taskIds = sends.flatMap((send) =>
      send.trackerTaskId ? [send.trackerTaskId] : [],
    )
    return this.client.$transaction(async (tx) => {
      const { count } = await tx.campaignTrackerTask.updateMany({
        where: {
          campaignId: campaign.id,
          id: { in: taskIds },
          completed: false,
        },
        data: { completed: true },
      })
      await tx.outreach.updateMany({
        where: { id: { in: sends.map((send) => send.id) } },
        data: { trackerTaskId: null },
      })
      return count
    })
  }

  // Remove the deterministic outreach (text/robocall) rows. Called from the
  // weekly cron when the candidate has lost their primary: a lost-primary race
  // is over, so the plan's general-election contact schedule no longer applies
  // and the tracker must stop suggesting texts/robocalls.
  async removeOutreachTasks(campaignId: number): Promise<number> {
    const { count } = await this.model.deleteMany({
      where: {
        campaignId,
        isDefaultTask: true,
        flowType: { in: [CampaignTaskType.text, CampaignTaskType.robocall] },
      },
    })
    return count
  }

  // Default rows are dated once, when the tracker starts. Bring the open ones
  // back onto the campaign's timeline on read, so rows dated by the old
  // signup-relative rules, or before the candidate changed their race, land
  // in the right phase. The voter-contact sends move too, so a late joiner's
  // past-due sends are compressed into the time ahead of them. Other
  // election-relative rows (the GOTV dates) were always right and stay.
  // Once texting is closed for the race, the open text sends are swapped for
  // a robocall on the same date, or removed when a robocall already lands
  // there, the same rule buildOutreachTrackerTaskRows applies to new rows.
  async alignTrackerTaskDates(campaign: Campaign): Promise<number> {
    const rows = await this.model.findMany({
      where: { campaignId: campaign.id, isDefaultTask: true },
      select: {
        id: true,
        title: true,
        date: true,
        flowType: true,
        completed: true,
        isDefaultTask: true,
        skipReason: true,
        rescheduledAt: true,
      },
    })
    const start = trackerTimelineStart(rows)
    if (!start) return 0
    const windows = campaignPhaseWindows(
      start,
      this.resolveElectionDate(campaign),
    )
    const dated = rows.map((row) => {
      const swapOf = TEXT_SEND_ROBOCALL_SWAPS.find(
        (swap) => swap.title === row.title,
      )?.catalogId
      const entry = CAMPAIGN_TASK_CATALOG.find((task) =>
        swapOf ? task.id === swapOf : task.title === row.title,
      )
      // Done, or dated by the candidate when they put it off.
      if (
        row.completed ||
        row.skipReason === 'later' ||
        row.rescheduledAt ||
        !entry ||
        !(
          TIMELINE_DATED_KINDS.has(entry.timing.kind) ||
          VOTER_CONTACT_IDS.has(entry.id)
        )
      ) {
        return { row, entry, date: row.date }
      }
      const date = getMidnightForDate(resolveTrackerTaskDate(entry, windows))
      return { row, entry, date }
    })

    const smsClosed =
      rows.some(
        (row) => !row.completed && row.flowType === CampaignTaskType.text,
      ) && (await this.isSmsClosed(campaign))
    const robocallDates = new Set(
      dated
        .filter(({ row }) => row.flowType === CampaignTaskType.robocall)
        .map(({ date }) => date.getTime()),
    )
    const removals: string[] = []
    const updates: {
      id: string
      data: Prisma.CampaignTrackerTaskUpdateInput
    }[] = []
    for (const { row, entry, date } of dated) {
      const week = Math.max(0, differenceInCalendarWeeks(date, start))
      if (
        smsClosed &&
        !row.completed &&
        row.flowType === CampaignTaskType.text
      ) {
        const swap = TEXT_SEND_ROBOCALL_SWAPS.find(
          (candidate) => candidate.catalogId === entry?.id,
        )
        if (!swap || robocallDates.has(date.getTime())) {
          removals.push(row.id)
          continue
        }
        robocallDates.add(date.getTime())
        updates.push({
          id: row.id,
          data: {
            date,
            week,
            title: swap.title,
            description: swap.description,
            flowType: CampaignTaskType.robocall,
          },
        })
        continue
      }
      if (date.getTime() !== row.date.getTime()) {
        updates.push({ id: row.id, data: { date, week } })
      }
    }
    if (updates.length === 0 && removals.length === 0) return 0
    await this.client.$transaction([
      ...updates.map(({ id, data }) =>
        this.model.update({ where: { id }, data }),
      ),
      this.model.deleteMany({ where: { id: { in: removals } } }),
    ])
    return updates.length + removals.length
  }

  private async isSmsClosed(campaign: Campaign): Promise<boolean> {
    const tcrCompliance = await this.client.tcrCompliance.findUnique({
      where: { campaignId: campaign.id },
      select: {
        kickoffSentAt: true,
        internalTestingAt: true,
        peerlyIdentityId: true,
      },
    })
    const { smsCompliance } = smsComplianceWindow({
      electionDate: campaign.details?.electionDate,
      tcrCompliance,
      now: new Date(),
    })
    return smsCompliance === SmsComplianceWindow.closed
  }

  private resolveElectionDate(campaign: Campaign): Date | null {
    const { electionDate, primaryElectionDate } = campaign.details ?? {}
    // A past date anchors nothing: outreach dated off last cycle's election
    // would post a finished schedule to CAS. General first, primary as the
    // fallback, skipping whichever has passed; the webapp builds its phase
    // windows with the same rule.
    const chosen = timelineElectionDate(
      { general: electionDate, primary: primaryElectionDate },
      new Date(),
    )
    // Parse as UTC midnight, not local: date-only strings via parseIsoDateString
    // land on local midnight, which on a server east of UTC shifts the date back
    // a UTC day. The GOTV gate then diverges from the digest's UTC-only SQL
    // (::date - NOW()::date), and the election-relative task dates drift too.
    return chosen ? parseIsoDateAsUTC(chosen) : null
  }

  // Dispatch the CAP experiment that finds events + prioritizes the week's
  // dynamic tasks. `initial` = first run at plan generation; `weekly` = the
  // cron's re-prioritization, which feeds prior tasks back in.
  async dispatchGeneration(
    campaign: CampaignWith<'user'>,
    mode: 'initial' | 'weekly',
  ): Promise<void> {
    // Before the missing-params bail-out: these rows are ours to fix
    // regardless of whether this campaign can dispatch a CAP run.
    await this.reconcileBallotAccessTasks(campaign)
    await this.reconcileCampaignStoryTask(campaign)

    const raceId = campaign.details?.raceId
    const clerkUserId = campaign.user?.clerkId
    const fullName = campaign.user ? getUserFullName(campaign.user) : ''
    if (!raceId || !clerkUserId || !fullName) {
      this.logger.warn(
        { campaignId: campaign.id },
        'tracker dispatch skipped: missing raceId, clerkId, or name',
      )
      return
    }

    const { campaignPlan, campaignStory } =
      await this.loadPersonalizationContext(campaign.id)

    // The dynamic task menu ships with the experiment as an attachment, and the
    // agent fetches prior tasks + completion live via the tracker-tasks MCP
    // tool (weekly mode) — neither rides in params, which keeps us under the
    // dispatch param-size limit. Plan + story summaries feed personalization;
    // both are nullable by contract (a campaign here normally has both).
    const params: TrackerParams = {
      race_id: raceId,
      user_full_name: fullName,
      mode,
      today: format(new Date(), 'yyyy-MM-dd'),
      // Primary-only campaigns have no general electionDate yet; fall back to
      // the primary so the agent can still enter GOTV mode (mirrors
      // resolveElectionDate).
      election_date:
        campaign.details?.electionDate ??
        campaign.details?.primaryElectionDate ??
        null,
      state: campaign.details?.state ?? null,
      city: campaign.details?.city ?? null,
      campaign_plan: campaignPlan,
      campaign_story: campaignStory,
    }

    await this.dispatchRun(campaign.organizationSlug, clerkUserId, params, mode)
  }

  // The run's engine, chosen the way every other migrated agent chooses it:
  // gp-api's own agent when `runsOnGpApi` names this experiment, the PMF
  // Engine's dispatchRun otherwise. The two need the same fields in different
  // spellings — the manifest's snake_case params, gp-api's camelCase input —
  // and the input also carries the run's owner.
  private async dispatchRun(
    organizationSlug: string,
    clerkUserId: string,
    params: TrackerParams,
    mode: 'initial' | 'weekly',
  ): Promise<void> {
    // Both resolved at call time, not imported statically at module load:
    // the agents registry imports this module's product agents (campaign
    // strategy, community issues), so a static import back into it closes a
    // cycle and leaves one side undefined whichever file loaded first.
    const { runsOnGpApi } = await import('@/agents/agents.registry.js')
    if (runsOnGpApi(CAMPAIGN_TRACKER_EXPERIMENT_TYPE)) {
      // The PMF Engine's dispatchRun makes this check and `run` does not: a
      // synthetic org must not spend a paid run on either engine.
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
          'Skipping tracker agent run for test-user org',
        )
        return
      }

      const { AgentsService } = await import('@/agents/agents.service.js')
      // Loose lookup: this service is provided in CampaignsModule, which does
      // not import AgentsModule, so a strict lookup only searches a module that
      // cannot hold it and throws.
      await this.moduleRef
        .get(AgentsService, { strict: false })
        .run(CAMPAIGN_TRACKER_EXPERIMENT_TYPE, {
          organizationSlug,
          raceId: params.race_id,
          userFullName: params.user_full_name,
          mode,
          today: params.today,
          electionDate: params.election_date,
          state: params.state,
          city: params.city,
          campaignPlan: params.campaign_plan,
          campaignStory: params.campaign_story,
        })
      return
    }

    await this.experimentRuns.dispatchRun({
      type: CAMPAIGN_TRACKER_EXPERIMENT_TYPE,
      organizationSlug,
      clerkUserId,
      params,
    })
  }

  // Manual generation override for non-prod (see the controller's env gate).
  // Dispatches a run immediately, deliberately skipping the weekly cron's
  // coverage dedup so it can be re-fired on demand for testing/demos. Mode mirrors the cron: `initial` when no dynamic generation
  // exists yet, `weekly` once one does (so prior tasks feed back in).
  async generateNow(campaign: Campaign): Promise<void> {
    const withUser = await this.client.campaign.findUnique({
      where: { id: campaign.id },
      include: { user: true },
    })
    if (!withUser) {
      throw new NotFoundException(`Campaign ${campaign.id} not found`)
    }
    const priorGeneration = await this.model.findFirst({
      where: { campaignId: campaign.id, isDefaultTask: false },
      select: { id: true },
    })
    await this.dispatchGeneration(
      withUser,
      priorGeneration ? 'weekly' : 'initial',
    )
  }

  // First-run bootstrap, called once the campaign plan finishes generating
  // (the story is already complete by then — a plan can't generate without
  // it). The two plan sections complete on independent SQS messages (possibly
  // different pods), so both can reach here at once. Claim the one-shot
  // `trackerBootstrapped` flag with a single conditional update: only the call
  // that flips false->true proceeds to materialize the static rows + dispatch
  // the initial CAP run. A claim-losing call (count 0) no-ops, so concurrent
  // completions and re-generated plans can't double-materialize or
  // double-dispatch. A run that later fails is retried by the weekly cron
  // (the campaign is in its cohort once static rows exist).
  async bootstrapForCampaign(campaign: CampaignWith<'user'>): Promise<void> {
    if (await hasTrackerCoverage(this.client, campaign, new Date())) return

    const { count } = await this.client.campaignStrategy.updateMany({
      where: { campaignId: campaign.id, trackerBootstrapped: false },
      data: { trackerBootstrapped: true },
    })
    if (count === 0) return

    // The flag is claimed before the work, so a failure here would otherwise
    // leave the campaign bootstrapped-but-empty: no static rows means it's
    // outside the weekly cron's cohort, and the flag blocks a re-bootstrap.
    // Release the claim on failure so the next trigger can retry.
    try {
      await this.materializeStaticTasks(campaign)
      await this.dispatchGeneration(campaign, 'initial')
    } catch (error) {
      await this.client.campaignStrategy.updateMany({
        where: { campaignId: campaign.id },
        data: { trackerBootstrapped: false },
      })
      throw error
    }
  }

  // Assemble the plan + story summary strings the CAP run uses as
  // personalization context. Read straight off the DB (not via the sibling
  // services) so this service stays free of a dependency cycle with
  // CampaignStrategyService, which depends on this service for bootstrap.
  private async loadPersonalizationContext(campaignId: number): Promise<{
    campaignPlan: string | null
    campaignStory: string | null
  }> {
    const [story, strategy, website] = await Promise.all([
      this.client.campaignStory.findUnique({ where: { campaignId } }),
      this.client.campaignStrategy.findUnique({
        where: { campaignId },
        include: {
          opportunities: { orderBy: { order: Prisma.SortOrder.asc } },
          challenges: { orderBy: { order: Prisma.SortOrder.asc } },
          opponents: true,
        },
      }),
      // The "why" and issues live on the website now (shared with Pro-upgrade),
      // not the story.
      this.client.website.findUnique({
        where: { campaignId },
        select: { content: true },
      }),
    ])

    const why = serializeWebsiteBio(website?.content?.about?.bio)
    const issuesText = serializeWebsiteIssues(
      website?.content?.about?.issues ?? [],
    )
    const storyParts = [
      why ? `Why I'm running:\n${why}` : null,
      story?.background ? `Background:\n${story.background}` : null,
      issuesText ? `Key issues:\n${issuesText}` : null,
    ].filter((part): part is string => part !== null)
    const campaignStory = storyParts.length ? storyParts.join('\n\n') : null

    const planParts: string[] = []
    if (strategy?.opportunities.length) {
      const lines = strategy.opportunities
        .map((o) => `- ${o.content}`)
        .join('\n')
      planParts.push(`Opportunities:\n${lines}`)
    }
    if (strategy?.challenges.length) {
      const lines = strategy.challenges.map((c) => `- ${c.content}`).join('\n')
      planParts.push(`Challenges:\n${lines}`)
    }
    if (strategy?.opponents.length) {
      const lines = strategy.opponents
        .map((op) => `- ${op.fullName} (${op.partyAffiliation})`)
        .join('\n')
      planParts.push(`Likely opponents:\n${lines}`)
    }
    const campaignPlan = planParts.length ? planParts.join('\n\n') : null

    return { campaignPlan, campaignStory }
  }

  // Queue-consumer hook: on a completed tracker run, load the artifact and
  // append its tasks as a new generation. Prior generations are kept (not
  // deleted) so completion is never wiped on a weekly re-run and the weekly
  // run's prior-tasks MCP lookup has history to dedupe against. Static rows
  // (isDefaultTask=true) are untouched. Fail-closed on a bad artifact.
  async onExperimentRunCompleted(run: ExperimentRun): Promise<void> {
    if (run.status !== ExperimentRunStatus.COMPLETED) return
    if (run.experimentType !== CAMPAIGN_TRACKER_EXPERIMENT_TYPE) return

    if (!run.artifactBucket || !run.artifactKey) {
      await this.experimentRuns.markFailed(
        run.runId,
        'completed run has no artifact location',
      )
      throw new Error(`run ${run.runId} completed without an artifact location`)
    }

    const campaign = await this.client.campaign.findFirst({
      where: { organizationSlug: run.organizationSlug },
      select: { id: true },
    })
    if (!campaign) return

    try {
      const raw = await this.s3.getFile(run.artifactBucket, run.artifactKey)
      if (!raw) throw new Error('artifact is missing or empty')
      const parsed = trackerArtifactSchema.parse(JSON.parse(raw))
      // Outreach (text/robocall) is owned deterministically by the plan's
      // contact schedule, not the agent — drop any the CAP returns. The catalog
      // attachment already excludes these channels; this is the safety net.
      const tasks = parsed.tasks.filter(
        (task) => task.channel !== 'text' && task.channel !== 'robocall',
      )

      // Date dateless tasks across the upcoming Mon-Sun week (index 0 = next
      // Monday). nextMondayUtcMidnight is timezone-aware and shared with the
      // digest's window calculation, so the generation's tasks land in the
      // same week the digest filters on, rather than skewing a week past
      // windowStart when the run completes after UTC-midnight on Monday.
      const weekStart = nextMondayUtcMidnight(new Date(), CENTRAL_TIMEZONE)

      await this.persistArtifact(
        campaign.id,
        run.runId,
        weekStart,
        tasks,
        run.createdAt,
      )
    } catch (error) {
      await this.experimentRuns.markFailed(
        run.runId,
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
  }

  // The tracker's second completion path, for a run on gp-api's own agents: the
  // artifact is the run's validated output rather than an object in S3, so the
  // append is the same one the PMF Engine's result consumer makes. A throw here
  // fails the run, which is the alert path on that engine (the agentRun queue's
  // dead letter); there is no run row to `markFailed` from this side.
  //
  // It can run twice for one run, so it has to be an upsert: a crash after this
  // and before the run is marked complete re-runs it from the stored artifact.
  // The `sourceRunId` stamp is what makes the second call a no-op.
  async onTrackerArtifact(
    run: { runId: string; organizationSlug: string },
    artifact: z.infer<typeof trackerArtifactSchema>,
  ): Promise<void> {
    const campaign = await this.client.campaign.findFirst({
      where: { organizationSlug: run.organizationSlug },
      select: { id: true },
    })
    if (!campaign) {
      // Same no-op as the S3 path: an org with no campaign has no tasks to
      // append, and the run itself is still a success.
      this.logger.warn(
        { runId: run.runId, organizationSlug: run.organizationSlug },
        'tracker artifact for an organization with no campaign',
      )
      return
    }

    // The catalog excludes the deterministic text/robocall sends, and this is
    // the same safety net the S3 path keeps: drop any the run emitted anyway,
    // since the plan's contact schedule owns those rows.
    const tasks = artifact.tasks.filter(
      (task) => task.channel !== 'text' && task.channel !== 'robocall',
    )
    await this.persistArtifact(
      campaign.id,
      run.runId,
      nextMondayUtcMidnight(new Date(), CENTRAL_TIMEZONE),
      tasks,
    )
  }

  private async persistArtifact(
    campaignId: number,
    runId: string,
    weekStart: Date,
    tasks: z.infer<typeof trackerArtifactSchema>['tasks'],
    legacyRunCreatedAt?: Date,
  ): Promise<void> {
    const generation = await this.appendGeneration(
      campaignId,
      runId,
      weekStart,
      tasks,
      legacyRunCreatedAt,
    )
    // A run appends once. Nothing landed, so nothing to announce: this is the
    // second delivery of a run whose rows the first one already committed.
    if (generation === null) return

    // Notify CAS with the week's tasks (Pro candidates only). Fires for the
    // initial bootstrap (first week) and every weekly regen; the title
    // reflects which. Best-effort: the rows are already committed, so a Slack
    // failure must not reach the caller's failure path.
    await this.notifyTasksGenerated(campaignId, weekStart, generation).catch(
      (error: unknown) =>
        this.logger.warn(
          { error, campaignId },
          'tracker Slack notification failed',
        ),
    )
  }

  // Append one run's tasks as the next dynamic generation, or return null when
  // this run's rows are already here. The result job is at-least-once (an SQS
  // redelivery, a retried consumer), so the same completed run can reach this
  // twice and would otherwise append twice.
  //
  // Two things make that safe together, and neither does it alone. The
  // advisory lock serializes the pair per campaign, so the second delivery
  // waits rather than reading the same latest generation; the `sourceRunId`
  // stamp then tells it plainly that its rows are on disk. Row ids are
  // generated per attempt, so without the stamp the second delivery would
  // compute the same next index and insert a duplicate generation.
  private async appendGeneration(
    campaignId: number,
    runId: string,
    weekStart: Date,
    tasks: z.infer<typeof trackerArtifactSchema>['tasks'],
    legacyRunCreatedAt?: Date,
  ): Promise<number | null> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TRACKER_GENERATION_ADVISORY_LOCK_KEY}::integer, ${campaignId}::integer)`

      // PMF drop: keep the stamp, but remove this writer with the PMF consumer.
      if (legacyRunCreatedAt) {
        await tx.campaign.updateMany({
          where: {
            id: campaignId,
            OR: [
              { legacyTrackerRunCreatedAt: null },
              { legacyTrackerRunCreatedAt: { lt: legacyRunCreatedAt } },
            ],
          },
          data: { legacyTrackerRunCreatedAt: legacyRunCreatedAt },
        })
      }

      const already = await tx.campaignTrackerTask.count({
        where: { campaignId, sourceRunId: runId },
      })
      if (already > 0) {
        this.logger.info(
          { campaignId, runId },
          'tracker generation already appended; skipping',
        )
        return null
      }

      // `week` is the generation index: each run appends the next one, the
      // frontend renders only the highest (latest) dynamic generation, and
      // older generations persist for completion history + prior-task dedupe.
      const latest = await tx.campaignTrackerTask.findFirst({
        where: { campaignId, isDefaultTask: false },
        orderBy: { week: Prisma.SortOrder.desc },
        select: { week: true },
      })
      const generation = (latest?.week ?? 0) + 1

      // Date the dateless tasks across the upcoming Mon-Sun week with a counter
      // that skips dated events — using the raw array index would let an event
      // in an early slot push a later dateless task past day 6 (windowEnd) and
      // out of the digest. Clamp to day 6 so every dateless task stays in-week.
      let datelessOffset = 0
      const rows: Prisma.CampaignTrackerTaskCreateManyInput[] = tasks.map(
        (task) => {
          let date: Date
          if (task.date) {
            date = getMidnightForDate(parseIsoDateAsUTC(task.date))
          } else {
            date = addDays(weekStart, Math.min(datelessOffset, 6))
            datelessOffset += 1
          }
          return {
            campaignId,
            title: task.title,
            description: task.description,
            flowType: CHANNEL_TO_FLOW_TYPE[task.channel] ?? null,
            week: generation,
            // Events keep their real date; dynamic tasks are dated across the
            // upcoming week so the list sorts as the model ranked it.
            date,
            link: task.url ?? null,
            phase: task.phase,
            isDefaultTask: false,
            completed: false,
            sourceRunId: runId,
          }
        },
      )

      if (rows.length > 0) {
        await tx.campaignTrackerTask.createMany({ data: rows })
        return generation
      }

      // An artifact with no tasks inserts nothing, so there is no row to carry
      // the stamp and no generation to announce. A redelivery re-reads the same
      // artifact and inserts nothing again, so it cannot duplicate work.
      return null
    })
  }

  // Post the week's tasks to the CAS Slack channel after a generation lands
  // (Pro candidates only). Fires for the initial bootstrap and every weekly
  // regen; the title distinguishes the first week from an ongoing week.
  private async notifyTasksGenerated(
    campaignId: number,
    weekStart: Date,
    generation: number,
  ): Promise<void> {
    const campaign = await this.client.campaign.findUnique({
      where: { id: campaignId },
      include: { user: true },
    })
    if (!campaign?.isPro) return
    const title =
      generation === 1
        ? ":rocket: *Campaign tracker launched: first week's tasks*"
        : ':calendar: *Weekly campaign tasks generated*'
    await this.postCampaignWeekToSlack(campaign, weekStart, title)
    await this.postOutreachScheduleOnce(campaign)
  }

  // One-shot on Pro upgrade: post the candidate's next week of tasks so CAS can
  // start executing. Tasks are anchored to a Monday fixed at bootstrap/generation
  // time, which can predate this upgrade (Stripe webhook, no time constraint), so
  // deriving the window from the current clock can land on an empty future week.
  // Anchor it to the earliest incomplete task instead, so it always lands on real
  // tasks. Cohort gating (tracker rows) + idempotency live in the caller. Returns
  // false without posting when there is nothing to send (not Pro, no tasks, or no
  // dynamic generation yet) so the caller can skip the notified-at stamp.
  async notifyProUpgrade(campaignId: number): Promise<boolean> {
    const campaign = await this.client.campaign.findUnique({
      where: { id: campaignId },
      include: { user: true },
    })
    if (!campaign?.isPro) return false
    const earliest = await this.model.findFirst({
      where: { campaignId, completed: false },
      orderBy: { date: Prisma.SortOrder.asc },
      select: { date: true },
    })
    if (!earliest) return false
    // Skip until the first CAP generation lands. The upgrade can arrive before it
    // (async Stripe webhook); with no dynamic rows the week collapses to the
    // deterministic outreach, which is election-relative and rarely falls in the
    // window, so the post would read "Tasks (0): None". notifyTasksGenerated
    // announces the first week (generation 1) when it lands instead.
    const latest = await this.model.findFirst({
      where: { campaignId, isDefaultTask: false },
      orderBy: { week: Prisma.SortOrder.desc },
      select: { week: true },
    })
    if (!latest) return false
    // Floor to the earliest task's Monday so postCampaignWeekToSlack's Mon-Sun
    // window (and label) align to a real calendar week — earliest.date may fall
    // on any weekday.
    await this.postCampaignWeekToSlack(
      campaign,
      mondayOfWeekUtc(earliest.date),
      ':tada: *Pro upgrade: your campaign tasks*',
    )
    await this.postOutreachScheduleOnce(campaign)
    return true
  }

  // One-shot per campaign: post the full deterministic outreach schedule in
  // the legacy "AI Campaign Plan Created" format. The ClickUp automation
  // (Zapier, ops-owned) filters the CAS channel on exactly this message shape
  // and parses the "(Due: MMM d, yyyy)" dates into voter-contact tasks, so
  // tracker-cohort campaigns need it too — the Mon-Sun week posts above are
  // ignored by the automation. Claimed via outreachSlackPostedAt before
  // sending (generation-1 and Pro-upgrade can both reach here); the claim is
  // released on a failed send so the next trigger retries.
  private async postOutreachScheduleOnce(
    campaign: CampaignWith<'user'>,
  ): Promise<void> {
    // The text rows are only swapped when the tracker is read, so a closed
    // race can still hold some; CAS must not get texts it can't send. Swap
    // them first so CAS gets the robocalls that replace them, since this
    // post goes out once.
    const smsClosed = await this.isSmsClosed(campaign)
    if (smsClosed) await this.alignTrackerTaskDates(campaign)
    const outreach = await this.model.findMany({
      where: {
        campaignId: campaign.id,
        isDefaultTask: true,
        flowType: {
          in: smsClosed
            ? [CampaignTaskType.robocall]
            : [CampaignTaskType.text, CampaignTaskType.robocall],
        },
      },
      orderBy: { date: Prisma.SortOrder.asc },
    })
    if (outreach.length === 0) return

    const claimed = await this.client.campaignStrategy.updateMany({
      where: { campaignId: campaign.id, outreachSlackPostedAt: null },
      data: { outreachSlackPostedAt: new Date() },
    })
    if (claimed.count === 0) return

    const candidateName =
      (campaign.user ? getUserFullName(campaign.user) : '') ||
      campaign.data.name ||
      'Unknown'
    const { hubspotId } = campaign.data
    const taskLines = outreach.map((task) => {
      // Task dates are UTC-midnight instants; format from UTC parts so the
      // rendered calendar date never shifts with the process timezone.
      const due = task.date
        ? formatInTimeZone(task.date, 'UTC', 'MMM d, yyyy')
        : 'No date set'
      return `- ${task.flowType!.toUpperCase()}: ${task.title} (Due: ${due})`
    })
    const body = [
      ':white_check_mark: *AI Campaign Plan Created*',
      `Candidate: ${candidateName}`,
      `HubSpot ID: ${hubspotId ?? 'N/A'}`,
      '',
      `*Outreach Tasks (${outreach.length}):*`,
      ...taskLines,
    ].join('\n')

    let sent: string | undefined
    try {
      sent = await this.slack.message(
        {
          blocks: [
            {
              type: SlackMessageType.SECTION,
              text: { type: SlackMessageType.MRKDWN, text: body },
            },
          ],
        },
        SlackChannel.casClickupTasks,
      )
    } catch (error) {
      this.logger.error(
        { error, campaignId: campaign.id },
        'outreach schedule Slack post failed',
      )
    }
    if (sent === undefined) {
      await this.client.campaignStrategy.updateMany({
        where: { campaignId: campaign.id },
        data: { outreachSlackPostedAt: null },
      })
    }
  }

  // Build + post one Mon-Sun week's task list for a Pro campaign to
  // casClickupTasks: the latest dynamic generation plus the deterministic
  // text/robocall outreach due that week (what the candidate sees in their week
  // view). Mirrors fetchTrackerDigestRows' scoping so the CAS message, the
  // digest email, and the tracker never disagree. Mirrors the legacy
  // campaign-plan message format.
  private async postCampaignWeekToSlack(
    campaign: CampaignWith<'user'>,
    weekStart: Date,
    title: string,
  ): Promise<void> {
    const windowEnd = addDays(weekStart, 7)
    const latest = await this.model.findFirst({
      where: { campaignId: campaign.id, isDefaultTask: false },
      orderBy: { week: Prisma.SortOrder.desc },
      select: { week: true },
    })
    // Mirror the digest's 30-day GOTV gate: don't surface GOTV-phase tasks to
    // CAS until the election is within 30 days (the UI + email hide them until
    // then), so CAS never gets GOTV work before the candidate sees it.
    const electionDate = this.resolveElectionDate(campaign)
    const withinGotvWindow =
      electionDate !== null &&
      differenceInCalendarDays(electionDate, new Date()) <= 30
    const smsClosed = await this.isSmsClosed(campaign)
    if (smsClosed) await this.alignTrackerTaskDates(campaign)
    const tasks = await this.model.findMany({
      where: {
        campaignId: campaign.id,
        completed: false,
        date: { gte: weekStart, lt: windowEnd },
        ...(withinGotvWindow ? {} : { NOT: { phase: 'gotv' } }),
        // Latest dynamic generation + the deterministic text/robocall outreach,
        // matching fetchTrackerDigestRows. isDefaultTask=false guards the
        // generation clause because a default row's calendar-offset week can
        // equal the latest generation index; the static setup checklist (default
        // rows that are not outreach) is not part of the week view.
        OR: [
          {
            isDefaultTask: true,
            flowType: {
              in: smsClosed
                ? [CampaignTaskType.robocall]
                : [CampaignTaskType.text, CampaignTaskType.robocall],
            },
          },
          ...(latest ? [{ isDefaultTask: false, week: latest.week }] : []),
          // A task the candidate moved stays in view from an older generation,
          // as on the plan and in the digest.
          { isDefaultTask: false, rescheduledAt: { not: null } },
        ],
      },
      orderBy: { date: Prisma.SortOrder.asc },
    })

    const candidateName =
      (campaign.user ? getUserFullName(campaign.user) : '') ||
      campaign.data.name ||
      'Unknown'
    const { hubspotId } = campaign.data
    // Week anchors and task dates are UTC-midnight instants; format from UTC
    // parts so the rendered calendar dates never shift with the process TZ.
    const startLabel = formatInTimeZone(weekStart, 'UTC', 'MMM d')
    const endLabel = formatInTimeZone(addDays(weekStart, 6), 'UTC', 'MMM d')
    const taskLines = tasks.map((task) => {
      const due = task.date
        ? formatInTimeZone(task.date, 'UTC', 'MMM d')
        : 'No date set'
      const channel = task.flowType ? `${task.flowType.toUpperCase()}: ` : ''
      return `- ${channel}${task.title} (${due})`
    })
    const body = [
      title,
      `Candidate: ${candidateName}`,
      `HubSpot ID: ${hubspotId ?? 'N/A'}`,
      `Week of ${startLabel} - ${endLabel}`,
      '',
      `*Tasks (${tasks.length}):*`,
      ...(taskLines.length > 0 ? taskLines : ['None']),
    ].join('\n')

    await this.slack.message(
      {
        blocks: [
          {
            type: SlackMessageType.SECTION,
            text: { type: SlackMessageType.MRKDWN, text: body },
          },
        ],
      },
      SlackChannel.casClickupTasks,
    )
  }

  async completeTask(
    { id: campaignId, userId }: Campaign,
    id: string,
    voterContact?: CompleteTaskBodySchema,
  ) {
    if (!voterContact) {
      const task = await this.model.findFirst({ where: { campaignId, id } })
      if (!task) {
        throw new NotFoundException(`Tracker task ${id} not found`)
      }
      if (task.completed) {
        return task
      }
      return this.model.update({
        where: { id: task.id },
        data: { completed: true },
      })
    }

    return this.client.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${VOTER_GOALS_ADVISORY_LOCK_KEY}::integer, ${campaignId}::integer)`

        const task = await tx.campaignTrackerTask.findFirst({
          where: { campaignId, id },
        })
        if (!task) {
          throw new NotFoundException(`Tracker task ${id} not found`)
        }
        if (task.completed) {
          return task
        }

        const history = await tx.campaignUpdateHistory.create({
          data: {
            type: voterContact.type,
            quantity: voterContact.quantity,
            campaignId,
            userId,
          },
        })

        const campaign = await tx.campaign.findUniqueOrThrow({
          where: { id: campaignId },
        })
        const { data } = campaign
        const reportedVoterGoals = (data.reportedVoterGoals || {}) as Record<
          string,
          number
        >
        reportedVoterGoals[voterContact.type] =
          (reportedVoterGoals[voterContact.type] || 0) + voterContact.quantity
        data.reportedVoterGoals = { ...reportedVoterGoals }

        await tx.campaign.update({
          where: { id: campaignId },
          data: { data },
        })

        return tx.campaignTrackerTask.update({
          where: { id: task.id },
          data: { completed: true, updateHistoryId: history.id },
        })
      },
      { maxWait: 10_000, timeout: 15_000 },
    )
  }

  // Puts a task off or sets it aside, without completing it, so it still
  // counts as open work everywhere that reads completion. 'later' moves its
  // date a few days out (the candidate's own date from then on, which the
  // timeline realignment leaves alone); 'notForMe' holds until undone.
  async skipTask(
    { id: campaignId }: Campaign,
    id: string,
    reason: TrackerTaskSkipReason,
  ) {
    const task = await this.model.findFirst({ where: { campaignId, id } })
    if (!task) {
      throw new NotFoundException(`Tracker task ${id} not found`)
    }
    if (reason === 'notForMe' && !canSetTaskAsideForGood(task.title)) {
      throw new BadRequestException(
        `Tracker task ${id} is required and can only be put off`,
      )
    }
    if (reason === 'later' && !canPutOffTask(task.title)) {
      throw new BadRequestException(
        `Tracker task ${id} is dated by fact and can't be put off`,
      )
    }
    const now = new Date()
    return this.model.update({
      where: { id: task.id },
      data: {
        skipReason: reason,
        skippedAt: now,
        snoozedUntil: null,
        ...(reason === 'later' ? { date: trackerTaskPutOffDate(now) } : {}),
      },
    })
  }

  // The candidate picks the task's date. Like a put-off, the date is theirs
  // from then on (alignTrackerTaskDates leaves it alone); unlike one, the task
  // is not skipped, so a put-off it replaces is cleared. The controller fires
  // the event: importing AnalyticsService here closes an import cycle through
  // CampaignsService.
  async rescheduleTask(
    campaign: Campaign,
    id: string,
    { date }: RescheduleTaskBody,
  ) {
    const task = await this.model.findFirst({
      where: { campaignId: campaign.id, id },
    })
    if (!task) {
      throw new NotFoundException(`Tracker task ${id} not found`)
    }
    if (task.completed) {
      throw new BadRequestException(`Tracker task ${id} is already done`)
    }
    if (!canPutOffTask(task.title)) {
      throw new BadRequestException(
        `Tracker task ${id} is dated by fact and can't be rescheduled`,
      )
    }
    const newDate = parseIsoDateAsUTC(date)
    // A day of slack: the candidate's today can still be yesterday in UTC.
    const today = subDays(getMidnightForDate(new Date()), 1)
    if (isBefore(newDate, today)) {
      throw new BadRequestException(`${date} has already passed`)
    }
    // A text or robocall needs 48 hours' notice to go out, as the send flow
    // requires. The picker holds it to 48 hours in her time zone; here, with
    // the same day of slack, that is no sooner than UTC tomorrow.
    if (
      (task.flowType === CampaignTaskType.text ||
        task.flowType === CampaignTaskType.robocall) &&
      isBefore(newDate, addDays(today, 2))
    ) {
      throw new BadRequestException(
        `${date} is less than 48 hours away for a send`,
      )
    }
    const electionDate = this.resolveElectionDate(campaign)
    if (electionDate && isAfter(newDate, electionDate)) {
      throw new BadRequestException(`${date} is after Election Day`)
    }

    const updated = await this.model.update({
      where: { id: task.id },
      data: {
        date: newDate,
        rescheduledAt: new Date(),
        ...(task.skipReason === 'later'
          ? { skipReason: null, skippedAt: null }
          : {}),
      },
    })

    return { task: updated, previousDate: task.date }
  }

  async unSkipTask({ id: campaignId }: Campaign, id: string) {
    const task = await this.model.findFirst({ where: { campaignId, id } })
    if (!task) {
      throw new NotFoundException(`Tracker task ${id} not found`)
    }
    return this.model.update({
      where: { id: task.id },
      data: { skipReason: null, skippedAt: null, snoozedUntil: null },
    })
  }

  async unCompleteTask({ id: campaignId }: Campaign, id: string) {
    return this.client.$transaction(async (tx) => {
      const task = await tx.campaignTrackerTask.findFirst({
        where: { campaignId, id },
      })
      if (!task) {
        throw new NotFoundException(`Tracker task ${id} not found`)
      }
      if (!task.completed) {
        return task
      }

      const history = task.updateHistoryId
        ? await tx.campaignUpdateHistory.findUniqueOrThrow({
            where: { id: task.updateHistoryId },
            select: { id: true, type: true, quantity: true },
          })
        : null

      if (history) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${VOTER_GOALS_ADVISORY_LOCK_KEY}::integer, ${campaignId}::integer)`
        const campaign = await tx.campaign.findUniqueOrThrow({
          where: { id: campaignId },
        })
        const { data } = campaign
        const reportedVoterGoals = (data.reportedVoterGoals || {}) as Record<
          string,
          number
        >
        reportedVoterGoals[history.type] = Math.max(
          (reportedVoterGoals[history.type] || 0) - history.quantity,
          0,
        )
        data.reportedVoterGoals = { ...reportedVoterGoals }

        await tx.campaign.update({
          where: { id: campaignId },
          data: { data },
        })

        await tx.campaignUpdateHistory.delete({
          where: { id: history.id },
        })
      }

      return tx.campaignTrackerTask.update({
        where: { id: task.id },
        data: {
          completed: false,
          updateHistoryId: null,
        },
      })
    })
  }
}
