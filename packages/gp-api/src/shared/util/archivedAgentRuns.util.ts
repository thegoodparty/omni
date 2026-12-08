import type { AgentRun as StaffRunWire } from '@goodparty_org/contracts'
import { Prisma, type AgentRun, type PrismaClient } from '@/generated/prisma'

export type StaffAgentRun = Omit<StaffRunWire, 'params'> & {
  params: AgentRun['input']
}

type ArchiveReads = Pick<PrismaClient, '$queryRaw'>

export const archivedRunColumns = Prisma.sql`
  run_id AS "runId", organization_slug AS "organizationSlug",
  experiment_type AS "experimentType", status, params,
  artifact_bucket AS "artifactBucket", artifact_key AS "artifactKey",
  duration_seconds AS "durationSeconds", cost_usd AS "costUsd", error, stage,
  data_quality AS "dataQuality", resume_scheduled_for AS "resumeScheduledFor",
  resume_attempts AS "resumeAttempts", created_at AS "createdAt",
  updated_at AS "updatedAt"
`

export const findArchivedAgentRun = async (
  client: ArchiveReads,
  runId: string,
): Promise<StaffAgentRun | null> => {
  const [run] = await client.$queryRaw<StaffAgentRun[]>`
    SELECT ${archivedRunColumns}
    FROM staff_agent_history.archived_run
    WHERE run_id = ${runId}
  `
  return run ?? null
}

export const hasArchivedAgentRun = async (
  client: ArchiveReads,
  runId: string,
): Promise<boolean> => {
  const [row] = await client.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM staff_agent_history.archived_run WHERE run_id = ${runId}
    ) AS found
  `
  return row?.found ?? false
}
