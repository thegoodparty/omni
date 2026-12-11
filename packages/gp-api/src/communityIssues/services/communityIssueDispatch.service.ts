import { AgentsService } from '@/agents/agents.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { WrapperType } from '@/shared/types/utility.types'
import { JobsService } from '@/jobs/jobs.service'
import { CommunityIssueStarterService } from './communityIssueStarter.service'
import { PriorityFocusRatingService } from '@/priorities/services/priorityFocusRating.service'
import { isTestUser } from '@/users/util/users.util'
import type { JobRun } from '@/jobs/jobs.registry'
import { EVENTS } from '@/vendors/segment/segment.types'
import { forwardRef, Inject, Injectable } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { differenceInCalendarDays } from 'date-fns'
import {
  AgentRunStatus,
  CommunityIssueList,
  ElectedOffice,
  Prisma,
} from '../../generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import {
  INACTIVITY_THRESHOLD_DAYS,
  isInactiveUser,
} from '@/shared/util/userActivity.util'
import {
  bucketForSlug,
  topIssuesBucketForDate,
} from '../communityIssueBucketing'

const EXPERIMENT_TYPES = ['top_community_issues', 'trending_issues'] as const

// The onboarding start's job name. Its key is the org slug, so a retry and the
// tasks a burst lands on share one job, and a reader of the queue asks about
// the same name and key (the priorities step's onboarding read).
export const communityIssueOnboardingJobName = 'communityIssueOnboarding'
export const communityIssueWelcomeResearchJobName =
  'communityIssueWelcomeResearch'

type StarterJobName =
  | typeof communityIssueOnboardingJobName
  | typeof communityIssueWelcomeResearchJobName

type CommunityIssueExperimentType = (typeof EXPERIMENT_TYPES)[number]

const LIST_FOR_EXPERIMENT_TYPE: Record<
  CommunityIssueExperimentType,
  CommunityIssueList
> = {
  top_community_issues: CommunityIssueList.top_community,
  trending_issues: CommunityIssueList.trending,
}

// Per-cron-tick cap: limits how many dispatches can fire in a single run of
// the daily cron (both trending and top share this constant).
const DISPATCH_CAP_PER_TICK = 200

const isAutomationEnabled = () =>
  process.env.MEETINGS_AUTOMATION_ENABLED === 'true'

type DispatchSummary = { dispatched: number; skipped: number }

type ResolvedDispatchContext = {
  userId: number
  clerkUserId: string
  state: string
  positionName: string
  districtDescriptor: string
  districtId?: string
  positionId?: string | null
  l2DistrictType?: string
  l2DistrictName?: string
  lastVisitedMs?: number
}

@Injectable()
export class CommunityIssueDispatchService extends createPrismaBase(
  MODELS.AgentRun,
) {
  constructor(
    private readonly agents: AgentsService,
    private readonly organizations: OrganizationsService,
    private readonly jobs: JobsService,
    // analytics.service sits on a circular import chain (analytics -> users
    // -> campaigns -> analytics); a plain class-typed param here makes SWC's
    // reflected design:paramtypes eagerly capture AnalyticsService before
    // that cycle finishes loading, undefining an unrelated CampaignsService
    // dependency at DI time. forwardRef + WrapperType defers resolution.
    @Inject(forwardRef(() => AnalyticsService))
    private readonly analytics: WrapperType<AnalyticsService>,
    private readonly starter: CommunityIssueStarterService,
    private readonly moduleRef: ModuleRef,
  ) {
    super()
  }

  /**
   * Queues the onboarding start and returns, so the browser that calls it does
   * not hold a connection open for the 25 to 55 seconds the paid search takes.
   * Keyed by the org, so a client that retries and the tasks a burst lands on
   * leave one job rather than one generation each.
   */
  async queueOnboardingStart(electedOffice: ElectedOffice): Promise<void> {
    await this.queueStarterJob(
      electedOffice,
      communityIssueOnboardingJobName,
      communityIssueWelcomeResearchJobName,
    )
  }

  async queueWelcomeResearch(electedOffice: ElectedOffice): Promise<void> {
    if (!isAutomationEnabled()) return
    await this.queueStarterJob(
      electedOffice,
      communityIssueWelcomeResearchJobName,
      communityIssueOnboardingJobName,
    )
  }

  private async queueStarterJob(
    { id, organizationSlug }: ElectedOffice,
    name: StarterJobName,
    other: StarterJobName,
  ): Promise<void> {
    await this.withStarterOfficeLock(id, async (tx) => {
      const state = await this.jobs.getJobState(other, organizationSlug)
      if (
        state === 'active' ||
        (name === communityIssueWelcomeResearchJobName &&
          (state === 'created' || state === 'retry'))
      )
        return
      await this.jobs.sendMany(
        name,
        [{ data: { organizationSlug }, key: organizationSlug }],
        { tx },
      )
    })
  }

  private async withStarterOfficeLock<T>(
    id: string,
    run: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T | null> {
    return this.client.$transaction(async (tx) => {
      const [office] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM elected_office WHERE id = ${id} FOR UPDATE`
      return office ? run(tx) : null
    })
  }

  // The communityIssueOnboarding job's worker: the work the onboarding request
  // used to await. Starter issues are written before the full runs dispatch so
  // those runs read them back as the existing feed and build on them. A
  // winner's welcome cards are rated beside the starter search, not after it,
  // so the step that waits on this job waits for one search, not two.
  async startOnboarding(
    job: JobRun<{ organizationSlug: string }>,
    { starterOnly = false } = {},
  ): Promise<void> {
    const { organizationSlug } = job.data
    if (starterOnly) {
      if (!isAutomationEnabled()) return
      const organization = await this.client.organization.findUnique({
        where: { slug: organizationSlug },
        select: { owner: { select: { email: true } }, testModeCreatedAt: true },
      })
      if (
        !organization ||
        organization.testModeCreatedAt ||
        isTestUser({ email: organization.owner.email })
      )
        return
    }
    const electedOffice = await this.client.electedOffice.findFirst({
      where: { organizationSlug },
    })
    if (!electedOffice) {
      this.logger.warn(
        { organizationSlug },
        'community-issue onboarding: no elected office for org',
      )
      return
    }
    if (starterOnly) {
      // A claim can race the browser's enqueue. Read under the same lock so
      // a bulk worker sees the interactive job before starting paid work.
      const canStart = await this.withStarterOfficeLock(
        electedOffice.id,
        async () => {
          const state = await this.jobs.getJobState(
            communityIssueOnboardingJobName,
            organizationSlug,
          )
          return state !== 'created' && state !== 'retry' && state !== 'active'
        },
      )
      if (!canStart) return
    }
    // PrioritiesModule reaches this module through ElectedOfficeModule, so
    // importing it here would close a cycle.
    const focusRating = this.moduleRef.get(PriorityFocusRatingService, {
      strict: false,
    })
    const results = await Promise.allSettled([
      this.starter.seed(organizationSlug, { retryGeneration: starterOnly }),
      focusRating.rateForOnboarding(electedOffice),
    ])
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
    }
    if (!starterOnly) await this.onElectedOfficeCreated(electedOffice)
  }

  /**
   * Called when a new elected office is created. Dispatches one run of each
   * community-issue agent for the org. A failed-only prior run is not blocking:
   * the first attempt did not succeed and nothing else re-dispatches it.
   * A queued or running native run, or a completion on either engine, blocks.
   */
  async onElectedOfficeCreated(electedOffice: ElectedOffice): Promise<void> {
    if (!isAutomationEnabled()) {
      this.logger.info(
        { electedOfficeId: electedOffice.id },
        'automation disabled; skipping community-issue signup dispatch',
      )
      return
    }

    const ctx = await this.resolveContext(electedOffice.organizationSlug)
    if (!ctx) return

    for (const experimentType of EXPERIMENT_TYPES) {
      await this.dispatchTypeForOrg(
        electedOffice.organizationSlug,
        experimentType,
        ctx,
        { signup: true },
      )
    }
  }

  /**
   * Admin/ops path: dispatch both experiment types for a list of org slugs,
   * applying an in-flight-run check per type.
   * Blocks queued or running native work to prevent duplicate concurrent runs.
   * Terminal runs are intentionally re-dispatchable — manual refresh is the
   * endpoint's purpose.
   */
  async dispatchForCohort(orgSlugs: string[]): Promise<DispatchSummary> {
    let dispatched = 0
    let skipped = 0

    for (const orgSlug of orgSlugs) {
      const ctx = await this.resolveContext(orgSlug)
      if (!ctx) {
        skipped++
        continue
      }

      for (const experimentType of EXPERIMENT_TYPES) {
        const didDispatch = await this.dispatchTypeForOrg(
          orgSlug,
          experimentType,
          ctx,
        )
        if (didDispatch) {
          dispatched++
        } else {
          skipped++
        }
      }
    }

    return { dispatched, skipped }
  }

  /**
   * Staff self-serve path: dispatch a single experiment type for the staff
   * user's own org. Applies the same in-flight check as the admin cohort
   * path. Returns the same summary shape so the caller can tell whether the
   * run actually fired or was skipped (gated / in-flight).
   */
  async dispatchSelfServe(
    orgSlug: string,
    experimentType: CommunityIssueExperimentType,
  ): Promise<DispatchSummary> {
    const ctx = await this.resolveContext(orgSlug)
    if (!ctx) {
      this.logger.info(
        { orgSlug },
        'dispatchSelfServe: skipping org with unresolvable serve context',
      )
      return { dispatched: 0, skipped: 1 }
    }

    const didDispatch = await this.dispatchTypeForOrg(
      orgSlug,
      experimentType,
      ctx,
    )
    return didDispatch
      ? { dispatched: 1, skipped: 0 }
      : { dispatched: 0, skipped: 1 }
  }

  /**
   * Self-serve landing catch-up: dispatch both experiment types for the
   * caller's own org, skipping the inactivity gate (landing on the dashboard
   * already proves activity). The in-flight check still applies, same as
   * every other dispatch path. Distinct from
   * `dispatchSelfServe` (staff-only, single type, manual refresh button).
   *
   * Freshness gate: only re-generate a list whose last completed run is older
   * than the active window. The window is INACTIVITY_THRESHOLD_DAYS — the same
   * threshold the cron uses to stop dispatching for an inactive user — so the
   * two are one concept: while a user is active the cron keeps their issues
   * fresh, and once they've been away long enough for the cron to have stopped,
   * their return regenerates immediately.
   */
  async dispatchIfNeeded(orgSlug: string): Promise<DispatchSummary> {
    const ctx = await this.resolveContext(orgSlug)
    if (!ctx) {
      return { dispatched: 0, skipped: EXPERIMENT_TYPES.length }
    }

    let dispatched = 0
    let skipped = 0
    for (const experimentType of EXPERIMENT_TYPES) {
      const didDispatch = await this.dispatchTypeForOrg(
        orgSlug,
        experimentType,
        ctx,
        {
          skipActivityGate: true,
          freshnessWindowDays: INACTIVITY_THRESHOLD_DAYS,
        },
      )
      if (didDispatch) {
        dispatched++
      } else {
        skipped++
      }
    }
    return { dispatched, skipped }
  }

  private async dispatchTypeForOrg(
    orgSlug: string,
    experimentType: CommunityIssueExperimentType,
    ctx: ResolvedDispatchContext,
    {
      skipActivityGate = true,
      freshnessWindowDays,
      signup = false,
    }: {
      skipActivityGate?: boolean
      freshnessWindowDays?: number
      signup?: boolean
    } = {},
  ): Promise<boolean> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('community-issue:' || ${orgSlug} || ':' || ${experimentType}))`
      const inFlightRunId = (
        await tx.agentRun.findFirst({
          where: {
            organizationSlug: orgSlug,
            agentName: experimentType,
            status: {
              in: [
                AgentRunStatus.queued,
                AgentRunStatus.running,
                ...(signup ? [AgentRunStatus.completed] : []),
              ],
            },
          },
          select: { id: true },
        })
      )?.id
      if (inFlightRunId) {
        this.logger.info(
          { orgSlug, experimentType, runId: inFlightRunId },
          'dispatchTypeForOrg: skipping org with in-flight run',
        )
        return false
      }

      if (signup) {
        const coverage = await tx.organizationLegacyAgentCoverage.findUnique({
          where: { organizationSlug: orgSlug },
          select: {
            topCommunityIssuesCompletedAt: true,
            trendingIssuesCompletedAt: true,
          },
        })
        const completedAt =
          experimentType === 'top_community_issues'
            ? coverage?.topCommunityIssuesCompletedAt
            : coverage?.trendingIssuesCompletedAt
        if (completedAt) {
          this.logger.info(
            { orgSlug, experimentType, completedAt },
            'dispatchTypeForOrg: skipping signup with a completed legacy run',
          )
          return false
        }
      }

      // Freshness gate (on-demand landing path only): skip if a completed run is
      // newer than the window. Same measure isInactiveUser applies to a user's
      // lastVisited, so "issues are still fresh" and "user is still active" stay
      // one concept. Cron/admin/staff paths omit the window and never skip here.
      if (freshnessWindowDays !== undefined) {
        const lastCompletedAt = await this.lastRefreshAt(
          tx,
          orgSlug,
          experimentType,
        )
        if (
          lastCompletedAt &&
          differenceInCalendarDays(new Date(), lastCompletedAt) <=
            freshnessWindowDays
        ) {
          this.logger.info(
            { orgSlug, experimentType, lastCompletedAt },
            'dispatchTypeForOrg: skipping org with fresh completed run',
          )
          return false
        }
      }

      // Activity gate: skip on the cron path when the user hasn't opened the
      // product within INACTIVITY_THRESHOLD_DAYS, firing a re-engagement
      // signal instead. Admin/staff dispatch paths (dispatchForCohort,
      // dispatchSelfServe) never set skipActivityGate, so they keep their
      // existing unconditional-dispatch behavior.
      if (!skipActivityGate && isInactiveUser(ctx.lastVisitedMs, new Date())) {
        await this.trackDispatchSkippedInactive(orgSlug, experimentType, ctx)
        return false
      }

      await this.startRun(tx, orgSlug, experimentType, ctx)
      return true
    })
  }

  // The agent run for one type. `AgentsService.run` does not refuse a
  // test-user or test-mode org, so the check is here.
  private async startRun(
    tx: Prisma.TransactionClient,
    organizationSlug: string,
    experimentType: CommunityIssueExperimentType,
    ctx: ResolvedDispatchContext,
  ): Promise<void> {
    const organization = await tx.organization.findUnique({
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
        { organizationSlug, experimentType },
        'Skipping agent run for test-user org',
      )
      return
    }
    const input = {
      organizationSlug,
      state: ctx.state,
      office: ctx.positionName,
      districtDescriptor: ctx.districtDescriptor,
      today: new Date().toISOString().slice(0, 10),
      ...(experimentType === 'top_community_issues' && {
        districtBinding: {
          districtId: ctx.districtId ?? null,
          positionId: ctx.positionId ?? null,
        },
      }),
    }
    await this.agents.run(experimentType, input, { tx })
  }

  // When the org's list last refreshed. A run is the first answer; an org whose
  // newest run has since gone is judged by the rows that run wrote, which is
  // what the user actually sees. A starter row (communityIssueStarter) is not a
  // run and does not count.
  private async lastRefreshAt(
    tx: Prisma.TransactionClient,
    organizationSlug: string,
    experimentType: CommunityIssueExperimentType,
  ): Promise<Date | undefined> {
    const [anyRun, latestCompletedRun] = await Promise.all([
      tx.agentRun.findFirst({
        where: { organizationSlug, agentName: experimentType },
        select: { id: true },
      }),
      tx.agentRun.findFirst({
        where: {
          organizationSlug,
          agentName: experimentType,
          status: AgentRunStatus.completed,
        },
        orderBy: { updatedAt: Prisma.SortOrder.desc },
        select: { updatedAt: true },
      }),
    ])
    if (anyRun === null) {
      const newestOrgRow = await tx.communityIssue.findFirst({
        where: {
          organizationSlug,
          list: LIST_FOR_EXPERIMENT_TYPE[experimentType],
          archivedAt: null,
          lastRefreshedRunId: { not: null },
        },
        orderBy: { updatedAt: Prisma.SortOrder.desc },
        select: { updatedAt: true },
      })
      return newestOrgRow?.updatedAt
    }
    return latestCompletedRun?.updatedAt
  }

  private async trackDispatchSkippedInactive(
    orgSlug: string,
    experimentType: CommunityIssueExperimentType,
    ctx: ResolvedDispatchContext,
  ): Promise<void> {
    const event =
      experimentType === 'trending_issues'
        ? EVENTS.CommunityIssues.TrendingIssuesDispatchSkipped
        : EVENTS.CommunityIssues.TopIssuesDispatchSkipped
    try {
      await this.analytics.track(ctx.userId, event, {
        lastVisitedAt: ctx.lastVisitedMs ?? null,
        daysSinceLastVisit: ctx.lastVisitedMs
          ? differenceInCalendarDays(new Date(), new Date(ctx.lastVisitedMs))
          : null,
      })
    } catch (err) {
      this.logger.error(
        { err, orgSlug, experimentType },
        `[SEGMENT] Failed to track ${event}`,
      )
    }
  }

  /**
   * The trendingIssuesDaily schedule's worker: dispatches trending_issues for
   * orgs whose slug hashes to today's UTC day-of-week bucket. One org slice
   * per day keeps the fan-out small (1/7th of the fleet per tick).
   */
  async fanOutTrendingIssues(): Promise<void> {
    if (!isAutomationEnabled()) {
      this.logger.info('automation disabled; skipping trending issues cron')
      return
    }

    const now = new Date()
    const todayBucket = now.getUTCDay()
    await this.fanOutSlice(
      'trending_issues',
      (slug) => bucketForSlug(slug, 7) === todayBucket,
      now,
    )
  }

  /**
   * The topCommunityIssuesDaily schedule's worker: dispatches
   * top_community_issues for orgs whose slug hashes to today's UTC
   * day-of-month bucket (mod 28). Spreads dispatches across a rolling 28-day
   * window.
   */
  async fanOutTopIssues(): Promise<void> {
    if (!isAutomationEnabled()) {
      this.logger.info(
        'automation disabled; skipping top community issues cron',
      )
      return
    }

    const now = new Date()
    const todayBucket = topIssuesBucketForDate(now)
    await this.fanOutSlice(
      'top_community_issues',
      (slug) => bucketForSlug(slug, 28) === todayBucket,
      now,
    )
  }

  // Sends one communityIssueDispatch job per org in today's slice; the key
  // pins each to its org, type and UTC day.
  private async fanOutSlice(
    experimentType: CommunityIssueExperimentType,
    inBucket: (slug: string) => boolean,
    now: Date,
  ): Promise<void> {
    const offices = await this.client.electedOffice.findMany({
      where: { onboardingCompletedAt: { not: null } },
      select: { organizationSlug: true },
      orderBy: { organizationSlug: 'asc' },
    })

    const slice = offices.filter((o) => inBucket(o.organizationSlug))

    if (slice.length > DISPATCH_CAP_PER_TICK) {
      this.logger.warn(
        {
          experimentType,
          sliceSize: slice.length,
          cap: DISPATCH_CAP_PER_TICK,
          date: now.toISOString(),
        },
        'community-issue cron slice exceeds per-tick dispatch cap — truncating',
      )
    }

    const day = now.toISOString().slice(0, 10)
    await this.jobs.sendMany(
      'communityIssueDispatch',
      slice.slice(0, DISPATCH_CAP_PER_TICK).map(({ organizationSlug }) => ({
        data: { organizationSlug, experimentType },
        key: `${organizationSlug}:${experimentType}:${day}`,
      })),
    )
  }

  // The communityIssueDispatch job's worker: the cron path for one org, so
  // the activity gate applies.
  async dispatchScheduled(
    job: JobRun<{
      organizationSlug: string
      experimentType: CommunityIssueExperimentType
    }>,
  ): Promise<void> {
    const { organizationSlug, experimentType } = job.data
    const ctx = await this.resolveContext(organizationSlug)
    if (!ctx) return
    await this.dispatchTypeForOrg(organizationSlug, experimentType, ctx, {
      skipActivityGate: false,
    })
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

    if (!eo?.user?.clerkId) {
      this.logger.warn(
        { organizationSlug },
        'community-issue dispatch: no elected office or user clerkId for org',
      )
      return null
    }

    const serveCtx = organization
      ? await this.organizations.resolveServeContext(organization)
      : null

    if (!serveCtx?.state || !serveCtx.positionName) {
      this.logger.warn(
        { organizationSlug },
        'community-issue dispatch: missing serve context (state or positionName)',
      )
      return null
    }

    const districtDescriptor = serveCtx.l2DistrictName
      ? `${serveCtx.l2DistrictName}, ${serveCtx.state}`
      : `${serveCtx.positionName}, ${serveCtx.state}`

    return {
      userId: eo.user.id,
      clerkUserId: eo.user.clerkId,
      state: serveCtx.state,
      positionName: serveCtx.positionName,
      districtDescriptor,
      districtId: serveCtx.districtId,
      positionId: organization?.positionId,
      l2DistrictType: serveCtx.l2DistrictType,
      l2DistrictName: serveCtx.l2DistrictName,
      lastVisitedMs: eo.user.metaData?.lastVisited,
    }
  }
}
