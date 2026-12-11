import { AgentRunStatus, type PrismaClient } from '../../generated/prisma'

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

// Which store holds a saved run ID. Staff detail pages read native rows only,
// so a caller that is about to link to one has to know whether the ID resolves
// there at all.
export type ComplianceRunStores = {
  status: ComplianceRunStatus
  native: boolean
}

// The staff 10DLC surfaces resolve the filing's saved ID. Native status wins
// if both stores return it, and the row records whether that status came from
// a native run so a link can tell a readable run from an archived one.
export const findComplianceRunStores = async (
  reads: ComplianceRunReads,
  runIds: string[],
): Promise<Map<string, ComplianceRunStores>> => {
  const stores = new Map<string, ComplianceRunStores>()
  if (runIds.length === 0) return stores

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

  onPmf.forEach((run) =>
    stores.set(run.runId, { status: run.status, native: false }),
  )
  onGpApi.forEach((run) =>
    stores.set(run.id, {
      status: PMF_STATUS_BY_AGENT_STATUS[run.status],
      native: true,
    }),
  )
  return stores
}

// Status only, for callers that render it and never link to a run page.
export const findComplianceRunStatuses = async (
  reads: ComplianceRunReads,
  runIds: string[],
): Promise<Map<string, ComplianceRunStatus>> => {
  const stores = await findComplianceRunStores(reads, runIds)
  return new Map(
    [...stores].map(([runId, held]) => [runId, held.status] as const),
  )
}
