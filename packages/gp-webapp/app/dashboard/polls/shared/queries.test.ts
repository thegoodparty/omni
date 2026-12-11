import { beforeEach, describe, expect, it } from 'vitest'
import { api } from 'helpers/test-utils/api-mocking'
import { districtStatsQueryOptions } from './queries'

// ENG-11792: the stats payload is parsed once, in this query, so every
// consumer (the contacts universe row, DistrictStatCard, CountsInfoModal,
// the poll gates) gets an error it already degrades instead of a body it
// formats field by field. These run the query function directly — the
// component-level consequence is covered in ListsIndex.test.tsx.

const VALID_STATS = {
  districtId: 'district-1',
  updatedAt: '2026-11-30T16:00:00.000Z',
  totalConstituents: 85696,
  totalConstituentsWithCellPhone: 60000,
  districtPopulation: null,
  buckets: {
    age: [{ label: '18-25', count: 100, percent: 0.1 }],
    homeowner: [],
    education: [],
    presenceOfChildren: [],
    estimatedIncomeRange: [],
  },
}

const runQuery = () => districtStatsQueryOptions.queryFn!({} as never)

beforeEach(() => {
  api.reset()
})

describe('districtStatsQueryOptions', () => {
  it('keeps the shared cache key the other contacts consumers read', () => {
    expect(districtStatsQueryOptions.queryKey).toEqual(['contacts-stats'])
  })

  it('resolves the parsed payload for a body that is the agreed shape', async () => {
    api.mock('GET /v1/contacts/stats', { status: 200, data: VALID_STATS })

    await expect(runQuery()).resolves.toMatchObject({
      districtId: 'district-1',
      totalConstituents: 85696,
    })
  })

  it('rejects a 200 whose body has no voter total', async () => {
    const { totalConstituents: _omitted, ...withoutTotal } = VALID_STATS
    api.mock('GET /v1/contacts/stats', {
      status: 200,
      data: withoutTotal as never,
    })

    await expect(runQuery()).rejects.toThrow()
  })

  it('rejects a 200 whose voter total is not a number', async () => {
    api.mock('GET /v1/contacts/stats', {
      status: 200,
      data: { ...VALID_STATS, totalConstituents: '85,696' } as never,
    })

    await expect(runQuery()).rejects.toThrow()
  })
})
