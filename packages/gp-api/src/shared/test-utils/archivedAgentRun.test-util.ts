import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@/generated/prisma'

export const seedArchivedAgentRun = async (
  client: Pick<PrismaClient, '$executeRaw'>,
  organizationSlug: string,
  {
    runId = randomUUID(),
    experimentType = 'compliance_setup',
    status = 'COMPLETED',
    params = {},
    artifactBucket = null,
    artifactKey = null,
    createdAt = new Date(),
  }: {
    runId?: string
    experimentType?: string
    status?:
      | 'QUEUED'
      | 'RUNNING'
      | 'AWAITING_RESUME'
      | 'COMPLETED'
      | 'FAILED'
      | 'SUPERSEDED'
    params?: Prisma.InputJsonObject
    artifactBucket?: string | null
    artifactKey?: string | null
    createdAt?: Date
  } = {},
) => {
  await client.$executeRaw`
    INSERT INTO staff_agent_history.archived_run (
      run_id, organization_slug, experiment_type, status, params,
      dispatch_generation, priority, artifact_bucket, artifact_key,
      resume_attempts, created_at, updated_at
    ) VALUES (
      ${runId}, ${organizationSlug}, ${experimentType}, ${status},
      ${JSON.stringify(params)}::jsonb, 'legacy', 'DEFAULT',
      ${artifactBucket}, ${artifactKey}, 0,
      ${createdAt.toISOString()}::timestamp, ${createdAt.toISOString()}::timestamp
    )
  `
  return { runId, createdAt }
}
