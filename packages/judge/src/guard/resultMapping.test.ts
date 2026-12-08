import { describe, expect, it } from 'vitest'
import {
  failsCheck,
  GuardOutcomes,
  mapGuardOutcome,
  worstOutcome,
} from './resultMapping'

describe('mapGuardOutcome', () => {
  it('words every outcome', () => {
    for (const outcome of [
      'no_suite_reached',
      'BETTER',
      'NO DIFFERENCE FOUND',
      'WORSE',
      'VOID',
      "CAN'T JUDGE",
      'judge crashed',
    ] as const) {
      expect(mapGuardOutcome(outcome).note.length).toBeGreaterThan(0)
    }
  })
})

describe('worstOutcome', () => {
  it('is no_suite_reached for an empty list', () => {
    expect(worstOutcome([])).toBe('no_suite_reached')
  })

  it("ranks a crash above WORSE above CAN'T JUDGE above the rest", () => {
    expect(worstOutcome(['BETTER', 'WORSE', 'judge crashed'])).toBe(
      'judge crashed',
    )
    expect(worstOutcome(['BETTER', "CAN'T JUDGE", 'WORSE'])).toBe('WORSE')
    expect(worstOutcome(['VOID', "CAN'T JUDGE", 'BETTER'])).toBe('VOID')
    expect(worstOutcome(['VOID', 'WORSE'])).toBe('WORSE')
    expect(worstOutcome(['NO DIFFERENCE FOUND', "CAN'T JUDGE"])).toBe(
      "CAN'T JUDGE",
    )
    expect(worstOutcome(['BETTER', 'NO DIFFERENCE FOUND'])).toBe(
      'NO DIFFERENCE FOUND',
    )
  })
})

describe('failsCheck', () => {
  it.each(
    GuardOutcomes.map((outcome) => [outcome, outcome === 'WORSE'] as const),
  )('%s fails the check: %s', (outcome, fails) => {
    expect(failsCheck(outcome)).toBe(fails)
  })

  it('fails on WORSE alone', () => {
    expect(GuardOutcomes.filter(failsCheck)).toEqual(['WORSE'])
  })
})
