import { ExperimentRunStatus, type PrismaClient } from '@/generated/prisma'
import {
  parseOpponents,
  parseOpponentsArtifact,
} from '../schemas/strategicLandscape.schema'
import { recoverOppositionProvenance } from '../services/oppositionProvenance'

const AGENT_NAME = 'opposition_research'

export const backfillCampaignOpposition = async (
  prisma: PrismaClient,
  read: (bucket: string, key: string) => Promise<string | undefined>,
): Promise<void> => {
  const plans = await prisma.campaignStrategy.findMany({
    where: {
      oppositionRunId: { not: null },
      oppositionPersistedAt: { not: null },
      OR: [
        { oppositionProvenancePersistedAt: null },
        {
          NOT: {
            oppositionProvenancePersistedAt: {
              equals: prisma.campaignStrategy.fields.oppositionPersistedAt,
            },
          },
        },
      ],
    },
    select: {
      id: true,
      oppositionRunId: true,
      oppositionPersistedAt: true,
      oppositionProvenancePersistedAt: true,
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
    if (!native && !legacy) continue

    let raw: string | undefined
    if (legacy?.artifactBucket && legacy.artifactKey) {
      try {
        raw = await read(legacy.artifactBucket, legacy.artifactKey)
      } catch (err) {
        const reason = err instanceof Error ? ` (${err.name})` : ''
        process.stderr.write(
          `[deploy-backfills] WARNING: could not read opposition artifact on plan ${plan.id}${reason}; skipping plan\n`,
        )
        continue
      }
    }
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
      continue
    }
    await recoverOppositionProvenance(
      prisma,
      plan,
      native?.input ?? legacy?.params,
      opponents,
    )
  }
}
