import { HttpStatus } from '@nestjs/common'
import { subDays, subMinutes } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  OrganizationRole,
} from '@/generated/prisma'
import { CampaignTrackerTasksService } from '@/campaigns/campaignTracker/services/campaignTrackerTasks.service'
import { CampaignStoryStateService } from '@/campaignStory/services/campaignStoryState.service'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { RaceContextService } from './services/raceContext.service'
import { CampaignStrategyService } from './services/campaignStrategy.service'
import { StrategicLandscapeParamsService } from './services/strategicLandscapeParams.service'

const service = useTestService()

const SLUG = 'engine-switch-org'
const ORG_SLUG_HEADER = 'x-organization-slug'
const PLAN_PATH = '/v1/campaignStrategy/mine/strategic-landscape'
const RACE_ID = 'br-engine-switch'

const spies: { mockRestore: () => void }[] = []
const stub = <T extends { mockRestore: () => void }>(spy: T): T => {
  spies.push(spy)
  return spy
}

const candidate = (firstName: string, lastName: string) => ({
  first_name: firstName,
  last_name: lastName,
  full_name: `${firstName} ${lastName}`,
  email: null,
  website_url: null,
  party: null,
  is_incumbent: false,
})

// The manifest's snake_case params, which is what the params builder emits and
// what the agent's own schema accepts once the keys are converted.
const builtParams = (overrides: Record<string, unknown> = {}) => ({
  race_id: RACE_ID,
  user_email: service.user.email,
  user_first_name: service.user.firstName,
  user_last_name: service.user.lastName,
  user_full_name: 'Johnny Goodparty',
  user_party_affiliation: null,
  other_party: null,
  campaign_strategy_context: {
    candidate_count: 2,
    candidate_office: 'Cheyenne City Council - Ward 1',
    candidates: [candidate('Johnny', 'Goodparty'), candidate('Jane', 'Rival')],
    number_of_seats: 1,
    partisan_type: 'nonpartisan',
    state: 'WY',
    relevant_election_date: '2099-11-03',
  },
  campaign_primary_strategy_context: null,
  // What the params builder emits when the story read fails or the byte budget
  // drops the story: the key is present but undefined.
  campaign_story: undefined,
  ...overrides,
})

// Building params reads the election database, which no suite has.
const stubParams = (value: Record<string, unknown>) =>
  stub(
    vi
      .spyOn(service.app.get(StrategicLandscapeParamsService), 'build')
      .mockResolvedValue(value as never),
  )

const stubPmfDispatch = () =>
  stub(
    vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'oc-run' } as never),
  )

const seedCampaign = async (overrides: Record<string, unknown> = {}) => {
  await service.prisma.organization.create({
    data: { slug: SLUG, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      organizationSlug: SLUG,
      userId: service.user.id,
      slug: SLUG,
      isPro: true,
      details: { raceId: RACE_ID, electionDate: '2099-11-03' },
      ...overrides,
    },
  })
}

const seedPlan = (
  campaignId: number,
  overrides: Record<string, unknown> = {},
) =>
  service.prisma.campaignStrategy.create({
    data: { campaignId, raceId: RACE_ID, ...overrides },
  })

const planOf = (campaignId: number) =>
  service.prisma.campaignStrategy.findFirstOrThrow({ where: { campaignId } })

const poll = () =>
  service.client.post(PLAN_PATH, {}, { headers: { [ORG_SLUG_HEADER]: SLUG } })

beforeEach(() => {
  stub(
    vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' }),
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  spies.splice(0).forEach((spy) => spy.mockRestore())
})

// The engine switch is per agent, so one request can dispatch its two sections
// to different engines. The opposition section's input is the manifest's params
// converted to gp-api's camelCase.
describe('POST /v1/campaignStrategy/mine/strategic-landscape, engine switch', () => {
  it('dispatches the switched-on section to gp-api’s agent and the other to the PMF Engine', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'opposition_research')
    const campaign = await seedCampaign()
    stubParams(builtParams())
    const pmf = stubPmfDispatch()

    const res = await poll()

    expect(res.status).toBe(HttpStatus.ACCEPTED)
    expect(res.data).toEqual({ status: 'generating' })

    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: SLUG, agentName: 'opposition_research' },
    })
    expect(run.status).toBe(AgentRunStatus.queued)
    expect(run.input).toMatchObject({
      organizationSlug: SLUG,
      raceId: RACE_ID,
      userEmail: service.user.email,
      userFullName: 'Johnny Goodparty',
      campaignStrategyContext: {
        candidateCount: 2,
        candidateOffice: 'Cheyenne City Council - Ward 1',
      },
    })
    expect((await planOf(campaign.id)).oppositionRunId).toBe(run.id)

    expect(pmf).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: 'opportunities_and_challenges' }),
    )
    expect(
      await service.prisma.experimentRun.count({
        where: { organizationSlug: SLUG },
      }),
    ).toBe(0)
  })

  // opportunities_and_challenges is the one agent whose input carries the run's
  // date: the PMF Engine's runner stated it in the system prompt, and the runway
  // to the election is counted from it. The dispatcher fills it, or the agent's
  // own input check refuses the run.
  it('dispatches the switched-on opportunities section with the run’s date', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'opportunities_and_challenges')
    const campaign = await seedCampaign()
    stubParams(builtParams())
    const pmf = stubPmfDispatch()

    const res = await poll()

    expect(res.data).toEqual({ status: 'generating' })
    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: {
        organizationSlug: SLUG,
        agentName: 'opportunities_and_challenges',
      },
    })
    expect(run.input).toMatchObject({
      organizationSlug: SLUG,
      raceId: RACE_ID,
      today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown as string,
    })
    expect((await planOf(campaign.id)).opportunitiesRunId).toBe(run.id)
    // The opposition section still went to the PMF Engine on this run.
    expect(pmf).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: 'opposition_research' }),
    )
  })

  // The params builder leaves an optional field out by setting it to undefined,
  // and the agent's schema declares it optional but not nullable. Writing null
  // for it failed every dispatch whose story read failed or whose story the byte
  // budget dropped.
  it('dispatches with no campaign story instead of failing the agent’s input check', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'opposition_research')
    await seedCampaign()
    stubParams(builtParams())
    stubPmfDispatch()

    const res = await poll()

    expect(res.data).toEqual({ status: 'generating' })
    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: SLUG, agentName: 'opposition_research' },
    })
    expect(run.input).not.toHaveProperty('campaignStory')
  })

  // gp-api's dispatch makes the same synthetic-org check the PMF Engine's
  // dispatchRun does, so a test org spends no paid run on either engine. The
  // requesting user is a real one here; the org's owner is the test user.
  it('spends no agent run for an org whose owner is a test user', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'opposition_research')
    const owner = await service.prisma.user.create({
      data: {
        clerkId: 'clerk-test-owner',
        email: 'someone@test.goodparty.org',
      },
    })
    await service.prisma.organization.create({
      data: { slug: SLUG, ownerId: owner.id },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: SLUG,
        userId: service.user.id,
        role: OrganizationRole.campaignAdmin,
      },
    })
    await service.prisma.campaign.create({
      data: {
        organizationSlug: SLUG,
        userId: service.user.id,
        slug: SLUG,
        isPro: true,
        details: { raceId: RACE_ID, electionDate: '2099-11-03' },
      },
    })
    stubParams(builtParams())
    stubPmfDispatch()

    await poll()

    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: SLUG },
      }),
    ).toBe(0)
  })

  // gp-api's supersede starts a successor under a NEW run id that nothing points
  // the plan at, so the run the plan still names can never land. Reading that as
  // in flight (right for the PMF Engine's shared-link successor) hangs the plan
  // generating forever.
  it('re-dispatches when the plan names a superseded gp-api run', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'opposition_research')
    const campaign = await seedCampaign()
    const stale = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.superseded,
        manifest: {},
        shapeHash: 'a-shape-hash',
        input: {},
      },
    })
    await seedPlan(campaign.id, { oppositionRunId: stale.id })
    stubParams(builtParams())
    stubPmfDispatch()

    const res = await poll()

    expect(res.data).toEqual({ status: 'generating' })
    expect((await planOf(campaign.id)).oppositionRunId).not.toBe(stale.id)
    expect(
      await service.prisma.agentRun.count({
        where: {
          organizationSlug: SLUG,
          agentName: 'opposition_research',
          status: AgentRunStatus.queued,
        },
      }),
    ).toBe(1)
  })
  // A section's run id is written into whichever table the switch named when it
  // was dispatched. At a prod flip, or a revert, the plan can name a run on the
  // engine the switch no longer picks, and reading only the switched-to table
  // made the section look idle: a second paid run started while the first landed
  // nowhere the plan points at. The reader asks the other table too.
  it('reads a section run that the other engine holds, after the switch flips on', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'opposition_research')
    const campaign = await seedCampaign()
    const pmfRun = await service.prisma.experimentRun.create({
      data: {
        runId: 'pmf-held-run',
        experimentType: 'opposition_research',
        organizationSlug: SLUG,
        status: ExperimentRunStatus.RUNNING,
        params: {},
      },
    })
    await seedPlan(campaign.id, { oppositionRunId: pmfRun.runId })
    stubParams(builtParams())
    const pmf = stubPmfDispatch()

    const res = await poll()

    // In flight, so no new run: the PMF Engine's own run still answers. The
    // opportunities section is untouched here, and it still dispatches.
    expect(res.data).toEqual({ status: 'generating' })
    expect(pmf).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: 'opportunities_and_challenges' }),
    )
    expect((await planOf(campaign.id)).oppositionRunId).toBe(pmfRun.runId)
    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: SLUG, agentName: 'opposition_research' },
      }),
    ).toBe(0)
  })

  it('reads a section run that gp-api holds, after the switch flips off', async () => {
    const campaign = await seedCampaign()
    const agentRun = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'a-shape-hash',
        input: {},
      },
    })
    await seedPlan(campaign.id, { oppositionRunId: agentRun.id })
    stubParams(builtParams())
    const pmf = stubPmfDispatch()

    const res = await poll()

    expect(res.data).toEqual({ status: 'generating' })
    expect(pmf).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: 'opportunities_and_challenges' }),
    )
    expect((await planOf(campaign.id)).oppositionRunId).toBe(agentRun.id)
  })
})

describe('campaign opposition regeneration during rollout', () => {
  it('repairs a legacy roster and holds its claim while a PMF send overlaps a native poll', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const campaign = await seedCampaign()
    const old = subMinutes(new Date(), 20)
    const legacyRun = await service.prisma.experimentRun.create({
      data: {
        experimentType: 'opposition_research',
        organizationSlug: SLUG,
        status: ExperimentRunStatus.COMPLETED,
        params: builtParams(),
        artifactBucket: 'artifacts',
        artifactKey: 'opposition.json',
      },
    })
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: legacyRun.runId,
      oppositionAttempts: 1,
      oppositionPersistedAt: old,
      opportunitiesPersistedAt: old,
    })
    await service.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      await tx.campaignStrategyOpponent.createMany({
        data: ['Old generated', 'Ambiguous', 'Ambiguous', 'Manual'].map(
          (fullName) => ({
            campaignStrategyId: plan.id,
            createdAt: old,
            fullName,
            partyAffiliation: fullName === 'Manual' ? 'Unknown' : 'Independent',
            incumbent: fullName === 'Manual' ? null : false,
            generated: false,
          }),
        ),
      })
    })
    stub(vi.spyOn(service.app.get(S3Service), 'getFile')).mockResolvedValue(
      JSON.stringify({
        opponents: ['Old generated', 'Ambiguous', 'Manual'].map((fullName) => ({
          full_name: fullName,
          party_affiliation: fullName === 'Manual' ? 'Unknown' : 'Independent',
          incumbent: fullName === 'Manual' ? null : false,
        })),
      }),
    )
    stub(
      vi.spyOn(RaceContextService.prototype, 'getStrategyContext'),
    ).mockResolvedValue({ candidate_count: 3 } as never)
    stubParams(builtParams())
    const sending = Promise.withResolvers<void>()
    const sent = Promise.withResolvers<void>()
    const pmf = stubPmfDispatch().mockImplementation(async () => {
      sending.resolve()
      await sent.promise
      return { runId: 'next-pmf-run' } as never
    })

    const winner = poll()
    await Promise.race([
      sending.promise,
      winner.then(() => {
        throw new Error('plan poll returned before dispatching opposition')
      }),
    ])
    try {
      const claimed = await planOf(campaign.id)
      expect(claimed).toMatchObject({
        oppositionCandidateCount: 2,
        oppositionRunId: null,
      })
      expect(claimed.oppositionRegenerationClaimedAt).not.toBeNull()
      vi.stubEnv('AGENTS_ON_GP_API', 'opposition_research')
      expect((await poll()).data).toEqual({ status: 'generating' })
    } finally {
      sent.resolve()
      await winner
    }
    expect(pmf).toHaveBeenCalledTimes(1)
    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(await planOf(campaign.id)).toMatchObject({
      oppositionAttempts: 1,
      oppositionRunId: 'next-pmf-run',
      oppositionRegenerationClaimedAt: null,
    })
    expect(
      await service.prisma.campaignStrategyOpponent.findMany({
        where: { campaignStrategyId: plan.id },
        orderBy: { id: 'asc' },
        select: { fullName: true, generated: true },
      }),
    ).toEqual([
      { fullName: 'Ambiguous', generated: false },
      { fullName: 'Ambiguous', generated: false },
      { fullName: 'Manual', generated: false },
    ])
  })

  it('repairs a newer native write before a story reset, preserving manual rows', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'opposition_research')
    const campaign = await seedCampaign()
    const old = subMinutes(new Date(), 20)
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'opposition-shape',
        input: { campaignStrategyContext: { candidateCount: 2 } },
        artifact: {
          opponents: [
            {
              full_name: 'Old generated',
              party_affiliation: 'Independent',
              incumbent: false,
            },
          ],
        },
      },
    })
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: run.id,
      oppositionPersistedAt: old,
      oppositionProvenancePersistedAt: subMinutes(old, 10),
      opportunitiesPersistedAt: old,
      storyFingerprint: 'old-story',
    })
    await service.prisma.campaignStrategyOpponent.createMany({
      data: [
        {
          campaignStrategyId: plan.id,
          createdAt: old,
          fullName: 'Old generated',
          partyAffiliation: 'Independent',
          incumbent: false,
        },
        {
          campaignStrategyId: plan.id,
          fullName: 'Manual rival',
          partyAffiliation: 'Unknown',
          generated: false,
          websiteUrl: 'https://manual.example',
        },
      ],
    })
    stub(
      vi.spyOn(CampaignStoryStateService.prototype, 'read'),
    ).mockResolvedValue({
      complete: true,
      why: 'My reason',
      background: 'My background',
      positions: [{ title: 'Schools', description: 'Class sizes' }],
      missing: [],
    })
    stubParams(builtParams())
    stubPmfDispatch()

    expect((await poll()).data.status).toBe('generating')
    expect(await planOf(campaign.id)).toMatchObject({
      oppositionCandidateCount: null,
      oppositionPersistedAt: null,
      oppositionProvenancePersistedAt: null,
    })
    expect(
      await service.prisma.campaignStrategyOpponent.findMany({
        where: { campaignStrategyId: plan.id },
      }),
    ).toEqual([
      expect.objectContaining({
        fullName: 'Manual rival',
        websiteUrl: 'https://manual.example',
      }),
    ])
  })

  it.each(['opposition', 'opportunities'])(
    'reuses an ordinary %s dispatch claim while its run is not linked',
    async (section) => {
      vi.stubEnv('AGENTS_ON_GP_API', '')
      const campaign = await seedCampaign()
      const persistedAt = subMinutes(new Date(), 20)
      await seedPlan(campaign.id, {
        oppositionPersistedAt: section === 'opportunities' ? persistedAt : null,
        opportunitiesPersistedAt: section === 'opposition' ? persistedAt : null,
      })
      const building = Promise.withResolvers<void>()
      const resumeBuild = Promise.withResolvers<void>()
      stubParams(builtParams()).mockImplementationOnce(async () => {
        building.resolve()
        await resumeBuild.promise
        return builtParams() as never
      })
      const sending = Promise.withResolvers<void>()
      const resumeSend = Promise.withResolvers<void>()
      const dispatch = stubPmfDispatch().mockImplementation(async () => {
        sending.resolve()
        await resumeSend.promise
        return { runId: 'claimed-run' } as never
      })

      const stale = poll()
      await building.promise
      const winner = poll()
      await sending.promise
      try {
        resumeBuild.resolve()
        expect((await stale).data.status).toBe('generating')
        expect((await poll()).data.status).toBe('generating')
        expect(dispatch).toHaveBeenCalledTimes(1)
      } finally {
        resumeSend.resolve()
        await winner
      }
      expect(await planOf(campaign.id)).toMatchObject({
        [`${section}RunId`]: 'claimed-run',
        [`${section}Attempts`]: 1,
        [`${section}RegenerationClaimedAt`]: null,
      })
    },
  )

  it('keeps manual rows when the current campaign race changes', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const stale = await seedCampaign({ details: { raceId: 'stale-race' } })
    const previous = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        dispatchGeneration: 'compat',
        manifest: {},
        shapeHash: 'opposition-shape',
        input: {},
      },
    })
    const plan = await seedPlan(stale.id, {
      oppositionRunId: previous.id,
      oppositionPersistedAt: subMinutes(new Date(), 20),
    })
    await service.prisma.campaignStrategyOpponent.createMany({
      data: [
        {
          campaignStrategyId: plan.id,
          fullName: 'Manual rival',
          partyAffiliation: 'Unknown',
          generated: false,
        },
        {
          campaignStrategyId: plan.id,
          fullName: 'Generated rival',
          partyAffiliation: 'Nonpartisan',
          generated: true,
          sourceRunId: previous.id,
        },
      ],
    })
    const current = await service.prisma.campaign.update({
      where: { id: stale.id },
      data: { details: { raceId: 'new-race' } },
      include: { user: true },
    })
    const strategy = service.app.get(CampaignStrategyService)
    await strategy.getOrGenerateStrategicLandscape({
      ...current,
      details: stale.details,
    })
    expect((await planOf(stale.id)).raceId).toBe(RACE_ID)
    expect(await service.prisma.campaignStrategyOpponent.count()).toBe(2)

    stubParams(builtParams({ race_id: 'new-race' }))
    stubPmfDispatch()
    await poll()
    expect((await planOf(stale.id)).raceId).toBe('new-race')
    expect(await service.prisma.campaignStrategyOpponent.findMany()).toEqual([
      expect.objectContaining({ fullName: 'Manual rival', generated: false }),
    ])
  })

  it('does not let a late PMF send replace a newer link', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const campaign = await seedCampaign()
    const plan = await seedPlan(campaign.id, {
      opportunitiesPersistedAt: subMinutes(new Date(), 20),
    })
    stubParams(builtParams())
    stubPmfDispatch().mockImplementation(async () => {
      await service.prisma.campaignStrategy.update({
        where: { id: plan.id },
        data: {
          oppositionRunId: 'new-link',
          oppositionRegenerationClaimedAt: null,
        },
      })
      return { runId: 'stale-link' } as never
    })

    expect((await poll()).data.status).toBe('generating')
    expect((await planOf(campaign.id)).oppositionRunId).toBe('new-link')
  })
})

// The bootstrap is the one step after a section's last persist that can fail
// without failing the run, so the ready poll is the only path that retries it:
// the bootstrap claims trackerBootstrapped atomically, which makes a repeat a
// no-op.
describe('POST /v1/campaignStrategy/mine/strategic-landscape, tracker bootstrap', () => {
  it('re-attempts the tracker bootstrap on a ready poll', async () => {
    const campaign = await seedCampaign()
    await seedPlan(campaign.id, {
      oppositionPersistedAt: new Date(),
      opportunitiesPersistedAt: new Date(),
    })

    const res = await poll()

    expect(res.data.status).toBe('ready')
    expect((await planOf(campaign.id)).trackerBootstrapped).toBe(true)
  })

  // `tracker_bootstrapped` shipped DEFAULT false with no backfill, so every plan
  // that went ready before that column existed reads false. An unscoped retry
  // would start a paid initial tracker generation for each of them on its next
  // page load; only a section persisted inside the grace window can be one whose
  // bootstrap just failed.
  it.each(['legacy', 'native'])(
    'skips bootstrap for a covered %s run even when the plan is unbootstrapped',
    async (engine) => {
      const campaign = await seedCampaign({
        legacyTrackerRunCreatedAt:
          engine === 'legacy' ? subDays(new Date(), 5) : null,
      })
      await seedPlan(campaign.id, {
        oppositionPersistedAt: new Date(),
        opportunitiesPersistedAt: new Date(),
        trackerBootstrapped: false,
      })
      if (engine === 'native') {
        await service.prisma.agentRun.create({
          data: {
            agentName: 'campaign_tracker_tasks',
            organizationSlug: SLUG,
            status: AgentRunStatus.completed,
            manifest: {},
            shapeHash: 'tracker-shape',
            input: {},
          },
        })
      }
      const dispatch = stub(
        vi.spyOn(
          service.app.get(CampaignTrackerTasksService),
          'dispatchGeneration',
        ),
      ).mockResolvedValue(undefined)

      expect((await poll()).data.status).toBe('ready')
      expect((await planOf(campaign.id)).trackerBootstrapped).toBe(false)
      expect(dispatch).not.toHaveBeenCalled()
    },
  )

  it('leaves a plan alone whose sections persisted outside the grace window', async () => {
    const campaign = await seedCampaign()
    const old = subMinutes(new Date(), 30)
    await seedPlan(campaign.id, {
      oppositionPersistedAt: old,
      opportunitiesPersistedAt: old,
    })

    const res = await poll()

    expect(res.data.status).toBe('ready')
    expect((await planOf(campaign.id)).trackerBootstrapped).toBe(false)
  })
})
