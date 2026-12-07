import { afterEach, describe, expect, it, vi } from 'vitest'
import { addMilliseconds, subDays, subMinutes } from 'date-fns'
import {
  AgentRunStatus,
  CampaignStrategy,
  ExperimentRunStatus,
  type Prisma,
} from '@/generated/prisma'
import { CampaignStoryStateService } from '@/campaignStory/services/campaignStoryState.service'
import { AgentsService } from '@/agents/agents.service'
import { backfillCampaignOpposition } from '../deploy/campaignOppositionBackfill'
import { RaceContextService } from './raceContext.service'
import { StrategicLandscapeParamsService } from './strategicLandscapeParams.service'
import { HttpStatus } from '@nestjs/common'
import { AnalyticsService } from '@/analytics/analytics.service'
import { useTestService } from '@/test-service'
import { CampaignStrategyService } from './campaignStrategy.service'

const service = useTestService()

const SLUG = 'opposition-persist'
const RACE_ID = 'br-persist'

const spies: { mockRestore: () => void }[] = []
const stub = <T extends { mockRestore: () => void }>(spy: T): T => {
  spies.push(spy)
  return spy
}

const RIVAL = {
  full_name: 'Marlowe Quennell',
  party_affiliation: 'Nonpartisan',
  incumbent: true,
}

const seedCampaign = async (slug = SLUG) => {
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      organizationSlug: slug,
      userId: service.user.id,
      slug,
      details: { raceId: RACE_ID },
    },
  })
}

const seedPlan = (
  campaignId: number,
  overrides: Omit<
    Prisma.CampaignStrategyUncheckedCreateInput,
    'campaignId'
  > = {},
): Promise<CampaignStrategy> =>
  service.prisma.campaignStrategy.create({
    data: { campaignId, raceId: RACE_ID, ...overrides },
  })

const planOf = (campaignId: number) =>
  service.prisma.campaignStrategy.findFirstOrThrow({ where: { campaignId } })

const postPlan = () =>
  service.client.post(
    '/v1/campaignStrategy/mine/strategic-landscape',
    {},
    { headers: { 'x-organization-slug': SLUG } },
  )

const setupGrowingRoster = () => {
  const campaignStrategy = service.app.get(
    CampaignStrategyService,
  ) as unknown as { raceContext: RaceContextService }
  stub(
    vi.spyOn(campaignStrategy.raceContext, 'getStrategyContext'),
  ).mockResolvedValue({ candidate_count: 3 } as never)
  return stub(
    vi.spyOn(service.app.get(StrategicLandscapeParamsService), 'build'),
  ).mockResolvedValue({
    race_id: RACE_ID,
    user_email: 'candidate@example.com',
    user_full_name: 'Test Candidate',
    campaign_strategy_context: {
      candidate_count: 3,
      candidate_office: 'Council',
      candidates: [],
    },
  } as never)
}

afterEach(() => {
  spies.splice(0).forEach((spy) => spy.mockRestore())
  vi.unstubAllEnvs()
})

const completionEventOf = (
  track: { mock: { calls: unknown[][] } },
  event: string,
) =>
  track.mock.calls.find((call) => call[1] === event)?.[2] as
    | { generationEngine: string }
    | undefined

// onArtifact runs before a gp-api run is stamped finished and can run again
// after a crash. The persister writes the rows and sets the section's marker in
// one transaction, so a set marker means the rows are already there — but the
// tracker bootstrap comes after it, so the marker must not skip the bootstrap.
describe('CampaignStrategyService.onOppositionResearchArtifact', () => {
  it('still bootstraps the tracker on a retry whose rows are already persisted', async () => {
    const campaign = await seedCampaign()
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: 'a-run-whose-rows-are-in',
      oppositionPersistedAt: new Date(),
      opportunitiesPersistedAt: new Date(),
    })

    await service.app
      .get(CampaignStrategyService)
      .onOppositionResearchArtifact({
        runId: 'a-run-whose-rows-are-in',
        raceId: RACE_ID,
        candidateCount: 2,
        artifact: { opponents: [RIVAL] },
      })

    // Nothing rewritten: the marker says the rows are already in.
    expect(
      await service.prisma.campaignStrategyOpponent.count({
        where: { campaignStrategyId: plan.id },
      }),
    ).toBe(0)
    expect((await planOf(campaign.id)).trackerBootstrapped).toBe(true)
  })

  it('persists the section when no rows have landed yet', async () => {
    const campaign = await seedCampaign()
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: 'a-fresh-run',
      opportunitiesPersistedAt: new Date(),
    })

    await service.app
      .get(CampaignStrategyService)
      .onOppositionResearchArtifact({
        runId: 'a-fresh-run',
        raceId: RACE_ID,
        candidateCount: 2,
        artifact: { opponents: [RIVAL] },
      })

    expect(
      await service.prisma.campaignStrategyOpponent.findMany({
        where: { campaignStrategyId: plan.id },
      }),
    ).toEqual([
      expect.objectContaining({ fullName: RIVAL.full_name, incumbent: true }),
    ])
    const read = await planOf(campaign.id)
    expect(read.oppositionPersistedAt).not.toBeNull()
    expect(read.trackerBootstrapped).toBe(true)
  })

  it('refreshes a backfilled legacy roster without deleting manual additions', async () => {
    const brokenCampaign = await seedCampaign('broken-opposition-artifact')
    const campaign = await seedCampaign()
    const persistTime = subDays(new Date(), 1)
    const broken = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: brokenCampaign.organizationSlug,
        experimentType: 'opposition_research',
        status: ExperimentRunStatus.COMPLETED,
        params: { campaign_strategy_context: { candidate_count: 1 } },
        artifactBucket: 'pmf-bucket',
        artifactKey: 'unreadable.json',
      },
    })
    await seedPlan(brokenCampaign.id, {
      oppositionRunId: broken.runId,
      oppositionPersistedAt: persistTime,
    })
    const legacy = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: SLUG,
        experimentType: 'opposition_research',
        status: ExperimentRunStatus.COMPLETED,
        params: { campaign_strategy_context: { candidate_count: 1 } },
        artifactBucket: 'pmf-bucket',
        artifactKey: 'opposition.json',
      },
    })
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: legacy.runId,
      oppositionAttempts: 1,
      oppositionPersistedAt: persistTime,
      opportunitiesPersistedAt: persistTime,
      trackerBootstrapped: true,
    })
    const rival = {
      campaignStrategyId: plan.id,
      fullName: RIVAL.full_name,
      partyAffiliation: RIVAL.party_affiliation,
      incumbent: RIVAL.incumbent,
    }
    const generated = await service.prisma.campaignStrategyOpponent.create({
      data: { ...rival, createdAt: persistTime },
    })
    const addedLater = await service.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      return tx.campaignStrategyOpponent.create({
        data: { ...rival, createdAt: new Date(), generated: false },
      })
    })
    const withHint = await service.prisma.campaignStrategyOpponent.create({
      data: {
        ...rival,
        createdAt: persistTime,
        ballotpediaUrl: 'https://ballotpedia.org/Candidate',
        generated: false,
      },
    })
    const manual = await service.prisma.campaignStrategyOpponent.create({
      data: {
        campaignStrategyId: plan.id,
        fullName: 'Typed In',
        partyAffiliation: 'Unknown',
        generated: false,
        websiteUrl: 'candidate.example.com',
      },
    })
    const ambiguous = await service.prisma.campaignStrategyOpponent.create({
      data: {
        campaignStrategyId: plan.id,
        fullName: 'Manual defaults',
        partyAffiliation: 'Unknown',
        generated: false,
        createdAt: persistTime,
      },
    })
    const read = async (_bucket: string, key: string) => {
      if (key === 'unreadable.json') throw new Error('S3 is unavailable')
      return JSON.stringify({
        opponents: [
          RIVAL,
          {
            full_name: ambiguous.fullName,
            party_affiliation: 'Unknown',
            incumbent: null,
          },
        ],
      })
    }
    await expect(
      backfillCampaignOpposition(service.prisma, read, true),
    ).rejects.toThrow('S3 is unavailable')
    await backfillCampaignOpposition(service.prisma, read, false)
    expect(
      (await planOf(brokenCampaign.id)).oppositionCandidateCount,
    ).toBeNull()
    expect((await planOf(campaign.id)).oppositionCandidateCount).toBe(1)
    expect(
      await service.prisma.campaignStrategyOpponent.findUnique({
        where: { id: generated.id },
      }),
    ).toMatchObject({ generated: true })
    await service.prisma.experimentRun.delete({
      where: { runId: legacy.runId },
    })
    setupGrowingRoster()
    const dispatched = stub(vi.spyOn(service.app.get(AgentsService), 'run'))

    const response = await postPlan()
    expect(response.status).toBe(HttpStatus.ACCEPTED)
    expect(dispatched).toHaveBeenCalledOnce()
    expect(dispatched).toHaveBeenCalledWith(
      'opposition_research',
      expect.anything(),
      expect.objectContaining({ tx: expect.anything() }),
    )
    const refreshed = await planOf(campaign.id)
    expect(refreshed.opportunitiesPersistedAt).toEqual(
      plan.opportunitiesPersistedAt,
    )
    expect(refreshed.oppositionRegenerationClaimedAt).toBeNull()
    const runId = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: SLUG, agentName: 'opposition_research' },
      select: { id: true },
    })
    expect(refreshed.oppositionRunId).toBe(runId.id)
    await service.app
      .get(CampaignStrategyService)
      .onOppositionResearchArtifact({
        runId: runId.id,
        raceId: RACE_ID,
        candidateCount: 3,
        artifact: {
          opponents: [
            { ...RIVAL, full_name: ' typed in ' },
            { ...RIVAL, full_name: 'New filer' },
          ],
        },
      })
    const opponents = await service.prisma.campaignStrategyOpponent.findMany({
      where: { campaignStrategyId: plan.id },
    })
    expect(opponents).toHaveLength(5)
    expect(opponents).toEqual(
      expect.arrayContaining([
        ...[manual, addedLater, withHint, ambiguous].map(({ id }) =>
          expect.objectContaining({ id, generated: false }),
        ),
        expect.objectContaining({ fullName: 'New filer', generated: true }),
      ]),
    )
    expect(await planOf(campaign.id)).toMatchObject({
      oppositionCandidateCount: 3,
      oppositionRegenerationClaimedAt: null,
    })
  })

  it.each(['legacy', 'native'] as const)(
    'queues one roster refresh under parallel polls and keeps recent %s tracker coverage',
    async (source) => {
      const campaign = await seedCampaign()
      const now = new Date()
      const persistedAt = subDays(now, 1)
      if (source === 'legacy') {
        await service.prisma.campaign.update({
          where: { id: campaign.id },
          data: { legacyTrackerRunCreatedAt: persistedAt },
        })
      } else {
        await service.prisma.agentRun.create({
          data: {
            organizationSlug: SLUG,
            agentName: 'campaign_tracker_tasks',
            status: AgentRunStatus.completed,
            createdAt: persistedAt,
            input: {},
            manifest: {},
            shapeHash: 'tracker-fixture',
          },
        })
      }
      const oldRun = await service.prisma.agentRun.create({
        data: {
          organizationSlug: SLUG,
          agentName: 'opposition_research',
          status: AgentRunStatus.completed,
          createdAt: persistedAt,
          input: { campaignStrategyContext: { candidateCount: 1 } },
          artifact: { opponents: [RIVAL] },
          manifest: {},
          shapeHash: 'rollover-fixture',
        },
      })
      const plan = await seedPlan(campaign.id, {
        oppositionRunId: oldRun.id,
        oppositionPersistedAt: persistedAt,
        // The old writer left the previous result's count and attestation in place.
        oppositionCandidateCount: 4,
        oppositionProvenancePersistedAt: subDays(persistedAt, 1),
        opportunitiesPersistedAt: persistedAt,
        oppositionAttempts: 2,
      })
      await service.prisma.campaignStrategyOpponent.create({
        data: {
          campaignStrategyId: plan.id,
          createdAt: persistedAt,
          fullName: RIVAL.full_name,
          partyAffiliation: RIVAL.party_affiliation,
          incumbent: RIVAL.incumbent,
        },
      })
      const params = setupGrowingRoster()
      const build = params.getMockImplementation()!
      const atBuild = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      params.mockImplementationOnce(async (...args) => {
        atBuild.resolve()
        await release.promise
        return build(...args)
      })

      const first = postPlan()
      try {
        await Promise.race([atBuild.promise, first])
        expect(await planOf(campaign.id)).toMatchObject({
          oppositionRegenerationClaimedAt: expect.any(Date),
          oppositionCandidateCount: 1,
          oppositionRunId: null,
        })
        const second = await postPlan()
        expect(second.status).toBe(HttpStatus.ACCEPTED)
        expect(second.data).toEqual({ status: 'generating' })
        expect(params).toHaveBeenCalledOnce()
      } finally {
        release.resolve()
        expect((await first).status).toBe(HttpStatus.ACCEPTED)
      }

      const refreshes = await service.prisma.agentRun.findMany({
        where: {
          organizationSlug: SLUG,
          agentName: 'opposition_research',
          id: { not: oldRun.id },
        },
      })
      expect(refreshes).toHaveLength(1)
      const refreshed = await planOf(campaign.id)
      expect(refreshed).toMatchObject({
        oppositionRunId: refreshes[0]?.id,
        oppositionAttempts: 2,
        opportunitiesPersistedAt: persistedAt,
      })
      expect(
        await service.prisma.campaignStrategyOpponent.count({
          where: { campaignStrategyId: plan.id },
        }),
      ).toBe(0)

      await service.app
        .get(CampaignStrategyService)
        .onOppositionResearchArtifact({
          runId: refreshed.oppositionRunId!,
          raceId: RACE_ID,
          candidateCount: 3,
          artifact: { opponents: [RIVAL] },
        })
      const polls = await Promise.all([postPlan(), postPlan()])
      expect(polls.map(({ data }) => data.status)).toEqual(['ready', 'ready'])
      expect((await planOf(campaign.id)).trackerBootstrapped).toBe(false)
      expect(
        await service.prisma.agentRun.count({
          where: {
            organizationSlug: SLUG,
            agentName: 'campaign_tracker_tasks',
          },
        }),
      ).toBe(source === 'legacy' ? 0 : 1)
    },
  )

  it('binds opposition despite manual entry during the claim', async () => {
    const campaign = await seedCampaign()
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { isPro: true },
    })
    const plan = await seedPlan(campaign.id, {
      opportunitiesPersistedAt: new Date(),
    })
    setupGrowingRoster()
    stub(
      vi.spyOn(service.app.get(RaceContextService), 'getRaceContext'),
    ).mockRejectedValueOnce(new Error('race context unavailable'))

    type DispatchClaimed = CampaignStrategyService['dispatchClaimedOpposition']
    const strategy = service.app.get<{
      dispatchClaimedOpposition: DispatchClaimed
    }>(CampaignStrategyService)
    const bindRun = strategy.dispatchClaimedOpposition.bind(strategy)
    const claimed = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const dispatch = stub(vi.spyOn(strategy, 'dispatchClaimedOpposition'))
    dispatch.mockImplementationOnce(async (...args) => {
      claimed.resolve()
      await resume.promise
      return bindRun(...args)
    })

    const pending = postPlan()
    try {
      await Promise.race([claimed.promise, pending])
      expect(await planOf(campaign.id)).toMatchObject({
        oppositionRegenerationClaimedAt: expect.any(Date),
        oppositionRunId: null,
        oppositionPersistedAt: null,
        oppositionCandidateCount: null,
      })
      const manual = await service.client.post(
        '/v1/campaigns/mine/race-opponent/opponents/manual',
        { opponents: [{ name: RIVAL.full_name }] },
        { headers: { 'x-organization-slug': SLUG } },
      )
      expect(manual.status).toBe(HttpStatus.CREATED)
      expect(await planOf(campaign.id)).toMatchObject({
        oppositionPersistedAt: null,
      })
    } finally {
      resume.resolve()
      expect((await pending).status).toBe(HttpStatus.ACCEPTED)
    }

    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: SLUG, agentName: 'opposition_research' },
    })
    expect(await planOf(campaign.id)).toMatchObject({
      oppositionRunId: run.id,
      oppositionRegenerationClaimedAt: null,
      oppositionPersistedAt: null,
    })
    expect(
      await service.prisma.campaignStrategyOpponent.findMany({
        where: { campaignStrategyId: plan.id },
      }),
    ).toMatchObject([{ fullName: RIVAL.full_name, generated: false }])
  })

  it('reclaims an expired roster lease and releases it if dispatch fails', async () => {
    const campaign = await seedCampaign()
    await seedPlan(campaign.id, {
      oppositionCandidateCount: 1,
      oppositionRegenerationClaimedAt: subMinutes(new Date(), 6),
      opportunitiesPersistedAt: new Date(),
    })
    setupGrowingRoster()
    stub(vi.spyOn(service.app.get(AgentsService), 'run')).mockRejectedValueOnce(
      new Error('queue unavailable'),
    )

    expect((await postPlan()).data).toEqual({
      status: 'failed',
      reason: 'queue_failed',
    })
    expect(await planOf(campaign.id)).toMatchObject({
      oppositionRunId: null,
      oppositionRegenerationClaimedAt: null,
    })
    expect((await postPlan()).status).toBe(HttpStatus.ACCEPTED)
    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: SLUG, agentName: 'opposition_research' },
      }),
    ).toBe(1)
  })

  it('repairs old native provenance before a story reset and retains unattributed rows', async () => {
    const campaign = await seedCampaign()
    const persistedAt = subDays(new Date(), 1)
    const ambiguousName = 'Duplicate legacy match'
    const native = await service.prisma.agentRun.create({
      data: {
        organizationSlug: SLUG,
        agentName: 'opposition_research',
        status: AgentRunStatus.completed,
        input: { campaignStrategyContext: { candidateCount: 1 } },
        artifact: {
          opponents: [RIVAL, { ...RIVAL, full_name: ambiguousName }],
        },
        manifest: {},
        shapeHash: 'rollover-fixture',
      },
    })
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: native.id,
      oppositionPersistedAt: persistedAt,
      opportunitiesPersistedAt: persistedAt,
    })
    const rival = {
      campaignStrategyId: plan.id,
      fullName: RIVAL.full_name,
      partyAffiliation: RIVAL.party_affiliation,
      incumbent: RIVAL.incumbent,
      createdAt: persistedAt,
      generated: false,
    }
    const manual = await service.prisma.campaignStrategyOpponent.create({
      data: { ...rival, websiteUrl: 'https://candidate.example.com' },
    })
    const legacy = await service.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      await tx.campaignStrategyOpponent.createMany({
        data: [
          rival,
          ...Array.from({ length: 2 }, () => ({
            ...rival,
            fullName: ambiguousName,
          })),
        ],
      })
      return tx.campaignStrategyOpponent.create({
        data: { ...rival, fullName: 'Unattributed legacy row' },
      })
    })
    setupGrowingRoster()
    stub(
      vi.spyOn(service.app.get(CampaignStoryStateService), 'read'),
    ).mockResolvedValue({
      why: 'Better housing',
      background: 'Community organizer',
      positions: [],
      complete: true,
      missing: [],
    })
    stub(vi.spyOn(service.app.get(AgentsService), 'run'))
      .mockResolvedValueOnce({ runId: 'story-opp-run' })
      .mockResolvedValueOnce({ runId: 'story-oc-run' })

    expect((await postPlan()).status).toBe(HttpStatus.ACCEPTED)
    const remaining = await service.prisma.campaignStrategyOpponent.findMany({
      where: { campaignStrategyId: plan.id },
    })
    expect(remaining).toHaveLength(4)
    expect(remaining).toEqual(expect.arrayContaining([manual, legacy]))
    expect(
      remaining.filter(({ fullName }) => fullName === ambiguousName),
    ).toHaveLength(2)
  })

  // The mirror of the PMF Engine case: gp-api's agent wrote this section, so its
  // completion is gp-api's even if the switch flips off before the event fires.
  it('labels the completion gp-api even with the switch already off', async () => {
    const campaign = await seedCampaign()
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: 'a-gp-api-run',
      opportunitiesPersistedAt: new Date(),
    })
    const track = stub(
      vi.spyOn(service.app.get(AnalyticsService), 'track'),
    ).mockResolvedValue({} as never)

    await service.app
      .get(CampaignStrategyService)
      .onOppositionResearchArtifact({
        runId: 'a-gp-api-run',
        raceId: RACE_ID,
        candidateCount: 2,
        artifact: { opponents: [RIVAL] },
      })

    expect(
      completionEventOf(
        track,
        'Campaign Plan V2 - Opposition Research Generation Completed',
      ),
    ).toMatchObject({ generationEngine: 'gp-api' })
    expect((await planOf(campaign.id)).oppositionPersistedAt).not.toBeNull()
    expect(plan.oppositionPersistedAt).toBeNull()
  })
})

it('recovers a legacy row created just after the persist stamp, but not one outside the window', async () => {
  const lateRival = {
    fullName: 'Justine Halloran',
    partyAffiliation: 'Independent',
    incumbent: false,
  }
  const campaign = await seedCampaign()
  const persistTime = subDays(new Date(), 1)
  const legacy = await service.prisma.experimentRun.create({
    data: {
      organizationSlug: SLUG,
      experimentType: 'opposition_research',
      status: ExperimentRunStatus.COMPLETED,
      params: { campaign_strategy_context: { candidate_count: 2 } },
      artifactBucket: 'pmf-bucket',
      artifactKey: 'opposition.json',
    },
  })
  const plan = await seedPlan(campaign.id, {
    oppositionRunId: legacy.runId,
    oppositionPersistedAt: persistTime,
  })
  const inside = await service.prisma.campaignStrategyOpponent.create({
    data: {
      campaignStrategyId: plan.id,
      createdAt: addMilliseconds(persistTime, 250),
      fullName: RIVAL.full_name,
      partyAffiliation: RIVAL.party_affiliation,
      incumbent: RIVAL.incumbent,
      generated: false,
    },
  })
  const outside = await service.prisma.campaignStrategyOpponent.create({
    data: {
      campaignStrategyId: plan.id,
      createdAt: addMilliseconds(persistTime, 5_001),
      fullName: lateRival.fullName,
      partyAffiliation: lateRival.partyAffiliation,
      incumbent: lateRival.incumbent,
      generated: false,
    },
  })

  await backfillCampaignOpposition(
    service.prisma,
    async () =>
      JSON.stringify({
        opponents: [
          RIVAL,
          {
            full_name: lateRival.fullName,
            party_affiliation: lateRival.partyAffiliation,
            incumbent: lateRival.incumbent,
          },
        ],
      }),
    true,
  )

  expect(
    await service.prisma.campaignStrategyOpponent.findUniqueOrThrow({
      where: { id: inside.id },
    }),
  ).toMatchObject({ generated: true })
  expect(
    await service.prisma.campaignStrategyOpponent.findUniqueOrThrow({
      where: { id: outside.id },
    }),
  ).toMatchObject({ generated: false })
})
