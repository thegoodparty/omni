import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { firstOrThrow } from '@/shared/test-utils/arrays.util'
import { ExperimentRunStatus } from '../../generated/prisma'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { ElectionsService } from '@/elections/services/elections.service'
import { addDays, getDay, parseISO, subDays } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { parseIsoDateAsUTC } from '@/shared/util/date.util'
import { useTestService } from '@/test-service'
import { MeetingBriefingsService } from '../services/meetingBriefings.service'

const service = useTestService()

const seedElectedOffice = async (orgSlug: string) => {
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  return service.prisma.electedOffice.create({
    data: {
      organizationSlug: orgSlug,
      userId: service.user.id,
    },
  })
}

// The schedule the product serves, written the way a run's completion writes
// it: the artifact is the row, the run only names where it came from.
const seedScheduleRow = async (
  organizationSlug: string,
  artifact: Record<string, unknown>,
  options?: { createdAt?: Date },
) => {
  const office = await service.prisma.electedOffice.findFirstOrThrow({
    where: { organizationSlug },
    select: { id: true },
  })
  const run = await service.prisma.experimentRun.create({
    data: {
      organizationSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'schedule-bucket',
      artifactKey: 'schedule-key.json',
      ...(options?.createdAt ? { createdAt: options.createdAt } : {}),
    },
  })
  await service.prisma.meetingSchedule.upsert({
    where: { electedOfficeId: office.id },
    create: {
      electedOfficeId: office.id,
      artifact,
      sourceRunId: run.runId,
      sourceRunCreatedAt: run.createdAt,
    },
    update: {
      artifact,
      sourceRunId: run.runId,
      sourceRunCreatedAt: run.createdAt,
    },
  })
  return run
}

const seedScheduleRun = async (
  organizationSlug: string,
  options?: {
    artifactBucket?: string
    artifactKey?: string
    createdAt?: Date
    artifact?: Record<string, unknown>
  },
) =>
  seedScheduleRow(organizationSlug, options?.artifact ?? foundSchedule, {
    ...(options?.createdAt ? { createdAt: options.createdAt } : {}),
  })

const foundSchedule = {
  status: 'found',
  meeting_name: 'City Council',
  location: 'City Hall Council Chambers, 200 Main St',
  rrule: 'FREQ=MONTHLY;BYDAY=2MO,4MO',
  human: '2nd and 4th Monday',
  time: '19:00',
  timezone: 'America/Denver',
  duration_minutes: 180,
  sources: [{ url: 'https://example.gov' }],
}

const mockS3 = (responses: Record<string, string | undefined>) => {
  const s3 = service.app.get(S3Service)
  vi.spyOn(s3, 'getFile').mockImplementation(
    async (_bucket, key) => responses[key],
  )
}

// Seed everything a briefing dispatch needs to resolve: org + position +
// elected office + a COMPLETED meeting_schedule artifact in S3 whose RRULE
// the caller controls (to land a meeting inside or outside the 3-day gate).
const seedBriefingTarget = async (orgSlug: string, rrule: string) => {
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id, positionId: 'br-pos-g' },
  })
  await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `test-campaign-${orgSlug}`,
      organizationSlug: orgSlug,
      details: {},
    },
  })
  const eo = await service.prisma.electedOffice.create({
    data: { organizationSlug: orgSlug, userId: service.user.id },
  })
  vi.spyOn(
    service.app.get(ElectionsService),
    'getPositionById',
  ).mockResolvedValue({
    id: 'pos-real',
    brPositionId: 'br-pos-g',
    brDatabaseId: 'br-db-g',
    state: 'MN',
    name: 'City Council',
    isServeIcp: true,
  })
  const artifactKey = `schedule-${orgSlug}.json`
  const run = await service.prisma.experimentRun.create({
    data: {
      organizationSlug: orgSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'schedule-bucket',
      artifactKey,
    },
  })
  const scheduleArtifact = {
    status: 'found',
    rrule,
    time: '23:59',
    timezone: 'America/Chicago',
    duration_minutes: 120,
    meeting_name: 'City Council',
    location: 'Council Chambers',
    sources: [],
    generated_at: new Date().toISOString(),
    human: 'test schedule',
    discovered_schedule_location: null,
  }
  await service.prisma.meetingSchedule.create({
    data: {
      electedOfficeId: eo.id,
      artifact: scheduleArtifact,
      sourceRunId: run.runId,
      sourceRunCreatedAt: run.createdAt,
    },
  })
  mockS3({ [artifactKey]: JSON.stringify(scheduleArtifact) })
  return eo
}

describe('GET /v1/meetings', () => {
  // `runsOnGpApi` reads process.env on every call, so a stub left in place
  // silently changes the engine every later test in this describe reads.
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns 404 when user has no elected office', async () => {
    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': 'nonexistent' },
    })

    expect(result.status).toBe(404)
  })

  it('returns scheduleKnown:false when no completed schedule run exists', async () => {
    const orgSlug = 'eo-no-schedule'
    await seedElectedOffice(orgSlug)

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ scheduleKnown: false, meetings: [] })
  })

  it('returns scheduleKnown:false when schedule artifact is not_found', async () => {
    const orgSlug = 'eo-not-found-schedule'
    await seedElectedOffice(orgSlug)
    const artifact = { status: 'not_found', sources: [] }
    await seedScheduleRun(orgSlug, { artifact })
    mockS3({ 'schedule-key.json': JSON.stringify(artifact) })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ scheduleKnown: false, meetings: [] })
  })

  it('returns projected meetings with hasBriefing:false when no briefings exist', async () => {
    const orgSlug = 'eo-projected'
    await seedElectedOffice(orgSlug)
    await seedScheduleRun(orgSlug)
    mockS3({ 'schedule-key.json': JSON.stringify(foundSchedule) })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data.scheduleKnown).toBe(true)
    expect(result.data.meetings.length).toBeGreaterThan(0)
    expect(
      result.data.meetings.every(
        (m: { hasBriefing: boolean }) => m.hasBriefing === false,
      ),
    ).toBe(true)
  })

  it('lists and previews meetings from a mixed monthly BYDAY rule', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: parseISO('2027-01-20T15:00:00Z'),
    })
    try {
      const orgSlug = 'eo-mixed-monthly-weekdays'
      const office = await seedBriefingTarget(
        orgSlug,
        'FREQ=MONTHLY;BYDAY=TU,3TH',
      )

      const list = await service.client.get('/v1/meetings', {
        headers: { 'x-organization-slug': orgSlug },
      })
      const preview = await service.client.get(
        `/v1/meetings/briefings/dispatch/preview?electedOfficeId=${office.id}`,
      )

      expect(list.status).toBe(200)
      expect(list.data.scheduleKnown).toBe(true)
      expect(list.data.meetings.slice(0, 3)).toMatchObject([
        { meetingDate: '2027-01-21' },
        { meetingDate: '2027-01-26' },
        { meetingDate: '2027-02-02' },
      ])
      expect(preview.status).toBe(200)
      expect(preview.data).toMatchObject({
        nextMeetingDate: '2027-01-21',
        imminentMeetingDate: '2027-01-21',
        gateWouldDispatch: true,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('every returned item carries schedule time/timezone/duration', async () => {
    const orgSlug = 'eo-item-shape'
    await seedElectedOffice(orgSlug)
    await seedScheduleRun(orgSlug)
    mockS3({ 'schedule-key.json': JSON.stringify(foundSchedule) })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    for (const m of result.data.meetings as Array<{
      meetingDate: string
      meetingTime: string
      meetingTimezone: string
      durationMinutes: number
      meetingName: string
      location: string
    }>) {
      expect(m.meetingTime).toBe('19:00')
      expect(m.meetingTimezone).toBe('America/Denver')
      expect(m.durationMinutes).toBe(180)
      expect(m.meetingName).toBe('City Council')
      expect(m.location).toBe('City Hall Council Chambers, 200 Main St')
      expect(m.meetingDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })

  it('emits the local date for early-morning schedules in a non-UTC timezone', async () => {
    const orgSlug = 'eo-tz'
    await seedElectedOffice(orgSlug)
    const artifact = {
      ...foundSchedule,
      time: '02:00',
      timezone: 'Pacific/Honolulu',
    }
    await seedScheduleRun(orgSlug, { artifact })
    mockS3({ 'schedule-key.json': JSON.stringify(artifact) })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    const dates = (result.data.meetings as Array<{ meetingDate: string }>).map(
      (m) => m.meetingDate,
    )
    expect(dates.length).toBeGreaterThan(0)
    for (const d of dates) {
      const day = getDay(parseISO(d))
      expect(day).toBe(1)
    }
  })

  it('returns an empty meeting list when the schedule artifact has a garbage rrule', async () => {
    const orgSlug = 'eo-bad-rrule'
    await seedElectedOffice(orgSlug)
    const artifact = { ...foundSchedule, rrule: 'FREQ=WEEKLY;BYDAY=BOGUS' }
    await seedScheduleRun(orgSlug, { artifact })
    mockS3({ 'schedule-key.json': JSON.stringify(artifact) })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ scheduleKnown: true, meetings: [] })
  })

  it('returns an empty meeting list when the schedule timezone is invalid', async () => {
    const orgSlug = 'eo-bad-tz'
    await seedElectedOffice(orgSlug)
    const artifact = { ...foundSchedule, timezone: 'Not/AReal_Zone' }
    await seedScheduleRun(orgSlug, { artifact })
    mockS3({ 'schedule-key.json': JSON.stringify(artifact) })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ scheduleKnown: true, meetings: [] })
  })

  it('handles a weekly schedule', async () => {
    const orgSlug = 'eo-weekly'
    await seedElectedOffice(orgSlug)
    const artifact = {
      ...foundSchedule,
      rrule: 'FREQ=WEEKLY;BYDAY=TU',
      human: 'every Tuesday',
    }
    await seedScheduleRun(orgSlug, { artifact })
    mockS3({ 'schedule-key.json': JSON.stringify(artifact) })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data.meetings.length).toBeGreaterThan(0)
    for (const m of result.data.meetings as Array<{ meetingDate: string }>) {
      const day = getDay(parseISO(m.meetingDate))
      expect(day).toBe(2)
    }
  })

  // The schedule is the product row whatever engine wrote it, so the switch
  // no longer changes what a reader sees.
  it('reads the schedule whichever engine the switch names', async () => {
    for (const switchValue of ['meeting_schedule', '']) {
      vi.stubEnv('AGENTS_ON_GP_API', switchValue)
      const orgSlug = `eo-schedule-engine-${switchValue || 'pmf'}`
      await seedElectedOffice(orgSlug)
      await seedScheduleRun(orgSlug)

      const result = await service.client.get('/v1/meetings', {
        headers: { 'x-organization-slug': orgSlug },
      })

      expect(result.status).toBe(200)
      expect(result.data.scheduleKnown).toBe(true)
      expect(result.data.meetings.length).toBeGreaterThan(0)
    }
    vi.unstubAllEnvs()
  })

  // A schedule that only ever ran on the PMF Engine has its artifact in S3 and
  // nothing on the run row, so the product row is the only place a reader can
  // find it. This is the backfilled state.
  it('serves a schedule that only ever ran on the PMF Engine', async () => {
    const orgSlug = 'eo-pmf-only-schedule'
    const office = await seedElectedOffice(orgSlug)
    const run = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey: 'schedule-key.json',
      },
    })
    await service.prisma.meetingSchedule.create({
      data: {
        electedOfficeId: office.id,
        artifact: foundSchedule,
        sourceRunId: run.runId,
        sourceRunCreatedAt: run.createdAt,
      },
    })
    // The run is deleted with the engine that owned it: nothing but the
    // product row is left.
    await service.prisma.experimentRun.delete({ where: { runId: run.runId } })
    mockS3({})

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data.scheduleKnown).toBe(true)
    expect(result.data.meetings.length).toBeGreaterThan(0)
    expect(
      firstOrThrow(result.data.meetings as Array<{ meetingName: string }>)
        .meetingName,
    ).toBe('City Council')
  })

  // A run that finishes after a newer one must not replace the schedule an
  // office is reading, and the ordering is the row's own column, not the run's.
  it('keeps the newer schedule when an older run lands last', async () => {
    const orgSlug = 'eo-schedule-older-last'
    const office = await seedElectedOffice(orgSlug)
    const current = await service.prisma.meetingSchedule.create({
      data: {
        electedOfficeId: office.id,
        artifact: { ...foundSchedule, meeting_name: 'New Council' },
        sourceRunId: 'newer-run',
        sourceRunCreatedAt: new Date('2026-06-05T00:00:00.000Z'),
      },
    })
    const older = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey: 'schedule-key.json',
        params: { elected_office_id: office.id },
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
      },
    })
    mockS3({
      'schedule-key.json': JSON.stringify({
        ...foundSchedule,
        meeting_name: 'Old Council',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(older)

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(
      firstOrThrow(result.data.meetings as Array<{ meetingName: string }>)
        .meetingName,
    ).toBe('New Council')
    const after = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(after.id).toBe(current.id)
    expect(after.sourceRunId).toBe('newer-run')
  })

  it('marks dates with existing briefings as hasBriefing:true', async () => {
    const orgSlug = 'eo-briefings'
    const eo = await seedElectedOffice(orgSlug)
    await seedScheduleRun(orgSlug)
    mockS3({ 'schedule-key.json': JSON.stringify(foundSchedule) })

    const probe = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })
    const targetDate = firstOrThrow(
      probe.data.meetings as Array<{ meetingDate: string }>,
    ).meetingDate

    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date(targetDate + 'T00:00:00Z'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: briefingRun.runId,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-key.json',
      },
    })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    const meetings = result.data.meetings as Array<{
      meetingDate: string
      hasBriefing: boolean
    }>
    expect(
      meetings.find((m) => m.meetingDate === targetDate)?.hasBriefing,
    ).toBe(true)
    expect(
      meetings
        .filter((m) => m.meetingDate !== targetDate)
        .every((m) => !m.hasBriefing),
    ).toBe(true)
  })

  it('returns actual briefings even when no schedule is known', async () => {
    const orgSlug = 'eo-briefings-no-schedule'
    const eo = await seedElectedOffice(orgSlug)
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    const today = formatInTimeZone(new Date(), 'UTC', 'yyyy-MM-dd')
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: parseIsoDateAsUTC(today),
        meetingTime: '20:00',
        meetingTimezone: 'America/Chicago',
        experimentRunId: briefingRun.runId,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-key.json',
      },
    })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data.scheduleKnown).toBe(false)
    expect(result.data.meetings).toEqual([
      expect.objectContaining({
        meetingDate: today,
        meetingTime: '20:00',
        meetingTimezone: 'America/Chicago',
        hasBriefing: true,
      }),
    ])
  })

  it('includes a MeetingBriefing row 30-45 days in the past', async () => {
    const orgSlug = 'eo-past-briefing-in-window'
    const eo = await seedElectedOffice(orgSlug)
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    const pastDate = formatInTimeZone(
      subDays(new Date(), 35),
      'UTC',
      'yyyy-MM-dd',
    )
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: parseIsoDateAsUTC(pastDate),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: briefingRun.runId,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-key.json',
      },
    })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data.meetings).toEqual([
      expect.objectContaining({ meetingDate: pastDate, hasBriefing: true }),
    ])
  })

  it('excludes a MeetingBriefing row more than 60 days in the past', async () => {
    const orgSlug = 'eo-past-briefing-outside-window'
    const eo = await seedElectedOffice(orgSlug)
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    const pastDate = formatInTimeZone(
      subDays(new Date(), 65),
      'UTC',
      'yyyy-MM-dd',
    )
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: parseIsoDateAsUTC(pastDate),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: briefingRun.runId,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-key.json',
      },
    })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    expect(result.data.meetings).toEqual([])
  })

  it('uses artifact meeting_name and location when present', async () => {
    const orgSlug = 'eo-artifact-fields'
    const eo = await seedElectedOffice(orgSlug)
    await seedScheduleRun(orgSlug)
    mockS3({ 'schedule-key.json': JSON.stringify(foundSchedule) })

    const probe = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })
    const targetDate = firstOrThrow(
      probe.data.meetings as Array<{ meetingDate: string }>,
    ).meetingDate

    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date(targetDate + 'T00:00:00Z'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: briefingRun.runId,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-key.json',
        artifact: {
          meeting_name: 'Special Session',
          location: 'Annex Hall, 42 Oak St',
        },
      },
    })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    const target = (
      result.data.meetings as Array<{
        meetingDate: string
        meetingName: string
        location: string
        hasBriefing: boolean
      }>
    ).find((m) => m.meetingDate === targetDate)
    expect(target?.meetingName).toBe('Special Session')
    expect(target?.location).toBe('Annex Hall, 42 Oak St')
    expect(target?.hasBriefing).toBe(true)
  })

  it('falls back to schedule when artifact lacks meeting_name/location', async () => {
    const orgSlug = 'eo-artifact-empty'
    const eo = await seedElectedOffice(orgSlug)
    await seedScheduleRun(orgSlug)
    mockS3({ 'schedule-key.json': JSON.stringify(foundSchedule) })

    const probe = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })
    const targetDate = firstOrThrow(
      probe.data.meetings as Array<{ meetingDate: string }>,
    ).meetingDate

    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date(targetDate + 'T00:00:00Z'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: briefingRun.runId,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-key.json',
        artifact: { meeting_name: '', location: '' },
      },
    })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    const target = (
      result.data.meetings as Array<{
        meetingDate: string
        meetingName: string
        location: string
      }>
    ).find((m) => m.meetingDate === targetDate)
    expect(target?.meetingName).toBe('City Council')
    expect(target?.location).toBe('City Hall Council Chambers, 200 Main St')
  })

  it('returns ad-hoc briefings outside the projected RRULE dates', async () => {
    const orgSlug = 'eo-adhoc-briefing'
    const eo = await seedElectedOffice(orgSlug)
    await seedScheduleRun(orgSlug)
    mockS3({ 'schedule-key.json': JSON.stringify(foundSchedule) })

    const probe = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })
    const projectedDates = new Set(
      (probe.data.meetings as Array<{ meetingDate: string }>).map(
        (m) => m.meetingDate,
      ),
    )

    let adhocDate = formatInTimeZone(new Date(), 'UTC', 'yyyy-MM-dd')
    while (projectedDates.has(adhocDate)) {
      adhocDate = formatInTimeZone(
        addDays(parseIsoDateAsUTC(adhocDate), 1),
        'UTC',
        'yyyy-MM-dd',
      )
    }

    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: parseIsoDateAsUTC(adhocDate),
        meetingTime: '20:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: briefingRun.runId,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-key.json',
      },
    })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })

    expect(result.status).toBe(200)
    const adhoc = (
      result.data.meetings as Array<{
        meetingDate: string
        hasBriefing: boolean
      }>
    ).find((m) => m.meetingDate === adhocDate)
    expect(adhoc).toBeDefined()
    expect(adhoc?.hasBriefing).toBe(true)
  })
})

const validBriefingArtifact = {
  id: 'b1',
  slug: 'city-council-june-8-2026',
  meetingId: 'm1',
  title: 'City Council June 8, 2026',
  meetingDate: 'June 8, 2026',
  status: 'briefing_ready',
  readingTimeMinutes: 8,
  generatedAt: '2026-05-13T14:22:08Z',
  meeting: {
    id: 'm1',
    name: 'City Council',
    body: 'City Council',
    type: 'city_council',
    scheduledAt: '2026-06-08T19:00:00-06:00',
    location: 'Council Chambers',
  },
  executiveSummary: 'Summary',
  agenda: [],
  actionItems: [],
}

const seedBriefing = async (
  eoId: string,
  orgSlug: string,
  options: {
    meetingDate: string
    artifactBucket: string | null
    artifactKey: string | null
    artifact?: PrismaJson.MeetingBriefingArtifact
  },
) => {
  const briefingRun = await service.prisma.experimentRun.create({
    data: {
      organizationSlug: orgSlug,
      experimentType: 'meeting_briefing',
      status: ExperimentRunStatus.COMPLETED,
    },
  })
  return service.prisma.meetingBriefing.create({
    data: {
      electedOfficeId: eoId,
      meetingDate: new Date(options.meetingDate + 'T00:00:00Z'),
      meetingTime: '19:00',
      meetingTimezone: 'America/Denver',
      experimentRunId: briefingRun.runId,
      artifactBucket: options.artifactBucket,
      artifactKey: options.artifactKey,
      ...(options.artifact ? { artifact: options.artifact } : {}),
    },
  })
}

describe('GET /v1/meetings/:date/briefing', () => {
  it('returns 400 when date param is malformed', async () => {
    const orgSlug = 'eo-bad-date'
    await seedElectedOffice(orgSlug)

    const result = await service.client.get(
      '/v1/meetings/06-08-2026/briefing',
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(400)
  })

  it('returns awaiting_agenda when no briefing row exists for that date', async () => {
    const orgSlug = 'eo-missing-briefing'
    await seedElectedOffice(orgSlug)

    const result = await service.client.get(
      '/v1/meetings/2026-06-08/briefing',
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(200)
    expect(result.data.status).toBe('awaiting_agenda')
    expect(result.data.meetingDate).toBe('2026-06-08')
  })

  it('returns schedule info in awaiting_agenda when schedule is known', async () => {
    const orgSlug = 'eo-awaiting-with-schedule'
    await seedElectedOffice(orgSlug)
    await seedScheduleRun(orgSlug)
    mockS3({ 'schedule-key.json': JSON.stringify(foundSchedule) })

    const result = await service.client.get(
      '/v1/meetings/2026-06-08/briefing',
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      status: 'awaiting_agenda',
      meetingDate: '2026-06-08',
      meetingName: foundSchedule.meeting_name,
      meetingTime: foundSchedule.time,
      meetingTimezone: foundSchedule.timezone,
      location: foundSchedule.location,
      durationMinutes: foundSchedule.duration_minutes,
    })
  })

  it('returns 404 when S3 object is missing', async () => {
    const orgSlug = 'eo-missing-s3'
    const eo = await seedElectedOffice(orgSlug)
    await seedBriefing(eo.id, orgSlug, {
      meetingDate: '2026-06-08',
      artifactBucket: 'briefing-bucket',
      artifactKey: 'missing-key.json',
    })
    mockS3({ 'missing-key.json': undefined })

    const result = await service.client.get(
      '/v1/meetings/2026-06-08/briefing',
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(404)
  })

  it('returns the artifact JSON augmented with the Prisma row briefing_id', async () => {
    const orgSlug = 'eo-passthrough'
    const eo = await seedElectedOffice(orgSlug)
    const seeded = await seedBriefing(eo.id, orgSlug, {
      meetingDate: '2026-06-08',
      artifactBucket: 'briefing-bucket',
      artifactKey: 'partial.json',
    })
    mockS3({
      'partial.json': JSON.stringify({ id: 'b1', status: 'briefing_ready' }),
    })

    const result = await service.client.get(
      '/v1/meetings/2026-06-08/briefing',
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(200)
    // The controller passes the artifact through verbatim and tacks the
    // Prisma row UUID onto it so the share URL can be built without a
    // second round-trip.
    expect(result.data).toEqual({
      id: 'b1',
      status: 'briefing_ready',
      briefing_id: seeded.id,
    })
  })

  it('returns the JSONB artifact of a native row with both S3 pointers null', async () => {
    const orgSlug = 'eo-native-row'
    const eo = await seedElectedOffice(orgSlug)
    const seeded = await seedBriefing(eo.id, orgSlug, {
      meetingDate: '2026-06-08',
      artifactBucket: null,
      artifactKey: null,
      artifact: validBriefingArtifact,
    })
    const getFile = vi.spyOn(service.app.get(S3Service), 'getFile')

    const result = await service.client.get(
      '/v1/meetings/2026-06-08/briefing',
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      ...validBriefingArtifact,
      briefing_id: seeded.id,
    })
    expect(getFile).not.toHaveBeenCalled()
  })

  it('returns 404 for a row with neither a JSONB artifact nor pointers', async () => {
    const orgSlug = 'eo-no-artifact'
    const eo = await seedElectedOffice(orgSlug)
    await seedBriefing(eo.id, orgSlug, {
      meetingDate: '2026-06-08',
      artifactBucket: null,
      artifactKey: null,
    })

    const result = await service.client.get(
      '/v1/meetings/2026-06-08/briefing',
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(404)
  })

  it('returns the parsed briefing artifact on success', async () => {
    const orgSlug = 'eo-success'
    const eo = await seedElectedOffice(orgSlug)
    await seedBriefing(eo.id, orgSlug, {
      meetingDate: '2026-06-08',
      artifactBucket: 'briefing-bucket',
      artifactKey: 'good.json',
    })
    mockS3({ 'good.json': JSON.stringify(validBriefingArtifact) })

    const result = await service.client.get(
      '/v1/meetings/2026-06-08/briefing',
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(200)
    expect(result.data.slug).toBe('city-council-june-8-2026')
    expect(result.data.readingTimeMinutes).toBe(8)
    expect(result.data.meeting.scheduledAt).toBe('2026-06-08T19:00:00-06:00')
  })
})

describe('POST /v1/meetings/briefings/dispatch', () => {
  beforeEach(() => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns 400 when body is missing required fields', async () => {
    const result = await service.client.post(
      '/v1/meetings/briefings/dispatch',
      {},
    )
    expect(result.status).toBe(400)
  })

  it('returns 404 when elected office is not found', async () => {
    const result = await service.client.post(
      '/v1/meetings/briefings/dispatch',
      { electedOfficeId: 'nonexistent', kind: 'schedule' },
    )
    expect(result.status).toBe(404)
  })

  it('returns 200 and dispatches when admin sends a valid request', async () => {
    const orgSlug = `eo-dispatch-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id, positionId: 'br-pos-d' },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: `test-campaign-${orgSlug}`,
        organizationSlug: orgSlug,
        details: {},
      },
    })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    vi.spyOn(
      service.app.get(ElectionsService),
      'getPositionById',
    ).mockResolvedValue({
      id: 'pos-real',
      brPositionId: 'br-pos-d',
      brDatabaseId: 'br-db-d',
      state: 'MN',
      name: 'City Council',
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    const result = await service.client.post(
      '/v1/meetings/briefings/dispatch',
      { electedOfficeId: eo.id, kind: 'schedule' },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ dispatched: true, kind: 'schedule' })
    expect(dispatchSpy).toHaveBeenCalledWith({
      type: 'meeting_schedule',
      organizationSlug: orgSlug,
      clerkUserId: service.user.clerkId!,
      priority: 'HIGH',
      params: {
        elected_office_id: eo.id,
        state: 'MN',
        office: 'City Council',
      },
    })
  })

  it('with useImminenceGate, dispatches a briefing when a meeting is inside the 3-day window', async () => {
    const orgSlug = `eo-gate-in-${Date.now()}`
    const eo = await seedBriefingTarget(orgSlug, 'FREQ=DAILY')
    const dispatchedRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.RUNNING,
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(dispatchedRun)

    const result = await service.client.post(
      '/v1/meetings/briefings/dispatch',
      { electedOfficeId: eo.id, kind: 'briefing', useImminenceGate: true },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ dispatched: true, kind: 'briefing' })
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        organizationSlug: orgSlug,
      }),
    )
  })

  it('with useImminenceGate, returns 201 dispatched:false when the schedule has no usable recurrence', async () => {
    // A legacy `found` artifact with no rrule reads back through the lenient
    // stored schema as an empty string, which rrulestr('') throws on. The gate
    // must answer "no meeting" rather than fail the request.
    const orgSlug = `eo-gate-empty-rrule-${Date.now()}`
    const eo = await seedBriefingTarget(orgSlug, '')
    const dispatchSpy = vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    )

    const result = await service.client.post(
      '/v1/meetings/briefings/dispatch',
      { electedOfficeId: eo.id, kind: 'briefing', useImminenceGate: true },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ dispatched: false, kind: 'briefing' })
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('with useImminenceGate, returns 201 dispatched:false (no dispatch) when the next meeting is outside the 3-day window', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
    try {
      const orgSlug = `eo-gate-out-${Date.now()}`
      // Next occurrence is the 5th — 4 days out: inside the old 5-day
      // window, outside 3, inside 60.
      const eo = await seedBriefingTarget(orgSlug, 'FREQ=MONTHLY;BYMONTHDAY=5')
      const dispatchSpy = vi
        .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
        .mockResolvedValue(undefined)

      const result = await service.client.post(
        '/v1/meetings/briefings/dispatch',
        { electedOfficeId: eo.id, kind: 'briefing', useImminenceGate: true },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({ dispatched: false, kind: 'briefing' })
      expect(dispatchSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('without the gate, still dispatches that same out-of-window meeting (60-day manual window)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
    try {
      const orgSlug = `eo-nogate-${Date.now()}`
      const eo = await seedBriefingTarget(orgSlug, 'FREQ=MONTHLY;BYMONTHDAY=5')
      const dispatchedRun = await service.prisma.experimentRun.create({
        data: {
          organizationSlug: orgSlug,
          experimentType: 'meeting_briefing',
          status: ExperimentRunStatus.RUNNING,
        },
      })
      const dispatchSpy = vi
        .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
        .mockResolvedValue(dispatchedRun)

      const result = await service.client.post(
        '/v1/meetings/briefings/dispatch',
        { electedOfficeId: eo.id, kind: 'briefing' },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({ dispatched: true, kind: 'briefing' })
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'meeting_briefing' }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('with useImminenceGate, skips when a future briefing already covers the official', async () => {
    const orgSlug = `eo-gate-dedupe-${Date.now()}`
    const eo = await seedBriefingTarget(orgSlug, 'FREQ=DAILY')
    const existingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2099-12-31'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: existingRun.runId,
        artifactBucket: 'b',
        artifactKey: 'existing.json',
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    const result = await service.client.post(
      '/v1/meetings/briefings/dispatch',
      { electedOfficeId: eo.id, kind: 'briefing', useImminenceGate: true },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ dispatched: false, kind: 'briefing' })
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('403s a user session dispatching against an office it does not own', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `other-${Date.now()}`,
        email: `other-${Date.now()}@test.example`,
        firstName: 'Other',
        lastName: 'User',
      },
    })
    const orgSlug = `eo-idor-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: otherUser.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: otherUser.id },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    const result = await service.client.post(
      '/v1/meetings/briefings/dispatch',
      { electedOfficeId: eo.id, kind: 'briefing', useImminenceGate: true },
    )

    expect(result.status).toBe(403)
    expect(dispatchSpy).not.toHaveBeenCalled()
  })
})

describe('GET /v1/meetings/briefings/dispatch/preview', () => {
  it('returns 400 when electedOfficeId is missing', async () => {
    const result = await service.client.get(
      '/v1/meetings/briefings/dispatch/preview',
    )
    expect(result.status).toBe(400)
  })

  it('returns 404 when elected office is not found', async () => {
    const result = await service.client.get(
      '/v1/meetings/briefings/dispatch/preview?electedOfficeId=nonexistent',
    )
    expect(result.status).toBe(404)
  })

  it('403s a user session previewing an office it does not own', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `other-prev-${Date.now()}`,
        email: `other-prev-${Date.now()}@test.example`,
        firstName: 'Other',
        lastName: 'User',
      },
    })
    const orgSlug = `eo-prev-idor-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: otherUser.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: otherUser.id },
    })

    const result = await service.client.get(
      `/v1/meetings/briefings/dispatch/preview?electedOfficeId=${eo.id}`,
    )
    expect(result.status).toBe(403)
  })

  it('reports gateWouldDispatch when uncovered and a meeting is imminent', async () => {
    const orgSlug = `eo-prev-pass-${Date.now()}`
    const eo = await seedBriefingTarget(orgSlug, 'FREQ=DAILY')

    const result = await service.client.get(
      `/v1/meetings/briefings/dispatch/preview?electedOfficeId=${eo.id}`,
    )

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      contextOk: true,
      isServeIcp: true,
      scheduleKnown: true,
      nextMeetingDate: expect.any(String),
      imminentMeetingDate: expect.any(String),
      coveredByBriefingDate: null,
      gateWouldDispatch: true,
      overrideWouldDispatch: true,
    })
  })

  it('reports isServeIcp:false without gating dispatch on it', async () => {
    const orgSlug = `eo-prev-icp-${Date.now()}`
    const eo = await seedBriefingTarget(orgSlug, 'FREQ=DAILY')
    vi.spyOn(
      service.app.get(ElectionsService),
      'getPositionById',
    ).mockResolvedValue({
      id: 'pos-real',
      brPositionId: 'br-pos-g',
      brDatabaseId: 'br-db-g',
      state: 'MN',
      name: 'City Council',
      isServeIcp: false,
    })

    const result = await service.client.get(
      `/v1/meetings/briefings/dispatch/preview?electedOfficeId=${eo.id}`,
    )

    expect(result.status).toBe(200)
    expect(result.data.isServeIcp).toBe(false)
    expect(result.data.gateWouldDispatch).toBe(true)
    expect(result.data.imminentMeetingDate).toEqual(expect.any(String))
    expect(result.data.overrideWouldDispatch).toBe(true)
  })

  it('reports a gate skip when a future briefing already covers the official', async () => {
    const orgSlug = `eo-prev-covered-${Date.now()}`
    const eo = await seedBriefingTarget(orgSlug, 'FREQ=DAILY')
    const existingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2099-12-31'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: existingRun.runId,
        artifactBucket: 'b',
        artifactKey: 'existing.json',
      },
    })

    const result = await service.client.get(
      `/v1/meetings/briefings/dispatch/preview?electedOfficeId=${eo.id}`,
    )

    expect(result.status).toBe(200)
    expect(result.data.coveredByBriefingDate).toBe('2099-12-31')
    expect(result.data.gateWouldDispatch).toBe(false)
    expect(result.data.overrideWouldDispatch).toBe(true)
  })

  it('reports scheduleKnown:false and no dispatch paths when no schedule exists', async () => {
    const orgSlug = `eo-prev-nosched-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id, positionId: 'br-pos-g' },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: `test-campaign-${orgSlug}`,
        organizationSlug: orgSlug,
        details: {},
      },
    })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    vi.spyOn(
      service.app.get(ElectionsService),
      'getPositionById',
    ).mockResolvedValue({
      id: 'pos-real',
      brPositionId: 'br-pos-g',
      brDatabaseId: 'br-db-g',
      state: 'MN',
      name: 'City Council',
      isServeIcp: true,
    })

    const result = await service.client.get(
      `/v1/meetings/briefings/dispatch/preview?electedOfficeId=${eo.id}`,
    )

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      contextOk: true,
      isServeIcp: true,
      scheduleKnown: false,
      nextMeetingDate: null,
      imminentMeetingDate: null,
      coveredByBriefingDate: null,
      gateWouldDispatch: false,
      overrideWouldDispatch: false,
    })
  })

  it('reports override-only when the next meeting is beyond 3 days but within 60', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
    try {
      const orgSlug = `eo-prev-out-${Date.now()}`
      const eo = await seedBriefingTarget(orgSlug, 'FREQ=MONTHLY;BYMONTHDAY=5')

      const result = await service.client.get(
        `/v1/meetings/briefings/dispatch/preview?electedOfficeId=${eo.id}`,
      )

      expect(result.status).toBe(200)
      expect(result.data.imminentMeetingDate).toBeNull()
      expect(result.data.nextMeetingDate).toEqual(expect.any(String))
      expect(result.data.gateWouldDispatch).toBe(false)
      expect(result.data.overrideWouldDispatch).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the first meeting an official states', () => {
  // Monday, January 4 2027. The schedule meets every Thursday at 7 pm.
  const NOW = new Date('2027-01-04T15:00:00Z')
  const weeklyThursday = { ...foundSchedule, rrule: 'FREQ=WEEKLY;BYDAY=TH' }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const seedOfficeWithSchedule = async (orgSlug: string) => {
    const office = await seedElectedOffice(orgSlug)
    await seedScheduleRun(orgSlug, { artifact: weeklyThursday })
    return office
  }

  const request = (orgSlug: string) => ({
    headers: { 'x-organization-slug': orgSlug },
  })

  const stateFirstMeeting = (
    orgSlug: string,
    meetingDate: string,
    meetingTime: string,
  ) =>
    service.client.put(
      '/v1/meetings/first-meeting',
      { meetingDate, meetingTime },
      request(orgSlug),
    )

  const listFor = async (orgSlug: string) => {
    const result = await service.client.get('/v1/meetings', request(orgSlug))
    expect(result.status).toBe(200)
    return result.data as {
      scheduleKnown: boolean
      meetings: Array<Record<string, string | number | boolean | null>>
    }
  }

  it('marks every row from the schedule as the schedule’s', async () => {
    const orgSlug = 'eo-first-meeting-none'
    await seedOfficeWithSchedule(orgSlug)

    const { meetings } = await listFor(orgSlug)

    expect(meetings.slice(0, 2)).toEqual([
      expect.objectContaining({
        meetingDate: '2027-01-07',
        source: 'schedule',
      }),
      expect.objectContaining({
        meetingDate: '2027-01-14',
        source: 'schedule',
      }),
    ])
  })

  it('stands in for the schedule’s meeting that day and drops the ones before it', async () => {
    const orgSlug = 'eo-first-meeting-same-day'
    await seedOfficeWithSchedule(orgSlug)

    const saved = await stateFirstMeeting(orgSlug, '2027-01-14', '18:30')
    expect(saved.status).toBe(200)
    expect(saved.data).toEqual({
      meetingDate: '2027-01-14',
      meetingTime: '18:30',
    })

    const { scheduleKnown, meetings } = await listFor(orgSlug)

    expect(scheduleKnown).toBe(true)
    expect(meetings.slice(0, 2)).toEqual([
      {
        meetingDate: '2027-01-14',
        meetingTime: '18:30',
        meetingTimezone: 'America/Denver',
        durationMinutes: 180,
        meetingName: 'City Council',
        location: 'City Hall Council Chambers, 200 Main St',
        hasBriefing: false,
        userAgendaStatus: null,
        userAgendaReason: null,
        source: 'official',
      },
      expect.objectContaining({
        meetingDate: '2027-01-21',
        meetingTime: '19:00',
        source: 'schedule',
      }),
    ])
  })

  it('adds a day the schedule does not have', async () => {
    const orgSlug = 'eo-first-meeting-other-day'
    await seedOfficeWithSchedule(orgSlug)
    await stateFirstMeeting(orgSlug, '2027-01-12', '09:00')

    const { meetings } = await listFor(orgSlug)

    expect(meetings.slice(0, 2)).toEqual([
      expect.objectContaining({
        meetingDate: '2027-01-12',
        meetingTime: '09:00',
        source: 'official',
      }),
      expect.objectContaining({
        meetingDate: '2027-01-14',
        source: 'schedule',
      }),
    ])
  })

  it('keeps the latest answer, and goes back to the schedule when cleared', async () => {
    const orgSlug = 'eo-first-meeting-clear'
    const office = await seedOfficeWithSchedule(orgSlug)
    await stateFirstMeeting(orgSlug, '2027-01-12', '09:00')
    await stateFirstMeeting(orgSlug, '2027-01-19', '10:15')
    expect(
      await service.prisma.statedFirstMeeting.findMany({
        where: { electedOfficeId: office.id },
        select: { meetingDate: true, meetingTime: true },
      }),
    ).toEqual([{ meetingDate: new Date('2027-01-19'), meetingTime: '10:15' }])

    const cleared = await service.client.delete(
      '/v1/meetings/first-meeting',
      request(orgSlug),
    )
    const clearedAgain = await service.client.delete(
      '/v1/meetings/first-meeting',
      request(orgSlug),
    )
    expect([cleared.status, clearedAgain.status]).toEqual([204, 204])

    const { meetings } = await listFor(orgSlug)
    expect(meetings[0]).toMatchObject({
      meetingDate: '2027-01-07',
      source: 'schedule',
    })
    expect(meetings.every((meeting) => meeting.source === 'schedule')).toBe(
      true,
    )
  })

  it('keeps it on the list through its own evening, when UTC is already on the next day', async () => {
    const orgSlug = 'eo-first-meeting-evening'
    await seedOfficeWithSchedule(orgSlug)
    await stateFirstMeeting(orgSlug, '2027-01-14', '21:00')
    // Thursday 6:30 pm on the schedule's Mountain clock, before it starts.
    // In UTC it is already Friday.
    vi.setSystemTime(new Date('2027-01-15T01:30:00Z'))

    const { meetings } = await listFor(orgSlug)

    expect(meetings.slice(0, 2)).toEqual([
      expect.objectContaining({
        meetingDate: '2027-01-14',
        meetingTime: '21:00',
        source: 'official',
      }),
      expect.objectContaining({
        meetingDate: '2027-01-21',
        source: 'schedule',
      }),
    ])
  })

  it('stops shaping the list once its day has passed', async () => {
    const orgSlug = 'eo-first-meeting-past'
    const office = await seedOfficeWithSchedule(orgSlug)
    await service.prisma.statedFirstMeeting.create({
      data: {
        electedOfficeId: office.id,
        meetingDate: new Date('2026-12-29'),
        meetingTime: '18:30',
      },
    })

    const { meetings } = await listFor(orgSlug)

    expect(meetings[0]).toMatchObject({
      meetingDate: '2027-01-07',
      source: 'schedule',
    })
  })

  it('falls back to the official’s stated meeting when the stored schedule is unusable', async () => {
    const cases = [
      { slug: 'rrule', artifact: { ...weeklyThursday, rrule: 'garbage' } },
      { slug: 'time', artifact: { ...weeklyThursday, time: '' } },
      {
        slug: 'timezone',
        artifact: { ...weeklyThursday, timezone: 'Mars/Olympus_Mons' },
      },
    ]
    for (const { slug, artifact } of cases) {
      const orgSlug = `eo-first-meeting-broken-${slug}`
      await seedElectedOffice(orgSlug)
      await seedScheduleRun(orgSlug, { artifact })
      await stateFirstMeeting(orgSlug, '2027-01-12', '18:30')

      const { scheduleKnown, meetings } = await listFor(orgSlug)

      expect(scheduleKnown).toBe(true)
      expect(meetings[0]).toMatchObject({
        meetingDate: '2027-01-12',
        meetingTime: '18:30',
        source: 'official',
      })
    }
  })

  it('is listed with defaults when no schedule was found', async () => {
    const orgSlug = 'eo-first-meeting-no-schedule'
    await seedElectedOffice(orgSlug)
    await stateFirstMeeting(orgSlug, '2027-01-12', '18:30')

    expect(await listFor(orgSlug)).toEqual({
      scheduleKnown: false,
      meetings: [
        {
          meetingDate: '2027-01-12',
          meetingTime: '18:30',
          // No position on this office, so no state: Eastern.
          meetingTimezone: 'America/New_York',
          durationMinutes: 120,
          meetingName: '',
          location: '',
          hasBriefing: false,
          userAgendaStatus: null,
          userAgendaReason: null,
          source: 'official',
        },
      ],
    })
  })

  it('keeps the official’s time on its row once that day has a briefing', async () => {
    const orgSlug = 'eo-first-meeting-briefed'
    const office = await seedOfficeWithSchedule(orgSlug)
    await stateFirstMeeting(orgSlug, '2027-01-12', '18:30')
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: office.id,
        meetingDate: new Date('2027-01-12'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: briefingRun.runId,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-key.json',
      },
    })

    const { meetings } = await listFor(orgSlug)

    expect(meetings[0]).toMatchObject({
      meetingDate: '2027-01-12',
      meetingTime: '18:30',
      hasBriefing: true,
      source: 'official',
    })
  })

  it('gives the official’s time for that day while its briefing is awaited', async () => {
    const orgSlug = 'eo-first-meeting-awaiting'
    await seedOfficeWithSchedule(orgSlug)
    await stateFirstMeeting(orgSlug, '2027-01-12', '18:30')

    const stated = await service.client.get(
      '/v1/meetings/2027-01-12/briefing',
      request(orgSlug),
    )
    const scheduled = await service.client.get(
      '/v1/meetings/2027-01-14/briefing',
      request(orgSlug),
    )

    expect(stated.data).toMatchObject({
      status: 'awaiting_agenda',
      meetingTime: '18:30',
      meetingTimezone: 'America/Denver',
    })
    expect(scheduled.data).toMatchObject({ meetingTime: '19:00' })
  })

  it.each([
    ['a day that does not exist', '2027-02-31', '18:30'],
    ['a date in another format', '01/12/2027', '18:30'],
    ['a 12-hour time', '2027-01-12', '6:30 pm'],
    ['an hour past 23', '2027-01-12', '24:00'],
  ])('refuses %s', async (_, meetingDate, meetingTime) => {
    const orgSlug = 'eo-first-meeting-invalid'
    await seedElectedOffice(orgSlug)

    const result = await stateFirstMeeting(orgSlug, meetingDate, meetingTime)

    expect(result.status).toBe(400)
  })

  it('needs an office the caller holds', async () => {
    const put = await stateFirstMeeting('eo-not-mine', '2027-01-12', '18:30')
    const remove = await service.client.delete(
      '/v1/meetings/first-meeting',
      request('eo-not-mine'),
    )

    expect([put.status, remove.status]).toEqual([404, 404])
  })

  it('shows in the dispatch preview as the next meeting', async () => {
    const orgSlug = `eo-first-meeting-preview-${Date.now()}`
    const office = await seedBriefingTarget(orgSlug, 'FREQ=WEEKLY;BYDAY=TH')
    await stateFirstMeeting(orgSlug, '2027-01-06', '18:30')

    const result = await service.client.get(
      `/v1/meetings/briefings/dispatch/preview?electedOfficeId=${office.id}`,
    )

    expect(result.data).toMatchObject({
      imminentMeetingDate: '2027-01-06',
      nextMeetingDate: '2027-01-06',
      gateWouldDispatch: true,
    })
  })
})
