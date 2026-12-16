import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RaceFull } from '@goodparty_org/contracts'
import { ElectedOfficeWinSource } from '../../generated/prisma'
import {
  CampaignRaceBackfillService,
  officeDetails,
  RACE_DETAIL_KEYS,
} from './campaignRaceBackfill.service'
import { CampaignRaceChangedError } from './campaigns.service'

// Miami City Council District 4: BallotReady moved the 2027 race to 2028.
const FROM = 'br-race-hash-2027'
const TO = 'br-race-hash-2028'
const POSITION = 'br-position-council-4'

const liveRace = (overrides: Partial<RaceFull> = {}): RaceFull => ({
  id: TO,
  position: {
    id: POSITION,
    name: 'Miami City Council - District 4',
    level: 'CITY',
    partisanType: 'nonpartisan',
    hasPrimary: false,
    electionFrequencies: [{ frequency: [4] }],
  },
  election: { id: 'election-2028', electionDay: '2028-11-07', state: 'FL' },
  filingPeriods: [{ startOn: '2028-08-01', endOn: '2028-08-15' }],
  city: 'Miami',
  ...overrides,
})

const raceState = (overrides = {}) => ({
  isMissingUpstream: false,
  electionDate: '2028-11-07',
  brPositionId: POSITION,
  ...overrides,
})

const build = () => {
  const campaigns = {
    findUnique: vi.fn().mockResolvedValue({
      id: 7,
      details: { raceId: FROM, electionDate: '2027-11-02' },
    }),
    updateJsonFields: vi.fn().mockResolvedValue({ id: 7, details: {} }),
  }
  const elections = {
    getRaceStateByBrHashId: vi.fn((hash: string) =>
      Promise.resolve(
        hash === FROM
          ? raceState({ isMissingUpstream: true, electionDate: '2027-11-02' })
          : raceState(),
      ),
    ),
  }
  const races = {
    getRaceByPositionAndDate: vi.fn().mockResolvedValue(liveRace()),
  }
  const winOffices = { reconcile: vi.fn().mockResolvedValue(undefined) }
  const trackerTasks = { alignTrackerTaskDates: vi.fn().mockResolvedValue(3) }
  const logger = {
    setContext: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }
  const service = new CampaignRaceBackfillService(
    campaigns as never,
    elections as never,
    races as never,
    winOffices as never,
    trackerTasks as never,
    logger as never,
  )
  return { service, campaigns, elections, races, winOffices, trackerTasks }
}

const move = { campaignId: 7, fromRaceId: FROM, toRaceId: TO }

describe('CampaignRaceBackfillService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
  })

  it('writes the picker fields, reconciles the win office and aligns tracker dates', async () => {
    const { service, campaigns, races, winOffices, trackerTasks } = build()

    const result = await service.moveOne(move, false)

    expect(result.outcome).toBe('moved')
    expect(races.getRaceByPositionAndDate).toHaveBeenCalledWith({
      brPositionId: POSITION,
      electionDate: '2028-11-07',
    })
    expect(campaigns.updateJsonFields).toHaveBeenCalledWith(
      7,
      {
        details: {
          raceId: TO,
          electionId: 'election-2028',
          electionDate: '2028-11-07',
          state: 'FL',
          city: 'Miami',
          officeTermLength: '4 years',
          ballotLevel: 'CITY',
          partisanType: 'nonpartisan',
          hasPrimary: false,
          filingPeriodsStart: '2028-08-01',
          filingPeriodsEnd: '2028-08-15',
        },
      },
      true,
      undefined,
      undefined,
      {
        resetStaleElectionResults: true,
        resultChangeSkipsReset: true,
        expectedRaceId: FROM,
        removeDetailsKeys: [...RACE_DETAIL_KEYS],
      },
    )
    expect(winOffices.reconcile).toHaveBeenCalledWith(
      7,
      ElectedOfficeWinSource.staff,
    )
    expect(trackerTasks.alignTrackerTaskDates).toHaveBeenCalled()
  })

  it('writes nothing on a dry run', async () => {
    const { service, campaigns, winOffices } = build()

    const result = await service.moveOne(move, true)

    expect(result).toMatchObject({
      outcome: 'would_move',
      fromElectionDate: '2027-11-02',
      toElectionDate: '2028-11-07',
      // The live race has no primary, so the move would remove those keys.
      missingFields: ['primaryElectionDate', 'primaryElectionId'],
    })
    expect(campaigns.updateJsonFields).not.toHaveBeenCalled()
    expect(winOffices.reconcile).not.toHaveBeenCalled()
  })

  it('skips a campaign whose race changed since the list was made', async () => {
    const { service, campaigns } = build()
    campaigns.findUnique.mockResolvedValue({
      id: 7,
      details: { raceId: 'something-the-user-picked' },
    })

    expect((await service.moveOne(move, false)).outcome).toBe('race_changed')
    expect(campaigns.updateJsonFields).not.toHaveBeenCalled()
  })

  it.each([
    [
      'from_race_not_flagged',
      (hash: string) =>
        raceState(hash === FROM ? { isMissingUpstream: false } : {}),
    ],
    [
      'to_race_unavailable',
      // Both races are flagged: the replacement is gone too.
      () => raceState({ isMissingUpstream: true }),
    ],
    [
      'different_position',
      (hash: string) =>
        hash === FROM
          ? raceState({ isMissingUpstream: true })
          : raceState({ brPositionId: 'another-position' }),
    ],
    [
      'to_race_passed',
      (hash: string) =>
        hash === FROM
          ? raceState({ isMissingUpstream: true })
          : raceState({ electionDate: '2026-11-03' }),
    ],
  ])('skips with %s', async (outcome, state) => {
    const { service, campaigns, elections } = build()
    elections.getRaceStateByBrHashId.mockImplementation((hash: string) =>
      Promise.resolve(state(hash)),
    )

    expect((await service.moveOne(move, false)).outcome).toBe(outcome)
    expect(campaigns.updateJsonFields).not.toHaveBeenCalled()
  })

  it('skips a campaign whose race changed while BallotReady was read', async () => {
    const { service, campaigns, winOffices } = build()
    campaigns.updateJsonFields.mockRejectedValue(
      new CampaignRaceChangedError(7),
    )

    expect((await service.moveOne(move, false)).outcome).toBe('race_changed')
    expect(winOffices.reconcile).not.toHaveBeenCalled()
  })

  it('skips when BallotReady answers with another race on that date', async () => {
    const { service, campaigns, races } = build()
    races.getRaceByPositionAndDate.mockResolvedValue(liveRace({ id: 'other' }))

    expect((await service.moveOne(move, false)).outcome).toBe(
      'ballotready_mismatch',
    )
    expect(campaigns.updateJsonFields).not.toHaveBeenCalled()
  })

  it('skips when BallotReady cannot be read', async () => {
    const { service, campaigns, races } = build()
    races.getRaceByPositionAndDate.mockRejectedValue(new Error('timeout'))

    expect((await service.moveOne(move, false)).outcome).toBe(
      'ballotready_unavailable',
    )
    expect(campaigns.updateJsonFields).not.toHaveBeenCalled()
  })

  it('runs every move in the list and reports each', async () => {
    const { service, campaigns } = build()
    campaigns.findUnique
      .mockResolvedValueOnce({ id: 7, details: { raceId: FROM } })
      .mockResolvedValueOnce(null)

    const results = await service.run({
      data: {
        dryRun: true,
        moves: [move, { ...move, campaignId: 8 }],
      },
    } as never)

    expect(results.map((r) => r.outcome)).toEqual([
      'would_move',
      'campaign_not_found',
    ])
  })
})

describe('officeDetails', () => {
  it('leaves out what the race does not have, as the picker does', () => {
    const details = officeDetails(
      liveRace({
        city: null,
        filingPeriods: [],
        position: { id: POSITION, name: 'x', electionFrequencies: [] },
      }),
    )

    expect(details).toEqual({
      raceId: TO,
      electionId: 'election-2028',
      electionDate: '2028-11-07',
      state: 'FL',
    })
  })
})
