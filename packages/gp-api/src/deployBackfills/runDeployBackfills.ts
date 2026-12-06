import {
  type GetQueueAttributesCommandOutput,
  QueueAttributeName,
} from '@aws-sdk/client-sqs'
import { ExperimentRunStatus, type PrismaClient } from '@/generated/prisma'
import { backfillCampaignOpposition } from '@/campaignStrategy/deploy/campaignOppositionBackfill'
import {
  ArtifactReadError,
  type ArtifactReader,
  formatReport,
  runMeetingScheduleBackfill,
} from '@/meetings/deploy/meetingScheduleBackfill'

export const MEETING_SCHEDULE_BACKFILL = '2026-12-05-meeting-schedule'

export const PMF_INBOX_ATTRIBUTES = [
  QueueAttributeName.ApproximateNumberOfMessages,
  QueueAttributeName.ApproximateNumberOfMessagesNotVisible,
  QueueAttributeName.ApproximateNumberOfMessagesDelayed,
] as const

type InboxAttributeReader = () => Promise<
  GetQueueAttributesCommandOutput['Attributes']
>

export const deployBackfillName = (
  imageTag: string,
  mode: 'legacy' | 'permissive' | 'strict',
): string =>
  `${MEETING_SCHEDULE_BACKFILL}:${imageTag}${mode === 'legacy' ? '' : `:${mode}`}`

const assertPmfDrained = async (
  prisma: PrismaClient,
  readInboxAttributes: InboxAttributeReader,
): Promise<void> => {
  const active = await prisma.experimentRun.findFirst({
    where: {
      status: {
        in: [
          ExperimentRunStatus.QUEUED,
          ExperimentRunStatus.RUNNING,
          ExperimentRunStatus.AWAITING_RESUME,
        ],
      },
    },
    select: { runId: true, status: true },
  })
  if (active) {
    throw new Error(
      `PMF is not drained: experiment_run ${active.runId} is ${active.status}`,
    )
  }

  const attributes = await readInboxAttributes()
  for (const attribute of PMF_INBOX_ATTRIBUTES) {
    const count = attributes?.[attribute]
    if (count === undefined) {
      throw new Error(`Cannot verify PMF inbox drain: SQS omitted ${attribute}`)
    }
    if (count !== '0') {
      throw new Error(
        `PMF is not drained: gp-api SQS inbox reports ${attribute}=${count}`,
      )
    }
  }

  // The inbox consumer inserts the job before acknowledging the message.
  const [job] = await prisma.$queryRaw<
    Array<{ id: string; name: string; state: string }>
  >`
    SELECT id::text, name, state::text
    FROM pgboss.job
    WHERE (
      name IN ('agentExperimentResult', 'agentExperimentResult-dlq')
      OR source_name = 'agentExperimentResult'
    ) AND state IN ('created', 'retry', 'active', 'failed')
    LIMIT 1
  `
  if (job) {
    throw new Error(
      `PMF is not drained: pg-boss ${job.name} job ${job.id} is ${job.state}; ` +
        'reconcile PMF results before cutover',
    )
  }
}

export type DeployBackfillLock = {
  acquire: () => Promise<void>
  release: () => Promise<void>
}

/**
 * Runs the backfills a release cannot do in SQL. The marker row is written only
 * after the backfill completes, and the advisory lock makes a concurrent train
 * wait and then skip the already-marked work. A failure leaves no new marker.
 */
export const runDeployBackfills = async ({
  prisma,
  read,
  readInboxAttributes,
  lock,
  migrate,
  imageTag,
  previousImageTag,
  requireComplete,
}: {
  prisma: PrismaClient
  read: ArtifactReader
  readInboxAttributes: InboxAttributeReader
  lock: DeployBackfillLock
  migrate: () => void
  imageTag: string
  previousImageTag?: string
  requireComplete: boolean
}): Promise<void> => {
  const backfillName = deployBackfillName(
    imageTag,
    requireComplete ? 'strict' : 'permissive',
  )
  await lock.acquire()
  try {
    if (requireComplete) {
      if (!previousImageTag) {
        throw new Error(
          'Strict backfill requires the currently serving image tag',
        )
      }
      const previousMarkers = [deployBackfillName(previousImageTag, 'strict')]
      // #4293 and its hotfixes wrote unsuffixed markers. This release cannot
      // count an unsuffixed marker for its own SHA as proof of a prior release.
      if (previousImageTag !== imageTag) {
        previousMarkers.push(deployBackfillName(previousImageTag, 'legacy'))
      }
      const previous = await prisma.deployBackfill.findFirst({
        where: { name: { in: previousMarkers } },
      })
      if (!previous) {
        throw new Error(
          `No successful backfill marker for serving image ${previousImageTag}; deploy and backfill the compatibility release first`,
        )
      }
      await assertPmfDrained(prisma, readInboxAttributes)
    }

    migrate()
    const applied = await prisma.deployBackfill.findUnique({
      where: { name: backfillName },
    })
    if (requireComplete) await assertPmfDrained(prisma, readInboxAttributes)
    if (applied) {
      process.stdout.write(
        `[deploy-backfills] ${backfillName} already applied at ${applied.appliedAt.toISOString()}\n`,
      )
      return
    }

    const report = await runMeetingScheduleBackfill(prisma, read).catch(
      (error: unknown) => {
        if (!(error instanceof ArtifactReadError) || requireComplete) {
          throw error
        }
        process.stdout.write(
          `[deploy-backfills] WARNING: ${error.message}; continuing on the rollout fallback\n`,
        )
        return null
      },
    )
    if (report) process.stdout.write(`${formatReport(report)}\n`)
    if (report && report.unreadable.length > 0) {
      const message = `${report.unreadable.length} meeting schedule artifact(s) could not be read`
      if (requireComplete) {
        throw new Error(
          `${message}; the rollout stops so no office loses its schedule`,
        )
      }
      process.stdout.write(`[deploy-backfills] WARNING: ${message}\n`)
    }

    await backfillCampaignOpposition(prisma, read)
    if (requireComplete) await assertPmfDrained(prisma, readInboxAttributes)
    await prisma.deployBackfill.create({
      data: { name: backfillName },
    })
    process.stdout.write(`[deploy-backfills] recorded ${backfillName}\n`)
  } finally {
    await lock.release()
  }
}
