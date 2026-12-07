import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import {
  NormalizedSummarySource,
  RaceOpponentFieldAnalysis,
  RaceOpponentFieldAnalysisSchema,
  RaceOpponentStandoutAction,
  RaceOpponentStandoutActionHaystaq,
  RaceOpponentStandoutActionHaystaqSchema,
  RaceOpponentStandoutActionSchema,
  RaceOpponentSummary,
  RaceOpponentSummarySchema,
  RaceOpponentThreatTierSchema,
} from '@goodparty_org/contracts'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import {
  ExperimentRun,
  ExperimentRunStatus,
  RaceOpponentSourceType,
} from '@/generated/prisma'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { CampaignWith } from '@/campaigns/campaigns.types'
import {
  RACE_OPPONENT_ACTIONS,
  RACE_OPPONENT_COLLECTION,
  RACE_OPPONENT_SUMMARY,
} from '../raceOpponent.constants'
import type { RaceOpponentActionsOutput } from '../raceOpponentActionsAgent/race_opponent_actions.schema'
import type { RaceOpponentCollectionOutput } from '../raceOpponentCollectionAgent/race_opponent_collection.schema'
import type { RaceOpponentSummaryOutput } from '../raceOpponentSummaryAgent/race_opponent_summary.schema'
import { RaceOpponentService } from './raceOpponent.service'
import { latestChainRun } from './raceOpponentRun'

// The collection agent only ever emits these two web-discovered source types;
// campaign_plan_db (the Prisma enum's third value) is reserved for a later
// phase that seeds rows from the Campaign Plan directly, not from an artifact.
const ArtifactItemSchema = z.object({
  opponent_name: z.string(),
  source_type: z.enum(['ballotpedia', 'opponent_website']),
  source_url: z.string(),
  content: z.object({ text: z.string() }),
})

// The envelope is parsed strictly (a non-JSON / no-items artifact is a real
// failure). Items are validated one-by-one below, not here, so a single
// malformed item can't fail an otherwise-good run.
const ArtifactEnvelopeSchema = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
})

type ArtifactItem = z.infer<typeof ArtifactItemSchema>

// The summary artifact (race_opponent_summary v2 output). Rich sources carry
// title/publisher/description alongside the url so the UI can render a source
// carousel without a second fetch. Descriptive sections (overview, background,
// issues_that_matter) require >=1 source at the artifact level; mapSummary
// below re-applies sourced-or-silent against the campaign's actually-collected
// URLs and nulls a section that loses every source to that check, rather than
// failing the run.
const ArtifactRichSourceSchema = z.object({
  url: z.string().min(1),
  title: z.string().min(1),
  publisher: z.string().min(1),
  description: z.string().optional(),
})
type ArtifactRichSource = z.infer<typeof ArtifactRichSourceSchema>

const ArtifactDescriptiveSectionSchema = z.object({
  text: z.string(),
  sources: z.array(ArtifactRichSourceSchema).min(1),
})
type ArtifactDescriptiveSection = z.infer<
  typeof ArtifactDescriptiveSectionSchema
>

const ArtifactIssuesThatMatterSchema = z.object({
  items: z.array(z.string()).min(1),
  sources: z.array(ArtifactRichSourceSchema).min(1),
})
type ArtifactIssuesThatMatter = z.infer<typeof ArtifactIssuesThatMatterSchema>

const ArtifactWhyTheyreRunningSchema = z.object({ text: z.string() })

// Campaign-level SWOT. Interpretive: bullets carry no required source, so
// sources is the relaxed path (kept, just filtered) rather than sourced-or-
// silent — an empty sources array never nulls the section.
const ArtifactFieldAnalysisSchema = z.object({
  strengths: z.array(z.string()),
  weaknesses: z.array(z.string()),
  opportunities: z.array(z.string()),
  threats: z.array(z.string()),
  sources: z.array(ArtifactRichSourceSchema),
})
type ArtifactFieldAnalysis = z.infer<typeof ArtifactFieldAnalysisSchema>

const ArtifactSummaryOpponentSchema = z.object({
  opponent_name: z.string(),
  // The v2 output schema requires this, but a v1 run dispatched before this
  // deploy (v1 emitted the tier optionally) can complete after it, and
  // ExperimentRun carries no manifest-version discriminator to branch on — a
  // missing tier must not fail the whole run.
  threat_tier: RaceOpponentThreatTierSchema.optional(),
  overview: ArtifactDescriptiveSectionSchema.nullable().optional(),
  why_theyre_running: ArtifactWhyTheyreRunningSchema.nullable().optional(),
  background: ArtifactDescriptiveSectionSchema.nullable().optional(),
  issues_that_matter: ArtifactIssuesThatMatterSchema.nullable().optional(),
})
type ArtifactSummaryOpponent = z.infer<typeof ArtifactSummaryOpponentSchema>

const ArtifactSummaryEnvelopeSchema = z.object({
  generated_at: z.string(),
  opponents: z.array(ArtifactSummaryOpponentSchema).min(1),
  field_analysis: ArtifactFieldAnalysisSchema.nullable().optional(),
})

// The actions artifact (race_opponent_actions output). Like the collection
// envelope, only `actions` is parsed strictly here (generated_at /
// haystaq_status ride along unpersisted); cards are validated one-by-one in
// parseActions so a single malformed card can't fail an otherwise-good run.
// An EMPTY actions array is a valid artifact — the agent found no grounded
// angles — unlike the summary envelope's .min(1) opponents.
const ArtifactActionsEnvelopeSchema = z.object({
  // Elements stay unvalidated here on purpose: a non-object element must fall
  // through to parseActions' per-card salvage, not fail the whole envelope.
  actions: z.array(z.unknown()),
})

@Injectable()
export class RaceOpponentPersistService extends createPrismaBase(
  MODELS.RaceOpponent,
) {
  constructor(
    private readonly s3: S3Service,
    private readonly experimentRuns: ExperimentRunsService,
    private readonly raceOpponent: RaceOpponentService,
  ) {
    super()
  }

  // Queue-consumer hook: route a terminal race_opponent run to its handler.
  // No-op for any other experiment type. Collection persists on COMPLETED only.
  // A summary is handled on BOTH terminal states: COMPLETED persists the
  // analysis, and either outcome re-chains a summary for a newer collection its
  // in-flight dedup skipped — a FAILED summary that skipped the re-chain would
  // otherwise strand collectionStatus on 'running' forever (ENG-10614).
  async onExperimentRunCompleted(run: ExperimentRun): Promise<void> {
    if (run.experimentType === RACE_OPPONENT_COLLECTION) {
      if (run.status === ExperimentRunStatus.COMPLETED) {
        await this.onCollectionCompleted(run)
      }
    } else if (run.experimentType === RACE_OPPONENT_SUMMARY) {
      if (run.status === ExperimentRunStatus.COMPLETED) {
        await this.onSummaryCompleted(run)
      } else if (run.status === ExperimentRunStatus.FAILED) {
        await this.onSummaryFailed(run)
      }
    } else if (run.experimentType === RACE_OPPONENT_ACTIONS) {
      // Mirrors the summary handling: COMPLETED persists the cards, and either
      // terminal outcome re-chains for a newer summary this run's in-flight
      // dedup skipped.
      if (run.status === ExperimentRunStatus.COMPLETED) {
        await this.onActionsCompleted(run)
      } else if (run.status === ExperimentRunStatus.FAILED) {
        await this.onActionsFailed(run)
      }
    }
  }

  // A race_opponent_collection run completed on the PMF Engine. Load its
  // artifact from S3, then persist it through the same body gp-api's agent uses.
  private async onCollectionCompleted(run: ExperimentRun): Promise<void> {
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return

    // A COMPLETED run with no artifact can never be persisted; fail it so the
    // derived collection status reports failed rather than sitting completed
    // with stale rows.
    if (!run.artifactBucket || !run.artifactKey) {
      await this.experimentRuns.markFailed(
        run.runId,
        'completed run has no artifact location',
      )
      throw new Error(`run ${run.runId} completed without an artifact location`)
    }

    try {
      const raw = await this.s3.getFile(run.artifactBucket, run.artifactKey)
      if (!raw) throw new Error('artifact is missing or empty')
      await this.persistCollection(campaign, run.runId, JSON.parse(raw))
    } catch (error) {
      await this.experimentRuns.markFailed(
        run.runId,
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
  }

  // A race_opponent_collection run completed on gp-api's own agents. The
  // artifact is already the run's validated output, so there is no S3 read. A
  // throw fails the run (AgentsService marks it failed) without touching the
  // prior rows, which is what the PMF Engine's markFailed does above.
  async onCollectionArtifact(args: {
    runId: string
    artifact: RaceOpponentCollectionOutput
  }): Promise<void> {
    const run = await this.client.agentRun.findUnique({
      where: { id: args.runId },
      select: { organizationSlug: true, input: true, agentName: true },
    })
    if (!run || run.agentName !== RACE_OPPONENT_COLLECTION) return
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return
    await this.persistCollection(campaign, args.runId, args.artifact)
  }

  // The collection artifact's one write path, shared by both engines. `raw` is
  // the artifact document as read (PMF Engine: the parsed S3 file; gp-api: the
  // validated output) and is re-parsed here so one set of rules decides what a
  // valid collection is.
  private async persistCollection(
    campaign: CampaignWith<'user'>,
    runId: string,
    raw: unknown,
  ): Promise<void> {
    const envelope = ArtifactEnvelopeSchema.parse(raw)

    // An empty items array is a valid result per the experiment contract: an
    // opponent with no findable Ballotpedia page or website is the expected
    // down-ballot case, and that "no web footprint" finding is exactly what
    // this collection exists to surface. Leave the run completed, write
    // nothing, and preserve any prior collection.
    if (envelope.items.length === 0) {
      this.logger.info(
        { runId },
        'collection found no web sources; completing with no rows written',
      )
      await this.replaceForCampaign(campaign, runId, [])
      return
    }

    const items = this.parseItems(runId, envelope.items)

    // The artifact carried items but every one failed per-item validation —
    // an agent/contract defect, not a no-data race.
    if (items.length === 0) {
      throw new Error('every artifact item failed per-item validation')
    }

    if (!(await this.replaceForCampaign(campaign, runId, items))) return

    // Fire-and-forget: the structuring run persists on its own completion. A
    // dispatch failure must not fail the collection run — the collection's rows
    // are already persisted and the summary can be re-dispatched on the next
    // collection — so log rather than rethrow.
    try {
      await this.raceOpponent.dispatchSummary(campaign)
    } catch (error) {
      this.logger.error(
        { runId, error },
        'failed to chain race_opponent_summary dispatch after collection',
      )
    }
  }

  // A race_opponent_summary run completed on the PMF Engine. Load its artifact
  // from S3, then persist it through the same body gp-api's agent uses.
  private async onSummaryCompleted(run: ExperimentRun): Promise<void> {
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return

    // The re-chain must fire on EVERY terminal outcome of this run — a clean
    // persist, a missing artifact, or an artifact that fails processing — so it
    // sits in a finally. Without it, the throw paths below would skip the re-
    // chain and strand collectionStatus on 'running' when a newer collection is
    // waiting on the summary this run's dedup skipped (ENG-10614).
    try {
      if (!run.artifactBucket || !run.artifactKey) {
        await this.experimentRuns.markFailed(
          run.runId,
          'completed run has no artifact location',
        )
        throw new Error(
          `run ${run.runId} completed without an artifact location`,
        )
      }

      try {
        const raw = await this.s3.getFile(run.artifactBucket, run.artifactKey)
        if (!raw) throw new Error('artifact is missing or empty')
        await this.persistSummary(campaign, run.runId, JSON.parse(raw))
      } catch (error) {
        await this.experimentRuns.markFailed(
          run.runId,
          error instanceof Error ? error.message : String(error),
        )
        throw error
      }
    } finally {
      await this.rechainAfterSummary(campaign, run.createdAt)
    }
  }

  // A race_opponent_summary run completed on gp-api's own agents. The re-chain
  // sits in a finally here too: a newer collection may be waiting on the summary
  // this run's in-flight dedup skipped, and that has to be recovered whether or
  // not this artifact persisted.
  async onSummaryArtifact(args: {
    runId: string
    artifact: RaceOpponentSummaryOutput
  }): Promise<void> {
    const run = await this.client.agentRun.findUnique({
      where: { id: args.runId },
      select: { organizationSlug: true, agentName: true, createdAt: true },
    })
    if (!run || run.agentName !== RACE_OPPONENT_SUMMARY) return
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return
    try {
      await this.persistSummary(campaign, args.runId, args.artifact)
    } finally {
      // This run is still `running` while here, so the re-chain has to exclude
      // it or its own row answers the in-flight dedup and nothing dispatches.
      await this.rechainAfterSummary(campaign, run.createdAt, args.runId)
    }
  }

  // The summary artifact's one write path, shared by both engines: resolve each
  // rich source's URL against the campaign's collected rows, validate against
  // the contract, then idempotently replace the campaign's persisted summaries
  // and campaign-level field analysis, and chain the actions run.
  private async persistSummary(
    campaign: CampaignWith<'user'>,
    runId: string,
    raw: unknown,
  ): Promise<void> {
    const envelope = ArtifactSummaryEnvelopeSchema.parse(raw)

    const sourceTypeByUrl = await this.sourceTypeByUrl(campaign.id)
    const summaries = envelope.opponents.map((opponent) =>
      this.mapSummary(opponent, envelope.generated_at, sourceTypeByUrl),
    )
    const fieldAnalysis = envelope.field_analysis
      ? this.mapFieldAnalysis(
          envelope.field_analysis,
          envelope.generated_at,
          sourceTypeByUrl,
        )
      : null

    await this.replaceSummaries(campaign.id, runId, summaries, fieldAnalysis)

    // Fire-and-forget: the actions run persists on its own completion event
    // (ENG-10647). A dispatch failure must not fail the summary persist — the
    // summaries are already committed and actions can be re-dispatched on the
    // next summary — so log rather than rethrow.
    try {
      await this.raceOpponent.dispatchActions(campaign)
    } catch (error) {
      this.logger.error(
        { runId, error },
        'failed to chain race_opponent_actions dispatch after summary',
      )
    }
  }

  // A race_opponent_summary run FAILED on gp-api's own agents. The agent
  // engine calls this from its terminal failure path, because a failed link
  // still has to release the next one: a newer collection may be waiting on the
  // summary this run's in-flight dedup skipped, and without the re-chain the
  // page polls a chain that will never settle (ENG-10614).
  async onSummaryFailure(args: { runId: string }): Promise<void> {
    const run = await this.client.agentRun.findUnique({
      where: { id: args.runId },
      select: { organizationSlug: true, agentName: true, createdAt: true },
    })
    if (!run || run.agentName !== RACE_OPPONENT_SUMMARY) return
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return
    await this.rechainAfterSummary(campaign, run.createdAt, args.runId)
  }

  // The actions link's terminal failure, on gp-api's own agents, for the same
  // reason: a fresh summary that landed while this actions run was in flight
  // had its chained dispatch skipped, and its cards must still be regenerated.
  async onActionsFailure(args: { runId: string }): Promise<void> {
    const run = await this.client.agentRun.findUnique({
      where: { id: args.runId },
      select: { organizationSlug: true, agentName: true, createdAt: true },
    })
    if (!run || run.agentName !== RACE_OPPONENT_ACTIONS) return
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return
    await this.rechainAfterActions(campaign, run.createdAt, args.runId)
  }

  // A race_opponent_summary run FAILED at the queue level (no artifact to
  // persist). Still re-chain: a newer collection may be waiting on the summary
  // this run's in-flight dedup skipped.
  private async onSummaryFailed(run: ExperimentRun): Promise<void> {
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return
    await this.rechainAfterSummary(campaign, run.createdAt)
  }

  // A race_opponent_actions run completed on the PMF Engine. Structured like
  // onSummaryCompleted: the re-chain sits in a finally so it fires on every
  // terminal outcome, and a persist failure marks the run FAILED without
  // touching the prior rows.
  private async onActionsCompleted(run: ExperimentRun): Promise<void> {
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return

    try {
      if (!run.artifactBucket || !run.artifactKey) {
        await this.experimentRuns.markFailed(
          run.runId,
          'completed run has no artifact location',
        )
        throw new Error(
          `run ${run.runId} completed without an artifact location`,
        )
      }

      try {
        const raw = await this.s3.getFile(run.artifactBucket, run.artifactKey)
        if (!raw) throw new Error('artifact is missing or empty')
        await this.persistActions(campaign, run.runId, JSON.parse(raw))
      } catch (error) {
        await this.experimentRuns.markFailed(
          run.runId,
          error instanceof Error ? error.message : String(error),
        )
        throw error
      }
    } finally {
      await this.rechainAfterActions(campaign, run.createdAt)
    }
  }

  // A race_opponent_actions run completed on gp-api's own agents. The re-chain
  // fires on every outcome, as it does on the PMF Engine's path.
  async onActionsArtifact(args: {
    runId: string
    artifact: RaceOpponentActionsOutput
  }): Promise<void> {
    const run = await this.client.agentRun.findUnique({
      where: { id: args.runId },
      select: { organizationSlug: true, agentName: true, createdAt: true },
    })
    if (!run || run.agentName !== RACE_OPPONENT_ACTIONS) return
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return
    try {
      await this.persistActions(campaign, args.runId, args.artifact)
    } finally {
      await this.rechainAfterActions(campaign, run.createdAt, args.runId)
    }
  }

  // The actions artifact's one write path, shared by both engines.
  private async persistActions(
    campaign: CampaignWith<'user'>,
    runId: string,
    raw: unknown,
  ): Promise<void> {
    const envelope = ArtifactActionsEnvelopeSchema.parse(raw)

    const actions = this.parseActions(runId, envelope.actions)

    // The artifact carried cards but every one failed per-card validation — an
    // agent/contract defect, not the valid "no grounded angles" empty artifact.
    // Fail the run and leave the prior cards untouched. An actually-empty
    // artifact falls through to the replace, which clears any prior cards: the
    // agent's current answer is "no cards".
    if (envelope.actions.length > 0 && actions.length === 0) {
      throw new Error('every artifact action failed per-card validation')
    }

    await this.replaceStandoutActions(campaign.id, runId, actions)
  }

  // A race_opponent_actions run FAILED at the queue level (no artifact to
  // persist; prior cards stay). Still re-chain: a newer summary may be waiting
  // on the actions run this run's in-flight dedup skipped.
  private async onActionsFailed(run: ExperimentRun): Promise<void> {
    const campaign = await this.loadCampaign(run.organizationSlug)
    if (!campaign) return
    await this.rechainAfterActions(campaign, run.createdAt)
  }

  // Fire-and-forget re-chain, run on every terminal actions outcome. Placed in
  // a finally by onActionsCompleted, so it must never throw or it would mask
  // the original persist error the caller re-raises for redelivery visibility.
  private async rechainAfterActions(
    campaign: CampaignWith<'user'>,
    actionsRunCreatedAt: Date,
    actionsRunId?: string,
  ): Promise<void> {
    try {
      await this.raceOpponent.rechainActionsForNewerSummary(
        campaign,
        actionsRunCreatedAt,
        actionsRunId,
      )
    } catch (error) {
      this.logger.error(
        { error },
        'failed to re-chain race_opponent_actions after a newer summary',
      )
    }
  }

  // Fire-and-forget re-chain, run on every terminal summary outcome. A dispatch
  // failure must not fail an already-persisted (or already-terminal) run — the
  // next collection re-chains — so log rather than rethrow. Placed in a finally
  // by onSummaryCompleted, so it must never throw or it would mask the original
  // persist error the caller re-raises for redelivery visibility.
  private async rechainAfterSummary(
    campaign: CampaignWith<'user'>,
    summaryRunCreatedAt: Date,
    summaryRunId?: string,
  ): Promise<void> {
    try {
      await this.raceOpponent.rechainSummaryForNewerCollection(
        campaign,
        summaryRunCreatedAt,
        summaryRunId,
      )
    } catch (error) {
      this.logger.error(
        { error },
        'failed to re-chain race_opponent_summary after a newer collection',
      )
    }
  }

  private loadCampaign(
    organizationSlug: string,
  ): Promise<CampaignWith<'user'> | null> {
    return this.client.campaign.findUnique({
      where: { organizationSlug },
      include: { user: true },
    })
  }

  // Sourced-or-silent (Phase 0): every kept item must carry a non-null
  // source_url. An item that fails per-item validation (e.g. missing URL) is
  // dropped, not fatal — only an unparseable envelope fails the run.
  private parseItems(
    runId: string,
    rawItems: Record<string, unknown>[],
  ): ArtifactItem[] {
    const items: ArtifactItem[] = []
    let dropped = 0
    for (const rawItem of rawItems) {
      const result = ArtifactItemSchema.safeParse(rawItem)
      if (result.success) {
        items.push(result.data)
      } else {
        dropped += 1
      }
    }
    if (dropped > 0) {
      this.logger.warn(
        { runId, dropped, kept: items.length },
        'dropped race opponent artifact items failing per-item validation',
      )
    }
    return items
  }

  // Idempotent replace-on-persist: delete the campaign's existing rows and
  // re-insert from the artifact in one transaction, so a re-run overwrites
  // cleanly rather than accumulating duplicates. The caller guarantees a
  // non-empty items list — the empty cases are handled upstream. The campaign's
  // structured summaries AND field analysis are cleared in the same
  // transaction: both were built from the now-replaced collected text, so
  // leaving either would let GET pair fresh items with stale analysis until
  // the chained summary run lands — indefinitely, if that run fails.
  private async replaceForCampaign(
    campaign: CampaignWith<'user'>,
    runId: string,
    items: ArtifactItem[],
  ): Promise<boolean> {
    const campaignId = campaign.id
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      const [current] = await tx.$queryRaw<
        Pick<
          CampaignWith<'user'>,
          'raceOpponentCollectionRunId' | 'raceOpponentCollectionClaimedAt'
        >[]
      >`
        SELECT "race_opponent_collection_run_id" AS "raceOpponentCollectionRunId",
               "race_opponent_collection_claimed_at" AS "raceOpponentCollectionClaimedAt"
        FROM "campaign" WHERE "id" = ${campaignId} FOR NO KEY UPDATE
      `
      if (!current) return false
      if (current.raceOpponentCollectionRunId !== runId) {
        if (
          current.raceOpponentCollectionRunId ||
          current.raceOpponentCollectionClaimedAt
        ) {
          return false
        }
        // A collection already running before the guard was installed has no binding.
        const latest = await latestChainRun(
          tx,
          RACE_OPPONENT_COLLECTION,
          campaign.organizationSlug,
        )
        if (latest?.runId !== runId) return false
        await tx.campaign.update({
          where: { id: campaignId },
          data: { raceOpponentCollectionRunId: runId },
        })
      }
      if (
        items.length === 0 ||
        (await tx.raceOpponent.count({ where: { campaignId, runId } }))
      ) {
        return false
      }
      await tx.raceOpponent.deleteMany({ where: { campaignId } })
      await tx.raceOpponentSummary.deleteMany({ where: { campaignId } })
      await tx.raceOpponentFieldAnalysis.deleteMany({ where: { campaignId } })
      await tx.raceOpponentStandoutAction.deleteMany({ where: { campaignId } })
      await tx.raceOpponent.createMany({
        data: items.map((item) => ({
          campaignId,
          runId,
          opponentName: item.opponent_name,
          sourceType: item.source_type,
          sourceUrl: item.source_url,
          content: item.content,
        })),
      })
      return true
    })
  }

  // The collected rows are the authority for each URL's source type: the
  // summary artifact carries only flat URLs, and the persisted contract shape
  // pairs each with its type. A URL the artifact cites but no collected row
  // carries can't be a real source (the agent is given only collected URLs), so
  // it falls back to opponent_website rather than dropping the source — the
  // contract requires a type and the URL is still attributable.
  private async sourceTypeByUrl(
    campaignId: number,
  ): Promise<Map<string, RaceOpponentSourceType>> {
    const rows = await this.client.raceOpponent.findMany({
      where: { campaignId },
      select: { sourceUrl: true, sourceType: true },
    })
    const byUrl = new Map<string, RaceOpponentSourceType>()
    for (const row of rows) {
      if (row.sourceUrl) byUrl.set(row.sourceUrl, row.sourceType)
    }
    return byUrl
  }

  // Sourced-or-silent (v2): drop a source whose URL no collected row carries —
  // the agent is given only collected URLs, so an uncollected one was never
  // fetched and can't be a real source. Kept sources carry the transitional
  // sourceUrl/sourceType passthrough: the deployed webapp still reads
  // source.sourceUrl until the UI tickets (ENG-10635) move it to the rich
  // shape, so a freshly regenerated summary must not break its source links
  // during the rollout window.
  private resolveSources(
    sources: ArtifactRichSource[],
    sourceTypeByUrl: Map<string, RaceOpponentSourceType>,
  ): NormalizedSummarySource[] {
    return sources.flatMap((source) => {
      const sourceType = sourceTypeByUrl.get(source.url)
      if (!sourceType) return []
      return [
        {
          url: source.url,
          title: source.title,
          publisher: source.publisher,
          ...(source.description ? { description: source.description } : {}),
          sourceUrl: source.url,
          sourceType,
        },
      ]
    })
  }

  // Map one artifact opponent (snake_case, rich sources) into the contract
  // summary shape (camelCase), then validate against the contract. A
  // descriptive section that loses every source to resolveSources becomes
  // null (silent) rather than failing the run — the artifact-level .min(1)
  // above only guarantees the agent cited *something*, not that it was
  // actually collected.
  private mapSummary(
    opponent: ArtifactSummaryOpponent,
    generatedAt: string,
    sourceTypeByUrl: Map<string, RaceOpponentSourceType>,
  ): RaceOpponentSummary {
    const descriptiveSection = (
      section: ArtifactDescriptiveSection | null | undefined,
    ) => {
      if (!section) return null
      const sources = this.resolveSources(section.sources, sourceTypeByUrl)
      return sources.length > 0 ? { text: section.text, sources } : null
    }

    // Unlike overview/background (contract-required, always coerced to null),
    // issuesThatMatter is nullish on the contract — an artifact that never
    // emits the key stays undefined rather than being forced to null.
    const issuesThatMatter = (
      section: ArtifactIssuesThatMatter | null | undefined,
    ) => {
      if (section === undefined) return undefined
      if (section === null) return null
      const sources = this.resolveSources(section.sources, sourceTypeByUrl)
      return sources.length > 0 ? { items: section.items, sources } : null
    }

    return RaceOpponentSummarySchema.parse({
      opponentName: opponent.opponent_name,
      overview: descriptiveSection(opponent.overview),
      background: descriptiveSection(opponent.background),
      generatedAt,
      threatTier: opponent.threat_tier,
      whyTheyreRunning: opponent.why_theyre_running,
      issuesThatMatter: issuesThatMatter(opponent.issues_that_matter),
      // Transitional: the deployed webapp reads keyPositions.length unguarded,
      // so a persisted summary must carry the key until ENG-10635 migrates the
      // UI off it — then drop this.
      keyPositions: [],
    })
  }

  // Campaign-level SWOT: interpretive bullets persist regardless of sourcing,
  // only the sources list is filtered (the relaxed path, unlike
  // descriptiveSection's sourced-or-silent null-out above).
  private mapFieldAnalysis(
    fieldAnalysis: ArtifactFieldAnalysis,
    generatedAt: string,
    sourceTypeByUrl: Map<string, RaceOpponentSourceType>,
  ): RaceOpponentFieldAnalysis {
    return RaceOpponentFieldAnalysisSchema.parse({
      strengths: fieldAnalysis.strengths,
      weaknesses: fieldAnalysis.weaknesses,
      opportunities: fieldAnalysis.opportunities,
      threats: fieldAnalysis.threats,
      sources: this.resolveSources(fieldAnalysis.sources, sourceTypeByUrl),
      generatedAt,
    })
  }

  // Idempotent replace-on-persist for summaries: delete the campaign's existing
  // summary rows and re-insert one per opponent in one transaction, keyed by
  // (campaignId, opponentName), so a re-run overwrites cleanly rather than
  // accumulating duplicates. The campaign-level field analysis shares the
  // transaction: upserted (one row per campaignId) when the artifact carries
  // one, deleted when the artifact's field_analysis is null (e.g. the
  // campaign has no candidate_platform yet).
  private async replaceSummaries(
    campaignId: number,
    runId: string,
    summaries: RaceOpponentSummary[],
    fieldAnalysis: RaceOpponentFieldAnalysis | null,
  ): Promise<void> {
    // Dedup by opponentName before insert — a non-deterministic LLM can emit
    // the same opponent twice, and createMany would otherwise hit the
    // @@unique([campaignId, opponentName]) constraint and fail an otherwise
    // valid run. Last entry wins.
    const deduped = [
      ...new Map(summaries.map((summary) => [summary.opponentName, summary])),
    ].map(([, summary]) => summary)
    await this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      await tx.raceOpponentSummary.deleteMany({ where: { campaignId } })
      // Stand-out cards derive from the summaries being replaced here; clear
      // them in the same transaction so GET never pairs fresh summaries with
      // cards built from the old ones. The chained actions run repopulates.
      await tx.raceOpponentStandoutAction.deleteMany({ where: { campaignId } })
      await tx.raceOpponentSummary.createMany({
        data: deduped.map((summary) => ({
          campaignId,
          runId,
          opponentName: summary.opponentName,
          // generatedAt is a coerced Date on the validated object; the JSON
          // column needs a serializable value, and the read path re-coerces
          // the stored ISO string back to a Date via the same schema.
          sections: { ...summary, generatedAt: generatedAtIso(summary) },
        })),
      })

      if (fieldAnalysis) {
        const sections = {
          ...fieldAnalysis,
          generatedAt: generatedAtIso(fieldAnalysis),
        }
        await tx.raceOpponentFieldAnalysis.upsert({
          where: { campaignId },
          create: { campaignId, runId, sections },
          update: { runId, sections },
        })
      } else {
        await tx.raceOpponentFieldAnalysis.deleteMany({ where: { campaignId } })
      }
    })
  }

  // Per-card salvage (the parseItems pattern): map each raw card's snake_case
  // keys onto the contract shape and validate in one safeParse — a card that
  // fails (over-limit title/smsMessage, missing field) is dropped and logged,
  // not fatal. Only the caller's all-cards-invalid check fails the run.
  private parseActions(
    runId: string,
    rawActions: unknown[],
  ): RaceOpponentStandoutAction[] {
    const actions: RaceOpponentStandoutAction[] = []
    let dropped = 0
    for (const raw of rawActions) {
      const record = z.record(z.string(), z.unknown()).safeParse(raw)
      if (!record.success) {
        dropped += 1
        continue
      }
      const rawAction = record.data
      const result = RaceOpponentStandoutActionSchema.safeParse({
        title: rawAction.title,
        body: rawAction.body,
        smsMessage: rawAction.sms_message,
        opponentName: rawAction.opponent_name,
        issue: rawAction.issue,
        haystaq: this.parseHaystaq(runId, rawAction.haystaq),
      })
      if (result.success) {
        actions.push(result.data)
      } else {
        dropped += 1
      }
    }
    if (dropped > 0) {
      this.logger.warn(
        { runId, dropped, kept: actions.length },
        'dropped stand-out action cards failing per-card validation',
      )
    }
    return actions
  }

  // Own-safeParse salvage for the per-card haystaq block (snake_case in the
  // artifact -> camelCase contract): a malformed block nulls the stats and
  // keeps the card, never dropping an otherwise-valid card over its stats.
  // undefined (absent) and null (explicit) both round-trip to null columns.
  private parseHaystaq(
    runId: string,
    raw: unknown,
  ): RaceOpponentStandoutActionHaystaq | null | undefined {
    if (raw === undefined) return undefined
    if (raw === null) return null
    const record = z.record(z.string(), z.unknown()).safeParse(raw)
    const result = record.success
      ? RaceOpponentStandoutActionHaystaqSchema.safeParse({
          hsColumn: record.data.hs_column,
          positionPhrase: record.data.position_phrase,
          positionDir: record.data.position_dir,
          totalActive: record.data.total_active,
          voterCountGe50: record.data.voter_count_ge50,
          voterPercentageGe50: record.data.voter_percentage_ge50,
          voterCountGe70: record.data.voter_count_ge70,
          voterPercentageGe70: record.data.voter_percentage_ge70,
        })
      : record
    if (result.success) return result.data
    this.logger.warn(
      { runId },
      'dropped malformed haystaq on stand-out action; card kept',
    )
    return undefined
  }

  // Idempotent replace-on-persist for stand-out actions: delete the campaign's
  // existing cards and re-insert from the artifact in one transaction (the
  // replaceSummaries pattern), so a mid-failure leaves the prior cards intact
  // and a re-run overwrites cleanly. order is the artifact's card position
  // after per-card salvage, satisfying @@unique([campaignId, order]). A valid
  // empty artifact reaches here with zero cards and clears the prior set — the
  // agent's current answer is "no grounded angles".
  private async replaceStandoutActions(
    campaignId: number,
    runId: string,
    actions: RaceOpponentStandoutAction[],
  ): Promise<void> {
    await this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      await tx.raceOpponentStandoutAction.deleteMany({ where: { campaignId } })
      if (actions.length > 0) {
        await tx.raceOpponentStandoutAction.createMany({
          data: actions.map((action, order) => ({
            campaignId,
            runId,
            order,
            title: action.title,
            body: action.body,
            smsMessage: action.smsMessage,
            opponentName: action.opponentName ?? null,
            issue: action.issue,
            hsColumn: action.haystaq?.hsColumn ?? null,
            positionPhrase: action.haystaq?.positionPhrase ?? null,
            positionDir: action.haystaq?.positionDir ?? null,
            haystaqTotalActive: action.haystaq?.totalActive ?? null,
            haystaqCountGe50: action.haystaq?.voterCountGe50 ?? null,
            haystaqPctGe50: action.haystaq?.voterPercentageGe50 ?? null,
            haystaqCountGe70: action.haystaq?.voterCountGe70 ?? null,
            haystaqPctGe70: action.haystaq?.voterPercentageGe70 ?? null,
          })),
        })
      }
    })
  }
}

// Shared by both RaceOpponentSummary and RaceOpponentFieldAnalysis — both
// carry a coerced Date generatedAt that needs re-serializing for the Json
// column.
const generatedAtIso = (value: { generatedAt: Date | null }): string | null =>
  value.generatedAt ? value.generatedAt.toISOString() : null
