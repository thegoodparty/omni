/**
 * Writes each office's meeting schedule to its product row.
 *
 * The schedule used to live only on the run that found it — gp-api's agents on
 * `agent_run.artifact`, the PMF Engine in S3 with the coordinates on
 * `experiment_run`. MeetingSchedule is the product's own copy, and the
 * migration that created it could only seed offices whose schedule last ran on
 * gp-api's engine, because a PMF Engine artifact is an S3 object a migration
 * cannot read. This is the other half.
 *
 * Idempotent: it upserts only a schedule newer than the row's, so a second run
 * writes nothing. Safe to re-run after either engine has finished more runs.
 *
 * MUST run with --apply immediately after this release rolls out in every
 * environment, before that environment's next 07:00 UTC briefing cron. The
 * schedule readers keep a temporary fallback to the old run tables until this
 * has run and the backfill PR is followed by the runtime PR, which deletes the
 * fallback; until then an office whose schedule ran on the PMF Engine kept its
 * schedule only because of that fallback.
 *
 * Usage (dry run by default, writes nothing):
 *   npx tsx scripts/backfill-meeting-schedules.ts
 *   npx tsx scripts/backfill-meeting-schedules.ts --apply
 */
import 'dotenv/config'
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { isBefore } from 'date-fns'
import { v7 as uuidv7 } from 'uuid'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  Prisma,
  PrismaClient,
} from '../src/generated/prisma'
import {
  type StoredMeetingSchedule,
  StoredMeetingScheduleSchema,
} from '../src/meetings/meetingScheduleAgent/meetingSchedule.schema'

const SCHEDULE_AGENT = 'meeting_schedule'

export type ScheduleSource = {
  electedOfficeId: string
  organizationSlug: string
  runId: string
  runCreatedAt: Date
  engine: 'gp-api' | 'pmf'
  bucket: string | null
  key: string | null
  artifact: StoredMeetingSchedule | null
}

export type ArtifactReader = (
  bucket: string,
  key: string,
) => Promise<string | undefined>

export type BackfillReport = {
  apply: boolean
  offices: number
  noSchedule: number
  unreadable: Array<{ electedOfficeId: string; runId: string }>
  upToDate: string[]
  written: string[]
}

/**
 * Both engines' newest completed schedule run for one office, newest first.
 * Ordering is by `createdAt`; a tie keeps the native run first, which is the
 * order the migration seeded in. More than one candidate matters because the
 * newest artifact can be unreadable while an older one, or the other engine's,
 * still parses.
 */
export const scheduleCandidates = async (
  prisma: PrismaClient,
  office: { id: string; organizationSlug: string },
): Promise<ScheduleSource[]> => {
  const [native, published] = await Promise.all([
    prisma.agentRun.findFirst({
      where: {
        organizationSlug: office.organizationSlug,
        agentName: SCHEDULE_AGENT,
        status: AgentRunStatus.completed,
        artifact: { not: Prisma.DbNull },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, artifact: true },
    }),
    prisma.experimentRun.findFirst({
      where: {
        organizationSlug: office.organizationSlug,
        experimentType: SCHEDULE_AGENT,
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: { not: null },
        artifactKey: { not: null },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        runId: true,
        createdAt: true,
        artifactBucket: true,
        artifactKey: true,
      },
    }),
  ])

  const nativeSource: ScheduleSource | null = native
    ? {
        electedOfficeId: office.id,
        organizationSlug: office.organizationSlug,
        runId: native.id,
        runCreatedAt: native.createdAt,
        engine: 'gp-api',
        bucket: null,
        key: null,
        // JSONB read back as text so both engines' artifacts take the same
        // validation path below.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        artifact: JSON.parse(
          JSON.stringify(native.artifact),
        ) as StoredMeetingSchedule,
      }
    : null
  const pmfSource: ScheduleSource | null =
    published?.artifactBucket && published.artifactKey
      ? {
          electedOfficeId: office.id,
          organizationSlug: office.organizationSlug,
          runId: published.runId,
          runCreatedAt: published.createdAt,
          engine: 'pmf',
          bucket: published.artifactBucket,
          key: published.artifactKey,
          artifact: null,
        }
      : null

  const candidates = [nativeSource, pmfSource].filter(
    (candidate): candidate is ScheduleSource => candidate !== null,
  )
  // Native wins a tie, and the sort is stable, so it stays ahead of the
  // published run when the two started in the same millisecond.
  return candidates.sort((a, b) => {
    if (isBefore(a.runCreatedAt, b.runCreatedAt)) return 1
    if (isBefore(b.runCreatedAt, a.runCreatedAt)) return -1
    return 0
  })
}

const readArtifact = async (
  source: ScheduleSource,
  read: ArtifactReader,
): Promise<StoredMeetingSchedule | null> => {
  if (source.artifact) return source.artifact
  if (!source.bucket || !source.key) return null
  const raw = await read(source.bucket, source.key)
  if (!raw) return null
  try {
    // JSON.parse returns unknown — the stored schema below decides its shape.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    return JSON.parse(raw) as StoredMeetingSchedule
  } catch {
    return null
  }
}

export const run = async (
  prisma: PrismaClient,
  read: ArtifactReader,
  { apply }: { apply: boolean },
): Promise<BackfillReport> => {
  const report: BackfillReport = {
    apply,
    offices: 0,
    noSchedule: 0,
    unreadable: [],
    upToDate: [],
    written: [],
  }
  const officeCount = await prisma.electedOffice.count()
  report.offices = officeCount

  const offices = await prisma.electedOffice.findMany({
    select: { id: true, organizationSlug: true },
  })
  for (const office of offices) {
    const candidates = await scheduleCandidates(prisma, office)
    if (candidates.length === 0) {
      report.noSchedule += 1
      continue
    }

    // The newest artifact is what should win, but an unreadable one is no
    // schedule at all: the older run, or the other engine's, may still hold a
    // usable one. Falling through keeps the office briefable instead of
    // reporting it unreadable while a readable schedule sits on disk.
    let winner: {
      source: ScheduleSource
      artifact: StoredMeetingSchedule
    } | null = null
    for (const source of candidates) {
      const artifact = await readArtifact(source, read)
      const parsed = artifact
        ? StoredMeetingScheduleSchema.safeParse(artifact)
        : null
      if (parsed?.success) {
        winner = { source, artifact: parsed.data }
        break
      }
    }
    if (!winner) {
      const [newest] = candidates
      report.unreadable.push({
        electedOfficeId: office.id,
        runId: newest.runId,
      })
      continue
    }

    const { source, artifact } = winner
    const written = apply
      ? await writeScheduleRow(prisma, source, artifact)
      : !(await rowIsAtLeastAsNew(prisma, source))
    if (!written) {
      report.upToDate.push(office.id)
      continue
    }
    report.written.push(office.id)
  }
  return report
}

const rowIsAtLeastAsNew = async (
  prisma: PrismaClient,
  source: ScheduleSource,
): Promise<boolean> => {
  const existing = await prisma.meetingSchedule.findUnique({
    where: { electedOfficeId: source.electedOfficeId },
    select: { sourceRunCreatedAt: true },
  })
  return (
    !!existing && !isBefore(existing.sourceRunCreatedAt, source.runCreatedAt)
  )
}

/**
 * One statement, like the service's own write: the ordering comparison and the
 * write happen together, so a backfill running beside live traffic cannot
 * replace a row a newer run wrote between the two. Returns whether the row was
 * written (false means a newer one already held it).
 */
const writeScheduleRow = async (
  prisma: PrismaClient,
  source: ScheduleSource,
  artifact: StoredMeetingSchedule,
): Promise<boolean> => {
  const written = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO meeting_schedule (
      id, elected_office_id, artifact, source_run_id,
      source_run_created_at, created_at, updated_at
    )
    VALUES (
      ${uuidv7()}, ${source.electedOfficeId},
      ${JSON.stringify(artifact)}::jsonb, ${source.runId},
      ${source.runCreatedAt.toISOString()}::timestamp(3), now(), now()
    )
    ON CONFLICT (elected_office_id) DO UPDATE
      SET artifact = EXCLUDED.artifact,
          source_run_id = EXCLUDED.source_run_id,
          source_run_created_at = EXCLUDED.source_run_created_at,
          updated_at = now()
      WHERE meeting_schedule.source_run_created_at <=
        EXCLUDED.source_run_created_at
    RETURNING id
  `
  return written.length > 0
}

export const formatReport = (report: BackfillReport): string => {
  const lines = [
    report.apply ? 'APPLY' : 'DRY RUN (nothing written)',
    `Offices: ${report.offices}`,
    `No schedule run on either engine: ${report.noSchedule}`,
    `${report.apply ? 'Wrote' : 'Would write'} ${report.written.length} schedule(s)`,
    `Already current: ${report.upToDate.length}`,
    `Unreadable artifacts: ${report.unreadable.length}`,
  ]
  for (const bad of report.unreadable) {
    lines.push(`  ${bad.electedOfficeId} (run ${bad.runId})`)
  }
  return lines.join('\n')
}

const s3Read =
  (client: S3Client): ArtifactReader =>
  async (bucket, key) => {
    try {
      const response = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
      )
      return response.Body?.transformToString()
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === 'NoSuchKey' || error.name === 'NotFound')
      ) {
        return undefined
      }
      throw error
    }
  }

const main = async (): Promise<void> => {
  const apply = process.argv.includes('--apply')
  const prisma = new PrismaClient()
  try {
    const report = await run(prisma, s3Read(new S3Client({})), { apply })
    process.stdout.write(`${formatReport(report)}\n`)
  } finally {
    await prisma.$disconnect()
  }
}

// Only when invoked directly: under vitest this file is imported for its
// exports and must not open a Prisma client.
if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(
      `backfill-meeting-schedules failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
    process.exit(1)
  })
}
