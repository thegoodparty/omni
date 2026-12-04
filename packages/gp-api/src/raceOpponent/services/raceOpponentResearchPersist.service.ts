import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import http from 'http'
import https from 'https'
import axios, { AxiosError } from 'axios'
import { parseISO, isValid } from 'date-fns'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import {
  AgentRunStatus,
  ExperimentRun,
  ExperimentRunStatus,
  RaceOpponentFindingKind,
  RaceOpponentResearchStatus,
} from '@/generated/prisma'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { assertPublicHostname, ssrfSafeLookup } from '@/websites/util/ssrf.util'
import {
  ACTIVE_OPPONENT_RESEARCH_STATUSES,
  DATASET_SOURCE_SCHEMES,
  OPPONENT_RESEARCH,
  SELF_RESEARCH,
} from '../raceOpponent.constants'
import type { OpponentResearchOutput } from '../opponentResearchAgent/opponentResearch.schema'
import { ContrastEngineService } from './contrastEngine.service'

const REACHABILITY_TIMEOUT_MS = 10_000

const HTTP_URL_PATTERN = /^https?:\/\//

// Self-research has no L2/dataset path, so a self finding's source_url MUST be a
// fetchable http(s) URL. Enforcing the scheme at parse means an l2:/non-URL self
// finding (hallucination or injection) fails per-item validation and is dropped
// — it can never reach isDatasetRef and be persisted as "grounded" without the
// network check.
const httpSourceUrl = z.string().regex(HTTP_URL_PATTERN)

// Self-research findings are sourced-or-silent and carry a drafted response.
const SelfFindingSchema = z.object({
  category: z.string().min(1),
  claim: z.string().min(1),
  drafted_response: z.string().min(1),
  source_extract: z.string().min(1),
  source_url: httpSourceUrl,
  source_title: z.string().optional(),
  occurred_at: z.string().nullable().optional(),
})

// Opponent-research findings are sourced-or-silent too, but carry NO drafted
// response (the candidate drafts contrasts separately). source_url is either a
// fetchable http(s) URL (web finding) or a dataset reference like 'l2:...'
// (residency finding) — both are non-empty; the dataset ref is the only case
// that legitimately skips the network reachability check.
const OpponentFindingSchema = z.object({
  category: z.string().min(1),
  claim: z.string().min(1),
  source_extract: z.string().min(1),
  source_url: z.string().min(1),
  source_title: z.string().optional(),
  occurred_at: z.string().nullable().optional(),
})

// The envelope is parsed strictly (a non-JSON / no-findings artifact is a real
// failure). Findings are validated one-by-one below, not here, so a single
// malformed finding can't fail an otherwise-good run.
const ArtifactEnvelopeSchema = z.object({
  findings: z.array(z.record(z.string(), z.unknown())),
})

type SelfFinding = z.infer<typeof SelfFindingSchema>
type OpponentFinding = z.infer<typeof OpponentFindingSchema>
type ParsedFinding = SelfFinding | OpponentFinding

type ReachableFinding = ParsedFinding & { sourceReachableAt: Date | null }

@Injectable()
export class RaceOpponentResearchPersistService extends createPrismaBase(
  MODELS.RaceOpponentResearch,
) {
  constructor(
    private readonly s3: S3Service,
    private readonly experimentRuns: ExperimentRunsService,
    private readonly analytics: AnalyticsService,
    private readonly contrastEngine: ContrastEngineService,
  ) {
    super()
  }

  // Queue-consumer hook: a self_research / opponent_research run reached a
  // terminal state. On COMPLETED, load its artifact and replace the matching
  // research row's findings; on FAILED, flip the row to failed with no partial
  // findings. No-op for any other experiment type or a non-terminal status.
  async onExperimentRunCompleted(run: ExperimentRun): Promise<void> {
    const kind = this.kindForExperiment(run.experimentType)
    if (!kind) return

    if (run.status === ExperimentRunStatus.FAILED) {
      // Swallow a markResearchFailed fault: rethrowing here requeues the
      // message, but the consumer's terminal-status guard (on
      // experimentRun.status) drops the redelivery, so the research row would
      // sit running forever and start() could never re-trigger. Log and move on
      // — the isStuck grace-window backstop is the eventual safety net.
      await this.safeMarkResearchFailed(run.runId, kind)
      return
    }
    if (run.status !== ExperimentRunStatus.COMPLETED) return

    const research = await this.model.findFirst({
      where: {
        runId: run.runId,
        kind,
        ...(kind === RaceOpponentFindingKind.opponent && {
          status: {
            in: [
              ...ACTIVE_OPPONENT_RESEARCH_STATUSES,
              RaceOpponentResearchStatus.completed,
            ],
          },
        }),
      },
      select: {
        id: true,
        campaignId: true,
        status: true,
        campaign: { select: { userId: true } },
      },
    })
    if (!research) return
    if (
      kind === RaceOpponentFindingKind.opponent &&
      research.status === RaceOpponentResearchStatus.completed
    ) {
      await this.generateContrasts(research.campaignId)
      return
    }

    if (!run.artifactBucket || !run.artifactKey) {
      await this.safeMarkResearchFailed(run.runId, kind)
      await this.experimentRuns.markFailed(
        run.runId,
        'completed run has no artifact location',
      )
      throw new Error(`run ${run.runId} completed without an artifact location`)
    }

    try {
      const raw = await this.s3.getFile(run.artifactBucket, run.artifactKey)
      if (!raw) throw new Error('artifact is missing or empty')
      const envelope = ArtifactEnvelopeSchema.parse(JSON.parse(raw))

      const findings = this.parseFindings(run.runId, kind, envelope.findings)
      const reachable = await this.dropUnreachable(findings)

      const replaced = await this.replaceFindings(
        research.id,
        reachable,
        kind === RaceOpponentFindingKind.opponent ? run.runId : undefined,
      )
      if (!replaced) return

      // Self-research completion is server truth (the browser only sees the job
      // start), so fire it here after the pass is persisted completed. Opponent
      // runs reach completed through this same path but are not the funnel's
      // self-research step, so they don't fire it.
      if (kind === RaceOpponentFindingKind.self) {
        this.trackSelfResearchCompleted(research, reachable)
      } else if (kind === RaceOpponentFindingKind.opponent) {
        await this.generateContrasts(research.campaignId)
      }
    } catch (error) {
      await this.safeMarkResearchFailed(run.runId, kind)
      await this.experimentRuns.markFailed(
        run.runId,
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
  }

  // The self_research agent's onArtifact (src/agents). Its run is an AgentRun,
  // not an ExperimentRun, but the artifact, the validation and the replace are
  // the PMF Engine's. onArtifact can run twice for one run, so a row already
  // completed is done.
  //
  // The row belongs to the run it names, and to that run's successor. An org has
  // one campaign (`Campaign.organizationSlug` is unique) and so one self pass, so
  // the row is found through the org; whether this run is entitled to write it is
  // `ownsRow`.
  async ingestAgentArtifact(
    run: { runId: string; organizationSlug: string },
    artifact: unknown,
  ): Promise<void> {
    const research = await this.model.findFirst({
      where: {
        kind: RaceOpponentFindingKind.self,
        campaign: { organizationSlug: run.organizationSlug },
      },
      select: {
        id: true,
        campaignId: true,
        status: true,
        runId: true,
        campaign: { select: { userId: true } },
      },
    })
    if (!research) {
      this.logger.warn(
        { runId: run.runId, organizationSlug: run.organizationSlug },
        'self-research artifact has no research row for its campaign',
      )
      return
    }
    if (research.status === RaceOpponentResearchStatus.completed) return
    if (!(await this.ownsRow(run, research.runId))) {
      this.logger.warn(
        {
          runId: run.runId,
          organizationSlug: run.organizationSlug,
          boundRunId: research.runId,
        },
        "self-research artifact is not this run's to persist",
      )
      return
    }

    const envelope = ArtifactEnvelopeSchema.parse(artifact)
    const findings = this.parseFindings(
      run.runId,
      RaceOpponentFindingKind.self,
      envelope.findings,
    )
    const reachable = await this.dropUnreachable(findings)
    // Name this run, so the row settles from the run that actually produced the
    // findings rather than from the superseded predecessor it used to hold.
    if (research.runId !== run.runId) {
      await this.model.update({
        where: { id: research.id },
        data: { runId: run.runId },
      })
    }
    await this.replaceFindings(research.id, reachable)
    this.trackSelfResearchCompleted(research, reachable)
  }

  async ingestOpponentAgentArtifact(
    { runId, organizationSlug }: { runId: string; organizationSlug: string },
    artifact: OpponentResearchOutput,
  ): Promise<void> {
    const research = await this.model.findFirst({
      where: {
        runId,
        kind: RaceOpponentFindingKind.opponent,
        status: {
          in: [
            ...ACTIVE_OPPONENT_RESEARCH_STATUSES,
            RaceOpponentResearchStatus.completed,
          ],
        },
        campaign: { organizationSlug },
      },
      select: { id: true, campaignId: true, status: true },
    })
    if (!research) return
    if (research.status === RaceOpponentResearchStatus.completed) {
      await this.generateContrasts(research.campaignId)
      return
    }

    const reachable = await this.dropUnreachable(artifact.findings)
    if (await this.replaceFindings(research.id, reachable, runId)) {
      await this.generateContrasts(research.campaignId)
    }
  }

  async onOpponentAgentFailure({ runId }: { runId: string }): Promise<void> {
    await this.markResearchFailed(runId, RaceOpponentFindingKind.opponent)
  }

  // A pass's work belongs to one run, and a run that superseded it took the same
  // input over in the same transaction (`AgentsService.supersede`), so it is the
  // run that will actually produce the artifact. Anything else — a run for
  // another campaign, or one whose predecessor is not this row's — is not this
  // row's to write.
  private async ownsRow(
    run: { runId: string; organizationSlug: string },
    boundRunId: string | null,
  ): Promise<boolean> {
    if (boundRunId === null) {
      // start() binds the claim and the run in one transaction, so a live run
      // always has its row naming it. A row with no run is one whose claim never
      // got a run bound, which is the caller's rollback's business, not this
      // run's artifact.
      return false
    }
    if (boundRunId === run.runId) return true
    const [bound, self] = await Promise.all([
      this.client.agentRun.findUnique({
        where: { id: boundRunId },
        select: { status: true, agentName: true, organizationSlug: true },
      }),
      this.client.agentRun.findUnique({
        where: { id: run.runId },
        select: { agentName: true, organizationSlug: true },
      }),
    ])
    return (
      bound?.status === AgentRunStatus.superseded &&
      bound.agentName === self?.agentName &&
      bound.organizationSlug === run.organizationSlug &&
      self?.organizationSlug === run.organizationSlug
    )
  }

  // The pass completed, on whichever engine ran it: the one emission, so both
  // completion paths can never drift in the event, its properties or its
  // timing. Fire-and-forget telemetry: a Segment hiccup must not fail the
  // persist or requeue the message.
  private trackSelfResearchCompleted(
    research: { campaignId: number; campaign: { userId: number } },
    reachable: ReachableFinding[],
  ): void {
    void this.analytics
      .track(
        research.campaign.userId,
        EVENTS.RaceOpponent.SelfResearchCompleted,
        { campaignId: research.campaignId, findingCount: reachable.length },
      )
      .catch(() => undefined)
  }

  // Opponent findings just persisted; generate contrasts now so they are ready
  // when the candidate opens the page — nothing else triggers the engine. The
  // engine is idempotent (unique [campaignId, findingId]), so a replayed
  // callback re-runs cleanly. Await-and-swallow: contrasts are derived from
  // already-saved findings, so a contrast fault must not fail the persist or
  // requeue the run (a redelivery would re-run this same idempotent path).
  private async generateContrasts(campaignId: number): Promise<void> {
    try {
      await this.contrastEngine.generate(campaignId)
    } catch (err) {
      this.logger.error(
        { err, campaignId },
        'auto contrast generation failed after opponent research',
      )
    }
  }

  private kindForExperiment(
    experimentType: string,
  ): RaceOpponentFindingKind | null {
    if (experimentType === SELF_RESEARCH) {
      return RaceOpponentFindingKind.self
    }
    if (experimentType === OPPONENT_RESEARCH) {
      return RaceOpponentFindingKind.opponent
    }
    return null
  }

  // markResearchFailed wrapped so a DB fault here can't mask the real error
  // (which we still rethrow) — experimentRuns.markFailed is what flips the run
  // terminal, so the consumer's terminal-status guard bounds redelivery.
  private async safeMarkResearchFailed(
    runId: string,
    kind: RaceOpponentFindingKind,
  ): Promise<void> {
    await this.markResearchFailed(runId, kind).catch((err: unknown) => {
      this.logger.error(
        { err, runId },
        'markResearchFailed threw; research row may remain running',
      )
    })
  }

  private parseFindings(
    runId: string,
    kind: RaceOpponentFindingKind,
    rawFindings: Record<string, unknown>[],
  ): ParsedFinding[] {
    const schema =
      kind === RaceOpponentFindingKind.self
        ? SelfFindingSchema
        : OpponentFindingSchema
    const findings: ParsedFinding[] = []
    let dropped = 0
    for (const rawFinding of rawFindings) {
      const result = schema.safeParse(rawFinding)
      if (result.success) {
        findings.push(result.data)
      } else {
        dropped += 1
      }
    }
    if (dropped > 0) {
      this.logger.warn(
        { runId, kind, dropped, kept: findings.length },
        'dropped research findings failing per-item validation',
      )
    }
    return findings
  }

  // Reachability gate: every kept finding's source_url must resolve to a public
  // host and return < 400. Unreachable findings are dropped (sourced-or-silent
  // extends to "the source must actually exist"). De-duped per URL within a run.
  // Dataset references (e.g. 'l2:...') are NOT http(s) and skip the network
  // check — grounding is the broker's anti-fabrication gate, so they persist
  // with sourceReachableAt set at persist without a fetch.
  private async dropUnreachable(
    findings: ParsedFinding[],
  ): Promise<ReachableFinding[]> {
    const networkUrls = [
      ...new Set(
        findings.map((f) => f.source_url).filter((u) => !this.isDatasetRef(u)),
      ),
    ]
    const reachableAt = new Map<string, Date | null>()
    await Promise.all(
      networkUrls.map(async (url) => {
        reachableAt.set(url, await this.checkReachable(url))
      }),
    )

    const kept: ReachableFinding[] = []
    let dropped = 0
    for (const finding of findings) {
      if (this.isDatasetRef(finding.source_url)) {
        kept.push({ ...finding, sourceReachableAt: new Date() })
        continue
      }
      const at = reachableAt.get(finding.source_url) ?? null
      if (at) {
        kept.push({ ...finding, sourceReachableAt: at })
      } else {
        dropped += 1
      }
    }
    if (dropped > 0) {
      this.logger.warn(
        { dropped, kept: kept.length },
        'dropped research findings with unreachable source_url',
      )
    }
    return kept
  }

  // A dataset reference uses a non-http(s) scheme (e.g. 'l2:...'). Web findings
  // always match ^https?:// per the artifact contract, so scheme is the
  // discriminator — never a network check on an opaque dataset URI.
  private isDatasetRef(sourceUrl: string): boolean {
    return DATASET_SOURCE_SCHEMES.some((scheme) =>
      sourceUrl.toLowerCase().startsWith(scheme),
    )
  }

  // Returns the verification timestamp when the URL is reachable, else null.
  // Uses the SSRF-safe agent (the same one verify-live uses): a finding URL is
  // attacker-influenced agent output, so it must not be able to reach internal
  // hosts. A non-http(s) or unparseable URL is treated as unreachable.
  protected async checkReachable(url: string): Promise<Date | null> {
    let hostname: string
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null
      }
      hostname = parsed.hostname
    } catch {
      return null
    }

    try {
      await assertPublicHostname(hostname)
      const res = await axios.get(url, {
        timeout: REACHABILITY_TIMEOUT_MS,
        validateStatus: () => true,
        maxRedirects: 5,
        httpAgent: new http.Agent({ lookup: ssrfSafeLookup }),
        httpsAgent: new https.Agent({ lookup: ssrfSafeLookup }),
      })
      return res.status < 400 ? new Date() : null
    } catch (error) {
      const code =
        error instanceof AxiosError ? (error.code ?? error.message) : 'unknown'
      this.logger.debug({ url, code }, 'research source unreachable')
      return null
    }
  }

  // Idempotent replace-on-persist keyed by the research row: delete its existing
  // findings and re-insert in one transaction, then stamp the row completed.
  // A replayed callback (same runId) re-runs cleanly without duplicating.
  // draftedResponse is self-research only; opponent findings carry none.
  private async replaceFindings(
    researchId: number,
    findings: ReachableFinding[],
    opponentRunId?: string,
  ): Promise<boolean> {
    return this.client.$transaction(async (tx) => {
      const completed = {
        status: RaceOpponentResearchStatus.completed,
        completedAt: new Date(),
        // The attempt cap bounds consecutive failures, not successful refreshes.
        attempts: 0,
      }
      // Check ownership after asynchronous URL checks, before changing findings.
      if (opponentRunId) {
        const { count } = await tx.raceOpponentResearch.updateMany({
          where: {
            id: researchId,
            runId: opponentRunId,
            status: { in: ACTIVE_OPPONENT_RESEARCH_STATUSES },
          },
          data: completed,
        })
        if (count === 0) return false
      }
      await tx.raceOpponentFinding.deleteMany({ where: { researchId } })
      if (findings.length > 0) {
        await tx.raceOpponentFinding.createMany({
          data: findings.map((f) => ({
            researchId,
            claim: f.claim,
            sourceUrl: f.source_url,
            sourceExtract: f.source_extract,
            sourceTitle: f.source_title ?? null,
            sourceReachableAt: f.sourceReachableAt,
            category: f.category,
            occurredAt: this.parseOccurredAt(f.occurred_at),
            draftedResponse:
              'drafted_response' in f ? f.drafted_response : null,
          })),
        })
      }
      if (!opponentRunId) {
        await tx.raceOpponentResearch.update({
          where: { id: researchId },
          data: completed,
        })
      }
      return true
    })
  }

  private parseOccurredAt(raw: string | null | undefined): Date | null {
    if (!raw) return null
    const parsed = parseISO(raw)
    return isValid(parsed) ? parsed : null
  }

  private async markResearchFailed(
    runId: string,
    kind: RaceOpponentFindingKind,
  ): Promise<void> {
    await this.model.updateMany({
      where: {
        runId,
        kind,
        ...(kind === RaceOpponentFindingKind.opponent && {
          status: { in: ACTIVE_OPPONENT_RESEARCH_STATUSES },
        }),
      },
      data: { status: RaceOpponentResearchStatus.failed },
    })
  }
}
