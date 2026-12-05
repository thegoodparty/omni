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
 * Usage (dry run by default, writes nothing):
 *   npx tsx scripts/backfill-meeting-schedules.ts
 *   npx tsx scripts/backfill-meeting-schedules.ts --apply
 */
import 'dotenv/config'
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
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
import { isBefore } from 'date-fns'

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

export const newestSchedulePerOffice = async (
  prisma: PrismaClient,
): Promise<ScheduleSource[]> => {
  const offices = await prisma.electedOffice.findMany({
    select: { id: true, organizationSlug: true },
  })
  const sources: ScheduleSource[] = []
  for (const office of offices) {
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

    if (!nativeSource) {
      if (pmfSource) sources.push(pmfSource)
      continue
    }
    if (!pmfSource) {
      sources.push(nativeSource)
      continue
    }
    // Native wins a tie, the same order the migration seeded in.
    sources.push(
      isBefore(nativeSource.runCreatedAt, pmfSource.runCreatedAt)
        ? pmfSource
        : nativeSource,
    )
  }
  return sources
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

  const sources = await newestSchedulePerOffice(prisma)
  report.noSchedule = officeCount - sources.length

  for (const source of sources) {
    const artifact = await readArtifact(source, read)
    const parsed = artifact
      ? StoredMeetingScheduleSchema.safeParse(artifact)
      : null
    if (!parsed?.success) {
      report.unreadable.push({
        electedOfficeId: source.electedOfficeId,
        runId: source.runId,
      })
      continue
    }

    const existing = await prisma.meetingSchedule.findUnique({
      where: { electedOfficeId: source.electedOfficeId },
      select: { sourceRunCreatedAt: true },
    })
    if (
      existing &&
      !isBefore(existing.sourceRunCreatedAt, source.runCreatedAt)
    ) {
      report.upToDate.push(source.electedOfficeId)
      continue
    }
    if (apply) {
      await prisma.meetingSchedule.upsert({
        where: { electedOfficeId: source.electedOfficeId },
        create: {
          electedOfficeId: source.electedOfficeId,
          artifact: parsed.data,
          sourceRunId: source.runId,
          sourceRunCreatedAt: source.runCreatedAt,
        },
        update: {
          artifact: parsed.data,
          sourceRunId: source.runId,
          sourceRunCreatedAt: source.runCreatedAt,
        },
      })
    }
    report.written.push(source.electedOfficeId)
  }
  return report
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
    } catch {
      return undefined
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
