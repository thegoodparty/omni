import { BadGatewayException } from '@nestjs/common'
import { subDays } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentRunStatus,
  OrdinanceConfidence,
  OrdinanceDataQuality,
} from '../../generated/prisma'
import { AgentsService } from '@/agents/agents.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { useTestService } from '@/test-service'
import { FIND_EXISTING_ORDINANCES } from '../ordinances.constants'
import { OrdinanceDispatchService } from './ordinanceDispatch.service'

const service = useTestService({ jobs: true })

const seedOrgWithOffice = async (
  slug: string,
  onboardingCompletedAt: Date | null = new Date(),
) => {
  await service.prisma.organization.upsert({
    where: { slug },
    create: { slug, ownerId: service.user.id },
    update: {},
  })
  return service.prisma.electedOffice.create({
    data: {
      userId: service.user.id,
      organizationSlug: slug,
      onboardingCompletedAt,
    },
  })
}

const mockResolveServeContext = (
  result: Awaited<ReturnType<OrganizationsService['resolveServeContext']>>,
) => {
  vi.spyOn(
    service.app.get(OrganizationsService),
    'resolveServeContext',
  ).mockResolvedValue(result)
}

const mockDispatchRun = () =>
  vi
    .spyOn(service.app.get(AgentsService), 'run')
    .mockResolvedValue({ runId: 'run-dispatched' })

describe('OrdinanceDispatchService.onElectedOfficeCreated', () => {
  beforeEach(() => {
    vi.stubEnv('ORDINANCES_AUTOMATION_ENABLED', 'true')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('dispatches find_existing_ordinances with exactly the manifest params', async () => {
    const orgSlug = `ord-happy-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    mockResolveServeContext({
      state: 'MN',
      positionName: 'Ramsey City Council',
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(FIND_EXISTING_ORDINANCES, {
      organizationSlug: orgSlug,
      state: 'MN',
      office: 'Ramsey City Council',
    })
  })

  it('normalizes a padded lowercase state to a 2-letter code', async () => {
    const orgSlug = `ord-norm-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    mockResolveServeContext({
      state: ' mn ',
      positionName: 'City Council',
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ state: 'MN' }),
    )
  })

  it('skips when the stored state is not a 2-letter code', async () => {
    const orgSlug = `ord-badstate-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    mockResolveServeContext({
      state: 'Minnesota',
      positionName: 'City Council',
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('truncates an unbounded position name to the manifest max of 256', async () => {
    const orgSlug = `ord-trunc-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    const longPositionName = `Ramsey City Council ${'x'.repeat(300)}`
    mockResolveServeContext({
      state: 'MN',
      positionName: longPositionName,
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({
        office: longPositionName.slice(0, 256),
      }),
    )
  })

  it('dispatches for an office whose position is not serve-ICP', async () => {
    const orgSlug = `ord-notidp-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
      isServeIcp: false,
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })

  it('dispatches when the serve context carries no ICP signal', async () => {
    const orgSlug = `ord-nullicp-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })

  it('skips when a live or completed run already exists (one-time semantic)', async () => {
    const orgSlug = `ord-exists-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.queued,
      },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('does not resolve serve context when a completed run already exists', async () => {
    const orgSlug = `ord-completed-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.completed,
      },
    })
    const serveSpy = vi
      .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
      .mockResolvedValue({
        state: 'MN',
        positionName: 'City Council',
      })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(serveSpy).not.toHaveBeenCalled()
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('skips signup sourcing when a code record exists without a native run', async () => {
    const slug = 'ord-persisted-on-signup'
    const office = await seedOrgWithOffice(slug)
    await seedRecord(slug, {
      verifiedAt: subDays(new Date(), 61),
      confidence: OrdinanceConfidence.LOW,
      codeFound: false,
    })
    const resolve = vi.spyOn(
      service.app.get(OrganizationsService),
      'resolveServeContext',
    )
    const dispatch = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(resolve).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('skips when a run appears while the serve context resolves', async () => {
    const orgSlug = `ord-race-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    vi.spyOn(
      service.app.get(OrganizationsService),
      'resolveServeContext',
    ).mockImplementation(async () => {
      await service.prisma.agentRun.create({
        data: {
          organizationSlug: orgSlug,
          agentName: FIND_EXISTING_ORDINANCES,
          manifest: {},
          shapeHash: 'fixture',
          input: {},
          status: AgentRunStatus.queued,
        },
      })
      return {
        state: 'MN',
        positionName: 'Ramsey City Council',
      }
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('re-dispatches when the only prior run is FAILED', async () => {
    const orgSlug = `ord-failed-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.failed,
      },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'City Council',
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
  })

  it('skips when automation is disabled', async () => {
    vi.stubEnv('ORDINANCES_AUTOMATION_ENABLED', '')
    const orgSlug = `ord-disabled-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(dispatchSpy).not.toHaveBeenCalled()
  })
})

const seedRecord = (
  slug: string,
  data: {
    verifiedAt: Date
    confidence?: OrdinanceConfidence
    codeFound?: boolean
  },
) =>
  service.prisma.ordinanceCodeRecord.create({
    data: {
      organizationSlug: slug,
      codeFound: data.codeFound ?? true,
      dataQuality: OrdinanceDataQuality.OK,
      confidence: data.confidence ?? OrdinanceConfidence.HIGH,
      place: 'Ramsey',
      state: 'MN',
      verifiedEvidence: 'evidence',
      artifactBucket: 'bucket',
      artifactKey: 'key',
      verifiedAt: data.verifiedAt,
    },
  })

describe('the ordinanceRefreshDaily schedule', () => {
  beforeEach(() => {
    vi.stubEnv('ORDINANCES_AUTOMATION_ENABLED', 'true')
    mockResolveServeContext({
      state: 'MN',
      positionName: 'Ramsey City Council',
    })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('does nothing when automation is disabled', async () => {
    vi.stubEnv('ORDINANCES_AUTOMATION_ENABLED', '')
    const orgSlug = `ord-cron-off-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await seedRecord(orgSlug, { verifiedAt: subDays(new Date(), 61) })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('skips an org whose record is fresh', async () => {
    const orgSlug = `ord-cron-fresh-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await seedRecord(orgSlug, { verifiedAt: subDays(new Date(), 5) })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('dispatches a refresh for a record older than 60 days', async () => {
    const orgSlug = `ord-cron-stale-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await seedRecord(orgSlug, { verifiedAt: subDays(new Date(), 61) })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(FIND_EXISTING_ORDINANCES, {
      organizationSlug: orgSlug,
      state: 'MN',
      office: 'Ramsey City Council',
    })
  })

  it('skips an office that has not finished Serve onboarding', async () => {
    const unfinished = `ord-cron-unfinished-${Date.now()}`
    const finished = `ord-cron-finished-${Date.now()}`
    await seedOrgWithOffice(unfinished, null)
    await seedOrgWithOffice(finished)
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ organizationSlug: finished }),
    )
  })

  it('re-checks a low-confidence not-found record after 14 days', async () => {
    const orgSlug = `ord-cron-leash-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await seedRecord(orgSlug, {
      verifiedAt: subDays(new Date(), 15),
      confidence: OrdinanceConfidence.LOW,
      codeFound: false,
    })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })

  it('holds the 14-day leash on a young low-confidence not-found record', async () => {
    const orgSlug = `ord-cron-young-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await seedRecord(orgSlug, {
      verifiedAt: subDays(new Date(), 5),
      confidence: OrdinanceConfidence.LOW,
      codeFound: false,
    })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('dispatches a first run for an office org with no record or run', async () => {
    const orgSlug = `ord-cron-norec-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })

  it('skips a no-record org whose run completed within 60 days', async () => {
    const orgSlug = `ord-cron-recent-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.completed,
      },
    })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('skips an org with an in-flight run', async () => {
    const orgSlug = `ord-cron-inflight-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await seedRecord(orgSlug, { verifiedAt: subDays(new Date(), 61) })
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.queued,
      },
    })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('dispatches every eligible org in one tick with no cap', async () => {
    const slugs = Array.from({ length: 201 }, (_, i) => `ord-cap-${i}`)
    for (const slug of slugs) {
      await seedOrgWithOffice(slug)
      await seedRecord(slug, { verifiedAt: subDays(new Date(), 61) })
    }
    const dispatchSpy = mockDispatchRun()

    // One job per org, two at a time: most of a minute.
    await service.jobs.runSchedule('ordinanceRefreshDaily', {
      timeoutMs: 110_000,
    })

    expect(dispatchSpy).toHaveBeenCalledTimes(201)
  }, 120_000)

  it('isolates a serve-context failure to one org and dispatches the rest', async () => {
    const failSlug = `ord-cron-fault-a-${Date.now()}`
    const okSlug = `ord-cron-fault-b-${Date.now()}`
    await seedOrgWithOffice(failSlug)
    await seedOrgWithOffice(okSlug)
    const dispatchSpy = mockDispatchRun()
    vi.spyOn(
      service.app.get(OrganizationsService),
      'resolveServeContext',
    ).mockImplementation(async (org) => {
      if (org.slug === failSlug) {
        throw new BadGatewayException('election-api unavailable')
      }
      return { state: 'MN', positionName: 'City Council' }
    })

    const { deadLetters } = await service.jobs.runSchedule(
      'ordinanceRefreshDaily',
      { allowDeadLetters: true },
    )

    expect(deadLetters).toEqual([
      {
        name: 'ordinanceRefreshDispatch',
        data: { organizationSlug: failSlug },
        error: 'election-api unavailable',
      },
    ])
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ organizationSlug: okSlug }),
    )
  })

  it('clears the resolve deadline timer when the resolve wins', async () => {
    const orgSlug = `ord-cron-timer-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    mockResolveServeContext({
      state: 'MN',
      positionName: 'Ramsey City Council',
    })
    mockDispatchRun()
    const clearSpy = vi.spyOn(global, 'clearTimeout')

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(clearSpy).toHaveBeenCalled()
  })

  it('fails the run loudly when eligibility selection throws', async () => {
    vi.spyOn(service.prisma.electedOffice, 'findMany').mockRejectedValue(
      new Error('connection reset'),
    )

    const { deadLetters } = await service.jobs.runSchedule(
      'ordinanceRefreshDaily',
      { allowDeadLetters: true },
    )

    expect(deadLetters).toEqual([
      { name: 'ordinanceRefreshDaily', data: {}, error: 'connection reset' },
    ])
  })

  it('skips an org with a paused AWAITING_RESUME run', async () => {
    const orgSlug = `ord-cron-paused-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.running,
      },
    })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('skips an org with a FAILED run inside the retry backoff window', async () => {
    const orgSlug = `ord-cron-failrecent-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.failed,
        createdAt: subDays(new Date(), 1),
        updatedAt: subDays(new Date(), 1),
      },
    })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('skips an org whose context resolve hangs past the deadline', async () => {
    vi.stubEnv('ORDINANCE_RESOLVE_TIMEOUT_MS', '100')
    const hungSlug = `ord-cron-hung-${Date.now()}`
    const okSlug = `ord-cron-hungok-${Date.now()}`
    await seedOrgWithOffice(hungSlug)
    await seedOrgWithOffice(okSlug)
    vi.spyOn(
      service.app.get(OrganizationsService),
      'resolveServeContext',
    ).mockImplementation((org) =>
      org.slug === hungSlug
        ? new Promise(() => undefined)
        : Promise.resolve({
            state: 'MN',
            positionName: 'Ramsey City Council',
          }),
    )
    const dispatchSpy = mockDispatchRun()

    const { deadLetters } = await service.jobs.runSchedule(
      'ordinanceRefreshDaily',
      { allowDeadLetters: true },
    )

    expect(deadLetters).toEqual([
      {
        name: 'ordinanceRefreshDispatch',
        data: { organizationSlug: hungSlug },
        error: 'resolve timed out after 100ms',
      },
    ])
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ organizationSlug: okSlug }),
    )
  })

  it('anchors the backoff on failure time, not dispatch time', async () => {
    const orgSlug = `ord-cron-latefail-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.failed,
        createdAt: subDays(new Date(), 5),
        updatedAt: subDays(new Date(), 1),
      },
    })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('re-dispatches an org whose FAILED run predates the retry backoff', async () => {
    const orgSlug = `ord-cron-failold-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.failed,
        createdAt: subDays(new Date(), 3),
        updatedAt: subDays(new Date(), 3),
      },
    })
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })

  it.each([
    { scenario: 'holds a recent failure', failedDaysAgo: 1, dispatches: false },
    {
      scenario: 'retries after failure backoff',
      failedDaysAgo: 3,
      dispatches: true,
    },
    {
      scenario: 'holds a recent completion over a stale record',
      completedDaysAgo: 5,
      dispatches: false,
    },
    {
      scenario: 'holds a recent completion with no code record',
      completedDaysAgo: 5,
      hasRecord: false,
      dispatches: false,
    },
    {
      scenario: 'retries when completion goes stale',
      completedDaysAgo: 61,
      dispatches: true,
    },
    {
      scenario: 'honors a recent failure after a stale completion',
      failedDaysAgo: 1,
      completedDaysAgo: 61,
      dispatches: false,
    },
    {
      scenario: 'honors a recent completion despite older failure',
      failedDaysAgo: 3,
      completedDaysAgo: 5,
      dispatches: false,
    },
    { scenario: 'does not read unrelated issue coverage', dispatches: true },
  ])(
    '$scenario from bounded legacy coverage',
    async ({
      failedDaysAgo,
      completedDaysAgo,
      hasRecord = true,
      dispatches,
    }) => {
      const orgSlug = 'ord-cron-legacy-cooldown'
      const now = new Date()
      await seedOrgWithOffice(orgSlug)
      if (hasRecord) {
        await seedRecord(orgSlug, { verifiedAt: subDays(now, 100) })
      }
      await service.prisma.organizationLegacyAgentCoverage.create({
        data: {
          organizationSlug: orgSlug,
          trendingIssuesCompletedAt: now,
          ordinanceCompletedAt: completedDaysAgo
            ? subDays(now, completedDaysAgo)
            : null,
          ordinanceFailedAt: failedDaysAgo ? subDays(now, failedDaysAgo) : null,
        },
      })
      const dispatchSpy = mockDispatchRun()

      await service.jobs.runSchedule('ordinanceRefreshDaily')

      expect(dispatchSpy).toHaveBeenCalledTimes(dispatches ? 1 : 0)
    },
  )

  it('holds the leash when a recent completed run outdates a stale record', async () => {
    const orgSlug = `ord-cron-maxbranch-${Date.now()}`
    await seedOrgWithOffice(orgSlug)
    await seedRecord(orgSlug, { verifiedAt: subDays(new Date(), 100) })
    const run = await service.prisma.agentRun.create({
      data: {
        organizationSlug: orgSlug,
        agentName: FIND_EXISTING_ORDINANCES,
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        status: AgentRunStatus.completed,
      },
    })
    await service.prisma.$executeRaw`
      UPDATE agent_run SET updated_at = ${subDays(new Date(), 5)}
      WHERE id = ${run.id}
    `
    const dispatchSpy = mockDispatchRun()

    await service.jobs.runSchedule('ordinanceRefreshDaily')

    expect(dispatchSpy).not.toHaveBeenCalled()
  })
})

describe('clerkless elected-office users', () => {
  beforeEach(() => {
    vi.stubEnv('ORDINANCES_AUTOMATION_ENABLED', 'true')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('dispatches without a clerk user id when the office user has none', async () => {
    const orgSlug = `ord-clerkless-${Date.now()}`
    const office = await seedOrgWithOffice(orgSlug)
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { clerkId: null },
    })
    mockResolveServeContext({
      state: 'MN',
      positionName: 'Ramsey City Council',
    })
    const dispatchSpy = mockDispatchRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    // The native engine needs no clerk user id: the run is owned by the org.
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy).toHaveBeenCalledWith(
      FIND_EXISTING_ORDINANCES,
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
  })
})
