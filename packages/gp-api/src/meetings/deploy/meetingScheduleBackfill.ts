import { compareDesc } from 'date-fns'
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

type ScheduleSource = {
  electedOfficeId: string
  runId: string
  runCreatedAt: Date
} & ({ artifact: Prisma.JsonValue } | { bucket: string; key: string })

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
 * Both engines' completed schedule runs for one office, newest first.
 * More than one candidate matters because the newest artifact can be
 * unreadable while an older one, or the other engine's, still parses.
 */
const scheduleCandidates = async (
  prisma: PrismaClient,
  office: { id: string; organizationSlug: string },
  newerThan: Date | undefined,
): Promise<ScheduleSource[]> => {
  const createdAt = newerThan ? { gt: newerThan } : undefined
  const [native, published] = await Promise.all([
    prisma.agentRun.findMany({
      where: {
        organizationSlug: office.organizationSlug,
        agentName: SCHEDULE_AGENT,
        status: AgentRunStatus.completed,
        artifact: { not: Prisma.DbNull },
        createdAt,
      },
      orderBy: { id: Prisma.SortOrder.desc },
      select: { id: true, createdAt: true, artifact: true },
    }),
    prisma.experimentRun.findMany({
      where: {
        organizationSlug: office.organizationSlug,
        experimentType: SCHEDULE_AGENT,
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: { not: null },
        artifactKey: { not: null },
        createdAt,
      },
      orderBy: { runId: Prisma.SortOrder.desc },
      select: {
        runId: true,
        createdAt: true,
        artifactBucket: true,
        artifactKey: true,
      },
    }),
  ])

  const candidates: ScheduleSource[] = native.map((run) => ({
    electedOfficeId: office.id,
    runId: run.id,
    runCreatedAt: run.createdAt,
    // JSONB read back as text so both engines' artifacts take the same
    // validation path below.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    artifact: run.artifact as Prisma.JsonValue,
  }))
  for (const run of published) {
    if (!run.artifactBucket || !run.artifactKey) continue
    candidates.push({
      electedOfficeId: office.id,
      runId: run.runId,
      runCreatedAt: run.createdAt,
      bucket: run.artifactBucket,
      key: run.artifactKey,
    })
  }
  // Native wins a tie, as in the schema migration.
  return candidates.sort((a, b) => compareDesc(a.runCreatedAt, b.runCreatedAt))
}

const readArtifact = async (
  source: ScheduleSource,
  read: ArtifactReader,
): Promise<StoredMeetingSchedule | null> => {
  if ('artifact' in source) {
    return (
      UsableStoredMeetingScheduleSchema.safeParse(source.artifact).data ?? null
    )
  }
  const raw = await read(source.bucket, source.key)
  if (!raw) return null
  try {
    return (
      UsableStoredMeetingScheduleSchema.safeParse(JSON.parse(raw)).data ?? null
    )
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
    const candidates = await scheduleCandidates(
      prisma,
      office,
      current.success ? existing?.sourceRunCreatedAt : undefined,
    )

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
      if (artifact) {
        winner = { source, artifact }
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
      existing && !current.success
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
          AND meeting_schedule.artifact = ${invalidRow.artifactJson}::jsonb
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
