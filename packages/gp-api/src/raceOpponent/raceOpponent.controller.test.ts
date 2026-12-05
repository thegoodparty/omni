import { AgentsService } from '@/agents/agents.service'
import { useTestService } from '@/test-service'
import { RaceOpponentPersistService } from '@/raceOpponent/services/raceOpponentPersist.service'
import { RaceOpponentService } from '@/raceOpponent/services/raceOpponent.service'
import { StrategicLandscapeParamsService } from '@/campaignStrategy/services/strategicLandscapeParams.service'
import { DistrictResolverService } from '@/chats/briefing-chats/services/districtResolver.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import {
  AgentRunStatus,
  ExperimentRun,
  ExperimentRunStatus,
} from '@/generated/prisma'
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
      expect.objectContaining({
        type: 'race_opponent_collection',
        organizationSlug: SLUG,
        params: expect.objectContaining({
          opponents: [{ full_name: JANE }, { full_name: 'John Foe' }],
        }),
      }),
    )
    // Plan already has opponents — no discovery run.
    expect(dispatchRun).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'opposition_research' }),
    )
  })

  it('reuses an in-flight run instead of dispatching a duplicate', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    await seedOpponents(campaign.id, [JANE])
    await service.prisma.experimentRun.create({
      data: {
        runId: 'run-inflight',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_collection',
        status: ExperimentRunStatus.QUEUED,
      },
    })
    const dispatchRun = vi.spyOn(
      service.app.get(AgentsService),
      'dispatchRun',
    )

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: 'run-inflight', status: 'running' })
    expect(dispatchRun).not.toHaveBeenCalled()
  })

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
      expect.objectContaining({ type: 'opposition_research' }),
    )
    // No names yet — collection is deferred until discovery completes and the
    // page re-fires collect.
    expect(dispatchRun).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'race_opponent_collection' }),
    )
  })

  it('reuses an in-flight opposition_research run instead of dispatching a duplicate', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
      raceId: RACE_HASH,
    })
    await service.prisma.experimentRun.create({
      data: {
        runId: 'opp-inflight',
        organizationSlug: SLUG,
        experimentType: 'opposition_research',
        status: ExperimentRunStatus.RUNNING,
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: 'opp-inflight',
      },
    })
    stubDiscoveryDispatch()
    const dispatchRun = vi.spyOn(
      service.app.get(AgentsService),
      'dispatchRun',
    )

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({
      runId: 'opp-inflight',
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
    const dispatchRun = vi.spyOn(
      service.app.get(AgentsService),
      'dispatchRun',
    )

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
    const dispatchRun = vi.spyOn(
      service.app.get(AgentsService),
      'dispatchRun',
    )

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
      expect.objectContaining({ type: 'race_opponent_collection' }),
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

  // Discovery is opposition_research, so once the switch sends it to gp-api's
  // agents its run is an AgentRun. A status reader left on the PMF Engine's
  // table finds no run and settles the page to idle mid-run, so the page stops
  // polling and never auto-fires collection.
  it('reads a gp-api discovery run from AgentRun, not the PMF table', async () => {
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
    const dispatchRun = vi.spyOn(
      service.app.get(AgentsService),
      'dispatchRun',
    )

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: run.id, status: 'discovering' })
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  // A superseded gp-api run can never land: supersede starts a successor under a
  // new run id that nothing points the plan at. Reading it as 'discovering' left
  // the page polling forever, because it only re-fires collect on a
  // discovering->idle transition.
  it('settles to idle when the discovery run was superseded', async () => {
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
        oppositionRunId: run.id,
      },
    })
    stubDiscoveryDispatch()

    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data.status).toBe('idle')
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
    await service.prisma.experimentRun.createMany({
      data: [
        {
          runId: 'run-done',
          organizationSlug: SLUG,
          experimentType: 'race_opponent_collection',
          status: ExperimentRunStatus.COMPLETED,
          createdAt: new Date('2026-06-30T10:00:00.000Z'),
        },
        {
          runId: 'summary-done',
          organizationSlug: SLUG,
          experimentType: 'race_opponent_summary',
          status: ExperimentRunStatus.COMPLETED,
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
    await service.prisma.experimentRun.create({
      data: {
        runId: 'opp-running',
        organizationSlug: SLUG,
        experimentType: 'opposition_research',
        status: ExperimentRunStatus.RUNNING,
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: 'opp-running',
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
    await service.prisma.experimentRun.create({
      data: {
        runId: 'opp-unlinked',
        organizationSlug: SLUG,
        experimentType: 'opposition_research',
        status: ExperimentRunStatus.RUNNING,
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
    await service.prisma.experimentRun.create({
      data: {
        runId: 'opp-failed',
        organizationSlug: SLUG,
        experimentType: 'opposition_research',
        status: ExperimentRunStatus.FAILED,
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: 'opp-failed',
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.collectionStatus).toBe('failed')
  })

  it('a completed collection run wins over an in-flight opposition run', async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    await service.prisma.experimentRun.createMany({
      data: [
        {
          runId: 'opp-running-2',
          organizationSlug: SLUG,
          experimentType: 'opposition_research',
          status: ExperimentRunStatus.RUNNING,
        },
        {
          runId: 'collection-done',
          organizationSlug: SLUG,
          experimentType: 'race_opponent_collection',
          status: ExperimentRunStatus.COMPLETED,
        },
      ],
    })
    // Link the in-flight opposition run to this campaign's plan so the discovery
    // branch WOULD report 'discovering' — the collection run must override it.
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        raceId: RACE_HASH,
        oppositionRunId: 'opp-running-2',
      },
    })

    const result = await service.client.get(GET_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.collectionStatus).toBe('completed')
  })
})

describe('RaceOpponentPersistService.onExperimentRunCompleted', () => {
  let campaignId: number

  beforeEach(async () => {
    const campaign = await seedCampaign({
      slug: SLUG,
      ownerId: service.user.id,
      isPro: true,
    })
    campaignId = campaign.id
  })

  const seedRun = (runId: string) =>
    service.prisma.experimentRun.create({
      data: {
        runId,
        organizationSlug: SLUG,
        experimentType: 'race_opponent_collection',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'bucket',
        artifactKey: `${runId}.json`,
      },
    })

  const stubArtifact = (items: unknown[]) =>
    vi
      .spyOn(service.app.get(S3Service), 'getFile')
      .mockResolvedValue(JSON.stringify({ items }))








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

  const seedSummaryRun = (runId: string) =>
    service.prisma.experimentRun.create({
      data: {
        runId,
        organizationSlug: SLUG,
        experimentType: 'race_opponent_summary',
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'bucket',
        artifactKey: `${runId}.json`,
      },
    })

  const stubSummaryArtifact = (artifact: unknown) =>
    vi
      .spyOn(service.app.get(S3Service), 'getFile')
      .mockResolvedValue(JSON.stringify(artifact))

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

  it('dispatchSummary builds the grouped per-source input from collected rows', async () => {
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

    expect(dispatchRun).toHaveBeenCalledTimes(1)
    expect(dispatchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'race_opponent_summary',
        organizationSlug: SLUG,
        params: expect.objectContaining({
          opponents: [
            {
              opponent_name: JANE,
              sources: [
                {
                  source_type: 'ballotpedia',
                  source_url: BALLOTPEDIA_URL,
                  text: 'collected bio',
                },
                {
                  source_type: 'opponent_website',
                  source_url: WEBSITE_URL,
                  text: 'platform',
                },
              ],
            },
          ],
        }),
      }),
    )
  })

  it('dispatchSummary is a no-op when there are no collected rows', async () => {
    const dispatchRun = vi.spyOn(
      service.app.get(AgentsService),
      'dispatchRun',
    )

    await service.app
      .get(RaceOpponentService)
      .dispatchSummary(await loadCampaign())

    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('dispatchSummary skips when a summary run is already in flight', async () => {
    await seedCollectedRow()
    await service.prisma.experimentRun.create({
      data: {
        runId: 'summary-inflight',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_summary',
        status: ExperimentRunStatus.RUNNING,
      },
    })
    const dispatchRun = vi.spyOn(
      service.app.get(AgentsService),
      'dispatchRun',
    )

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
      expect.objectContaining({
        params: expect.objectContaining({
          candidate_platform: {
            bio: 'A lifelong resident running for council.',
            issues: [
              {
                title: 'Water security',
                description: 'Publish a 50-year plan.',
              },
            ],
          },
        }),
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

    const params = dispatchRun.mock.calls[0]?.[0].params as {
      candidate_platform?: unknown
    }
    expect(params.candidate_platform).toBeUndefined()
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
    const params = dispatchRun.mock.calls[0]?.[0].params
    expect(params).not.toHaveProperty('state')
    expect(params).not.toHaveProperty('l2_district_type')
    expect(params).not.toHaveProperty('l2_district_name')
  })

  it('dispatchActions is a no-op when no summaries are persisted', async () => {
    const dispatchRun = vi.spyOn(
      service.app.get(AgentsService),
      'dispatchRun',
    )

    await service.app
      .get(RaceOpponentService)
      .dispatchActions(await loadCampaign())

    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('dispatchActions skips when an actions run is already in flight', async () => {
    await seedTieredSummary(JANE, 'watch_closely')
    await service.prisma.experimentRun.create({
      data: {
        runId: 'actions-inflight',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_actions',
        status: ExperimentRunStatus.RUNNING,
      },
    })
    const dispatchRun = vi.spyOn(
      service.app.get(AgentsService),
      'dispatchRun',
    )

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

    const params = dispatchRun.mock.calls[0]?.[0].params as {
      opponents: { overview_text: string | null }[]
    }
    expect(params.opponents[0]?.overview_text).toBe('x'.repeat(4000))
  })

  it("GET collectionStatus stays 'completed' while an actions run is RUNNING", async () => {
    await seedCollectedRow()
    await service.prisma.experimentRun.create({
      data: {
        runId: 'collect-cycle',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_collection',
        status: ExperimentRunStatus.COMPLETED,
        createdAt: new Date('2026-07-01T10:00:00.000Z'),
      },
    })
    await service.prisma.experimentRun.create({
      data: {
        runId: 'summary-cycle',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_summary',
        status: ExperimentRunStatus.COMPLETED,
        createdAt: new Date('2026-07-01T10:05:00.000Z'),
      },
    })
    await service.prisma.experimentRun.create({
      data: {
        runId: 'actions-running',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_actions',
        status: ExperimentRunStatus.RUNNING,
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
    await service.prisma.experimentRun.create({
      data: {
        runId: 'collect-cycle-2',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_collection',
        status: ExperimentRunStatus.COMPLETED,
        createdAt: new Date('2026-07-01T10:00:00.000Z'),
      },
    })
    await service.prisma.experimentRun.create({
      data: {
        runId: 'summary-cycle-2',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_summary',
        status: ExperimentRunStatus.COMPLETED,
        createdAt: new Date('2026-07-01T10:05:00.000Z'),
      },
    })
    await service.prisma.experimentRun.create({
      data: {
        runId: 'actions-failed-status',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_actions',
        status: ExperimentRunStatus.FAILED,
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
