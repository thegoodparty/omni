import { beforeEach, describe, expect, it, vi } from 'vitest'
import { subHours } from 'date-fns'
import { firstOrThrow } from 'src/shared/test-utils/arrays.util'
import {
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common'
import { AgentRunStatus } from '../../generated/prisma'
import { fingerprintStory } from '@/campaignStory/services/campaignStoryState.service'
import { CampaignStrategyService } from './campaignStrategy.service'
import { RaceContextNotFoundError } from './raceContext.service'

// A real StoryState, because the align now hashes the answers to decide
// whether the plan is stale: a partial mock cannot be fingerprinted, and
// regenerateOnStoryComplete swallows the resulting error by contract, so the
// symptom is a silent no-dispatch rather than a failure.
const STORY = {
  why: 'because the ward deserves better',
  background: 'ten years organizing',
  positions: [{ title: 'Housing', description: 'build more of it' }],
  complete: true,
  missing: [],
}

const campaign = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 99,
    organizationSlug: 'org-99',
    details: { raceId: 'br-general' },
    user: {
      clerkId: 'clerk-1',
      email: 'jane@example.com',
      firstName: 'Jane',
      lastName: 'Doe',
      name: null,
    },
    ...overrides,
  }) as never

// One section's AgentRun row, keyed by its id. `input` carries the roster the
// section reader reports, and `artifact` is what the section's rows are
// written from.
const run = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'run-x',
    agentName: 'opposition_research',
    organizationSlug: 'org-99',
    status: AgentRunStatus.completed,
    manifest: {},
    shapeHash: 'fixture',
    input: { campaignStrategyContext: { candidateCount: 0 } },
    artifact: { opponents: [] },
    error: null,
    startedAt: null,
    finishedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }) as never

describe('CampaignStrategyService', () => {
  let service: CampaignStrategyService
  let params: { build: ReturnType<typeof vi.fn> }
  let agents: { run: ReturnType<typeof vi.fn> }
  let persister: {
    repairNativeOpposition: ReturnType<typeof vi.fn>
    persistOpponents: ReturnType<typeof vi.fn>
    persistOpportunitiesAndChallenges: ReturnType<typeof vi.fn>
  }
  let analytics: { track: ReturnType<typeof vi.fn> }
  let trackerTasks: {
    bootstrapForCampaign: ReturnType<typeof vi.fn>
    materializeStaticTasks: ReturnType<typeof vi.fn>
    dispatchGeneration: ReturnType<typeof vi.fn>
  }
  let storyState: { read: ReturnType<typeof vi.fn> }
  let raceContext: { getStrategyContext: ReturnType<typeof vi.fn> }
  let prisma: {
    campaignStrategy: {
      upsert: ReturnType<typeof vi.fn>
      findUnique: ReturnType<typeof vi.fn>
      findUniqueOrThrow: ReturnType<typeof vi.fn>
      update: ReturnType<typeof vi.fn>
      updateMany: ReturnType<typeof vi.fn>
      findFirst: ReturnType<typeof vi.fn>
      count: ReturnType<typeof vi.fn>
    }
    campaignStrategyOpportunity: { deleteMany: ReturnType<typeof vi.fn> }
    campaignStrategyChallenge: { deleteMany: ReturnType<typeof vi.fn> }
    campaignStrategyOpponent: {
      deleteMany: ReturnType<typeof vi.fn>
      findMany: ReturnType<typeof vi.fn>
    }
    campaign: { findUnique: ReturnType<typeof vi.fn> }
    agentRun: {
      findUnique: ReturnType<typeof vi.fn>
      findFirst: ReturnType<typeof vi.fn>
    }
    organization: { findUnique: ReturnType<typeof vi.fn> }
    $queryRaw: ReturnType<typeof vi.fn>
    $executeRaw: ReturnType<typeof vi.fn>
    $transaction: ReturnType<typeof vi.fn>
  }

  const planRow = (overrides: Record<string, unknown> = {}) => ({
    id: 42,
    campaignId: 99,
    oppositionCandidateCount: null,
    oppositionRegenerationClaimedAt: null,
    oppositionDispatchRunId: null,
    opportunitiesRegenerationClaimedAt: null,
    opportunitiesDispatchRunId: null,
    oppositionRunId: null,
    opportunitiesRunId: null,
    oppositionAttempts: 0,
    opportunitiesAttempts: 0,
    raceId: 'br-general',
    previousRaceIds: [],
    generatedWithStory: false,
    storyFingerprint: null,
    ...overrides,
  })

  beforeEach(() => {
    params = { build: vi.fn().mockResolvedValue({ race_id: 'br-general' }) }
    agents = { run: vi.fn().mockResolvedValue({ runId: 'section-run' }) }
    persister = {
      repairNativeOpposition: vi.fn((plan) => Promise.resolve(plan)),
      persistOpponents: vi.fn().mockResolvedValue(true),
      persistOpportunitiesAndChallenges: vi.fn().mockResolvedValue(true),
    }
    analytics = { track: vi.fn().mockResolvedValue(undefined) }
    trackerTasks = {
      bootstrapForCampaign: vi.fn().mockResolvedValue(undefined),
      materializeStaticTasks: vi.fn().mockResolvedValue(0),
      dispatchGeneration: vi.fn().mockResolvedValue(undefined),
    }
    // Default: no story, so alignPlanWithStory is a no-op and the existing
    // cases exercise the unchanged paths.
    storyState = { read: vi.fn().mockResolvedValue({ complete: false }) }
    raceContext = { getStrategyContext: vi.fn() }
    prisma = {
      campaignStrategy: {
        upsert: vi.fn().mockResolvedValue(planRow()),
        findUnique: vi.fn(),
        findUniqueOrThrow: vi.fn().mockResolvedValue(planRow()),
        update: vi.fn().mockResolvedValue(undefined),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi.fn().mockResolvedValue(planRow()),
        count: vi.fn(),
      },
      campaignStrategyOpportunity: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      campaignStrategyChallenge: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      campaignStrategyOpponent: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      campaign: {
        findUnique: vi.fn().mockResolvedValue({ userId: 7 }),
      },
      // A section's run, read by the id the plan holds.
      agentRun: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      organization: {
        findUnique: vi.fn().mockResolvedValue({
          owner: { email: 'jane@example.com' },
          testModeCreatedAt: null,
        }),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ raceId: 'br-general' }]),
      $executeRaw: vi.fn().mockResolvedValue(1),
      // Supports both the array form and the interactive (callback) form,
      // handing the same mock delegates in as the tx client.
      $transaction: vi.fn(
        async (
          arg: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>),
        ) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg)),
      ),
    }
    service = new CampaignStrategyService(
      params as never,
      persister as never,
      analytics as never,
      trackerTasks as never,
      storyState as never,
      raceContext as never,
      agents as never,
    )
    Object.defineProperty(service, '_prisma', { value: prisma })
    Object.assign(service, {
      findFirst: prisma.campaignStrategy.findFirst,
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    })
  })

  describe('existsForCampaign', () => {
    it('returns true when a strategy row exists', async () => {
      prisma.campaignStrategy.count.mockResolvedValue(1)

      expect(await service.existsForCampaign(99)).toBe(true)
    })

    it('returns false when no strategy row exists', async () => {
      prisma.campaignStrategy.count.mockResolvedValue(0)

      expect(await service.existsForCampaign(99)).toBe(false)
    })
  })

  it('rejects a campaign with no raceId', async () => {
    await expect(
      service.getOrGenerateStrategicLandscape(campaign({ details: {} })),
    ).rejects.toBeInstanceOf(BadRequestException)
  })

  it('rejects a campaign whose election date has passed, before any dispatch or tracker rows', async () => {
    await expect(
      service.getOrGenerateStrategicLandscape(
        campaign({
          details: { raceId: 'br-general', electionDate: '2024-11-05' },
        }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(agents.run).not.toHaveBeenCalled()
    expect(trackerTasks.materializeStaticTasks).not.toHaveBeenCalled()
  })

  it('generates for a campaign whose election date is upcoming', async () => {
    agents.run
      .mockResolvedValueOnce({ runId: 'opp-run' })
      .mockResolvedValueOnce({ runId: 'oc-run' })

    await service.getOrGenerateStrategicLandscape(
      campaign({
        details: { raceId: 'br-general', electionDate: '2099-11-03' },
      }),
    )

    expect(agents.run).toHaveBeenCalledTimes(2)
  })

  it('generates when the general date is stale but the primary is upcoming', async () => {
    agents.run
      .mockResolvedValueOnce({ runId: 'opp-run' })
      .mockResolvedValueOnce({ runId: 'oc-run' })

    await service.getOrGenerateStrategicLandscape(
      campaign({
        details: {
          raceId: 'br-general',
          electionDate: '2024-11-05',
          primaryElectionDate: '2099-03-03',
        },
      }),
    )

    expect(agents.run).toHaveBeenCalledTimes(2)
  })

  it('reports opponents unavailable for a past election without dispatching', async () => {
    const res = await service.ensureOppositionResearch(
      campaign({
        details: { raceId: 'br-general', electionDate: '2024-11-05' },
      }),
    )

    expect(res).toEqual({ disposition: 'unavailable', oppositionRunId: null })
    expect(agents.run).not.toHaveBeenCalled()
    expect(prisma.campaignStrategy.upsert).not.toHaveBeenCalled()
  })

  const testUserCampaign = (overrides: Record<string, unknown> = {}) =>
    campaign({
      user: {
        clerkId: 'clerk-1',
        email: 'jane@test.goodparty.org',
        firstName: 'Jane',
        lastName: 'Doe',
        name: null,
      },
      ...overrides,
    })

  it('returns ready-empty for a test-user strategic landscape, no dispatch', async () => {
    const res =
      await service.getOrGenerateStrategicLandscape(testUserCampaign())
    expect(res).toEqual({
      status: 'ready',
      data: { opportunities: [], challenges: [], opponents: [] },
    })
    expect(agents.run).not.toHaveBeenCalled()
  })

  it('returns ready-empty for a test user even with no raceId (guard runs before the no-raceId check)', async () => {
    const res = await service.getOrGenerateStrategicLandscape(
      testUserCampaign({ details: {} }),
    )
    expect(res).toEqual({
      status: 'ready',
      data: { opportunities: [], challenges: [], opponents: [] },
    })
    expect(agents.run).not.toHaveBeenCalled()
  })

  it('resolves the raceId even when an unrelated details field is off-shape', async () => {
    // Regression: officeTermLength is a string per the details contract
    // ("4 years", written by the campaign-details editor), and a strict
    // whole-object parse failure used to make a present raceId look
    // missing — a bogus 400 that blocked regeneration after a race edit.
    agents.run
      .mockResolvedValueOnce({ runId: 'opp-run' })
      .mockResolvedValueOnce({ runId: 'oc-run' })

    const res = await service.getOrGenerateStrategicLandscape(
      campaign({
        details: { raceId: 'br-general', officeTermLength: '4 years' },
      }),
    )

    expect(res).toEqual({ status: 'generating' })
  })

  it('dispatches both experiments and stores run ids when none exist', async () => {
    agents.run
      .mockResolvedValueOnce({ runId: 'opp-run' })
      .mockResolvedValueOnce({ runId: 'oc-run' })

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'generating' })
    expect(params.build).toHaveBeenCalledTimes(1)
    expect(agents.run).toHaveBeenCalledTimes(2)
    const types = agents.run.mock.calls.map((c) => c[0])
    expect(types.sort()).toEqual([
      'opportunities_and_challenges',
      'opposition_research',
    ])
    // Both dispatches carry the built params, the org that owns the run, and
    // the camelCase keys every agent names.
    for (const type of [
      'opposition_research',
      'opportunities_and_challenges',
    ]) {
      const call = agents.run.mock.calls.find(([name]) => name === type)
      expect(call?.[1]).toMatchObject({
        organizationSlug: 'org-99',
        raceId: 'br-general',
      })
    }
    // A from-idle start also stamps generationStartedAt (the duration anchor).
    expect(prisma.campaignStrategy.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        oppositionRunId: 'opp-run',
        oppositionRegenerationClaimedAt: null,
        generationStartedAt: expect.any(Date),
      },
    })
    expect(prisma.campaignStrategy.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        opportunitiesRunId: 'oc-run',
        opportunitiesRegenerationClaimedAt: null,
        generationStartedAt: expect.any(Date),
      },
    })
  })

  it('materializes tracker static tasks at generation start', async () => {
    agents.run
      .mockResolvedValueOnce({ runId: 'opp-run' })
      .mockResolvedValueOnce({ runId: 'oc-run' })

    await service.getOrGenerateStrategicLandscape(campaign())

    // Static rows are materialized eagerly so the tracker renders without
    // waiting for the CAP-completion bootstrap. The campaign story is not a
    // precondition: a storyless campaign gets the same generic rows.
    expect(trackerTasks.materializeStaticTasks).toHaveBeenCalledTimes(1)
  })

  it('reports failed (not generating) when NO dispatch produces a run', async () => {
    agents.run.mockResolvedValue(undefined) // no queue configured

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'failed', reason: 'queue_failed' })
    expect(prisma.campaignStrategy.update).not.toHaveBeenCalled()
  })

  it('stays generating on a partial dispatch (one run created), no failed flip', async () => {
    // opposition dispatches, opportunities send fails -> keep the one that
    // worked and report generating; the other retries next poll.
    agents.run
      .mockResolvedValueOnce({ runId: 'opp-run' })
      .mockResolvedValueOnce(undefined)

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'generating' })
    expect(prisma.campaignStrategy.update).toHaveBeenCalledTimes(1)
    expect(prisma.campaignStrategy.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        oppositionRunId: 'opp-run',
        oppositionRegenerationClaimedAt: null,
        generationStartedAt: expect.any(Date),
      },
    })
  })

  it('throws when the user has no clerkId', async () => {
    await expect(
      service.getOrGenerateStrategicLandscape(
        campaign({
          user: {
            clerkId: null,
            email: 'j@e.com',
            firstName: 'J',
            lastName: 'D',
          },
        }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(agents.run).not.toHaveBeenCalled()
  })

  it('returns ready with mapped data once both sections are persisted', async () => {
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({
        oppositionRunId: 'opp-run',
        opportunitiesRunId: 'oc-run',
        oppositionPersistedAt: new Date(),
        opportunitiesPersistedAt: new Date(),
      }),
    )
    prisma.campaignStrategy.findUnique.mockResolvedValue({
      opportunities: [{ content: 'o1' }],
      challenges: [{ content: 'c1' }],
      opponents: [
        {
          fullName: 'Rival',
          partyAffiliation: 'Nonpartisan',
          incumbent: false,
        },
      ],
    })

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({
      status: 'ready',
      data: {
        opportunities: ['o1'],
        challenges: ['c1'],
        opponents: [
          {
            fullName: 'Rival',
            partyAffiliation: 'Nonpartisan',
            incumbent: false,
          },
        ],
      },
    })
    expect(agents.run).not.toHaveBeenCalled()
  })

  it('stays generating when a run is COMPLETED but its section is not persisted', async () => {
    // The race window: both runs done, but only one section's rows have landed.
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({
        oppositionRunId: 'opp-run',
        opportunitiesRunId: 'oc-run',
        oppositionPersistedAt: new Date(),
        opportunitiesPersistedAt: null,
      }),
    )
    const runsById: Record<string, unknown> = {
      'opp-run': run({ id: 'opp-run' }),
      'oc-run': run({
        id: 'oc-run',
        agentName: 'opportunities_and_challenges',
      }),
    }
    prisma.agentRun.findUnique.mockImplementation(
      (args: { where: { id: string } }) =>
        Promise.resolve(runsById[args.where.id] ?? null),
    )

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'generating' })
    expect(agents.run).not.toHaveBeenCalled()
  })

  it('re-dispatches a COMPLETED-but-unpersisted section past the grace window', async () => {
    // markFailed + persist both failed: run stuck COMPLETED with no marker.
    // Instead of terminal-failing, the section re-dispatches on this call.
    const stale = new Date(Date.now() - 30 * 60 * 1000) // 30 min ago
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({
        oppositionRunId: 'opp-run',
        opportunitiesRunId: 'oc-run',
        oppositionPersistedAt: null,
        opportunitiesPersistedAt: new Date(),
      }),
    )
    const runsById: Record<string, unknown> = {
      'opp-run': run({ id: 'opp-run', updatedAt: stale }),
      'oc-run': run({
        id: 'oc-run',
        agentName: 'opportunities_and_challenges',
      }),
    }
    prisma.agentRun.findUnique.mockImplementation(
      (args: { where: { id: string } }) =>
        Promise.resolve(runsById[args.where.id] ?? null),
    )
    agents.run.mockResolvedValue({ runId: 'opp-retry' })

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'generating' })
    expect(agents.run).toHaveBeenCalledTimes(1)
    expect(agents.run).toHaveBeenCalledWith(
      'opposition_research',
      expect.anything(),
      { tx: prisma },
    )
    // Nothing else was in flight (opportunities already persisted), so this
    // retry is a fresh start and re-stamps the duration anchor.
    expect(prisma.campaignStrategy.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        oppositionRunId: 'opp-retry',
        oppositionRegenerationClaimedAt: null,
        generationStartedAt: expect.any(Date),
      },
    })
  })

  it('reports failed (not 502) when an SQS dispatch throws', async () => {
    agents.run.mockRejectedValue(new Error('sqs unavailable'))

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'failed', reason: 'queue_failed' })
    expect(prisma.campaignStrategy.update).not.toHaveBeenCalled()
  })

  it('reports failed (not 500) when election-api has no data for the race', async () => {
    params.build.mockRejectedValue(new RaceContextNotFoundError('br-general'))

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'failed', reason: 'race_lookup_failed' })
    expect(agents.run).not.toHaveBeenCalled()
  })

  it('throws if the strategy row vanishes between upsert and read', async () => {
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({
        oppositionRunId: 'opp-run',
        opportunitiesRunId: 'oc-run',
        oppositionPersistedAt: new Date(),
        opportunitiesPersistedAt: new Date(),
      }),
    )
    prisma.campaignStrategy.findUnique.mockResolvedValue(null)

    await expect(
      service.getOrGenerateStrategicLandscape(campaign()),
    ).rejects.toBeInstanceOf(InternalServerErrorException)
  })

  it('stays generating without re-dispatching while a run is still RUNNING', async () => {
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({ oppositionRunId: 'opp-run', opportunitiesRunId: 'oc-run' }),
    )
    const runsById: Record<string, unknown> = {
      'opp-run': run({
        id: 'opp-run',
        status: AgentRunStatus.completed,
      }),
      'oc-run': run({ id: 'oc-run', status: AgentRunStatus.running }),
    }
    prisma.agentRun.findUnique.mockImplementation(
      (args: { where: { id: string } }) =>
        Promise.resolve(runsById[args.where.id] ?? null),
    )

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'generating' })
    expect(params.build).not.toHaveBeenCalled()
    expect(agents.run).not.toHaveBeenCalled()
  })

  it('stays generating without re-dispatching while a run is still QUEUED', async () => {
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({ oppositionRunId: 'opp-run', opportunitiesRunId: 'oc-run' }),
    )
    const runsById: Record<string, unknown> = {
      'opp-run': run({
        id: 'opp-run',
        status: AgentRunStatus.completed,
      }),
      'oc-run': run({ id: 'oc-run', status: AgentRunStatus.queued }),
    }
    prisma.agentRun.findUnique.mockImplementation(
      (args: { where: { id: string } }) =>
        Promise.resolve(runsById[args.where.id] ?? null),
    )

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'generating' })
    expect(params.build).not.toHaveBeenCalled()
    expect(agents.run).not.toHaveBeenCalled()
  })

  it('re-dispatches a section whose run row is gone', async () => {
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({ oppositionRunId: 'opp-run', opportunitiesRunId: 'oc-run' }),
    )
    const runsById: Record<string, unknown> = {
      'opp-run': run({
        id: 'opp-run',
        status: AgentRunStatus.completed,
      }),
    }
    agents.run.mockResolvedValue({ runId: 'oc-retry' })
    prisma.agentRun.findUnique.mockImplementation(
      (args: { where: { id: string } }) =>
        Promise.resolve(runsById[args.where.id] ?? null),
    )

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'generating' })
    expect(agents.run).toHaveBeenCalledTimes(1)
  })

  // `supersede` starts a successor under a new id nothing links the plan to,
  // so a superseded section can never land. It has to read as re-dispatchable
  // or the plan stays `generating` forever.
  it('re-dispatches a SUPERSEDED section, whose successor nothing links', async () => {
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({ oppositionRunId: 'opp-run', opportunitiesRunId: 'oc-run' }),
    )
    const runsById: Record<string, unknown> = {
      'opp-run': run({
        id: 'opp-run',
        status: AgentRunStatus.completed,
      }),
      'oc-run': run({
        id: 'oc-run',
        status: AgentRunStatus.superseded,
      }),
    }
    prisma.agentRun.findUnique.mockImplementation(
      (args: { where: { id: string } }) =>
        Promise.resolve(runsById[args.where.id] ?? null),
    )
    agents.run.mockResolvedValue({ runId: 'oc-retry' })

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'generating' })
    expect(agents.run).toHaveBeenCalledWith(
      'opportunities_and_challenges',
      expect.anything(),
      { tx: prisma },
    )
    expect(prisma.campaignStrategy.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        opportunitiesRunId: 'oc-retry',
        opportunitiesRegenerationClaimedAt: null,
      },
    })
  })

  it('re-dispatches a section whose previous run FAILED', async () => {
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({ oppositionRunId: 'opp-run', opportunitiesRunId: 'oc-run' }),
    )
    const runsById: Record<string, unknown> = {
      'opp-run': run({ id: 'opp-run', status: AgentRunStatus.failed }),
      'oc-run': run({ id: 'oc-run', status: AgentRunStatus.running }),
    }
    prisma.agentRun.findUnique.mockImplementation(
      (args: { where: { id: string } }) =>
        Promise.resolve(runsById[args.where.id] ?? null),
    )
    agents.run.mockResolvedValue({ runId: 'opp-retry' })

    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'generating' })
    expect(agents.run).toHaveBeenCalledTimes(1)
    expect(agents.run).toHaveBeenCalledWith(
      'opposition_research',
      expect.anything(),
      { tx: prisma },
    )
    // The opportunities run is still in flight, so this retry joins the
    // existing generation and must NOT re-stamp the duration anchor.
    expect(prisma.campaignStrategy.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        oppositionRunId: 'opp-retry',
        oppositionRegenerationClaimedAt: null,
      },
    })
  })

  it('claims an attempt slot per re-dispatch via an atomic conditional update', async () => {
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({ oppositionRunId: 'opp-run', opportunitiesRunId: 'oc-run' }),
    )
    const runsById: Record<string, unknown> = {
      'opp-run': run({ id: 'opp-run', status: AgentRunStatus.failed }),
      'oc-run': run({ id: 'oc-run', status: AgentRunStatus.running }),
    }
    prisma.agentRun.findUnique.mockImplementation(
      (args: { where: { id: string } }) =>
        Promise.resolve(runsById[args.where.id] ?? null),
    )
    agents.run.mockResolvedValue({ runId: 'opp-retry' })

    await service.getOrGenerateStrategicLandscape(campaign())

    expect(prisma.campaignStrategy.updateMany).toHaveBeenCalledWith({
      where: {
        id: 42,
        raceId: 'br-general',
        storyFingerprint: null,
        oppositionAttempts: 0,
        oppositionPersistedAt: null,
        oppositionRunId: 'opp-run',
        oppositionDispatchRunId: null,
        oppositionRegenerationClaimedAt: null,
      },
      data: {
        oppositionAttempts: { increment: 1 },
        oppositionRegenerationClaimedAt: expect.any(Date),
        oppositionRunId: null,
        oppositionDispatchRunId: null,
      },
    })
  })

  it('reports failed (terminal) once a section hits the attempt cap', async () => {
    prisma.campaignStrategy.upsert.mockResolvedValue(
      planRow({
        oppositionRunId: 'opp-run',
        opportunitiesRunId: 'oc-run',
        oppositionAttempts: 10,
      }),
    )
    const runsById: Record<string, unknown> = {
      'opp-run': run({ id: 'opp-run', status: AgentRunStatus.failed }),
      'oc-run': run({ id: 'oc-run', status: AgentRunStatus.running }),
    }
    prisma.agentRun.findUnique.mockImplementation(
      (args: { where: { id: string } }) =>
        Promise.resolve(runsById[args.where.id] ?? null),
    )
    const res = await service.getOrGenerateStrategicLandscape(campaign())

    expect(res).toEqual({ status: 'failed', reason: 'attempts_exhausted' })
    expect(agents.run).not.toHaveBeenCalled()
    expect(prisma.campaignStrategy.update).not.toHaveBeenCalled()
  })

  describe('campaign story alignment', () => {
    const completeStory = () => storyState.read.mockResolvedValue(STORY)
    const currentFingerprint = () => fingerprintStory(STORY)

    // Reaching 'ready' reads the sections back; these cases only care about
    // whether the reset ran, so any shape will do.
    const sectionsReadable = () =>
      prisma.campaignStrategy.findUnique.mockResolvedValue({
        opportunities: [],
        challenges: [],
        opponents: [],
      })

    it('leaves the plan alone while the story is incomplete', async () => {
      sectionsReadable()
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )

      await service.getOrGenerateStrategicLandscape(campaign())

      expect(prisma.campaignStrategy.updateMany).not.toHaveBeenCalled()
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).not.toHaveBeenCalled()
    })

    // Same contention, different branch: no content to wipe, but the winner is
    // still dispatching, so a loser that falls through spends a second pair of
    // attempt slots on the very first generation.
    it('stands down when it loses the stamp race on a never-generated plan', async () => {
      completeStory()
      sectionsReadable()
      prisma.campaignStrategy.upsert.mockResolvedValue(planRow())
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 0 })
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(
        planRow({ generatedWithStory: true }),
      )

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res).toEqual({ status: 'generating' })
      expect(agents.run).not.toHaveBeenCalled()
    })

    // The runIds say a first generation is already on the wire; the absent
    // persistedAt stamps say it has produced nothing yet. Wiping would null
    // the runIds onArtifact looks the plan up by, so those live
    // runs would finish into a plan that no longer references them and their
    // output would be dropped. Stamping the claim would be just as wrong the
    // other way: the in-flight params predate the story, so the plan would be
    // flagged story-aware while carrying none of it.
    it('leaves a first generation in flight alone when the story lands mid-run', async () => {
      completeStory()
      sectionsReadable()
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({ oppositionRunId: 'opp-run', opportunitiesRunId: 'oc-run' }),
      )
      const runsById: Record<string, unknown> = {
        'opp-run': run({
          id: 'opp-run',
          status: AgentRunStatus.running,
        }),
        'oc-run': run({ id: 'oc-run', status: AgentRunStatus.running }),
      }
      prisma.agentRun.findUnique.mockImplementation(
        (args: { where: { id: string } }) =>
          Promise.resolve(runsById[args.where.id] ?? null),
      )

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res).toEqual({ status: 'generating' })
      // The claim stays open on purpose, so the read after these runs persist
      // is the one that regenerates with the story.
      expect(prisma.campaignStrategy.updateMany).not.toHaveBeenCalled()
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).not.toHaveBeenCalled()
      expect(agents.run).not.toHaveBeenCalled()
    })

    // The partial state, which the per-plan guard missed: opposition has
    // landed, opportunities is still running. There IS content here, so
    // "nothing persisted" reads false and the old condition fell through to
    // the wipe — nulling opportunitiesRunId and orphaning the live run.
    it('leaves a half-generated plan alone while one section is still running', async () => {
      completeStory()
      sectionsReadable()
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          oppositionRunId: 'opp-run',
          oppositionPersistedAt: new Date(),
          opportunitiesRunId: 'oc-run',
          opportunitiesPersistedAt: null,
        }),
      )
      const runsById: Record<string, unknown> = {
        'opp-run': run({
          id: 'opp-run',
          status: AgentRunStatus.completed,
        }),
        'oc-run': run({ id: 'oc-run', status: AgentRunStatus.running }),
      }
      prisma.agentRun.findUnique.mockImplementation(
        (args: { where: { id: string } }) =>
          Promise.resolve(runsById[args.where.id] ?? null),
      )

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res).toEqual({ status: 'generating' })
      expect(prisma.campaignStrategy.updateMany).not.toHaveBeenCalled()
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).not.toHaveBeenCalled()
      expect(agents.run).not.toHaveBeenCalled()
    })

    it('stamps the flag without a reset when the plan has never generated', async () => {
      completeStory()
      prisma.campaignStrategy.upsert.mockResolvedValue(planRow())
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 1 })
      agents.run
        .mockResolvedValueOnce({ runId: 'opp-run' })
        .mockResolvedValueOnce({ runId: 'oc-run' })

      await service.getOrGenerateStrategicLandscape(campaign())

      // The claim is a compare-and-swap on the fingerprint the call read, not
      // a one-way flag, so a concurrent writer that moved it loses this write.
      expect(prisma.campaignStrategy.updateMany).toHaveBeenCalledWith({
        where: {
          id: 42,
          raceId: 'br-general',
          storyFingerprint: null,
          oppositionRunId: null,
          opportunitiesRunId: null,
          oppositionRegenerationClaimedAt: null,
          opportunitiesRegenerationClaimedAt: null,
        },
        data: {
          storyFingerprint: currentFingerprint(),
          generatedWithStory: true,
        },
      })
      // Nothing to wipe on a plan that never produced content.
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).not.toHaveBeenCalled()
    })

    it('resets content in place and regenerates once the story lands', async () => {
      completeStory()
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          oppositionRunId: 'old-opp-run',
          opportunitiesRunId: 'old-oc-run',
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 1 })
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(
        planRow({ generatedWithStory: true }),
      )
      agents.run
        .mockResolvedValueOnce({ runId: 'opp-run' })
        .mockResolvedValueOnce({ runId: 'oc-run' })

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(prisma.campaignStrategy.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({ id: 42, storyFingerprint: null }),
        data: expect.objectContaining({
          storyFingerprint: currentFingerprint(),
          generatedWithStory: true,
          oppositionRunId: null,
          opportunitiesRunId: null,
          oppositionPersistedAt: null,
          opportunitiesPersistedAt: null,
          generationStartedAt: null,
          // Released so the completion handler can bootstrap an uncovered week.
          trackerBootstrapped: false,
        }),
      })
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).toHaveBeenCalledWith({
        where: { campaignStrategyId: 42 },
      })
      expect(prisma.campaignStrategyOpponent.deleteMany).toHaveBeenCalledWith({
        where: { campaignStrategyId: 42, generated: true },
      })
      expect(res).toEqual({ status: 'generating' })
    })

    it('is a no-op when the plan was generated from this exact story', async () => {
      completeStory()
      sectionsReadable()
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          storyFingerprint: fingerprintStory(STORY),
          generatedWithStory: true,
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )

      await service.getOrGenerateStrategicLandscape(campaign())

      expect(prisma.campaignStrategy.updateMany).not.toHaveBeenCalled()
      expect(agents.run).not.toHaveBeenCalled()
    })

    // Rows that predate the fingerprint column. Their content already came
    // from this story, so adopting the hash is correct and regenerating would
    // bill every campaign with a finished story the moment this shipped.
    it('adopts the fingerprint without regenerating a legacy story-built plan', async () => {
      completeStory()
      sectionsReadable()
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          storyFingerprint: null,
          generatedWithStory: true,
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 1 })

      await service.getOrGenerateStrategicLandscape(campaign())

      expect(prisma.campaignStrategy.updateMany).toHaveBeenCalledWith({
        where: { id: 42, storyFingerprint: null },
        data: { storyFingerprint: currentFingerprint() },
      })
      // Adoption records what we already have; it must not wipe or re-dispatch.
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).not.toHaveBeenCalled()
      expect(agents.run).not.toHaveBeenCalled()
    })

    // The case the boolean could not express: the candidate edits an answer on
    // a plan that was already generated from an earlier version of the story.
    it('regenerates when the story changed since the plan was generated', async () => {
      completeStory()
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          storyFingerprint: 'hash-of-an-older-story',
          generatedWithStory: true,
          oppositionRunId: 'old-opp-run',
          opportunitiesRunId: 'old-oc-run',
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 1 })
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(
        planRow({ storyFingerprint: currentFingerprint() }),
      )
      agents.run
        .mockResolvedValueOnce({ runId: 'opp-run' })
        .mockResolvedValueOnce({ runId: 'oc-run' })

      await service.getOrGenerateStrategicLandscape(campaign())

      expect(prisma.campaignStrategy.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 42,
            storyFingerprint: 'hash-of-an-older-story',
          }),
        }),
      )
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).toHaveBeenCalledWith({ where: { campaignStrategyId: 42 } })
      expect(agents.run).toHaveBeenCalledTimes(2)
    })

    // Losing the claim means another request already wiped the sections and is
    // dispatching for them. The wiped row looks exactly like one that needs
    // dispatching, so without the short-circuit this poll would dispatch too —
    // doubling the Fargate spend and burning two of the ten lifetime slots the
    // claim exists to protect.
    it('reports generating and dispatches nothing when it loses the claim', async () => {
      completeStory()
      sectionsReadable()
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 0 })
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(
        planRow({ generatedWithStory: true }),
      )

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res).toEqual({ status: 'generating' })
      expect(agents.run).not.toHaveBeenCalled()
    })

    // The claim is what stops two concurrent polls (the plan endpoint is
    // polled) from each wiping and re-dispatching the same plan.
    it('does not delete content when it loses the regeneration claim', async () => {
      completeStory()
      sectionsReadable()
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 0 })
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(
        planRow({
          generatedWithStory: true,
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )

      await service.getOrGenerateStrategicLandscape(campaign())

      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).not.toHaveBeenCalled()
      expect(prisma.campaignStrategyChallenge.deleteMany).not.toHaveBeenCalled()
      expect(prisma.campaignStrategyOpponent.deleteMany).not.toHaveBeenCalled()
    })
  })

  describe('regenerateOnStoryComplete', () => {
    it('does nothing when the campaign has no plan yet', async () => {
      storyState.read.mockResolvedValue(STORY)
      prisma.campaignStrategy.findFirst.mockResolvedValue(null)

      await service.regenerateOnStoryComplete(99)

      expect(agents.run).not.toHaveBeenCalled()
      expect(trackerTasks.dispatchGeneration).not.toHaveBeenCalled()
    })

    it('does nothing when the story is still incomplete', async () => {
      prisma.campaignStrategy.findFirst.mockResolvedValue(planRow())

      await service.regenerateOnStoryComplete(99)

      expect(agents.run).not.toHaveBeenCalled()
      expect(trackerTasks.dispatchGeneration).not.toHaveBeenCalled()
    })

    // The cheap exit that makes firing on every story write affordable: the
    // story page saves each field separately, so one edit arrives as several
    // messages that all hash alike once it has settled.
    it('does nothing when the plan was generated from this exact story', async () => {
      storyState.read.mockResolvedValue(STORY)
      prisma.campaignStrategy.findFirst.mockResolvedValue(
        planRow({
          storyFingerprint: fingerprintStory(STORY),
          generatedWithStory: true,
        }),
      )

      await service.regenerateOnStoryComplete(99)

      // Returns before even loading the campaign, which is what proves the
      // fingerprint guard fired rather than something downstream throwing.
      expect(prisma.campaign.findUnique).not.toHaveBeenCalled()
      expect(agents.run).not.toHaveBeenCalled()
      expect(trackerTasks.dispatchGeneration).not.toHaveBeenCalled()
    })

    // A pre-fingerprint row built from this story: the content is already
    // right, so the write path must adopt the hash rather than pay to rebuild
    // what it has. Everything downstream of align is reached, which is why
    // the assertion is on dispatch rather than on an early return.
    it('adopts the fingerprint without regenerating a legacy story-built plan', async () => {
      storyState.read.mockResolvedValue(STORY)
      prisma.campaignStrategy.findFirst.mockResolvedValue(
        planRow({
          storyFingerprint: null,
          generatedWithStory: true,
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaign.findUnique.mockResolvedValue(campaign())
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          storyFingerprint: null,
          generatedWithStory: true,
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 1 })
      prisma.campaignStrategy.findUnique.mockResolvedValue({
        opportunities: [],
        challenges: [],
        opponents: [],
      })

      await service.regenerateOnStoryComplete(99)

      expect(prisma.campaignStrategy.updateMany).toHaveBeenCalledWith({
        where: { id: 42, storyFingerprint: null },
        data: { storyFingerprint: fingerprintStory(STORY) },
      })
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).not.toHaveBeenCalled()
      expect(agents.run).not.toHaveBeenCalled()
    })

    it('regenerates the plan and refreshes the tracker tasks', async () => {
      storyState.read.mockResolvedValue(STORY)
      prisma.campaignStrategy.findFirst.mockResolvedValue(
        planRow({
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaign.findUnique.mockResolvedValue(campaign())
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 1 })
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(planRow())
      agents.run
        .mockResolvedValueOnce({ runId: 'opp-run' })
        .mockResolvedValueOnce({ runId: 'oc-run' })

      await service.regenerateOnStoryComplete(99)

      expect(agents.run).toHaveBeenCalledTimes(2)
    })

    // The tracker's params are built from the plan in the database, which the
    // reset has just wiped, so starting a run here would spend a full
    // generation against a null plan. The released bootstrap claim is what
    // refreshes it, once the regenerated sections persist.
    it('does not dispatch the tracker against the plan it just wiped', async () => {
      storyState.read.mockResolvedValue(STORY)
      prisma.campaignStrategy.findFirst.mockResolvedValue(
        planRow({
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaign.findUnique.mockResolvedValue(campaign())
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 1 })
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(planRow())
      agents.run
        .mockResolvedValueOnce({ runId: 'opp-run' })
        .mockResolvedValueOnce({ runId: 'oc-run' })

      await service.regenerateOnStoryComplete(99)

      expect(trackerTasks.dispatchGeneration).not.toHaveBeenCalled()
    })

    // A story save must never fail because the regeneration could not run.
    it('swallows a dispatch failure', async () => {
      storyState.read.mockResolvedValue(STORY)
      prisma.campaignStrategy.findFirst.mockResolvedValue(planRow())
      prisma.campaign.findUnique.mockRejectedValue(new Error('db down'))

      await expect(
        service.regenerateOnStoryComplete(99),
      ).resolves.toBeUndefined()
    })
  })

  describe('race change alignment', () => {
    it('resets content in place and regenerates when the campaign race changed', async () => {
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          raceId: 'br-old',
          oppositionRunId: 'old-opp-run',
          opportunitiesRunId: 'old-oc-run',
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
          oppositionAttempts: 2,
          opportunitiesAttempts: 2,
        }),
      )
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(
        planRow({ raceId: 'br-general', previousRaceIds: ['br-old'] }),
      )
      agents.run
        .mockResolvedValueOnce({ runId: 'opp-run' })
        .mockResolvedValueOnce({ runId: 'oc-run' })

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      // The previous race's ready content must not be served.
      expect(res).toEqual({ status: 'generating' })
      for (const delegate of [
        prisma.campaignStrategyOpportunity,
        prisma.campaignStrategyChallenge,
      ]) {
        expect(delegate.deleteMany).toHaveBeenCalledWith({
          where: { campaignStrategyId: 42 },
        })
      }
      expect(prisma.campaignStrategyOpponent.deleteMany).toHaveBeenCalledWith({
        where: { campaignStrategyId: 42, generated: true },
      })
      // The reset is an optimistic claim on the snapshot's race — a
      // concurrent reset that already committed makes it miss.
      expect(prisma.campaignStrategy.updateMany).toHaveBeenNthCalledWith(1, {
        where: { id: 42, raceId: 'br-old' },
        data: expect.objectContaining({
          raceId: 'br-general',
          previousRaceIds: { push: 'br-old' },
          oppositionRunId: null,
          opportunitiesRunId: null,
          oppositionPersistedAt: null,
          opportunitiesPersistedAt: null,
          generationStartedAt: null,
          // The tracker's tasks derive from the plan, so the race change
          // staled them too: release the bootstrap claim or the campaign
          // keeps the old race's tasks until the weekly cron.
          trackerBootstrapped: false,
        }),
      })
      // Attempt counters survive the reset — they bound lifetime spend.
      const resetData = firstOrThrow(
        prisma.campaignStrategy.updateMany.mock.calls,
      )[0].data
      expect(resetData).not.toHaveProperty('oppositionAttempts')
      expect(resetData).not.toHaveProperty('opportunitiesAttempts')
      expect(analytics.track).toHaveBeenCalledWith(
        7,
        'Campaign Plan V2 - Strategy Race Changed',
        expect.objectContaining({
          campaignId: 99,
          previousRaceId: 'br-old',
          newRaceId: 'br-general',
          raceChangeCount: 1,
        }),
      )
    })

    it('a lost reset claim defers to the concurrent winner without re-appending', async () => {
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({ raceId: 'br-old' }),
      )
      // The concurrent reset committed first: this request's claim misses.
      prisma.campaignStrategy.updateMany.mockResolvedValueOnce({ count: 0 })
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(
        planRow({ raceId: 'br-general', previousRaceIds: ['br-old'] }),
      )
      agents.run
        .mockResolvedValueOnce({ runId: 'opp-run' })
        .mockResolvedValueOnce({ runId: 'oc-run' })

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res).toEqual({ status: 'generating' })
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).not.toHaveBeenCalled()
      expect(analytics.track).not.toHaveBeenCalledWith(
        7,
        'Campaign Plan V2 - Strategy Race Changed',
        expect.anything(),
      )
    })

    it('adopts the current race onto an unstamped legacy row without resetting', async () => {
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          raceId: null,
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValueOnce(
        planRow({
          raceId: 'br-general',
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.findUnique.mockResolvedValue({
        opportunities: [{ content: 'o1' }],
        challenges: [{ content: 'c1' }],
        opponents: [],
      })

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res.status).toBe('ready')
      expect(prisma.campaignStrategy.updateMany).toHaveBeenCalledWith({
        where: { id: 42, raceId: null },
        data: { raceId: 'br-general' },
      })
      expect(prisma.$transaction).toHaveBeenCalledOnce()
      expect(analytics.track).not.toHaveBeenCalled()
    })

    it('leaves a matching stamp untouched', async () => {
      prisma.campaignStrategy.upsert.mockResolvedValue(
        planRow({
          oppositionPersistedAt: new Date(),
          opportunitiesPersistedAt: new Date(),
        }),
      )
      prisma.campaignStrategy.findUnique.mockResolvedValue({
        opportunities: [{ content: 'o1' }],
        challenges: [{ content: 'c1' }],
        opponents: [],
      })

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res.status).toBe('ready')
      expect(prisma.campaignStrategy.update).not.toHaveBeenCalled()
      expect(prisma.$transaction).not.toHaveBeenCalled()
    })

    it('stamps new rows with the campaign race at creation', async () => {
      agents.run
        .mockResolvedValueOnce({ runId: 'opp-run' })
        .mockResolvedValueOnce({ runId: 'oc-run' })

      await service.getOrGenerateStrategicLandscape(campaign())

      expect(prisma.campaignStrategy.upsert).toHaveBeenCalledWith({
        where: { campaignId: 99 },
        create: { campaignId: 99, raceId: 'br-general' },
        update: {},
      })
    })
  })

  describe('race roster alignment', () => {
    const researchedAt = subHours(new Date(), 1)
    const persistedPlan = (overrides: Record<string, unknown> = {}) =>
      planRow({
        oppositionRunId: 'opp-run',
        opportunitiesRunId: 'oc-run',
        oppositionPersistedAt: researchedAt,
        oppositionProvenancePersistedAt: researchedAt,
        opportunitiesPersistedAt: researchedAt,
        oppositionCandidateCount: 0,
        oppositionAttempts: 1,
        opportunitiesAttempts: 1,
        ...overrides,
      })

    beforeEach(() => {
      prisma.campaignStrategy.upsert.mockResolvedValue(persistedPlan())
      prisma.campaignStrategy.findUnique.mockResolvedValue({
        opportunities: [],
        challenges: [],
        opponents: [],
      })
      raceContext.getStrategyContext.mockResolvedValue({ candidate_count: 5 })
    })

    it('regenerates opposition researched against a smaller roster, refunding its attempt', async () => {
      prisma.campaignStrategy.findUniqueOrThrow.mockResolvedValue(
        persistedPlan({
          oppositionRunId: null,
          oppositionPersistedAt: null,
          oppositionAttempts: 0,
        }),
      )
      agents.run.mockResolvedValue({ runId: 'opp-run-2' })

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res).toEqual({ status: 'generating' })
      expect(prisma.campaignStrategy.updateMany).toHaveBeenCalledWith({
        where: {
          id: 42,
          raceId: 'br-general',
          storyFingerprint: null,
          oppositionRunId: 'opp-run',
          oppositionPersistedAt: researchedAt,
          oppositionProvenancePersistedAt: researchedAt,
          oppositionRegenerationClaimedAt: null,
          oppositionCandidateCount: 0,
          oppositionAttempts: 1,
          oppositionDispatchRunId: null,
        },
        data: {
          oppositionRunId: null,
          oppositionDispatchRunId: null,
          oppositionPersistedAt: null,
          oppositionProvenancePersistedAt: null,
          oppositionRegenerationClaimedAt: expect.any(Date),
          oppositionAttempts: 0,
        },
      })
      expect(prisma.campaignStrategyOpponent.deleteMany).toHaveBeenCalledWith({
        where: { campaignStrategyId: 42, generated: true },
      })
      expect(
        prisma.campaignStrategyOpportunity.deleteMany,
      ).not.toHaveBeenCalled()
      expect(agents.run).toHaveBeenCalledTimes(1)
      expect(agents.run).toHaveBeenCalledWith(
        'opposition_research',
        expect.anything(),
        { tx: prisma },
      )
    })

    it('serves the stored plan when opposition research saw the whole roster', async () => {
      prisma.campaignStrategy.upsert.mockResolvedValue(
        persistedPlan({ oppositionCandidateCount: 5 }),
      )

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res.status).toBe('ready')
      expect(prisma.$transaction).not.toHaveBeenCalled()
      expect(agents.run).not.toHaveBeenCalled()
    })

    it('serves the stored plan when election data is unavailable', async () => {
      raceContext.getStrategyContext.mockRejectedValue(
        new RaceContextNotFoundError('br-general'),
      )

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res.status).toBe('ready')
      expect(prisma.$transaction).not.toHaveBeenCalled()
    })

    it('stands down without dispatching when another request won the reset', async () => {
      prisma.campaignStrategy.updateMany.mockResolvedValue({ count: 0 })

      const res = await service.getOrGenerateStrategicLandscape(campaign())

      expect(res).toEqual({ status: 'generating' })
      expect(prisma.campaignStrategyOpponent.deleteMany).not.toHaveBeenCalled()
      expect(agents.run).not.toHaveBeenCalled()
    })
  })
})
