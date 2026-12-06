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

const reconcileRetiredPmfResearch = async (
  prisma: PrismaClient,
): Promise<void> => {
  await prisma.$executeRaw`
    INSERT INTO "race_opponent_retired_outcome" AS outcome (
      "campaign_id", "discovery_run_id", "discovery_status",
      "collection_started_at", "collection_status"
    )
    SELECT c."id", discovery."run_id",
      CASE
        WHEN discovery."run_id" IS NULL THEN NULL
        WHEN discovery."status" = 'COMPLETED'
          AND cs."opposition_persisted_at" IS NOT NULL THEN 'completed'
        ELSE 'failed'
      END::"RaceOpponentRetiredStatus",
      collection."created_at",
      CASE
        WHEN collection."run_id" IS NULL THEN NULL
        WHEN collection."status" = 'COMPLETED' THEN 'completed'
        ELSE 'failed'
      END::"RaceOpponentRetiredStatus"
    FROM "campaign" c
    LEFT JOIN "campaign_strategy" cs ON cs."campaign_id" = c."id"
    LEFT JOIN "experiment_run" discovery
      ON discovery."run_id" = cs."opposition_run_id"
      AND discovery."organization_slug" = c."organization_slug"
      AND discovery."experiment_type" = 'opposition_research'
    LEFT JOIN LATERAL (
      SELECT er."run_id", er."status", er."created_at"
      FROM "experiment_run" er
      WHERE er."organization_slug" = c."organization_slug"
        AND er."experiment_type" = 'race_opponent_collection'
      ORDER BY er."created_at" DESC, er."run_id" DESC
      LIMIT 1
    ) collection ON true
    WHERE discovery."run_id" IS NOT NULL OR collection."run_id" IS NOT NULL
    ON CONFLICT ("campaign_id") DO UPDATE SET
      "discovery_run_id" = EXCLUDED."discovery_run_id",
      "discovery_status" = EXCLUDED."discovery_status",
      "collection_started_at" = EXCLUDED."collection_started_at",
      "collection_status" = EXCLUDED."collection_status"
    WHERE (
      outcome."discovery_run_id", outcome."discovery_status",
      outcome."collection_started_at", outcome."collection_status"
    ) IS DISTINCT FROM (
      EXCLUDED."discovery_run_id", EXCLUDED."discovery_status",
      EXCLUDED."collection_started_at", EXCLUDED."collection_status"
    )
  `

  await prisma.$executeRaw`
    UPDATE "race_opponent_research" ror
    SET "status" = 'failed'
    WHERE ror."status" IN ('queued', 'running')
      AND ror."run_id" IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM "experiment_run" er WHERE er."run_id" = ror."run_id"
      )
  `
}

export type DeployBackfillLock = {
  acquire: () => Promise<void>
  release: () => Promise<void>
}

/**
 * Runs backfills that cannot run during migration. The marker is written only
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
      // The compatibility release writes an unsuffixed marker. An unsuffixed
      // marker for this image cannot prove a prior release served.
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
    // A pre-compatibility worker can finish after the migration's snapshot.
    // PMF drop: run this once after draining, before dropping experiment_run.
    await prisma.$executeRaw`
      UPDATE campaign
      SET legacy_tracker_run_created_at = tracker.created_at
      FROM (
        SELECT organization_slug, MAX(created_at) AS created_at
        FROM experiment_run
        WHERE experiment_type = 'campaign_tracker_tasks' AND status = 'COMPLETED'
        GROUP BY organization_slug
      ) tracker
      WHERE campaign.organization_slug = tracker.organization_slug
        AND (
          campaign.legacy_tracker_run_created_at IS NULL
          OR campaign.legacy_tracker_run_created_at < tracker.created_at
        )
    `
    if (requireComplete) {
      await assertPmfDrained(prisma, readInboxAttributes)
      await reconcileRetiredPmfResearch(prisma)
    }
    await prisma.deployBackfill.create({
      data: { name: backfillName },
    })
    process.stdout.write(`[deploy-backfills] recorded ${backfillName}\n`)
  } finally {
    await lock.release()
  }
}
