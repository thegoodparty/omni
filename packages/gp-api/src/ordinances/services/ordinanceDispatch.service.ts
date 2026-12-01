import { Injectable } from '@nestjs/common'
import { isBefore, max, subDays } from 'date-fns'
import {
  AgentRunStatus,
  ElectedOffice,
  ExperimentRunStatus,
  OrdinanceConfidence,
  type PrismaClient,
} from '../../generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { AgentsService } from '@/agents/agents.service'
import { runsOnGpApi } from '@/agents/agents.registry'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { isTestUser } from '@/users/util/users.util'
import { FIND_EXISTING_ORDINANCES } from '../ordinances.constants'

// Own flag (campaignTracker precedent): ordinance sourcing rolls out
// independently of the meetings-automation fleet.
const isAutomationEnabled = () =>
  process.env.ORDINANCES_AUTOMATION_ENABLED === 'true'

// A hung election-api connection must not hold a worker — the per-org
// resolve gets a hard deadline and the job retries.
const contextResolveTimeoutMs = () =>
  Number(process.env.ORDINANCE_RESOLVE_TIMEOUT_MS ?? 15_000)

const withDeadline = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`resolve timed out after ${ms}ms`)),
      ms,
    )
  })
  try {
    return await Promise.race([promise, deadline])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// Manifest maxLength for office. customPositionName is unbounded user input;
// the place name the agent derives sits at the front of the string, so
// truncation is safe.
const OFFICE_MAX_LENGTH = 256

const STATE_CODE = /^[A-Z]{2}$/

// Codes churn slowly; a 60-day cycle keeps records current without paying
// for daily agent runs across the fleet.
const RECORD_REFRESH_DAYS = 60

// Short leash for flip candidates: a low-confidence not-found record is the
// result most likely to be wrong, so re-check it well before the full
// refresh window.
const LOW_CONFIDENCE_RECHECK_DAYS = 14

// A persistently-failing org must not be re-dispatched every day. Skip it
// while a FAILED run sits inside this window, then let it retry.
const FAILED_RETRY_BACKOFF_DAYS = 2

// Not a cap — the agent platform's concurrency limiter paces execution.
// This only flags unexpected eligibility volume for the ops alarm.
const EXPECTED_VOLUME_WARN_THRESHOLD = 400

// Every in-flight check in this file MUST use this set — the three earlier
// sites diverged twice during review (AWAITING_RESUME omissions).
const IN_FLIGHT_STATUSES: readonly ExperimentRunStatus[] = [
  ExperimentRunStatus.QUEUED,
  ExperimentRunStatus.RUNNING,
  ExperimentRunStatus.AWAITING_RESUME,
]

// The gp-api engine's in-flight statuses: a run the other engine stored is
// invisible to a one-table reader, so a gate that picks one table dispatches a
// duplicate after a revert.
const AGENT_IN_FLIGHT_STATUSES: readonly AgentRunStatus[] = [
  AgentRunStatus.queued,
  AgentRunStatus.running,
]

// One run of this agent on either engine, as the gates need it.
type AnyRun = {
  organizationSlug: string
  status:
    | { engine: 'agent'; status: AgentRunStatus }
    | { engine: 'experiment'; status: ExperimentRunStatus }
  updatedAt: Date
}

// Both engines' runs, shaped alike. The gates below ask three questions of this
// list — is one in flight, did one complete, did one fail since the backoff
// cutoff — and none of them may be asked of one table only
// (docs/adr/2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md).
//
// The predicate is in SQL, not in memory: the sweep asks this for the whole
// fleet, so a run older than every question must not be a row the process
// holds.
const runsOnEitherEngine = async (
  prisma: PrismaClient,
  where: { organizationSlug?: string; failedSince?: Date } = {},
): Promise<AnyRun[]> => {
  const org = where.organizationSlug
    ? { organizationSlug: where.organizationSlug }
    : {}
  const failedSince = where.failedSince
  const [agentRuns, experimentRuns] = await Promise.all([
    prisma.agentRun.findMany({
      where: {
        agentName: FIND_EXISTING_ORDINANCES,
        ...org,
        OR: [
          {
            status: {
              in: [...AGENT_IN_FLIGHT_STATUSES, AgentRunStatus.completed],
            },
          },
          ...(failedSince
            ? [
                {
                  status: AgentRunStatus.failed,
                  updatedAt: { gte: failedSince },
                },
              ]
            : []),
        ],
      },
      select: { organizationSlug: true, status: true, updatedAt: true },
    }),
    prisma.experimentRun.findMany({
      where: {
        experimentType: FIND_EXISTING_ORDINANCES,
        ...org,
        OR: [
          {
            status: {
              in: [...IN_FLIGHT_STATUSES, ExperimentRunStatus.COMPLETED],
            },
          },
          ...(failedSince
            ? [
                {
                  status: ExperimentRunStatus.FAILED,
                  updatedAt: { gte: failedSince },
                },
              ]
            : []),
        ],
      },
      select: { organizationSlug: true, status: true, updatedAt: true },
    }),
  ])
  return [
    ...agentRuns.map((run) => ({
      organizationSlug: run.organizationSlug,
      status: { engine: 'agent' as const, status: run.status },
      updatedAt: run.updatedAt,
    })),
    ...experimentRuns.map((run) => ({
      organizationSlug: run.organizationSlug,
      status: { engine: 'experiment' as const, status: run.status },
      updatedAt: run.updatedAt,
    })),
  ]
}

type RunBucket = 'in_flight' | 'completed' | 'failed' | 'superseded'

const bucketOf = (run: AnyRun): RunBucket => {
  if (run.status.engine === 'agent') {
    if (AGENT_IN_FLIGHT_STATUSES.includes(run.status.status)) return 'in_flight'
    return run.status.status === AgentRunStatus.completed
      ? 'completed'
      : run.status.status === AgentRunStatus.failed
        ? 'failed'
        : 'superseded'
  }
  if (IN_FLIGHT_STATUSES.includes(run.status.status)) return 'in_flight'
  return run.status.status === ExperimentRunStatus.COMPLETED
    ? 'completed'
    : run.status.status === ExperimentRunStatus.FAILED
      ? 'failed'
      : 'superseded'
}

type ResolvedDispatchContext = {
  clerkUserId: string | undefined
  state: string
  positionName: string
}

type DispatchableOrg = {
  clerkUserId: string | undefined
  state: string
  office: string
}

@Injectable()
export class OrdinanceDispatchService extends createPrismaBase(
  MODELS.ExperimentRun,
) {
  constructor(
    private readonly experimentRuns: ExperimentRunsService,
    private readonly agents: AgentsService,
    private readonly organizations: OrganizationsService,
    private readonly jobs: JobsService,
  ) {
    super()
  }

  /**
   * Called when a new elected office is created. One-time semantic: any live
   * or COMPLETED prior run blocks re-dispatch — the code corpus for a place
   * does not change per signup, so a FAILED-only history is the only state
   * that warrants another attempt.
   */
  // Final pre-dispatch re-check: the eligibility checks run before the slow
  // serve-context resolve, so a concurrent path (signup hook vs cron tick)
  // can enqueue during that window. This narrows the race to milliseconds;
  // a residual duplicate is bounded (one run) and persists idempotently.
  private async runInFlight(organizationSlug: string): Promise<AnyRun | null> {
    const runs = await runsOnEitherEngine(this.client, { organizationSlug })
    return runs.find((run) => bucketOf(run) === 'in_flight') ?? null
  }

  private async runAppearedDuringResolve(
    organizationSlug: string,
  ): Promise<boolean> {
    const appeared = await this.runInFlight(organizationSlug)
    if (appeared) {
      this.logger.info(
        { organizationSlug },
        'ordinance_dispatch_skipped: run appeared during resolve',
      )
      return true
    }
    return false
  }

  async onElectedOfficeCreated(electedOffice: ElectedOffice): Promise<void> {
    if (!isAutomationEnabled()) {
      this.logger.info(
        { electedOfficeId: electedOffice.id },
        'ordinance_dispatch_skipped: automation disabled',
      )
      return
    }

    const { organizationSlug } = electedOffice

    const existing = await runsOnEitherEngine(this.client, { organizationSlug })
    if (
      existing.some((run) => {
        const bucket = bucketOf(run)
        return bucket === 'in_flight' || bucket === 'completed'
      })
    ) {
      this.logger.info(
        { organizationSlug },
        'ordinance_dispatch_skipped: run already exists',
      )
      return
    }

    const dispatchable = await this.resolveDispatchableOrg(organizationSlug)
    if (!dispatchable) return
    if (await this.runAppearedDuringResolve(organizationSlug)) return

    await this.dispatch(organizationSlug, dispatchable, 'HIGH')
  }

  /**
   * The ordinanceRefreshDaily schedule's worker. Sends one
   * ordinanceRefreshDispatch job per org whose record has gone stale (60
   * days), whose low-confidence not-found record is due a re-check (14-day
   * leash), or whose office never got a run. Org selection covers every
   * office that finished Serve onboarding; the per-org staleness and
   * in-flight checks do the filtering. 10:00 UTC — offset from the sibling
   * crons at 7/8/9.
   */
  async fanOutDailyRefresh(): Promise<void> {
    if (!isAutomationEnabled()) {
      this.logger.info('ordinance_refresh_skipped: automation disabled')
      return
    }

    const now = new Date()
    const eligible = await this.selectOrgsNeedingRun(now)
    if (eligible.length > EXPECTED_VOLUME_WARN_THRESHOLD) {
      this.logger.warn(
        {
          eligible: eligible.length,
          threshold: EXPECTED_VOLUME_WARN_THRESHOLD,
        },
        'ordinance refresh eligibility unexpectedly high; dispatching all',
      )
    }

    const day = now.toISOString().slice(0, 10)
    await this.jobs.sendMany(
      'ordinanceRefreshDispatch',
      eligible.map((organizationSlug) => ({
        data: { organizationSlug },
        key: `${organizationSlug}:${day}`,
      })),
    )
    this.logger.info(
      { eligible: eligible.length },
      'ordinance refresh fanned out',
    )
  }

  // The ordinanceRefreshDispatch job's worker.
  async dispatchRefresh(
    job: JobRun<{ organizationSlug: string }>,
  ): Promise<void> {
    const { organizationSlug } = job.data
    const inFlight = await this.runInFlight(organizationSlug)
    if (inFlight) {
      this.logger.info(
        { organizationSlug },
        'ordinance_refresh_skipped: in-flight run exists',
      )
      return
    }

    const dispatchable = await withDeadline(
      this.resolveDispatchableOrg(organizationSlug),
      contextResolveTimeoutMs(),
    )
    if (!dispatchable) return
    if (await this.runAppearedDuringResolve(organizationSlug)) return

    await this.dispatch(organizationSlug, dispatchable)
  }

  // The run's engine, chosen the way every migrated agent chooses it: gp-api's
  // own agent when `runsOnGpApi` names this experiment, the PMF Engine's
  // dispatchRun otherwise. The two need the same fields in different spellings
  // — the manifest's snake_case params, gp-api's camelCase input — and the
  // input also carries the run's owner.
  private async dispatch(
    organizationSlug: string,
    dispatchable: DispatchableOrg,
    priority?: 'HIGH',
  ): Promise<void> {
    if (!runsOnGpApi(FIND_EXISTING_ORDINANCES)) {
      await this.experimentRuns.dispatchRun({
        type: FIND_EXISTING_ORDINANCES,
        organizationSlug,
        clerkUserId: dispatchable.clerkUserId,
        ...(priority && { priority }),
        params: {
          organization_slug: organizationSlug,
          state: dispatchable.state,
          office: dispatchable.office,
        },
      })
      return
    }

    // The PMF Engine's dispatchRun makes this check and `run` does not: a
    // synthetic org must not spend a paid run on either engine. An org row that
    // is missing entirely is not a test user's — `isTestUser` reads an empty
    // email as a non-test user — so it is refused on its own, rather than
    // dispatching a run whose owner does not exist.
    const organization = await this.client.organization.findUnique({
      where: { slug: organizationSlug },
      select: { owner: { select: { email: true } }, testModeCreatedAt: true },
    })
    if (!organization) {
      this.logger.warn(
        { organizationSlug },
        'ordinance_dispatch_skipped: no organization row',
      )
      return
    }
    if (
      isTestUser({ email: organization.owner.email }) ||
      organization.testModeCreatedAt
    ) {
      this.logger.info(
        { organizationSlug },
        'ordinance_dispatch_skipped: test-user org',
      )
      return
    }

    await this.agents.run(FIND_EXISTING_ORDINANCES, {
      organizationSlug,
      state: dispatchable.state,
      office: dispatchable.office,
    })
  }

  private async selectOrgsNeedingRun(now: Date): Promise<string[]> {
    const staleCutoff = subDays(now, RECORD_REFRESH_DAYS)
    const recheckCutoff = subDays(now, LOW_CONFIDENCE_RECHECK_DAYS)
    const failedBackoffCutoff = subDays(now, FAILED_RETRY_BACKOFF_DAYS)

    const [offices, records, runs] = await Promise.all([
      this.client.electedOffice.findMany({
        where: { onboardingCompletedAt: { not: null } },
        select: { organizationSlug: true },
        orderBy: { organizationSlug: 'asc' },
      }),
      this.client.ordinanceCodeRecord.findMany({
        select: {
          organizationSlug: true,
          verifiedAt: true,
          confidence: true,
          codeFound: true,
        },
      }),
      runsOnEitherEngine(this.client, { failedSince: failedBackoffCutoff }),
    ])

    const recordBySlug = new Map(records.map((r) => [r.organizationSlug, r]))
    const inFlightSlugs = new Set<string>()
    const recentlyFailedSlugs = new Set<string>()
    const lastCompletedBySlug = new Map<string, Date>()
    for (const run of runs) {
      const bucket = bucketOf(run)
      if (bucket === 'in_flight') {
        inFlightSlugs.add(run.organizationSlug)
      } else if (bucket === 'completed') {
        const prev = lastCompletedBySlug.get(run.organizationSlug)
        lastCompletedBySlug.set(
          run.organizationSlug,
          prev ? max([prev, run.updatedAt]) : run.updatedAt,
        )
      } else if (bucket === 'failed') {
        // failure time, not dispatch time — a run that fails days after it was
        // created must still get the full backoff (updatedAt is stamped at the
        // terminal transition), and the query already cut at that cutoff
        recentlyFailedSlugs.add(run.organizationSlug)
      }
    }

    return offices
      .map((o) => o.organizationSlug)
      .filter((slug) => {
        if (inFlightSlugs.has(slug) || recentlyFailedSlugs.has(slug)) {
          return false
        }
        const record = recordBySlug.get(slug)
        const lastCompleted = lastCompletedBySlug.get(slug)
        if (!record) {
          return !lastCompleted || isBefore(lastCompleted, staleCutoff)
        }
        // A COMPLETED run whose result never-regress rejected leaves
        // verifiedAt untouched; counting the run as an attempt keeps a
        // permanently-rejected org on the leash cycle instead of
        // re-dispatching it every day.
        const lastAttempt = lastCompleted
          ? max([record.verifiedAt, lastCompleted])
          : record.verifiedAt
        if (isBefore(lastAttempt, staleCutoff)) return true
        return (
          record.confidence === OrdinanceConfidence.LOW &&
          !record.codeFound &&
          isBefore(lastAttempt, recheckCutoff)
        )
      })
  }

  private async resolveDispatchableOrg(
    organizationSlug: string,
  ): Promise<DispatchableOrg | null> {
    const ctx = await this.resolveContext(organizationSlug)
    if (!ctx) return null

    const state = ctx.state.trim().toUpperCase()
    if (!STATE_CODE.test(state)) {
      this.logger.warn(
        { organizationSlug, state: ctx.state },
        'ordinance_dispatch_skipped: state is not a 2-letter code',
      )
      return null
    }

    return {
      clerkUserId: ctx.clerkUserId,
      state,
      office: ctx.positionName.slice(0, OFFICE_MAX_LENGTH),
    }
  }

  private async resolveContext(
    organizationSlug: string,
  ): Promise<ResolvedDispatchContext | null> {
    const [eo, organization] = await Promise.all([
      this.client.electedOffice.findFirst({
        where: { organizationSlug },
        include: { user: true },
      }),
      this.client.organization.findUnique({
        where: { slug: organizationSlug },
      }),
    ])

    if (!eo) {
      this.logger.warn(
        { organizationSlug },
        'ordinance_dispatch_skipped: no elected office',
      )
      return null
    }

    const serveCtx = organization
      ? await this.organizations.resolveServeContext(organization)
      : null

    if (!serveCtx?.state || !serveCtx.positionName) {
      this.logger.warn(
        { organizationSlug },
        'ordinance_dispatch_skipped: missing serve context',
      )
      return null
    }

    return {
      clerkUserId: eo.user?.clerkId ?? undefined,
      state: serveCtx.state,
      positionName: serveCtx.positionName,
    }
  }
}
