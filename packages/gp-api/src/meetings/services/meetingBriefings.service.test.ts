import {
  AgentRunStatus,
  ExperimentRun,
  ExperimentRunStatus,
  MeetingResourceLocationType,
  Prisma,
} from '../../generated/prisma'
import { subDays } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { AgentsService } from '@/agents/agents.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { CommunityIssueDispatchService } from '@/communityIssues/services/communityIssueDispatch.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { useTestService } from '@/test-service'
import { BriefingItemLinksService } from './briefingItemLinks.service'
import { DashboardCardsService } from '@/dashboardCards/services/dashboardCards.service'
// Imported after useTestService: analytics.service sits on a circular import
// chain (analytics -> users -> campaigns -> analytics) and must not be the
// first app-graph module evaluated, or Nest sees an undefined DI token.
import { AnalyticsService } from '@/analytics/analytics.service'
import { MeetingBriefingsService } from './meetingBriefings.service'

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
 * Seed a meeting_schedule ExperimentRun and mock S3 to return its
 * artifact when the briefing service calls loadLatestScheduleForOrg.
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
    rrule: string
    time: string
    timezone: string
    duration_minutes: number
    meeting_name: string
    location: string
  }> = {},
) => {
  const artifactKey = `schedule-${orgSlug}.json`
  const body = {
    status: schedule.status ?? 'found',
    rrule: schedule.rrule ?? 'FREQ=DAILY',
    time: schedule.time ?? '23:59',
    timezone: schedule.timezone ?? 'America/Chicago',
    duration_minutes: schedule.duration_minutes ?? 120,
    meeting_name: schedule.meeting_name ?? 'City Council',
    location: schedule.location ?? 'Council Chambers',
    sources: [],
    generated_at: new Date().toISOString(),
    human: 'Daily test schedule',
  }
  await service.prisma.experimentRun.create({
    data: {
      organizationSlug: orgSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'schedule-bucket',
      artifactKey,
    },
  })
  mockS3({ [artifactKey]: JSON.stringify(body) })
  return artifactKey
}

describe('POST /v1/elected-office dispatches schedule only (briefing chains via onExperimentRunCompleted)', () => {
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    const res = await service.client.post(
      '/v1/elected-office',
      FINISHED_OFFICE,
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(res.status).toBe(200)
    // Only the schedule fires on creation. The briefing is chained later
    // in onExperimentRunCompleted once the schedule lands and the
    // imminence gate confirms a meeting inside the 3-day window.
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith({
      type: 'meeting_schedule',
      organizationSlug: expect.stringMatching(/^eo-/) as string,
      clerkUserId: service.user.clerkId!,
      priority: 'HIGH',
      params: {
        elected_office_id: res.data.id as string,
        state: 'MN',
        office: 'City Council',
      },
    })
  })

  it('does not dispatch when org has no position', async () => {
    const orgSlug = `eo-no-position-${Date.now()}`
    await seedOrgAndCampaign(orgSlug)

    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    const res = await service.client.post(
      '/v1/elected-office',
      FINISHED_OFFICE,
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(res.status).toBe(200)
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('skips schedule dispatch when a schedule run already exists for the org', async () => {
    const suffix = Date.now()
    const owner = await service.prisma.user.create({
      data: { email: `dedup-${suffix}@example.com` },
    })
    const orgSlug = `eo-dedup-${suffix}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: owner.id },
    })
    const electedOffice = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: owner.id },
    })
    await seedScheduleForOrg(orgSlug)

    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .onElectedOfficeCreated(electedOffice)

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('skips schedule dispatch when a QUEUED schedule run already exists for the org', async () => {
    const suffix = Date.now()
    const owner = await service.prisma.user.create({
      data: { email: `dedup-queued-${suffix}@example.com` },
    })
    const orgSlug = `eo-dedup-queued-${suffix}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: owner.id },
    })
    const electedOffice = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: owner.id },
    })
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.QUEUED,
      },
    })

    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .onElectedOfficeCreated(electedOffice)

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  // The switch picks the engine for a new dispatch; it cannot change the fact
  // that an office's schedule already ran on the other one. Reading only the
  // switched-to table found no run and started a second paid schedule the
  // office did not need.
  it('skips schedule dispatch when the org’s schedule ran on the PMF Engine before the switch flipped', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'meeting_schedule')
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
    await seedScheduleForOrg(orgSlug)

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)
    const runSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run' })

    await service.app
      .get(MeetingBriefingsService)
      .onElectedOfficeCreated(electedOffice)

    expect(runSpy).not.toHaveBeenCalled()
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  // Control for the test above: the same setup with the PMF run removed does
  // dispatch, so the assertions there can fail. Without this, a gate-less
  // implementation would pass the dedup test by never resolving a context.
  it('dispatches the same office when no schedule run exists to dedupe on', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'meeting_schedule')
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
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.FAILED,
      },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .onElectedOfficeCreated(electedOffice)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
  })
})

describe('MeetingBriefingsService.onExperimentRunCompleted', () => {
  beforeEach(() => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('chains a briefing dispatch when schedule completion shows a meeting inside the 3-day window', async () => {
    const orgSlug = `eo-chain-imminent-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-chain-imminent' })
    const eo = await service.prisma.electedOffice.create({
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
    const artifactKey = await seedScheduleForOrg(orgSlug) // FREQ=DAILY → always inside window
    const scheduleRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey,
        params: { elected_office_id: eo.id },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(scheduleRun)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        params: expect.objectContaining({
          meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
          meetingTime: '23:59',
          meetingTimezone: 'America/Chicago',
        }),
      }),
    )
  })

  it('does not chain a briefing for an office still in Serve onboarding', async () => {
    const orgSlug = `eo-chain-unfinished-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-chain-unfinished' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const artifactKey = await seedScheduleForOrg(orgSlug)
    const scheduleRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey,
        params: { elected_office_id: eo.id },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(scheduleRun)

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
    const eo = await service.prisma.electedOffice.create({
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
    const artifactKey = await seedScheduleForOrg(orgSlug) // FREQ=DAILY → always inside window
    const scheduleRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey,
        params: { elected_office_id: eo.id },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(scheduleRun)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'meeting_briefing' }),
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
      const eo = await service.prisma.electedOffice.create({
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
      const artifactKey = await seedScheduleForOrg(orgSlug, {
        rrule: 'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1',
      })
      const scheduleRun = await service.prisma.experimentRun.create({
        data: {
          organizationSlug: orgSlug,
          experimentType: 'meeting_schedule',
          status: ExperimentRunStatus.COMPLETED,
          artifactBucket: 'schedule-bucket',
          artifactKey,
          params: { elected_office_id: eo.id },
        },
      })
      const dispatchSpy = vi
        .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
        .mockResolvedValue(undefined)

      await service.app
        .get(MeetingBriefingsService)
        .onExperimentRunCompleted(scheduleRun)

      expect(dispatchSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not chain a briefing when schedule completion has status not_found', async () => {
    const orgSlug = `eo-chain-not-found-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-chain-not-found' })
    const eo = await service.prisma.electedOffice.create({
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
    const artifactKey = await seedScheduleForOrg(orgSlug, {
      status: 'not_found',
    })
    const scheduleRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey,
        params: { elected_office_id: eo.id },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(scheduleRun)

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
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing.json',
        params: { elected_office_id: eo.id },
      },
    })
    mockS3({
      'briefing.json': JSON.stringify({
        briefing_status: 'briefing_ready',
        meeting_date: '2026-06-08',
        meeting_time: '19:00',
        meeting_timezone: 'America/Chicago',
        meeting_name: 'City Council',
        location: 'Council Chambers',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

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
    expect(row?.artifactBucket).toBe('briefing-bucket')
    expect(row?.artifactKey).toBe('briefing.json')
    expect(row?.experimentRunId).toBe(briefingRun.runId)
    expect(row?.artifact?.meeting_name).toBe('City Council')
    expect(row?.artifact?.location).toBe('Council Chambers')
  })

  it('replaces a native row on PMF completion, clearing the AgentRun it named', async () => {
    // The rollback path: a row a gp-api run wrote, then a PMF run lands on the
    // same (office, date) after the engine line is reverted. The row is the
    // slot, so it keeps its id; its pointers and provenance become the PMF
    // run's, and the run that produced neither must not still be named.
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
    const nativeRun = await service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_briefing',
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'a-shape-hash',
        input: { organizationSlug: orgSlug, meetingDate: '2026-06-08' },
        artifact: {
          briefing_status: 'briefing_ready',
          meeting_date: '2026-06-08',
          meeting_time: '19:00',
          meeting_timezone: 'America/Chicago',
          meeting_name: 'City Council',
          location: 'Council Chambers',
        },
      },
    })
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
    const pmfRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing.json',
        params: { elected_office_id: eo.id },
      },
    })
    mockS3({
      'briefing.json': JSON.stringify({
        briefing_status: 'briefing_ready',
        meeting_date: '2026-06-08',
        meeting_time: '19:00',
        meeting_timezone: 'America/Chicago',
        meeting_name: 'City Council',
        location: 'Council Chambers',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(pmfRun)

    const rows = await service.prisma.meetingBriefing.findMany({
      where: { electedOfficeId: eo.id },
    })
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.id).toBe(nativeRow.id)
    // Exactly one provenance: the run that wrote what the row holds.
    expect(row.experimentRunId).toBe(pmfRun.runId)
    expect(row.agentRunId).toBeNull()
    expect(row.artifactBucket).toBe('briefing-bucket')
    expect(row.artifactKey).toBe('briefing.json')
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
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing.json',
        params: { elected_office_id: eo.id },
      },
    })
    mockS3({
      'briefing.json': JSON.stringify({
        briefing_status: 'briefing_ready',
        meeting_date: '2026-06-08',
        meeting_time: '7pm',
        meeting_timezone: 'America/Chicago',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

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
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing.json',
        params: { elected_office_id: eo.id },
      },
    })
    mockS3({
      'briefing.json': JSON.stringify({
        briefing_status: 'briefing_ready',
        meeting_date: '2026-06-08',
        meeting_time: '19:00',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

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
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing.json',
        params: { elected_office_id: eo.id },
      },
    })
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-06-08'),
        source: 'URL',
        sourceUrl: 'https://example.gov/special-session.pdf',
        uploadedByUserId: service.user.id,
        experimentRunId: briefingRun.runId,
      },
    })
    mockS3({
      'briefing.json': JSON.stringify({
        briefing_status: 'agenda_provided_by_user',
        meeting_date: '2026-06-08',
        meeting_time: '',
        meeting_timezone: '',
        meeting_name: 'Special Session',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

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
    expect(row?.experimentRunId).toBe(briefingRun.runId)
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
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey: 'schedule.json',
      },
    })
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing.json',
        params: { elected_office_id: eo.id },
      },
    })
    mockS3({
      'schedule.json': JSON.stringify({
        status: 'known',
        rrule: 'FREQ=WEEKLY;BYDAY=MO',
        time: '19:00',
        timezone: 'America/Chicago',
        duration_minutes: 60,
      }),
      'briefing.json': JSON.stringify({
        briefing_status: 'awaiting_agenda',
        meeting_date: '2026-06-08',
        meeting_name: 'City Council',
        location: 'Council Chambers',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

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
      const briefingRun = await service.prisma.experimentRun.create({
        data: {
          organizationSlug: orgSlug,
          experimentType: 'meeting_briefing',
          status: ExperimentRunStatus.COMPLETED,
          artifactBucket: 'briefing-bucket',
          artifactKey: 'briefing-track.json',
          params: { elected_office_id: eo.id, meetingDate: '2026-06-08' },
        },
      })
      mockS3({
        'briefing-track.json': JSON.stringify({
          briefing_status: 'awaiting_agenda',
          meeting_date: '2026-06-08',
          meeting_name: 'City Council',
        }),
      })
      const trackSpy = vi
        .spyOn(service.app.get(AnalyticsService), 'track')
        .mockResolvedValue({ event: 'stub', userId: 'stub' })

      await service.app
        .get(MeetingBriefingsService)
        .onExperimentRunCompleted(briefingRun)

      expect(trackSpy).toHaveBeenCalledWith(
        service.user.id,
        'Briefing Assistant - Agenda Not Created',
        {
          electedOfficeId: eo.id,
          experimentRunId: briefingRun.runId,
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
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-track-no-meeting.json',
        params: { elected_office_id: eo.id },
      },
    })
    mockS3({
      'briefing-track-no-meeting.json': JSON.stringify({
        briefing_status: 'no_meeting_found',
      }),
    })
    const trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

    expect(trackSpy).toHaveBeenCalledWith(
      service.user.id,
      'Briefing Assistant - Agenda Not Created',
      {
        electedOfficeId: eo.id,
        experimentRunId: briefingRun.runId,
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
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey: 'schedule.json',
      },
    })
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing.json',
        params: { elected_office_id: eo.id },
      },
    })
    mockS3({
      'schedule.json': JSON.stringify({
        status: 'known',
        rrule: 'FREQ=WEEKLY;BYDAY=MO',
        time: '19:00',
        timezone: 'America/Chicago',
        duration_minutes: 60,
      }),
      'briefing.json': JSON.stringify({
        briefing_status: 'error',
        meeting_date: '2026-06-08',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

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
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey: 'schedule.json',
      },
    })
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing.json',
        params: { elected_office_id: eo.id },
      },
    })
    mockS3({
      'schedule.json': JSON.stringify({
        status: 'known',
        rrule: 'FREQ=WEEKLY;BYDAY=MO',
        time: '19:00',
        timezone: 'America/Chicago',
        duration_minutes: 60,
      }),
      'briefing.json': JSON.stringify({
        meeting_date: '2026-06-08',
        meeting_name: 'City Council',
        location: 'Council Chambers',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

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

  it('skips when run is not COMPLETED', async () => {
    const orgSlug = `eo-running-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    const runningRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.RUNNING,
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(runningRun)

    expect(dispatchSpy).not.toHaveBeenCalled()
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
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: `${orgSlug}.json`,
        params: { elected_office_id: eo.id },
      },
    })
    // No `items` field: readTopAgendaItems returns [], so
    // generateAgendaHook short-circuits on leadInFallback without an LLM
    // call, keeping this a pure DB/analytics test.
    mockS3({
      [`${orgSlug}.json`]: JSON.stringify({
        briefing_status: 'briefing_ready',
        meeting_date: '2026-06-08',
        meeting_time: '19:00',
        meeting_timezone: 'America/Chicago',
        meeting_name: 'City Council',
        location: 'Council Chambers',
        executive_summary: { lead_in: 'Big vote tonight.' },
      }),
    })
    return { eo, briefingRun }
  }

  it('fires the Agenda Created Segment event and creates the briefing row', async () => {
    const trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })
    const { eo, briefingRun } = await createBriefingReadyRun(
      `eo-briefing-agenda-created-${Date.now()}`,
    )

    await expect(
      service.app
        .get(MeetingBriefingsService)
        .onExperimentRunCompleted(briefingRun),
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
      expect.objectContaining({ meetingPlace: 'Council Chambers' }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    expect(await service.jobs.runSchedule('meetingBriefingsDaily')).toEqual({
      deadLetters: [],
    })
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        organizationSlug: orgSlug,
      }),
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

    const existingBriefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlugA,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eoA.id,
        meetingDate: new Date('2099-12-31'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: existingBriefingRun.runId,
        artifactBucket: 'b',
        artifactKey: 'existing.json',
      },
    })

    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        organizationSlug: orgSlugB,
        params: expect.objectContaining({
          positionName: 'City Council',
          meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
          meetingTime: '23:59',
          meetingTimezone: 'America/Chicago',
        }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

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
        .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
        .mockResolvedValue(undefined)

      await service.jobs.runSchedule('meetingBriefingsDaily')

      expect(dispatchSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        organizationSlug: orgSlug,
      }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        organizationSlug: orgSlug,
      }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        organizationSlug: orgSlug,
      }),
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
      })

    // A + C + D have completed schedule runs (so they survive the pre-filter's
    // schedule predicate); B has none (excluded). C additionally has a future
    // briefing (excluded by the coverage predicate). D's schedule resolves to
    // not_found, so it survives the pre-filter but the per-office guard skips.
    const keyA = `sched-a-${suffix}.json`
    const keyC = `sched-c-${suffix}.json`
    const keyD = `sched-d-${suffix}.json`
    for (const [orgSlug, key] of [
      [orgA, keyA],
      [orgC, keyC],
      [orgD, keyD],
    ] as const) {
      await service.prisma.experimentRun.create({
        data: {
          organizationSlug: orgSlug,
          experimentType: 'meeting_schedule',
          status: ExperimentRunStatus.COMPLETED,
          artifactBucket: 'schedule-bucket',
          artifactKey: key,
        },
      })
    }

    const cBriefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgC,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eoC.id,
        meetingDate: new Date('2099-12-31'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: cBriefingRun.runId,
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)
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
    // Both engines' tables: a schedule that is a gp-api AgentRun satisfies the
    // same precondition a published ExperimentRun does.
    expect(cronQuery?.where?.organization).toEqual({
      OR: [
        {
          experimentRuns: {
            some: {
              experimentType: 'meeting_schedule',
              status: ExperimentRunStatus.COMPLETED,
              artifactBucket: { not: null },
              artifactKey: { not: null },
            },
          },
        },
        {
          agentRuns: {
            some: {
              agentName: 'meeting_schedule',
              status: 'completed',
              artifact: { not: Prisma.DbNull },
            },
          },
        },
      ],
    })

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
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        organizationSlug: orgA,
      }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)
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
    // A real enqueue, not `undefined`: `dispatchBriefing` returns undefined when
    // nothing was dispatched, and the caller reports that honestly now.
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'dispatched-run' } as never)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchBriefingIfDue(eo)

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
  })

  it('does not double-dispatch when a briefing run is already in flight (cron path)', async () => {
    const orgSlug = `eo-inflight-cron-${Date.now()}`
    await seedEligibleOffice(orgSlug)
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.QUEUED,
        params: { meetingDate: '2099-01-01' },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('does not double-dispatch when a briefing run is already in flight (on-demand path)', async () => {
    const orgSlug = `eo-inflight-ondemand-${Date.now()}`
    const eo = await seedEligibleOffice(orgSlug)
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.RUNNING,
        params: { meetingDate: '2099-01-01' },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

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

  it('dispatches a schedule run regardless of the env gate', async () => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', '')
    const orgSlug = `eo-manual-schedule-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-manual-s' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'schedule')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'meeting_schedule' }),
    )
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'manual-dispatch-run' } as ExperimentRun)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        params: expect.objectContaining({
          meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
          meetingTime: '23:59',
          meetingTimezone: 'America/Chicago',
        }),
      }),
    )
  })

  it('dispatches a manual briefing at HIGH priority', async () => {
    const orgSlug = `eo-manual-briefing-high-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-manual-b-high' })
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'manual-dispatch-run' } as ExperimentRun)

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing', false)

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ priority: 'HIGH' }),
    )
  })

  it('dispatches a manual schedule at HIGH priority', async () => {
    const orgSlug = `eo-manual-schedule-high-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-manual-s-high' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'schedule')

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ priority: 'HIGH' }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'manual-dispatch-run' } as ExperimentRun)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing', true)

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'meeting_briefing' }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'manual-dispatch-run' } as ExperimentRun)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing', true)

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'meeting_briefing' }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'manual-dispatch-run' } as ExperimentRun)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing', true)

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'meeting_briefing' }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'manual-dispatch-run' } as ExperimentRun)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'meeting_briefing' }),
    )
  })

  it('returns dispatched:false for unknown electedOfficeId', async () => {
    const dispatchSpy = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'manual-dispatch-run' } as ExperimentRun)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledWith({
      type: 'meeting_briefing',
      organizationSlug: orgSlug,
      clerkUserId: service.user.clerkId!,
      priority: 'HIGH',
      params: {
        officialName: `${service.user.firstName} ${service.user.lastName}`,
        state: 'MN',
        positionName: 'City Council Member',
        meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
        meetingTime: '23:59',
        meetingTimezone: 'America/Chicago',
        l2DistrictType: 'City',
        l2DistrictName: 'Minneapolis',
      },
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'manual-dispatch-run' } as ExperimentRun)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        params: expect.objectContaining({
          state: 'CA',
          positionName: 'School Board',
          l2DistrictType: 'SchoolDistrict',
          l2DistrictName: 'LAUSD',
          meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
        }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(false)
    expect(dispatchSpy).not.toHaveBeenCalled()
  })
})

// A publishable artifact that carries a claim and a location hint, so a run
// that wrongly proceeds has something to fire on.
const publishedArtifact = (date: string) => ({
  briefing_status: 'agenda_provided_by_user',
  meeting_date: date,
  meeting_time: '19:00',
  meeting_timezone: 'America/Chicago',
  meeting_name: 'City Council',
  location: 'Council Chambers',
  items: [
    {
      id: 'item_001',
      item_number: '1',
      title: 'Budget amendment',
      tier: 'featured',
      vote_required: true,
      tier_reason: ['vote_required'],
      display: {
        summary: 'A vote on the amendment.',
        constituent_sentiment: null,
        recent_news: null,
        budget_impact: null,
        talking_points: [{ text: 'Ask staff.', why: 'Not in the packet.' }],
      },
      research: {
        raw_context: [
          {
            chunk_id: 'item_001_p001',
            item_id: 'item_001',
            item_title: 'Budget amendment',
            tier: 'featured',
            source_id: 'src-1',
            pages: [1],
            text: 'The amendment appropriates $100.',
          },
        ],
        full_treatment: null,
      },
    },
  ],
  claims: [],
  sources: [
    {
      id: 'src-1',
      name: 'Agenda packet',
      url: 'https://example.gov/replaced.pdf',
      source_type: 'agenda_packet',
      retrieved_at: '2026-06-10T00:00:00.000Z',
      retrieved_text_or_snapshot: 'The amendment appropriates $100.',
    },
  ],
  run_metadata: {
    agenda_packet_url: 'https://example.gov/replaced.pdf',
    agenda_availability: 'full_packet',
    discovered_agenda_location: 'https://example.gov/replaced-hint',
  },
})

const seedOrgAndCampaignForLoc = async (orgSlug: string) => {
  await seedOrgAndCampaign(orgSlug, { positionId: `br-pos-${orgSlug}` })
  return service.prisma.electedOffice.create({
    data: { organizationSlug: orgSlug, userId: service.user.id },
  })
}

describe('MeetingBriefingsService location hints', () => {
  beforeEach(() => {
    mockResolveServeContext(null)
  })
  afterEach(() => {
    // The barrier spies in this block must never outlive their test: a left
    // spy re-enters on the next test's run and its pending promise never
    // resolves, which grows the worker until it dies.
    vi.restoreAllMocks()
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'schedule')

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_schedule',
        params: expect.objectContaining({
          known_schedule_location: 'https://example.gov/city-council/meetings',
        }),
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'schedule')

    const params = dispatchSpy.mock.calls[0]?.[0]?.params as
      | Record<string, unknown>
      | undefined
    expect(params).toBeDefined()
    expect(params).not.toHaveProperty('known_schedule_location')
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
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'manual-dispatch-run' } as ExperimentRun)

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting_briefing',
        params: expect.objectContaining({
          knownAgendaLocation:
            'https://city.granicus.com/ViewPublisher.php?view_id=5',
        }),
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
    const artifactKey = `schedule-loc-${orgSlug}.json`
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_schedule',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'schedule-bucket',
        artifactKey,
        params: { elected_office_id: eo.id },
      },
    })
    mockS3({
      [artifactKey]: JSON.stringify({
        status: 'found',
        rrule: 'FREQ=DAILY',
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
      }),
    })
    const scheduleRun = await service.prisma.experimentRun.findFirstOrThrow({
      where: { artifactKey },
    })
    vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    ).mockResolvedValue(undefined)

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(scheduleRun)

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
    expect(row?.experimentRunId).toBe(scheduleRun.runId)
  })

  it('upserts an AGENDA location row on a placeholder briefing when discovered_agenda_location is set', async () => {
    const orgSlug = `loc-agenda-placeholder-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, {
      positionId: 'br-pos-agenda-placeholder',
    })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-placeholder.json',
        params: {},
      },
    })
    mockS3({
      'briefing-placeholder.json': JSON.stringify({
        briefing_status: 'awaiting_agenda',
        meeting_date: '2026-06-10',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location:
            'https://city.granicus.com/ViewPublisher.php?view_id=5',
        },
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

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
    expect(locationRow?.experimentRunId).toBe(briefingRun.runId)
  })

  it('serializes two concurrent cross-date runs so the older cannot land last', async () => {
    // Real concurrency, not two sequential timestamps: both runs are in flight
    // together, each holding its OWN slot lock (they are different dates), so
    // the per-slot lock cannot order them. Only the office-scoped hint lock can.
    //
    // The barrier makes the older run reach its hint write last, which is the
    // interleaving a read-then-write loses: both read the pre-existing row, then
    // the older one upserts over the newer one's value.
    const orgSlug = `loc-race-${Date.now()}`
    const eo = await seedOrgAndCampaignForLoc(orgSlug)
    const base = {
      organizationSlug: orgSlug,
      experimentType: 'meeting_briefing',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'briefing-bucket',
    }
    const now = Date.now()
    const newer = await service.prisma.experimentRun.create({
      data: {
        ...base,
        artifactKey: 'race-newer.json',
        params: {},
        createdAt: new Date(now),
      },
    })
    const older = await service.prisma.experimentRun.create({
      data: {
        ...base,
        artifactKey: 'race-older.json',
        params: {},
        createdAt: new Date(now - 60 * 60 * 1000),
      },
    })
    const artifactFor = (date: string, hint: string) =>
      JSON.stringify({
        briefing_status: 'briefing_ready',
        meeting_date: date,
        meeting_time: '19:00',
        meeting_timezone: 'America/Chicago',
        meeting_name: 'City Council',
        location: 'Council Chambers',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: hint,
        },
      })
    mockS3({
      'race-newer.json': artifactFor(
        '2026-06-17',
        'https://new.example.gov/hint',
      ),
      'race-older.json': artifactFor(
        '2026-06-10',
        'https://old.example.gov/hint',
      ),
    })

    const briefings = service.app.get(MeetingBriefingsService)
    // Both completions start together.
    await Promise.all([
      briefings.onExperimentRunCompleted(newer),
      briefings.onExperimentRunCompleted(older),
    ])

    const hint = await service.prisma.meetingResourceLocation.findUnique({
      where: {
        electedOfficeId_type: {
          electedOfficeId: eo.id,
          type: MeetingResourceLocationType.AGENDA,
        },
      },
    })
    // Whichever committed first, the newer run's hint is the one that stands.
    expect(hint?.description).toBe('https://new.example.gov/hint')
    expect(hint?.experimentRunId).toBe(newer.runId)
  })

  it('writes no hint when a replaced upload loses the slot', async () => {
    // The precise window the review named: the early ownership check passes,
    // and the submission is replaced before the in-lock check runs. Then the
    // row write refuses and the hint must refuse with it — otherwise the
    // replaced document's location steers the next run.
    const orgSlug = `loc-replaced-${Date.now()}`
    const eo = await seedOrgAndCampaignForLoc(orgSlug)
    const replaced = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'loc-replaced.json',
        params: {
          meetingDate: '2026-06-10',
          agendaPacketUrl: 'https://example.gov/replaced.pdf',
          submissionId: 'submission-replaced',
        },
      },
    })
    // The row that names this run, so the EARLY check passes.
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-06-10'),
        source: 'URL',
        sourceUrl: 'https://example.gov/replaced.pdf',
        uploadedByUserId: service.user.id,
        experimentRunId: replaced.runId,
        submissionId: 'submission-replaced',
      },
    })
    mockS3({
      'loc-replaced.json': JSON.stringify({
        briefing_status: 'agenda_provided_by_user',
        meeting_date: '2026-06-10',
        meeting_time: '19:00',
        meeting_timezone: 'America/Chicago',
        meeting_name: 'City Council',
        location: 'Council Chambers',
        claims: [],
        items: [
          {
            id: 'item_001',
            item_number: '1',
            title: 'Budget amendment',
            tier: 'featured',
            vote_required: true,
            tier_reason: ['vote_required'],
            display: {
              summary: 'A vote on the amendment.',
              constituent_sentiment: null,
              recent_news: null,
              budget_impact: null,
              talking_points: [
                { text: 'Ask staff.', why: 'Not in the packet.' },
              ],
            },
            research: {
              raw_context: [
                {
                  chunk_id: 'item_001_p001',
                  item_id: 'item_001',
                  item_title: 'Budget amendment',
                  tier: 'featured',
                  source_id: 'src-1',
                  pages: [1],
                  text: 'The amendment appropriates $100.',
                },
              ],
              full_treatment: null,
            },
          },
        ],
        sources: [
          {
            id: 'src-1',
            name: 'Agenda packet',
            url: 'https://example.gov/replaced.pdf',
            source_type: 'agenda_packet',
            retrieved_at: '2026-06-10T00:00:00.000Z',
            retrieved_text_or_snapshot: 'The amendment appropriates $100.',
          },
        ],
        run_metadata: {
          agenda_packet_url: 'https://example.gov/replaced.pdf',
          agenda_availability: 'full_packet',
          discovered_agenda_location: 'https://example.gov/replaced-hint',
        },
      }),
    })

    const briefings = service.app.get(MeetingBriefingsService)
    // The interleaving, forced on the production path. `assessPublishability`
    // is async AND awaited (meetingBriefings.service.ts, `await
    // this.assessPublishability(...)`), and it runs after the early ownership
    // read and before the write transaction opens — so the real method can
    // finish, and its return can be held, with every early check already done.
    //
    // The earlier version of this test spied on `resolveMeetingTimeFields`,
    // which is SYNCHRONOUS and not awaited. The spy returned a promise into a
    // destructure, so `meetingTime`/`meetingTimezone` came out undefined and the
    // row write failed with an invalid upsert — the barrier never actually
    // interleaved, it just corrupted the artifact.
    //
    // No Prisma stub: the rewrite below is a real UPDATE through the pooled
    // client, and the transaction that follows takes a real advisory lock.
    const realAssess = (
      briefings as unknown as {
        assessPublishability: (...a: unknown[]) => Promise<unknown>
      }
    ).assessPublishability.bind(briefings)
    const release = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    vi.spyOn(
      briefings as unknown as {
        assessPublishability: (...a: unknown[]) => Promise<unknown>
      },
      'assessPublishability',
    ).mockImplementation((async (...args: unknown[]) => {
      const real = await realAssess(...args)
      reached.resolve()
      await release.promise
      return real
    }) as never)

    const completing = briefings.onExperimentRunCompleted(replaced)
    await reached.promise
    // A real replacement, the same shape a finalize performs: the slot's row
    // now carries the newer run's provenance and submission id, so the old
    // run's document is no longer the slot's.
    await service.prisma.userAgendaUpload.updateMany({
      where: { electedOfficeId: eo.id },
      data: {
        experimentRunId: null,
        submissionId: 'submission-newer',
      },
    })
    release.resolve()
    // The completion must run to a clean end. A run that wrongly proceeds past
    // the lost slot fails here — on the row write it no longer owns — and that
    // failure is the proof the guard was what stopped it.
    const threw = await completing.then(
      () => null,
      (err: unknown) =>
        err instanceof Error ? err.message.slice(0, 160) : 'threw',
    )
    expect(threw).toBeNull()

    // The row is refused (params carry a document, and the row no longer names
    // this run) so nothing published, and the hint is not written either.
    expect(
      await service.prisma.meetingBriefing.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
    expect(
      await service.prisma.meetingResourceLocation.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
  })

  it('a run that loses the slot in-lock syncs no cards, links, analytics or hint', async () => {
    // The regression: `writeBriefingRowFromArtifact`'s outcome was compared
    // with `!wrote`, which is always false for a string, so `lost_slot` came
    // back as `refused` — and the pickup analytics plus the location hint kept
    // running for a run whose briefing nobody will ever see.
    //
    // This artifact carries a claim and a hint, so every downstream effect has
    // something to fire on if the outcome is reported wrongly.
    const orgSlug = `loc-lost-slot-${Date.now()}`
    const eo = await seedOrgAndCampaignForLoc(orgSlug)
    const paper = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'lost-slot.json',
        params: {
          meetingDate: '2026-06-10',
          agendaPacketUrl: 'https://example.gov/replaced.pdf',
          submissionId: 'submission-replaced',
        },
      },
    })
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-06-10'),
        source: 'URL',
        sourceUrl: 'https://example.gov/replaced.pdf',
        uploadedByUserId: service.user.id,
        experimentRunId: paper.runId,
        submissionId: 'submission-replaced',
      },
    })
    mockS3({
      'lost-slot.json': JSON.stringify(publishedArtifact('2026-06-10')),
    })

    const track = vi.spyOn(service.app.get(AnalyticsService), 'track')
    const cards = vi.spyOn(
      service.app.get(DashboardCardsService),
      'syncFromBriefing',
    )
    const links = vi.spyOn(
      service.app.get(BriefingItemLinksService),
      'syncLinksFromArtifact',
    )

    const runBriefings = service.app.get(MeetingBriefingsService)
    // The slot moves on after the early ownership check, on the production
    // path: `assessPublishability` is async and awaited, and runs between the
    // early read and the transaction. Let the real method finish, hold its
    // return, rewrite the row for real, then release so the run takes the lock
    // and finds the slot gone.
    const realAssess = (
      runBriefings as unknown as {
        assessPublishability: (...a: unknown[]) => Promise<unknown>
      }
    ).assessPublishability.bind(runBriefings)
    const release = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    vi.spyOn(
      runBriefings as unknown as {
        assessPublishability: (...a: unknown[]) => Promise<unknown>
      },
      'assessPublishability',
    ).mockImplementation((async (...args: unknown[]) => {
      const real = await realAssess(...args)
      reached.resolve()
      await release.promise
      return real
    }) as never)

    const completing = runBriefings.onExperimentRunCompleted(paper)
    await reached.promise
    await service.prisma.userAgendaUpload.updateMany({
      where: { electedOfficeId: eo.id },
      data: {
        experimentRunId: null,
        submissionId: 'submission-newer',
      },
    })
    release.resolve()
    // The completion must run to a clean end. A run that wrongly proceeds past
    // the lost slot fails here — on the row write it no longer owns — and that
    // failure is the proof the guard was what stopped it.
    const threw = await completing.then(
      () => null,
      (err: unknown) =>
        err instanceof Error ? err.message.slice(0, 160) : 'threw',
    )
    expect(threw).toBeNull()

    // Nothing was projected, nothing was tracked, nothing was hinted.
    expect(cards).not.toHaveBeenCalled()
    expect(links).not.toHaveBeenCalled()
    expect(track).not.toHaveBeenCalledWith(
      service.user.id,
      'Briefing Assistant - Agenda Created',
      expect.anything(),
    )
    expect(
      await service.prisma.meetingResourceLocation.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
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
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-overwrite.json',
        params: {},
      },
    })
    mockS3({
      'briefing-overwrite.json': JSON.stringify({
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
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

    const row = await service.prisma.meetingResourceLocation.findUnique({
      where: {
        electedOfficeId_type: {
          electedOfficeId: eo.id,
          type: MeetingResourceLocationType.AGENDA,
        },
      },
    })
    expect(row?.description).toBe('https://new.example.gov/meetings')
    expect(row?.experimentRunId).toBe(briefingRun.runId)
  })

  it('does not write a location row when discovered_agenda_location is absent', async () => {
    const orgSlug = `loc-absent-${Date.now()}`
    await seedOrgAndCampaign(orgSlug, { positionId: 'br-pos-absent' })
    const eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: orgSlug, userId: service.user.id },
    })
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing-no-loc.json',
        params: {},
      },
    })
    mockS3({
      'briefing-no-loc.json': JSON.stringify({
        briefing_status: 'briefing_ready',
        meeting_date: '2026-06-10',
        meeting_time: '19:00',
        meeting_timezone: 'America/Chicago',
        meeting_name: 'City Council',
        location: 'Council Chambers',
      }),
    })

    await service.app
      .get(MeetingBriefingsService)
      .onExperimentRunCompleted(briefingRun)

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
    const briefingRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'briefing.json',
        params: { elected_office_id: eo.id, meetingDate: MEETING_DATE },
      },
    })
    mockS3({
      'briefing.json': JSON.stringify({
        meeting_date: MEETING_DATE,
        meeting_time: '19:00',
        meeting_timezone: 'America/Chicago',
        meeting_name: 'City Council',
        location: 'Council Chambers',
        sources: [agendaSource()],
        ...artifact,
      }),
    })
    return { eo, briefingRun }
  }

  const complete = (run: ExperimentRun) =>
    service.app.get(MeetingBriefingsService).onExperimentRunCompleted(run)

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
      const { eo, briefingRun } = await setupRun(
        readyWith({ agenda_availability: availability }),
      )
      await complete(briefingRun)
      expect(await rowFor(eo.id)).toBeNull()
    },
  )

  it.each(['full_packet', 'html_agenda'])(
    'writes the row when a ready artifact reports agenda_availability=%s',
    async (availability) => {
      const { eo, briefingRun } = await setupRun(
        readyWith({ agenda_availability: availability }),
      )
      await complete(briefingRun)
      expect(await rowFor(eo.id)).not.toBeNull()
    },
  )

  it('writes the row when agenda_availability is absent (artifact predates the field)', async () => {
    const { eo, briefingRun } = await setupRun(readyWith({}))
    await complete(briefingRun)
    expect(await rowFor(eo.id)).not.toBeNull()
  })

  it('leaves an existing briefing and its item links alone when the replacement is refused', async () => {
    // First run: a good briefing lands.
    const { eo, briefingRun } = await setupRun(
      readyWith({ agenda_availability: 'full_packet' }),
    )
    await complete(briefingRun)
    const before = await rowFor(eo.id)
    expect(before).not.toBeNull()

    // Second run for the same meeting: refused. Its artifact must not become
    // the row, and the projections must not be rebuilt from it.
    const linksSpy = vi.spyOn(
      service.app.get(BriefingItemLinksService),
      'syncLinksFromArtifact',
    )
    const replacement = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: (
          await service.prisma.electedOffice.findUniqueOrThrow({
            where: { id: eo.id },
          })
        ).organizationSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'briefing-bucket',
        artifactKey: 'replacement.json',
        params: { elected_office_id: eo.id, meetingDate: MEETING_DATE },
      },
    })
    mockS3({
      'replacement.json': JSON.stringify({
        meeting_date: MEETING_DATE,
        meeting_time: '19:00',
        meeting_timezone: 'America/Chicago',
        meeting_name: 'City Council',
        location: 'Council Chambers',
        sources: [agendaSource()],
        ...readyWith({ agenda_availability: 'inferred_from_prior' }),
      }),
    })
    await complete(replacement)

    const after = await rowFor(eo.id)
    expect(after?.experimentRunId).toBe(briefingRun.runId)
    expect(after?.experimentRunId).not.toBe(replacement.runId)
    expect(linksSpy).not.toHaveBeenCalled()
  })

  it('still persists the discovered agenda hint when the row is refused', async () => {
    const { eo, briefingRun } = await setupRun(
      readyWith({
        agenda_availability: 'not_published',
        discovered_agenda_location: 'https://example.gov/agendas',
      }),
    )
    await complete(briefingRun)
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
    const { eo, briefingRun } = await setupRun(
      readyWith({
        agenda_availability: 'full_packet',
        packet_stated_meeting_date: '2026-05-25',
        packet_date_verification: 'mismatched',
      }),
    )
    await complete(briefingRun)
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

    const uploadRowFor = (
      electedOfficeId: string,
      experimentRunId: string | null,
    ) =>
      service.prisma.userAgendaUpload.create({
        data: {
          electedOfficeId,
          meetingDate: new Date(MEETING_DATE),
          source: 'URL',
          sourceUrl: 'https://example.gov/pasted.pdf',
          uploadedByUserId: service.user.id,
          experimentRunId,
        },
      })

    it('refuses an artifact dated for another meeting instead of relabeling it', async () => {
      // Holiday shift: the official pasted into the Monday slot, and the
      // artifact says Tuesday. Storing it under Monday would publish Tuesday's
      // content as Monday's briefing, so it is refused and the slot stays open.
      const { eo, briefingRun } = await setupRun({
        ...userProvided({
          packet_stated_meeting_date: '2026-06-09',
          packet_date_verification: 'matched',
        }),
        meeting_date: '2026-06-09',
      })
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)

      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findFirstOrThrow({
        where: {
          electedOfficeId: eo.id,
          meetingDate: new Date(MEETING_DATE),
        },
      })
      // Machine-readable, and on the row the page reads, so the official can
      // resubmit rather than wait on a slot that will never fill.
      expect(upload.refusalReason).toBe(
        `artifact_date_mismatch:2026-06-09:${MEETING_DATE}`,
      )
    })

    it('leaves an existing briefing untouched when a later artifact is refused for its date', async () => {
      // The refused run must not disturb what is already on screen.
      const { eo, briefingRun } = await setupRun(
        userProvided({
          packet_stated_meeting_date: MEETING_DATE,
          packet_date_verification: 'matched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
      const published = await rowFor(eo.id)
      expect(published).not.toBeNull()

      // A second run for the same slot, artifact dated elsewhere.
      const stale = await setupRun({
        ...userProvided({
          packet_stated_meeting_date: '2026-06-09',
          packet_date_verification: 'matched',
        }),
        meeting_date: '2026-06-09',
      })
      await uploadRowFor(stale.eo.id, stale.briefingRun.runId)
      await complete(stale.briefingRun)

      const after = await service.prisma.meetingBriefing.findUniqueOrThrow({
        where: { id: published?.id ?? '' },
      })
      expect(after.agentRunId).toBe(published?.agentRunId)
      expect(after.experimentRunId).toBe(published?.experimentRunId)
      expect(after.artifact).toEqual(published?.artifact)
    })

    it('refuses a packet for another meeting even when the artifact echoes the packet date', async () => {
      // The official pasted into the June 8 slot. The packet is for May 25 and
      // the agent copied that date into meeting_date, so the artifact itself
      // names another meeting. It is refused by the artifact-date check before
      // the packet-date one is ever reached — either way nothing is published.
      const { eo, briefingRun } = await setupRun({
        ...userProvided({
          packet_stated_meeting_date: '2026-05-25',
          packet_date_verification: 'matched',
        }),
        meeting_date: '2026-05-25',
      })
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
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
        `artifact_date_mismatch:2026-05-25:${MEETING_DATE}`,
      )
    })

    it('tells the official why when a pasted packet for a past meeting ends as no_meeting_found', async () => {
      const { eo, briefingRun } = await setupRun({
        briefing_status: 'no_meeting_found',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: '2026-03-02',
          packet_date_verification: 'mismatched',
        },
      })
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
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

    it('says a discovered agenda is not published yet, not that the official supplied a bad packet', async () => {
      // No upload row: this run discovered the agenda, so its placeholder is
      // the cron's normal "check back" state. The reason must not read as the
      // official's fault, or the page asks them to fix a document they never
      // gave us.
      const { eo, briefingRun } = await setupRun({
        briefing_status: 'awaiting_agenda',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: 'https://city.gov/agendas',
          packet_stated_meeting_date: null,
          packet_date_verification: 'unavailable',
          run_decisions: [
            {
              timestamp: '2026-06-09T00:00:00.000Z',
              decision: 'channel_0_confirmed_no_agenda_yet',
              reason: 'the index listed the meeting with no packet link',
            },
          ],
        },
      })
      await complete(briefingRun)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      // There is no row to write a reason onto, and none is invented.
      expect(upload).toBeNull()
    })

    it('records the placeholder status when a pasted packet ends awaiting_agenda with no date read', async () => {
      const { eo, briefingRun } = await setupRun({
        briefing_status: 'awaiting_agenda',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: null,
          packet_date_verification: 'unavailable',
        },
      })
      await uploadRowFor(eo.id, briefingRun.runId)
      const trackSpy = vi
        .spyOn(service.app.get(AnalyticsService), 'track')
        .mockResolvedValue({ event: 'stub', userId: 'stub' })
      await complete(briefingRun)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      // This run was dispatched by the official's own packet, so the reason
      // says the DOCUMENT was unusable rather than that the agenda is not
      // published yet — the page has to ask them for a different file.
      expect(upload?.refusalReason).toBe('upload_incomplete:awaiting_agenda')
      expect(trackSpy).toHaveBeenCalledWith(
        service.user.id,
        'Briefing Assistant - Agenda Not Created',
        expect.objectContaining({
          briefingStatus: 'awaiting_agenda',
          refusalReason: 'upload_incomplete:awaiting_agenda',
        }),
      )
    })

    it('carries only the status when a placeholder packet states a date that matches', async () => {
      const { eo, briefingRun } = await setupRun({
        briefing_status: 'no_meeting_found',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: '2026-06-09',
          packet_date_verification: 'matched',
        },
      })
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: eo.id,
            meetingDate: new Date(MEETING_DATE),
          },
        },
      })
      expect(upload?.refusalReason).toBe('upload_incomplete:no_meeting_found')
    })

    it('names the mismatch without a date when the run flagged one but read none', async () => {
      const { eo, briefingRun } = await setupRun({
        briefing_status: 'awaiting_agenda',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: null,
          packet_date_verification: 'mismatched',
        },
      })
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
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
      const { eo, briefingRun } = await setupRun({
        briefing_status: 'no_meeting_found',
        run_metadata: {
          agenda_packet_url: null,
          discovered_agenda_location: null,
          packet_stated_meeting_date: '2026-03-02',
          packet_date_verification: 'mismatched',
        },
      })
      await uploadRowFor(eo.id, null)
      await complete(briefingRun)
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
      const { eo, briefingRun } = await setupRun(userProvided({}))
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
      expect(await rowFor(eo.id)).not.toBeNull()
    })

    it('writes no row when no upload row exists for the meeting', async () => {
      const { eo, briefingRun } = await setupRun(userProvided({}))
      await complete(briefingRun)
      expect(await rowFor(eo.id)).toBeNull()
    })

    it('writes no row when the upload row belongs to a different run', async () => {
      const { eo, briefingRun } = await setupRun(userProvided({}))
      await uploadRowFor(eo.id, null)
      await complete(briefingRun)
      expect(await rowFor(eo.id)).toBeNull()
    })

    it('writes no row when the packet states a date two weeks from the target, and records why on the upload', async () => {
      const { eo, briefingRun } = await setupRun(
        userProvided({
          packet_stated_meeting_date: '2026-05-25',
          packet_date_verification: 'mismatched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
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
      const { eo, briefingRun } = await setupRun(
        userProvided({ agenda_availability: 'inferred_from_prior' }),
      )
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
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
      const { eo, briefingRun } = await setupRun(
        userProvided({
          packet_stated_meeting_date: '2026-05-25',
          packet_date_verification: 'matched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
      expect(await rowFor(eo.id)).toBeNull()
    })

    it('writes the row when the packet states a date one day off (holiday shift)', async () => {
      const { eo, briefingRun } = await setupRun(
        userProvided({
          packet_stated_meeting_date: '2026-06-09',
          packet_date_verification: 'matched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
      expect(await rowFor(eo.id)).not.toBeNull()
    })

    it('treats a malformed stated date as unread and writes the row', async () => {
      const { eo, briefingRun } = await setupRun(
        userProvided({
          packet_stated_meeting_date: 'June 1',
          packet_date_verification: 'matched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
      expect(await rowFor(eo.id)).not.toBeNull()
    })

    it('writes no row when the agent reports a mismatch without a readable date', async () => {
      const { eo, briefingRun } = await setupRun(
        userProvided({
          packet_stated_meeting_date: null,
          packet_date_verification: 'mismatched',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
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
      const { eo, briefingRun } = await setupRun(userProvided({}))
      await service.prisma.userAgendaUpload.create({
        data: {
          electedOfficeId: eo.id,
          meetingDate: new Date(MEETING_DATE),
          source: 'URL',
          sourceUrl: null,
          uploadedByUserId: service.user.id,
          experimentRunId: briefingRun.runId,
        },
      })
      await complete(briefingRun)
      expect(await rowFor(eo.id)).toBeNull()
    })

    it('writes the row when the packet date could not be read', async () => {
      const { eo, briefingRun } = await setupRun(
        userProvided({
          packet_stated_meeting_date: null,
          packet_date_verification: 'unavailable',
        }),
      )
      await uploadRowFor(eo.id, briefingRun.runId)
      await complete(briefingRun)
      expect(await rowFor(eo.id)).not.toBeNull()
    })

    // The race the binding exists to close, written out rather than hoped at:
    // a newer submission rewrites the slot, the older run's status is then
    // flipped back to RUNNING by the engine's own bookkeeping, and the older
    // run finishes last. Before submission ids, every one of those steps
    // succeeded and the replaced document's briefing became the row.
    it('publishes nothing when a newer submission replaced the slot and the older run is resurrected', async () => {
      const { eo, briefingRun } = await setupRun(userProvided({}))
      const newer = await service.prisma.experimentRun.create({
        data: {
          organizationSlug: briefingRun.organizationSlug,
          experimentType: 'meeting_briefing',
          status: ExperimentRunStatus.RUNNING,
          params: { meetingDate: MEETING_DATE },
        },
      })
      // The newer submission owns the slot now, under its own id.
      await service.prisma.userAgendaUpload.create({
        data: {
          electedOfficeId: eo.id,
          meetingDate: new Date(MEETING_DATE),
          source: 'URL',
          sourceUrl: 'https://example.gov/newer.pdf',
          uploadedByUserId: service.user.id,
          experimentRunId: newer.runId,
          submissionId: 'submission-newer',
        },
      })
      // The engine resurrects the older run: exactly what `execute` used to do
      // unconditionally after its read.
      await service.prisma.experimentRun.update({
        where: { runId: briefingRun.runId },
        data: { status: ExperimentRunStatus.RUNNING },
      })

      await complete(briefingRun)

      // No briefing row, and no refusal written onto the slot either: the row
      // belongs to the other submission, so this run may not speak for it.
      expect(await rowFor(eo.id)).toBeNull()
      const upload = await service.prisma.userAgendaUpload.findFirstOrThrow({
        where: { electedOfficeId: eo.id, meetingDate: new Date(MEETING_DATE) },
      })
      expect(upload.submissionId).toBe('submission-newer')
      expect(upload.experimentRunId).toBe(newer.runId)
      expect(upload.refusalReason).toBeNull()
    })

    it('publishes nothing for a run whose slot row was rewritten, even as a placeholder', async () => {
      const { eo, briefingRun } = await setupRun({
        ...userProvided({
          discovered_agenda_location: 'https://example.gov/agendas',
        }),
        briefing_status: 'awaiting_agenda',
        claims: [],
        items: [
          {
            id: 'item_001',
            item_number: null,
            title: 'Agenda not yet published',
            tier: 'standard',
            vote_required: false,
            tier_reason: ['placeholder'],
            display: {
              summary: 'The agenda has not been published yet.',
              constituent_sentiment: null,
              recent_news: null,
              budget_impact: null,
              talking_points: null,
            },
            research: {
              raw_context: [
                {
                  chunk_id: 'item_001_p001',
                  item_id: 'item_001',
                  item_title: 'Agenda not yet published',
                  tier: 'standard',
                  source_id: 'src_001',
                  pages: [1],
                  text: 'The calendar lists the meeting with no packet link.',
                },
              ],
              full_treatment: null,
            },
          },
        ],
      })
      await service.prisma.userAgendaUpload.create({
        data: {
          electedOfficeId: eo.id,
          meetingDate: new Date(MEETING_DATE),
          source: 'URL',
          sourceUrl: 'https://example.gov/newer.pdf',
          uploadedByUserId: service.user.id,
          experimentRunId: null,
          submissionId: 'submission-newer',
        },
      })
      // A user-supplied dispatch writes the document into the run's own params
      // (`agendaPacketUrl` here, `_input_files` for an upload), and that is how
      // a replaced run is told apart from the cron's. The fixture has to carry
      // it too, or it is modelling a run that never had a document.
      const replaced = await service.prisma.experimentRun.update({
        where: { runId: briefingRun.runId },
        data: {
          params: {
            elected_office_id: eo.id,
            meetingDate: MEETING_DATE,
            agendaPacketUrl: 'https://example.gov/pasted.pdf',
          },
        },
      })
      await complete(replaced)
      const upload = await service.prisma.userAgendaUpload.findFirstOrThrow({
        where: { electedOfficeId: eo.id, meetingDate: new Date(MEETING_DATE) },
      })
      // A replaced run's placeholder must not mark the official's current
      // document as incomplete — that is what left the page asking for a file
      // they had already replaced.
      expect(upload.refusalReason).toBeNull()
      expect(await rowFor(eo.id)).toBeNull()
      // The location hint is the write only the binding gate protects: no row
      // is written for a placeholder, and the upstream "is this run's row"
      // lookups do not cover a hint, so a hint landing here is proof the gate
      // ran. A replaced run must not steer the next one either.
      expect(
        await service.prisma.meetingResourceLocation.count({
          where: { electedOfficeId: eo.id },
        }),
      ).toBe(0)
    })

    it('still publishes an auto run whose own date has an unrelated upload row', async () => {
      // Auto runs are bound to nothing: a discovered agenda on this date must
      // not be blocked by an upload row the official left for another meeting.
      const { eo, briefingRun } = await setupRun(readyWith({}))
      await service.prisma.userAgendaUpload.create({
        data: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-07-20'),
          source: 'URL',
          sourceUrl: 'https://example.gov/other-date.pdf',
          uploadedByUserId: service.user.id,
          experimentRunId: null,
          submissionId: 'submission-other-date',
        },
      })
      await complete(briefingRun)
      expect(await rowFor(eo.id)).not.toBeNull()
    })
  })
})
