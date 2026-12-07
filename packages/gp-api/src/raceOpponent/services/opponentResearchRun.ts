import {
  AgentRunStatus,
  type PrismaClient,
  type RaceOpponentResearch,
  RaceOpponentResearchStatus,
} from '@/generated/prisma'
import {
  ACTIVE_OPPONENT_RESEARCH_STATUSES,
  OPPONENT_RESEARCH,
} from '../raceOpponent.constants'

// A research row settles from the run it is bound to. A superseded run's
// replacement rebinds the row atomically, so a superseded status only means the
// row already points somewhere newer. Anything else non-terminal leaves the row
// alone: only the persist that writes findings marks it completed.
export const reconcileOpponentResearch = async (
  prisma: PrismaClient,
  row: RaceOpponentResearch,
): Promise<RaceOpponentResearch> => {
  const { id, runId, status } = row
  if (!runId || !ACTIVE_OPPONENT_RESEARCH_STATUSES.includes(status)) return row

  const run = await prisma.agentRun.findUnique({
    where: { id: runId, agentName: OPPONENT_RESEARCH },
    select: { status: true },
  })
  if (run?.status === AgentRunStatus.superseded) {
    return (
      (await prisma.raceOpponentResearch.findUnique({ where: { id } })) ?? row
    )
  }
  if (run?.status !== AgentRunStatus.failed) return row

  await prisma.raceOpponentResearch.updateMany({
    where: { id, runId, status: { in: ACTIVE_OPPONENT_RESEARCH_STATUSES } },
    data: { status: RaceOpponentResearchStatus.failed },
  })
  return (
    (await prisma.raceOpponentResearch.findUnique({ where: { id } })) ?? row
  )
}
