import { ExperimentRunStatus, type PrismaClient } from '@/generated/prisma'
import {
  parseOpponents,
  parseOpponentsArtifact,
} from '../schemas/strategicLandscape.schema'
import { recoverOppositionProvenance } from '../services/oppositionProvenance'
import { candidateCountIn } from '../services/sectionRun'

const AGENT_NAME = 'opposition_research'

export const backfillCampaignOpposition = async (
  prisma: PrismaClient,
  read: (bucket: string, key: string) => Promise<string | undefined>,
  requireComplete: boolean,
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
    // PMF drop: this lookup must run once more before the legacy table is removed.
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
    const candidateCount = candidateCountIn(native?.input ?? legacy?.params)
    if (candidateCount === null) continue

    let opponents
    try {
      if (native) {
        opponents = parseOpponentsArtifact(native.artifact)
      } else if (legacy?.artifactBucket && legacy.artifactKey) {
        const raw = await read(legacy.artifactBucket, legacy.artifactKey)
        if (!raw) {
          if (requireComplete) {
            throw new Error(
              `Opposition artifact missing on plan ${plan.id} ` +
                `(s3://${legacy.artifactBucket}/${legacy.artifactKey})`,
            )
          }
          continue
        }
        opponents = parseOpponents(raw)
      }
    } catch (err) {
      if (requireComplete) throw err
      const reason = err instanceof Error ? ` (${err.name})` : ''
      process.stderr.write(
        `[deploy-backfills] WARNING: could not read opposition artifact on plan ${plan.id}${reason}; skipping plan\n`,
      )
      continue
    }
    if (!opponents) {
      if (requireComplete) {
        throw new Error(`Opposition artifact invalid on plan ${plan.id}`)
      }
      continue
    }

    await recoverOppositionProvenance(prisma, plan, candidateCount, opponents)
  }
}
