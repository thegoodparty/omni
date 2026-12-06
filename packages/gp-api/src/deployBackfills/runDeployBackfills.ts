import { PrismaClient } from '@/generated/prisma'
import { backfillCampaignOpposition } from '@/campaignStrategy/deploy/campaignOppositionBackfill'
import {
  ArtifactReadError,
  type ArtifactReader,
  formatReport,
  runMeetingScheduleBackfill,
} from '@/meetings/deploy/meetingScheduleBackfill'

export const MEETING_SCHEDULE_BACKFILL = '2026-12-05-meeting-schedule'

// A marker per release: a train that runs the same commit again skips the
// backfill, while the next commit's train picks up any run that finished in
// between. The runtime PR's own train therefore copies a schedule that landed
// after the schedule PR's backfill and before it removes the fallback.
// Runtime must require the :compat marker of the currently serving image,
// not the old main marker or runtime's own strict marker.
export const deployBackfillName = (
  backfill: string = MEETING_SCHEDULE_BACKFILL,
  mode?: 'compat',
): string =>
  `${backfill}:${process.env.GIT_SHA ?? 'unknown'}${mode ? `:${mode}` : ''}`

export type DeployBackfillLock = {
  acquire: () => Promise<void>
  release: () => Promise<void>
}

/**
 * Runs the backfills outside schema migrations. The marker row is written only
 * after the backfill completes, and the advisory lock makes a concurrent train
 * wait and then skip. A failure leaves no marker, so the next train retries it.
 */
export const runDeployBackfills = async ({
  prisma,
  read,
  lock,
  backfillName = deployBackfillName(MEETING_SCHEDULE_BACKFILL, 'compat'),
  requireComplete = false,
}: {
  prisma: PrismaClient
  read: ArtifactReader
  lock: DeployBackfillLock
  backfillName?: string
  requireComplete?: boolean
}): Promise<void> => {
  await lock.acquire()
  try {
    const applied = await prisma.deployBackfill.findUnique({
      where: { name: backfillName },
    })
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
    // A pre-compatibility worker can finish after 180100's snapshot.
    // PMF drop: repeat this after draining, before dropping experiment_run.
    await prisma.$executeRaw`
      UPDATE user_agenda_upload upload
      SET published_at = briefing.updated_at,
          published_meeting_date = briefing.meeting_date
      FROM (
        SELECT DISTINCT ON (elected_office_id, experiment_run_id)
          elected_office_id, experiment_run_id, updated_at, meeting_date
        FROM meeting_briefing
        WHERE experiment_run_id IS NOT NULL AND agent_run_id IS NULL
        ORDER BY elected_office_id, experiment_run_id, updated_at DESC,
          meeting_date DESC
      ) briefing
      WHERE upload.elected_office_id = briefing.elected_office_id
        AND upload.experiment_run_id = briefing.experiment_run_id
        AND upload.agent_run_id IS NULL
        AND upload.published_at IS NULL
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
    await prisma.deployBackfill.create({
      data: { name: backfillName },
    })
    process.stdout.write(`[deploy-backfills] recorded ${backfillName}\n`)
  } finally {
    await lock.release()
  }
}
