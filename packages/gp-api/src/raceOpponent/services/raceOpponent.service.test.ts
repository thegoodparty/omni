import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { AgentRunStatus } from '@/generated/prisma'
import { CampaignWith } from '@/campaigns/campaigns.types'
import { RACE_OPPONENT_COLLECTION } from '../raceOpponent.constants'
import { RaceOpponentService } from './raceOpponent.service'

describe('RaceOpponentService.autoCollectOnProUpgrade', () => {
  let service: RaceOpponentService
  const findUnique = vi.fn()

  const proCampaignWithUser = {
    id: 42,
    isPro: true,
    user: { id: 7, clerkId: 'user_abc' },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    service = new RaceOpponentService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    // PrismaBase exposes `client` via a getter over the injected `_prisma`;
    // direct instantiation skips onModuleInit, so wire the campaign delegate
    // and logger the entry method touches by hand.
    Object.defineProperty(service, '_prisma', {
      value: { campaign: { findUnique } },
      writable: true,
    })
    Object.defineProperty(service, 'logger', {
      value: createMockLogger(),
      writable: true,
    })
    service.collect = vi
      .fn()
      .mockResolvedValue({ runId: 'r1', status: 'running' })
    findUnique.mockResolvedValue(proCampaignWithUser)
  })

  it('collects when the campaign is Pro and has a user', async () => {
    await service.autoCollectOnProUpgrade(42)

    expect(service.collect).toHaveBeenCalledExactlyOnceWith(proCampaignWithUser)
  })

  it('skips when the campaign is not Pro', async () => {
    findUnique.mockResolvedValue({ ...proCampaignWithUser, isPro: false })

    await service.autoCollectOnProUpgrade(42)

    expect(service.collect).not.toHaveBeenCalled()
  })

  it('skips when the campaign has no associated user', async () => {
    findUnique.mockResolvedValue({ ...proCampaignWithUser, user: null })

    await service.autoCollectOnProUpgrade(42)

    expect(service.collect).not.toHaveBeenCalled()
  })
})

// The relaxed path runs two agentic steps — race_opponent_collection then
// race_opponent_summary. GET's collectionStatus must not report 'completed'
// (which drops the page off the processing screen and flashes the raw collected
// rows) while the chained summary is still in flight (ENG-10614).
describe('RaceOpponentService.get collectionStatus (collection → summary)', () => {
  const COLLECTED_AT = new Date('2026-06-30T10:00:00.000Z')
  const SUMMARY_AFTER = new Date('2026-06-30T10:05:00.000Z')
  const SUMMARY_STALE = new Date('2026-06-30T09:55:00.000Z')
  const COLLECTION_RUN_ID = 'collection-run'

  const campaign = {
    id: 42,
    organizationSlug: 'org-42',
    isPro: true,
    user: { id: 7, clerkId: 'user_abc' },
  } as unknown as CampaignWith<'user'>

  const collectedRow = {
    id: 1,
    campaignId: 42,
    runId: COLLECTION_RUN_ID,
    opponentName: 'Jane Doe',
    sourceType: 'ballotpedia',
    sourceUrl: 'https://ballotpedia.org/Jane_Doe',
    content: { text: 'raw collected text' },
    createdAt: COLLECTED_AT,
  }

  // Wire GET's prisma reads by hand (direct instantiation skips onModuleInit).
  // agentRun.findFirst branches on agentName so the collection and summary
  // lookups return their own configured run.
  const setup = ({
    collectionRun,
    summaryRun,
    rows = [],
  }: {
    collectionRun: {
      runId: string
      status: AgentRunStatus
      createdAt: Date
    } | null
    summaryRun: { status: AgentRunStatus; createdAt: Date } | null
    rows?: (typeof collectedRow)[]
  }): RaceOpponentService => {
    const service = new RaceOpponentService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    Object.defineProperty(service, '_prisma', {
      value: {
        raceOpponent: {
          findMany: vi.fn().mockResolvedValue(rows),
          // Respect a runId filter so postCollectionStatus's "rows from THIS
          // collection run" check is exercised, not stubbed past.
          count: vi.fn(
            ({ where }: { where: { runId?: string } }): Promise<number> =>
              Promise.resolve(
                where.runId === undefined
                  ? rows.length
                  : rows.filter((row) => row.runId === where.runId).length,
              ),
          ),
        },
        raceOpponentRetiredOutcome: {
          findUnique: vi.fn().mockResolvedValue(null),
        },
        campaignStrategy: { findUnique: vi.fn().mockResolvedValue(null) },
        raceOpponentSummary: { findMany: vi.fn().mockResolvedValue([]) },
        raceOpponentFieldAnalysis: {
          findUnique: vi.fn().mockResolvedValue(null),
        },
        raceOpponentStandoutAction: {
          findMany: vi.fn().mockResolvedValue([]),
        },
        agentRun: {
          findFirst: vi.fn(({ where }: { where: { agentName: string } }) =>
            Promise.resolve(
              where.agentName === RACE_OPPONENT_COLLECTION
                ? collectionRun && {
                    id: collectionRun.runId,
                    status: collectionRun.status,
                    createdAt: collectionRun.createdAt,
                    updatedAt: collectionRun.createdAt,
                  }
                : summaryRun && {
                    id: 'summary-run',
                    status: summaryRun.status,
                    createdAt: summaryRun.createdAt,
                    updatedAt: summaryRun.createdAt,
                  },
            ),
          ),
          findUnique: vi.fn().mockResolvedValue(null),
        },
      },
      writable: true,
    })
    Object.defineProperty(service, 'logger', {
      value: createMockLogger(),
      writable: true,
    })
    return service
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("reports 'running' while the chained summary run is still in flight", async () => {
    const service = setup({
      collectionRun: {
        runId: COLLECTION_RUN_ID,
        status: AgentRunStatus.completed,
        createdAt: COLLECTED_AT,
      },
      summaryRun: {
        status: AgentRunStatus.running,
        createdAt: SUMMARY_AFTER,
      },
      rows: [collectedRow],
    })

    const { collectionStatus } = await service.get(campaign)

    expect(collectionStatus).toBe('running')
  })

  it("degrades to 'completed' when the summary run failed (shows raw rows)", async () => {
    const service = setup({
      collectionRun: {
        runId: COLLECTION_RUN_ID,
        status: AgentRunStatus.completed,
        createdAt: COLLECTED_AT,
      },
      summaryRun: {
        status: AgentRunStatus.failed,
        createdAt: SUMMARY_AFTER,
      },
      rows: [collectedRow],
    })

    const { collectionStatus } = await service.get(campaign)

    expect(collectionStatus).toBe('completed')
  })

  it("reports 'running' after collection when rows exist but no summary run has been created yet", async () => {
    const service = setup({
      collectionRun: {
        runId: COLLECTION_RUN_ID,
        status: AgentRunStatus.completed,
        createdAt: COLLECTED_AT,
      },
      summaryRun: null,
      rows: [collectedRow],
    })

    const { collectionStatus } = await service.get(campaign)

    expect(collectionStatus).toBe('running')
  })

  it("reports 'completed' for an empty collection (no rows, no summary to await)", async () => {
    const service = setup({
      collectionRun: {
        runId: COLLECTION_RUN_ID,
        status: AgentRunStatus.completed,
        createdAt: COLLECTED_AT,
      },
      summaryRun: null,
      rows: [],
    })

    const { collectionStatus } = await service.get(campaign)

    expect(collectionStatus).toBe('completed')
  })

  it("reports 'completed' when an empty re-collection preserved a prior cycle's rows", async () => {
    const service = setup({
      // The empty re-collection is the latest completed collection; its early
      // return preserved the PRIOR cycle's rows (which carry the prior run's id)
      // and dispatched no summary. Since none of the preserved rows carry this
      // empty run's id, no summary is coming for it — settle, don't strand. This
      // also covers the prior-summary-FAILED sub-case: the preserved rows are
      // still from an earlier run regardless of whether that cycle's summary
      // ever landed.
      collectionRun: {
        runId: 'empty-recollection-run',
        status: AgentRunStatus.completed,
        createdAt: SUMMARY_AFTER,
      },
      summaryRun: {
        status: AgentRunStatus.completed,
        createdAt: SUMMARY_STALE,
      },
      rows: [collectedRow],
    })

    const { collectionStatus } = await service.get(campaign)

    expect(collectionStatus).toBe('completed')
  })

  it("reports 'running' when only a stale prior-cycle summary run exists", async () => {
    const service = setup({
      collectionRun: {
        runId: COLLECTION_RUN_ID,
        status: AgentRunStatus.completed,
        createdAt: COLLECTED_AT,
      },
      // A COMPLETED summary from before this collection ran — its rows were
      // replaced, so it must not mask the current cycle's pending summary.
      summaryRun: {
        status: AgentRunStatus.completed,
        createdAt: SUMMARY_STALE,
      },
      rows: [collectedRow],
    })

    const { collectionStatus } = await service.get(campaign)

    expect(collectionStatus).toBe('running')
  })

  it("still reports 'running' while the collection run itself is in flight", async () => {
    const service = setup({
      collectionRun: {
        runId: COLLECTION_RUN_ID,
        status: AgentRunStatus.running,
        createdAt: COLLECTED_AT,
      },
      summaryRun: null,
    })

    const { collectionStatus } = await service.get(campaign)

    expect(collectionStatus).toBe('running')
  })
})

// ENG-10893: KYO previously iterated only race_opponent rows in groupByOpponent,
// so an opponent rostered in campaign_strategy_opponent whose collection agent
// found no public sources silently disappeared from the KYO page while the
// plan's Executive Summary/Opposition Research (which reads the same roster)
// still surfaced them. get() must union rostered names into the response so the
// two views stay consistent.
describe('RaceOpponentService.get roster inclusion (ENG-10893)', () => {
  const COLLECTED_AT = new Date('2026-06-30T10:00:00.000Z')
  const SUMMARY_AFTER = new Date('2026-06-30T10:05:00.000Z')

  const campaign = {
    id: 42,
    organizationSlug: 'org-42',
    isPro: true,
    user: { id: 7, clerkId: 'user_abc' },
  } as unknown as CampaignWith<'user'>

  const collectedRow = {
    id: 1,
    campaignId: 42,
    runId: 'collection-run',
    opponentName: 'Jane Doe',
    sourceType: 'ballotpedia',
    sourceUrl: 'https://ballotpedia.org/Jane_Doe',
    content: { text: 'jane bio' },
    createdAt: COLLECTED_AT,
  }

  const setup = ({
    rows,
    rosterOpponents,
    runStatus = AgentRunStatus.completed,
  }: {
    rows: (typeof collectedRow)[]
    rosterOpponents: Array<{
      fullName: string
      partyAffiliation: string | null
      incumbent: boolean | null
      websiteUrl?: string | null
    }>
    runStatus?: AgentRunStatus
  }): RaceOpponentService => {
    const service = new RaceOpponentService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    Object.defineProperty(service, '_prisma', {
      value: {
        raceOpponent: {
          findMany: vi.fn().mockResolvedValue(rows),
          count: vi.fn().mockResolvedValue(rows.length),
        },
        raceOpponentRetiredOutcome: {
          findUnique: vi.fn().mockResolvedValue(null),
        },
        campaignStrategy: {
          findUnique: vi.fn().mockResolvedValue({ opponents: rosterOpponents }),
        },
        raceOpponentSummary: { findMany: vi.fn().mockResolvedValue([]) },
        raceOpponentFieldAnalysis: {
          findUnique: vi.fn().mockResolvedValue(null),
        },
        raceOpponentStandoutAction: {
          findMany: vi.fn().mockResolvedValue([]),
        },
        agentRun: {
          findFirst: vi.fn(({ where }: { where: { agentName: string } }) =>
            Promise.resolve(
              where.agentName === RACE_OPPONENT_COLLECTION
                ? {
                    id: 'collection-run',
                    status: runStatus,
                    createdAt: COLLECTED_AT,
                    updatedAt: COLLECTED_AT,
                  }
                : {
                    id: 'summary-run',
                    status: AgentRunStatus.completed,
                    createdAt: SUMMARY_AFTER,
                    updatedAt: SUMMARY_AFTER,
                  },
            ),
          ),
          findUnique: vi.fn().mockResolvedValue(null),
        },
      },
      writable: true,
    })
    Object.defineProperty(service, 'logger', {
      value: createMockLogger(),
      writable: true,
    })
    return service
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not duplicate an opponent that has both roster and collected rows', async () => {
    const service = setup({
      rows: [collectedRow],
      rosterOpponents: [
        // Different case + whitespace: the normalized-name check must still
        // treat this as the same opponent so we don't double up.
        {
          fullName: ' JANE DOE ',
          partyAffiliation: 'Democratic',
          incumbent: false,
        },
      ],
    })

    const { opponents } = await service.get(campaign)

    expect(
      opponents.filter((o) => /jane doe/i.test(o.opponentName)),
    ).toHaveLength(1)
    const jane = opponents.find((o) => /jane doe/i.test(o.opponentName))
    expect(jane?.opponentName).toBe('Jane Doe')
    expect(jane?.items).toHaveLength(1)
  })

  it('orders roster-only opponents (no threat tier) after tiered opponents', async () => {
    const service = setup({
      rows: [collectedRow],
      rosterOpponents: [
        {
          fullName: 'Michael Foster',
          partyAffiliation: null,
          incumbent: null,
        },
      ],
    })

    const { opponents } = await service.get(campaign)

    // No summaries seeded — every opponent lands in the 'none' bucket (rank 3),
    // and Array.prototype.sort is stable, so the collected row (inserted first)
    // still leads the roster-only entry.
    expect(opponents.map((o) => o.opponentName)).toEqual([
      'Jane Doe',
      'Michael Foster',
    ])
  })

  // RaceOpponentList shows its "Collection failed / Try again" card only when
  // opponents[] is empty. Seeding the roster into a failed response therefore
  // paints a report of names with no research and strips the retry button, so
  // the candidate has no way back. Roster inclusion waits for a run that
  // actually produced something.
  it('does not seed the roster when the collection failed', async () => {
    const service = setup({
      rows: [],
      runStatus: AgentRunStatus.failed,
      rosterOpponents: [
        {
          fullName: 'Michael Foster',
          partyAffiliation: 'Republican',
          incumbent: true,
        },
      ],
    })

    const { opponents, collectionStatus } = await service.get(campaign)

    expect(collectionStatus).toBe('failed')
    expect(opponents).toEqual([])
  })

  // The exemption is narrow: a failed run that still landed rows keeps showing
  // them, exactly as it did before roster seeding existed.
  it('keeps collected rows on a failed collection', async () => {
    const service = setup({
      rows: [collectedRow],
      runStatus: AgentRunStatus.failed,
      rosterOpponents: [
        {
          fullName: 'Michael Foster',
          partyAffiliation: 'Republican',
          incumbent: true,
        },
      ],
    })

    const { opponents } = await service.get(campaign)

    expect(opponents.map((o) => o.opponentName)).toEqual(['Jane Doe'])
  })
})

// A summary run completing must re-chain a fresh summary when an overlapping
// re-collection landed newer rows while it was in flight (dispatchSummary's
// in-flight dedup skipped them), or collectionStatus would trap on 'running'
// forever (ENG-10614).
describe('RaceOpponentService.rechainSummaryForNewerCollection', () => {
  const SUMMARY_RUN_AT = new Date('2026-06-30T10:00:00.000Z')

  const campaign = {
    id: 42,
    organizationSlug: 'org-42',
    isPro: true,
    user: { id: 7, clerkId: 'user_abc' },
  } as unknown as CampaignWith<'user'>

  const setup = (
    latestCompletedCollection: { createdAt: Date } | null,
  ): RaceOpponentService => {
    const service = new RaceOpponentService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    Object.defineProperty(service, '_prisma', {
      value: {
        agentRun: {
          findFirst: vi.fn().mockResolvedValue(latestCompletedCollection),
          findUnique: vi.fn().mockResolvedValue(null),
        },
      },
      writable: true,
    })
    Object.defineProperty(service, 'logger', {
      value: createMockLogger(),
      writable: true,
    })
    service.dispatchSummary = vi.fn().mockResolvedValue(undefined)
    return service
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not re-dispatch when no completed collection run exists', async () => {
    const service = setup(null)

    await service.rechainSummaryForNewerCollection(campaign, SUMMARY_RUN_AT)

    expect(service.dispatchSummary).not.toHaveBeenCalled()
  })
})

// The same deferred-chain problem one link later: an actions run completing
// must re-chain when a summary newer than it completed while it was in flight
// (dispatchActions' in-flight dedup skipped that summary's chained dispatch).
describe('RaceOpponentService.rechainActionsForNewerSummary', () => {
  const ACTIONS_RUN_AT = new Date('2026-07-01T10:00:00.000Z')

  const campaign = {
    id: 42,
    organizationSlug: 'org-42',
    isPro: true,
    user: { id: 7, clerkId: 'user_abc' },
  } as unknown as CampaignWith<'user'>

  const setup = (
    latestCompletedSummary: { createdAt: Date } | null,
  ): RaceOpponentService => {
    const service = new RaceOpponentService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    Object.defineProperty(service, '_prisma', {
      value: {
        agentRun: {
          findFirst: vi.fn().mockResolvedValue(latestCompletedSummary),
          findUnique: vi.fn().mockResolvedValue(null),
        },
      },
      writable: true,
    })
    Object.defineProperty(service, 'logger', {
      value: createMockLogger(),
      writable: true,
    })
    service.dispatchActions = vi.fn().mockResolvedValue(undefined)
    return service
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not re-dispatch when no completed summary run exists', async () => {
    const service = setup(null)

    await service.rechainActionsForNewerSummary(campaign, ACTIONS_RUN_AT)

    expect(service.dispatchActions).not.toHaveBeenCalled()
  })
})
