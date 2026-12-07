import { AgentsService } from '@/agents/agents.service'
import { useTestService } from '@/test-service'
import { RaceOpponentPersistService } from '@/raceOpponent/services/raceOpponentPersist.service'
import { RaceOpponentService } from '@/raceOpponent/services/raceOpponent.service'
import { RaceContextService } from '@/campaignStrategy/services/raceContext.service'
import { StrategicLandscapeParamsService } from '@/campaignStrategy/services/strategicLandscapeParams.service'
import { DistrictResolverService } from '@/chats/briefing-chats/services/districtResolver.service'
import { AgentRunStatus, RaceOpponentRetiredStatus } from '@/generated/prisma'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const service = useTestService()

const SLUG = 'campaign-koo'
const OTHER_OWNER_ID = 999
const ORG_SLUG_HEADER = 'X-Organization-Slug'
const COLLECT_PATH = '/v1/campaigns/mine/race-opponent/collect'
const GET_PATH = '/v1/campaigns/mine/race-opponent'
const JANE = 'Jane Rival'
const BALLOTPEDIA = 'ballotpedia'

const RACE_HASH = 'race-hash-1'

const seedCampaign = async (opts: {
  slug: string
  ownerId: number
  isPro: boolean
  raceId?: string
}) => {
  await service.prisma.organization.create({
    data: { slug: opts.slug, ownerId: opts.ownerId },
  })
  return service.prisma.campaign.create({
    data: {
      userId: opts.ownerId,
      slug: `${opts.slug}-campaign`,
      organizationSlug: opts.slug,
      isPro: opts.isPro,
      ...(opts.raceId ? { details: { raceId: opts.raceId } } : {}),
    },
  })
}

const seedOpponents = async (campaignId: number, names: string[]) => {
  const plan = await service.prisma.campaignStrategy.upsert({
    where: { campaignId },
    create: { campaignId, raceId: RACE_HASH },
    update: {},
  })
  await service.prisma.campaignStrategyOpponent.createMany({
    data: names.map((fullName) => ({
      campaignStrategyId: plan.id,
      fullName,
      partyAffiliation: 'Independent',
    })),
  })
  return plan
}

// Stub the opposition_research params build (election-api) so a discovery
// dispatch is exercised without real HTTP. dispatchRun itself is stubbed
// per-test; the fire-and-forget analytics track is a no-op in test env.
const stubDiscoveryDispatch = () => {
  vi.spyOn(
    service.app.get(StrategicLandscapeParamsService),
    'build',
  ).mockResolvedValue({} as never)
}

describe('POST /v1/campaigns/mine/race-opponent/collect', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('dispatches race_opponent_collection seeded from campaign plan opponents', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    await seedOpponents(campaign.id, [JANE, 'John Foe'])
    const dispatchRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'run-123' } as never)

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: 'run-123', status: 'running' })
    expect(dispatchRun).toHaveBeenCalledTimes(1)
    expect(dispatchRun).toHaveBeenCalledWith(
      'race_opponent_collection',
      expect.objectContaining({
        organizationSlug: SLUG,
        opponents: [{ fullName: JANE }, { fullName: 'John Foe' }],
      }),
      { tx: expect.anything() },
    )
    // Plan already has opponents — no discovery run.
    expect(dispatchRun).not.toHaveBeenCalledWith(
      'opposition_research',
      expect.anything(),
    )
  })

  it('reuses a retired empty collection but allows manual collection', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    await seedOpponents(campaign.id, [JANE])
    await service.prisma.raceOpponentRetiredOutcome.create({
      data: {
        campaignId: campaign.id,
        collectionStatus: RaceOpponentRetiredStatus.completed,
        collectionStartedAt: new Date('2026-06-30T10:00:00Z'),
      },
    })
    const dispatchRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'manual-run' })
    const headers = { [ORG_SLUG_HEADER]: SLUG }

    const ordinary = await service.client.post(COLLECT_PATH, {}, { headers })

    expect(ordinary.status).toBe(201)
    expect(ordinary.data).toEqual({ runId: null, status: 'completed' })
    expect(dispatchRun).not.toHaveBeenCalled()

    const manual = await service.client.post(
      `${GET_PATH}/opponents/manual`,
      { opponents: [{ name: 'John Foe' }] },
      { headers },
    )

    expect(manual.status).toBe(201)
    expect(manual.data).toEqual({ runId: 'manual-run', status: 'running' })
    expect(dispatchRun).toHaveBeenCalledExactlyOnceWith(
      'race_opponent_collection',
      expect.objectContaining({ opponents: [{ fullName: 'John Foe' }] }),
      { tx: expect.anything() },
    )
  })

  it.each([false, true])(
    'reuses a native run in flight instead of dispatching (retired collection: %s)',
    async (hasRetiredCollection) => {
      const campaign = await seedCampaign({
        slug: SLUG,
        ownerId: service.user.id,
        isPro: true,
      })
      await seedOpponents(campaign.id, [JANE])
      if (hasRetiredCollection) {
        await service.prisma.raceOpponentRetiredOutcome.create({
          data: {
            campaignId: campaign.id,
            collectionStatus: RaceOpponentRetiredStatus.completed,
            collectionStartedAt: new Date('2026-06-30T10:00:00Z'),
          },
        })
      }
      const inFlight = await service.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
        return tx.agentRun.create({
          data: {
            agentName: 'race_opponent_collection',
            organizationSlug: SLUG,
            status: AgentRunStatus.queued,
            manifest: {},
            shapeHash: 'fixture',
            input: { organizationSlug: SLUG },
            createdAt: new Date('2026-06-30T10:05:00Z'),
          },
        })
      })
      const dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run')

      const result = await service.client.post(
        COLLECT_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({ runId: inFlight.id, status: 'running' })
      expect(dispatchRun).not.toHaveBeenCalled()
    },
  )

  it('dispatches opposition_research (not a 400) when there are no plan opponents but a resolvable race', async () => {
    await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
      raceId: RACE_HASH,
    })
    stubDiscoveryDispatch()
    const dispatchRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'opp-run-1' } as never)

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: 'opp-run-1', status: 'discovering' })
    expect(dispatchRun).toHaveBeenCalledTimes(1)
    expect(dispatchRun).toHaveBeenCalledWith(
      'opposition_research',
      expect.anything(),
      { tx: expect.anything() },
    )
    // No names yet — collection is deferred until discovery completes and the
    // page re-fires collect.
    expect(dispatchRun).not.toHaveBeenCalledWith(
      'race_opponent_collection',
      expect.anything(),
    )
  })

  it('reuses an in-flight opposition_research run instead of dispatching a duplicate', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
      raceId: RACE_HASH,
    })
    const inFlight = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: inFlight.id,
      },
    })
    stubDiscoveryDispatch()
    const dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run')

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({
      runId: inFlight.id,
      status: 'discovering',
    })
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('settles to idle (no 500, no dispatch) when there is no resolvable race', async () => {
    await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    const dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run')

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: null, status: 'idle' })
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('does not re-dispatch discovery for an uncontested race already discovered', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
      raceId: RACE_HASH,
    })
    // Discovery already ran and found nobody: persisted marker set, no opponents.
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionPersistedAt: new Date(),
      },
    })
    stubDiscoveryDispatch()
    const dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run')

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: null, status: 'idle' })
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('dispatches without a completed self-research pass (relaxed path is not gated on it)', async () => {
    // ENG-10613: the relaxed /opponent page drives collect and never runs the
    // strict self_research engine, so a RaceOpponentResearch(kind=self) row
    // never exists. collect must still dispatch — Pro+flag is the only gate.
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    await seedOpponents(campaign.id, [JANE])
    const dispatchRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'run-no-self' } as never)

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: 'run-no-self', status: 'running' })
    expect(dispatchRun).toHaveBeenCalledWith(
      'race_opponent_collection',
      expect.anything(),
      { tx: expect.anything() },
    )
  })

  it('403s when the campaign is not Pro', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: false,
    })
    await seedOpponents(campaign.id, [JANE])

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(403)
  })

  it('404s for a user who does not own the organization', async () => {
    await service.prisma.user.create({
      data: { id: OTHER_OWNER_ID, clerkId: 'user_other', email: 'o@gp.org' },
    })
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: OTHER_OWNER_ID,
      isPro: true,
    })
    await seedOpponents(campaign.id, [JANE])

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(404)
  })

  // Discovery is opposition_research, which now always runs on gp-api's agents,
  // so its run is an AgentRun. A status reader left on the PMF Engine's table
  // finds no run and settles the page to idle mid-run, so the page stops
  // polling and never auto-fires collection.
  it('reads the discovery run from AgentRun, not the PMF table', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
      raceId: RACE_HASH,
    })
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'a-shape',
        input: { organizationSlug: SLUG },
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: run.id,
      },
    })
    stubDiscoveryDispatch()
    const dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run')

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: run.id, status: 'discovering' })
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  // A superseded run can never land: `supersede` starts a successor under a new
  // run id that nothing points the plan at. Treating it as in flight would leave
  // the page polling forever, because it only re-fires collect on a
  // discovering->idle transition, so collect re-dispatches discovery instead.
  it('re-dispatches discovery when the linked run was superseded', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
      raceId: RACE_HASH,
    })
    const superseded = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.superseded,
        manifest: {},
        shapeHash: 'a-shape',
        input: { organizationSlug: SLUG },
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: superseded.id,
      },
    })
    stubDiscoveryDispatch()

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data.status).toBe('discovering')
    expect(result.data.runId).not.toBe(superseded.id)
  })
})

describe('GET /v1/campaigns/mine/race-opponent', () => {
  it('returns rows grouped by opponent with status + lastCollectedAt', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    // A fully-settled pipeline: the collection run completed AND the chained
    // summary run completed after it. collectionStatus only reports 'completed'
    // once the summary phase settles (ENG-10614), so seed both, with the
    // summary run explicitly newer than the collection run.
    await service.prisma.agentRun.createMany({
      data: [
        {
          agentName: 'race_opponent_collection',
          organizationSlug: SLUG,
          status: AgentRunStatus.completed,
          manifest: {},
          shapeHash: 'fixture',
          input: { organizationSlug: SLUG },
          createdAt: new Date('2026-06-30T10:00:00.000Z'),
        },
        {
          agentName: 'race_opponent_summary',
          organizationSlug: SLUG,
          status: AgentRunStatus.completed,
          manifest: {},
          shapeHash: 'fixture',
          input: { organizationSlug: SLUG },
          createdAt: new Date('2026-06-30T10:05:00.000Z'),
        },
      ],
    })
    await service.prisma.raceOpponent.createMany({
      data: [
        {
          campaignId: campaign.id,
          runId: 'run-done',
          opponentName: JANE,
          sourceType: BALLOTPEDIA,
          sourceUrl: 'https://ballotpedia.org/Jane_Rival',
          content: { text: 'bio' },
        },
        {
          campaignId: campaign.id,
          runId: 'run-done',
          opponentName: JANE,
          sourceType: 'opponent_website',
          sourceUrl: 'https://janerival.com',
          content: { text: 'platform' },
        },
        {
          campaignId: campaign.id,
          runId: 'run-done',
          opponentName: 'John Foe',
          sourceType: BALLOTPEDIA,
          sourceUrl: 'https://ballotpedia.org/John_Foe',
          content: { text: 'bio2' },
        },
      ],
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.collectionStatus).toBe('completed')
    expect(result.data.lastCollectedAt).not.toBeNull()
    expect(result.data.opponents).toHaveLength(2)
    const jane = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(jane.items).toHaveLength(2)
  })

  it('enriches opponents with party + incumbency on a roster match, null otherwise', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    const plan = await service.prisma.campaignStrategy.create({
      data: { campaignId: campaign.id, raceId: RACE_HASH },
    })
    await service.prisma.campaignStrategyOpponent.create({
      data: {
        campaignStrategyId: plan.id,
        // Different case + surrounding whitespace from the collected name: the
        // conservative trim+lowercase match must still resolve it.
        fullName: ` ${JANE.toUpperCase()} `,
        partyAffiliation: 'Democratic',
        incumbent: true,
      },
    })
    await service.prisma.raceOpponent.createMany({
      data: [
        {
          campaignId: campaign.id,
          runId: 'run-x',
          opponentName: JANE,
          sourceType: BALLOTPEDIA,
          sourceUrl: 'https://ballotpedia.org/Jane_Rival',
          content: { text: 'bio' },
        },
        {
          campaignId: campaign.id,
          runId: 'run-x',
          opponentName: 'Unknown Foe',
          sourceType: BALLOTPEDIA,
          sourceUrl: 'https://ballotpedia.org/Unknown_Foe',
          content: { text: 'bio2' },
        },
      ],
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    const jane = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(jane.party).toBe('Democratic')
    expect(jane.isIncumbent).toBe(true)
    const foe = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === 'Unknown Foe',
    )
    expect(foe.party).toBeNull()
    expect(foe.isIncumbent).toBeNull()
  })

  it('includes rostered opponents with no collected rows (ENG-10893)', async () => {
    // The bug: an opponent persisted in the campaign_strategy_opponent roster
    // (discovery or manual entry) but for whom the collection agent found no
    // public sources gets dropped from KYO, while the plan's Executive
    // Summary/Opposition Research (which reads the same roster) still shows
    // them. Assert both KYO branches: with a matching roster row present, and
    // with no collected rows at all for the rostered name.
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    const plan = await service.prisma.campaignStrategy.create({
      data: { campaignId: campaign.id, raceId: RACE_HASH },
    })
    await service.prisma.campaignStrategyOpponent.createMany({
      data: [
        {
          campaignStrategyId: plan.id,
          fullName: JANE,
          partyAffiliation: 'Democratic',
          incumbent: false,
        },
        {
          campaignStrategyId: plan.id,
          fullName: 'Michael Foster',
          partyAffiliation: 'Republican',
          incumbent: true,
          websiteUrl: 'michaelforcity.com',
        },
      ],
    })
    await service.prisma.raceOpponent.create({
      data: {
        campaignId: campaign.id,
        runId: 'run-x',
        opponentName: JANE,
        sourceType: BALLOTPEDIA,
        sourceUrl: 'https://ballotpedia.org/Jane_Rival',
        content: { text: 'bio' },
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    const foster = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === 'Michael Foster',
    )
    expect(foster).toBeDefined()
    expect(foster.items).toEqual([])
    expect(foster.summary).toBeNull()
    expect(foster.party).toBe('Republican')
    expect(foster.isIncumbent).toBe(true)
    expect(foster.websiteUrl).toBe('michaelforcity.com')
  })

  it('returns a clean empty response when nothing has been collected', async () => {
    await seedCampaign({ slug: SLUG, ownerId: service.user.id, isPro: true })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      opponents: [],
      lastCollectedAt: null,
      collectionStatus: 'idle',
      fieldAnalysis: null,
      standoutActions: [],
    })
  })

  it("reports discovering while this campaign's plan opposition_research is in flight and no collection run exists", async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: run.id,
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.collectionStatus).toBe('discovering')
  })

  it('does not report discovering for an opposition run not linked to this plan', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    // Plan exists but its oppositionRunId was never linked (e.g. the run is the
    // campaign plan's own, or a transient link fault left it orphaned).
    await service.prisma.campaignStrategy.create({
      data: { campaignId: campaign.id, raceId: RACE_HASH },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.collectionStatus).toBe('idle')
  })

  it('reports failed when this campaign discovery run failed (so the page does not loop re-firing)', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.failed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: run.id,
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.collectionStatus).toBe('failed')
  })

  it.each([
    RaceOpponentRetiredStatus.completed,
    RaceOpponentRetiredStatus.failed,
  ])(
    'returns a retired empty collection as %s without its run',
    async (status) => {
      const campaign = await seedCampaign({
        slug: SLUG,
        ownerId: service.user.id,
        isPro: true,
      })
      if (status === RaceOpponentRetiredStatus.failed) {
        await seedOpponents(campaign.id, [JANE])
      }
      await service.prisma.raceOpponentRetiredOutcome.create({
        data: {
          campaignId: campaign.id,
          collectionStatus: status,
          collectionStartedAt: new Date('2026-06-30T10:00:00Z'),
        },
      })
      await service.prisma.agentRun.create({
        data: {
          organizationSlug: SLUG,
          agentName: 'race_opponent_summary',
          status: AgentRunStatus.running,
          createdAt: new Date('2026-06-30T10:05:00Z'),
          manifest: {},
          shapeHash: 'fixture',
          input: { organizationSlug: SLUG },
        },
      })

      const result = await service.client.get(GET_PATH, {
        headers: { [ORG_SLUG_HEADER]: SLUG },
      })

      expect(result.status).toBe(200)
      expect(result.data).toMatchObject({
        collectionStatus: status,
        lastCollectedAt: null,
        opponents: [],
      })
    },
  )

  it.each([
    [AgentRunStatus.queued, AgentRunStatus.completed],
    [AgentRunStatus.running, AgentRunStatus.failed],
  ] as const)(
    'polls a retired collection through its native %s summary until %s',
    async (inFlight, terminal) => {
      const campaign = await seedCampaign({
        slug: SLUG,
        ownerId: service.user.id,
        isPro: true,
      })
      await service.prisma.raceOpponentRetiredOutcome.create({
        data: {
          campaignId: campaign.id,
          collectionStatus: RaceOpponentRetiredStatus.completed,
          collectionStartedAt: new Date('2026-06-30T10:00:00Z'),
        },
      })
      const row = await service.prisma.raceOpponent.create({
        data: {
          campaignId: campaign.id,
          runId: 'previous-collection',
          opponentName: JANE,
          sourceType: BALLOTPEDIA,
          sourceUrl: 'https://ballotpedia.org/Jane_Rival',
          content: { text: 'collected bio' },
          createdAt: new Date('2026-06-30T09:55:00Z'),
        },
      })
      const nativeSummary = {
        organizationSlug: SLUG,
        agentName: 'race_opponent_summary',
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      }
      await service.prisma.agentRun.create({
        data: {
          ...nativeSummary,
          status: AgentRunStatus.running,
          createdAt: new Date('2026-06-30T10:05:00Z'),
        },
      })
      const headers = { [ORG_SLUG_HEADER]: SLUG }
      const preserved = await service.client.get(GET_PATH, { headers })
      expect(preserved.status).toBe(200)
      expect(preserved.data.collectionStatus).toBe('completed')

      await service.prisma.raceOpponent.update({
        where: { id: row.id },
        data: {
          runId: 'retired-collection',
          createdAt: new Date('2026-06-30T10:10:00Z'),
        },
      })
      const older = await service.client.get(GET_PATH, { headers })
      expect(older.status).toBe(200)
      expect(older.data.collectionStatus).toBe('completed')

      const summary = await service.prisma.agentRun.create({
        data: {
          ...nativeSummary,
          status: inFlight,
          createdAt: new Date('2026-06-30T10:15:00Z'),
        },
      })
      const pending = await service.client.get(GET_PATH, { headers })
      expect(pending.status).toBe(200)
      expect(pending.data.collectionStatus).toBe('running')

      await service.prisma.agentRun.update({
        where: { id: summary.id },
        data: { status: terminal },
      })
      const settled = await service.client.get(GET_PATH, { headers })
      expect(settled.status).toBe(200)
      expect(settled.data.collectionStatus).toBe('completed')
    },
  )

  it('uses dispatch order across a retired collection and native retries', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    await service.prisma.raceOpponentRetiredOutcome.create({
      data: {
        campaignId: campaign.id,
        collectionStatus: RaceOpponentRetiredStatus.failed,
        collectionStartedAt: new Date('2026-06-30T10:05:00Z'),
      },
    })
    const nativeCollection = {
      agentName: 'race_opponent_collection',
      organizationSlug: SLUG,
      manifest: {},
      shapeHash: 'fixture',
      input: { organizationSlug: SLUG },
    }
    const older = await service.prisma.agentRun.create({
      data: {
        ...nativeCollection,
        status: AgentRunStatus.queued,
        createdAt: new Date('2026-06-30T10:00:00Z'),
      },
    })
    await service.prisma.agentRun.update({
      where: { id: older.id },
      data: {
        status: AgentRunStatus.completed,
        updatedAt: new Date('2026-06-30T10:10:00Z'),
      },
    })
    const headers = { [ORG_SLUG_HEADER]: SLUG }
    const before = await service.client.get(GET_PATH, { headers })
    expect(before.data.collectionStatus).toBe('failed')

    await service.prisma.agentRun.create({
      data: {
        ...nativeCollection,
        status: AgentRunStatus.queued,
        createdAt: new Date('2026-06-30T10:10:00Z'),
      },
    })
    const after = await service.client.get(GET_PATH, { headers })
    expect(after.data.collectionStatus).toBe('running')
  })

  it.each([
    { status: 'failed', bound: true, hasRoster: false, expected: 'failed' },
    { status: 'failed', bound: false, hasRoster: false, expected: 'idle' },
    {
      status: 'completed',
      bound: true,
      hasRoster: false,
      expected: 'completed',
    },
    { status: 'completed', bound: true, hasRoster: true, expected: 'idle' },
  ] as const)(
    'returns $expected after retired discovery ($status, bound=$bound, roster=$hasRoster)',
    async ({ status, bound, hasRoster, expected }) => {
      const campaign = await seedCampaign({
        slug: SLUG,
        ownerId: service.user.id,
        isPro: true,
      })
      const runId = 'retired-discovery'
      await service.prisma.campaignStrategy.create({
        data: {
          campaignId: campaign.id,
          oppositionRunId: bound ? runId : 'replacement-discovery',
          oppositionPersistedAt: status === 'completed' ? new Date() : null,
        },
      })
      if (hasRoster) await seedOpponents(campaign.id, [JANE])
      await service.prisma.raceOpponentRetiredOutcome.create({
        data: {
          campaignId: campaign.id,
          discoveryStatus: status,
          discoveryRunId: runId,
        },
      })

      const result = await service.client.get(GET_PATH, {
        headers: { [ORG_SLUG_HEADER]: SLUG },
      })

      expect(result.status).toBe(200)
      expect(result.data.collectionStatus).toBe(expected)
    },
  )

  it('a completed collection run wins over an in-flight opposition run', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    const oppRun = await service.prisma.agentRun.create({
      data: {
        agentName: 'opposition_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_collection',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    // Link the in-flight opposition run to this campaign's plan so the discovery
    // branch WOULD report 'discovering' — the collection run must override it.
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: oppRun.id,
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.collectionStatus).toBe('completed')
  })
})

describe('race_opponent_summary dispatch / persist / read', () => {
  const BALLOTPEDIA_URL = 'https://ballotpedia.org/Jane_Rival'
  const WEBSITE_URL = 'https://janerival.com'

  let campaignId: number

  beforeEach(async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    campaignId = campaign.id
  })

  const loadCampaign = () =>
    service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaignId },
      include: { user: true },
    })

  const seedCollectedRow = (
    opts: Partial<{
      opponentName: string
      sourceType: 'ballotpedia' | 'opponent_website'
      sourceUrl: string
      text: string
    }> = {},
  ) =>
    service.prisma.raceOpponent.create({
      data: {
        campaignId,
        runId: 'collect-run',
        opponentName: opts.opponentName ?? JANE,
        sourceType: opts.sourceType ?? 'ballotpedia',
        sourceUrl: opts.sourceUrl ?? BALLOTPEDIA_URL,
        content: { text: opts.text ?? 'collected bio' },
      },
    })

  // v2 rich source: title/publisher (and optional description) ride along
  // with the url so the persist layer can carry them through unfiltered.
  const richSource = (
    url: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    url,
    title: 'Jane Rival - Ballotpedia',
    publisher: 'Ballotpedia',
    ...overrides,
  })

  // The rich source shape a resolvable URL round-trips to: the artifact's
  // title/publisher pass through unfiltered, plus the transitional
  // sourceUrl/sourceType passthrough (ENG-10630) resolved from the collected
  // row's sourceType.
  const expectedSource = (
    url: string,
    sourceType: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    url,
    title: 'Jane Rival - Ballotpedia',
    publisher: 'Ballotpedia',
    sourceUrl: url,
    sourceType,
    ...overrides,
  })

  const summaryArtifact = (
    opponentOverrides: Record<string, unknown> = {},
    envelopeOverrides: Record<string, unknown> = {},
  ) => ({
    generated_at: '2026-06-28T00:00:00.000Z',
    opponents: [
      {
        opponent_name: JANE,
        threat_tier: 'watch_closely',
        overview: {
          text: 'who they are',
          sources: [richSource(BALLOTPEDIA_URL)],
        },
        background: { text: 'career', sources: [richSource(BALLOTPEDIA_URL)] },
        ...opponentOverrides,
      },
    ],
    ...envelopeOverrides,
  })

  const fieldAnalysisArtifact = (overrides: Record<string, unknown> = {}) => ({
    strengths: ['Strong fundraising'],
    weaknesses: ['Low name recognition'],
    opportunities: ['Opponent has no published water position'],
    threats: [],
    sources: [richSource(BALLOTPEDIA_URL)],
    ...overrides,
  })

  it('dispatches a native summary with only valid sources and the race context', async () => {
    await service.prisma.campaign.update({
      where: { id: campaignId },
      data: { details: { raceId: RACE_HASH, city: 'Ashland' } },
    })
    const raceContext = vi
      .spyOn(service.app.get(RaceContextService), 'getRaceContext')
      .mockResolvedValue({
        state: 'OR',
        candidateOffice: 'Council',
        officialOfficeName: 'Ashland City Council',
        officeLevel: 'CITY',
        officeType: null,
        electionCode: null,
        primaryElectionDate: null,
        generalElectionDate: '2026-11-03',
        relevantElectionDate: '2026-05-19',
        numberOfSeats: 1,
        projectedTurnout: null,
        civicsWinNumber: null,
        winNumberEstimate: null,
        winNumberEffective: null,
        contactsNeededEstimate: null,
        candidateCount: 0,
        candidates: [],
      })
    await seedCollectedRow({ sourceUrl: 'ftp://example.com/unsupported' })
    await seedCollectedRow({ opponentName: 'Invalid Only', text: '   ' })
    await seedCollectedRow({
      sourceType: 'ballotpedia',
      sourceUrl: BALLOTPEDIA_URL,
    })
    await seedCollectedRow({
      sourceType: 'opponent_website',
      sourceUrl: WEBSITE_URL,
      text: 'platform',
    })
    const dispatchRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'summary-1' } as never)

    await service.app
      .get(RaceOpponentService)
      .dispatchSummary(await loadCampaign())

    expect(raceContext).toHaveBeenCalledWith(RACE_HASH)
    raceContext.mockRestore()
    expect(dispatchRun).toHaveBeenCalledTimes(1)
    expect(dispatchRun).toHaveBeenCalledWith(
      'race_opponent_summary',
      expect.objectContaining({
        organizationSlug: SLUG,
        raceContext: {
          city: 'Ashland',
          officeName: 'Ashland City Council',
          state: 'OR',
          electionDate: '2026-11-03',
        },
        opponents: [
          {
            opponentName: JANE,
            sources: [
              {
                sourceType: 'ballotpedia',
                sourceUrl: BALLOTPEDIA_URL,
                text: 'collected bio',
              },
              {
                sourceType: 'opponent_website',
                sourceUrl: WEBSITE_URL,
                text: 'platform',
              },
            ],
          },
        ],
      }),
    )
  })

  it('dispatchSummary is a no-op when there are no collected rows', async () => {
    const dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run')

    await service.app
      .get(RaceOpponentService)
      .dispatchSummary(await loadCampaign())

    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('dispatchSummary skips when a summary run is already in flight', async () => {
    await seedCollectedRow()
    await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_summary',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    const dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run')

    await service.app
      .get(RaceOpponentService)
      .dispatchSummary(await loadCampaign())

    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('returns websiteUrl null when the opponent has no collected opponent_website row', async () => {
    await seedCollectedRow({
      sourceType: 'ballotpedia',
      sourceUrl: BALLOTPEDIA_URL,
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    const opponent = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(opponent.websiteUrl).toBeNull()
  })

  it('a campaign with only legacy summary rows still reads successfully and omits the new fields', async () => {
    await seedCollectedRow({ opponentName: JANE })
    await service.prisma.raceOpponentSummary.create({
      data: {
        campaignId,
        runId: 'summary-legacy',
        opponentName: JANE,
        sections: {
          opponentName: JANE,
          overview: {
            text: 'who they are',
            sources: [
              { sourceType: 'ballotpedia', sourceUrl: BALLOTPEDIA_URL },
            ],
          },
          background: null,
          keyPositions: [],
          generatedAt: '2026-06-01T00:00:00.000Z',
          threatTier: 'primary_threat',
          whyTheyMatter: 'The only incumbent in the field.',
        },
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(result.status).toBe(200)
    const opponent = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(opponent.summary).not.toBeNull()
    expect(opponent.summary.threatTier).toBe('primary_threat')
    expect(opponent.summary.whyTheyreRunning).toBeUndefined()
    expect(opponent.summary.issuesThatMatter).toBeUndefined()
    expect(result.data.fieldAnalysis).toBeNull()
  })

  it('read endpoint returns summary null + raw items when no summary row exists', async () => {
    await seedCollectedRow()

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(result.status).toBe(200)
    const opponent = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(opponent.summary).toBeNull()
    // The no-summary fallback still needs the raw items to render (ENG-10622).
    expect(opponent.items).toHaveLength(1)
  })

  it('omits raw items when a structured summary is present (ENG-10622)', async () => {
    await seedCollectedRow()
    await service.prisma.raceOpponentSummary.create({
      data: {
        campaignId,
        runId: 'summary-omits-items',
        opponentName: JANE,
        sections: {
          opponentName: JANE,
          overview: {
            text: 'who they are',
            sources: [
              { sourceType: 'ballotpedia', sourceUrl: BALLOTPEDIA_URL },
            ],
          },
          background: null,
          keyPositions: [],
          generatedAt: '2026-06-28T00:00:00.000Z',
        },
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(result.status).toBe(200)
    const opponent = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(opponent.summary).not.toBeNull()
    // Raw scraped page text is redundant once a summary exists; the response
    // drops it rather than shipping it to the client.
    expect(opponent.items).toBeUndefined()
  })

  it('resolves a summary onto its opponent despite a name casing/whitespace mismatch', async () => {
    // The collected row carries 'Jane Rival'; the summary row (a separate LLM
    // run) stored it as '  jane rival  '. Normalized matching must still pair
    // them so the stored summary surfaces on the read endpoint.
    await seedCollectedRow({ opponentName: JANE })
    await service.prisma.raceOpponentSummary.create({
      data: {
        campaignId,
        runId: 'summary-cased',
        opponentName: `  ${JANE.toLowerCase()}  `,
        sections: {
          opponentName: JANE,
          overview: {
            text: 'who they are',
            sources: [
              { sourceType: 'ballotpedia', sourceUrl: BALLOTPEDIA_URL },
            ],
          },
          background: null,
          keyPositions: [],
          generatedAt: '2026-06-28T00:00:00.000Z',
        },
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(result.status).toBe(200)
    const opponent = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(opponent.summary).not.toBeNull()
    expect(opponent.summary.overview.text).toBe('who they are')
  })

  const seedStaleCard = () =>
    service.prisma.raceOpponentStandoutAction.create({
      data: {
        campaignId,
        order: 0,
        title: 'Stale card',
        body: 'Old body.',
        smsMessage: 'Old sms.',
        issue: 'housing',
        runId: 'actions-stale',
      },
    })

  const seedWebsite = (about: PrismaJson.WebsiteContent['about']) =>
    service.prisma.website.create({
      data: { campaignId, vanityPath: `${SLUG}-site`, content: { about } },
    })

  // A collection link's artifact replaces the campaign's collected rows, so the
  // analysis built from the replaced text is cleared in the same transaction —
  // otherwise GET pairs fresh items with stale structured analysis, forever if
  // the chained summary run fails.
  it('clears stale summaries, field analysis, and stand-out actions when a collection artifact lands', async () => {
    await seedCollectedRow()
    await service.prisma.raceOpponentSummary.create({
      data: {
        campaignId,
        runId: 'summary-stale',
        opponentName: JANE,
        sections: {
          opponentName: JANE,
          overview: null,
          background: null,
          keyPositions: [],
          generatedAt: '2026-06-28T00:00:00.000Z',
        },
      },
    })
    await service.prisma.raceOpponentFieldAnalysis.create({
      data: { campaignId, runId: 'summary-stale', sections: {} },
    })
    await seedStaleCard()
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_collection',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    // Stub the chained dispatch at the engine, not on the service instance: a
    // spy on the instance outlives clearMocks and would neuter every later test
    // that drives dispatchSummary itself.
    vi.spyOn(service.app.get(AgentsService), 'run').mockResolvedValue({
      runId: 'chained-summary',
    })

    await service.app.get(RaceOpponentPersistService).onCollectionArtifact({
      runId: run.id,
      artifact: {
        generated_at: '2026-06-28T00:00:00.000Z',
        items: [
          {
            opponent_name: JANE,
            source_type: 'ballotpedia',
            source_url: BALLOTPEDIA_URL,
            content: { text: 'refreshed bio' },
          },
        ],
      },
    })

    expect(
      await service.prisma.raceOpponentSummary.count({ where: { campaignId } }),
    ).toBe(0)
    expect(
      await service.prisma.raceOpponentFieldAnalysis.count({
        where: { campaignId },
      }),
    ).toBe(0)
    expect(
      await service.prisma.raceOpponentStandoutAction.count({
        where: { campaignId },
      }),
    ).toBe(0)
  })

  // The cards derive from the summaries, so a summary artifact that replaces
  // them clears the cards too; the chained actions run repopulates.
  it('clears stale stand-out actions when a summary artifact lands', async () => {
    await seedCollectedRow()
    await seedStaleCard()
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_summary',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    vi.spyOn(service.app.get(AgentsService), 'run').mockResolvedValue({
      runId: 'chained-actions',
    })

    await service.app.get(RaceOpponentPersistService).onSummaryArtifact({
      runId: run.id,
      artifact: summaryArtifact() as never,
    })

    expect(
      await service.prisma.raceOpponentSummary.count({ where: { campaignId } }),
    ).toBe(1)
    expect(
      await service.prisma.raceOpponentStandoutAction.count({
        where: { campaignId },
      }),
    ).toBe(0)
  })

  it('persists a v2 artifact end to end: rich sources, whyTheyreRunning, issuesThatMatter, field_analysis, and websiteUrl', async () => {
    await seedCollectedRow({
      sourceType: 'ballotpedia',
      sourceUrl: BALLOTPEDIA_URL,
    })
    await seedCollectedRow({
      sourceType: 'opponent_website',
      sourceUrl: WEBSITE_URL,
    })
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_summary',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    vi.spyOn(service.app.get(AgentsService), 'run').mockResolvedValue({
      runId: 'chained-actions',
    })

    // background sourced from the website row to verify per-URL type
    // resolution across both collected source types.
    await service.app.get(RaceOpponentPersistService).onSummaryArtifact({
      runId: run.id,
      artifact: summaryArtifact(
        {
          background: {
            text: 'career',
            sources: [richSource(WEBSITE_URL, { publisher: 'janerival.com' })],
          },
          why_theyre_running: { text: 'to protect the incumbent agenda' },
          issues_that_matter: {
            items: ['Housing'],
            sources: [richSource(BALLOTPEDIA_URL)],
          },
        },
        { field_analysis: fieldAnalysisArtifact() },
      ) as never,
    })

    const storedSummaries = await service.prisma.raceOpponentSummary.findMany({
      where: { campaignId },
    })
    expect(storedSummaries).toHaveLength(1)
    expect(storedSummaries[0]?.opponentName).toBe(JANE)
    expect(storedSummaries[0]?.runId).toBe(run.id)
    const storedAnalysis =
      await service.prisma.raceOpponentFieldAnalysis.findUniqueOrThrow({
        where: { campaignId },
      })
    expect(storedAnalysis.runId).toBe(run.id)

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(result.status).toBe(200)
    const opponent = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(opponent.summary.threatTier).toBe('watch_closely')
    expect(opponent.summary.overview.sources).toEqual([
      expectedSource(BALLOTPEDIA_URL, 'ballotpedia'),
    ])
    expect(opponent.summary.background.sources).toEqual([
      expectedSource(WEBSITE_URL, 'opponent_website', {
        publisher: 'janerival.com',
      }),
    ])
    expect(opponent.summary.whyTheyreRunning).toEqual({
      text: 'to protect the incumbent agenda',
    })
    expect(opponent.summary.issuesThatMatter).toEqual({
      items: ['Housing'],
      sources: [expectedSource(BALLOTPEDIA_URL, 'ballotpedia')],
    })
    // Transitional: the deployed webapp reads keyPositions.length unguarded,
    // so a freshly regenerated summary must still carry the (empty) key until
    // ENG-10635 migrates the UI off it.
    expect(opponent.summary.keyPositions).toEqual([])
    expect(opponent.websiteUrl).toBe(WEBSITE_URL)
    // field_analysis sources use the plain contract shape (no sourceType/
    // sourceUrl passthrough): unlike per-opponent summary sources, no pre-v2 UI
    // ever read field-analysis sources off the wire.
    expect(result.data.fieldAnalysis).toEqual({
      strengths: ['Strong fundraising'],
      weaknesses: ['Low name recognition'],
      opportunities: ['Opponent has no published water position'],
      threats: [],
      sources: [richSource(BALLOTPEDIA_URL)],
      generatedAt: '2026-06-28T00:00:00.000Z',
    })
  })

  it('field-analysis upsert: a second run leaves one row with the latest content', async () => {
    await seedCollectedRow({
      sourceType: 'ballotpedia',
      sourceUrl: BALLOTPEDIA_URL,
    })
    const persist = () => service.app.get(RaceOpponentPersistService)
    vi.spyOn(service.app.get(AgentsService), 'run').mockResolvedValue({
      runId: 'chained-actions',
    })
    const seedSummary = () =>
      service.prisma.agentRun.create({
        data: {
          agentName: 'race_opponent_summary',
          organizationSlug: SLUG,
          status: AgentRunStatus.running,
          manifest: {},
          shapeHash: 'fixture',
          input: { organizationSlug: SLUG },
        },
      })

    const first = await seedSummary()
    await persist().onSummaryArtifact({
      runId: first.id,
      artifact: summaryArtifact(
        {},
        { field_analysis: fieldAnalysisArtifact() },
      ) as never,
    })

    const second = await seedSummary()
    await persist().onSummaryArtifact({
      runId: second.id,
      artifact: summaryArtifact(
        {},
        {
          field_analysis: fieldAnalysisArtifact({
            strengths: ['Updated strength'],
          }),
        },
      ) as never,
    })

    const rows = await service.prisma.raceOpponentFieldAnalysis.findMany({
      where: { campaignId },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.runId).toBe(second.id)
    expect((rows[0]?.sections as { strengths: string[] }).strengths).toEqual([
      'Updated strength',
    ])

    // A later run with field_analysis: null (e.g. the campaign lost its
    // candidate_platform) deletes the existing row rather than leaving the
    // stale SWOT behind.
    const third = await seedSummary()
    await persist().onSummaryArtifact({
      runId: third.id,
      artifact: summaryArtifact({}, { field_analysis: null }) as never,
    })

    expect(
      await service.prisma.raceOpponentFieldAnalysis.findMany({
        where: { campaignId },
      }),
    ).toHaveLength(0)
  })

  it('idempotently replaces summaries on re-run (no dupes)', async () => {
    await seedCollectedRow()
    vi.spyOn(service.app.get(AgentsService), 'run').mockResolvedValue({
      runId: 'chained-actions',
    })
    const persist = () => service.app.get(RaceOpponentPersistService)
    const seedSummary = () =>
      service.prisma.agentRun.create({
        data: {
          agentName: 'race_opponent_summary',
          organizationSlug: SLUG,
          status: AgentRunStatus.running,
          manifest: {},
          shapeHash: 'fixture',
          input: { organizationSlug: SLUG },
        },
      })

    const first = await seedSummary()
    await persist().onSummaryArtifact({
      runId: first.id,
      artifact: summaryArtifact() as never,
    })

    const second = await seedSummary()
    await persist().onSummaryArtifact({
      runId: second.id,
      artifact: summaryArtifact({
        overview: {
          text: 'updated overview',
          sources: [richSource(BALLOTPEDIA_URL)],
        },
      }) as never,
    })

    const stored = await service.prisma.raceOpponentSummary.findMany({
      where: { campaignId },
    })
    expect(stored).toHaveLength(1)
    expect(stored[0]?.runId).toBe(second.id)
  })

  // The agent is given only collected URLs, so one it invents was never
  // fetched and cannot be a real source: it is dropped, not admitted.
  it('drops an uncollected (hallucinated) source URL rather than admitting it', async () => {
    await seedCollectedRow({
      sourceType: 'ballotpedia',
      sourceUrl: BALLOTPEDIA_URL,
    })
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_summary',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    vi.spyOn(service.app.get(AgentsService), 'run').mockResolvedValue({
      runId: 'chained-actions',
    })

    await service.app.get(RaceOpponentPersistService).onSummaryArtifact({
      runId: run.id,
      artifact: summaryArtifact({
        overview: {
          text: 'who they are',
          sources: [
            richSource(BALLOTPEDIA_URL),
            richSource('https://invented.example/fake', {
              title: 'Invented',
              publisher: 'invented.example',
            }),
          ],
        },
        background: null,
      }) as never,
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    const opponent = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(opponent.summary.overview.sources).toEqual([
      expectedSource(BALLOTPEDIA_URL, 'ballotpedia'),
    ])
  })

  it('nulls a descriptive section when every cited source is uncollected', async () => {
    await seedCollectedRow({
      sourceType: 'ballotpedia',
      sourceUrl: BALLOTPEDIA_URL,
    })
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_summary',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    vi.spyOn(service.app.get(AgentsService), 'run').mockResolvedValue({
      runId: 'chained-actions',
    })

    await service.app.get(RaceOpponentPersistService).onSummaryArtifact({
      runId: run.id,
      artifact: summaryArtifact({
        overview: {
          text: 'who they are',
          sources: [
            richSource('https://invented.example/fake', {
              title: 'Invented',
              publisher: 'invented.example',
            }),
          ],
        },
        background: null,
      }) as never,
    })

    expect(
      await service.prisma.agentRun.findUniqueOrThrow({
        where: { id: run.id },
        select: { status: true },
      }),
    ).toEqual({ status: AgentRunStatus.running })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    const opponent = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === JANE,
    )
    expect(opponent.summary.overview).toBeNull()
  })

  it('dispatchSummary includes candidate_platform from Website.content.about', async () => {
    await seedCollectedRow()
    await seedWebsite({
      bio: 'A lifelong resident running for council.',
      issues: [
        { title: 'Water security', description: 'Publish a 50-year plan.' },
        // an issue missing a description is dropped (input requires both)
        { title: 'Roads' },
      ],
    })
    const dispatchRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'summary-cp' } as never)

    await service.app
      .get(RaceOpponentService)
      .dispatchSummary(await loadCampaign())

    expect(dispatchRun).toHaveBeenCalledWith(
      'race_opponent_summary',
      expect.objectContaining({
        candidatePlatform: {
          bio: 'A lifelong resident running for council.',
          issues: [
            { title: 'Water security', description: 'Publish a 50-year plan.' },
          ],
        },
      }),
    )
  })

  it('dispatchSummary omits candidate_platform when no website bio or issues', async () => {
    await seedCollectedRow()
    const dispatchRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'summary-nocp' } as never)

    await service.app
      .get(RaceOpponentService)
      .dispatchSummary(await loadCampaign())

    const input = dispatchRun.mock.calls[0]?.[1] as {
      candidatePlatform?: unknown
    }
    expect(input.candidatePlatform).toBeUndefined()
  })

  const seedTieredSummary = (name: string, threatTier: string | null) =>
    service.prisma.raceOpponentSummary.create({
      data: {
        campaignId,
        runId: `summary-${name}`,
        opponentName: name,
        sections: {
          opponentName: name,
          overview: null,
          background: null,
          keyPositions: [],
          generatedAt: '2026-06-28T00:00:00.000Z',
          ...(threatTier ? { threatTier } : {}),
        },
      },
    })

  it('orders the roster by threat tier and surfaces threatTier per opponent', async () => {
    // Collected rows land in createdAt order Low, Watch, Primary, so a correct
    // response must reorder them Primary -> Watch -> Low purely from the tier.
    await seedCollectedRow({
      opponentName: 'Low Larry',
      sourceUrl: WEBSITE_URL,
    })
    await seedCollectedRow({
      opponentName: 'Watch Wanda',
      sourceUrl: WEBSITE_URL,
    })
    await seedCollectedRow({
      opponentName: 'Primary Pat',
      sourceUrl: WEBSITE_URL,
    })
    await seedTieredSummary('Low Larry', 'low_priority')
    await seedTieredSummary('Watch Wanda', 'watch_closely')
    await seedTieredSummary('Primary Pat', 'primary_threat')

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(result.status).toBe(200)
    expect(
      result.data.opponents.map(
        (o: { opponentName: string }) => o.opponentName,
      ),
    ).toEqual(['Primary Pat', 'Watch Wanda', 'Low Larry'])
    expect(
      result.data.opponents.map((o: { threatTier?: string }) => o.threatTier),
    ).toEqual(['primary_threat', 'watch_closely', 'low_priority'])
  })

  it('sorts an opponent with no analysis last and returns Phase-2 fields only', async () => {
    await seedCollectedRow({
      opponentName: 'Primary Pat',
      sourceUrl: WEBSITE_URL,
    })
    await seedCollectedRow({ opponentName: 'No Analysis Nora' })
    await seedTieredSummary('Primary Pat', 'primary_threat')

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(
      result.data.opponents.map(
        (o: { opponentName: string }) => o.opponentName,
      ),
    ).toEqual(['Primary Pat', 'No Analysis Nora'])
    const nora = result.data.opponents.find(
      (o: { opponentName: string }) => o.opponentName === 'No Analysis Nora',
    )
    expect(nora.threatTier).toBeUndefined()
    expect(nora.summary).toBeNull()
  })

  // ENG-10646: race_opponent_actions chains off a completed summary the same
  // way the summary chains off a completed collection.

  it('dispatchActions omits the flat district params entirely when resolution returns null', async () => {
    await seedTieredSummary(JANE, 'watch_closely')
    // Explicit null (not the real resolver): clearMocks doesn't restore the
    // prototype spy's implementation from the hydration test above.
    vi.spyOn(
      DistrictResolverService.prototype,
      'resolveByOrgSlug',
    ).mockResolvedValue(null)
    const dispatchRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'actions-nodistrict' } as never)

    await service.app
      .get(RaceOpponentService)
      .dispatchActions(await loadCampaign())

    expect(dispatchRun).toHaveBeenCalledTimes(1)
    const input = dispatchRun.mock.calls[0]?.[1]
    expect(input).not.toHaveProperty('state')
    expect(input).not.toHaveProperty('l2DistrictType')
    expect(input).not.toHaveProperty('l2DistrictName')
  })

  it('dispatchActions is a no-op when no summaries are persisted', async () => {
    const dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run')

    await service.app
      .get(RaceOpponentService)
      .dispatchActions(await loadCampaign())

    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('dispatchActions skips when an actions run is already in flight', async () => {
    await seedTieredSummary(JANE, 'watch_closely')
    await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_actions',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })
    const dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run')

    await service.app
      .get(RaceOpponentService)
      .dispatchActions(await loadCampaign())

    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('dispatchActions bounds oversized summary text producer-side', async () => {
    await service.prisma.raceOpponentSummary.create({
      data: {
        campaignId,
        runId: 'summary-long',
        opponentName: JANE,
        sections: {
          opponentName: JANE,
          overview: {
            text: 'x'.repeat(4100),
            sources: [
              { sourceType: 'ballotpedia', sourceUrl: BALLOTPEDIA_URL },
            ],
          },
          background: null,
          keyPositions: [],
          generatedAt: '2026-06-28T00:00:00.000Z',
          threatTier: 'watch_closely',
        },
      },
    })
    const dispatchRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'actions-capped' } as never)

    await service.app
      .get(RaceOpponentService)
      .dispatchActions(await loadCampaign())

    const input = dispatchRun.mock.calls[0]?.[1] as {
      opponents: { overviewText: string | null }[]
    }
    expect(input.opponents[0]?.overviewText).toBe('x'.repeat(4000))
  })

  it("GET collectionStatus stays 'completed' while an actions run is RUNNING", async () => {
    await seedCollectedRow()
    await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_collection',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: new Date('2026-07-01T10:00:00.000Z'),
      },
    })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_summary',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: new Date('2026-07-01T10:05:00.000Z'),
      },
    })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_actions',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: new Date('2026-07-01T10:10:00.000Z'),
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.collectionStatus).toBe('completed')
  })

  it("GET collectionStatus stays 'completed' when an actions run FAILED", async () => {
    await seedCollectedRow()
    await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_collection',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: new Date('2026-07-01T10:00:00.000Z'),
      },
    })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_summary',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: new Date('2026-07-01T10:05:00.000Z'),
      },
    })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'race_opponent_actions',
        organizationSlug: SLUG,
        status: AgentRunStatus.failed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: new Date('2026-07-01T10:10:00.000Z'),
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.collectionStatus).toBe('completed')
  })
})

// ENG-10647: the actions artifact persists into race_opponent_standout_action
// and GET serves the cards back through the contract.
describe('GET race-opponent standout actions', () => {
  it('returns valid cards in artifact order without internal fields', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    const firstCard = {
      title: 'First card',
      body: 'Talk about how road repairs are funded.',
      smsMessage: 'What road repairs would you prioritize?',
      opponentName: JANE,
      issue: 'roads',
    }
    const lastCard = { ...firstCard, title: 'Last card', opponentName: null }
    const internal = { campaignId: campaign.id, runId: 'actions-native' }
    await service.prisma.raceOpponentStandoutAction.createMany({
      data: [
        { ...internal, ...lastCard, order: 2 },
        { ...internal, ...firstCard, title: 'z'.repeat(120), order: 1 },
        {
          ...internal,
          ...firstCard,
          order: 0,
          hsColumn: 'hs_infrastructure_support',
          positionPhrase: 'more infrastructure funding',
          positionDir: 'high',
          haystaqTotalActive: 12000,
          haystaqCountGe50: 6400,
          haystaqPctGe50: 53.3,
          haystaqCountGe70: 3100,
          haystaqPctGe70: 25.8,
        },
      ],
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.standoutActions).toEqual([firstCard, lastCard])
  })
})
