import { isBefore } from 'date-fns'
import { v7 as uuidv7 } from 'uuid'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  Prisma,
  PrismaClient,
} from '@/generated/prisma'
import {
  type StoredMeetingSchedule,
  UsableStoredMeetingScheduleSchema,
} from '../meetingScheduleAgent/meetingSchedule.schema'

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

export class ArtifactReadError extends Error {
  constructor(
    readonly bucket: string,
    readonly key: string,
    cause: unknown,
  ) {
    super(`could not read s3://${bucket}/${key}`)
    this.name = 'ArtifactReadError'
    this.cause = cause
  }
}

export type BackfillReport = {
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

export const runMeetingScheduleBackfill = async (
  prisma: PrismaClient,
  read: ArtifactReader,
): Promise<BackfillReport> => {
  const report: BackfillReport = {
    offices: 0,
    noSchedule: 0,
    unreadable: [],
    upToDate: [],
    written: [],
  }
  report.offices = await prisma.electedOffice.count()

  const offices = await prisma.electedOffice.findMany({
    select: { id: true, organizationSlug: true },
  })
  for (const office of offices) {
    const existing = await prisma.meetingSchedule.findUnique({
      where: { electedOfficeId: office.id },
      select: {
        artifact: true,
        sourceRunCreatedAt: true,
        sourceRunId: true,
        updatedAt: true,
      },
    })
    const current = UsableStoredMeetingScheduleSchema.safeParse(
      existing?.artifact,
    )
    const candidates = await scheduleCandidates(prisma, office)

    // The newest artifact is what should win, but an unreadable one is no
    // schedule at all: the older run, or the other engine's, may still hold a
    // usable one. Falling through keeps the office briefable instead of
    // reporting it unreadable while a readable schedule sits on disk.
    let winner: {
      source: ScheduleSource
      artifact: StoredMeetingSchedule
    } | null = null
    for (const source of candidates) {
      if (
        current.success &&
        existing &&
        !isBefore(existing.sourceRunCreatedAt, source.runCreatedAt)
      ) {
        break
      }
      const artifact = await readArtifact(source, read)
      const parsed = artifact
        ? UsableStoredMeetingScheduleSchema.safeParse(artifact)
        : null
      if (parsed?.success) {
        winner = { source, artifact: parsed.data }
        break
      }
    }
    if (!winner) {
      const runId = candidates[0]?.runId ?? existing?.sourceRunId
      if (current.success) {
        report.upToDate.push(office.id)
      } else if (runId) {
        report.unreadable.push({ electedOfficeId: office.id, runId })
      } else {
        report.noSchedule += 1
      }
      continue
    }

    const written = await writeScheduleRow(
      prisma,
      winner.source,
      winner.artifact,
      !current.success && existing
        ? {
            artifactJson: JSON.stringify(existing.artifact),
            sourceRunId: existing.sourceRunId,
            updatedAt: existing.updatedAt,
          }
        : null,
    )
    if (written) {
      report.written.push(office.id)
      continue
    }

    const held = await prisma.meetingSchedule.findUnique({
      where: { electedOfficeId: office.id },
      select: { artifact: true, sourceRunId: true },
    })
    if (UsableStoredMeetingScheduleSchema.safeParse(held?.artifact).success) {
      report.upToDate.push(office.id)
    } else {
      report.unreadable.push({
        electedOfficeId: office.id,
        runId: held?.sourceRunId ?? winner.source.runId,
      })
    }
  }
  return report
}

/**
 * One statement, like the service's own write: the ordering comparison and the
 * write happen together, so a backfill running beside live traffic cannot
 * replace a row a newer run wrote between the two. An older candidate can
 * repair a row only while it still matches the invalid version we read.
 */
const writeScheduleRow = async (
  prisma: PrismaClient,
  source: ScheduleSource,
  artifact: StoredMeetingSchedule,
  invalidRow: {
    artifactJson: string
    sourceRunId: string
    updatedAt: Date
  } | null,
): Promise<boolean> => {
  const repair = invalidRow
    ? Prisma.sql`
        OR (
          meeting_schedule.source_run_id = ${invalidRow.sourceRunId}
          AND meeting_schedule.updated_at =
            ${invalidRow.updatedAt.toISOString()}::timestamp(3)
          AND meeting_schedule.artifact =
            ${invalidRow.artifactJson}::jsonb
        )
      `
    : Prisma.empty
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
      WHERE meeting_schedule.source_run_created_at <
        EXCLUDED.source_run_created_at
        ${repair}
    RETURNING id
  `
  return written.length > 0
}

export const formatReport = (report: BackfillReport): string => {
  const lines = [
    `Offices: ${report.offices}`,
    `No schedule run on either engine: ${report.noSchedule}`,
    `Wrote ${report.written.length} schedule(s)`,
    `Already current: ${report.upToDate.length}`,
    `Unreadable artifacts: ${report.unreadable.length}`,
  ]
  for (const bad of report.unreadable) {
    lines.push(`  ${bad.electedOfficeId} (run ${bad.runId})`)
  }
  return lines.join('\n')
}
