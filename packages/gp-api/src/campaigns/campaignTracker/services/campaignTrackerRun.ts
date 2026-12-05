import { AgentRunStatus, type PrismaClient } from '@/generated/prisma'

// The campaign_tracker_tasks agent's name.
const TRACKER_AGENT = 'campaign_tracker_tasks'

// Has any run that is not failed fired for this org since `since`? The weekly
// coverage gate.
//
// A failed run is ignored: a stuck week produced no tasks, so it must still
// retry rather than be blocked until the coverage window expires.
export const hasRecentTrackerRun = async (
  prisma: PrismaClient,
  organizationSlug: string,
  since: Date,
): Promise<boolean> => {
  const run = await prisma.agentRun.findFirst({
    where: {
      organizationSlug,
      agentName: TRACKER_AGENT,
      status: { not: AgentRunStatus.failed },
      createdAt: { gte: since },
    },
    select: { id: true },
  })
  return Boolean(run)
}
