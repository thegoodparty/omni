import { describe, expect, it } from 'vitest'
import { checkS2wLoadCounts } from './s2wCountCheck.util'

const result = (
  nContacts: number,
  skips: Partial<{
    nInvalid: number
    nDuplicates: number
    nOptOuts: number
    nNotSubscribed: number
    nLandlines: number
    nFilteredOut: number
  }> = {},
) => ({
  nContacts,
  nInvalid: 0,
  nDuplicates: 0,
  nOptOuts: 0,
  nNotSubscribed: 0,
  nLandlines: 0,
  nFilteredOut: 0,
  ...skips,
})

describe('checkS2wLoadCounts', () => {
  it('passes when every row is loaded or skipped for a reason', () => {
    expect(
      checkS2wLoadCounts(
        result(90, { nInvalid: 4, nOptOuts: 3, nLandlines: 3 }),
        100,
      ),
    ).toEqual({
      ok: true,
      loadedCount: 90,
      skips: {
        nInvalid: 4,
        nDuplicates: 0,
        nOptOuts: 3,
        nNotSubscribed: 0,
        nLandlines: 3,
        nFilteredOut: 0,
      },
    })
  })

  it('fails a load one row short of the CSV', () => {
    expect(checkS2wLoadCounts(result(98, { nInvalid: 1 }), 100)).toEqual({
      ok: false,
      reason: 'count_mismatch',
      loadedCount: 98,
    })
  })

  it('fails a load with more contacts than the CSV', () => {
    expect(checkS2wLoadCounts(result(101), 100)).toMatchObject({
      ok: false,
      reason: 'count_over',
    })
  })

  it('passes skips at exactly the ceiling', () => {
    expect(
      checkS2wLoadCounts(result(750, { nDuplicates: 250 }), 1000),
    ).toMatchObject({ ok: true, loadedCount: 750 })
  })

  it('fails skips just over the ceiling', () => {
    expect(
      checkS2wLoadCounts(result(749, { nDuplicates: 251 }), 1000),
    ).toMatchObject({ ok: false, reason: 'skips_over_ceiling' })
  })

  it('fails a load with nothing loaded', () => {
    expect(checkS2wLoadCounts(result(0, { nInvalid: 1 }), 1)).toMatchObject({
      ok: false,
      reason: 'skips_over_ceiling',
    })
  })
})
