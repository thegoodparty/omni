import { Injectable } from '@nestjs/common'
import { formatISO, isBefore, min, parseISO } from 'date-fns'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import {
  ExperimentRun,
  ExperimentRunStatus,
  OrdinanceConfidence,
  OrdinanceDataQuality,
  OrdinanceHostType,
} from '@/generated/prisma'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { FIND_EXISTING_ORDINANCES } from '../ordinances.constants'
import { ORDINANCE_EVIDENCE_TOOLS } from '../findExistingOrdinancesAgent/ordinanceEvidence'
import {
  contradictionWithInput,
  countyCheckConflict,
  countyCheckFor,
  metaCommentaryConflict,
  townshipConflict,
  townshipEvidenceFor,
} from '../findExistingOrdinancesAgent/classifyJurisdiction.tool'
import { boundObserved, observedToolResultsFromParts } from '@/agents/aiSdkLoop'
import {
  type FindExistingOrdinancesOutput,
  FindExistingOrdinancesInputSchema,
  findExistingOrdinancesArtifact,
} from '../findExistingOrdinancesAgent/findExistingOrdinances.schema'
import {
  OrdinanceArtifact,
  OrdinanceArtifactSchema,
} from '../schemas/ordinanceArtifact.schema'

const DATA_QUALITY_BY_ARTIFACT: Record<
  OrdinanceArtifact['data_quality'],
  OrdinanceDataQuality
> = {
  ok: OrdinanceDataQuality.OK,
  partial: OrdinanceDataQuality.PARTIAL,
  uncodified: OrdinanceDataQuality.UNCODIFIED,
  not_found: OrdinanceDataQuality.NOT_FOUND,
  ambiguous: OrdinanceDataQuality.AMBIGUOUS,
}

const CONFIDENCE_BY_ARTIFACT: Record<
  OrdinanceArtifact['confidence'],
  OrdinanceConfidence
> = {
  high: OrdinanceConfidence.HIGH,
  medium: OrdinanceConfidence.MEDIUM,
  low: OrdinanceConfidence.LOW,
}

const HOST_TYPE_BY_ARTIFACT: Record<
  NonNullable<OrdinanceArtifact['code_source']>['host_type'],
  OrdinanceHostType
> = {
  municode: OrdinanceHostType.MUNICODE,
  ecode360: OrdinanceHostType.ECODE360,
  american_legal: OrdinanceHostType.AMERICAN_LEGAL,
  codepublishing: OrdinanceHostType.CODEPUBLISHING,
  encodeplus: OrdinanceHostType.ENCODEPLUS,
  municipalcodeonline: OrdinanceHostType.MUNICIPALCODEONLINE,
  city_gov: OrdinanceHostType.CITY_GOV,
  other: OrdinanceHostType.OTHER,
}

const mapCodeSource = (source: OrdinanceArtifact['code_source']) =>
  source
    ? {
        hostType: HOST_TYPE_BY_ARTIFACT[source.host_type],
        url: source.url,
        editionOrDate: source.edition_or_date ?? null,
        clientId: source.client_id ?? null,
        productId: source.product_id ?? null,
      }
    : {
        hostType: null,
        url: null,
        editionOrDate: null,
        clientId: null,
        productId: null,
      }

// Serializes the read-guard-write below per organization: two results for
// the same org arriving concurrently (cron + signup dispatches completing
// together) must not interleave the ordering/never-regress guards.
const ORDINANCE_PERSIST_ADVISORY_LOCK_KEY = 71_882_301

// One producing run, whichever engine ran it. The two tables' ids share one
// namespace here because both columns exist at once and a replay of either is
// "the run this record already reflects".
type ProducingRun = {
  runId: string
  organizationSlug: string
  createdAt: Date
  // The published artifact's coordinates. Absent on a gp-api run, whose
  // artifact is the AgentRun row's own JSON.
  artifactBucket?: string
  artifactKey?: string
  agentRunId: string | null
  experimentRunId: string | null
}

// The runs a record can point at, both engines included, as their own rows.
type ProducingRunLinks = {
  agentRunId: string | null
  experimentRunId: string | null
  agentRun: { createdAt: Date } | null
  experimentRun: { createdAt: Date } | null
}

// A record can carry BOTH links: a revert deploys code that writes
// `experimentRunId` and never touches `agent_run_id`, so after a roll-forward
// the old agent link is still set. Reading the pair as one provenance cannot
// assume the agent link is the current one — it takes the later dispatch, which
// is the same rule the older-run guard applies to a single link. Returns the
// linked runs by id so a caller can both guard on them and clear the stale one.
const linkedRunsOf = (
  existing: ProducingRunLinks,
): { runId: string; createdAt: Date; engine: 'agent' | 'experiment' }[] => [
  ...(existing.agentRunId !== null && existing.agentRun
    ? [
        {
          runId: existing.agentRunId,
          createdAt: existing.agentRun.createdAt,
          engine: 'agent' as const,
        },
      ]
    : []),
  ...(existing.experimentRunId !== null && existing.experimentRun
    ? [
        {
          runId: existing.experimentRunId,
          createdAt: existing.experimentRun.createdAt,
          engine: 'experiment' as const,
        },
      ]
    : []),
]

// The run that produced the record: the later of its links. Never assume one
// engine, because a revert-era write leaves the other engine's link in place
// (docs/adr/2026-12-01-ordinance-agent-runs-on-gp-api.md).
const producingRunOf = (existing: ProducingRunLinks | null) =>
  existing
    ? (linkedRunsOf(existing).sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      )[0] ?? null)
    : null

// Both engines' artifact ingest, in one place: whatever the source, the record
// is written by the same guards, so a flip of the engine switch changes nothing
// about what lands in the table.
@Injectable()
export class OrdinanceCodePersistService extends createPrismaBase(
  MODELS.OrdinanceCodeRecord,
) {
  constructor(
    private readonly s3: S3Service,
    private readonly experimentRuns: ExperimentRunsService,
  ) {
    super()
  }

  // Queue-consumer hook (raceOpponentPersist contract): the PMF Engine's path.
  // No-op for any other experiment type or non-COMPLETED status; a missing or
  // unpersistable artifact marks the run FAILED and rethrows so the failure
  // surfaces, with redelivery bounded by the consumer's terminal-status guard.
  async onExperimentRunCompleted(run: ExperimentRun): Promise<void> {
    if (
      run.experimentType !== FIND_EXISTING_ORDINANCES ||
      run.status !== ExperimentRunStatus.COMPLETED
    ) {
      return
    }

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
      const artifact = OrdinanceArtifactSchema.parse(JSON.parse(raw))
      await this.persistRecord(
        {
          runId: run.runId,
          organizationSlug: run.organizationSlug,
          createdAt: run.createdAt,
          artifactBucket: run.artifactBucket,
          artifactKey: run.artifactKey,
          agentRunId: null,
          experimentRunId: run.runId,
        },
        artifact,
      )
    } catch (error) {
      this.logger.error(
        {
          err: error,
          runId: run.runId,
          organizationSlug: run.organizationSlug,
        },
        'ordinance persist failed; marking run failed',
      )
      await this.experimentRuns.markFailed(
        run.runId,
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
  }

  // gp-api's engine: `onArtifact` for `find_existing_ordinances`. The artifact
  // is completed here rather than by the model, and the record keeps the run's
  // own row as its provenance instead of S3 coordinates — nothing is published
  // to a bucket on this engine.
  //
  // `onArtifact` can run twice for one run (a crash after it, before the run is
  // marked complete), and the same-run replay guard below is what makes the
  // second call a no-op.
  async onAgentArtifact(
    run: { runId: string; organizationSlug: string },
    output: FindExistingOrdinancesOutput,
  ): Promise<void> {
    const agentRun = await this.client.agentRun.findUnique({
      where: { id: run.runId },
      select: { createdAt: true, organizationSlug: true, input: true },
    })
    if (!agentRun) {
      throw new Error(`no agent run ${run.runId} to persist an ordinance for`)
    }
    // The output schema cannot see the input, so this is where the one
    // input-bound contradiction is refused: a state legislative office has no
    // municipal code, and the judge found a run report one anyway. The stored
    // input is the authority, not what the model echoed back.
    const storedInput = FindExistingOrdinancesInputSchema.safeParse(
      agentRun.input,
    )
    if (storedInput.success) {
      // The SAME proof submit used: the run's own tool results, read back from
      // its saved AgentMessage rows and bounded to the tools the check reads.
      // A prose-only rule here is weaker and different — it rejected artifacts
      // submit had accepted because the model's evidence text cited counties it
      // had excluded — and a post-submit failure is a worse outcome than the
      // refusal submit would have given the model.
      const observed = boundObserved(
        observedToolResultsFromParts(
          await this.client.agentMessage.findMany({
            where: { agentRunId: run.runId },
            orderBy: { index: 'asc' },
            select: { parts: true },
          }),
        ),
        ORDINANCE_EVIDENCE_TOOLS,
      )
      const conflict =
        townshipConflict(
          storedInput.data,
          output,
          townshipEvidenceFor(storedInput.data, observed),
        ) ??
        countyCheckConflict(
          storedInput.data,
          output,
          countyCheckFor(storedInput.data, observed),
        ) ??
        metaCommentaryConflict(output)
      if (conflict) throw new Error(conflict.problems.join(' '))
      // The prose-only check remains ONLY for what tool evidence cannot see: a
      // state-level seat, which is an input property rather than an observation.
      const stateSeat = contradictionWithInput(storedInput.data, {
        ...output,
        jurisdiction: { verified_evidence: '' },
      })
      if (stateSeat) throw new Error(stateSeat)
    }
    // The org is the row's, not the input's: the artifact's org is written from
    // the same input, so checking the artifact against that input would be
    // circular. A run whose stored input names another org is a bug upstream,
    // and writing its record under the input's slug would hand one org another
    // org's code.
    if (agentRun.organizationSlug !== run.organizationSlug) {
      throw new Error(
        `run ${run.runId} belongs to org ${agentRun.organizationSlug}, ` +
          `not ${run.organizationSlug}`,
      )
    }
    const artifact = findExistingOrdinancesArtifact(output, {
      runId: run.runId,
      organizationSlug: agentRun.organizationSlug,
      generatedAt: formatISO(new Date()),
    })
    await this.persistRecord(
      {
        runId: run.runId,
        organizationSlug: agentRun.organizationSlug,
        createdAt: agentRun.createdAt,
        agentRunId: run.runId,
        experimentRunId: null,
      },
      artifact,
    )
  }

  private async persistRecord(
    source: ProducingRun,
    artifact: OrdinanceArtifact,
  ): Promise<void> {
    // An artifactKey pointing at another run's or org's artifact must never
    // write this org's record, so refuse to persist unless the artifact was
    // generated for exactly this run and org.
    if (artifact.organization_slug !== source.organizationSlug) {
      throw new Error(
        `artifact org ${artifact.organization_slug} does not match ` +
          `run org ${source.organizationSlug}`,
      )
    }
    // the experiment contract sanctions 'unknown' when the runner env lacks
    // RUN_ID; only a concrete mismatching id indicates a mispointed artifact
    if (
      artifact.generated_for_run_id !== 'unknown' &&
      artifact.generated_for_run_id !== source.runId
    ) {
      throw new Error(
        `artifact run ${artifact.generated_for_run_id} does not match ` +
          `run ${source.runId}`,
      )
    }

    await this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ORDINANCE_PERSIST_ADVISORY_LOCK_KEY}::integer, hashtext(${source.organizationSlug})::integer)`
      const existing = await tx.ordinanceCodeRecord.findUnique({
        where: { organizationSlug: source.organizationSlug },
        include: {
          agentRun: { select: { createdAt: true } },
          experimentRun: { select: { createdAt: true } },
        },
      })

      // A redelivery, or a second onArtifact, replays a result the record
      // already reflects. Checked on the run id alone, not on which column
      // holds it: a revert-era write leaves the other engine's link set too.
      if (
        existing &&
        (existing.agentRunId === source.runId ||
          existing.experimentRunId === source.runId)
      ) {
        return
      }

      // An older run's late result must never overwrite what a newer run
      // already verified. Compare dispatched times run-to-run — verifiedAt is
      // agent-authored content time and lives on a different clock (the FKs are
      // SetNull, so a pruned producing run simply allows the write).
      const producingRun = existing ? producingRunOf(existing) : null
      if (
        existing &&
        producingRun &&
        isBefore(source.createdAt, producingRun.createdAt)
      ) {
        this.logger.info(
          {
            runId: source.runId,
            organizationSlug: source.organizationSlug,
            runCreatedAt: source.createdAt,
            recordRunCreatedAt: producingRun.createdAt,
          },
          'ordinance persist skipped: run older than current record',
        )
        return
      }

      // Never-regress: a found:false conclusion never erases found data.
      // Record why the current record was kept; the run link stays on the run
      // that actually found the code.
      if (existing?.codeFound && !artifact.code_found) {
        const supersededNote =
          `run ${source.runId} at ${artifact.generated_at} concluded ` +
          `${artifact.data_quality}; record retained`
        if (existing.supersededNote === supersededNote) return
        await tx.ordinanceCodeRecord.update({
          where: { organizationSlug: source.organizationSlug },
          data: { supersededNote },
        })
        return
      }

      const data = {
        codeFound: artifact.code_found,
        dataQuality: DATA_QUALITY_BY_ARTIFACT[artifact.data_quality],
        confidence: CONFIDENCE_BY_ARTIFACT[artifact.confidence],
        ...mapCodeSource(artifact.code_source),
        place: artifact.jurisdiction.place,
        state: artifact.jurisdiction.state,
        verifiedEvidence: artifact.jurisdiction.verified_evidence,
        artifactBucket: source.artifactBucket ?? null,
        artifactKey: source.artifactKey ?? null,
        // Clamp to now: an agent-authored future timestamp must not freeze the
        // org out of its refresh cycle by pushing verifiedAt past every cutoff.
        verifiedAt: min([parseISO(artifact.generated_at), new Date()]),
        // Exactly one engine's link survives a write. A revert-era build writes
        // one column and leaves the other alone, so the record can hold two;
        // this write names its own and clears the other, which is what keeps
        // the TOC read and the older-run guard resolving the same run.
        agentRunId: source.agentRunId,
        experimentRunId: source.experimentRunId,
        supersededNote: null,
      }

      await tx.ordinanceCodeRecord.upsert({
        where: { organizationSlug: source.organizationSlug },
        create: { organizationSlug: source.organizationSlug, ...data },
        update: data,
      })
    })
  }
}
