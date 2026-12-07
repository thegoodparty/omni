import { addSeconds } from 'date-fns'
import type { CampaignStrategy, PrismaClient } from '@/generated/prisma'
import { z } from 'zod'
import type { Opponent } from '../schemas/strategicLandscape.schema'

const RosterCount = z.number().int().nonnegative().max(2_147_483_647)
const RosterInput = z.object({
  campaign_strategy_context: z
    .object({ candidate_count: RosterCount })
    .optional(),
  campaignStrategyContext: z.object({ candidateCount: RosterCount }).optional(),
})

export const oppositionCandidateCountIn = <Input>(
  input: Input,
): number | null => {
  const parsed = RosterInput.safeParse(input)
  return parsed.success
    ? (parsed.data.campaignStrategyContext?.candidateCount ??
        parsed.data.campaign_strategy_context?.candidate_count ??
        null)
    : null
}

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
        // The old manual writer could advance the plan's persist timestamp.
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
