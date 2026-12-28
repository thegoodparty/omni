import {
  AgentRunStatus,
  MeetingResourceLocationType,
} from '../../generated/prisma'
import { addMinutes, subDays } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { AgentsService } from '@/agents/agents.service'
import { CommunityIssueDispatchService } from '@/communityIssues/services/communityIssueDispatch.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { useTestService } from '@/test-service'
import { DashboardCardsService } from '@/dashboardCards/services/dashboardCards.service'
import { BriefingItemLinksService } from './briefingItemLinks.service'
// Imported after useTestService: analytics.service sits on a circular import
// chain (analytics -> users -> campaigns -> analytics) and must not be the
// first app-graph module evaluated, or Nest sees an undefined DI token.
import { AnalyticsService } from '@/analytics/analytics.service'
import { MeetingBriefingsService } from './meetingBriefings.service'
import type { MeetingScheduleOutput } from '../meetingScheduleAgent/meetingSchedule.schema'

const service = useTestService({ jobs: true })

// Most suites below exercise dispatch paths that (as of the activity-gated
// dispatch feature) skip inactive users. Default the shared test user to
// "active" so those paths are unaffected — the dedicated activity-gate tests
// further down set an explicit stale/absent lastVisited instead.
beforeEach(async () => {
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { metaData: { lastVisited: Date.now() } },
  })
})

const seedOrgAndCampaign = async (
  orgSlug: string,
  options: {
    positionId?: string
    overrideDistrictId?: string
    customPositionName?: string
  } = {},
) => {
  await service.prisma.organization.create({
    data: {
      slug: orgSlug,
      ownerId: service.user.id,
      positionId: options.positionId ?? null,
      overrideDistrictId: options.overrideDistrictId ?? null,
      customPositionName: options.customPositionName ?? null,
    },
  })
  await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `test-campaign-${orgSlug}`,
      organizationSlug: orgSlug,
      details: {},
    },
  })
}

const mockS3 = (responses: Record<string, string | undefined>) => {
  vi.spyOn(service.app.get(S3Service), 'getFile').mockImplementation(
    async (_bucket, key) => responses[key],
  )
}

const mockResolveServeContext = (
  result: Awaited<ReturnType<OrganizationsService['resolveServeContext']>>,
) => {
  const spy = vi.spyOn(
    service.app.get(OrganizationsService),
    'resolveServeContext',
  )
  spy.mockResolvedValue(result)
  return spy
}

/**
 * Seed the office’s product schedule.
 *
 * Defaults: FREQ=DAILY with time 23:59 in America/Chicago — guarantees
 * the schedule projects a meeting inside any reasonable test window so
 * the imminence gate passes. Tests that need a meeting OUTSIDE the
 * window can pass a long-interval RRULE explicitly.
 */
const seedScheduleForOrg = async (
  orgSlug: string,
  schedule: Partial<{
    status: 'found' | 'not_found'
    jurisdiction: string
    rrule: string
    exdates: string[]
    rdates: string[]
    time: string
    timezone: string
    duration_minutes: number
    meeting_name: string
    location: string
  }> = {},
) => {
  const artifactKey = `schedule-${orgSlug}.json`
  const body: MeetingScheduleOutput = {
    status: schedule.status ?? 'found',
    jurisdiction: schedule.jurisdiction ?? 'Test City',
    rrule: schedule.rrule ?? 'FREQ=DAILY',
    exdates: schedule.exdates ?? [],
    rdates: schedule.rdates ?? [],
    time: schedule.time ?? '23:59',
    timezone: schedule.timezone ?? 'America/Chicago',
    duration_minutes: schedule.duration_minutes ?? 120,
    meeting_name: schedule.meeting_name ?? 'City Council',
    location: schedule.location ?? 'Council Chambers',
    sources: [],
    generated_at: new Date().toISOString(),
    human: 'Daily test schedule',
    discovered_schedule_location: null,
  } as MeetingScheduleOutput
  const office =
    (await service.prisma.electedOffice.findFirst({
      where: { organizationSlug: orgSlug },
      select: { id: true },
    })) ??
    (await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
      select: { id: true },
    }))
  const sourceRunCreatedAt = new Date('2000-01-01T00:00:00.000Z')
  await service.prisma.meetingSchedule.upsert({
    where: { electedOfficeId: office.id },
    create: {
      electedOfficeId: office.id,
      artifact: body,
      sourceRunId: `seed-schedule-${orgSlug}`,
      sourceRunCreatedAt,
    },
    update: {
      artifact: body,
      sourceRunId: `seed-schedule-${orgSlug}`,
      sourceRunCreatedAt,
    },
  })
  mockS3({ [artifactKey]: JSON.stringify(body) })
  return { artifactKey, body }
}

// A meeting_schedule AgentRun the native schedule hook can name.
const seedScheduleCompletion = (orgSlug: string) =>
  service.prisma.agentRun.create({
    data: {
      agentName: 'meeting_schedule',
      organizationSlug: orgSlug,
      status: AgentRunStatus.running,
      manifest: {},
      shapeHash: 'fixture',
      input: { organizationSlug: orgSlug },
    },
  })

// A native schedule completion: the run row the artifact names, then the hook
// that writes the office's schedule row and chains a briefing.
const completeScheduleRun = async (
  run: { id: string; organizationSlug: string },
  schedule: MeetingScheduleOutput,
) =>
  service.app
    .get(MeetingBriefingsService)
    .onScheduleArtifact(
      { runId: run.id, organizationSlug: run.organizationSlug },
      schedule,
    )

// The briefing half, same shape: the artifact is the row's, never an object.
const completeBriefingRun = async (
  run: { id: string; organizationSlug: string },
  artifact: PrismaJson.MeetingBriefingArtifact,
) =>
  service.app
    .get(MeetingBriefingsService)
    .onBriefingArtifact(
      { runId: run.id, organizationSlug: run.organizationSlug },
      artifact,
    )

const seedBriefingCompletion = (orgSlug: string, createdAt?: Date) =>
  service.prisma.agentRun.create({
    data: {
      agentName: 'meeting_briefing',
      organizationSlug: orgSlug,
      status: AgentRunStatus.running,
      manifest: {},
      shapeHash: 'fixture',
      input: { organizationSlug: orgSlug },
      ...(createdAt ? { createdAt } : {}),
    },
  })

describe('POST /v1/elected-office dispatches schedule only (briefing chains via onScheduleArtifact)', () => {
  beforeEach(() => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
    mockResolveServeContext(null)
    vi.spyOn(
      service.app.get(CommunityIssueDispatchService),
      'onElectedOfficeCreated',
    ).mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // The create-time dispatch runs only for an office created onboarded; an
  // unfinished one gets it at the pledge (electedOffice.controller.test.ts).
  const FINISHED_OFFICE = {
    termStartDate: '2025-01-01',
    termEndDate: '2029-01-01',
    onboardingCompletedAt: '2026-02-01T00:00:00.000Z',
  }

  it('skips dispatch when MEETINGS_AUTOMATION_ENABLED is unset', async () => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', '')
    const orgSlug = `eo-gate-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-gate' })

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    const res = await service.client.post(
      '/v1/elected-office',
      FINISHED_OFFICE,
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(res.status).toBe(200)
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('dispatches meeting_schedule only (briefing fires later after the schedule completes)', async () => {
    const orgSlug = `eo-create-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-123' })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    const res = await service.client.post(
      '/v1/elected-office',
      FINISHED_OFFICE,
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(res.status).toBe(200)
    // Only the schedule fires on creation. The briefing is chained later
    // in onScheduleArtifact once the schedule lands and the
    // imminence gate confirms a meeting inside the 3-day window.
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith('meeting_schedule', {
      organizationSlug: expect.stringMatching(/^eo-/) as string,
      state: 'MN',
      office: 'City Council',
      today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
    })
  })

  it('does not dispatch when org has no position', async () => {
    const orgSlug = `eo-no-position-${Date.now()}`
    await seedOrgAndCampaign(orgSlug)

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    const res = await service.client.post(
      '/v1/elected-office',
      FINISHED_OFFICE,
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(res.status).toBe(200)
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  const usableSchedule = {
    status: 'found',
    rrule: 'FREQ=DAILY',
    time: '23:59',
    timezone: 'America/Chicago',
  }
  const unusableSchedule = {
    ...usableSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=INVALID',
  }

  it.each([
    ['a usable schedule', usableSchedule, null, false],
    ['a not_found result', { status: 'not_found' }, null, false],
    [
      'an unusable schedule and a completed run',
      unusableSchedule,
      AgentRunStatus.completed,
      true,
    ],
    [
      'an unusable schedule and a queued run',
      unusableSchedule,
      AgentRunStatus.queued,
      false,
    ],
    [
      'an unusable schedule and a running run',
      unusableSchedule,
      AgentRunStatus.running,
      false,
    ],
  ] as const)(
    'on create retry with %s, applies the schedule dedupe',
    async (_, artifact, runStatus, shouldDispatch) => {
      const orgSlug = 'eo-dedup-product-schedule'
      await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-dedup' })
      const headers = { 'x-organization-slug': orgSlug }
      const dispatchSpy = vi
        .spyOn(service.app.get(AgentsService), 'run')
        .mockResolvedValue({ runId: 'agent-run' })

      const first = await service.client.post(
        '/v1/elected-office',
        FINISHED_OFFICE,
        { headers },
      )
      expect(first.status).toBe(200)
      expect(dispatchSpy).not.toHaveBeenCalled()
      const office = await service.prisma.electedOffice.findUniqueOrThrow({
        where: { id: first.data.id as string },
        select: { organizationSlug: true },
      })
      const run = runStatus
        ? await service.prisma.agentRun.create({
            data: {
              organizationSlug: office.organizationSlug,
              agentName: 'meeting_schedule',
              status: runStatus,
              manifest: {},
              shapeHash: 'fixture',
              input: { organizationSlug: orgSlug },
              ...(runStatus === AgentRunStatus.completed ? { artifact } : {}),
            },
          })
        : null
      await service.prisma.meetingSchedule.create({
        data: {
          electedOfficeId: first.data.id as string,
          artifact,
          sourceRunId: run?.id ?? 'seed-schedule',
          sourceRunCreatedAt: run?.createdAt ?? new Date(),
        },
      })
      mockResolveServeContext({ state: 'MN', positionName: 'City Council' })

      const retry = await service.client.post(
        '/v1/elected-office',
        FINISHED_OFFICE,
        { headers },
      )

      expect(retry.status).toBe(200)
      expect(retry.data.id).toBe(first.data.id)
      expect(dispatchSpy).toHaveBeenCalledTimes(shouldDispatch ? 1 : 0)
    },
  )

  it('skips schedule dispatch when a QUEUED schedule run already exists for the org', async () => {
    const suffix = Date.now()
    const owner = await service.prisma.user.create({
      data: {
        email: `dedup-queued-${suffix}@example.com`,
        clerkId: `clerk-queued-${suffix}`,
      },
    })
    const orgSlug = `eo-dedup-queued-${suffix}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: owner.id },
    })
    const electedOffice = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: owner.id },
    })
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: 'meeting_schedule',
        status: AgentRunStatus.queued,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: orgSlug },
      },
    })

    mockResolveServeContext({ state: 'MN', positionName: 'City Council' })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.app
      .get(MeetingBriefingsService)
      .onElectedOfficeCreated(electedOffice)

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  // A completed run without product content may predate the schedule row.
  it('re-dispatches when the only existing run completed without a schedule row', async () => {
    const suffix = Date.now()
    const owner = await service.prisma.user.create({
      data: {
        email: `dedup-flip-${suffix}@example.com`,
        clerkId: `clerk-${suffix}`,
        firstName: 'Test',
        lastName: 'Official',
      },
    })
    const orgSlug = `eo-dedup-flip-${suffix}`
    await service.prisma.organization.create({
      data: {
        slug: orgSlug,
        ownerId: owner.id,
        positionId: `br-pos-dedup-flip-${suffix}`,
      },
    })
    const electedOffice = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: owner.id },
    })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_schedule',
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: orgSlug },
      },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.app
      .get(MeetingBriefingsService)
      .onElectedOfficeCreated(electedOffice)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
  })

  // A new office without a product result or an in-flight run can dispatch
  // as soon as its context is available.
  it('dispatches the same office when no schedule exists to dedupe on', async () => {
    const suffix = Date.now()
    const owner = await service.prisma.user.create({
      data: {
        email: `dedup-flip-control-${suffix}@example.com`,
        clerkId: `clerk-control-${suffix}`,
        firstName: 'Test',
        lastName: 'Official',
      },
    })
    const orgSlug = `eo-dedup-flip-control-${suffix}`
    await service.prisma.organization.create({
      data: {
        slug: orgSlug,
        ownerId: owner.id,
        positionId: `br-pos-dedup-control-${suffix}`,
      },
    })
    const electedOffice = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: owner.id },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const runSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.app
      .get(MeetingBriefingsService)
      .onElectedOfficeCreated(electedOffice)

    expect(runSpy).toHaveBeenCalledTimes(1)
  })

  it('re-dispatches when the only existing schedule run failed', async () => {
    const suffix = Date.now()
    const owner = await service.prisma.user.create({
      data: {
        email: `failed-run-${suffix}@example.com`,
        clerkId: `clerk-${suffix}`,
        firstName: 'Test',
        lastName: 'Official',
      },
    })
    const orgSlug = `eo-failed-${suffix}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: owner.id, positionId: 'br-pos-failed' },
    })
    const electedOffice = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: owner.id },
    })
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: 'meeting_schedule',
        status: AgentRunStatus.failed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: orgSlug },
      },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.app
      .get(MeetingBriefingsService)
      .onElectedOfficeCreated(electedOffice)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
  })
})

describe('MeetingBriefingsService.onBriefingArtifact', () => {
  beforeEach(() => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('chains a briefing dispatch when schedule completion shows a meeting inside the 3-day window', async () => {
    const orgSlug = `eo-chain-imminent-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-chain-imminent' })
    await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const { body } = await seedScheduleForOrg(orgSlug) // FREQ=DAILY → always inside window
    const scheduleRun = await seedScheduleCompletion(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await completeScheduleRun(scheduleRun, body)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
        meetingTime: '23:59',
        meetingTimezone: 'America/Chicago',
      }),
    )
  })

  it('does not chain a briefing for an office still in Serve onboarding', async () => {
    const orgSlug = `eo-chain-unfinished-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-chain-unfinished' })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const { body } = await seedScheduleForOrg(orgSlug)
    const scheduleRun = await seedScheduleCompletion(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await completeScheduleRun(scheduleRun, body)

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('chains a briefing even when the office user has never visited (activity gate skipped)', async () => {
    // This hook exists to guarantee a newly onboarded office gets its first
    // briefing. A sales-provisioned office's user may have no lastVisited at
    // all yet -- that must not be treated as "inactive" and silently drop
    // the very first briefing (see dispatchBriefingIfDue's identical
    // skipActivityGate reasoning: reaching this point already proves the
    // office is real and eligible, independent of the user's own activity).
    const orgSlug = `eo-chain-never-visited-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, {
      positionId: 'br-pos-chain-never-visited',
    })
    await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { metaData: {} },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const { body } = await seedScheduleForOrg(orgSlug) // FREQ=DAILY → always inside window
    const scheduleRun = await seedScheduleCompletion(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await completeScheduleRun(scheduleRun, body)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ meetingDate: expect.any(String) as string }),
    )
  })

  it('does not chain a briefing when schedule completion shows no meeting inside the 3-day window', async () => {
    // Pin the clock to mid-year so Jan 1 (the next YEARLY occurrence) is
    // far outside the 3-day window. Without this, runs between roughly
    // Dec 27 and Jan 1 would see Jan 1 INSIDE the window and the test
    // would flake.
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date('2026-06-15T12:00:00Z'),
    })
    try {
      const orgSlug = `eo-chain-far-${Date.now()}`
      await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-chain-far' })
      await service.prisma.electedOffice.create({
        data: {
          onboardingCompletedAt: new Date(),
          organizationSlug: orgSlug,
          userId: service.user.id,
        },
      })
      mockResolveServeContext({
        state: 'MN',
        positionName: 'City Council',
        isServeIcp: true,
      })
      const { body } = await seedScheduleForOrg(orgSlug, {
        rrule: 'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1',
      })
      const scheduleRun = await seedScheduleCompletion(orgSlug)
      const dispatchSpy = vi
        .spyOn(service.app.get(AgentsService), 'run')
        .mockResolvedValue({ runId: 'agent-run' })

      await completeScheduleRun(scheduleRun, body)

      expect(dispatchSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not chain a briefing when schedule completion has status not_found', async () => {
    const orgSlug = `eo-chain-not-found-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-chain-not-found' })
    await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const { body } = await seedScheduleForOrg(orgSlug, {
      status: 'not_found',
    })
    const scheduleRun = await seedScheduleCompletion(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await completeScheduleRun(scheduleRun, body)

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('upserts MeetingBriefing row on briefing completion (time + tz from artifact, no schedule needed)', async () => {
    const orgSlug = `eo-upsert-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'briefing_ready',
      meeting_date: '2026-06-08',
      meeting_time: '19:00',
      meeting_timezone: 'America/Chicago',
      meeting_name: 'City Council',
      location: 'Council Chambers',
    }

    await completeBriefingRun(briefingRun, artifact)

    const row = await service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-08'),
        },
      },
    })
    expect(row).not.toBeNull()
    expect(row?.meetingTime).toBe('19:00')
    expect(row?.meetingTimezone).toBe('America/Chicago')
    // A native run keeps its artifact on the row: there is no object to name.
    expect(row?.artifactBucket).toBeNull()
    expect(row?.artifactKey).toBeNull()
    expect(row?.agentRunId).toBe(briefingRun.id)
    expect(row?.experimentRunId).toBeNull()
    expect(row?.artifact?.meeting_name).toBe('City Council')
    expect(row?.artifact?.location).toBe('Council Chambers')
    // The slot's ordering input, kept on the row so two runs that finish out
    // of order are compared without reading either engine's run table.
    expect(row?.sourceRunCreatedAt).toEqual(briefingRun.createdAt)
  })

  it('keeps a newer slot when an older run finishes late', async () => {
    // The row owns the ordering, so a run that started before the slot's
    // producer cannot take the slot even though it finishes after it.
    const orgSlug = `eo-late-older-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const heldRun = await seedBriefingCompletion(
      orgSlug,
      new Date('2026-06-05T12:00:00.000Z'),
    )
    const heldRow = await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-06-08'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Chicago',
        agentRunId: heldRun.id,
        artifactBucket: null,
        artifactKey: null,
        artifact: {
          briefing_status: 'briefing_ready',
          meeting_date: '2026-06-08',
          meeting_name: 'City Council',
        },
        sourceRunCreatedAt: heldRun.createdAt,
      },
    })
    const lateRun = await seedBriefingCompletion(
      orgSlug,
      new Date('2026-06-01T12:00:00.000Z'),
    )
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'briefing_ready',
      meeting_date: '2026-06-08',
      meeting_time: '19:00',
      meeting_timezone: 'America/Chicago',
      meeting_name: 'Village Board',
      location: 'Council Chambers',
    }

    await completeBriefingRun(lateRun, artifact)

    const after = await service.prisma.meetingBriefing.findUniqueOrThrow({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-08'),
        },
      },
    })
    expect(after.id).toBe(heldRow.id)
    expect(after.agentRunId).toBe(heldRun.id)
    expect(after.artifact?.meeting_name).toBe('City Council')
  })

  it('replaces a native row with a newer run, moving the provenance with it', async () => {
    // The row is the slot, so it keeps its id while its provenance becomes the
    // newer run's. The run that produced neither must not still be named.
    const orgSlug = `eo-native-then-pmf-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const nativeRun = await seedBriefingCompletion(
      orgSlug,
      new Date('2026-06-01T12:00:00.000Z'),
    )
    const nativeRow = await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-06-08'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Chicago',
        agentRunId: nativeRun.id,
        artifactBucket: null,
        artifactKey: null,
        artifact: {
          briefing_status: 'briefing_ready',
          meeting_date: '2026-06-08',
        },
      },
    })
    const laterRun = await seedBriefingCompletion(
      orgSlug,
      new Date('2026-06-05T12:00:00.000Z'),
    )
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'briefing_ready',
      meeting_date: '2026-06-08',
      meeting_time: '19:00',
      meeting_timezone: 'America/Chicago',
      meeting_name: 'City Council',
      location: 'Council Chambers',
    }

    await completeBriefingRun(laterRun, artifact)

    const rows = await service.prisma.meetingBriefing.findMany({
      where: { electedOfficeId: eo.id },
    })
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.id).toBe(nativeRow.id)
    // Exactly one provenance: the run that wrote what the row holds.
    expect(row.agentRunId).toBe(laterRun.id)
    expect(row.experimentRunId).toBeNull()
    expect(row.artifactBucket).toBeNull()
    expect(row.artifactKey).toBeNull()
  })

  it('does not write a row when meeting_time is missing or malformed', async () => {
    const orgSlug = `eo-bad-time-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'briefing_ready',
      meeting_date: '2026-06-08',
      meeting_time: '7pm',
      meeting_timezone: 'America/Chicago',
    }

    await completeBriefingRun(briefingRun, artifact)

    const row = await service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-08'),
        },
      },
    })
    expect(row).toBeNull()
  })

  it('does not write a row when meeting_timezone is missing', async () => {
    const orgSlug = `eo-no-tz-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'briefing_ready',
      meeting_date: '2026-06-08',
      meeting_time: '19:00',
    }

    await completeBriefingRun(briefingRun, artifact)

    const row = await service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-08'),
        },
      },
    })
    expect(row).toBeNull()
  })

  it('writes the row for agenda_provided_by_user even when meeting_time is empty', async () => {
    const orgSlug = `eo-user-agenda-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-06-08'),
        source: 'URL',
        sourceUrl: 'https://example.gov/special-session.pdf',
        uploadedByUserId: service.user.id,
        agentRunId: briefingRun.id,
      },
    })
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'agenda_provided_by_user',
      meeting_date: '2026-06-08',
      meeting_time: '',
      meeting_timezone: '',
      meeting_name: 'Special Session',
    }

    await completeBriefingRun(briefingRun, artifact)

    const row = await service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-08'),
        },
      },
    })
    expect(row).not.toBeNull()
    expect(row?.meetingTime).toBe('')
    expect(row?.meetingTimezone).toBe('')
    expect(row?.agentRunId).toBe(briefingRun.id)
    expect(row?.artifact?.meeting_name).toBe('Special Session')
  })

  it('does not write a MeetingBriefing row for placeholder briefing_status (awaiting_agenda)', async () => {
    const orgSlug = `eo-awaiting-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'awaiting_agenda',
      meeting_date: '2026-06-08',
      meeting_name: 'City Council',
    }

    await completeBriefingRun(briefingRun, artifact)

    const row = await service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-08'),
        },
      },
    })
    expect(row).toBeNull()
  })

  it('tracks Briefing Assistant - Agenda Not Created with daysUntilMeeting on a placeholder briefing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-06-05T12:00:00Z'))
    try {
      const orgSlug = `eo-track-awaiting-${Date.now()}`
      await service.prisma.organization.create({
        data: { slug: orgSlug, ownerId: service.user.id },
      })
      const eo = await service.prisma.electedOffice.create({
        data: {
          onboardingCompletedAt: new Date(),
          organizationSlug: orgSlug,
          userId: service.user.id,
        },
      })
      const briefingRun = await seedBriefingCompletion(orgSlug)
      const artifact: PrismaJson.MeetingBriefingArtifact = {
        briefing_status: 'awaiting_agenda',
        meeting_date: '2026-06-08',
        meeting_name: 'City Council',
      }
      const trackSpy = vi
        .spyOn(service.app.get(AnalyticsService), 'track')
        .mockResolvedValue({ event: 'stub', userId: 'stub' })

      await completeBriefingRun(briefingRun, artifact)

      expect(trackSpy).toHaveBeenCalledWith(
        service.user.id,
        'Briefing Assistant - Agenda Not Created',
        {
          electedOfficeId: eo.id,
          agentRunId: briefingRun.id,
          briefingStatus: 'awaiting_agenda',
          meetingDate: new Date('2026-06-08').getTime(),
          daysUntilMeeting: 3,
        },
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('tracks Briefing Assistant - Agenda Not Created without date fields when no target date is known', async () => {
    const orgSlug = `eo-track-no-meeting-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'no_meeting_found',
    }
    const trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })

    await completeBriefingRun(briefingRun, artifact)

    expect(trackSpy).toHaveBeenCalledWith(
      service.user.id,
      'Briefing Assistant - Agenda Not Created',
      {
        electedOfficeId: eo.id,
        agentRunId: briefingRun.id,
        briefingStatus: 'no_meeting_found',
      },
    )
  })

  it('does not write a MeetingBriefing row when briefing_status is error', async () => {
    const orgSlug = `eo-error-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'awaiting_agenda',
      meeting_date: '2026-06-08',
      meeting_name: 'City Council',
    }

    await completeBriefingRun(briefingRun, artifact)

    const row = await service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-08'),
        },
      },
    })
    expect(row).toBeNull()
  })

  it('does not write a MeetingBriefing row when briefing_status is missing from the artifact', async () => {
    const orgSlug = `eo-missing-status-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'awaiting_agenda',
      meeting_date: '2026-06-08',
      meeting_name: 'City Council',
    }

    await completeBriefingRun(briefingRun, artifact)

    const row = await service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-08'),
        },
      },
    })
    expect(row).toBeNull()
  })

  it('is safe to run twice for one schedule run', async () => {
    // `onArtifact` can run twice (a crash after it, before the run is marked
    // complete). The row write is idempotent, and the second pass still runs
    // the completion chain so a crash after the write cannot strand it.
    const orgSlug = `eo-schedule-twice-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-schedule-twice' })
    const { body } = await seedScheduleForOrg(orgSlug)
    await service.prisma.electedOffice.update({
      where: { organizationSlug: orgSlug },
      data: { onboardingCompletedAt: new Date() },
    })
    const scheduleRun = await seedScheduleCompletion(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await completeScheduleRun(scheduleRun, body)
    await completeScheduleRun(scheduleRun, body)

    expect(dispatchSpy).toHaveBeenCalledTimes(2)
    expect(
      await service.prisma.meetingSchedule.count({
        where: { electedOffice: { organizationSlug: orgSlug } },
      }),
    ).toBe(1)
  })
})

describe('MeetingBriefingsService Agenda Created event', () => {
  const createBriefingReadyRun = async (orgSlug: string) => {
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    // No `items` field: readTopAgendaItems returns [], so
    // generateAgendaHook short-circuits on leadInFallback without an LLM
    // call, keeping this a pure DB/analytics test.
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'briefing_ready',
      meeting_date: '2026-06-08',
      meeting_time: '19:00',
      meeting_timezone: 'America/Chicago',
      meeting_name: 'City Council',
      location: 'Council Chambers',
      executive_summary: { lead_in: 'Big vote tonight.' },
    }
    return { eo, briefingRun, artifact }
  }

  // The same meeting briefed again by a later run. A run delivered twice
  // publishes once, so a second event needs a second run.
  let laterRuns = 0
  const briefedAgain = (first: { id: string; organizationSlug: string }) => {
    laterRuns += 1
    return service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_briefing',
        organizationSlug: first.organizationSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: first.organizationSlug },
        createdAt: addMinutes(new Date(), laterRuns),
      },
    })
  }

  it('fires the Agenda Created Segment event and creates the briefing row', async () => {
    const trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })
    const { eo, briefingRun, artifact } = await createBriefingReadyRun(
      `eo-briefing-agenda-created-${Date.now()}`,
    )

    await expect(
      completeBriefingRun(briefingRun, artifact),
    ).resolves.toBeUndefined()

    const row = await service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-08'),
        },
      },
    })
    expect(row).not.toBeNull()
    expect(trackSpy).toHaveBeenCalledWith(
      service.user.id,
      'Briefing Assistant - Agenda Created',
      expect.objectContaining({
        meetingPlace: 'Council Chambers',
        textReminder: false,
      }),
    )
  })

  it('carries the text reminder on the first briefing after the yes, and only that one', async () => {
    const trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })
    const { eo, briefingRun, artifact } = await createBriefingReadyRun(
      `eo-briefing-text-reminder-${Date.now()}`,
    )
    const saidYes = await service.client.put(`/v1/elected-office/${eo.id}`, {
      briefingTextReminder: true,
    })
    expect(saidYes.status).toBe(200)
    const textReminders = () =>
      trackSpy.mock.calls
        .filter(([, event]) => event === 'Briefing Assistant - Agenda Created')
        .map(([, , properties]) => properties?.textReminder)

    await completeBriefingRun(briefingRun, artifact)
    expect(textReminders()).toEqual([true])

    // The same meeting is briefed again on its day, and later meetings follow.
    await completeBriefingRun(await briefedAgain(briefingRun), artifact)
    expect(textReminders()).toEqual([true, false])
    const office = await service.client.get('/v1/elected-office/mine')
    expect(office.data[0].briefingTextReminderAt).toBe(
      saidYes.data.briefingTextReminderAt,
    )
  })

  it('gives the yes back when the event that carried it could not be sent', async () => {
    const trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockRejectedValueOnce(new Error('Segment is down'))
      .mockResolvedValue({ event: 'stub', userId: 'stub' })
    const { eo, briefingRun, artifact } = await createBriefingReadyRun(
      `eo-briefing-text-reminder-lost-${Date.now()}`,
    )
    await service.client.put(`/v1/elected-office/${eo.id}`, {
      briefingTextReminder: true,
    })
    const textReminders = () =>
      trackSpy.mock.calls
        .filter(([, event]) => event === 'Briefing Assistant - Agenda Created')
        .map(([, , properties]) => properties?.textReminder)

    // The first event fails on its way out, so HubSpot never saw the yes.
    await completeBriefingRun(briefingRun, artifact)
    await completeBriefingRun(await briefedAgain(briefingRun), artifact)
    await completeBriefingRun(await briefedAgain(briefingRun), artifact)

    expect(textReminders()).toEqual([true, true, false])
  })

  it('finishes the briefing and keeps the yes when the reminder cannot be claimed', async () => {
    const trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })
    const { eo, briefingRun, artifact } = await createBriefingReadyRun(
      `eo-briefing-text-reminder-claim-fails-${Date.now()}`,
    )
    await service.client.put(`/v1/elected-office/${eo.id}`, {
      briefingTextReminder: true,
    })
    const cardSync = vi.spyOn(
      service.app.get(DashboardCardsService),
      'syncFromBriefing',
    )
    const textReminders = () =>
      trackSpy.mock.calls
        .filter(([, event]) => event === 'Briefing Assistant - Agenda Created')
        .map(([, , properties]) => properties?.textReminder)

    vi.spyOn(service.prisma.electedOffice, 'updateMany').mockRejectedValueOnce(
      new Error('database is away'),
    )
    await expect(
      completeBriefingRun(briefingRun, artifact),
    ).resolves.toBeUndefined()
    expect(textReminders()).toEqual([false])
    expect(cardSync).toHaveBeenCalledTimes(1)

    await completeBriefingRun(await briefedAgain(briefingRun), artifact)
    expect(textReminders()).toEqual([false, true])
  })

  it('finishes the briefing when the yes cannot be given back', async () => {
    vi.spyOn(service.app.get(AnalyticsService), 'track').mockRejectedValueOnce(
      new Error('Segment is down'),
    )
    const { eo, briefingRun, artifact } = await createBriefingReadyRun(
      `eo-briefing-text-reminder-release-fails-${Date.now()}`,
    )
    await service.client.put(`/v1/elected-office/${eo.id}`, {
      briefingTextReminder: true,
    })
    const cardSync = vi.spyOn(
      service.app.get(DashboardCardsService),
      'syncFromBriefing',
    )
    // The claim goes through; the write that gives the yes back does not.
    vi.spyOn(service.prisma.electedOffice, 'updateMany')
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error('database is away'))

    await expect(
      completeBriefingRun(briefingRun, artifact),
    ).resolves.toBeUndefined()
    expect(cardSync).toHaveBeenCalledTimes(1)
  })

  it('carries no text reminder after the official took the yes back', async () => {
    const trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })
    const { eo, briefingRun, artifact } = await createBriefingReadyRun(
      `eo-briefing-text-reminder-off-${Date.now()}`,
    )
    for (const briefingTextReminder of [true, false]) {
      await service.client.put(`/v1/elected-office/${eo.id}`, {
        briefingTextReminder,
      })
    }

    await completeBriefingRun(briefingRun, artifact)

    expect(trackSpy).toHaveBeenCalledWith(
      service.user.id,
      'Briefing Assistant - Agenda Created',
      expect.objectContaining({ textReminder: false }),
    )
  })
})

describe('the meetingBriefingsDaily schedule', () => {
  beforeEach(() => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
    mockResolveServeContext(null)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('skips entirely when MEETINGS_AUTOMATION_ENABLED is unset', async () => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', '')
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })
    await service.jobs.runSchedule('meetingBriefingsDaily')
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('fans out to an office whose id is not an RFC 4122 UUID', async () => {
    // Prod holds elected_office ids that are v7-shaped but carry a non-RFC
    // variant nibble, which is why the dispatch job's payload schema must
    // accept whatever the id column holds (ENG-11627).
    const orgSlug = `eo-cron-legacy-id-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-cron-legacy-id' })
    const campaign = await service.prisma.campaign.findFirst({
      where: { organizationSlug: orgSlug },
    })
    await service.prisma.electedOffice.create({
      data: {
        id: '01932f7e-574c-7ea2-c333-938df5d79924',
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
        campaignId: campaign?.id,
      },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    expect(await service.jobs.runSchedule('meetingBriefingsDaily')).toEqual({
      deadLetters: [],
    })
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })

  it('dispatches only for EOs without a future briefing (and only when schedule shows imminent meeting)', async () => {
    const orgSlugA = `eo-cron-a-${Date.now()}`
    await seedOrgAndCampaign(orgSlugA, { positionId: 'br-pos-cron-a' })
    const campaignA = await service.prisma.campaign.findFirst({
      where: { organizationSlug: orgSlugA },
    })
    const eoA = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlugA,
        userId: service.user.id,
        campaignId: campaignA?.id,
      },
    })

    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: 'user_clerk_cron_b',
        email: `cron-b-${Date.now()}@test.example`,
        firstName: 'A',
        lastName: 'B',
        metaData: { lastVisited: Date.now() },
      },
    })
    const orgSlugB = `eo-cron-b-${Date.now()}`
    await service.prisma.organization.create({
      data: {
        slug: orgSlugB,
        ownerId: otherUser.id,
        positionId: 'br-pos-cron-b',
      },
    })
    const campaignB = await service.prisma.campaign.create({
      data: {
        userId: otherUser.id,
        slug: `test-campaign-${orgSlugB}`,
        organizationSlug: orgSlugB,
        details: {},
      },
    })
    await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlugB,
        userId: otherUser.id,
        campaignId: campaignB.id,
      },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })

    // Both orgs have schedules so the imminence gate passes. Org A also has
    // an existing future briefing → coverage dedupe skips it. Only B fires.
    await seedScheduleForOrg(orgSlugA)
    await seedScheduleForOrg(orgSlugB)

    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eoA.id,
        meetingDate: new Date('2099-12-31'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: 'historical-briefing',
        artifactBucket: 'b',
        artifactKey: 'existing.json',
      },
    })

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        organizationSlug: orgSlugB,
        positionName: 'City Council',
        meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
        meetingTime: '23:59',
        meetingTimezone: 'America/Chicago',
      }),
    )
  })

  it('skips an EO entirely when no meeting_schedule exists yet', async () => {
    const orgSlug = `eo-cron-no-schedule-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-cron-no-sched' })
    const campaign = await service.prisma.campaign.findFirst({
      where: { organizationSlug: orgSlug },
    })
    await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
        campaignId: campaign?.id,
      },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('skips an EO when the next meeting is outside the 3-day window', async () => {
    // Pin clock to mid-year so Jan 1 (the next YEARLY occurrence) is far
    // outside any 3-day window. Without pinning, runs near new year would
    // see Jan 1 inside the window and flake.
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date('2026-06-15T12:00:00Z'),
    })
    try {
      const orgSlug = `eo-cron-far-meeting-${Date.now()}`
      await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-cron-far' })
      const campaign = await service.prisma.campaign.findFirst({
        where: { organizationSlug: orgSlug },
      })
      await service.prisma.electedOffice.create({
        data: {
          onboardingCompletedAt: new Date(),
          organizationSlug: orgSlug,
          userId: service.user.id,
          campaignId: campaign?.id,
        },
      })
      mockResolveServeContext({
        state: 'MN',
        positionName: 'City Council',
        isServeIcp: true,
      })
      await seedScheduleForOrg(orgSlug, {
        rrule: 'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1',
      })
      const dispatchSpy = vi
        .spyOn(service.app.get(AgentsService), 'run')
        .mockResolvedValue({ runId: 'agent-run' })

      await service.jobs.runSchedule('meetingBriefingsDaily')

      expect(dispatchSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  describe('on the meeting’s own clock', () => {
    // A Thursday 7 pm meeting, January 7 2027, and the job's 07:00 UTC run.
    const THURSDAY_7PM = { rrule: 'FREQ=WEEKLY;BYDAY=TH', time: '19:00' }

    const seedOnboardedOffice = async (orgSlug: string) => {
      await seedOrgAndCampaign(orgSlug, { positionId: `pos-${orgSlug}` })
      mockResolveServeContext({
        state: 'MA',
        positionName: 'City Council',
        isServeIcp: true,
      })
      return service.prisma.electedOffice.create({
        data: {
          onboardingCompletedAt: new Date(),
          organizationSlug: orgSlug,
          userId: service.user.id,
        },
      })
    }

    const runDailyJobOn = async (day: string) => {
      vi.useFakeTimers({
        toFake: ['Date'],
        now: new Date(`${day}T07:00:00Z`),
      })
      try {
        // The activity gate reads the same clock.
        await service.prisma.user.update({
          where: { id: service.user.id },
          data: { metaData: { lastVisited: Date.now() } },
        })
        const dispatchSpy = vi
          .spyOn(service.app.get(AgentsService), 'run')
          .mockResolvedValue({ runId: 'agent-run' })
        dispatchSpy.mockClear()
        await service.jobs.runSchedule('meetingBriefingsDaily')
        return dispatchSpy.mock.calls
          .filter(([name]) => name === 'meeting_briefing')
          .map(([, input]) => input)
      } finally {
        vi.useRealTimers()
      }
    }

    it('starts a 7 pm meeting’s briefing three days before it, not two', async () => {
      const orgSlug = `eo-cron-evening-${Date.now()}`
      await seedOnboardedOffice(orgSlug)
      await seedScheduleForOrg(orgSlug, {
        ...THURSDAY_7PM,
        timezone: 'America/New_York',
      })

      expect(await runDailyJobOn('2027-01-03')).toEqual([])
      expect(await runDailyJobOn('2027-01-04')).toEqual([
        expect.objectContaining({
          meetingDate: '2027-01-07',
          meetingTime: '19:00',
          meetingTimezone: 'America/New_York',
        }),
      ])
    })

    it('waits a run when 07:00 UTC is still the evening before for the meeting', async () => {
      const orgSlug = `eo-cron-pacific-${Date.now()}`
      await seedOnboardedOffice(orgSlug)
      await seedScheduleForOrg(orgSlug, {
        ...THURSDAY_7PM,
        timezone: 'America/Los_Angeles',
      })

      expect(await runDailyJobOn('2027-01-04')).toEqual([])
      expect(await runDailyJobOn('2027-01-05')).toEqual([
        expect.objectContaining({ meetingDate: '2027-01-07' }),
      ])
    })

    it.each([
      ['a timezone that does not exist', { timezone: 'Mars/Olympus_Mons' }],
      ['a recurrence that cannot be read', { rrule: 'every other Thursday' }],
      // A legacy `found` artifact with no rrule reads back as an empty string
      // through the lenient stored schema; rrulestr('') throws.
      ['an empty recurrence (a legacy artifact with no rrule)', { rrule: '' }],
      [
        'a recurrence with a frequency it does not know',
        { rrule: 'FREQ=BOGUS' },
      ],
    ])('skips a schedule with %s without failing the job', async (_, bad) => {
      const orgSlug = `eo-cron-unreadable-${Date.now()}`
      await seedOnboardedOffice(orgSlug)
      await seedScheduleForOrg(orgSlug, {
        ...THURSDAY_7PM,
        timezone: 'America/New_York',
        ...bad,
      })
      vi.spyOn(service.app.get(AgentsService), 'run').mockResolvedValue({
        runId: 'agent-run',
      })

      expect(await service.jobs.runSchedule('meetingBriefingsDaily')).toEqual({
        deadLetters: [],
      })
      expect(service.app.get(AgentsService).run).not.toHaveBeenCalled()
    })

    it('briefs the first meeting the official stated, not the schedule’s', async () => {
      const orgSlug = `eo-cron-stated-${Date.now()}`
      const office = await seedOnboardedOffice(orgSlug)
      await seedScheduleForOrg(orgSlug, {
        ...THURSDAY_7PM,
        timezone: 'America/New_York',
      })
      await service.prisma.statedFirstMeeting.create({
        data: {
          electedOfficeId: office.id,
          meetingDate: new Date('2027-01-12'),
          meetingTime: '18:30',
        },
      })

      // Thursday the 7th is on the schedule, but it is not their meeting.
      expect(await runDailyJobOn('2027-01-04')).toEqual([])
      expect(await runDailyJobOn('2027-01-09')).toEqual([
        expect.objectContaining({
          meetingDate: '2027-01-12',
          meetingTime: '18:30',
          meetingTimezone: 'America/New_York',
        }),
      ])
    })

    it('briefs the stated first meeting when the stored schedule is unusable', async () => {
      const orgSlug = `eo-cron-broken-schedule-${Date.now()}`
      const office = await seedOnboardedOffice(orgSlug)
      await seedScheduleForOrg(orgSlug, {
        ...THURSDAY_7PM,
        timezone: 'Mars/Olympus_Mons',
      })
      await service.prisma.statedFirstMeeting.create({
        data: {
          electedOfficeId: office.id,
          meetingDate: new Date('2027-01-07'),
          meetingTime: '19:00',
        },
      })

      expect(await runDailyJobOn('2027-01-04')).toEqual([
        expect.objectContaining({
          meetingDate: '2027-01-07',
          meetingTime: '19:00',
        }),
      ])
    })

    it('goes back to the schedule once the stated meeting has been held', async () => {
      const orgSlug = `eo-cron-after-stated-${Date.now()}`
      const office = await seedOnboardedOffice(orgSlug)
      await seedScheduleForOrg(orgSlug, {
        ...THURSDAY_7PM,
        timezone: 'America/New_York',
      })
      await service.prisma.statedFirstMeeting.create({
        data: {
          electedOfficeId: office.id,
          meetingDate: new Date('2027-01-12'),
          meetingTime: '18:30',
        },
      })

      expect(await runDailyJobOn('2027-01-13')).toEqual([
        expect.objectContaining({
          meetingDate: '2027-01-14',
          meetingTime: '19:00',
        }),
      ])
    })

    it('briefs a stated first meeting for an office with no schedule, in its state’s zone', async () => {
      const orgSlug = `eo-cron-stated-only-${Date.now()}`
      const office = await seedOnboardedOffice(orgSlug)
      await service.prisma.statedFirstMeeting.create({
        data: {
          electedOfficeId: office.id,
          meetingDate: new Date('2027-01-07'),
          meetingTime: '19:00',
        },
      })

      expect(await runDailyJobOn('2027-01-04')).toEqual([
        expect.objectContaining({
          meetingDate: '2027-01-07',
          meetingTime: '19:00',
          meetingTimezone: 'America/New_York',
        }),
      ])
    })
  })

  it('dispatches for EOs regardless of when they were created', async () => {
    const orgSlug = `eo-cron-old-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-cron-old' })
    const campaign = await service.prisma.campaign.findFirst({
      where: { organizationSlug: orgSlug },
    })
    await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
        campaignId: campaign?.id,
        createdAt: new Date('2026-02-28T23:59:59.000Z'),
      },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug)

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })

  it('skips an EO that has not finished Serve onboarding', async () => {
    const orgSlug = `eo-cron-unfinished-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-cron-unfinished' })
    await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug)

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('dispatches for an EO whose position is not serve-ICP', async () => {
    const orgSlug = `eo-cron-non-icp-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-cron-non-icp' })
    const campaign = await service.prisma.campaign.findFirst({
      where: { organizationSlug: orgSlug },
    })
    await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
        campaignId: campaign?.id,
      },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: false,
    })
    await seedScheduleForOrg(orgSlug)

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })

  it('dispatches for an EO when serve-ICP is unknown', async () => {
    const orgSlug = `eo-cron-null-icp-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-cron-null-icp' })
    const campaign = await service.prisma.campaign.findFirst({
      where: { organizationSlug: orgSlug },
    })
    await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
        campaignId: campaign?.id,
      },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: null,
    })
    await seedScheduleForOrg(orgSlug)

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })

  // Correctness of the DB-side pre-filter + bounded concurrency: with a mix of
  // offices in a single run, exactly the dispatch-eligible office fires. This
  // proves the pre-filter keeps every office that would have dispatched (A),
  // drops only offices that never could (B: no schedule, C: already covered by
  // a future briefing), and that an office which survives the pre-filter but is
  // skipped by a per-office guard (D) still does not dispatch — all while the
  // batch is processed concurrently.
  it('dispatches only the eligible office across a mixed population', async () => {
    const suffix = Date.now()

    const orgA = `eo-mix-a-${suffix}`
    await seedOrgAndCampaign(orgA, { positionId: `br-pos-${orgA}` })
    const eoA = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgA,
        userId: service.user.id,
      },
    })

    const orgB = `eo-mix-b-${suffix}`
    await seedOrgAndCampaign(orgB, { positionId: `br-pos-${orgB}` })
    const eoB = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgB,
        userId: service.user.id,
      },
    })

    const orgC = `eo-mix-c-${suffix}`
    await seedOrgAndCampaign(orgC, { positionId: `br-pos-${orgC}` })
    const eoC = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgC,
        userId: service.user.id,
      },
    })

    const orgD = `eo-mix-d-${suffix}`
    await seedOrgAndCampaign(orgD, { positionId: `br-pos-${orgD}` })
    const eoD = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgD,
        userId: service.user.id,
      },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })

    const scheduleBody = (status: 'found' | 'not_found') =>
      JSON.stringify({
        status,
        rrule: 'FREQ=DAILY',
        time: '23:59',
        timezone: 'America/Chicago',
        duration_minutes: 120,
        meeting_name: 'City Council',
        location: 'Council Chambers',
        sources: [],
        generated_at: new Date().toISOString(),
        human: 'Daily test schedule',
        discovered_schedule_location: null,
      })

    // A + C + D have schedule rows (so they survive the pre-filter's
    // schedule predicate); B has none (excluded). C additionally has a future
    // briefing (excluded by the coverage predicate). D's schedule resolves to
    // not_found, so it survives the pre-filter but the per-office guard skips.
    const keyA = `sched-a-${suffix}.json`
    const keyC = `sched-c-${suffix}.json`
    const keyD = `sched-d-${suffix}.json`
    for (const [slug, office, status] of [
      [orgA, eoA, 'found'],
      [orgC, eoC, 'found'],
      [orgD, eoD, 'not_found'],
    ] as const) {
      // The product row is what the cron's pre-filter reads, so the run alone
      // would leave all three offices looking scheduleless.
      await service.prisma.meetingSchedule.create({
        data: {
          electedOfficeId: office.id,
          artifact: JSON.parse(scheduleBody(status)),
          sourceRunId: `seed-schedule-${slug}`,
          sourceRunCreatedAt: new Date(),
        },
      })
    }

    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eoC.id,
        meetingDate: new Date('2099-12-31'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: 'historical-briefing',
        artifactBucket: 'b',
        artifactKey: 'existing.json',
      },
    })

    mockS3({
      [keyA]: scheduleBody('found'),
      [keyC]: scheduleBody('found'),
      [keyD]: scheduleBody('not_found'),
    })

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })
    // Spy (without mocking) on the cron's candidate query so we can assert the
    // pre-filter itself excludes C — not just the per-office coverage guard,
    // which would also skip C and make the outcome assertion tautological.
    const findManySpy = vi.spyOn(service.prisma.electedOffice, 'findMany')

    await service.jobs.runSchedule('meetingBriefingsDaily')

    // The cron issues exactly one electedOffice.findMany, and its where clause
    // must carry BOTH pre-filter predicates. Deleting the coverage-dedupe
    // predicate (C's exclusion) or the schedule predicate (B's exclusion) fails
    // here, giving the DB-side optimization real coverage independent of the
    // per-office guard.
    expect(findManySpy).toHaveBeenCalledTimes(1)
    const cronQuery = findManySpy.mock.calls[0]?.[0]
    expect(cronQuery?.where?.meetingBriefings).toEqual({
      none: { meetingDate: { gte: expect.any(Date) as Date } },
    })
    // The product row answers for both engines: whichever engine ran the
    // schedule last wrote the office's schedule. A first meeting the official
    // stated is a meeting to brief without a schedule.
    expect(cronQuery?.where?.OR).toEqual([
      { meetingSchedule: { isNot: null } },
      { statedFirstMeeting: { isNot: null } },
    ])

    // And the pre-filtered candidate set the query returned excludes B (no
    // schedule) and C (future briefing) while keeping A and D.
    const returned: unknown = await findManySpy.mock.results[0]?.value
    const candidateIds = new Set<string>()
    if (Array.isArray(returned)) {
      for (const row of returned) {
        if (
          typeof row === 'object' &&
          row !== null &&
          'id' in row &&
          typeof row.id === 'string'
        ) {
          candidateIds.add(row.id)
        }
      }
    }
    expect(candidateIds.has(eoA.id)).toBe(true)
    expect(candidateIds.has(eoD.id)).toBe(true)
    expect(candidateIds.has(eoB.id)).toBe(false)
    expect(candidateIds.has(eoC.id)).toBe(false)

    // Only the eligible office (A) actually dispatches.
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ organizationSlug: orgA }),
    )
  })
})

describe('MeetingBriefingsService — activity-gated dispatch', () => {
  beforeEach(() => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
    mockResolveServeContext(null)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const seedEligibleOffice = async (
    orgSlug: string,
    scheduleOverrides: Parameters<typeof seedScheduleForOrg>[1] = {},
  ) => {
    await seedOrgAndCampaign(orgSlug, { positionId: `br-pos-${orgSlug}` })
    const campaign = await service.prisma.campaign.findFirst({
      where: { organizationSlug: orgSlug },
    })
    const eo = await service.prisma.electedOffice.create({
      data: {
        onboardingCompletedAt: new Date(),
        organizationSlug: orgSlug,
        userId: service.user.id,
        campaignId: campaign?.id,
      },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug, scheduleOverrides)
    return eo
  }

  it('cron dispatches for a user active within the threshold', async () => {
    const orgSlug = `eo-active-${Date.now()}`
    await seedEligibleOffice(orgSlug)
    // Global beforeEach already sets service.user active; keep it explicit
    // here so the test doesn't rely on that default silently.
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { metaData: { lastVisited: Date.now() } },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
  })

  it('cron skips and tracks a re-engagement event for a user inactive beyond the threshold', async () => {
    const orgSlug = `eo-inactive-${Date.now()}`
    // Distinct from the 'City Council' positionName set by mockResolveServeContext
    // inside seedEligibleOffice, so the meetingName assertion below only passes
    // if the code actually reads schedule.meeting_name.
    await seedEligibleOffice(orgSlug, { meeting_name: 'Planning Commission' })
    const staleLastVisited = subDays(new Date(), 91).getTime()
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { metaData: { lastVisited: staleLastVisited } },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })
    const trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
    expect(trackSpy).toHaveBeenCalledWith(
      service.user.id,
      'Briefing Assistant - Dispatch Skipped',
      expect.objectContaining({
        electedOfficeId: expect.any(String) as string,
        meetingDate: expect.any(Number) as number,
        meetingName: 'Planning Commission',
        daysUntilMeeting: expect.any(Number) as number,
        lastVisitedAt: staleLastVisited,
        daysSinceLastVisit: expect.any(Number) as number,
      }),
    )
  })

  it('on-demand path dispatches for an inactive user (activity gate skipped)', async () => {
    const orgSlug = `eo-ondemand-${Date.now()}`
    const eo = await seedEligibleOffice(orgSlug)
    const staleLastVisited = subDays(new Date(), 200).getTime()
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { metaData: { lastVisited: staleLastVisited } },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchBriefingIfDue(eo)

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
  })

  it('does not double-dispatch when a briefing run is already in flight (cron path)', async () => {
    const orgSlug = `eo-inflight-cron-${Date.now()}`
    await seedEligibleOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_briefing',
        organizationSlug: orgSlug,
        status: AgentRunStatus.queued,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: orgSlug, meetingDate: '2099-01-01' },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('does not double-dispatch when a briefing run is already in flight (on-demand path)', async () => {
    const orgSlug = `eo-inflight-ondemand-${Date.now()}`
    const eo = await seedEligibleOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_briefing',
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: orgSlug, meetingDate: '2099-01-01' },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchBriefingIfDue(eo)

    expect(result.dispatched).toBe(false)
    expect(result.inFlight).toBe(true)
    expect(result.meetingDate).toBe('2099-01-01')
    expect(dispatchSpy).not.toHaveBeenCalled()
  })
})

describe('MeetingBriefingsService.dispatchManual', () => {
  beforeEach(() => {
    mockResolveServeContext(null)
  })

  it('refreshes an existing schedule regardless of the env gate', async () => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', '')
    const orgSlug = `eo-manual-schedule-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-manual-s' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    await seedScheduleForOrg(orgSlug)
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'schedule')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_schedule')
    vi.unstubAllEnvs()
  })

  it('dispatches a briefing run when kind is briefing (with meetingDate from schedule)', async () => {
    const orgSlug = `eo-manual-briefing-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-manual-b' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
        meetingTime: '23:59',
        meetingTimezone: 'America/Chicago',
      }),
    )
  })

  it('ungated manual dispatch reaches a meeting the imminence gate would skip', async () => {
    // `brief now` ignores both the imminence window and the coverage check, so
    // an operator can pre-brief any office on the schedule.
    const orgSlug = `eo-manual-ungated-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-manual-ungated' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug, { rrule: 'FREQ=MONTHLY;BYMONTHDAY=5' })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    const gated = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing', true)
    const ungated = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing', false)

    expect(gated.dispatched || ungated.dispatched).toBe(true)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ meetingDate: expect.any(String) as string }),
    )
  })

  it('does not dispatch a briefing manually when no schedule exists', async () => {
    const orgSlug = `eo-manual-no-sched-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-manual-no-sched' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(false)
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('gated briefing dispatch proceeds for a serve-ICP position', async () => {
    const orgSlug = `eo-manual-gate-icp-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-gate-icp' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing', true)

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ meetingDate: expect.any(String) as string }),
    )
  })

  it('gated briefing dispatch proceeds for a position that is not serve-ICP', async () => {
    const orgSlug = `eo-manual-gate-non-icp-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-gate-non-icp' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: false,
    })
    await seedScheduleForOrg(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing', true)

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ meetingDate: expect.any(String) as string }),
    )
  })

  it('gated briefing dispatch proceeds when serve-ICP is unknown', async () => {
    const orgSlug = `eo-manual-gate-null-icp-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-gate-null-icp' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: null,
    })
    await seedScheduleForOrg(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing', true)

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ meetingDate: expect.any(String) as string }),
    )
  })

  it('ungated briefing dispatch ignores serve-ICP', async () => {
    const orgSlug = `eo-manual-ungated-icp-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-ungated-icp' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: false,
    })
    await seedScheduleForOrg(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ meetingDate: expect.any(String) as string }),
    )
  })

  it('returns dispatched:false for unknown electedOfficeId', async () => {
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })
    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual('not-a-real-id', 'schedule')
    expect(result.dispatched).toBe(false)
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('dispatches for override-only org (no positionId, overrideDistrictId + customPositionName set)', async () => {
    const orgSlug = `eo-override-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, {
      overrideDistrictId: 'district-override-id',
      customPositionName: 'City Council Member',
    })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council Member',
      l2DistrictType: 'City',
      l2DistrictName: 'Minneapolis',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual({
      organizationSlug: orgSlug,
      officialName: `${service.user.firstName} ${service.user.lastName}`,
      state: 'MN',
      positionName: 'City Council Member',
      meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
      meetingTime: '23:59',
      meetingTimezone: 'America/Chicago',
      l2DistrictType: 'City',
      l2DistrictName: 'Minneapolis',
    })
  })

  it('dispatches for position-based org (existing behavior: state + l2 from position)', async () => {
    const orgSlug = `eo-position-based-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-based' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'CA',
      positionName: 'School Board',
      l2DistrictType: 'SchoolDistrict',
      l2DistrictName: 'LAUSD',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        state: 'CA',
        positionName: 'School Board',
        l2DistrictType: 'SchoolDistrict',
        l2DistrictName: 'LAUSD',
        meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
      }),
    )
  })

  it('skips dispatch when resolveServeContext returns null (neither position nor override)', async () => {
    const orgSlug = `eo-no-ctx-${Date.now()}`
    await seedOrgAndCampaign(orgSlug)
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext(null)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(false)
    expect(dispatchSpy).not.toHaveBeenCalled()
  })
})

describe('the meeting schedule as a product row', () => {
  beforeEach(() => {
    mockResolveServeContext(null)
  })

  const scheduleRun = (orgSlug: string, createdAt: Date) =>
    service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_schedule',
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: orgSlug },
        createdAt,
      },
    })

  const scheduleBody = (meetingName: string) =>
    ({
      status: 'found',
      jurisdiction: 'Test City',
      rrule: 'FREQ=DAILY',
      exdates: [],
      rdates: [],
      time: '19:00',
      timezone: 'America/Chicago',
      duration_minutes: 120,
      meeting_name: meetingName,
      location: 'Council Chambers',
      sources: [],
      generated_at: new Date().toISOString(),
      human: 'Daily',
      discovered_schedule_location: null,
    }) as Extract<MeetingScheduleOutput, { status: 'found' }>

  const load = (orgSlug: string) =>
    service.app.get(MeetingBriefingsService).loadLatestScheduleForOrg(orgSlug)

  it('a native schedule is written by its completion and served from its row', async () => {
    const orgSlug = `sched-native-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-sched-native' })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    const run = await scheduleRun(orgSlug, new Date('2026-06-01T00:00:00.000Z'))

    await completeScheduleRun(run, scheduleBody('City Council'))

    const schedule = await load(orgSlug)

    expect(schedule?.meeting_name).toBe('City Council')
    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.sourceRunId).toBe(run.id)
  })

  it('writes the schedule whichever engine wrote the row before it', async () => {
    const orgSlug = `sched-both-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-sched-both' })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    // A row the retired engine left behind: provenance names a run no table
    // holds, and nothing reads that run.
    await service.prisma.meetingSchedule.create({
      data: {
        electedOfficeId: office.id,
        artifact: scheduleBody('Old Council'),
        sourceRunId: 'retired-pmf-run',
        sourceRunCreatedAt: new Date('2026-06-01T00:00:00.000Z'),
      },
    })
    const run = await scheduleRun(orgSlug, new Date('2026-06-05T00:00:00.000Z'))

    await completeScheduleRun(run, scheduleBody('New Council'))

    expect((await load(orgSlug))?.meeting_name).toBe('New Council')
    expect(
      (
        await service.prisma.meetingSchedule.findUniqueOrThrow({
          where: { electedOfficeId: office.id },
        })
      ).sourceRunId,
    ).toBe(run.id)
  })

  it('a late older schedule cannot overwrite a newer one', async () => {
    const orgSlug = `sched-older-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-sched-older' })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const current = await service.prisma.meetingSchedule.create({
      data: {
        electedOfficeId: office.id,
        artifact: scheduleBody('City Council'),
        sourceRunId: 'newer-run',
        sourceRunCreatedAt: new Date('2026-06-05T00:00:00.000Z'),
      },
    })
    const late = await scheduleRun(
      orgSlug,
      new Date('2026-06-01T00:00:00.000Z'),
    )

    await completeScheduleRun(late, scheduleBody('Village Board'))

    expect((await load(orgSlug))?.meeting_name).toBe('City Council')
    const after = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(after.id).toBe(current.id)
    expect(after.sourceRunId).toBe('newer-run')
  })

  it('an older schedule that lands late does not chain a briefing or move the hint', async () => {
    // The row is newer, so this run's schedule is not the office's. Building a
    // briefing from it would brief a meeting the office is not reading, and
    // its hint would point the next schedule run at the older source.
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
    try {
      const orgSlug = `sched-stale-chain-${Date.now()}`
      await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-stale-chain' })
      const office = await service.prisma.electedOffice.create({
        data: {
          onboardingCompletedAt: new Date(),
          organizationSlug: orgSlug,
          userId: service.user.id,
        },
      })
      mockResolveServeContext({
        state: 'MN',
        positionName: 'City Council',
        isServeIcp: true,
      })
      await service.prisma.meetingSchedule.create({
        data: {
          electedOfficeId: office.id,
          artifact: scheduleBody('City Council'),
          sourceRunId: 'newer-run',
          sourceRunCreatedAt: new Date('2026-06-05T00:00:00.000Z'),
        },
      })
      await service.prisma.meetingResourceLocation.create({
        data: {
          electedOfficeId: office.id,
          type: MeetingResourceLocationType.SCHEDULE,
          description: 'https://city.gov/agendas',
        },
      })
      const stale = await scheduleRun(
        orgSlug,
        new Date('2026-06-01T00:00:00.000Z'),
      )
      const dispatchSpy = vi
        .spyOn(service.app.get(AgentsService), 'run')
        .mockResolvedValue({ runId: 'agent-run' })

      await completeScheduleRun(stale, {
        ...scheduleBody('Village Board'),
        discovered_schedule_location: 'https://village.gov/agendas',
      })

      expect(dispatchSpy).not.toHaveBeenCalled()
      const hint =
        await service.prisma.meetingResourceLocation.findUniqueOrThrow({
          where: {
            electedOfficeId_type: {
              electedOfficeId: office.id,
              type: MeetingResourceLocationType.SCHEDULE,
            },
          },
        })
      expect(hint.description).toBe('https://city.gov/agendas')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('does not let an ingest that ran beside another write the older schedule', async () => {
    // Two completions land together. Both would read the same empty row if the
    // comparison were a separate statement, and the one that committed last
    // would win whether or not it was newer. The comparison is in the write, so
    // the older run loses no matter the order.
    const orgSlug = `sched-concurrent-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-concurrent' })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const older = await scheduleRun(
      orgSlug,
      new Date('2026-06-01T00:00:00.000Z'),
    )
    const newer = await scheduleRun(
      orgSlug,
      new Date('2026-06-03T00:00:00.000Z'),
    )
    const briefings = service.app.get(MeetingBriefingsService)

    await Promise.all([
      briefings.onScheduleArtifact(
        { runId: older.id, organizationSlug: orgSlug },
        scheduleBody('Village Board'),
      ),
      briefings.onScheduleArtifact(
        { runId: newer.id, organizationSlug: orgSlug },
        scheduleBody('City Council'),
      ),
    ])

    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.sourceRunId).toBe(newer.id)
    expect((await load(orgSlug))?.meeting_name).toBe('City Council')
  })

  it('serves no schedule for an office with no row', async () => {
    const orgSlug = `sched-no-row-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-sched-no-row' })
    await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })

    expect(await load(orgSlug)).toBeNull()
  })

  it('keeps serving a stored schedule with a legacy field the current schema rejects', async () => {
    const orgSlug = `sched-legacy-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-sched-legacy' })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    await service.prisma.meetingSchedule.create({
      data: {
        electedOfficeId: office.id,
        artifact: { ...scheduleBody('City Council'), cadence: 'monthly' },
        sourceRunId: 'a-run',
        sourceRunCreatedAt: new Date(),
      },
    })

    const schedule = await service.app
      .get(MeetingBriefingsService)
      .loadLatestScheduleForOrg(orgSlug)

    expect(schedule?.meeting_name).toBe('City Council')
  })

  it('refuses a found schedule for another city than the office district', async () => {
    const orgSlug = `sched-district-mismatch-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-wayzata' })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'Mayor',
      l2DistrictType: 'City',
      l2DistrictName: 'WAYZATA CITY',
      isServeIcp: true,
    })
    const run = await scheduleRun(orgSlug, new Date('2026-06-01T00:00:00.000Z'))

    await completeScheduleRun(run, {
      ...scheduleBody('City Council'),
      jurisdiction: 'Minneapolis',
      location: 'Council Chamber, Room 380, 350 S. Fifth St., Minneapolis, MN',
    })

    expect(
      await service.prisma.meetingSchedule.findUnique({
        where: { electedOfficeId: office.id },
      }),
    ).toBeNull()
    expect(await load(orgSlug)).toBeNull()
  })

  it('writes a found schedule for a district whose L2 name carries a qualifier', async () => {
    const orgSlug = `sched-district-est-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-flint' })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MI',
      positionName: 'Mayor',
      l2DistrictType: 'City',
      l2DistrictName: 'FLINT CITY WARD 3 (EST.)',
      isServeIcp: true,
    })
    const run = await scheduleRun(orgSlug, new Date('2026-06-01T00:00:00.000Z'))

    await completeScheduleRun(run, {
      ...scheduleBody('Flint City Council'),
      jurisdiction: 'Flint',
    })

    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.artifact).toMatchObject({ jurisdiction: 'Flint' })
  })

  it('writes a found schedule for a school district whose L2 name is an acronym', async () => {
    const orgSlug = `sched-district-lausd-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-lausd' })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'CA',
      positionName: 'School Board',
      l2DistrictType: 'SchoolDistrict',
      l2DistrictName: 'LAUSD',
      isServeIcp: true,
    })
    const run = await scheduleRun(orgSlug, new Date('2026-06-01T00:00:00.000Z'))

    await completeScheduleRun(run, {
      ...scheduleBody('School Board'),
      jurisdiction: 'Los Angeles Unified School District',
    })

    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.artifact).toMatchObject({
      jurisdiction: 'Los Angeles Unified School District',
    })
  })

  it('writes a found schedule matching the office district and projects its exceptions', async () => {
    const orgSlug = `sched-district-match-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-wayzata-ok' })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'Mayor',
      l2DistrictType: 'City',
      l2DistrictName: 'WAYZATA CITY',
      isServeIcp: true,
    })
    const run = await scheduleRun(orgSlug, new Date('2026-06-01T00:00:00.000Z'))

    const wayzataSchedule: Extract<MeetingScheduleOutput, { status: 'found' }> =
      {
        ...scheduleBody('Wayzata City Council'),
        jurisdiction: 'Wayzata',
        rrule: 'FREQ=MONTHLY;BYDAY=1TU,3TU',
        exdates: ['2027-07-06', '2027-08-03'],
        rdates: ['2027-08-04'],
        time: '19:00',
        timezone: 'America/Chicago',
      }
    await completeScheduleRun(run, wayzataSchedule)

    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.artifact).toMatchObject({
      jurisdiction: 'Wayzata',
      exdates: ['2027-07-06', '2027-08-03'],
      rdates: ['2027-08-04'],
    })
    expect(
      service.app.get(MeetingBriefingsService).projectMeetingDates({
        schedule: {
          ...wayzataSchedule,
          meeting_name: 'Wayzata City Council',
          location: 'Council Chambers',
          human: 'First and third Tuesday, with July and August exceptions',
          duration_minutes: 120,
          sources: [
            {
              url: 'https://www.wayzata.org/Calendar.aspx?CID=33',
              note: 'Official Wayzata 2027 calendar',
            },
          ] as [{ url: string; note: string }],
        },
        from: new Date('2027-01-01T00:00:00Z'),
        to: new Date('2027-12-31T23:59:59Z'),
      }),
    ).toHaveLength(23)
  })
})

describe('MeetingBriefingsService location hints', () => {
  beforeEach(() => {
    mockResolveServeContext(null)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('passes known_schedule_location into the schedule dispatch when a row exists', async () => {
    const orgSlug = `loc-sched-hint-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-sched-hint' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    await service.prisma.meetingResourceLocation.create({
      data: {
        electedOfficeId: eo.id,
        type: MeetingResourceLocationType.SCHEDULE,
        description: 'https://example.gov/city-council/meetings',
      },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'schedule')

    expect(dispatchSpy).toHaveBeenCalledWith(
      'meeting_schedule',
      expect.objectContaining({
        knownScheduleLocation: 'https://example.gov/city-council/meetings',
      }),
    )
  })

  it('omits known_schedule_location when no row exists', async () => {
    const orgSlug = `loc-sched-no-hint-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-sched-no-hint' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'schedule')

    const input = dispatchSpy.mock.calls[0]?.[1] as
      | Record<string, unknown>
      | undefined
    expect(input).toBeDefined()
    expect(input).not.toHaveProperty('knownScheduleLocation')
  })

  it('passes the office district into the schedule dispatch', async () => {
    const orgSlug = `loc-sched-district-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-sched-district' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'Mayor',
      l2DistrictType: 'City',
      l2DistrictName: 'WAYZATA CITY',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'schedule')

    expect(dispatchSpy).toHaveBeenCalledWith(
      'meeting_schedule',
      expect.objectContaining({
        office: 'Mayor',
        state: 'MN',
        l2DistrictType: 'City',
        l2DistrictName: 'WAYZATA CITY',
      }),
    )
  })

  it('passes knownAgendaLocation and electedOfficeId into the briefing dispatch when a row exists', async () => {
    const orgSlug = `loc-agenda-hint-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-agenda-hint' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    await service.prisma.meetingResourceLocation.create({
      data: {
        electedOfficeId: eo.id,
        type: MeetingResourceLocationType.AGENDA,
        description: 'https://city.granicus.com/ViewPublisher.php?view_id=5',
      },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    await seedScheduleForOrg(orgSlug)
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        knownAgendaLocation:
          'https://city.granicus.com/ViewPublisher.php?view_id=5',
      }),
    )
  })

  it('upserts a SCHEDULE location row when the schedule artifact carries discovered_schedule_location', async () => {
    const orgSlug = `loc-sched-persist-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-sched-persist' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const scheduleRun = await seedScheduleCompletion(orgSlug)
    vi.spyOn(service.app.get(AgentsService), 'run').mockResolvedValue({
      runId: 'agent-run',
    })

    await completeScheduleRun(scheduleRun, {
      status: 'found',
      jurisdiction: 'Test City',
      rrule: 'FREQ=DAILY',
      exdates: [],
      rdates: [],
      time: '19:00',
      timezone: 'America/Chicago',
      duration_minutes: 120,
      meeting_name: 'City Council',
      location: 'Council Chambers',
      sources: [],
      generated_at: new Date().toISOString(),
      human: 'Daily',
      discovered_schedule_location:
        'https://example.gov/government/city-council/',
    })

    const row = await service.prisma.meetingResourceLocation.findUnique({
      where: {
        electedOfficeId_type: {
          electedOfficeId: eo.id,
          type: MeetingResourceLocationType.SCHEDULE,
        },
      },
    })
    expect(row).not.toBeNull()
    expect(row?.description).toBe(
      'https://example.gov/government/city-council/',
    )
    expect(row?.agentRunId).toBeNull()
  })

  it('upserts an AGENDA location row on a placeholder briefing when discovered_agenda_location is set', async () => {
    const orgSlug = `loc-agenda-placeholder-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, {
      positionId: 'br-pos-agenda-placeholder',
    })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'awaiting_agenda',
      meeting_date: '2026-06-10',
      run_metadata: {
        agenda_packet_url: null,
        discovered_agenda_location:
          'https://city.granicus.com/ViewPublisher.php?view_id=5',
      },
    }

    await completeBriefingRun(briefingRun, artifact)

    // No briefing row written for placeholder status (existing behavior),
    // but the location hint persists so the next run can use it.
    const briefingRow = await service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-06-10'),
        },
      },
    })
    expect(briefingRow).toBeNull()

    const locationRow = await service.prisma.meetingResourceLocation.findUnique(
      {
        where: {
          electedOfficeId_type: {
            electedOfficeId: eo.id,
            type: MeetingResourceLocationType.AGENDA,
          },
        },
      },
    )
    expect(locationRow).not.toBeNull()
    expect(locationRow?.description).toBe(
      'https://city.granicus.com/ViewPublisher.php?view_id=5',
    )
    expect(locationRow?.agentRunId).toBe(briefingRun.id)
  })

  it('overwrites an existing location row on the next run', async () => {
    const orgSlug = `loc-overwrite-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-overwrite' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    await service.prisma.meetingResourceLocation.create({
      data: {
        electedOfficeId: eo.id,
        type: MeetingResourceLocationType.AGENDA,
        description: 'https://old.example.gov/meetings',
      },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'briefing_ready',
      meeting_date: '2026-06-10',
      meeting_time: '19:00',
      meeting_timezone: 'America/Chicago',
      meeting_name: 'City Council',
      location: 'Council Chambers',
      run_metadata: {
        agenda_packet_url:
          'https://new.example.gov/meetings/2026-06-10/packet.pdf',
        discovered_agenda_location: 'https://new.example.gov/meetings',
      },
    }

    await completeBriefingRun(briefingRun, artifact)

    const row = await service.prisma.meetingResourceLocation.findUnique({
      where: {
        electedOfficeId_type: {
          electedOfficeId: eo.id,
          type: MeetingResourceLocationType.AGENDA,
        },
      },
    })
    expect(row?.description).toBe('https://new.example.gov/meetings')
    expect(row?.agentRunId).toBe(briefingRun.id)
  })

  it('does not write a location row when discovered_agenda_location is absent', async () => {
    const orgSlug = `loc-absent-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-absent' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    const briefingRun = await seedBriefingCompletion(orgSlug)
    const artifact: PrismaJson.MeetingBriefingArtifact = {
      briefing_status: 'briefing_ready',
      meeting_date: '2026-06-10',
      meeting_time: '19:00',
      meeting_timezone: 'America/Chicago',
      meeting_name: 'City Council',
      location: 'Council Chambers',
    }

    await completeBriefingRun(briefingRun, artifact)

    const row = await service.prisma.meetingResourceLocation.findUnique({
      where: {
        electedOfficeId_type: {
          electedOfficeId: eo.id,
          type: MeetingResourceLocationType.AGENDA,
        },
      },
    })
    expect(row).toBeNull()
  })
})

describe('publication gate: ready briefings must show an available agenda', () => {
  const MEETING_DATE = '2026-06-08'

  const agendaSource = (overrides: Record<string, unknown> = {}) => ({
    id: 'src_001',
    name: 'Council Agenda',
    url: 'https://example.gov/agenda.pdf',
    source_type: 'agenda_packet',
    retrieved_text_or_snapshot: 'Agenda for the June 8, 2026 regular meeting.',
    ...overrides,
  })

  const setupRun = async (artifact: Record<string, unknown>) => {
    const orgSlug = `eo-gate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    const briefingRun = await service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_briefing',
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: orgSlug, meetingDate: MEETING_DATE },
      },
    })
    const fullArtifact = {
      meeting_date: MEETING_DATE,
      meeting_time: '19:00',
      meeting_timezone: 'America/Chicago',
      meeting_name: 'City Council',
      location: 'Council Chambers',
      sources: [agendaSource()],
      ...artifact,
    } as PrismaJson.MeetingBriefingArtifact
    return { eo, briefingRun, fullArtifact }
  }

  const complete = (
    run: { id: string; organizationSlug: string },
    artifact: PrismaJson.MeetingBriefingArtifact,
  ) =>
    service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.id, organizationSlug: run.organizationSlug },
        artifact,
      )

  const rowFor = (electedOfficeId: string) =>
    service.prisma.meetingBriefing.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId,
          meetingDate: new Date(MEETING_DATE),
        },
      },
    })

  const readyWith = (runMetadata: Record<string, unknown>) => ({
    briefing_status: 'briefing_ready',
    run_metadata: {
      agenda_packet_url: 'https://example.gov/agenda.pdf',
      discovered_agenda_location: 'https://example.gov/agendas',
      ...runMetadata,
    },
  })

  it.each(['partial', 'not_published', 'inferred_from_prior'])(
    'writes no row when a ready artifact reports agenda_availability=%s',
    async (availability) => {
      const { eo, briefingRun, fullArtifact } = await setupRun(
        readyWith({ agenda_availability: availability }),
      )
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
    },
  )

  it.each(['full_packet', 'html_agenda'])(
    'writes the row when a ready artifact reports agenda_availability=%s',
    async (availability) => {
      const { eo, briefingRun, fullArtifact } = await setupRun(
        readyWith({ agenda_availability: availability }),
      )
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).not.toBeNull()
    },
  )

  it('writes the row when agenda_availability is absent (artifact predates the field)', async () => {
    const { eo, briefingRun, fullArtifact } = await setupRun(readyWith({}))
    await complete(briefingRun, fullArtifact)
    expect(await rowFor(eo.id)).not.toBeNull()
  })

  it('leaves an existing briefing and its item links alone when the replacement is refused', async () => {
    // First run: a good briefing lands.
    const { eo, briefingRun, fullArtifact } = await setupRun(
      readyWith({ agenda_availability: 'full_packet' }),
    )
    await complete(briefingRun, fullArtifact)
    const before = await rowFor(eo.id)
    expect(before).not.toBeNull()

    // Second run for the same meeting: refused. Its artifact must not become
    // the row, and the projections must not be rebuilt from it.
    const linksSpy = vi.spyOn(
      service.app.get(BriefingItemLinksService),
      'syncLinksFromArtifact',
    )
    const replacement = await setupRun(
      readyWith({ agenda_availability: 'inferred_from_prior' }),
    )
    await complete(replacement.briefingRun, replacement.fullArtifact)

    const after = await rowFor(eo.id)
    expect(after?.agentRunId).toBe(briefingRun.id)
    expect(after?.agentRunId).not.toBe(replacement.briefingRun.id)
    expect(linksSpy).not.toHaveBeenCalled()
  })

  it('still persists the discovered agenda hint when the row is refused', async () => {
    const { eo, briefingRun, fullArtifact } = await setupRun(
      readyWith({
        agenda_availability: 'not_published',
        discovered_agenda_location: 'https://example.gov/agendas',
      }),
    )
    await complete(briefingRun, fullArtifact)
    expect(await rowFor(eo.id)).toBeNull()
    const hint = await service.prisma.meetingResourceLocation.findUnique({
      where: {
        electedOfficeId_type: {
          electedOfficeId: eo.id,
          type: MeetingResourceLocationType.AGENDA,
        },
      },
    })
    expect(hint?.description).toBe('https://example.gov/agendas')
  })

  it('still writes the row when a discovered agenda states another date (warning only for now)', async () => {
    const { eo, briefingRun, fullArtifact } = await setupRun(
      readyWith({
        agenda_availability: 'full_packet',
        packet_stated_meeting_date: '2026-05-25',
        packet_date_verification: 'mismatched',
      }),
    )
    await complete(briefingRun, fullArtifact)
    expect(await rowFor(eo.id)).not.toBeNull()
  })

  describe('user-provided agendas', () => {
    const userProvided = (runMetadata: Record<string, unknown>) => ({
      briefing_status: 'agenda_provided_by_user',
      run_metadata: {
        agenda_packet_url: 'https://example.gov/pasted.pdf',
        discovered_agenda_location: null,
        agenda_availability: 'full_packet',
        ...runMetadata,
      },
    })

    const uploadRowFor = (electedOfficeId: string, agentRunId: string | null) =>
      service.prisma.userAgendaUpload.create({
        data: {
          electedOfficeId,
          meetingDate: new Date(MEETING_DATE),
          source: 'URL',
          sourceUrl: 'https://example.gov/pasted.pdf',
          uploadedByUserId: service.user.id,
          agentRunId,
        },
      })

    it('finds the upload row by the dispatch date even when the artifact echoes a different day', async () => {
      // Holiday shift: the official pasted into the Monday slot, the packet
      // and the artifact say Tuesday. The upload row lives under Monday.
      const { eo, briefingRun, fullArtifact } = await setupRun({
        ...userProvided({
          packet_stated_meeting_date: '2026-06-09',
          packet_date_verification: 'matched',
        }),
        meeting_date: '2026-06-09',
      })
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      const row = await service.prisma.meetingBriefing.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date('2026-06-09'),
          },
        },
      })
      expect(row).not.toBeNull()
    })

    it('refuses a packet for another meeting even when the artifact echoes the packet date', async () => {
      // The official pasted into the June 8 slot. The packet is for May 25,
      // and the agent copied that date into meeting_date and called it a
      // match, so only the dispatch target can show the packet is wrong.
      const { eo, briefingRun, fullArtifact } = await setupRun({
        ...userProvided({
          packet_stated_meeting_date: '2026-05-25',
          packet_date_verification: 'matched',
        }),
        meeting_date: '2026-05-25',
      })
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(
        await service.prisma.meetingBriefing.findFirst({
          where: { electedOfficeId: eo.id },
        }),
      ).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBe(
        `packet_date_mismatch:2026-05-25:${MEETING_DATE}`,
      )
    })

    it('tells the official why when a pasted packet for a past meeting ends as no_meeting_found', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun({
        briefing_status: 'no_meeting_found',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: '2026-03-02',
          packet_date_verification: 'mismatched',
        },
      })
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBe(
        `packet_date_mismatch:2026-03-02:${MEETING_DATE}`,
      )
    })

    it('records the placeholder status when a pasted packet ends awaiting_agenda with no date read', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun({
        briefing_status: 'awaiting_agenda',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: null,
          packet_date_verification: 'unavailable',
        },
      })
      await uploadRowFor(eo.id, briefingRun.id)
      const trackSpy = vi
        .spyOn(service.app.get(AnalyticsService), 'track')
        .mockResolvedValue({ event: 'stub', userId: 'stub' })
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBe('no_briefing:awaiting_agenda')
      expect(trackSpy).toHaveBeenCalledWith(
        service.user.id,
        'Briefing Assistant - Agenda Not Created',
        expect.objectContaining({
          briefingStatus: 'awaiting_agenda',
          refusalReason: 'no_briefing:awaiting_agenda',
        }),
      )
    })

    it('carries only the status when a placeholder packet states a date that matches', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun({
        briefing_status: 'no_meeting_found',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: '2026-06-09',
          packet_date_verification: 'matched',
        },
      })
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBe('no_briefing:no_meeting_found')
    })

    it('names the mismatch without a date when the run flagged one but read none', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun({
        briefing_status: 'awaiting_agenda',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: null,
          packet_date_verification: 'mismatched',
        },
      })
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBe(
        `packet_date_mismatch:unknown:${MEETING_DATE}`,
      )
    })

    it('leaves an upload row for another run untouched when a placeholder run completes', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun({
        briefing_status: 'no_meeting_found',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: '2026-03-02',
          packet_date_verification: 'mismatched',
        },
      })
      await uploadRowFor(eo.id, null)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBeNull()
    })

    it('writes the row when an upload row for this run exists', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(userProvided({}))
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).not.toBeNull()
    })

    it('writes no row when no upload row exists for the meeting', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(userProvided({}))
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
    })

    it('writes no row when the upload row belongs to a different run', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(userProvided({}))
      await uploadRowFor(eo.id, null)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
    })

    it('writes no row when the packet states a date two weeks from the target, and records why on the upload', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(
        userProvided({
          packet_stated_meeting_date: '2026-05-25',
          packet_date_verification: 'mismatched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBe(
        `packet_date_mismatch:2026-05-25:${MEETING_DATE}`,
      )
    })

    it('records an availability refusal on the upload row too', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(
        userProvided({ agenda_availability: 'inferred_from_prior' }),
      )
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBe(
        'agenda_unavailable:inferred_from_prior',
      )
    })

    it('writes no row on a stated-date mismatch even when the agent called it matched', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(
        userProvided({
          packet_stated_meeting_date: '2026-05-25',
          packet_date_verification: 'matched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
    })

    it('writes the row when the packet states a date one day off (holiday shift)', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(
        userProvided({
          packet_stated_meeting_date: '2026-06-09',
          packet_date_verification: 'matched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).not.toBeNull()
    })

    it('treats a malformed stated date as unread and writes the row', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(
        userProvided({
          packet_stated_meeting_date: 'June 1',
          packet_date_verification: 'matched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).not.toBeNull()
    })

    it('writes no row when the agent reports a mismatch without a readable date', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(
        userProvided({
          packet_stated_meeting_date: null,
          packet_date_verification: 'mismatched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBe(
        `packet_date_mismatch:unknown:${MEETING_DATE}`,
      )
    })

    it('writes no row when the upload row carries neither a link nor a file', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(userProvided({}))
      await service.prisma.userAgendaUpload.create({
        data: {
          electedOfficeId: eo.id,
          meetingDate: new Date(MEETING_DATE),
          source: 'URL',
          sourceUrl: null,
          uploadedByUserId: service.user.id,
          agentRunId: briefingRun.id,
        },
      })
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).toBeNull()
    })

    it('writes the row when the packet date could not be read', async () => {
      const { eo, briefingRun, fullArtifact } = await setupRun(
        userProvided({
          packet_stated_meeting_date: null,
          packet_date_verification: 'unavailable',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.id)
      await complete(briefingRun, fullArtifact)
      expect(await rowFor(eo.id)).not.toBeNull()
    })
  })
})
