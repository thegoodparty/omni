import {
  AgentRunStatus,
  ExperimentRun,
  ExperimentRunStatus,
  MeetingResourceLocationType,
  Prisma,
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
 * Seed an office's schedule: the product row the readers serve from, plus a
 * completed meeting_schedule ExperimentRun whose S3 artifact the PMF
 * completion path ingests.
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
    discovered_schedule_location: null,
  }
  const run = await service.prisma.experimentRun.create({
    data: {
      organizationSlug: orgSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'schedule-bucket',
      artifactKey,
    },
  })
  const office = await service.prisma.electedOffice.findUniqueOrThrow({
    where: { organizationSlug: orgSlug },
    select: { id: true },
  })
  await service.prisma.meetingSchedule.create({
    data: {
      electedOfficeId: office.id,
      artifact: body,
      sourceRunId: run.id,
      sourceRunCreatedAt: run.createdAt,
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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
    await service.prisma.agentRun.create({
      data: {
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: orgSlug,
        agentName: 'meeting_schedule',
        status: AgentRunStatus.queued,
      },
    })

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })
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
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: orgSlug,
        agentName: 'meeting_schedule',
        status: AgentRunStatus.failed,
      },
    })

    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: true,
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
    const briefingRun = await service.prisma.agentRun.create({
      data: {
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: orgSlug,
        agentName: 'meeting_briefing',
        status: AgentRunStatus.completed,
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

  // The same meeting briefed again by a later run. A run delivered twice
  // publishes once, so a second event needs a second run.
  let laterRuns = 0
  const briefedAgain = (first: ExperimentRun) => {
    laterRuns += 1
    return service.prisma.agentRun.create({
      data: {
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: first.organizationSlug,
        agentName: first.experimentType,
        status: AgentRunStatus.completed,
        artifactBucket: first.artifactBucket,
        artifactKey: first.artifactKey,
        params: first.params ?? undefined,
        createdAt: addMinutes(first.createdAt, laterRuns),
      },
    })
  }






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
      .mockResolvedValue({ runId: 'agent-run-1' })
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
      .mockResolvedValue({ runId: 'agent-run-1' })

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

    const existingBriefingRun = await service.prisma.agentRun.create({
      data: {
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: orgSlugA,
        agentName: 'meeting_briefing',
        status: AgentRunStatus.completed,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eoA.id,
        meetingDate: new Date('2099-12-31'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: existingBriefingRun.id,
        artifactBucket: 'b',
        artifactKey: 'existing.json',
      },
    })

    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
        .mockResolvedValue(undefined)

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
          .mockResolvedValue(undefined)
        dispatchSpy.mockClear()
        await service.jobs.runSchedule('meetingBriefingsDaily')
        return dispatchSpy.mock.calls.map(([run]) => run.params)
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
      vi.spyOn(
        service.app.get(AgentsService),
        'dispatchRun',
      ).mockResolvedValue(undefined)

      expect(await service.jobs.runSchedule('meetingBriefingsDaily')).toEqual({
        deadLetters: [],
      })
      expect(
        service.app.get(AgentsService).dispatchRun,
      ).not.toHaveBeenCalled()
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
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
        discovered_schedule_location: null,
      })

    // A + C + D have completed schedule runs (so they survive the pre-filter's
    // schedule predicate); B has none (excluded). C additionally has a future
    // briefing (excluded by the coverage predicate). D's schedule resolves to
    // not_found, so it survives the pre-filter but the per-office guard skips.
    const keyA = `sched-a-${suffix}.json`
    const keyC = `sched-c-${suffix}.json`
    const keyD = `sched-d-${suffix}.json`
    for (const [slug, key, office, status] of [
      [orgA, keyA, eoA, 'found'],
      [orgC, keyC, eoC, 'found'],
      [orgD, keyD, eoD, 'not_found'],
    ] as const) {
      const run = await service.prisma.agentRun.create({
        data: {
          manifest: {},
          shapeHash: 'fixture',
          input: {},
          organizationSlug: slug,
          agentName: 'meeting_schedule',
          status: AgentRunStatus.completed,
          artifactBucket: 'schedule-bucket',
          artifactKey: key,
        },
      })
      // The product row is what the cron's pre-filter reads, so the run alone
      // would leave all three offices looking scheduleless.
      await service.prisma.meetingSchedule.create({
        data: {
          electedOfficeId: office.id,
          artifact: JSON.parse(scheduleBody(status)),
          sourceRunId: run.id,
          sourceRunCreatedAt: run.createdAt,
        },
      })
    }

    const cBriefingRun = await service.prisma.agentRun.create({
      data: {
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: orgC,
        agentName: 'meeting_briefing',
        status: AgentRunStatus.completed,
      },
    })
    await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eoC.id,
        meetingDate: new Date('2099-12-31'),
        meetingTime: '19:00',
        meetingTimezone: 'America/Denver',
        experimentRunId: cBriefingRun.id,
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
      .mockResolvedValue({ runId: 'agent-run-1' })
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
    // The row answers for both engines: whichever engine ran the schedule last
    // wrote the office's product row. A first meeting the official stated is a
    // meeting to brief without a schedule. The two run-table prongs are the
    // temporary rolling-deploy fallback (see loadScheduleFromRunTables) and go
    // with the runtime PR.
    expect(cronQuery?.where?.OR).toEqual([
      { meetingSchedule: { isNot: null } },
      {
        organization: {
          experimentRuns: {
            some: {
              experimentType: 'meeting_schedule',
              status: ExperimentRunStatus.COMPLETED,
              artifactBucket: { not: null },
              artifactKey: { not: null },
            },
          },
        },
      },
      {
        organization: {
          agentRuns: {
            some: {
              agentName: 'meeting_schedule',
              status: AgentRunStatus.completed,
              artifact: { not: Prisma.DbNull },
            },
          },
        },
      },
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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .mockResolvedValue({ runId: 'agent-run-1' })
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
      .mockResolvedValue({ runId: 'agent-run-1' })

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
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: orgSlug,
        agentName: 'meeting_briefing',
        status: AgentRunStatus.queued,
        params: { meetingDate: '2099-01-01' },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

    await service.jobs.runSchedule('meetingBriefingsDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('does not double-dispatch when a briefing run is already in flight (on-demand path)', async () => {
    const orgSlug = `eo-inflight-ondemand-${Date.now()}`
    const eo = await seedEligibleOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: orgSlug,
        agentName: 'meeting_briefing',
        status: AgentRunStatus.running,
        params: { meetingDate: '2099-01-01' },
      },
    })
    const dispatchSpy = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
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
      .spyOn(service.app.get(AgentsService), 'run')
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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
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
      .spyOn(service.app.get(AgentsService), 'run')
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
      .spyOn(service.app.get(AgentsService), 'run')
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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })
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
      .spyOn(service.app.get(AgentsService), 'run')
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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result.dispatched).toBe(false)
    expect(dispatchSpy).not.toHaveBeenCalled()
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
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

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
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-dispatch-run' })

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(dispatchSpy).toHaveBeenCalledWith(
      'meeting_briefing',
      expect.objectContaining({
        knownAgendaLocation:
          'https://city.granicus.com/ViewPublisher.php?view_id=5',
      }),
      expect.anything(),
    )
  })
})

