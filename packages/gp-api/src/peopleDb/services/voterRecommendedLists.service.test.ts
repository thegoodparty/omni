import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VoterRecommendedListsService } from './voterRecommendedLists.service'
import type { DbxDistrict } from '../databricks/databricksVoterSql.util'
import type { FilterData } from '../schemas/filters.schema'

const DISTRICT_ID = '11111111-2222-3333-4444-555555555555'

const district: DbxDistrict = {
  districtId: DISTRICT_ID,
  state: 'PA',
  districtType: 'Congressional_District',
  districtName: '12',
  useVoterOnlyPath: false,
  dataset: { base: 'constituents' },
  table: 'goodparty_data_catalog.mart_gp_api.gp_api_constituents',
}

const filters: FilterData = {
  filters: ['voterStatus'],
  filterValues: { voterStatus: ['Super'] },
  filterOperators: {},
}

const idOverrides = { include: ['person-1'] }

describe('VoterRecommendedListsService', () => {
  let countsForFilters: ReturnType<typeof vi.fn>
  let rankPrecincts: ReturnType<typeof vi.fn>
  let resolveDistrict: ReturnType<typeof vi.fn>
  let measure: ReturnType<typeof vi.fn>
  let service: VoterRecommendedListsService

  beforeEach(() => {
    countsForFilters = vi.fn().mockResolvedValue([{ count: 400 }])
    rankPrecincts = vi.fn().mockResolvedValue({
      precincts: [],
      totalVoters: 0,
    })
    resolveDistrict = vi.fn().mockResolvedValue(district)
    measure = vi.fn((args: { read: () => Promise<number> }) => args.read())
    service = new VoterRecommendedListsService(
      {
        countsForFilters,
        rankPrecincts,
        resolveDistrict,
      } as never,
      { measure } as never,
    )
  })

  it('logs every variant count as one rec-counts read', async () => {
    const scopes = [
      { filters, idOverrides, affinityColumn: 'Indep_Openness_Haystaq' },
      { filters },
    ]

    await expect(
      service.countsForFilters(district, scopes as never),
    ).resolves.toEqual([{ count: 400 }])

    expect(measure).toHaveBeenCalledWith(
      expect.objectContaining({
        op: 'rec-counts',
        districtId: DISTRICT_ID,
        dataset: { base: 'constituents' },
      }),
    )
    expect(countsForFilters).toHaveBeenCalledWith(district, scopes)
  })

  it('emits no read line when there is no variant to size', async () => {
    await expect(service.countsForFilters(district, [])).resolves.toEqual([])
    expect(measure).not.toHaveBeenCalled()
    expect(countsForFilters).not.toHaveBeenCalled()
  })

  it('logs the ranking under rec-rank-precincts', async () => {
    await service.rankPrecincts(
      district,
      filters,
      idOverrides,
      'Indep_Openness_Haystaq',
    )

    expect(measure).toHaveBeenCalledWith(
      expect.objectContaining({
        op: 'rec-rank-precincts',
        districtId: DISTRICT_ID,
        dataset: { base: 'constituents' },
      }),
    )
    expect(rankPrecincts).toHaveBeenCalledWith(
      district,
      filters,
      idOverrides,
      'Indep_Openness_Haystaq',
    )
  })

  // District resolution hits the election database, not the warehouse, so it
  // deliberately emits no line — asserting that keeps a future "wrap
  // everything" edit from inventing a voter read that never touched the
  // warehouse and skewing the latency attribution.
  it('does not log a read for district resolution', async () => {
    await expect(
      service.resolveDistrict(DISTRICT_ID, { base: 'constituents' }),
    ).resolves.toBe(district)

    expect(resolveDistrict).toHaveBeenCalledWith(DISTRICT_ID, {
      base: 'constituents',
    })
    expect(measure).not.toHaveBeenCalled()
  })
})
