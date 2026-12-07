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
  mode: 'compat' | 'permissive' | 'strict',
): string => `${MEETING_SCHEDULE_BACKFILL}:${imageTag}:${mode}`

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

const reconcileCompatibilitySnapshot = async (
  prisma: PrismaClient,
): Promise<void> => {
  await prisma.$executeRaw`
    WITH publications AS (
      SELECT DISTINCT ON (upload.id)
        upload.id, upload.submission_id, upload.agent_run_id,
        upload.experiment_run_id, briefing.updated_at, briefing.meeting_date
      FROM user_agenda_upload upload
      JOIN meeting_briefing briefing
        ON briefing.elected_office_id = upload.elected_office_id
      LEFT JOIN agent_run native ON native.id = briefing.agent_run_id
      WHERE (briefing.agent_run_id IS NOT NULL
             OR briefing.experiment_run_id IS NOT NULL)
        AND CASE WHEN jsonb_typeof(native.input -> 'submissionId') = 'string'
          THEN upload.submission_id = native.input ->> 'submissionId'
          ELSE upload.agent_run_id IS NOT DISTINCT FROM briefing.agent_run_id
            AND upload.experiment_run_id IS NOT DISTINCT FROM
              briefing.experiment_run_id
        END
      ORDER BY upload.id, briefing.updated_at DESC, briefing.meeting_date DESC
    )
    UPDATE user_agenda_upload upload
    SET published_at = publication.updated_at,
        published_meeting_date = publication.meeting_date
    FROM publications publication
    WHERE upload.id = publication.id
      AND upload.submission_id IS NOT DISTINCT FROM publication.submission_id
      AND upload.agent_run_id IS NOT DISTINCT FROM publication.agent_run_id
      AND upload.experiment_run_id IS NOT DISTINCT FROM
        publication.experiment_run_id
      AND (upload.published_at IS NULL
           OR upload.published_at <= publication.updated_at)
      AND (upload.published_at, upload.published_meeting_date)
        IS DISTINCT FROM (publication.updated_at, publication.meeting_date)
  `
  await prisma.$executeRaw`
    UPDATE meeting_briefing mb
    SET source_run_created_at = GREATEST(ar.created_at, er.created_at)
    FROM meeting_briefing src
    LEFT JOIN agent_run ar ON ar.id = src.agent_run_id
    LEFT JOIN experiment_run er ON er.run_id = src.experiment_run_id
    WHERE mb.id = src.id
      AND mb.agent_run_id IS NOT DISTINCT FROM src.agent_run_id
      AND mb.experiment_run_id IS NOT DISTINCT FROM src.experiment_run_id
      AND GREATEST(ar.created_at, er.created_at) IS NOT NULL
      AND mb.source_run_created_at IS DISTINCT FROM
        GREATEST(ar.created_at, er.created_at)
  `
  await prisma.$executeRaw`
    UPDATE ordinance_code_record ocr
    SET source_run_created_at = GREATEST(ar.created_at, er.created_at)
    FROM ordinance_code_record src
    LEFT JOIN agent_run ar ON ar.id = src.agent_run_id
    LEFT JOIN experiment_run er ON er.run_id = src.experiment_run_id
    WHERE ocr.id = src.id
      AND ocr.agent_run_id IS NOT DISTINCT FROM src.agent_run_id
      AND ocr.experiment_run_id IS NOT DISTINCT FROM src.experiment_run_id
      AND GREATEST(ar.created_at, er.created_at) IS NOT NULL
      AND ocr.source_run_created_at IS NULL
  `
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
 * after the work it names completes, under the deploy advisory lock.
 * A staged marker only proves PMF cutover once its image is serving.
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
    let cutoverClosed = false
    if (requireComplete) {
      if (!previousImageTag) {
        throw new Error(
          'Strict backfill requires the currently serving image tag',
        )
      }
      const servingStrict = deployBackfillName(previousImageTag, 'strict')
      const sameImage = previousImageTag === imageTag
      const servingMarkers = await prisma.deployBackfill.findMany({
        where: {
          name: {
            in: sameImage
              ? [servingStrict]
              : [servingStrict, deployBackfillName(previousImageTag, 'compat')],
          },
        },
        select: { name: true },
      })
      if (servingMarkers.length === 0) {
        throw new Error(
          `No successful backfill marker for serving image ${previousImageTag}; deploy and backfill the compatibility release first`,
        )
      }
      cutoverClosed = servingMarkers.some(({ name }) => name === servingStrict)
      if (!cutoverClosed) await assertPmfDrained(prisma, readInboxAttributes)
    }

    migrate()
    if (cutoverClosed) {
      await prisma.$executeRaw`SELECT staff_agent_history.preserve_legacy_runs()`
    }
    if (requireComplete && !cutoverClosed) {
      await assertPmfDrained(prisma, readInboxAttributes)
    } else {
      const applied = await prisma.deployBackfill.findUnique({
        where: { name: backfillName },
      })
      if (applied) {
        process.stdout.write(
          `[deploy-backfills] ${backfillName} already applied at ${applied.appliedAt.toISOString()}\n`,
        )
        return
      }
    }
    if (cutoverClosed) {
      await prisma.deployBackfill.create({
        data: { name: backfillName },
      })
      process.stdout.write(
        `[deploy-backfills] recorded ${backfillName}; ` +
          `serving image ${previousImageTag} is already past PMF cutover\n`,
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

    await backfillCampaignOpposition(prisma, read, requireComplete)
    if (requireComplete) {
      await assertPmfDrained(prisma, readInboxAttributes)
      await reconcileCompatibilitySnapshot(prisma)
      await reconcileRetiredPmfResearch(prisma)
    }
    await prisma.deployBackfill.upsert({
      where: { name: backfillName },
      create: { name: backfillName },
      update: {},
    })
    process.stdout.write(`[deploy-backfills] recorded ${backfillName}\n`)
  } finally {
    await lock.release()
  }
}
