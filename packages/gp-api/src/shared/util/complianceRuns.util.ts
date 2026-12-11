import {
  AgentRunStatus,
  type PrismaClient,
} from '../../generated/prisma'

// Native compliance runs and the private staff archive name the same filing
// work. The staff vocabulary is upper case; `AgentRun` stores it lower case, so
// normalize at the read.
export const COMPLIANCE_SETUP_AGENT = 'compliance_setup'

export type ComplianceRunStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'AWAITING_RESUME'
  | 'COMPLETED'
  | 'FAILED'
  | 'SUPERSEDED'

export type ComplianceRunReads = Pick<PrismaClient, '$queryRaw' | 'agentRun'>

export const PMF_STATUS_BY_AGENT_STATUS: Record<
  AgentRunStatus,
  ComplianceRunStatus
> = {
  [AgentRunStatus.queued]: 'QUEUED',
  [AgentRunStatus.running]: 'RUNNING',
  [AgentRunStatus.completed]: 'COMPLETED',
  [AgentRunStatus.failed]: 'FAILED',
  [AgentRunStatus.superseded]: 'SUPERSEDED',
}

// The staff 10DLC surfaces resolve the filing's saved ID. Native status wins
// if both stores return it.
export const findComplianceRunStatuses = async (
  reads: ComplianceRunReads,
  runIds: string[],
): Promise<Map<string, ComplianceRunStatus>> => {
  const statuses = new Map<string, ComplianceRunStatus>()
  if (runIds.length === 0) return statuses

  const [onPmf, onGpApi] = await Promise.all([
    reads.$queryRaw<{ runId: string; status: ComplianceRunStatus }[]>`
      SELECT run_id AS "runId", status
      FROM staff_agent_history.archived_run
      WHERE run_id = ANY(${runIds}::text[])
    `,
    reads.agentRun.findMany({
      where: { id: { in: runIds }, agentName: COMPLIANCE_SETUP_AGENT },
      select: { id: true, status: true },
    }),
  ])

  onPmf.forEach((run) => statuses.set(run.runId, run.status))
  onGpApi.forEach((run) =>
    statuses.set(run.id, PMF_STATUS_BY_AGENT_STATUS[run.status]),
  )
  return statuses
}
