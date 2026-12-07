import { AgentRunStatus, Prisma } from '@/generated/prisma'
import type { OPPONENT_RESEARCH } from '../raceOpponent.constants'

// One link of the relaxed opponent chain: `race_opponent_collection` ->
// `race_opponent_summary` -> `race_opponent_actions`. Each link's name is its
// agent name.
export type ChainLink =
  | 'race_opponent_collection'
  | 'race_opponent_summary'
  | 'race_opponent_actions'

// The status the chain's readers reason about.
export type ChainRunStatus = 'in_flight' | 'completed' | 'failed' | 'other'

export type ChainRun = {
  runId: string
  status: ChainRunStatus
  createdAt: Date
  updatedAt: Date
}

// `supersede` starts a successor under a NEW run id nothing points at, so a
// superseded row can never land: it is not in flight, and re-dispatching is what
// recovers it.
const IN_FLIGHT: readonly AgentRunStatus[] = [
  AgentRunStatus.queued,
  AgentRunStatus.running,
]

const statusOf = (status: AgentRunStatus): ChainRunStatus => {
  if (IN_FLIGHT.includes(status)) return 'in_flight'
  if (status === AgentRunStatus.completed) return 'completed'
  if (status === AgentRunStatus.failed) return 'failed'
  return 'other'
}

// The newest run of one chain link.
//
// `onlyCompleted` is for the re-chain checks, which ask which upstream run last
// SUCCEEDED and never care about a live or failed one.
export const latestChainRun = async (
  prisma: Prisma.TransactionClient,
  link: ChainLink | typeof OPPONENT_RESEARCH,
  organizationSlug: string,
  options: {
    onlyCompleted?: boolean
    newestBy?: 'createdAt' | 'updatedAt'
  } = {},
): Promise<ChainRun | null> => {
  const newestBy = options.newestBy ?? 'createdAt'
  const run = await prisma.agentRun.findFirst({
    where: {
      organizationSlug,
      agentName: link,
      ...(options.onlyCompleted === true && {
        status: AgentRunStatus.completed,
      }),
    },
    orderBy: { [newestBy]: Prisma.SortOrder.desc },
    select: { id: true, status: true, createdAt: true, updatedAt: true },
  })
  return run
    ? {
        runId: run.id,
        status: statusOf(run.status),
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
      }
    : null
}

// Is a run of this link live? The in-flight dedup's read.
//
// `exceptRunId` is the run whose completion is doing the asking (the engine
// calls `onArtifact`/`onFailure` before the row is terminal), so it is excluded:
// the deferred re-chain would otherwise find itself in flight and dispatch
// nothing.
export const findInFlightChainRun = async (
  prisma: Prisma.TransactionClient,
  link: ChainLink | typeof OPPONENT_RESEARCH,
  organizationSlug: string,
  exceptRunId?: string,
): Promise<string | null> => {
  const run = await prisma.agentRun.findFirst({
    where: {
      organizationSlug,
      agentName: link,
      status: { in: [...IN_FLIGHT] },
      ...(exceptRunId && { id: { not: exceptRunId } }),
    },
    orderBy: { createdAt: Prisma.SortOrder.desc },
    select: { id: true },
  })
  return run?.id ?? null
}
