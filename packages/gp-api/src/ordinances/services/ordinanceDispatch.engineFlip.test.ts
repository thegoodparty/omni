import { ExperimentRunStatus } from '@/generated/prisma'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { AgentsService } from '@/agents/agents.service'
import { JobsService } from '@/jobs/jobs.service'
import { TEST_CLERK_ID, useTestService } from '@/test-service'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FIND_EXISTING_ORDINANCES } from '../ordinances.constants'
import { OrdinanceDispatchService } from './ordinanceDispatch.service'

const service = useTestService({ jobs: true })

// The switch reads the process env at call time, so a test flips it rather than
// mocking the registry: what is under test is which engine a flip dispatches to.
const onGpApi = () => vi.stubEnv('AGENTS_ON_GP_API', FIND_EXISTING_ORDINANCES)
const onPmf = () => vi.stubEnv('AGENTS_ON_GP_API', '')

const seedOrg = async (slug: string) => {
  await service.prisma.organization.upsert({
    where: { slug },
    create: { slug, ownerId: service.user.id },
    update: {},
  })
  return service.prisma.electedOffice.create({
    data: {
      userId: service.user.id,
      organizationSlug: slug,
      onboardingCompletedAt: new Date(),
    },
  })
}

const mockServeContext = () =>
  vi
    .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
    .mockResolvedValue({ state: 'MN', positionName: 'Ramsey City Council' })

const mockPmfDispatch = () =>
  vi
    .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
    .mockResolvedValue(undefined)

const mockAgentsRun = () =>
  vi
    .spyOn(service.app.get(AgentsService), 'run')
    .mockResolvedValue({ runId: 'agent-run-1' })

describe('OrdinanceDispatchService engine flip', () => {
  beforeEach(() => {
    vi.stubEnv('ORDINANCES_AUTOMATION_ENABLED', 'true')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('starts a gp-api run when the switch names this agent', async () => {
    onGpApi()
    const slug = `ord-flip-${Date.now()}`
    const office = await seedOrg(slug)
    mockServeContext()
    const run = mockAgentsRun()
    const pmf = mockPmfDispatch()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(run).toHaveBeenCalledWith(FIND_EXISTING_ORDINANCES, {
      organizationSlug: slug,
      state: 'MN',
      office: 'Ramsey City Council',
    })
    expect(pmf).not.toHaveBeenCalled()
  })

  it('keeps dispatching to the PMF Engine when the switch does not name it', async () => {
    onPmf()
    const slug = `ord-pmf-${Date.now()}`
    const office = await seedOrg(slug)
    mockServeContext()
    const run = mockAgentsRun()
    const pmf = mockPmfDispatch()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(pmf).toHaveBeenCalledWith({
      type: FIND_EXISTING_ORDINANCES,
      organizationSlug: slug,
      clerkUserId: TEST_CLERK_ID,
      priority: 'HIGH',
      params: {
        organization_slug: slug,
        state: 'MN',
        office: 'Ramsey City Council',
      },
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('sees a completed run on the other engine and does not dispatch a second one', async () => {
    // The rollback case ADR-2026-11-25 exists for: the gate must read both
    // tables, or a revert finds nothing and pays for a duplicate run.
    onPmf()
    const slug = `ord-cross-${Date.now()}`
    const office = await seedOrg(slug)
    mockServeContext()
    const run = mockAgentsRun()
    const pmf = mockPmfDispatch()
    await service.prisma.agentRun.create({
      data: {
        id: 'agent-run-cross-engine',
        agentName: FIND_EXISTING_ORDINANCES,
        organizationSlug: slug,
        status: 'completed',
        manifest: {},
        shapeHash: 'hash',
        input: { organizationSlug: slug },
      },
    })

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(pmf).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it('sees an in-flight run on the other engine and does not dispatch a second one', async () => {
    onGpApi()
    const slug = `ord-cross-flight-${Date.now()}`
    const office = await seedOrg(slug)
    mockServeContext()
    const run = mockAgentsRun()
    mockPmfDispatch()
    await service.prisma.experimentRun.create({
      data: {
        runId: 'pmf-run-in-flight',
        experimentType: FIND_EXISTING_ORDINANCES,
        organizationSlug: slug,
        status: ExperimentRunStatus.RUNNING,
        params: {},
      },
    })

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(run).not.toHaveBeenCalled()
  })

  it('refuses a test-user org on the gp-api engine, as the PMF dispatch does', async () => {
    onGpApi()
    const slug = `ord-testuser-${Date.now()}`
    await service.prisma.organization.create({
      data: {
        slug,
        ownerId: service.user.id,
        testModeCreatedAt: new Date(),
      },
    })
    const office = await service.prisma.electedOffice.create({
      data: {
        userId: service.user.id,
        organizationSlug: slug,
        onboardingCompletedAt: new Date(),
      },
    })
    mockServeContext()
    const run = mockAgentsRun()

    await service.app
      .get(OrdinanceDispatchService)
      .onElectedOfficeCreated(office)

    expect(run).not.toHaveBeenCalled()
  })

  it('counts a recently failed run on the gp-api engine against the retry backoff', async () => {
    onGpApi()
    const slug = `ord-backoff-${Date.now()}`
    await seedOrg(slug)
    await service.prisma.agentRun.create({
      data: {
        id: 'agent-run-failed',
        agentName: FIND_EXISTING_ORDINANCES,
        organizationSlug: slug,
        status: 'failed',
        manifest: {},
        shapeHash: 'hash',
        input: { organizationSlug: slug },
        error: 'boom',
      },
    })
    const sendMany = vi
      .spyOn(service.app.get(JobsService), 'sendMany')
      .mockResolvedValue([])

    await service.app.get(OrdinanceDispatchService).fanOutDailyRefresh()

    expect(sendMany).toHaveBeenCalledTimes(1)
    const sent = sendMany.mock.calls[0]?.[1] as {
      data: { organizationSlug: string }
    }[]
    expect(sent.map((job) => job.data.organizationSlug)).not.toContain(slug)
  })
})
