import { isBefore, subDays } from 'date-fns'
import { AgentRunStatus, type Campaign, type Prisma } from '@/generated/prisma'

const TRACKER_COVERAGE_DAYS = 6

// The campaign_tracker_tasks agent's name.
const TRACKER_AGENT = 'campaign_tracker_tasks'

export const lockTrackerDispatch = (
  tx: Prisma.TransactionClient,
  organizationSlug: string,
) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('tracker:' || ${organizationSlug}))`

// Has any run that is not failed fired for this org since `since`? The weekly
// coverage gate.
//
// A failed run is ignored: a stuck week produced no tasks, so it must still
// retry rather than be blocked until the coverage window expires.
export const hasRecentTrackerRun = async (
  prisma: Prisma.TransactionClient,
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

export const hasTrackerCoverage = async (
  prisma: Prisma.TransactionClient,
  campaign: Pick<Campaign, 'legacyTrackerRunCreatedAt' | 'organizationSlug'>,
  now: Date,
): Promise<boolean> => {
  const since = subDays(now, TRACKER_COVERAGE_DAYS)
  const legacy = campaign.legacyTrackerRunCreatedAt
  return legacy && !isBefore(legacy, since)
    ? true
    : hasRecentTrackerRun(prisma, campaign.organizationSlug, since)
}
