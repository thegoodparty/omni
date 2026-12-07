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

  // The record omits the table of contents. Prefer the linked run’s
  // artifact; rows that only have file coordinates read S3 instead.
  // Return null if the run is missing or the artifact will not parse.
  async readArtifactToc(record: {
    artifactBucket: string | null
    artifactKey: string | null
    agentRunId: string | null
  }): Promise<OrdinanceTocEntry[] | null> {
    if (record.artifactBucket && record.artifactKey) {
      const raw = await this.s3.getFile(
        record.artifactBucket,
        record.artifactKey,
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
