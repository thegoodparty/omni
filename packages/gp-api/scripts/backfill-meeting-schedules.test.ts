import { describe, expect, it } from 'vitest'
import { AgentRunStatus, ExperimentRunStatus } from '../src/generated/prisma'
import { useTestService } from '../src/test-service'
import {
  formatReport,
  run,
  scheduleCandidates,
  type ArtifactReader,
} from './backfill-meeting-schedules'

const service = useTestService()

const SCHEDULE = (meetingName: string) => ({
  status: 'found',
  generated_at: '2026-11-23T00:00:00Z',
  meeting_name: meetingName,
  location: 'City Hall',
  rrule: 'FREQ=MONTHLY;BYDAY=2MO',
  human: 'Second Monday of every month',
  time: '19:00',
  timezone: 'America/Chicago',
  duration_minutes: 120,
  sources: [{ url: 'https://city.gov/agendas', note: 'States the rule.' }],
  discovered_schedule_location: 'https://city.gov/agendas',
})

const reader =
  (objects: Record<string, string>): ArtifactReader =>
  async (_bucket, key) =>
    objects[key]

let seq = 0
const seedOffice = async () => {
  seq += 1
  const slug = `backfill-meeting-schedule-${seq}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return service.prisma.electedOffice.create({
    data: { organizationSlug: slug, userId: service.user.id },
  })
}

const seedNativeRun = (
  organizationSlug: string,
  artifact: Record<string, unknown>,
  createdAt?: Date,
) =>
  service.prisma.agentRun.create({
    data: {
      agentName: 'meeting_schedule',
      organizationSlug,
      status: AgentRunStatus.completed,
      manifest: {},
      shapeHash: 'a-shape',
      input: { organizationSlug },
      artifact,
      ...(createdAt ? { createdAt } : {}),
    },
  })

const seedPmfRun = (
  organizationSlug: string,
  artifactKey: string,
  createdAt?: Date,
) =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'schedule-bucket',
      artifactKey,
      ...(createdAt ? { createdAt } : {}),
    },
  })

describe('backfill-meeting-schedules', () => {
  it('writes nothing on a dry run but counts what it would write', async () => {
    const office = await seedOffice()
    const pmfRun = await seedPmfRun(office.organizationSlug, 'pmf.json')

    const report = await run(
      service.prisma,
      reader({ 'pmf.json': JSON.stringify(SCHEDULE('City Council')) }),
      { apply: false },
    )

    expect(report.written).toContain(office.id)
    expect(formatReport(report)).toContain('DRY RUN')
    expect(
      await service.prisma.meetingSchedule.findUnique({
        where: { electedOfficeId: office.id },
      }),
    ).toBeNull()
    expect(
      await service.prisma.meetingSchedule.findFirst({
        where: { sourceRunId: pmfRun.runId },
      }),
    ).toBeNull()
  })

  it('writes a schedule whose only run was on the PMF Engine', async () => {
    const office = await seedOffice()
    const pmfRun = await seedPmfRun(office.organizationSlug, 'pmf.json')

    const report = await run(
      service.prisma,
      reader({ 'pmf.json': JSON.stringify(SCHEDULE('City Council')) }),
      { apply: true },
    )

    expect(report.written).toEqual([office.id])
    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.artifact).toMatchObject({ meeting_name: 'City Council' })
    expect(row.sourceRunId).toBe(pmfRun.runId)
    expect(row.sourceRunCreatedAt).toEqual(pmfRun.createdAt)
  })

  it('takes the newest schedule across both engines', async () => {
    const office = await seedOffice()
    await seedNativeRun(
      office.organizationSlug,
      SCHEDULE('Village Board'),
      new Date('2026-06-01T00:00:00.000Z'),
    )
    const newer = await seedPmfRun(
      office.organizationSlug,
      'newer.json',
      new Date('2026-06-02T00:00:00.000Z'),
    )

    await run(
      service.prisma,
      reader({ 'newer.json': JSON.stringify(SCHEDULE('City Council')) }),
      { apply: true },
    )

    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.sourceRunId).toBe(newer.runId)
    expect(row.artifact).toMatchObject({ meeting_name: 'City Council' })
  })

  it('prefers the native run when both started at the same instant', async () => {
    const office = await seedOffice()
    const same = new Date('2026-06-01T00:00:00.000Z')
    const native = await seedNativeRun(
      office.organizationSlug,
      SCHEDULE('Village Board'),
      same,
    )
    const pmf = await seedPmfRun(office.organizationSlug, 'same.json', same)

    const [source] = await scheduleCandidates(service.prisma, office)

    expect(source?.runId).toBe(native.id)
    expect(source?.runId).not.toBe(pmf.runId)
  })

  it('does not overwrite a newer row and is idempotent', async () => {
    const office = await seedOffice()
    const row = await service.prisma.meetingSchedule.create({
      data: {
        electedOfficeId: office.id,
        artifact: SCHEDULE('Current schedule'),
        sourceRunId: 'already-written',
        sourceRunCreatedAt: new Date('2026-06-05T00:00:00.000Z'),
      },
    })
    const stale = await seedPmfRun(
      office.organizationSlug,
      'stale.json',
      new Date('2026-06-01T00:00:00.000Z'),
    )

    const first = await run(
      service.prisma,
      reader({ 'stale.json': JSON.stringify(SCHEDULE('Stale schedule')) }),
      { apply: true },
    )
    const second = await run(
      service.prisma,
      reader({ 'stale.json': JSON.stringify(SCHEDULE('Stale schedule')) }),
      { apply: true },
    )

    expect(first.upToDate).toEqual([office.id])
    expect(first.written).toEqual([])
    expect(second.written).toEqual([])
    const after = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(after.id).toBe(row.id)
    expect(after.sourceRunId).toBe('already-written')
    expect(after.artifact).toMatchObject({ meeting_name: 'Current schedule' })
    expect(stale.runId).not.toBe(after.sourceRunId)
  })

  it('writes nothing on a second apply over the same run', async () => {
    const office = await seedOffice()
    const createdAt = new Date('2026-06-01T00:00:00.000Z')
    await seedPmfRun(office.organizationSlug, 'pmf.json', createdAt)
    const read = reader({
      'pmf.json': JSON.stringify(SCHEDULE('City Council')),
    })

    const first = await run(service.prisma, read, { apply: true })
    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    const second = await run(service.prisma, read, { apply: true })

    expect(first.written).toEqual([office.id])
    expect(second.written).toEqual([])
    expect(second.upToDate).toEqual([office.id])
    const after = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(after.id).toBe(row.id)
    expect(after.updatedAt).toEqual(row.updatedAt)
  })

  it('accepts a stored artifact with legacy and extra fields', async () => {
    const office = await seedOffice()
    await seedPmfRun(office.organizationSlug, 'legacy.json')
    const legacy = {
      ...SCHEDULE('City Council'),
      legacy_status: 'known',
      cadence: 'monthly',
    }

    const report = await run(
      service.prisma,
      reader({ 'legacy.json': JSON.stringify(legacy) }),
      { apply: true },
    )

    expect(report.written).toEqual([office.id])
    expect(report.unreadable).toEqual([])
  })

  it('reports an artifact it cannot read and writes nothing for that office', async () => {
    const office = await seedOffice()
    const pmfRun = await seedPmfRun(office.organizationSlug, 'broken.json')

    const report = await run(service.prisma, reader({}), { apply: true })

    expect(report.unreadable).toEqual([
      { electedOfficeId: office.id, runId: pmfRun.runId },
    ])
    expect(report.written).toEqual([])
    expect(formatReport(report)).toContain(pmfRun.runId)
  })

  it('falls back to the other engine when the newest artifact is unreadable', async () => {
    // The newest run's object is gone, so it is no schedule at all. The other
    // engine's older, readable run still describes the office, and reporting
    // the office unreadable while a usable schedule sits on disk would leave
    // it unbriefed for no reason.
    const office = await seedOffice()
    const unreadable = await seedPmfRun(
      office.organizationSlug,
      'missing.json',
      new Date('2026-06-02T00:00:00.000Z'),
    )
    const readable = await seedNativeRun(
      office.organizationSlug,
      SCHEDULE('Village Board'),
      new Date('2026-06-01T00:00:00.000Z'),
    )

    const report = await run(service.prisma, reader({}), { apply: true })

    expect(report.unreadable).toEqual([])
    expect(report.written).toEqual([office.id])
    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.sourceRunId).toBe(readable.id)
    expect(row.sourceRunId).not.toBe(unreadable.runId)
    expect(row.artifact).toMatchObject({ meeting_name: 'Village Board' })
  })

  it('reports the office unreadable only when no candidate parses', async () => {
    const office = await seedOffice()
    const newest = await seedPmfRun(
      office.organizationSlug,
      'missing.json',
      new Date('2026-06-02T00:00:00.000Z'),
    )
    await seedNativeRun(
      office.organizationSlug,
      { ...SCHEDULE('Village Board'), status: 'unknown' },
      new Date('2026-06-01T00:00:00.000Z'),
    )

    const report = await run(service.prisma, reader({}), { apply: true })

    expect(report.unreadable).toEqual([
      { electedOfficeId: office.id, runId: newest.runId },
    ])
    expect(report.written).toEqual([])
  })

  it('does not write over a row a concurrent newer run created', async () => {
    // The dry run's read said "nothing here", then a live run wrote a newer
    // row before the apply. The write is the comparison, so the backfill's
    // older schedule loses instead of overwriting the row.
    const office = await seedOffice()
    const current = await service.prisma.meetingSchedule.create({
      data: {
        electedOfficeId: office.id,
        artifact: SCHEDULE('Current schedule'),
        sourceRunId: 'concurrent-newer-run',
        sourceRunCreatedAt: new Date('2026-06-05T00:00:00.000Z'),
      },
    })
    await seedPmfRun(
      office.organizationSlug,
      'older.json',
      new Date('2026-06-01T00:00:00.000Z'),
    )

    const report = await run(
      service.prisma,
      reader({ 'older.json': JSON.stringify(SCHEDULE('Older schedule')) }),
      { apply: true },
    )

    expect(report.written).toEqual([])
    expect(report.upToDate).toEqual([office.id])
    const after = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(after.id).toBe(current.id)
    expect(after.sourceRunId).toBe('concurrent-newer-run')
  })

  it('takes the newer schedule when two engines finish at once', async () => {
    const office = await seedOffice()
    const older = await seedNativeRun(
      office.organizationSlug,
      SCHEDULE('Village Board'),
      new Date('2026-06-01T00:00:00.000Z'),
    )
    const newer = await seedPmfRun(
      office.organizationSlug,
      'newer.json',
      new Date('2026-06-03T00:00:00.000Z'),
    )

    await run(
      service.prisma,
      reader({ 'newer.json': JSON.stringify(SCHEDULE('City Council')) }),
      { apply: true },
    )

    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.sourceRunId).toBe(newer.runId)
    expect(row.sourceRunId).not.toBe(older.id)
  })

  it('aborts on an artifact-store failure instead of falling back to an older run', async () => {
    const office = await seedOffice()
    await seedPmfRun(office.organizationSlug, 'pmf.json')
    const failingReader: ArtifactReader = async () => {
      throw new Error('AccessDenied')
    }

    await expect(
      run(service.prisma, failingReader, { apply: true }),
    ).rejects.toThrow('AccessDenied')
    expect(
      await service.prisma.meetingSchedule.findUnique({
        where: { electedOfficeId: office.id },
      }),
    ).toBeNull()
  })

  it('counts an office that never ran a schedule', async () => {
    const office = await seedOffice()

    const report = await run(service.prisma, reader({}), { apply: true })

    expect(report.noSchedule).toBe(1)
    expect(report.written).toEqual([])
    expect(
      await service.prisma.meetingSchedule.findUnique({
        where: { electedOfficeId: office.id },
      }),
    ).toBeNull()
  })
})
