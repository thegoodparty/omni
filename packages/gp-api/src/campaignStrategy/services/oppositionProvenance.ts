import type { CampaignStrategy, Prisma, PrismaClient } from '@/generated/prisma'
import { z } from 'zod'
import type { Opponent } from '../schemas/strategicLandscape.schema'

const RosterCount = z.number().int().nonnegative().max(2_147_483_647)
const RosterInput = z.object({
  campaign_strategy_context: z
    .object({ candidate_count: RosterCount })
    .optional(),
  campaignStrategyContext: z.object({ candidateCount: RosterCount }).optional(),
})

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
  input: Prisma.JsonValue | undefined,
  opponents: Opponent[] | null,
): Promise<void> => {
  const parsed = RosterInput.safeParse(input)
  if (!parsed.success || !plan.oppositionPersistedAt) return
  const count =
    parsed.data.campaignStrategyContext?.candidateCount ??
    parsed.data.campaign_strategy_context?.candidate_count
  if (count === undefined) return

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.campaignStrategy.updateMany({
      where: {
        id: plan.id,
        oppositionRunId: plan.oppositionRunId,
        oppositionPersistedAt: plan.oppositionPersistedAt,
        oppositionProvenancePersistedAt: plan.oppositionProvenancePersistedAt,
      },
      data: {
        oppositionCandidateCount: count,
        oppositionProvenancePersistedAt: plan.oppositionPersistedAt,
      },
    })
    if (claimed.count === 0 || !opponents?.length) return

    const matches = await tx.campaignStrategyOpponent.findMany({
      where: {
        campaignStrategyId: plan.id,
        createdAt: { lte: plan.oppositionPersistedAt },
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
