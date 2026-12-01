import { describe, expect, it } from 'vitest'
import {
  CODE_CAPTURE_NOT_SAVED_NOTE,
  FindExistingOrdinancesOutputSchema,
} from './findExistingOrdinances.schema'
import { classifyOffice } from './ordinanceJurisdiction'

const base = {
  schema_version: 1 as const,
  jurisdiction: {
    state: 'VA',
    place: 'Fairfax',
    verified_evidence: 'Checked fairfaxva.gov and found no consolidated code',
  },
  code_found: false,
  code_source: null,
  confidence: 'low' as const,
  data_quality: 'not_found' as const,
  code_capture: {
    saved: false as const,
    files: [] as never[],
    note: CODE_CAPTURE_NOT_SAVED_NOTE,
  },
}

const parse = (overrides: Record<string, unknown>) =>
  FindExistingOrdinancesOutputSchema.safeParse({ ...base, ...overrides })

// The judge found a state seat return `not_found` alongside `confidence: high`,
// which reads as a proven absence. The output is refused at submit rather than
// published, because a pair of fields that contradict each other is worse than
// either field alone.
describe('the no-data confidence invariant', () => {
  it('refuses not_found with high confidence', () => {
    const result = parse({ confidence: 'high' })

    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error?.issues)).toContain(
      'not_found cannot be high confidence',
    )
  })

  it('allows not_found at medium and at low', () => {
    expect(parse({ confidence: 'medium' }).success).toBe(true)
    expect(parse({ confidence: 'low' }).success).toBe(true)
  })

  it('lets a found result carry high confidence', () => {
    expect(
      parse({
        code_found: true,
        confidence: 'high',
        data_quality: 'ok',
        code_source: {
          host_type: 'municode',
          url: 'https://library.municode.com/va/fairfax',
        },
      }).success,
    ).toBe(true)
  })
})

// The judge found runs conclude "no city website" and hand over nothing. A thin
// result still owes the reader what was checked, so a null pointer with empty
// evidence is refused.
describe('the thin-result pointer invariant', () => {
  it('refuses a thin result with no pointer and no evidence', () => {
    const result = parse({
      jurisdiction: { state: 'VA', place: 'Fairfax', verified_evidence: '  ' },
    })

    expect(result.success).toBe(false)
  })

  it('allows a thin result that names what was checked', () => {
    expect(parse({}).success).toBe(true)
  })

  it('allows a thin result that keeps the official page as its pointer', () => {
    expect(
      parse({
        code_source: {
          host_type: 'city_gov',
          url: 'https://www.fairfaxva.gov/government/city-code',
        },
      }).success,
    ).toBe(true)
  })
})

describe('the state-office hard stop', () => {
  it('is reachable from the input alone', () => {
    expect(classifyOffice('House of Delegates - District 12', null).kind).toBe(
      'state',
    )
  })
})
