import { describe, expect, it } from 'vitest'
import {
  LATCH_AFTER_WEEKS,
  LATCH_BREAK_PCT,
  RECOVERY_PCT,
  densify,
  updateLatches,
  warehouseLastLoaded,
} from './okr-latch'
import { RETIREMENT_FLOOR_PCT } from './analytics-event-health'

const WATCHED = { 'Dashboard - Campaign Plan Viewed': 'win_active_candidates_30d' }
const KEY = 'Dashboard - Campaign Plan Viewed'
const W0 = new Date(Date.UTC(2026, 6, 6))

const weeks = (counts: number[]) =>
  counts.map(
    (n, index) => [new Date(W0.getTime() + 7 * index * 86_400_000), n] as [
      Date,
      number,
    ],
  )

const plusDays = (days: number) => new Date(W0.getTime() + days * 86_400_000)

describe('updateLatches', () => {
  it('does not latch on a single bad week', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 20]) }
    const state = updateLatches({}, series, WATCHED, plusDays(35))
    expect(state[KEY].latched).toBe(false)
    expect(state[KEY].consecutive).toBe(1)
  })

  it('latches on two consecutive bad weeks', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 20, 18]) }
    const state = updateLatches({}, series, WATCHED, plusDays(42))
    expect(state[KEY].latched).toBe(true)
  })

  it('stays latched after the rolling baseline absorbs the break', () => {
    const full = weeks([700, 680, 660, 690, 20, 18, 22, 19, 21, 20, 23, 18])
    let state = {}
    for (let week = 5; week <= 12; week += 1) {
      const sliced: Record<string, [Date, number][]> = {
        [KEY]: full.slice(0, week),
      }
      state = updateLatches(state, sliced, WATCHED, plusDays(7 * week))
    }
    const record = (state as Record<string, { latched: boolean; reference: number }>)[KEY]
    expect(record.latched).toBe(true)
    expect(record.reference).toBeGreaterThan(600)
  })

  it('clears on recovery', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 20, 18, 650]) }
    const prior = {
      [KEY]: {
        metric: 'win_active_candidates_30d',
        since: '2026-08-03',
        reference: 682.5,
        consecutive: 2,
        latched: true,
      },
    }
    const state = updateLatches(prior, series, WATCHED, plusDays(49))
    expect(KEY in state).toBe(false)
  })

  it('drops a leg the semantic layer no longer declares', () => {
    const prior = {
      'Old - Event': {
        metric: 'm',
        since: '2026-08-03',
        reference: 100,
        consecutive: 3,
        latched: true,
      },
    }
    expect(updateLatches(prior, {}, WATCHED, W0)).toEqual({})
  })

  it('does not clear a latch through elapsed time alone', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 20, 18]) }
    let state = updateLatches({}, series, WATCHED, plusDays(42))
    for (let extra = 1; extra < 20; extra += 1) {
      state = updateLatches(state, series, WATCHED, plusDays(42 + 7 * extra))
    }
    expect(state[KEY].latched).toBe(true)
  })

  it('never treats a stored zero reference as unset', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 0]) }
    const prior = {
      [KEY]: {
        metric: 'win_active_candidates_30d',
        since: '2026-06-01',
        reference: 0,
        consecutive: 1,
        latched: false,
      },
    }
    expect(KEY in updateLatches(prior, series, WATCHED, plusDays(35))).toBe(false)
  })

  it('never latches an all-zero series', () => {
    const series = { [KEY]: weeks([0, 0, 0, 0, 0]) }
    expect(KEY in updateLatches({}, series, WATCHED, plusDays(35))).toBe(false)
  })

  it('reports the first broken week of the run, and keeps it sticky', () => {
    const series = { [KEY]: weeks([700, 700, 10, 10, 8]) }
    const fresh = updateLatches({}, series, WATCHED, plusDays(35))
    expect(fresh[KEY].since).toBe(
      new Date(W0.getTime() + 14 * 86_400_000).toISOString().slice(0, 10),
    )

    const prior = {
      [KEY]: {
        metric: 'win_active_candidates_30d',
        since: '2026-06-15',
        reference: 355,
        consecutive: 2,
        latched: true,
      },
    }
    expect(updateLatches(prior, series, WATCHED, plusDays(35))[KEY].since).toBe(
      '2026-06-15',
    )
  })

  it('recounts consecutive from the series rather than a run counter', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 700, 20]) }
    const prior = {
      [KEY]: {
        metric: 'win_active_candidates_30d',
        since: '2026-08-10',
        reference: 682.5,
        consecutive: 1,
        latched: false,
      },
    }
    const state = updateLatches(prior, series, WATCHED, plusDays(42))
    expect(state[KEY].consecutive).toBe(1)
    expect(state[KEY].latched).toBe(false)
  })

  it('keeps a latch through a band week without moving the reference', () => {
    const prior = {
      [KEY]: {
        metric: 'win_active_candidates_30d',
        since: '2026-08-03',
        reference: 682.5,
        consecutive: 4,
        latched: true,
      },
    }
    const series = { [KEY]: weeks([700, 680, 660, 690, 20, 18, 22, 150]) }
    const state = updateLatches(prior, series, WATCHED, plusDays(56))
    expect(state[KEY].reference).toBe(682.5)
    expect(state[KEY].latched).toBe(true)
    expect(state[KEY].consecutive).toBe(0)
  })

  it('latches total silence and survives continued silence', () => {
    const raw = {
      [KEY]: weeks([700, 680, 660, 690]),
      'Some Other Event': weeks([50, 50, 50, 50, 50, 50, 50]),
    }
    const first = updateLatches({}, raw, WATCHED, plusDays(42))
    expect(first[KEY].latched).toBe(true)
    expect(first[KEY].consecutive).toBe(2)

    const second = updateLatches(first, raw, WATCHED, plusDays(49))
    expect(second[KEY].latched).toBe(true)
    expect(second[KEY].reference).toBe(first[KEY].reference)
  })

  it('holds an existing latch unchanged across a warehouse gap', () => {
    const prior = {
      [KEY]: {
        metric: 'win_active_candidates_30d',
        since: '2026-08-03',
        reference: 682.5,
        consecutive: 4,
        latched: true,
      },
    }
    expect(updateLatches(prior, {}, WATCHED, W0)[KEY]).toEqual(prior[KEY])
  })

  it('refreshes a renamed metric on a no-data run', () => {
    const prior = {
      [KEY]: {
        metric: 'an_old_renamed_metric',
        since: '2026-08-03',
        reference: 682.5,
        consecutive: 4,
        latched: true,
      },
    }
    const state = updateLatches(prior, {}, WATCHED, W0)
    expect(state[KEY].metric).toBe(WATCHED[KEY])
    expect(state[KEY].reference).toBe(682.5)
  })

  it('counts the trailing run, not every broken week', () => {
    const series = { [KEY]: weeks([700, 20, 18, 700, 700, 700, 20]) }
    const state = updateLatches({}, series, WATCHED, plusDays(49))
    expect(state[KEY].consecutive).toBe(1)
    expect(state[KEY].latched).toBe(false)
  })

  it('treats the break boundary as strict', () => {
    expect(KEY in updateLatches({}, { [KEY]: weeks([100, 100, 100, 100, 10]) }, WATCHED, plusDays(35))).toBe(
      false,
    )
    expect(KEY in updateLatches({}, { [KEY]: weeks([1000, 1000, 1000, 1000, 99]) }, WATCHED, plusDays(35))).toBe(
      true,
    )
  })

  it('degrades a malformed prior record instead of raising', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 20]) }
    const stringPrior = { [KEY]: 'corrupted' } as unknown as Record<string, never>
    expect(
      updateLatches(stringPrior, series, WATCHED, plusDays(35))[KEY].consecutive,
    ).toBe(1)

    const badRefPrior = {
      [KEY]: {
        metric: 'm',
        since: '2026-06-01',
        reference: 'not-a-number',
        consecutive: 1,
        latched: false,
      },
    } as unknown as Record<string, never>
    expect(
      updateLatches(badRefPrior, series, WATCHED, plusDays(35))[KEY].consecutive,
    ).toBe(1)
  })

  it('degrades a prior missing since instead of throwing', () => {
    const prior = {
      [KEY]: {
        metric: 'win_active_candidates_30d',
        reference: 682.5,
        consecutive: 4,
        latched: true,
      },
    } as unknown as Record<string, never>
    const series = { [KEY]: weeks([700, 680, 660, 690, 20, 18, 22, 150]) }
    expect(KEY in updateLatches(prior, series, WATCHED, plusDays(56))).toBe(false)
  })

  it('degrades an empty densify result instead of throwing', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 20]) }
    expect(KEY in updateLatches({}, series, WATCHED, W0)).toBe(false)
  })

  it('does not fabricate a break when nothing loaded the later weeks', () => {
    const series = { [KEY]: weeks([700, 700, 700, 700, 700, 700]) }
    expect(KEY in updateLatches({}, series, WATCHED, plusDays(56))).toBe(false)
  })

  it('latches leg-specific silence when other events have the later rows', () => {
    const series = {
      [KEY]: weeks([700, 700, 700, 700, 700, 700]),
      'Some Other Event': weeks([50, 50, 50, 50, 50, 50, 50, 50]),
    }
    const state = updateLatches({}, series, WATCHED, plusDays(56))
    expect(state[KEY].latched).toBe(true)
  })

  it('sees a ninety percent drop the shared retirement floor misses', () => {
    const series = { [KEY]: weeks([676, 677, 676, 677, 34]) }
    const state = updateLatches({}, series, WATCHED, plusDays(35))
    expect(state[KEY].reference).toBe(676.5)
    expect(state[KEY].consecutive).toBe(1)
    expect(34).toBeGreaterThan(RETIREMENT_FLOOR_PCT * 676.5)
  })

  it('keeps its thresholds distinct from the shared retirement floor', () => {
    expect(RETIREMENT_FLOOR_PCT).toBe(0.05)
    expect(LATCH_BREAK_PCT).toBe(0.1)
    expect(LATCH_BREAK_PCT).toBeGreaterThan(RETIREMENT_FLOOR_PCT)
    expect(RECOVERY_PCT).toBeGreaterThan(LATCH_BREAK_PCT)
    expect(LATCH_AFTER_WEEKS).toBe(2)
  })

  it('keeps the cross-repo keys the semantic catalog reads', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 20, 18]) }
    const record = updateLatches({}, series, WATCHED, plusDays(42))[KEY]
    for (const key of ['metric', 'since', 'latched']) {
      expect(Object.keys(record)).toContain(key)
    }
    expect(record.metric).toBe('win_active_candidates_30d')
    expect(record.latched).toBe(true)
    expect(record.since).toBe(
      new Date(W0.getTime() + 28 * 86_400_000).toISOString().slice(0, 10),
    )
  })

  it('carries the cross-repo keys on an unlatched record too', () => {
    const series = { [KEY]: weeks([700, 680, 660, 690, 20]) }
    const record = updateLatches({}, series, WATCHED, plusDays(35))[KEY]
    for (const key of ['metric', 'since', 'latched']) {
      expect(Object.keys(record)).toContain(key)
    }
    expect(record.latched).toBe(false)
  })
})

describe('warehouseLastLoaded', () => {
  it('reads the latest week any event has rows for', () => {
    expect(
      warehouseLastLoaded({
        a: weeks([1, 1, 1]),
        b: weeks([1, 1, 1, 1, 1]),
      }),
    ).toEqual(new Date(W0.getTime() + 28 * 86_400_000))
    expect(warehouseLastLoaded({})).toBeNull()
  })
})

describe('densify', () => {
  it('never fills backward past the first observed week', () => {
    const series = weeks([700, 0])
    expect(densify(series, plusDays(14), null)).toEqual(series)
    expect(
      densify(series, plusDays(14), null).length,
    ).toBe(2)
  })

  it('caps the fill at the last week any event loaded', () => {
    const raw = weeks([10])
    const capped = densify(raw, plusDays(56), weeks([1, 1])[1][0])
    expect(capped.at(-1)?.[0]).toEqual(weeks([1, 1])[1][0])
    expect(capped.map(([, n]) => n)).toEqual([10, 0])
  })
})
