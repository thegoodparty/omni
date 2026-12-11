import { Injectable } from '@nestjs/common'
import { isBefore, max, subDays } from 'date-fns'
import {
  AgentRunStatus,
  ElectedOffice,
  OrdinanceConfidence,
  type PrismaClient,
} from '../../generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { AgentsService } from '@/agents/agents.service'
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
// sites diverged twice during review.
const IN_FLIGHT_STATUSES: readonly AgentRunStatus[] = [
  AgentRunStatus.queued,
  AgentRunStatus.running,
]

type RunPhase = 'in_flight' | 'completed' | 'failed'

// One run of this agent, reduced to the only three questions this file asks.
type AgentRunForOrg = {
  organizationSlug: string
  phase: RunPhase
  updatedAt: Date
}

// This agent's runs. The predicate is in SQL, not in memory: the sweep below
// asks this for the whole fleet, so a run older than every question must never
// be a row the process holds.
const agentRunsFor = async (
  prisma: PrismaClient,
  where: { organizationSlug?: string; failedSince?: Date } = {},
): Promise<AgentRunForOrg[]> => {
  const failedSince = where.failedSince
  const runs = await prisma.agentRun.findMany({
    where: {
      agentName: FIND_EXISTING_ORDINANCES,
      ...(where.organizationSlug
        ? { organizationSlug: where.organizationSlug }
        : {}),
      OR: [
        {
          status: {
            in: [...IN_FLIGHT_STATUSES, AgentRunStatus.completed],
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
  })

  return runs.flatMap((run) => {
    const phase = IN_FLIGHT_STATUSES.includes(run.status)
      ? ('in_flight' as const)
      : run.status === AgentRunStatus.completed
        ? ('completed' as const)
        : ('failed' as const)
    return [
      {
        organizationSlug: run.organizationSlug,
        phase,
        updatedAt: run.updatedAt,
      },
    ]
  })
}

type ResolvedDispatchContext = {
  state: string
  positionName: string
}

type DispatchableOrg = {
  state: string
  office: string
}

@Injectable()
export class OrdinanceDispatchService extends createPrismaBase(
  MODELS.AgentRun,
) {
  constructor(
    private readonly agents: AgentsService,
    private readonly organizations: OrganizationsService,
    private readonly jobs: JobsService,
  ) {
    super()
  }

  private async runInFlight(organizationSlug: string): Promise<boolean> {
    const runs = await agentRunsFor(this.client, { organizationSlug })
    return runs.some((run) => run.phase === 'in_flight')
  }

  private async hasSignupSourcing(organizationSlug: string): Promise<boolean> {
    const [record, run] = await Promise.all([
      this.client.ordinanceCodeRecord.findUnique({
        where: { organizationSlug },
        select: { id: true },
      }),
      this.model.findFirst({
        where: {
          organizationSlug,
          agentName: FIND_EXISTING_ORDINANCES,
          status: { in: [...IN_FLIGHT_STATUSES, AgentRunStatus.completed] },
        },
        select: { id: true },
      }),
    ])
    return record !== null || run !== null
  }

  // Final pre-dispatch re-check: the eligibility checks run before the slow
  // serve-context resolve, so a concurrent path (signup hook vs cron tick)
  // can enqueue during that window. This narrows the race to milliseconds;
  // a residual duplicate is bounded (one run) and persists idempotently.
  private async runAppearedDuringResolve(
    organizationSlug: string,
  ): Promise<boolean> {
    if (!(await this.runInFlight(organizationSlug))) return false
    this.logger.info(
      { organizationSlug },
      'ordinance_dispatch_skipped: run appeared during resolve',
    )
    return true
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

    if (await this.hasSignupSourcing(organizationSlug)) {
      this.logger.info(
        { organizationSlug },
        'ordinance_dispatch_skipped: run or record already exists',
      )
      return
    }

    const dispatchable = await this.resolveDispatchableOrg(organizationSlug)
    if (!dispatchable) return
    if (await this.hasSignupSourcing(organizationSlug)) return

    await this.dispatch(organizationSlug, dispatchable)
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
    if (await this.runInFlight(organizationSlug)) {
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

  private async dispatch(
    organizationSlug: string,
    dispatchable: DispatchableOrg,
  ): Promise<void> {
    // `run` does not refuse a synthetic org, and one must not spend a paid run.
    // An org row that is missing entirely is refused on its own, rather than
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

    const [offices, records, nativeRuns, legacyCoverage] = await Promise.all([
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
      agentRunsFor(this.client, { failedSince: failedBackoffCutoff }),
      this.client.organizationLegacyAgentCoverage.findMany({
        where: {
          OR: [
            { ordinanceCompletedAt: { gte: staleCutoff } },
            { ordinanceFailedAt: { gte: failedBackoffCutoff } },
          ],
        },
        select: {
          organizationSlug: true,
          ordinanceCompletedAt: true,
          ordinanceFailedAt: true,
        },
      }),
    ])

    const recordBySlug = new Map(records.map((r) => [r.organizationSlug, r]))
    const inFlightSlugs = new Set<string>()
    const recentlyFailedSlugs = new Set<string>()
    const lastCompletedBySlug = new Map<string, Date>()
    for (const coverage of legacyCoverage) {
      const { organizationSlug, ordinanceCompletedAt, ordinanceFailedAt } =
        coverage
      if (
        ordinanceCompletedAt &&
        !isBefore(ordinanceCompletedAt, staleCutoff)
      ) {
        lastCompletedBySlug.set(organizationSlug, ordinanceCompletedAt)
      }
      if (
        ordinanceFailedAt &&
        !isBefore(ordinanceFailedAt, failedBackoffCutoff)
      ) {
        recentlyFailedSlugs.add(organizationSlug)
      }
    }
    for (const run of nativeRuns) {
      if (run.phase === 'in_flight') {
        inFlightSlugs.add(run.organizationSlug)
      } else if (run.phase === 'completed') {
        const prev = lastCompletedBySlug.get(run.organizationSlug)
        lastCompletedBySlug.set(
          run.organizationSlug,
          prev ? max([prev, run.updatedAt]) : run.updatedAt,
        )
      } else {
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
        select: { id: true },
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
      state: serveCtx.state,
      positionName: serveCtx.positionName,
    }
  }
}
