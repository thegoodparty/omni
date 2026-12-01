import { Injectable, NotFoundException } from '@nestjs/common'
import { formatISO } from 'date-fns'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import {
  findExistingOrdinancesArtifact,
  FindExistingOrdinancesOutputSchema,
} from '../findExistingOrdinancesAgent/findExistingOrdinances.schema'
import {
  OrdinanceArtifact,
  OrdinanceArtifactSchema,
} from '../schemas/ordinanceArtifact.schema'

@Injectable()
export class OrdinanceCodeReadService extends createPrismaBase(
  MODELS.OrdinanceCodeRecord,
) {
  constructor(private readonly s3: S3Service) {
    super()
  }

  // Non-owners get the same 404 as a missing record so the endpoint does not
  // leak which organizations exist — same posture as GET /organizations/:slug.
  async getForOwner(userId: number, organizationSlug: string) {
    const record = await this.findFirst({
      where: { organizationSlug, organization: { ownerId: userId } },
    })
    if (!record) {
      throw new NotFoundException('Ordinance code record not found')
    }
    return record
  }

  // The artifact behind a record, for the fields the record itself does not
  // keep (its `toc` most of all). A record's provenance is either engine's: a
  // PMF Engine run published its artifact to S3 and kept the coordinates, a
  // gp-api run keeps the model's output on its own row, and a record can carry
  // either. Null when there is nothing to read — a record whose producing run
  // was pruned, or an artifact that no longer parses
  // (docs/adr/2026-12-01-ordinances-keep-one-record-and-read-either-engine.md).
  async readArtifact(record: {
    artifactBucket: string | null
    artifactKey: string | null
    agentRunId: string | null
    // The artifact's own clock, which `persistRecord` wrote from
    // `generated_at`. Preferred over the run's creation time so a rebuilt
    // artifact is the one the record already reflects.
    verifiedAt?: Date
  }): Promise<OrdinanceArtifact | null> {
    if (record.artifactBucket && record.artifactKey) {
      const raw = await this.s3.getFile(
        record.artifactBucket,
        record.artifactKey,
      )
      if (!raw) return null
      const parsed = OrdinanceArtifactSchema.safeParse(parseJson(raw))
      return parsed.success ? parsed.data : null
    }
    if (!record.agentRunId) return null

    const run = await this.client.agentRun.findUnique({
      where: { id: record.agentRunId },
      select: { artifact: true, createdAt: true, organizationSlug: true },
    })
    // The row holds the model's output, which is the artifact minus the three
    // fields gp-api fills in, so it is completed the same way `onArtifact`
    // completes it.
    const output = FindExistingOrdinancesOutputSchema.safeParse(run?.artifact)
    if (!run || !output.success) return null
    return findExistingOrdinancesArtifact(output.data, {
      runId: record.agentRunId,
      organizationSlug: run.organizationSlug,
      generatedAt: formatISO(record.verifiedAt ?? run.createdAt),
    })
  }
}

const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}
