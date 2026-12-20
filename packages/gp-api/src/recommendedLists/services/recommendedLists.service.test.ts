import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
} from '@nestjs/common'
import { convertVoterFileFilterToFilters } from '@/contacts/utils/voterFileFilter.utils'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import {
  calcRobocallAmountInCents,
  calcRobocallTotalInCents,
} from '@/shared/util/robocallPricing.util'
import { calcTextAmountInCents } from '@/shared/util/textPricing.util'
import type { VoterFilterBase } from '@/shared/schemas/voterFilterBase.schema'
import type { FilterData } from '@/peopleDb/schemas/filters.schema'
import { DOOR_PRECINCT_COUNT } from '@/peopleDb/databricks/databricksRecommendedListsSql.util'
import type { DbxDistrict } from '@/peopleDb/databricks/databricksVoterSql.util'
import { ElectionCode } from '@/elections/types/elections.types'
import type { Campaign, Organization } from '../../generated/prisma'
import { VOTE_GOAL_FLOOR_SHARE } from '../recommendedLists.consts'
import { RecommendedListsService } from './recommendedLists.service'

const DISTRICT_ID = '11111111-2222-3333-4444-555555555555'
const RACE_ID = 'br-race-hash'
const VOTES_NEEDED = 4_000
// The floor every non-exempt variant is held to, derived rather than
// restated so a change to the share moves every expectation with it.
const FLOOR = VOTES_NEEDED * VOTE_GOAL_FLOOR_SHARE

const organization = { slug: 'win-org' } as Organization
const electedOffice = { slug: 'eo-town-council' } as Organization
const campaign = {
  id: 42,
  details: { raceId: RACE_ID },
} as unknown as Campaign

const district: DbxDistrict = {
  districtId: DISTRICT_ID,
  state: 'PA',
  districtType: 'Congressional_District',
  districtName: '12',
  useVoterOnlyPath: false,
  dataset: { base: 'voters' },
  table: 'goodparty_data_catalog.mart_gp_api.gp_api_voters',
}

const rankedPrecincts = (count: number) =>
  Array.from({ length: count }, (_unused, index) => ({
    county: 'ALLEGHENY',
    precinct: `P${index}`,
    voters: 100,
  }))

// A variant asking for supporters and nobody else — the shape the registry's
// `supporterBased` flag marks, used here to key a mock on the id'd-supporter
// universes without naming variants.
const isSupporterUniverse = (filter: VoterFilterBase) =>
  filter.supportStatus?.length === 1 && filter.supportStatus[0] === 'supporter'

describe('RecommendedListsService.recommend', () => {
  let resolveEligibleDistrict: ReturnType<typeof vi.fn>
  let resolveSavedFilterForQuery: ReturnType<typeof vi.fn>
  let bucketForCampaign: ReturnType<typeof vi.fn>
  let findByOrganizationSlug: ReturnType<typeof vi.fn>
  let resolveDistrict: ReturnType<typeof vi.fn>
  let countsForFilters: ReturnType<typeof vi.fn>
  let rankPrecincts: ReturnType<typeof vi.fn>
  let getRaceContext: ReturnType<typeof vi.fn>
  let fetchMilestones: ReturnType<typeof vi.fn>
  let resolveOffer: ReturnType<typeof vi.fn>
  let service: RecommendedListsService

  // Every count comes back from one read now, so a test that only cares about
  // a variant's size sets it for every scope the read is handed.
  const countEveryVariant = (count: number) =>
    countsForFilters.mockImplementation(
      async (_district: DbxDistrict, scopes: unknown[]) =>
        scopes.map(() => ({ count })),
    )

  // The id'd-supporter universes are the ones whose resolution carries an
  // idOverrides set, which is how these tests tell them apart from the
  // exclusion-list variants without naming either.
  const countEveryVariantUnlessSupporter = (
    supporterCount: number,
    otherCount: number,
  ) =>
    countsForFilters.mockImplementation(
      async (
        _district: DbxDistrict,
        scopes: Array<{ idOverrides?: { include: string[] } }>,
      ) =>
        scopes.map(({ idOverrides }) => ({
          count: idOverrides ? supporterCount : otherCount,
        })),
    )

  beforeEach(() => {
    resolveEligibleDistrict = vi.fn().mockResolvedValue({
      districtId: DISTRICT_ID,
      dataset: { base: 'voters' },
    })
    // The real conversion, so the FilterData each count receives is the
    // one the variant's own universe produces and a test can key on it.
    resolveSavedFilterForQuery = vi.fn(
      async (_organization: Organization, filter: VoterFilterBase) => ({
        filters: convertVoterFileFilterToFilters(filter),
        empty: false,
      }),
    )
    bucketForCampaign = vi.fn().mockResolvedValue(null)
    findByOrganizationSlug = vi.fn().mockResolvedValue([])
    resolveDistrict = vi.fn().mockResolvedValue(district)
    // Every variant's count comes from one read now, so the mock answers for
    // every scope it is handed. `countEveryVariant` is how a test sets a flat
    // size across them.
    countsForFilters = vi.fn(
      async (_district: DbxDistrict, scopes: unknown[]) =>
        scopes.map(() => ({ count: 2_000 })),
    )
    rankPrecincts = vi.fn().mockResolvedValue({
      precincts: rankedPrecincts(DOOR_PRECINCT_COUNT),
      totalVoters: 100 * DOOR_PRECINCT_COUNT,
    })
    // A November general by default, so the propensity band these tests
    // assert on is the wide one.
    getRaceContext = vi.fn().mockResolvedValue({
      winNumberEffective: VOTES_NEEDED,
      electionCode: ElectionCode.General,
    })
    fetchMilestones = vi.fn().mockResolvedValue(null)
    // Not offered unless a test says so.
    resolveOffer = vi.fn().mockResolvedValue(null)

    service = new RecommendedListsService(
      {
        resolveEligibleDistrict,
        resolveSavedFilterForQuery,
        affinityColumnFor: vi.fn().mockResolvedValue(undefined),
      } as never,
      { bucketForCampaign } as never,
      { findByOrganizationSlug } as never,
      {
        resolveDistrict,
        countsForFilters,
        rankPrecincts,
      } as never,
      { getRaceContext } as never,
      { fetchMilestones } as never,
      { resolveOffer } as never,
      createMockLogger(),
    )
  })

  it('resolves the district against the people table the org reads', async () => {
    resolveEligibleDistrict.mockResolvedValue({
      districtId: DISTRICT_ID,
      dataset: { base: 'constituents' },
    })

    await service.recommend(organization, campaign, 'sms', 'introduce')

    expect(resolveDistrict).toHaveBeenCalledWith(DISTRICT_ID, {
      base: 'constituents',
    })
  })

  it('omits ideology variants when the campaign has no bucket', async () => {
    const results = await service.recommend(
      organization,
      campaign,
      'sms',
      'persuade',
    )

    expect(results.map((result) => result.variant)).toEqual([
      'persuadeAffinity',
      'persuadeUndecided',
    ])
  })

  it('includes ideology variants when the campaign has a bucket', async () => {
    bucketForCampaign.mockResolvedValue('progressive')

    const results = await service.recommend(
      organization,
      campaign,
      'sms',
      'persuade',
    )
    const ideology = results.find(
      (result) => result.variant === 'persuadeIdeology',
    )

    // `progressive` is the product's word; `Liberal` is the mart column's,
    // and the filter has to carry the column's.
    expect(ideology?.filter.ideologyLiberal).toBe(true)
    expect(ideology?.copy.title).toBe('Voters who may lean progressive')
  })

  it('returns variants in registry display order', async () => {
    bucketForCampaign.mockResolvedValue('progressive')

    const results = await service.recommend(
      organization,
      campaign,
      'sms',
      'persuade',
    )

    expect(results.map((result) => result.variant)).toEqual([
      'persuadeAffinity',
      'persuadeIdeology',
      'persuadeUndecided',
    ])
  })

  describe('the early-vote window on the global set', () => {
    const datedCampaign = {
      ...campaign,
      details: { raceId: RACE_ID, electionDate: '2026-11-03' },
    } as unknown as Campaign

    const atDay = (day: string) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(`${day}T12:00:00Z`))
    }

    afterEach(() => {
      vi.useRealTimers()
    })

    it('ranks early vote right after introduce while early voting is open', async () => {
      atDay('2026-10-16')
      fetchMilestones.mockResolvedValue({
        voter_registration: null,
        early_voting: { start: '2026-09-24', end: '2026-11-02' },
        request_ballot: null,
      })

      const results = await service.recommend(
        organization,
        datedCampaign,
        null,
        null,
      )

      expect(fetchMilestones).toHaveBeenCalledWith(RACE_ID)
      expect(results.slice(0, 3).map((result) => result.variant)).toEqual([
        'introNeverIded',
        'earlyVoteSupporters',
        'earlyVoteAffinity',
      ])
    })

    it('leaves early vote out before the window opens', async () => {
      atDay('2026-10-16')
      fetchMilestones.mockResolvedValue(null)

      const results = await service.recommend(
        organization,
        datedCampaign,
        null,
        null,
      )

      expect(results.some((result) => result.intent === 'earlyVote')).toBe(
        false,
      )
    })

    it('never gates a request that names the early-vote intent', async () => {
      atDay('2026-06-01')

      const results = await service.recommend(
        organization,
        datedCampaign,
        'sms',
        'earlyVote',
      )

      expect(fetchMilestones).not.toHaveBeenCalled()
      expect(results.map((result) => result.variant)).toEqual([
        'earlyVoteSupporters',
        'earlyVoteAffinity',
      ])
    })
  })

  describe('the vote-goal size floor', () => {
    it('omits a variant one voter under a quarter of the vote goal', async () => {
      countEveryVariant(FLOOR - 1)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(results).toEqual([])
    })

    it('keeps a variant sitting exactly on a quarter of the vote goal', async () => {
      countEveryVariant(FLOOR)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(results).toHaveLength(1)
      expect(results[0]?.count).toBe(FLOOR)
    })

    // The case this change is for. 300 people cleared the old absolute floor
    // of 250 and shipped a card; against a 4,000-vote goal it is 7.5% of what
    // the race needs, and no longer worth one.
    it('omits a list that is comfortably over 250 but under the share', async () => {
      countEveryVariant(300)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(results).toEqual([])
    })

    // A door list is three precincts, so precinct size sets how big it is
    // and the race has nothing to say about it. Holding it to a race-wide
    // goal would suppress nearly every one.
    it('keeps a door list far under the share', async () => {
      rankPrecincts.mockResolvedValue({
        precincts: rankedPrecincts(3),
        totalVoters: 300,
      })

      const [first] = await service.recommend(
        organization,
        campaign,
        'doorKnocking',
        'introduce',
      )

      expect(first?.count).toBe(300)
    })

    // A supporter list is additive: it is always offered beside a bigger
    // recommendation for the same intent, so a small one is still useful.
    it('keeps a supporter variant far under the share', async () => {
      resolveSavedFilterForQuery.mockImplementation(
        async (_organization: Organization, filter: VoterFilterBase) => ({
          filters: convertVoterFileFilterToFilters(filter),
          empty: false,
          // Carried through so the count mock below can tell the supporter
          // universe apart from the exclusion-list one.
          idOverrides: isSupporterUniverse(filter)
            ? { include: ['supporter-1'] }
            : undefined,
        }),
      )
      countEveryVariantUnlessSupporter(300, 2_000)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        'event',
      )

      expect(results.map((result) => [result.variant, result.count])).toEqual([
        ['eventSupporters', 300],
        ['eventAffinity', 2_000],
      ])
    })

    // No floor is not the same as no minimum: an exempt variant with nobody
    // in it is still dropped, because a card offering nobody is worse than
    // no card. `resolved.empty` does not cover this — the campaign has
    // supporters, none of whom carry a cell phone.
    it('drops an exempt supporter variant that counts zero', async () => {
      resolveSavedFilterForQuery.mockImplementation(
        async (_organization: Organization, filter: VoterFilterBase) => ({
          filters: convertVoterFileFilterToFilters(filter),
          empty: false,
          idOverrides: isSupporterUniverse(filter)
            ? { include: ['supporter-1'] }
            : undefined,
        }),
      )
      countEveryVariantUnlessSupporter(0, 2_000)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        'event',
      )

      expect(results.map((result) => result.variant)).toEqual(['eventAffinity'])
    })

    it('drops an exempt door variant with nobody in it', async () => {
      rankPrecincts.mockResolvedValue({ precincts: [], totalVoters: 0 })

      const results = await service.recommend(
        organization,
        campaign,
        'doorKnocking',
        'introduce',
      )

      expect(results).toEqual([])
    })

    // Nothing to take a share of, so there is nothing to hold the list to.
    // A race we cannot price still gets its recommendations.
    it('applies no floor when the vote goal cannot be resolved', async () => {
      getRaceContext.mockRejectedValue(new Error('election-api down'))
      countEveryVariant(3)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(results).toHaveLength(1)
      expect(results[0]?.count).toBe(3)
    })

    it('applies no floor when the campaign has no raceId', async () => {
      countEveryVariant(3)

      const results = await service.recommend(
        organization,
        { id: 42, details: {} } as unknown as Campaign,
        'sms',
        'introduce',
      )

      expect(getRaceContext).not.toHaveBeenCalled()
      expect(results).toHaveLength(1)
    })

    // A zero or negative win number is not a vote goal, and treating it as
    // one makes every list pass a floor of zero while reporting an infinite
    // or negative share.
    it('treats a non-positive win number as no vote goal', async () => {
      getRaceContext.mockResolvedValue({
        winNumberEffective: 0,
        electionCode: ElectionCode.General,
      })
      countEveryVariant(3)

      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(first?.count).toBe(3)
      expect(first).not.toHaveProperty('voteGoalShare')
    })

    it('still empties when every variant is merely too small', async () => {
      bucketForCampaign.mockResolvedValue('progressive')
      countEveryVariant(FLOOR - 1)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        'persuade',
      )

      expect(results).toEqual([])
    })
  })

  describe('voteGoalShare', () => {
    it('divides the count by the vote goal', async () => {
      countEveryVariant(2_500)

      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(getRaceContext).toHaveBeenCalledWith(RACE_ID)
      expect(first?.voteGoalShare).toBeCloseTo(2_500 / VOTES_NEEDED, 10)
    })

    // A list can hold several times the votes a race needs, so the share is
    // not a percentage of anything and must not be clamped.
    it('reports a share above one rather than clamping it', async () => {
      countEveryVariant(VOTES_NEEDED * 3)

      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(first?.voteGoalShare).toBe(3)
    })

    // Field-level rather than a partial match: `voteGoalShare` has to be
    // absent, not null, and an extra key here is invisible to toMatchObject.
    it('omits voteGoalShare entirely when the vote goal fails', async () => {
      getRaceContext.mockRejectedValue(new Error('election-api down'))

      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(Object.keys(first ?? {}).sort()).toEqual([
        'copy',
        'count',
        'estimatedCostCents',
        'existingFilterId',
        'filter',
        'intent',
        'variant',
      ])
    })

    // One election-api round trip per request, not one per variant.
    it('resolves the vote goal once for a three-variant intent', async () => {
      bucketForCampaign.mockResolvedValue('progressive')

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        'persuade',
      )

      expect(results).toHaveLength(3)
      expect(getRaceContext).toHaveBeenCalledTimes(1)
    })
  })

  describe('estimatedCostCents', () => {
    it('prices an sms list at the text rate the checkout charges', async () => {
      countEveryVariant(2_000)

      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(first?.estimatedCostCents).toBe(calcTextAmountInCents(2_000))
      expect(first?.estimatedCostCents).toBe(7_000)
    })

    // The calls portion alone. The $2 caller-ID number fee is charged once
    // per run, not per contact, and no pre-purchase screen shows it in an
    // estimate — so pricing off the total would make this card the only
    // surface that disagrees with the robocall review step.
    it('prices a robocall list per call, without the number fee', async () => {
      countEveryVariant(2_000)

      const [first] = await service.recommend(
        organization,
        campaign,
        'robocall',
        'introduce',
      )

      expect(first?.estimatedCostCents).toBe(calcRobocallAmountInCents(2_000))
      expect(first?.estimatedCostCents).toBe(9_000)
      expect(first?.estimatedCostCents).not.toBe(
        calcRobocallTotalInCents(2_000),
      )
    })

    // Volunteer-run, so there is no per-contact price to report. Absent
    // rather than zero: a "$0" on the card reads as "free" where the truth
    // is "not applicable". Key-level, because a zero would slip past a
    // partial match.
    it('omits the cost entirely for phone banking', async () => {
      const [first] = await service.recommend(
        organization,
        campaign,
        'phoneBanking',
        'introduce',
      )

      expect(Object.keys(first ?? {}).sort()).toEqual([
        'copy',
        'count',
        'existingFilterId',
        'filter',
        'intent',
        'variant',
        'voteGoalShare',
      ])
    })

    it('omits the cost entirely for door knocking', async () => {
      const [first] = await service.recommend(
        organization,
        campaign,
        'doorKnocking',
        'introduce',
      )

      expect(Object.keys(first ?? {}).sort()).toEqual([
        'copy',
        'count',
        'existingFilterId',
        'filter',
        'intent',
        'variant',
        'voteGoalShare',
      ])
    })

    // The count the price is computed from is the channel-refined one: the
    // filter already carries `hasCellPhone`, so the number the candidate is
    // quoted is what it costs to text the people who can be texted, not the
    // whole universe.
    it('prices the channel-refined count, not the raw universe', async () => {
      countsForFilters.mockImplementation(
        async (
          _district: DbxDistrict,
          scopes: Array<{ filters: FilterData }>,
        ) =>
          scopes.map(({ filters }) => ({
            count: filters.filters.includes('hasCellPhone') ? 1_000 : 9_999,
          })),
      )

      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(first?.count).toBe(1_000)
      expect(first?.estimatedCostCents).toBe(calcTextAmountInCents(1_000))
    })
  })

  describe('the concurrent fan-out', () => {
    // The vote goal gates the size floor, so it has to land before the
    // counts — but it is an election-api round trip and nothing else in the
    // first hop waits on it. Resolving it serially in front would show up
    // here as a peak of one.
    it('resolves the vote goal alongside the district lookup', async () => {
      let inFlight = 0
      let peak = 0
      const track = async <Value>(value: Value): Promise<Value> => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 1))
        inFlight -= 1
        return value
      }
      resolveEligibleDistrict.mockImplementation(() =>
        track({ districtId: DISTRICT_ID, dataset: { base: 'voters' } }),
      )
      getRaceContext.mockImplementation(() =>
        track({
          winNumberEffective: VOTES_NEEDED,
          electionCode: ElectionCode.General,
        }),
      )

      await service.recommend(organization, campaign, 'sms', 'introduce')

      expect(peak).toBe(2)
    })

    // The counts used to go out one statement per variant, which put a page
    // view's whole fan-out on the warehouse at once. They now share one scan,
    // so the read has to be asked once and carry every variant.
    it('sizes every variant from a single count read', async () => {
      bucketForCampaign.mockResolvedValue('progressive')

      await service.recommend(organization, campaign, 'sms', 'persuade')

      expect(countsForFilters).toHaveBeenCalledTimes(1)
      expect(countsForFilters.mock.calls[0]?.[1]).toHaveLength(3)
    })
  })

  it('returns the existing filter id when the list exists', async () => {
    findByOrganizationSlug.mockResolvedValue([
      {
        id: 77,
        // Same universe, arrays written the other way round: the dedupe
        // compares normalized payloads, not stored order.
        voterStatus: ['Likely', 'Super'],
        supportStatus: ['unknown'],
        votedStatus: ['unknown'],
        hasCellPhone: true,
        activityConditions: [],
      },
    ])

    const [first] = await service.recommend(
      organization,
      campaign,
      'sms',
      'introduce',
    )

    expect(first?.existingFilterId).toBe(77)
  })

  // A list the candidate built in the CRM stores propensity as the
  // `audience*Voters` booleans, never as a `voterStatus` array — that column
  // is only populated by a recommendation-derived create. The converter
  // emits the same payload from either spelling, which is the whole reason
  // dedupe compares payloads; nothing pinned that until here.
  it('matches a saved list storing the same universe as booleans', async () => {
    findByOrganizationSlug.mockResolvedValue([
      {
        id: 78,
        audienceSuperVoters: true,
        audienceLikelyVoters: true,
        supportStatus: ['unknown'],
        votedStatus: ['unknown'],
        hasCellPhone: true,
        activityConditions: [],
      },
    ])

    const [first] = await service.recommend(
      organization,
      campaign,
      'sms',
      'introduce',
    )

    expect(first?.existingFilterId).toBe(78)
  })

  // A list saved before recommendations left out voters who already voted
  // still holds them, so it is a different audience and must not be reused.
  it('does not match a list that still includes voters who voted', async () => {
    findByOrganizationSlug.mockResolvedValue([
      {
        id: 80,
        voterStatus: ['Super', 'Likely'],
        supportStatus: ['unknown'],
        hasCellPhone: true,
        activityConditions: [],
      },
    ])

    const [first] = await service.recommend(
      organization,
      campaign,
      'sms',
      'introduce',
    )

    expect(first?.existingFilterId).toBeNull()
  })

  // The over-match the loaded `activityConditions` relation exists to
  // prevent: same universe, one extra condition, and it is a different
  // list. A saved row read without the relation looks condition-free and
  // would hand this candidate someone else's audience.
  it('does not match a list differing only by a condition', async () => {
    findByOrganizationSlug.mockResolvedValue([
      {
        id: 79,
        voterStatus: ['Super', 'Likely'],
        supportStatus: ['unknown'],
        hasCellPhone: true,
        activityConditions: [
          { outreachType: 'sms', outreachId: null, actions: ['delivered'] },
        ],
      },
    ])

    const [first] = await service.recommend(
      organization,
      campaign,
      'sms',
      'introduce',
    )

    expect(first?.existingFilterId).toBeNull()
  })

  it('returns a null existing id when nothing matches', async () => {
    findByOrganizationSlug.mockResolvedValue([
      {
        id: 78,
        voterStatus: ['Super'],
        supportStatus: ['supporter'],
        activityConditions: [],
      },
    ])

    const [first] = await service.recommend(
      organization,
      campaign,
      'sms',
      'introduce',
    )

    expect(first?.existingFilterId).toBeNull()
  })

  // Scope resolution is still one draft at a time, so a variant whose own
  // resolution fails still costs only its card.
  it('drops a variant whose own resolution fails, keeping the others', async () => {
    bucketForCampaign.mockResolvedValue('progressive')
    resolveSavedFilterForQuery.mockImplementation(
      async (_organization: Organization, filter: VoterFilterBase) => {
        if (filter.independentAffinity !== undefined) {
          throw new Error('contact statuses are unavailable')
        }
        return {
          filters: convertVoterFileFilterToFilters(filter),
          empty: false,
        }
      },
    )

    const results = await service.recommend(
      organization,
      campaign,
      'sms',
      'persuade',
    )

    expect(results.map((result) => result.variant)).toEqual([
      'persuadeIdeology',
      'persuadeUndecided',
    ])
  })

  // A count that fails on its own costs only its card; the other variants
  // still come back from their own reads.
  it('drops a variant whose count fails, keeping the others', async () => {
    bucketForCampaign.mockResolvedValue('progressive')
    countsForFilters.mockImplementation(
      async (_district: DbxDistrict, scopes: Array<{ filters: FilterData }>) =>
        scopes.map(({ filters }) =>
          filters.filters.includes('independentAffinity')
            ? { error: new GatewayTimeoutException('slow variant timed out') }
            : { count: 2_000 },
        ),
    )

    const results = await service.recommend(
      organization,
      campaign,
      'sms',
      'persuade',
    )

    expect(results.map((result) => result.variant)).toEqual([
      'persuadeIdeology',
      'persuadeUndecided',
    ])
  })

  // A warehouse outage nulls every variant. Returning [] for that is the
  // service telling a candidate they have no recommendations, which is a
  // different claim from "we could not look".
  it('rethrows when every variant fails, rather than emptying', async () => {
    bucketForCampaign.mockResolvedValue('progressive')
    const outage = new BadGatewayException('Voter data is unavailable')
    countsForFilters.mockRejectedValue(outage)

    await expect(
      service.recommend(organization, campaign, 'sms', 'persuade'),
    ).rejects.toBe(outage)
  })

  it('rethrows when every variant count fails, rather than emptying', async () => {
    bucketForCampaign.mockResolvedValue('progressive')
    const outage = new GatewayTimeoutException('slow variant timed out')
    countsForFilters.mockImplementation(
      async (_district: DbxDistrict, scopes: unknown[]) =>
        scopes.map(() => ({ error: outage })),
    )

    await expect(
      service.recommend(organization, campaign, 'sms', 'persuade'),
    ).rejects.toBe(outage)
  })

  // The near miss the equality check let through. `event` has a
  // support-status variant that resolves to nobody (a Postgres answer, which
  // an outage does not touch), so a failure count of one against two drafts
  // is still a total warehouse failure — there is nothing to show.
  it('rethrows when the only surviving draft was a Postgres null', async () => {
    const outage = new BadGatewayException('Voter data is unavailable')
    // eventSupporters asks for supporters and nobody else, so a campaign
    // with no logged support answers resolves it to nobody; eventAffinity's
    // support clause is an exclusion and still resolves.
    resolveSavedFilterForQuery.mockImplementation(
      async (_organization: Organization, filter: VoterFilterBase) =>
        isSupporterUniverse(filter)
          ? { filters: {}, empty: true }
          : { filters: convertVoterFileFilterToFilters(filter), empty: false },
    )
    countsForFilters.mockRejectedValue(outage)

    await expect(
      service.recommend(organization, campaign, 'sms', 'event'),
    ).rejects.toBe(outage)
  })

  it('omits a variant whose support status resolves to nobody', async () => {
    resolveSavedFilterForQuery.mockResolvedValue({
      filters: {},
      empty: true,
    })

    const results = await service.recommend(
      organization,
      campaign,
      'sms',
      'introduce',
    )

    expect(results).toEqual([])
    expect(countsForFilters).not.toHaveBeenCalled()
  })

  // The classifier is an LLM call, and `introduce` has no variant that could
  // use a bucket — so asking for one buys nothing on the intent every flow
  // opens on.
  it('does not classify ideology for an intent with no ideology variant', async () => {
    await service.recommend(organization, campaign, 'sms', 'introduce')

    expect(bucketForCampaign).not.toHaveBeenCalled()
  })

  it('classifies ideology for an intent that has an ideology variant', async () => {
    await service.recommend(organization, campaign, 'sms', 'persuade')

    expect(bucketForCampaign).toHaveBeenCalledWith(campaign.id)
  })

  it('returns nothing for an intent with no variants', async () => {
    const results = await service.recommend(organization, campaign, 'sms', null)

    expect(results).toEqual([])
    expect(resolveEligibleDistrict).not.toHaveBeenCalled()
    expect(getRaceContext).not.toHaveBeenCalled()
  })

  it('refuses an elected-office org rather than emptying', async () => {
    await expect(
      service.recommend(electedOffice, campaign, 'sms', 'introduce'),
    ).rejects.toBeInstanceOf(BadRequestException)

    expect(resolveEligibleDistrict).not.toHaveBeenCalled()
  })

  it('names the intent each recommendation belongs to', async () => {
    const results = await service.recommend(
      organization,
      campaign,
      'sms',
      'persuade',
    )

    expect(results.map((result) => result.intent)).toEqual([
      'persuade',
      'persuade',
    ])
  })

  // The voter data page asks for the universes themselves, before any
  // channel has been picked: no contactability cut, no price, every intent.
  describe('global mode (no channel)', () => {
    it('returns every intent, deduped, with no contactability filter', async () => {
      const results = await service.recommend(
        organization,
        campaign,
        null,
        null,
      )

      // earlyVoteSupporters duplicates eventSupporters and earlyVoteAffinity
      // duplicates persuadeAffinity (docs/features/recommended-lists.md), so
      // the page shows each distinct universe once, under its first intent.
      expect(results.map((result) => result.variant)).toEqual([
        'introNeverIded',
        'persuadeAffinity',
        'persuadeUndecided',
        'eventSupporters',
        'eventAffinity',
        'electionDaySupporters',
        'electionDayAffinity',
      ])
      for (const result of results) {
        expect(result.filter.hasCellPhone).toBeUndefined()
        expect(result.filter.hasAnyPhone).toBeUndefined()
        expect(result.filter.precincts).toBeUndefined()
        expect(result.estimatedCostCents).toBeUndefined()
      }
    })

    it('carries each variant intent', async () => {
      const results = await service.recommend(
        organization,
        campaign,
        null,
        null,
      )

      expect(
        results.find((result) => result.variant === 'electionDayAffinity')
          ?.intent,
      ).toBe('electionDay')
    })

    it('still holds non-exempt variants to the vote-goal floor', async () => {
      countEveryVariant(FLOOR - 1)

      const results = await service.recommend(
        organization,
        campaign,
        null,
        null,
      )

      expect(results.map((result) => result.variant)).toEqual([
        'eventSupporters',
        'electionDaySupporters',
      ])
    })

    it('narrows to one intent when asked', async () => {
      const results = await service.recommend(
        organization,
        campaign,
        null,
        'electionDay',
      )

      expect(results.map((result) => result.variant)).toEqual([
        'electionDaySupporters',
        'electionDayAffinity',
      ])
    })

    it('classifies ideology, since three intents carry an ideology variant', async () => {
      await service.recommend(organization, campaign, null, null)

      expect(bucketForCampaign).toHaveBeenCalledTimes(1)
    })
  })

  // A flow arriving from the voter data page carries one variant and its own
  // channel; the intent the candidate later picks must not hide it.
  describe('a single variant', () => {
    it('returns only that variant, cut for the channel', async () => {
      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
        'electionDayAffinity',
      )

      expect(results).toHaveLength(1)
      expect(results[0]?.variant).toBe('electionDayAffinity')
      expect(results[0]?.intent).toBe('electionDay')
      expect(results[0]?.filter.hasCellPhone).toBe(true)
      expect(results[0]?.estimatedCostCents).toBe(calcTextAmountInCents(2_000))
    })

    it('ranks precincts for a door-knocking variant', async () => {
      const results = await service.recommend(
        organization,
        campaign,
        'doorKnocking',
        null,
        'persuadeAffinity',
      )

      expect(results[0]?.filter.precincts).toHaveLength(DOOR_PRECINCT_COUNT)
      expect(countsForFilters).not.toHaveBeenCalled()
    })

    // The candidate already chose this list on the voter data page, where
    // its global count cleared the floor. The channel cut can take it under
    // the floor (SMS keeps 58%-74% of a list), and dropping it here would open
    // the flow with nothing — the one thing a carried preselection must not do.
    it('is held to no size floor, only the zero check', async () => {
      countEveryVariant(FLOOR - 1)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        null,
        'persuadeAffinity',
      )

      expect(results.map((result) => result.variant)).toEqual([
        'persuadeAffinity',
      ])
    })

    it('still drops a variant that counts nobody', async () => {
      countEveryVariant(0)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        null,
        'persuadeAffinity',
      )

      expect(results).toEqual([])
    })

    it('returns nothing for an ideology variant with no bucket', async () => {
      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        null,
        'persuadeIdeology',
      )

      expect(results).toEqual([])
    })
  })

  // The voter data page downloads a recommendation it has not saved, so the
  // route needs the universe itself, not a sized card.
  describe('globalFilterFor', () => {
    it('returns the global universe with no contactability cut', async () => {
      const filter = await service.globalFilterFor(
        organization,
        campaign,
        'persuadeAffinity',
      )

      expect(filter).toEqual({
        voterStatus: ['Super', 'Likely'],
        independentAffinity: true,
        votedStatus: ['unknown'],
      })
      expect(countsForFilters).not.toHaveBeenCalled()
    })

    it('returns null for an ideology variant with no bucket', async () => {
      const filter = await service.globalFilterFor(
        organization,
        campaign,
        'persuadeIdeology',
      )

      expect(filter).toBeNull()
    })

    it('refuses an elected-office org', async () => {
      await expect(
        service.globalFilterFor(electedOffice, campaign, 'persuadeAffinity'),
      ).rejects.toBeInstanceOf(BadRequestException)
    })
  })

  describe('door knocking', () => {
    it('takes the count from the ranking, not a second query', async () => {
      rankPrecincts.mockResolvedValue({
        precincts: rankedPrecincts(3),
        totalVoters: 6_000,
      })

      const [first] = await service.recommend(
        organization,
        campaign,
        'doorKnocking',
        'introduce',
      )

      expect(first?.count).toBe(6_000)
      expect(first?.filter.precincts).toEqual([
        'ALLEGHENY|P0',
        'ALLEGHENY|P1',
        'ALLEGHENY|P2',
      ])
      expect(countsForFilters).not.toHaveBeenCalled()
    })

    // The whole door rule, and the mutation it guards: a district-wide
    // fallback, or any second read, would show up here as an extra call and
    // hand a canvasser the district instead of three precincts.
    it('reads the ranking once and never widens or falls back', async () => {
      rankPrecincts.mockResolvedValue({
        precincts: rankedPrecincts(1),
        totalVoters: 100,
      })

      const [first] = await service.recommend(
        organization,
        campaign,
        'doorKnocking',
        'introduce',
      )

      expect(rankPrecincts).toHaveBeenCalledTimes(1)
      // district, filters, idOverrides, affinityColumn: no widening argument.
      expect(rankPrecincts.mock.calls[0]).toHaveLength(4)
      expect(countsForFilters).not.toHaveBeenCalled()
      expect(first?.count).toBe(100)
      expect(first?.filter.precincts).toEqual(['ALLEGHENY|P0'])
    })
  })

  // The band is only correct if the race's own electorate reaches the filter
  // builder. These assert the wiring, not the band policy, which
  // recommendedListsUniverse.util.test.ts covers.
  describe('the propensity band follows the race electorate', () => {
    it('serves the November band to a November general', async () => {
      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(first?.filter.voterStatus).toEqual(['Super', 'Likely'])
    })

    it('narrows the band for an off-cycle race', async () => {
      getRaceContext.mockResolvedValue({
        winNumberEffective: VOTES_NEEDED,
        electionCode: ElectionCode.LocalOrMunicipal,
      })

      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(first?.filter.voterStatus).toEqual(['Super'])
    })

    // One election-api round-trip serves both the vote goal and the band.
    it('resolves the electorate and the vote goal from one call', async () => {
      await service.recommend(organization, campaign, 'sms', 'persuade')

      expect(getRaceContext).toHaveBeenCalledTimes(1)
      expect(getRaceContext).toHaveBeenCalledWith(RACE_ID)
    })

    // The documented fallback: an unresolved race keeps today's behaviour
    // rather than having its recommendations quietly narrowed.
    it('keeps the November band when election-api is unavailable', async () => {
      getRaceContext.mockRejectedValue(new Error('election-api down'))

      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(first?.filter.voterStatus).toEqual(['Super', 'Likely'])
    })

    it('keeps the November band when the race carries no election code', async () => {
      getRaceContext.mockResolvedValue({
        winNumberEffective: VOTES_NEEDED,
        electionCode: null,
      })

      const [first] = await service.recommend(
        organization,
        campaign,
        'sms',
        'introduce',
      )

      expect(first?.filter.voterStatus).toEqual(['Super', 'Likely'])
    })
  })

  describe('the free robocall offer', () => {
    const TREATMENT = ['ALLEGHENY|P1', 'ALLEGHENY|P3']

    it('serves the offer list on its treatment precincts, unpriced', async () => {
      resolveOffer.mockResolvedValue(TREATMENT)
      countEveryVariant(40)

      const results = await service.recommend(
        organization,
        campaign,
        'robocall',
        null,
        'freeOfferElectionEveRobocall',
      )

      expect(results).toHaveLength(1)
      expect(results[0]).toMatchObject({
        variant: 'freeOfferElectionEveRobocall',
        count: 40,
        filter: {
          hasLandline: true,
          votedStatus: ['unknown'],
          precincts: TREATMENT,
        },
      })
      expect(results[0]?.estimatedCostCents).toBeUndefined()
    })

    it('serves nothing when the campaign is not offered, reading nothing else', async () => {
      const results = await service.recommend(
        organization,
        campaign,
        'robocall',
        null,
        'freeOfferElectionEveRobocall',
      )

      expect(results).toEqual([])
      expect(resolveEligibleDistrict).not.toHaveBeenCalled()
      expect(findByOrganizationSlug).not.toHaveBeenCalled()
      expect(getRaceContext).not.toHaveBeenCalled()
      expect(countsForFilters).not.toHaveBeenCalled()
    })

    it('fails a request for the offer when the offer cannot resolve', async () => {
      resolveOffer.mockRejectedValue(new BadGatewayException('warehouse'))

      await expect(
        service.recommend(
          organization,
          campaign,
          'robocall',
          null,
          'freeOfferElectionEveRobocall',
        ),
      ).rejects.toThrow(BadGatewayException)
    })

    // An empty precinct filter would be the whole district, control half
    // included, so an empty treatment set is no offer at all.
    it('serves nothing when the treatment set is empty', async () => {
      resolveOffer.mockResolvedValue([])

      const variantRequest = await service.recommend(
        organization,
        campaign,
        'robocall',
        null,
        'freeOfferElectionEveRobocall',
      )
      const globalSet = await service.recommend(
        organization,
        campaign,
        null,
        null,
      )

      expect(variantRequest).toEqual([])
      expect(globalSet.map((result) => result.variant)).not.toContain(
        'freeOfferElectionEveRobocall',
      )
    })

    it('is never one of the election-day recommendations', async () => {
      resolveOffer.mockResolvedValue(TREATMENT)

      const results = await service.recommend(
        organization,
        campaign,
        'robocall',
        'electionDay',
      )

      expect(results.map((result) => result.variant)).not.toContain(
        'freeOfferElectionEveRobocall',
      )
      expect(resolveOffer).not.toHaveBeenCalled()
    })

    it('is never served on another channel', async () => {
      resolveOffer.mockResolvedValue(TREATMENT)

      const results = await service.recommend(
        organization,
        campaign,
        'sms',
        null,
        'freeOfferElectionEveRobocall',
      )

      expect(results).toEqual([])
      expect(resolveOffer).not.toHaveBeenCalled()
    })

    it('leads the voter data page set when offered', async () => {
      resolveOffer.mockResolvedValue(TREATMENT)

      const results = await service.recommend(
        organization,
        campaign,
        null,
        null,
      )

      expect(results[0]?.variant).toBe('freeOfferElectionEveRobocall')
    })

    it('drops out of the voter data page set when it cannot resolve', async () => {
      resolveOffer.mockRejectedValue(new BadGatewayException('warehouse'))

      const results = await service.recommend(
        organization,
        campaign,
        null,
        null,
      )

      expect(results.length).toBeGreaterThan(0)
      expect(results.map((result) => result.variant)).not.toContain(
        'freeOfferElectionEveRobocall',
      )
    })
  })
})
