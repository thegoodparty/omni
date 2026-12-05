import { z } from 'zod'
import { AgentRunStatus, type PrismaClient } from '@/generated/prisma'

// One campaign-plan section's run, as the section logic reads it.
export type SectionRunStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'superseded'

export type SectionRun = {
  runId: string
  status: SectionRunStatus
  createdAt: Date
  updatedAt: Date
  // The roster size the run's own input carried, read from the run rather than
  // the plan because the input is what the agent actually saw. Null when the
  // run never completed or its input cannot be read.
  candidateCountSeen: number | null
  // The run's artifact.
  readArtifact: () => Promise<unknown>
}

const SECTION_STATUS: Record<AgentRunStatus, SectionRunStatus> = {
  [AgentRunStatus.queued]: 'queued',
  [AgentRunStatus.running]: 'running',
  [AgentRunStatus.completed]: 'completed',
  [AgentRunStatus.failed]: 'failed',
  [AgentRunStatus.superseded]: 'superseded',
}

// A section is in flight while it is queued, running, or paused mid-run. None of
// those may be re-dispatched: that would overwrite the plan's run id, orphan the
// live run, and let a second concurrent task spawn against the same campaign.
//
// `superseded` is not in flight: `supersede` starts a successor under a new run
// id that nothing points the plan at, so nothing the plan waits on will ever
// land. Leaving that in flight would hang the plan generating forever, and it
// must read as re-dispatchable.
const IN_FLIGHT_STATUSES: readonly SectionRunStatus[] = [
  'queued',
  'running',
]

export const sectionRunIsInFlight = (run: SectionRun): boolean =>
  IN_FLIGHT_STATUSES.includes(run.status)

export const candidateCountIn = (input: unknown): number | null => {
  const parsed = z
    .object({
      campaignStrategyContext: z.object({ candidateCount: z.number() }),
    })
    .partial()
    .safeParse(input)
  if (!parsed.success) return null
  return parsed.data.campaignStrategyContext?.candidateCount ?? null
}

// The section's run, by the id the plan holds.
export const sectionRunFrom = async (
  prisma: PrismaClient,
  runId: string | null,
): Promise<SectionRun | null> => {
  if (!runId) return null
  const run = await prisma.agentRun.findUnique({ where: { id: runId } })
  if (!run) return null
  return {
    runId: run.id,
    status: SECTION_STATUS[run.status],
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    candidateCountSeen:
      run.status === AgentRunStatus.completed
        ? candidateCountIn(run.input)
        : null,
    readArtifact: async () => run.artifact,
  }
}
