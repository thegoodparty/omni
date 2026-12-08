import { Injectable, NotFoundException } from '@nestjs/common'
import { z } from 'zod'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { OrdinanceArtifactSchema } from '../schemas/ordinanceArtifact.schema'

// The one field of a native run's artifact this read is asked for. A gp-api
// run stores its own output on the AgentRun row rather than publishing an
// OrdinanceArtifact, so only the table of contents is read from it, in the
// shape both artifacts share.
const OrdinanceArtifactTocSchema = z.object({
  toc: z
    .array(z.object({ title: z.string(), number: z.string().optional() }))
    .optional(),
})

export interface OrdinanceTocEntry {
  title: string
  number?: string
}

const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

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

  // The table of contents behind a record, which the record itself does not
  // keep. A record's provenance is either engine's: a PMF Engine run published
  // an OrdinanceArtifact to S3 and the record kept the coordinates, while a
  // gp-api run keeps its own output on the AgentRun row and writes no pointer.
  //
  // Reading both is what keeps a record readable across a rollback: after a
  // revert the record may still name a native run whose pointers are null, and
  // a reader that only went to S3 would read a null key
  // (docs/adr/2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md).
  // Null when there is nothing to read — a record whose producing run was
  // pruned, or an artifact that no longer parses.
  async readArtifactToc(record: {
    artifactBucket: string | null
    artifactKey: string | null
    agentRunId: string | null
  }): Promise<OrdinanceTocEntry[] | null> {
    if (record.artifactBucket && record.artifactKey) {
      const raw = await this.s3.getFile(
        record.artifactBucket,
        record.artifactKey,
        { redactErrors: true },
      )
      if (!raw) return null
      const parsed = OrdinanceArtifactSchema.safeParse(parseJson(raw))
      return parsed.success && parsed.data.toc?.length ? parsed.data.toc : null
    }
    if (!record.agentRunId) return null

    const run = await this.client.agentRun.findUnique({
      where: { id: record.agentRunId },
      select: { artifact: true },
    })
    const parsed = OrdinanceArtifactTocSchema.safeParse(run?.artifact)
    return parsed.success && parsed.data.toc?.length ? parsed.data.toc : null
  }
}
