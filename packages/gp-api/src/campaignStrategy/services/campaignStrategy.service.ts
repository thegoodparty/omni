import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common'
import {
  Campaign,
  CampaignStrategy,
  ExperimentRun,
  ExperimentRunStatus,
  type Prisma,
} from '../../generated/prisma'
import { format, isBefore, isEqual, subMinutes } from 'date-fns'
import { z } from 'zod'
import { CampaignWith } from '@/campaigns/campaigns.types'
import { runsOnGpApi } from '@/agents/agents.registry'
import { AgentsService } from '@/agents/agents.service'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import {
  isPrismaError,
  isUniqueConstraintError,
} from 'src/prisma/util/prismaErrors.util'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { AgentJobContracts } from '@/generated/agent-job-contracts'
import {
  parseOpportunitiesChallengesArtifact,
  parseOpponentsArtifact,
  StrategicLandscapeResponse,
  StrategicLandscapeResult,
} from '../schemas/strategicLandscape.schema'
import {
  RaceContextNotFoundError,
  RaceContextService,
} from './raceContext.service'
import { StrategicLandscapeParamsService } from './strategicLandscapeParams.service'
import { StrategicLandscapePersister } from './strategicLandscape.persister'
import {
  type SectionRun,
  candidateCountIn,
  sectionRunIsInFlight,
  sectionRunFrom,
} from './sectionRun'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { CampaignTrackerTasksService } from '@/campaigns/campaignTracker/services/campaignTrackerTasks.service'
import {
  CampaignStoryStateService,
  fingerprintStory,
} from '@/campaignStory/services/campaignStoryState.service'
import { isTestCampaign, isTestUser } from '@/users/util/users.util'
import { isDateTodayOrFuture } from 'src/shared/util/date.util'
import { isJsonObject, snakeToCamelKeys } from '@/shared/util/objects.util'

const OPPOSITION = 'opposition_research'
const OPPORTUNITIES = 'opportunities_and_challenges'

const EMPTY_STRATEGIC_LANDSCAPE: StrategicLandscapeResult = {
  opportunities: [],
  challenges: [],
  opponents: [],
}

// The race a PMF Engine run generated for, from its own dispatch params. Zod
// parsed because the params column is untyped Json at runtime.
const raceIdOf = (params: unknown): string | null => {
  const parsed = z
    .object({ race_id: z.string().nullable().optional() })
    .safeParse(params)
  return parsed.success ? (parsed.data.race_id ?? null) : null
}

// A run that's COMPLETED but whose section never persisted past this window is
// treated as stuck and re-dispatched on the next call (the persist step
// silently dropped it, e.g. a double DB fault). Within the window it still
// reads as in-flight so a poll between a run being marked COMPLETED and its
// rows landing can't trigger a spurious re-dispatch.
const PERSIST_GRACE_MINUTES = 5
const SECTION_DISPATCH_LEASE_MINUTES = 5

// Max dispatches per section over a plan's lifetime. A failed or stuck section
// is re-dispatched when the endpoint is called again, so a user who hit a
// transient error can just retry. The cap stops a deterministic failure — or a
// client/attacker hammering the endpoint — from spawning unbounded Fargate
// runs. Enforced with an atomic conditional increment, so even a concurrent
// burst can claim at most this many slots. Deliberately NOT reset on a race
// change (it bounds lifetime spend per campaign, not per race), so the cap is
// sized to leave headroom for a few office changes.
const MAX_SECTION_ATTEMPTS = 10

// Per-section disposition that drives the endpoint status. 'redispatch' is the
// only state that starts a new run; the others are read off existing state.
// 'dead' = attempt cap reached (terminal failed). 'stalled' = a dispatch was
// attempted this call but its SQS send failed (the next call retries).
type SectionState = 'persisted' | 'inflight' | 'redispatch' | 'dead' | 'stalled'

// Both CAP experiments share one input contract.
type StrategicLandscapeParams =
  AgentJobContracts['opposition_research']['Input']

// What alignPlanWithStory tells the caller. `lostClaim` means another request
// won the one-shot story claim and is dispatching for this plan, so this
// caller must stand down rather than dispatch a second time.
type StoryAlignment = {
  plan: CampaignStrategy
  lostClaim: boolean
}

type RosterAlignment = StoryAlignment & { claimedAt?: Date }

const hasDispatchClaim = (claimedAt: Date | null): boolean =>
  !!claimedAt &&
  !isBefore(claimedAt, subMinutes(new Date(), SECTION_DISPATCH_LEASE_MINUTES))

type DispatchBase = {
  organizationSlug: string
  clerkUserId: string
  params: StrategicLandscapeParams
}

// Which engine ran a section, carried from the caller that knows rather than
// re-read from the switch: a section dispatched to one engine can finish after
// a deploy flips `AGENTS_ON_GP_API`.
type SectionEngine = 'gp-api' | 'cap'

type SectionWrite = {
  section: 'opposition' | 'opportunities'
  engine: SectionEngine
  runId: string
  raceId: string | null
  artifact: unknown
  durationSeconds: number | null
  costUsd: number | null
  candidateCount?: number | null
}

type NowPersisted = {
  section: 'opposition' | 'opportunities'
  engine: SectionEngine
  runId: string
  durationSeconds: number | null
  costUsd: number | null
}

// Defensive Zod parse over Campaign.details — the column is Prisma JSON,
// so we can't trust the shadow type at runtime. Only the keys we read here
// are declared; everything else passes through silently. raceId is the
// BallotReady race hash that the election database keys on.
//
// Every field is independently fault-tolerant (`.catch(null)`): a single
// off-shape value anywhere in details must never fail the whole parse,
// because a failed parse makes raceId look empty even when it's a
// perfectly valid string — surfacing as a bogus "no raceId" 400 on both
// strategy endpoints. That bit us twice: first with explicit `null`
// values (hence `.nullable()` everywhere), then with
// `officeTermLength: "4 years"` — the campaign-details editor writes a
// string per the PrismaJson.CampaignDetails contract, while this schema
// wrongly said number.
const lenientString = z.string().nullable().optional().catch(null)
const CampaignDetailsSchema = z
  .object({
    party: lenientString,
    otherParty: lenientString,
    raceId: lenientString,
    zip: lenientString,
    city: lenientString,
    state: lenientString,
    electionDate: lenientString,
    primaryElectionDate: lenientString,
    officeTermLength: lenientString,
  })
  .partial()

const resolveRaceId = (details: Campaign['details']): string => {
  const parsed = CampaignDetailsSchema.safeParse(details)
  const raceId = parsed.success ? (parsed.data.raceId ?? '').trim() : ''
  if (raceId.length === 0) {
    throw new BadRequestException(
      'Campaign has no raceId — finish onboarding before generating a strategy.',
    )
  }
  return raceId
}

// A returning candidate's campaign row keeps last cycle's electionDate until
// they update their race. Generating against it would research a finished
// race and date the tracker's outreach off a past election, so generation is
// refused when every stored date has passed. An upcoming primary keeps the
// campaign live even with a stale general (the tracker's resolveElectionDate
// falls back to it the same way). Missing dates are left to the callers' own
// checks — only dates we can prove have passed are refused here.
const ELECTION_PASSED_MESSAGE =
  'Your election date has passed. Update your campaign details before generating a plan.'

const electionHasPassed = (details: Campaign['details']): boolean => {
  const parsed = CampaignDetailsSchema.safeParse(details)
  if (!parsed.success) return false
  const dates = [parsed.data.electionDate, parsed.data.primaryElectionDate]
    .map((date) => (date ?? '').trim())
    .filter((date) => date.length > 0)
  return dates.length > 0 && dates.every((date) => !isDateTodayOrFuture(date))
}

@Injectable()
export class CampaignStrategyService extends createPrismaBase(
  MODELS.CampaignStrategy,
) {
  constructor(
    private readonly params: StrategicLandscapeParamsService,
    private readonly experimentRuns: ExperimentRunsService,
    private readonly persister: StrategicLandscapePersister,
    private readonly s3: S3Service,
    private readonly analytics: AnalyticsService,
    private readonly campaignTrackerTasks: CampaignTrackerTasksService,
    private readonly storyState: CampaignStoryStateService,
    private readonly raceContext: RaceContextService,
    private readonly agents: AgentsService,
  ) {
    super()
  }

  private async resolveCampaignUserId(
    campaignId: number,
  ): Promise<number | null> {
    const campaign = await this.client.campaign.findUnique({
      where: { id: campaignId },
      select: { userId: true },
    })
    return campaign?.userId ?? null
  }

  async existsForCampaign(campaignId: number): Promise<boolean> {
    return (await this.model.count({ where: { campaignId } })) > 0
  }

  async getOrGenerateStrategicLandscape(
    campaign: CampaignWith<'user'>,
  ): Promise<StrategicLandscapeResponse> {
    if (!campaign.user) {
      throw new InternalServerErrorException(
        'Campaign has no associated user — check @UseCampaign include',
      )
    }

    if (isTestCampaign(campaign)) {
      return { status: 'ready', data: EMPTY_STRATEGIC_LANDSCAPE }
    }

    // Before the tracker rows below: they are one-shot, so rows dated off a
    // stale election would survive the race update that fixes the date.
    if (electionHasPassed(campaign.details)) {
      throw new BadRequestException(ELECTION_PASSED_MESSAGE)
    }

    // Materialize the tracker's static rows now, at generation start, so they
    // render immediately while the dynamic tasks generate in the background
    // (the initial CAP dispatch still fires from the plan-completion bootstrap).
    // Story-gated to the tracker cohort, best-effort, and idempotent.
    await this.ensureTrackerStaticTasks(campaign)

    // Resolve raceId synchronously so a 400 surfaces to this call rather than
    // a dispatch with no race.
    const brHashId = resolveRaceId(campaign.details)
    const aligned = await this.alignPlanWithRace(
      await this.upsertForCampaign(campaign.id, brHashId),
      brHashId,
    )
    if (!aligned || hasDispatchClaim(aligned.oppositionRegenerationClaimedAt)) {
      return { status: 'generating' }
    }

    const repaired = await this.persister.repairOpposition(aligned, () =>
      this.runFor(OPPOSITION, aligned.oppositionRunId),
    )
    if (hasDispatchClaim(repaired.oppositionRegenerationClaimedAt)) {
      return { status: 'generating' }
    }

    const story = await this.alignPlanWithStory(repaired)

    // Another request won the story claim and is dispatching for this plan
    // right now. Joining in would double the Fargate spend and burn two of the
    // ten lifetime attempt slots per section — a reset row, and an
    // never-generated one, both look exactly like a row that needs
    // dispatching, so nothing downstream can tell the difference. Report what
    // is true: it is generating.
    if (story.lostClaim) return { status: 'generating' }

    // Same stand-down for the roster claim.
    const { plan, lostClaim, claimedAt } = await this.alignPlanWithRoster(
      story.plan,
      brHashId,
    )
    if (lostClaim) return { status: 'generating' }

    const [opposition, opportunities] = await Promise.all([
      this.runFor(OPPOSITION, plan.oppositionRunId),
      this.runFor(OPPORTUNITIES, plan.opportunitiesRunId),
    ])

    // Ready only once BOTH sections are persisted (markers set in the same tx
    // as the rows). Gating on run status instead would race: a run can be
    // COMPLETED a beat before its rows land, yielding a hollow 'ready'.
    if (plan.oppositionPersistedAt && plan.opportunitiesPersistedAt) {
      // The bootstrap is the one step after the last persist that can fail
      // without failing the run, so a transient fault there would otherwise
      // leave a ready plan with no tracker. It claims trackerBootstrapped
      // atomically, so re-attempting is a no-op once it lands.
      //
      // Scoped to a recently persisted section on purpose. `tracker_bootstrapped`
      // was added `DEFAULT false` with no backfill, so an unscoped retry would
      // start a paid initial tracker generation for every plan that went ready
      // before that column existed, on its next page load. A plan whose section
      // persisted longer ago than the grace window never had a persist in this
      // request to have failed, so there is nothing here to recover.
      // Whichever section landed last is the one whose persist could have
      // failed to finish its side effects.
      const persistedAt = isBefore(
        plan.oppositionPersistedAt,
        plan.opportunitiesPersistedAt,
      )
        ? plan.opportunitiesPersistedAt
        : plan.oppositionPersistedAt
      if (
        !isBefore(persistedAt, subMinutes(new Date(), PERSIST_GRACE_MINUTES))
      ) {
        await this.bootstrapTrackerIfPlanComplete(plan.id, plan.campaignId)
      }
      return {
        status: 'ready',
        data: await this.readStrategicLandscape(plan.id),
      }
    }

    // A failed or stuck section is re-dispatched (subject to the attempt cap),
    // not reported terminally — so a transient error is recoverable by calling
    // the endpoint again.
    try {
      return await this.dispatchPending(
        campaign,
        plan,
        brHashId,
        {
          opposition: this.sectionState(opposition, plan.oppositionPersistedAt),
          opportunities: hasDispatchClaim(
            plan.opportunitiesRegenerationClaimedAt,
          )
            ? 'inflight'
            : this.sectionState(opportunities, plan.opportunitiesPersistedAt),
        },
        claimedAt,
      )
    } finally {
      if (claimedAt) {
        await this.releaseOppositionClaim(
          plan.id,
          claimedAt,
          plan.oppositionAttempts,
        )
      }
    }
  }

  // Dispatch port for the race-opponent flow: ensure opposition_research has
  // run (or is running) for this campaign so opponent NAMES get discovered —
  // without also dispatching the paid opportunities_and_challenges section that
  // getOrGenerateStrategicLandscape would. Reuses the plan's own dedup +
  // attempt-cap machinery (upsert/align, sectionState, attemptOpposition), so
  // discovery lives in exactly one place and the two paths can't drift.
  //
  // Degrades to 'unavailable' (logged, never thrown) when there's no race,
  // the election database is down, or the attempt cap / SQS send fails, so the
  // race-opponent collect path never 500s on a setup gap.
  async ensureOppositionResearch(campaign: CampaignWith<'user'>): Promise<{
    disposition: 'inflight' | 'persisted' | 'unavailable'
    oppositionRunId: string | null
  }> {
    const clerkUserId = campaign.user?.clerkId
    if (!clerkUserId)
      return { disposition: 'unavailable', oppositionRunId: null }

    const parsed = CampaignDetailsSchema.safeParse(campaign.details)
    const brHashId = parsed.success ? (parsed.data.raceId ?? '').trim() : ''
    if (brHashId.length === 0) {
      return { disposition: 'unavailable', oppositionRunId: null }
    }
    if (electionHasPassed(campaign.details)) {
      this.logger.info(
        { campaignId: campaign.id },
        'skipping opponent discovery: election date has passed',
      )
      return { disposition: 'unavailable', oppositionRunId: null }
    }

    const plan = await this.alignPlanWithRace(
      await this.upsertForCampaign(campaign.id, brHashId),
      brHashId,
    )
    if (!plan || hasDispatchClaim(plan.oppositionRegenerationClaimedAt)) {
      return { disposition: 'inflight', oppositionRunId: null }
    }

    const [opposition, opportunities] = await Promise.all([
      this.runFor(OPPOSITION, plan.oppositionRunId),
      this.runFor(OPPORTUNITIES, plan.opportunitiesRunId),
    ])
    const state = this.sectionState(opposition, plan.oppositionPersistedAt)
    if (state === 'persisted') {
      return { disposition: 'persisted', oppositionRunId: plan.oppositionRunId }
    }
    if (state === 'inflight') {
      return { disposition: 'inflight', oppositionRunId: plan.oppositionRunId }
    }

    // 'redispatch': build params (election database) then claim+dispatch opposition.
    let params: StrategicLandscapeParams
    try {
      params = await this.params.build(campaign, brHashId)
    } catch (error) {
      if (
        error instanceof RaceContextNotFoundError ||
        error instanceof BadGatewayException
      ) {
        this.logger.warn(
          { error, campaignId: campaign.id, raceId: brHashId },
          'election database unavailable while discovering opponents; reporting unavailable',
        )
        return { disposition: 'unavailable', oppositionRunId: null }
      }
      throw error
    }

    const freshStart =
      this.sectionState(opportunities, plan.opportunitiesPersistedAt) !==
      'inflight'
    const result = await this.attemptOpposition(
      campaign.userId,
      plan,
      { organizationSlug: campaign.organizationSlug, clerkUserId, params },
      freshStart,
    )
    if (result !== 'inflight') {
      // 'dead' = opposition attempt cap reached (often burned by prior
      // plan-endpoint retries; counters survive race changes). 'stalled' = the
      // SQS dispatch failed this call. Log so the otherwise-silent 'unavailable'
      // (which the race-opponent page renders as an empty state) is diagnosable.
      this.logger.warn(
        {
          campaignId: campaign.id,
          raceId: brHashId,
          result,
          oppositionAttempts: plan.oppositionAttempts,
        },
        result === 'dead'
          ? 'opposition attempt cap reached while discovering opponents; reporting unavailable'
          : 'opposition dispatch stalled (SQS) while discovering opponents; reporting unavailable',
      )
      return { disposition: 'unavailable', oppositionRunId: null }
    }
    // attemptOpposition swallows a transient fault on the run-id link and still
    // returns 'inflight'. An unlinked run is orphaned: onExperimentRunCompleted
    // looks the plan up by oppositionRunId and finds nothing, so opponents never
    // persist. Report 'unavailable' so collect() settles to idle instead of
    // returning a 'discovering' the page can never advance past.
    const linked = await this.findFirst({ where: { id: plan.id } })
    if (!linked?.oppositionRunId) {
      return { disposition: 'unavailable', oppositionRunId: null }
    }
    return {
      disposition: 'inflight',
      oppositionRunId: linked.oppositionRunId,
    }
  }

  // Queue-consumer hook: when one of the two CAP runs completes, load its
  // artifact and persist that section. Each section persists independently;
  // the endpoint reports 'ready' once both sections are persisted.
  async onExperimentRunCompleted(run: ExperimentRun): Promise<void> {
    if (run.status !== ExperimentRunStatus.COMPLETED) return
    if (
      run.experimentType !== OPPOSITION &&
      run.experimentType !== OPPORTUNITIES
    ) {
      return
    }

    // A COMPLETED CAP run with no artifact can never be persisted. Treat it as
    // a failure so the endpoint reports 'failed' instead of sitting 'ready'.
    if (!run.artifactBucket || !run.artifactKey) {
      await this.experimentRuns.markFailed(
        run.runId,
        'completed run has no artifact location',
      )
      throw new Error(`run ${run.runId} completed without an artifact location`)
    }

    const section =
      run.experimentType === OPPOSITION ? 'opposition' : 'opportunities'
    // A run no plan links to has nothing to persist. Reading its artifact first
    // would be an S3 read with nowhere to put the result.
    const plan = await this.planForSection(section, run.runId)
    if (!plan) return
    const alreadyPersisted =
      section === 'opposition'
        ? plan.oppositionPersistedAt
        : plan.opportunitiesPersistedAt
    if (alreadyPersisted) {
      await this.bootstrapTrackerIfPlanComplete(plan.id, plan.campaignId)
      return
    }

    // If loading, parsing, or persisting the artifact fails, the run was
    // marked COMPLETED upstream but its section never landed. Flip it to
    // FAILED so the endpoint reports 'failed' rather than a permanent
    // hollow 'ready'. Rethrow so the consumer logs it.
    try {
      const raw = await this.s3.getFile(run.artifactBucket, run.artifactKey)
      if (!raw) throw new Error('artifact is missing or empty')
      await this.persistSection(plan, {
        section,
        // This consumer only ever reads the PMF Engine's queue, so the engine
        // that ran it is known here rather than re-read from the switch.
        engine: 'cap',
        runId: run.runId,
        // The race this run generated for, from its own dispatch params — NOT
        // the plan's current stamp, which can change (race reset, or a legacy
        // null row being adopted) between here and the persist. The persister
        // compares against this value at write time.
        raceId: raceIdOf(run.params),
        artifact: JSON.parse(raw),
        candidateCount: candidateCountIn(run.params),
        durationSeconds: run.durationSeconds,
        costUsd: run.costUsd,
      })
    } catch (error) {
      await this.experimentRuns.markFailed(
        run.runId,
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
  }

  // gp-api's agent's onArtifact for the opposition section: the same write the
  // PMF Engine's result consumer makes, from the artifact the run submitted
  // rather than one in S3. A run no plan links to is a judge run, or one a race
  // change already orphaned; the run route hands the artifact back instead, so
  // there is nothing to persist.
  async onOppositionResearchArtifact(run: {
    runId: string
    raceId: string
    candidateCount: number
    artifact: unknown
  }): Promise<void> {
    const plan = await this.planForSection('opposition', run.runId)
    if (!plan) return
    // onArtifact runs before the run is stamped finished and can run again after
    // a crash, so a set marker means the rows are already written. The bootstrap
    // still has to run: this call is the only path that bootstraps, and it may
    // be the attempt after one whose write committed but whose side effects did
    // not. It is idempotent, so repeating it is a no-op.
    if (plan.oppositionPersistedAt) {
      await this.afterSectionPersisted(plan, {
        section: 'opposition',
        engine: 'gp-api',
        runId: run.runId,
        durationSeconds: null,
        costUsd: null,
      })
      return
    }

    await this.persistSection(plan, {
      section: 'opposition',
      engine: 'gp-api',
      runId: run.runId,
      raceId: run.raceId,
      artifact: run.artifact,
      candidateCount: run.candidateCount,
      // gp-api's agents store tokens and no price, and onArtifact runs before
      // the run is stamped finished.
      durationSeconds: null,
      costUsd: null,
    })
  }

  // gp-api's agent's onArtifact for the opportunities section: the same write
  // the PMF Engine's result consumer makes, from the artifact the run submitted
  // rather than one in S3. A run no plan links to is a judge run, or one a race
  // change already orphaned; the run route hands the artifact back instead, so
  // there is nothing to persist.
  async onOpportunitiesArtifact(run: {
    runId: string
    raceId: string
    artifact: unknown
  }): Promise<void> {
    const plan = await this.planForSection('opportunities', run.runId)
    if (!plan) return
    // As onOppositionResearchArtifact: a set marker means the rows are already
    // written, but the bootstrap still has to run and is idempotent.
    if (plan.opportunitiesPersistedAt) {
      await this.afterSectionPersisted(plan, {
        section: 'opportunities',
        engine: 'gp-api',
        runId: run.runId,
        durationSeconds: null,
        costUsd: null,
      })
      return
    }

    await this.persistSection(plan, {
      section: 'opportunities',
      engine: 'gp-api',
      runId: run.runId,
      raceId: run.raceId,
      artifact: run.artifact,
      durationSeconds: null,
      costUsd: null,
    })
  }

  private planForSection(
    section: 'opposition' | 'opportunities',
    runId: string,
  ) {
    return this.findFirst({
      where:
        section === 'opposition'
          ? { oppositionRunId: runId }
          : { opportunitiesRunId: runId },
    })
  }

  // One section's write path for both engines: the rows the plan renders, the
  // Segment event, and the tracker bootstrap that waits on both sections, so
  // the two engines cannot drift. The caller wraps this in a try that marks the
  // run FAILED, so the reads after the write are caught here instead: once the
  // persister has committed the rows, a transient DB fault on an event's user
  // lookup or the bootstrap's reads must not report a section that landed as
  // failed, and must not fail the job into a retry that skips the bootstrap.
  private async persistSection(
    plan: CampaignStrategy,
    section: SectionWrite,
  ): Promise<void> {
    let persisted: boolean
    try {
      if (section.section === 'opposition') {
        persisted = await this.persister.persistOpponents(
          plan.id,
          section.raceId,
          parseOpponentsArtifact(section.artifact),
          section.runId,
          section.candidateCount ?? null,
        )
      } else {
        const { opportunities, challenges } =
          parseOpportunitiesChallengesArtifact(section.artifact)
        persisted = await this.persister.persistOpportunitiesAndChallenges(
          plan.id,
          section.raceId,
          opportunities,
          challenges,
          section.runId,
        )
      }
    } catch (err) {
      if (
        !isUniqueConstraintError(err) &&
        !(isPrismaError(err, 'P2010') && err.meta?.code === '23505') &&
        !(
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          err.code === '23505'
        )
      ) {
        throw err
      }
      this.logger.warn(
        {
          err,
          planId: plan.id,
          runId: section.runId,
          section: section.section,
        },
        'dropped section result rejected by the compatibility guard',
      )
      return
    }

    if (persisted) await this.afterSectionPersisted(plan, section)
  }

  // The side effects that follow a section's rows. Separated from the write so
  // the already-persisted path can still run the tracker bootstrap: the marker
  // is set by the write, so routing a retry through persistSection would return
  // before the bootstrap and leave a completed plan without its tracker.
  private async afterSectionPersisted(
    plan: CampaignStrategy,
    section: NowPersisted,
  ): Promise<void> {
    try {
      const userId = await this.resolveCampaignUserId(plan.campaignId)
      if (userId !== null) {
        void this.analytics
          .track(
            userId,
            section.section === 'opposition'
              ? EVENTS.CampaignPlanV2.OppositionResearchGenerationCompleted
              : EVENTS.CampaignPlanV2
                  .OpportunitiesChallengesGenerationCompleted,
            {
              campaignId: plan.campaignId,
              planId: plan.id,
              // The engine that actually ran it, so a funnel joining Started to
              // Completed does not split one run in two while the switch exists.
              // Read from the caller, not the switch: a section dispatched to
              // one engine can finish after a deploy flips the switch.
              generationEngine: section.engine,
              runId: section.runId,
              durationSeconds: section.durationSeconds,
              costUsd: section.costUsd,
              // Both engines only reach here for a section that completed.
              outcome: 'COMPLETED',
            },
          )
          .catch(() => undefined)
      }

      await this.bootstrapTrackerIfPlanComplete(plan.id, plan.campaignId)
    } catch (err) {
      // The rows are committed, so this must not surface as the section
      // failing. The poll endpoint re-attempts the bootstrap while the plan's
      // last section is inside PERSIST_GRACE_MINUTES, and the bootstrap claims
      // trackerBootstrapped atomically, so a transient fault here recovers on a
      // near-term poll rather than needing a job redelivery.
      this.logger.error(
        { err, planId: plan.id, runId: section.runId },
        'section persisted but its completion side effects failed',
      )
    }
  }

  // Materialize the tracker's static rows at plan-generation start so they
  // render immediately, rather than waiting for the plan-completion bootstrap
  // (which is CAP/SQS-driven and never fires locally). Best-effort so a
  // tracker hiccup can't fail plan generation. materializeStaticTasks is
  // idempotent and race-safe, so calling it on every poll is cheap and the
  // initial dynamic dispatch still happens once, from the bootstrap below.
  private async ensureTrackerStaticTasks(
    campaign: CampaignWith<'user'>,
  ): Promise<void> {
    await this.campaignTrackerTasks
      .materializeStaticTasks(campaign)
      .catch((err: unknown) =>
        this.logger.error(
          { err, campaignId: campaign.id },
          'tracker static-task materialization failed at plan start',
        ),
      )
  }

  // The plan is fully generated once both sections are persisted — that is the
  // trigger to bootstrap the campaign tracker (static rows + the initial CAP
  // generation). Fail-closed: a tracker hiccup must not throw back into the
  // result handler, or the SQS result would replay and re-persist the section.
  private async bootstrapTrackerIfPlanComplete(
    planId: number,
    campaignId: number,
  ): Promise<void> {
    const plan = await this.findFirst({ where: { id: planId } })
    if (
      !plan?.oppositionPersistedAt ||
      !plan.opportunitiesPersistedAt ||
      plan.trackerBootstrapped
    ) {
      return
    }

    const campaign = await this.client.campaign.findUnique({
      where: { id: campaignId },
      include: { user: true },
    })
    if (!campaign) return

    await this.campaignTrackerTasks
      .bootstrapForCampaign(campaign)
      .catch((err: unknown) =>
        this.logger.error(
          { err, campaignId },
          'campaign tracker bootstrap failed after plan completion',
        ),
      )
  }

  private runFor(
    section: typeof OPPOSITION | typeof OPPORTUNITIES,
    runId: string | null,
  ): Promise<SectionRun | null> {
    return this.sectionRunFor(section, runId)
  }

  // One section's run from whichever engine will run it, for a reader outside
  // this service (the race-opponent page's discovery status). The engine is the
  // switch's, not the caller's: a reader and the dispatcher must pick the same
  // table, or the reader sees no run and the page settles to idle mid-run.
  sectionRunFor(
    section: typeof OPPOSITION | typeof OPPORTUNITIES,
    runId: string | null,
  ): Promise<SectionRun | null> {
    return sectionRunFrom(this.client, this.s3, runsOnGpApi(section), runId)
  }

  // Classifies a section from its run + persistence marker. Only 'redispatch'
  // starts a new run (see SectionState).
  private sectionState(
    run: SectionRun | null,
    persistedAt: Date | null,
  ): SectionState {
    if (persistedAt) return 'persisted'
    if (run && sectionRunIsInFlight(run)) {
      return 'inflight'
    }
    // COMPLETED but unpersisted: in-flight until the grace window (waiting for
    // its rows to land), then treated as stuck and re-dispatched.
    if (
      run?.status === 'completed' &&
      !isBefore(run.updatedAt, subMinutes(new Date(), PERSIST_GRACE_MINUTES))
    ) {
      return 'inflight'
    }
    // null, FAILED, or stuck-COMPLETED -> (re)dispatch.
    return 'redispatch'
  }

  // Dispatches the sections that need it (subject to the attempt cap) and
  // resolves the endpoint status. 'ready' is handled by the caller; this only
  // returns 'generating' or 'failed'.
  private async dispatchPending(
    campaign: CampaignWith<'user'>,
    plan: CampaignStrategy,
    brHashId: string,
    states: { opposition: SectionState; opportunities: SectionState },
    rosterClaimedAt?: Date,
  ): Promise<StrategicLandscapeResponse> {
    const dispatchOpposition = states.opposition === 'redispatch'
    const dispatchOpportunities = states.opportunities === 'redispatch'
    if (!dispatchOpposition && !dispatchOpportunities) {
      return this.statusFrom(states.opposition, states.opportunities)
    }

    const clerkUserId = campaign.user?.clerkId
    if (!clerkUserId) {
      throw new BadRequestException(
        'User must be signed in to generate a strategy.',
      )
    }

    // Building params reads the election database. If the race isn't found or
    // the database is otherwise unavailable, there's nothing to dispatch —
    // report a terminal 'failed' so the client stops polling instead of
    // re-hammering the election database with a 500/502 on every poll.
    let params: StrategicLandscapeParams
    try {
      params = await this.params.build(campaign, brHashId)
    } catch (error) {
      if (
        error instanceof RaceContextNotFoundError ||
        error instanceof BadGatewayException
      ) {
        this.logger.warn(
          { error, campaignId: campaign.id, raceId: brHashId },
          'election database unavailable while building strategy params; reporting failed',
        )
        return { status: 'failed', reason: 'race_lookup_failed' }
      }
      throw error
    }
    const base = {
      organizationSlug: campaign.organizationSlug,
      clerkUserId,
      params,
    }

    // Stamp generationStartedAt only when kicking off work on an otherwise-idle
    // plan (nothing already in flight). A dispatch that joins an in-flight
    // generation keeps the original start, so trigger->ready duration is the
    // later persistedAt minus this. A retry of a failed/stuck section resets it.
    const freshStart =
      states.opposition !== 'inflight' && states.opportunities !== 'inflight'

    const opposition = dispatchOpposition
      ? await this.attemptOpposition(
          campaign.userId,
          plan,
          base,
          freshStart,
          rosterClaimedAt,
        )
      : states.opposition
    const opportunities = dispatchOpportunities
      ? await this.attemptOpportunities(campaign.userId, plan, base, freshStart)
      : states.opportunities

    return this.statusFrom(opposition, opportunities)
  }

  private async attemptOpposition(
    userId: number,
    plan: CampaignStrategy,
    base: DispatchBase,
    freshStart: boolean,
    rosterClaimedAt?: Date,
  ): Promise<SectionState> {
    if (plan.oppositionAttempts >= MAX_SECTION_ATTEMPTS) return 'dead'
    if (
      !rosterClaimedAt &&
      hasDispatchClaim(plan.oppositionRegenerationClaimedAt)
    ) {
      return 'inflight'
    }

    const claimedAt = new Date()
    const attempt = plan.oppositionAttempts + 1
    const scope = {
      id: plan.id,
      raceId: plan.raceId,
      storyFingerprint: plan.storyFingerprint,
      oppositionPersistedAt: null,
    }
    const claimed = await this.model.updateMany({
      where: {
        ...scope,
        oppositionRunId: plan.oppositionRunId,
        oppositionAttempts: plan.oppositionAttempts,
        oppositionDispatchRunId: plan.oppositionDispatchRunId,
        oppositionRegenerationClaimedAt:
          rosterClaimedAt ?? plan.oppositionRegenerationClaimedAt,
      },
      data: {
        oppositionRunId: null,
        oppositionAttempts: { increment: 1 },
        oppositionDispatchRunId: null,
        oppositionRegenerationClaimedAt: claimedAt,
      },
    })
    if (claimed.count === 0) return 'inflight'

    const where = {
      ...scope,
      oppositionRunId: null,
      oppositionAttempts: attempt,
      oppositionDispatchRunId: null,
      oppositionRegenerationClaimedAt: claimedAt,
    }
    const link = (runId: string) => ({
      oppositionRunId: runId,
      oppositionRegenerationClaimedAt: null,
      ...(freshStart ? { generationStartedAt: new Date() } : {}),
    })
    const onGpApi = runsOnGpApi(OPPOSITION)
    let runId: string | null | undefined
    try {
      if (onGpApi) {
        runId = await this.client.$transaction(async (tx) => {
          const owned = await tx.campaignStrategy.updateMany({
            where,
            data: { oppositionRegenerationClaimedAt: claimedAt },
          })
          if (owned.count === 0) return null
          const id = await this.tryDispatch(OPPOSITION, base, tx)
          if (!id) return undefined
          await tx.campaignStrategy.update({
            where: { id: plan.id },
            data: link(id),
          })
          return id
        })
      } else {
        // PMF drop: SQS and the plan link cannot commit together. Only the
        // current lease owner may link a run once the send returns.
        runId = await this.tryDispatch(OPPOSITION, base)
        if (runId) {
          const linked = await this.model.updateMany({
            where,
            data: link(runId),
          })
          if (linked.count === 0) return 'inflight'
        }
      }
    } catch (err) {
      this.logger.error(
        { err, planId: plan.id, runId },
        'failed to dispatch or link opposition run',
      )
      // If the send succeeded but the link failed, keep the lease until expiry.
      if (runId) return 'inflight'
    }
    if (runId === null) return 'inflight'
    if (!runId) {
      await this.releaseOppositionClaim(plan.id, claimedAt, attempt)
      return 'stalled'
    }

    if (freshStart) {
      void this.analytics
        .track(
          userId,
          EVENTS.CampaignPlanV2.OppositionResearchGenerationStarted,
          {
            campaignId: plan.campaignId,
            planId: plan.id,
            generationEngine: onGpApi ? 'gp-api' : 'cap',
            runId,
            attempt,
          },
        )
        .catch(() => undefined)
    }
    return 'inflight'
  }

  private async releaseOppositionClaim(
    planId: number,
    claimedAt: Date,
    attempt: number,
  ) {
    await this.model.updateMany({
      where: {
        id: planId,
        oppositionAttempts: attempt,
        oppositionDispatchRunId: null,
        oppositionRegenerationClaimedAt: claimedAt,
        oppositionRunId: null,
        oppositionPersistedAt: null,
      },
      data: { oppositionRegenerationClaimedAt: null },
    })
  }

  private async attemptOpportunities(
    userId: number,
    plan: CampaignStrategy,
    base: DispatchBase,
    freshStart: boolean,
  ): Promise<SectionState> {
    if (hasDispatchClaim(plan.opportunitiesRegenerationClaimedAt))
      return 'inflight'
    if (plan.opportunitiesAttempts >= MAX_SECTION_ATTEMPTS) return 'dead'

    const claimedAt = new Date()
    const attempt = plan.opportunitiesAttempts + 1
    const scope = {
      id: plan.id,
      raceId: plan.raceId,
      storyFingerprint: plan.storyFingerprint,
      opportunitiesPersistedAt: null,
    }
    const claimed = await this.model.updateMany({
      where: {
        ...scope,
        opportunitiesRunId: plan.opportunitiesRunId,
        opportunitiesAttempts: plan.opportunitiesAttempts,
        opportunitiesDispatchRunId: plan.opportunitiesDispatchRunId,
        opportunitiesRegenerationClaimedAt:
          plan.opportunitiesRegenerationClaimedAt,
      },
      data: {
        opportunitiesRunId: null,
        opportunitiesAttempts: { increment: 1 },
        opportunitiesDispatchRunId: null,
        opportunitiesRegenerationClaimedAt: claimedAt,
      },
    })
    if (claimed.count === 0) return 'inflight'

    const where = {
      ...scope,
      opportunitiesRunId: null,
      opportunitiesAttempts: attempt,
      opportunitiesDispatchRunId: null,
      opportunitiesRegenerationClaimedAt: claimedAt,
    }
    const link = (runId: string) => ({
      opportunitiesRunId: runId,
      opportunitiesRegenerationClaimedAt: null,
      ...(freshStart ? { generationStartedAt: new Date() } : {}),
    })
    const onGpApi = runsOnGpApi(OPPORTUNITIES)
    let runId: string | null | undefined
    try {
      if (onGpApi) {
        runId = await this.client.$transaction(async (tx) => {
          const owned = await tx.campaignStrategy.updateMany({
            where,
            data: { opportunitiesRegenerationClaimedAt: claimedAt },
          })
          if (owned.count === 0) return null
          const id = await this.tryDispatch(OPPORTUNITIES, base, tx)
          if (!id) return undefined
          await tx.campaignStrategy.update({
            where: { id: plan.id },
            data: link(id),
          })
          return id
        })
      } else {
        runId = await this.tryDispatch(OPPORTUNITIES, base)
        if (runId) {
          const linked = await this.model.updateMany({
            where,
            data: link(runId),
          })
          if (linked.count === 0) return 'inflight'
        }
      }
    } catch (err) {
      this.logger.error(
        { err, planId: plan.id, runId },
        'failed to dispatch or link opportunities run',
      )
      if (runId) return 'inflight'
    }
    if (runId === null) return 'inflight'
    if (!runId) {
      await this.model.updateMany({
        where,
        data: { opportunitiesRegenerationClaimedAt: null },
      })
      return 'stalled'
    }

    if (freshStart) {
      void this.analytics
        .track(
          userId,
          EVENTS.CampaignPlanV2.OpportunitiesChallengesGenerationStarted,
          {
            campaignId: plan.campaignId,
            planId: plan.id,
            generationEngine: onGpApi ? 'gp-api' : 'cap',
            runId,
            attempt,
          },
        )
        .catch(() => undefined)
    }
    return 'inflight'
  }

  // Map the two post-dispatch section states to an endpoint status. A 'dead'
  // section (cap reached) means the plan can never complete, so it wins ->
  // failed. A 'stalled' section (SQS send failed this call) also reports
  // failed but is retryable next call; 'inflight' wins while nothing is dead.
  private statusFrom(
    opposition: SectionState,
    opportunities: SectionState,
  ): StrategicLandscapeResponse {
    if (opposition === 'dead' || opportunities === 'dead') {
      return { status: 'failed', reason: 'attempts_exhausted' }
    }
    if (opposition === 'inflight' || opportunities === 'inflight') {
      return { status: 'generating' }
    }
    // Neither dead nor inflight and not both persisted (the caller already
    // returns 'ready' for that): the only state left is 'stalled', so this is
    // always an SQS-dispatch failure, never a generic catch-all.
    return { status: 'failed', reason: 'queue_failed' }
  }

  // A dispatch failure (no queue, or an SQS send error -> BadGateway) yields no
  // runId. Swallow it so the call reports 'stalled'/'failed' instead of a 502.
  // The FAILED row dispatchRun left behind stays unlinked: it's a monitoring
  // breadcrumb of the SQS failure, the RUNNING-only stale sweep ignores it, and
  // the section re-dispatches on the next call (a slot was already spent, so
  // it's bounded by MAX_SECTION_ATTEMPTS). We don't touch dispatchRun's throw
  // contract here because it's shared (meetings/TCR/admin).
  private async tryDispatch(
    type: typeof OPPOSITION | typeof OPPORTUNITIES,
    base: DispatchBase,
    tx?: Prisma.TransactionClient,
  ): Promise<string | undefined> {
    try {
      if (tx || runsOnGpApi(type)) {
        const organization = await (tx ?? this.client).organization.findUnique({
          where: { slug: base.organizationSlug },
          select: {
            owner: { select: { email: true } },
            testModeCreatedAt: true,
          },
        })
        // The PMF Engine's dispatchRun makes the same check, and `run` does
        // not: a synthetic org must not spend a paid run on either engine.
        if (
          isTestUser({ email: organization?.owner.email ?? '' }) ||
          organization?.testModeCreatedAt
        ) {
          return undefined
        }
        // The params are the manifest's snake_case; a gp-api agent names the
        // same fields in camelCase and owns its run through organizationSlug.
        const input = snakeToCamelKeys(base.params)
        if (!isJsonObject(input)) return undefined
        const agentInput = {
          ...input,
          organizationSlug: base.organizationSlug,
          // The PMF Engine's runner stated the date in its system prompt; here
          // it is an input field, because the runway to the election is read
          // off it. Only this agent takes one.
          ...(type === OPPORTUNITIES
            ? { today: format(new Date(), 'yyyy-MM-dd') }
            : {}),
        }
        const run = tx
          ? await this.agents.run(type, agentInput, { tx })
          : await this.agents.run(type, agentInput)
        return run.runId
      }
      const run = await this.experimentRuns.dispatchRun({ type, ...base })
      return run?.runId
    } catch (error) {
      if (tx) throw error
      // A gp-api dispatch runs the agent's own Zod input parse and an org
      // lookup, neither of which existed on the PMF Engine's path. A schema
      // mismatch here fails identically on every attempt, so a retry only
      // spends the attempt cap; log it either way, or a permanent failure reads
      // as a transient queue fault.
      this.logger.error(
        { error, type, organizationSlug: base.organizationSlug },
        'failed to dispatch a campaign strategy section run',
      )
      return undefined
    }
  }

  private async upsertForCampaign(
    campaignId: number,
    raceId: string,
  ): Promise<CampaignStrategy> {
    // Prisma's `upsert` is not transactional in Postgres — it issues a
    // SELECT followed by an INSERT-or-UPDATE. Two requests landing in the
    // same race window (e.g. the two pre-warm POSTs fired back-to-back
    // from OnboardingFlow) both see "no row", both try INSERT, and the
    // second trips the @@unique([campaign_id]) constraint with P2002.
    // The PrismaExceptionFilter then surfaces that as a 409 to the
    // client. The row exists by the time we see P2002, so re-fetch it.
    try {
      return await this.client.campaignStrategy.upsert({
        where: { campaignId },
        create: { campaignId, raceId },
        update: {},
      })
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error
      return this.client.campaignStrategy.findUniqueOrThrow({
        where: { campaignId },
      })
    }
  }

  // Brings a plan row in line with the campaign's current race before any
  // cached content is served. Three cases:
  //   match    → no-op.
  //   null     → legacy row from before the stamp existed; adopt the current
  //              race without resetting (the backfill blessed its content).
  //   mismatch → the office changed since generation. Every cached artifact
  //              (CAP runs, persisted sections) belongs to the previous
  //              race, so wipe generated content in place and let the
  //              caller regenerate. The row itself survives so the dashboard
  //              gate (hasCampaignStrategy / the exists endpoint) stays open
  //              and the user sees skeletons instead of a vanished plan.
  //              Attempt counters deliberately survive — they bound lifetime
  //              Fargate spend per campaign, not per race. Clearing the run
  //              ids orphans any in-flight run for the old race:
  //              onExperimentRunCompleted looks the plan up by run id and
  //              finds nothing.
  private async alignPlanWithRace(
    plan: CampaignStrategy,
    raceId: string,
  ): Promise<CampaignStrategy | null> {
    if (plan.raceId === raceId) return plan

    const previousRaceId = plan.raceId

    // The claim goes FIRST: when it matches, it takes the plan row's lock
    // before touching children, and a persist transaction claims the same
    // row as its first statement, so winners serialize. When it matches
    // zero rows no lock is taken — correctness there rests on the
    // optimistic check itself: the loser does nothing and re-reads the
    // winner's result. Without the guard, two concurrent requests that
    // both read the old race would each `push` it, appending the same old
    // race twice and doubling the analytics count.
    const won = await this.client.$transaction(async (tx) => {
      const [current] = await tx.$queryRaw<{ raceId: string | null }[]>`
        SELECT btrim("details" ->> 'raceId') AS "raceId"
        FROM "campaign" WHERE "id" = ${plan.campaignId} FOR SHARE
      `
      if (current?.raceId !== raceId) return false
      if (previousRaceId === null) {
        await tx.campaignStrategy.updateMany({
          where: { id: plan.id, raceId: null },
          data: { raceId },
        })
        return false
      }
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      const { count } = await tx.campaignStrategy.updateMany({
        where: { id: plan.id, raceId: previousRaceId },
        data: {
          raceId,
          previousRaceIds: { push: previousRaceId },
          oppositionRunId: null,
          opportunitiesRunId: null,
          oppositionPersistedAt: null,
          oppositionCandidateCount: null,
          oppositionProvenancePersistedAt: null,
          oppositionRegenerationClaimedAt: null,
          oppositionDispatchRunId: null,
          opportunitiesRegenerationClaimedAt: null,
          opportunitiesDispatchRunId: null,
          opportunitiesPersistedAt: null,
          generationStartedAt: null,
          // The tracker's tasks are built from the plan, which is built from
          // the race, so a race change makes them stale too. Releasing the
          // one-shot bootstrap claim lets the completion handler dispatch a
          // fresh task generation once both sections persist if the current
          // week is not already covered.
          trackerBootstrapped: false,
        },
      })
      if (count === 0) return false
      await tx.campaignStrategyOpportunity.deleteMany({
        where: { campaignStrategyId: plan.id },
      })
      await tx.campaignStrategyChallenge.deleteMany({
        where: { campaignStrategyId: plan.id },
      })
      await tx.$executeRaw`SET LOCAL app.allow_manual_opponent_delete = 'on'`
      await tx.campaignStrategyOpponent.deleteMany({
        where: { campaignStrategyId: plan.id, generated: true },
      })
      return true
    })

    const updated = await this.model.findUniqueOrThrow({
      where: { id: plan.id },
    })
    if (updated.raceId !== raceId) return null
    if (!won || previousRaceId === null) return updated

    const userId = await this.resolveCampaignUserId(plan.campaignId)
    if (userId !== null) {
      void this.analytics
        .track(userId, EVENTS.CampaignPlanV2.StrategyRaceChanged, {
          campaignId: plan.campaignId,
          planId: plan.id,
          previousRaceId,
          newRaceId: raceId,
          raceChangeCount: updated.previousRaceIds.length,
        })
        .catch(() => undefined)
    }

    return updated
  }

  // Bring the plan in line with the CURRENT campaign story. The story is
  // optional, so a plan can be generated without one; when the candidate later
  // finishes their story that plan is stale in a way the raceId comparison
  // can't see. Same shape as alignPlanWithRace: wipe the content in place and
  // let the caller's dispatchPending regenerate it, so the row survives and the
  // user sees skeletons rather than a vanished plan.
  //
  // `storyFingerprint` doubles as the claim, as a compare-and-swap rather than
  // a one-way flag: every write below is conditional on the row still holding
  // the fingerprint this call read. The plan endpoint is polled, so without
  // that two concurrent polls would each reset and double-dispatch. Attempt
  // counters deliberately survive — they bound lifetime Fargate spend per
  // campaign.
  private async alignPlanWithStory(
    plan: CampaignStrategy,
  ): Promise<StoryAlignment> {
    const story = await this.storyState.read(plan.campaignId)
    if (!story.complete) return { plan, lostClaim: false }

    const fingerprint = fingerprintStory(story)
    // Already generated from exactly this story. The common case by far, and
    // the reason regeneration can be driven off every story write without
    // paying for one: the story page saves each field separately, so a single
    // edit arrives as several writes that hash the same once it settles.
    if (plan.storyFingerprint === fingerprint) {
      return { plan, lostClaim: false }
    }

    // A plan generated from a story before fingerprints existed. Its content
    // already reflects that story, so adopt the current hash instead of
    // paying to regenerate what we already have — otherwise this column's
    // arrival would bill a regeneration for every campaign with a finished
    // story at once. Only for legacy rows: a plan generated WITHOUT a story
    // has the flag false and falls through to regenerate, which is the whole
    // point of it.
    if (plan.storyFingerprint === null && plan.generatedWithStory) {
      const { count } = await this.model.updateMany({
        where: { id: plan.id, storyFingerprint: null },
        data: { storyFingerprint: fingerprint },
      })
      // The loser yields, like every other claim here. Adoption dispatches
      // nothing itself, which is what made `false` look right, but the caller
      // dispatches whatever the sections still need — so on a legacy plan
      // holding a stuck or failed section, winner and loser would both reach
      // attemptOpposition/attemptOpportunities and each burn a slot.
      return {
        plan:
          count === 0
            ? await this.model.findUniqueOrThrow({ where: { id: plan.id } })
            : { ...plan, storyFingerprint: fingerprint },
        lostClaim: count === 0,
      }
    }

    // The two sections carry their own runId and persistedAt, so the state
    // that matters here is per-section, not per-plan: a section holding a
    // runId with no stamp has a generation on the wire whose output is still
    // coming. Reading it per-plan produced two bugs in a row — first ignoring
    // in-flight runs altogether, then catching only the case where BOTH
    // sections were unpersisted and missing the partial one (opposition
    // persisted, opportunities still running).
    const anyInFlightUnpersisted =
      (!!plan.oppositionRunId && !plan.oppositionPersistedAt) ||
      (!!plan.opportunitiesRunId && !plan.opportunitiesPersistedAt) ||
      hasDispatchClaim(plan.opportunitiesRegenerationClaimedAt)

    // Any section still on the wire means stand aside without taking the
    // claim, because neither other branch is safe. The wipe nulls both runIds
    // and onExperimentRunCompleted looks the plan up by them, so a live
    // Fargate run finishes into a plan that no longer references it and its
    // output is silently dropped. Stamping the claim instead would mark a plan
    // story-aware whose in-flight params predate the story, and since the flag
    // IS the one-shot claim, nothing would ever regenerate it.
    //
    // Standing aside loses nothing: the run persists, and the next read sees
    // every section stamped with the claim still open and takes the reset path
    // below. Attempt slots are spent at dispatch either way; this only decides
    // whether the output is kept.
    //
    // Known cost: an outstanding run that is dead or stuck rather than live is
    // indistinguishable from here, so the caller re-dispatches it below with
    // story-bearing params and the regeneration on the next read is then
    // redundant (two of the ten slots per section). Telling the two apart
    // needs the run rows, which this method does not have — the caller loads
    // them after it returns. A terminally dead section holds the claim open
    // for good, which is moot: such a plan reports failed and never completes.
    if (anyInFlightUnpersisted) {
      return { plan, lostClaim: false }
    }

    // Past that guard no section holds an unstamped run, so "nothing
    // persisted" here also means nothing dispatched.
    const nothingPersisted =
      !plan.oppositionPersistedAt && !plan.opportunitiesPersistedAt

    // First visit, nothing dispatched: just take the claim. The dispatch that
    // follows picks the story up as params, which is the whole point.
    if (nothingPersisted) {
      const { count } = await this.model.updateMany({
        where: {
          id: plan.id,
          raceId: plan.raceId,
          storyFingerprint: plan.storyFingerprint,
          oppositionRunId: plan.oppositionRunId,
          opportunitiesRunId: plan.opportunitiesRunId,
          oppositionRegenerationClaimedAt: plan.oppositionRegenerationClaimedAt,
          opportunitiesRegenerationClaimedAt:
            plan.opportunitiesRegenerationClaimedAt,
        },
        data: { storyFingerprint: fingerprint, generatedWithStory: true },
      })
      // The loser yields here too. No content was wiped, but that is not what
      // is contended: the winner is about to dispatch, and a loser that falls
      // through dispatches a second pair of runs for the same first
      // generation, spending two of the ten lifetime slots per section
      // instead of one.
      return {
        plan:
          count === 0
            ? await this.model.findUniqueOrThrow({ where: { id: plan.id } })
            : { ...plan, storyFingerprint: fingerprint },
        lostClaim: count === 0,
      }
    }

    let claimed = false
    await this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      const { count } = await tx.campaignStrategy.updateMany({
        where: {
          id: plan.id,
          raceId: plan.raceId,
          storyFingerprint: plan.storyFingerprint,
          oppositionRunId: plan.oppositionRunId,
          opportunitiesRunId: plan.opportunitiesRunId,
          oppositionPersistedAt: plan.oppositionPersistedAt,
          opportunitiesPersistedAt: plan.opportunitiesPersistedAt,
          oppositionRegenerationClaimedAt: plan.oppositionRegenerationClaimedAt,
          opportunitiesRegenerationClaimedAt:
            plan.opportunitiesRegenerationClaimedAt,
        },
        data: {
          storyFingerprint: fingerprint,
          generatedWithStory: true,
          oppositionRunId: null,
          opportunitiesRunId: null,
          oppositionPersistedAt: null,
          oppositionCandidateCount: null,
          oppositionProvenancePersistedAt: null,
          oppositionRegenerationClaimedAt: null,
          oppositionDispatchRunId: null,
          opportunitiesRegenerationClaimedAt: null,
          opportunitiesDispatchRunId: null,
          opportunitiesPersistedAt: null,
          generationStartedAt: null,
          // Release the tracker's one-shot bootstrap claim so the completion
          // handler can dispatch once both sections persist if the current
          // week is not already covered.
          trackerBootstrapped: false,
        },
      })
      if (count === 0) return
      claimed = true
      await tx.campaignStrategyOpportunity.deleteMany({
        where: { campaignStrategyId: plan.id },
      })
      await tx.campaignStrategyChallenge.deleteMany({
        where: { campaignStrategyId: plan.id },
      })
      await tx.campaignStrategyOpponent.deleteMany({
        where: { campaignStrategyId: plan.id, generated: true },
      })
    })

    return {
      plan: await this.model.findUniqueOrThrow({ where: { id: plan.id } }),
      lostClaim: !claimed,
    }
  }

  // A race's roster often fills in after its plan was researched, and nothing
  // else re-runs a persisted section, so opposition research run against a
  // thin roster would leave out most of the field for good. Same shape as
  // alignPlanWithRace: when the run saw fewer candidates than the race has
  // now, wipe the section in place and let dispatchPending regenerate it.
  // Opportunities are left alone: that experiment is told not to build on the
  // roster.
  //
  // trackerBootstrapped is kept: the race and story are unchanged, and the
  // weekly tracker run reads the rebuilt plan, without a second paid run here.
  private async alignPlanWithRoster(
    plan: CampaignStrategy,
    raceId: string,
  ): Promise<RosterAlignment> {
    if (hasDispatchClaim(plan.oppositionRegenerationClaimedAt)) {
      return { plan, lostClaim: true }
    }
    const seen = plan.oppositionCandidateCount
    if (
      seen === null ||
      !plan.oppositionPersistedAt ||
      !plan.oppositionProvenancePersistedAt ||
      !isEqual(plan.oppositionProvenancePersistedAt, plan.oppositionPersistedAt)
    ) {
      return { plan, lostClaim: false }
    }

    let rosterSize: number
    try {
      rosterSize = (await this.raceContext.getStrategyContext(raceId))
        .candidate_count
    } catch (err) {
      this.logger.warn(
        { err, planId: plan.id, raceId },
        'election data unavailable; serving the plan without a roster check',
      )
      return { plan, lostClaim: false }
    }
    if (rosterSize <= seen) return { plan, lostClaim: false }

    // The candidate didn't cause this rebuild, so refund the attempt slot
    // dispatchPending is about to claim.
    const claimedAt = new Date()
    const claimed = await this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      const { count } = await tx.campaignStrategy.updateMany({
        where: {
          id: plan.id,
          raceId: plan.raceId,
          storyFingerprint: plan.storyFingerprint,
          oppositionRunId: plan.oppositionRunId,
          oppositionPersistedAt: plan.oppositionPersistedAt,
          oppositionCandidateCount: seen,
          oppositionProvenancePersistedAt: plan.oppositionProvenancePersistedAt,
          oppositionRegenerationClaimedAt: plan.oppositionRegenerationClaimedAt,
          oppositionAttempts: plan.oppositionAttempts,
          oppositionDispatchRunId: plan.oppositionDispatchRunId,
        },
        data: {
          oppositionRunId: null,
          oppositionDispatchRunId: null,
          oppositionPersistedAt: null,
          oppositionProvenancePersistedAt: null,
          oppositionRegenerationClaimedAt: claimedAt,
          oppositionAttempts: Math.max(plan.oppositionAttempts - 1, 0),
        },
      })
      if (count === 0) return false
      await tx.campaignStrategyOpponent.deleteMany({
        where: { campaignStrategyId: plan.id, generated: true },
      })
      return true
    })

    if (claimed) {
      this.logger.info(
        { campaignId: plan.campaignId, planId: plan.id, rosterSize, seen },
        'race roster grew since opposition research ran; regenerating it',
      )
    }
    return {
      plan: await this.model.findUniqueOrThrow({ where: { id: plan.id } }),
      lostClaim: !claimed,
      ...(claimed ? { claimedAt } : {}),
    }
  }

  // Eager regeneration for the campaign-story write paths, so a candidate who
  // finishes their story in the chat does not have to open the plan tab for it
  // to take effect. Only acts on a plan that already exists: generation is
  // otherwise user-triggered, and dispatching here would bill a candidate who
  // never asked for a plan.
  //
  // Non-throwing by contract — a story save must not fail because a
  // regeneration could not be dispatched. If the dispatch does fail after the
  // reset lands, the next plan read sees unpersisted sections and dispatches,
  // so the plan self-heals rather than staying wiped.
  async regenerateOnStoryComplete(campaignId: number): Promise<void> {
    try {
      const plan = await this.findFirst({ where: { campaignId } })
      if (!plan) return

      const story = await this.storyState.read(campaignId)
      if (!story.complete) return
      // Fires on every story write, so the cheap exit has to be the common
      // one: the story page saves each field independently and the chat saves
      // each answer as it is given, so one edit arrives as several messages
      // that all hash the same once the edit has settled. Only a hash that
      // differs from what the plan was generated from reaches align.
      if (plan.storyFingerprint === fingerprintStory(story)) return

      const campaign = await this.client.campaign.findUnique({
        where: { id: campaignId },
        include: { user: true },
      })
      if (!campaign) return

      // Re-enters the normal generation path, which aligns (claiming the
      // one-shot flag) and then dispatches both sections.
      //
      // The tracker is NOT dispatched here. Its params are built from the plan
      // in the database, which align has just wiped, so a run started now
      // would cost a full generation against a null plan. Releasing the
      // bootstrap claim (in alignPlanWithStory) lets the completion handler
      // dispatch against the finished plan if the current week is uncovered.
      await this.getOrGenerateStrategicLandscape(campaign)
    } catch (err) {
      this.logger.error(
        { err, campaignId },
        'story-complete plan regeneration failed',
      )
    }
  }

  // Pure read for consumers that must NEVER trigger (paid) generation or the
  // align/reset machinery — today the Campaign Manager chat, which grounds its
  // system prompt in the plan. Returns null until BOTH sections are persisted
  // (the same gate the polling endpoint uses for 'ready'), so a partial plan
  // is never surfaced. May serve content from before an office change; the
  // plan tab's getOrGenerateStrategicLandscape remains the canonical fresh
  // read.
  async readLandscapeForCampaign(
    campaignId: number,
  ): Promise<StrategicLandscapeResult | null> {
    const plan = await this.client.campaignStrategy.findUnique({
      where: { campaignId },
      include: {
        opportunities: { orderBy: { order: 'asc' } },
        challenges: { orderBy: { order: 'asc' } },
        opponents: true,
      },
    })
    if (!plan?.oppositionPersistedAt || !plan.opportunitiesPersistedAt) {
      return null
    }
    return {
      opportunities: plan.opportunities.map((o) => o.content),
      challenges: plan.challenges.map((c) => c.content),
      opponents: plan.opponents.map((o) => ({
        fullName: o.fullName,
        partyAffiliation: o.partyAffiliation,
        incumbent: o.incumbent,
      })),
    }
  }

  private async readStrategicLandscape(
    campaignStrategyId: number,
  ): Promise<StrategicLandscapeResult> {
    const plan = await this.client.campaignStrategy.findUnique({
      where: { id: campaignStrategyId },
      include: {
        opportunities: { orderBy: { order: 'asc' } },
        challenges: { orderBy: { order: 'asc' } },
        opponents: true,
      },
    })
    // The row was just upserted in this request; a null here is a real
    // data-integrity problem, not "empty data" to paper over.
    if (!plan) {
      throw new InternalServerErrorException(
        `CampaignStrategy ${campaignStrategyId} not found when reading sections`,
      )
    }
    return {
      opportunities: plan.opportunities.map((o) => o.content),
      challenges: plan.challenges.map((c) => c.content),
      opponents: plan.opponents.map((o) => ({
        fullName: o.fullName,
        partyAffiliation: o.partyAffiliation,
        incumbent: o.incumbent,
      })),
    }
  }
}
