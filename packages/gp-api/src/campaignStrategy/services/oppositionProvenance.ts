import { addSeconds } from 'date-fns'
import type { CampaignStrategy, PrismaClient } from '@/generated/prisma'
import type { Opponent } from '../schemas/strategicLandscape.schema'

type OppositionState = Pick<
  CampaignStrategy,
  | 'id'
  | 'oppositionRunId'
  | 'oppositionPersistedAt'
  | 'oppositionProvenancePersistedAt'
>

export const recoverOppositionProvenance = async (
  prisma: PrismaClient,
  plan: OppositionState,
  candidateCount: number,
  opponents: Opponent[],
): Promise<void> => {
  const persistedAt = plan.oppositionPersistedAt
  if (!persistedAt) return

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.campaignStrategy.updateMany({
      where: {
        id: plan.id,
        oppositionRunId: plan.oppositionRunId,
        oppositionPersistedAt: persistedAt,
        oppositionProvenancePersistedAt: plan.oppositionProvenancePersistedAt,
      },
      data: {
        oppositionCandidateCount: candidateCount,
        oppositionProvenancePersistedAt: persistedAt,
      },
    })
    if (claimed.count === 0 || !opponents.length) return

    const matches = await tx.campaignStrategyOpponent.findMany({
      where: {
        campaignStrategyId: plan.id,
        // The legacy writer stamps the plan, then inserts its rows.
        createdAt: { lte: addSeconds(persistedAt, 5) },
        ballotpediaUrl: null,
        websiteUrl: null,
        // Older manual entries can share the exact name and persist stamp.
        NOT: { partyAffiliation: 'Unknown', incumbent: null },
        OR: opponents,
      },
      select: {
        id: true,
        fullName: true,
        partyAffiliation: true,
        incumbent: true,
      },
    })
    const idsByMatch = new Map<string, number | null>()
    for (const row of matches) {
      const key = JSON.stringify([
        row.fullName,
        row.partyAffiliation,
        row.incumbent,
      ])
      idsByMatch.set(key, idsByMatch.has(key) ? null : row.id)
    }
    const ids = [...idsByMatch.values()].flatMap((id) =>
      id === null ? [] : [id],
    )
    if (ids.length) {
      await tx.campaignStrategyOpponent.updateMany({
        where: { id: { in: ids } },
        data: { generated: true },
      })
    }
  })
}
