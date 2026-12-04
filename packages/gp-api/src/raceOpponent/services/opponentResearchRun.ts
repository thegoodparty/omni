import {
  AgentRunStatus,
  ExperimentRunStatus,
  type PrismaClient,
  type RaceOpponentResearch,
  RaceOpponentResearchStatus,
} from '@/generated/prisma'
import {
  ACTIVE_OPPONENT_RESEARCH_STATUSES,
  OPPONENT_RESEARCH,
} from '../raceOpponent.constants'

export const reconcileOpponentResearch = async (
  prisma: PrismaClient,
  row: RaceOpponentResearch,
): Promise<RaceOpponentResearch> => {
  const { id, runId, status } = row
  if (!runId || !ACTIVE_OPPONENT_RESEARCH_STATUSES.includes(status)) return row

  const agent = await prisma.agentRun.findUnique({
    where: { id: runId, agentName: OPPONENT_RESEARCH },
    select: { status: true },
  })
  const experiment = agent
    ? null
    : await prisma.experimentRun.findUnique({
        where: { runId, experimentType: OPPONENT_RESEARCH },
        select: { status: true },
      })

  // Native replacements rebind atomically. PMF replacements keep the same id.
  if (agent?.status === AgentRunStatus.superseded) {
    return (
      (await prisma.raceOpponentResearch.findUnique({ where: { id } })) ?? row
    )
  }
  if (
    agent?.status !== AgentRunStatus.failed &&
    experiment?.status !== ExperimentRunStatus.FAILED
  ) {
    return row
  }

  await prisma.raceOpponentResearch.updateMany({
    where: { id, runId, status: { in: ACTIVE_OPPONENT_RESEARCH_STATUSES } },
    data: { status: RaceOpponentResearchStatus.failed },
  })
  return (
    (await prisma.raceOpponentResearch.findUnique({ where: { id } })) ?? row
  )
}
