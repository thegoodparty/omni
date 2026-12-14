import { Injectable } from '@nestjs/common'
import { formatISO, isBefore, min, parseISO } from 'date-fns'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import type { OrdinanceArtifact } from '../schemas/ordinanceArtifact.schema'
import {
  FindExistingOrdinancesOutput,
  findExistingOrdinancesArtifact,
} from '../findExistingOrdinancesAgent/findExistingOrdinances.schema'

import {
  lockOrdinanceCode,
  ordinanceCodeArtifactFields,
} from './ordinanceCodeRecord.util'

// One producing run.
type ProducingRun = {
  runId: string
  organizationSlug: string
  createdAt: Date
}

@Injectable()
export class OrdinanceCodePersistService extends createPrismaBase(
  MODELS.OrdinanceCodeRecord,
) {
  // `onArtifact` for `find_existing_ordinances`. The artifact is completed here
  // rather than by the model.
  //
  // `onArtifact` can run twice for one run (a crash after it, before the run is
  // marked complete). The artifact is dated from the run's own start below, so
  // a replay rebuilds the identical artifact and the guards in `persistRecord`
  // make the second call a no-op.
  async onAgentArtifact(
    run: { runId: string; organizationSlug: string },
    output: FindExistingOrdinancesOutput,
  ): Promise<void> {
    const agentRun = await this.client.agentRun.findUnique({
      where: { id: run.runId },
      select: { createdAt: true, organizationSlug: true },
    })
    if (!agentRun) {
      throw new Error(`no agent run ${run.runId} to persist an ordinance for`)
    }
    // The org is the row's, not the input's: a run whose stored input names
    // another org is a bug upstream, and writing its record under that org
    // would hand one org another org's code.
    if (agentRun.organizationSlug !== run.organizationSlug) {
      throw new Error(
        `run ${run.runId} belongs to org ${agentRun.organizationSlug}, ` +
          `not ${run.organizationSlug}`,
      )
    }
    const artifact = findExistingOrdinancesArtifact(output, {
      runId: run.runId,
      organizationSlug: agentRun.organizationSlug,
      generatedAt: formatISO(agentRun.createdAt),
    })
    await this.persistRecord(
      {
        runId: run.runId,
        organizationSlug: agentRun.organizationSlug,
        createdAt: agentRun.createdAt,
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
      await lockOrdinanceCode(tx, source.organizationSlug)
      const existing = await tx.ordinanceCodeRecord.findUnique({
        where: { organizationSlug: source.organizationSlug },
        select: {
          agentRunId: true,
          experimentRunId: true,
          sourceRunCreatedAt: true,
          codeFound: true,
          supersededNote: true,
        },
      })

      // A redelivery, or a second onArtifact, replays a result the record
      // already reflects. Checked on the run id alone, not on which column
      // holds it: a record written before this migration names the other run
      // table.
      if (
        existing &&
        (existing.agentRunId === source.runId ||
          existing.experimentRunId === source.runId)
      ) {
        return
      }

      // An older run's late result must never overwrite what a newer run
      // already verified. Compare dispatch times run-to-run —
      // `sourceRunCreatedAt` holds the producing run's start, so no read
      // reaches a run table.
      if (
        existing?.sourceRunCreatedAt &&
        isBefore(source.createdAt, existing.sourceRunCreatedAt)
      ) {
        this.logger.info(
          {
            runId: source.runId,
            organizationSlug: source.organizationSlug,
            runCreatedAt: source.createdAt,
            recordRunCreatedAt: existing.sourceRunCreatedAt,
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
        ...ordinanceCodeArtifactFields(artifact),
        // The agent keeps its artifact on its own run row, so a record this
        // path writes publishes nothing to a bucket.
        artifactBucket: null,
        artifactKey: null,
        // Clamp to now: an agent-authored future timestamp must not freeze the
        // org out of its refresh cycle by pushing verifiedAt past every cutoff.
        verifiedAt: min([parseISO(artifact.generated_at), new Date()]),
        // Every link moves together: a record written before this migration
        // names a run of the other table, and leaving that in place would credit
        // a run that produced none of what the record now holds.
        agentRunId: source.runId,
        experimentRunId: null,
        sourceRunCreatedAt: source.createdAt,
        tocSourceRunId: source.runId,
        supersededNote: null,
      }

      const { id: ordinanceCodeRecordId } = await tx.ordinanceCodeRecord.upsert(
        {
          where: { organizationSlug: source.organizationSlug },
          create: { organizationSlug: source.organizationSlug, ...data },
          update: data,
          select: { id: true },
        },
      )
      if (existing) {
        await tx.ordinanceCodeTocEntry.deleteMany({
          where: { ordinanceCodeRecordId },
        })
      }
      if (artifact.toc?.length) {
        await tx.ordinanceCodeTocEntry.createMany({
          data: artifact.toc.map(({ title, number }, ordinal) => ({
            ordinanceCodeRecordId,
            ordinal,
            title,
            number: number ?? null,
          })),
        })
      }
    })
  }
}
