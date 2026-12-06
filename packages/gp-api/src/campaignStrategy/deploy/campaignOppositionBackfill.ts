import { z } from 'zod'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  PrismaClient,
} from '@/generated/prisma'
import {
  parseOpponents,
  parseOpponentsArtifact,
} from '../schemas/strategicLandscape.schema'

const AGENT_NAME = 'opposition_research'
const RosterCount = z.number().int().nonnegative().max(2_147_483_647)
const RosterInput = z.object({
  campaign_strategy_context: z
    .object({ candidate_count: RosterCount })
    .optional(),
  campaignStrategyContext: z.object({ candidateCount: RosterCount }).optional(),
})

export const backfillCampaignOpposition = async (
  prisma: PrismaClient,
  read: (bucket: string, key: string) => Promise<string | undefined>,
): Promise<void> => {
  const plans = await prisma.campaignStrategy.findMany({
    where: {
      oppositionRunId: { not: null },
      oppositionPersistedAt: { not: null },
      oppositionCandidateCount: null,
    },
    select: {
      id: true,
      oppositionRunId: true,
      oppositionPersistedAt: true,
      campaign: { select: { organizationSlug: true } },
    },
  })
  for (const plan of plans) {
    if (!plan.oppositionRunId) continue
    const scope = { organizationSlug: plan.campaign.organizationSlug }
    const native = await prisma.agentRun.findFirst({
      where: {
        ...scope,
        id: plan.oppositionRunId,
        agentName: AGENT_NAME,
        status: AgentRunStatus.completed,
      },
      select: { input: true, artifact: true },
    })
    const legacy = native
      ? null
      : await prisma.experimentRun.findFirst({
          where: {
            ...scope,
            runId: plan.oppositionRunId,
            experimentType: AGENT_NAME,
            status: ExperimentRunStatus.COMPLETED,
          },
          select: { params: true, artifactBucket: true, artifactKey: true },
        })
    const input = RosterInput.safeParse(native?.input ?? legacy?.params)
    if (!input.success) continue
    const count =
      input.data.campaignStrategyContext?.candidateCount ??
      input.data.campaign_strategy_context?.candidate_count
    if (count === undefined) continue

    const raw =
      legacy?.artifactBucket && legacy.artifactKey
        ? await read(legacy.artifactBucket, legacy.artifactKey)
        : undefined
    const opponents = (() => {
      try {
        return native
          ? parseOpponentsArtifact(native.artifact)
          : raw
            ? parseOpponents(raw)
            : null
      } catch {
        return null
      }
    })()
    if (!opponents) {
      process.stdout.write(
        `[deploy-backfills] Keeping unattributed opponents on plan ${plan.id}\n`,
      )
    }
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.campaignStrategy.updateMany({
        where: {
          id: plan.id,
          oppositionRunId: plan.oppositionRunId,
          oppositionPersistedAt: plan.oppositionPersistedAt,
          oppositionCandidateCount: null,
        },
        data: { oppositionCandidateCount: count },
      })
      if (claimed.count === 0 || !opponents?.length) return
      await tx.campaignStrategyOpponent.updateMany({
        where: {
          campaignStrategyId: plan.id,
          ballotpediaUrl: null,
          websiteUrl: null,
          OR: opponents,
        },
        data: { generated: true },
      })
    })
  }
}
