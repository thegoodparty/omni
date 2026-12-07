import {
  AgentRunStatus,
  ExperimentRunStatus,
  Prisma,
  type AgentRun,
  type ExperimentRun,
  type PrismaClient,
} from '../../generated/prisma'
import { isAfter } from 'date-fns'

// The staff surface speaks one vocabulary, and it is the retired engine's
// `ExperimentRunStatus`. Only native runs can own new work.
export const COMPLIANCE_SETUP_AGENT = 'compliance_setup'

export type ComplianceRunReads = Pick<
  PrismaClient,
  'experimentRun' | 'agentRun'
>

// `AgentRun` names its statuses in lower case; the staff surface speaks the
// upper-case vocabulary, so normalize at the read.
export const PMF_STATUS_BY_AGENT_STATUS: Record<
  AgentRunStatus,
  ExperimentRunStatus
> = {
  [AgentRunStatus.queued]: ExperimentRunStatus.QUEUED,
  [AgentRunStatus.running]: ExperimentRunStatus.RUNNING,
  [AgentRunStatus.completed]: ExperimentRunStatus.COMPLETED,
  [AgentRunStatus.failed]: ExperimentRunStatus.FAILED,
  [AgentRunStatus.superseded]: ExperimentRunStatus.SUPERSEDED,
}

// The reverse map. AWAITING_RESUME has no gp-api equivalent (those runs are
// retried by pg-boss, never parked), so it maps to nothing and a filter on it
// must match no agent run at all.
const AGENT_STATUS_BY_PMF_STATUS: Partial<
  Record<ExperimentRunStatus, AgentRunStatus>
> = {
  [ExperimentRunStatus.QUEUED]: AgentRunStatus.queued,
  [ExperimentRunStatus.RUNNING]: AgentRunStatus.running,
  [ExperimentRunStatus.COMPLETED]: AgentRunStatus.completed,
  [ExperimentRunStatus.FAILED]: AgentRunStatus.failed,
  [ExperimentRunStatus.SUPERSEDED]: AgentRunStatus.superseded,
}

export const agentStatusesFor = (
  status: ExperimentRunStatus,
): AgentRunStatus[] => {
  const agentStatus = AGENT_STATUS_BY_PMF_STATUS[status]
  return agentStatus ? [agentStatus] : []
}

export type ComplianceRunRef =
  | { engine: 'pmf'; run: ExperimentRun }
  | { engine: 'gp-api'; run: AgentRun }

// A run id is a bare UUID on both tables (`TcrCompliance.agenticRunId` holds
// whichever engine minted it), so a by-id read falls through to the other. Staff
// admin is the only caller: no live product gate reads a compliance run.
export const findComplianceRun = async (
  reads: ComplianceRunReads,
  runId: string,
): Promise<ComplianceRunRef | null> => {
  const onPmf = await reads.experimentRun.findUnique({ where: { runId } })
  if (onPmf) return { engine: 'pmf', run: onPmf }

  const onGpApi = await reads.agentRun.findFirst({
    where: { id: runId, agentName: COMPLIANCE_SETUP_AGENT },
  })
  return onGpApi ? { engine: 'gp-api', run: onGpApi } : null
}

// `TcrCompliance.agenticRunId` may point at either table — a run started before
// the migration named the other one — and the nightly staff report prints the
// run's status beside it as read-only history. No live product gate uses this.
export const findComplianceRunStatuses = async (
  reads: ComplianceRunReads,
  runIds: string[],
): Promise<Map<string, ExperimentRunStatus>> => {
  const statuses = new Map<string, ExperimentRunStatus>()
  if (runIds.length === 0) return statuses

  const [onPmf, onGpApi] = await Promise.all([
    reads.experimentRun.findMany({
      where: { runId: { in: runIds } },
      select: { runId: true, status: true },
    }),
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

export const findLaterFinishedComplianceRun = async (
  reads: ComplianceRunReads,
  organizationSlug: string,
  campaignId: number,
  createdAt: Date,
): Promise<string | null> => {
  const [onPmf, onGpApi] = await Promise.all([
    reads.experimentRun.findFirst({
      where: {
        organizationSlug,
        experimentType: COMPLIANCE_SETUP_AGENT,
        status: ExperimentRunStatus.COMPLETED,
        OR: [
          { params: { path: ['campaign_id'], equals: campaignId } },
          { params: { path: ['campaignId'], equals: campaignId } },
        ],
        createdAt: { gt: createdAt },
      },
      orderBy: { createdAt: Prisma.SortOrder.desc },
      select: { runId: true, createdAt: true },
    }),
    reads.agentRun.findFirst({
      where: {
        organizationSlug,
        agentName: COMPLIANCE_SETUP_AGENT,
        status: AgentRunStatus.completed,
        input: { path: ['campaignId'], equals: campaignId },
        createdAt: { gt: createdAt },
      },
      orderBy: { createdAt: Prisma.SortOrder.desc },
      select: { id: true, createdAt: true },
    }),
  ])

  return onGpApi && (!onPmf || isAfter(onGpApi.createdAt, onPmf.createdAt))
    ? onGpApi.id
    : (onPmf?.runId ?? null)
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

// The staff surface speaks one shape (the retired engine's `ExperimentRun`,
// which is what @goodparty_org/contracts describes), so an agent run is
// normalized into it here rather than teaching every reader a second schema.
export const toExperimentRun = (run: AgentRun): ExperimentRun => ({
  runId: run.id,
  organizationSlug: run.organizationSlug,
  experimentType: COMPLIANCE_SETUP_AGENT,
  status: PMF_STATUS_BY_AGENT_STATUS[run.status],
  dispatchGeneration: run.dispatchGeneration,
  priority: 'DEFAULT',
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
