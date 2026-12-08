import type { ExperimentRunStatus } from '@goodparty_org/contracts'
import {
  AgentRunStatus,
  type AgentRun,
  type PrismaClient,
} from '../../generated/prisma'
import {
  findArchivedAgentRun,
  type StaffAgentRun,
} from './archivedAgentRuns.util'

// The staff surface speaks one vocabulary, and it is the retired engine's
// `ExperimentRunStatus`. Only native runs can own new work.
export const COMPLIANCE_SETUP_AGENT = 'compliance_setup'

export type ComplianceRunReads = Pick<PrismaClient, '$queryRaw' | 'agentRun'>

// `AgentRun` names its statuses in lower case; the staff surface speaks the
// upper-case vocabulary, so normalize at the read.
export const PMF_STATUS_BY_AGENT_STATUS: Record<
  AgentRunStatus,
  ExperimentRunStatus
> = {
  [AgentRunStatus.queued]: 'QUEUED',
  [AgentRunStatus.running]: 'RUNNING',
  [AgentRunStatus.completed]: 'COMPLETED',
  [AgentRunStatus.failed]: 'FAILED',
  [AgentRunStatus.superseded]: 'SUPERSEDED',
}

// The reverse map. AWAITING_RESUME has no gp-api equivalent (those runs are
// retried by pg-boss, never parked), so it maps to nothing and a filter on it
// must match no agent run at all.
const AGENT_STATUS_BY_PMF_STATUS: Partial<
  Record<ExperimentRunStatus, AgentRunStatus>
> = {
  QUEUED: AgentRunStatus.queued,
  RUNNING: AgentRunStatus.running,
  COMPLETED: AgentRunStatus.completed,
  FAILED: AgentRunStatus.failed,
  SUPERSEDED: AgentRunStatus.superseded,
}

export const agentStatusesFor = (
  status: ExperimentRunStatus,
): AgentRunStatus[] => {
  const agentStatus = AGENT_STATUS_BY_PMF_STATUS[status]
  return agentStatus ? [agentStatus] : []
}

export type ComplianceRunRef =
  | { engine: 'pmf'; run: StaffAgentRun }
  | { engine: 'gp-api'; run: AgentRun }

// IDs remain the ones each engine issued. Staff detail checks the archive
// first, then falls through to native compliance runs.
export const findComplianceRun = async (
  reads: ComplianceRunReads,
  runId: string,
): Promise<ComplianceRunRef | null> => {
  const onPmf = await findArchivedAgentRun(reads, runId)
  if (onPmf) return { engine: 'pmf', run: onPmf }

  const onGpApi = await reads.agentRun.findFirst({
    where: { id: runId, agentName: COMPLIANCE_SETUP_AGENT },
  })
  return onGpApi ? { engine: 'gp-api', run: onGpApi } : null
}

// The staff 10DLC surfaces resolve the filing's saved ID. Native status wins
// if both stores return it; detail uses archive precedence instead.
export const findComplianceRunStatuses = async (
  reads: ComplianceRunReads,
  runIds: string[],
): Promise<Map<string, ExperimentRunStatus>> => {
  const statuses = new Map<string, ExperimentRunStatus>()
  if (runIds.length === 0) return statuses

  const [onPmf, onGpApi] = await Promise.all([
    reads.$queryRaw<{ runId: string; status: ExperimentRunStatus }[]>`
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

const resumeAttemptsOf = (input: unknown): number => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return 0
  }
  const record: Record<string, unknown> = { ...input }
  const attempts = record['resumeAttempts'] ?? record['resume_attempts']
  return typeof attempts === 'number' ? attempts : 0
}

const durationSecondsOf = (run: AgentRun): number | null =>
  run.startedAt && run.finishedAt
    ? Math.round((run.finishedAt.getTime() - run.startedAt.getTime()) / 1000)
    : null

// Normalize native runs into the same staff wire shape as archived runs.
export const toStaffAgentRun = (run: AgentRun): StaffAgentRun => ({
  runId: run.id,
  organizationSlug: run.organizationSlug,
  experimentType: COMPLIANCE_SETUP_AGENT,
  status: PMF_STATUS_BY_AGENT_STATUS[run.status],
  params: run.input,
  artifactBucket: null,
  artifactKey: null,
  durationSeconds: durationSecondsOf(run),
  costUsd: null,
  error: run.error,
  stage: null,
  dataQuality: null,
  resumeScheduledFor: null,
  resumeAttempts: resumeAttemptsOf(run.input),
  createdAt: run.createdAt,
  updatedAt: run.updatedAt,
})
