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

// A thin result is legitimate: the honest lesser artifact still carries the
// official city page as its pointer, and a null pointer with a named check is
// allowed too. `verified_evidence` is the one field that may not be empty, which
// the field's own `.min(1)` enforces — there is no separate thin-result refine.
describe('a thin result', () => {
  it('is refused only when verified_evidence is blank', () => {
    expect(
      parse({
        jurisdiction: {
          state: 'VA',
          place: 'Fairfax',
          verified_evidence: '  ',
        },
      }).success,
    ).toBe(false)
  })

  it('is allowed with a null pointer and a named check', () => {
    expect(parse({}).success).toBe(true)
  })

  it('is allowed with the official page kept as its pointer', () => {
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

// The judge caught a Cloudflare-walled municipal.codes recorded as
// `data_quality: "ok"`: current law claimed from a body nobody read. `ok` at
// medium confidence is that exact pairing, so it is refused.
describe('the ok-requires-a-read-body invariant', () => {
  const found = {
    code_found: true,
    code_source: {
      // municipal.codes is the municipalcodeonline family, and the schema
      // requires the label to match the URL it is claimed for.
      host_type: 'municipalcodeonline' as const,
      url: 'https://moab.municipal.codes',
    },
  }

  it('refuses ok at medium confidence', () => {
    const result = parse({ ...found, data_quality: 'ok', confidence: 'medium' })

    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error?.issues)).toContain(
      'needs a body you read',
    )
  })

  it('allows ok at high confidence, a body that was read', () => {
    expect(
      parse({ ...found, data_quality: 'ok', confidence: 'high' }).success,
    ).toBe(true)
  })

  it('allows partial at medium confidence, a walled or snippet-verified result', () => {
    expect(
      parse({ ...found, data_quality: 'partial', confidence: 'medium' })
        .success,
    ).toBe(true)
  })

  it('allows partial at high confidence, a read body that is visibly stale', () => {
    expect(
      parse({
        ...found,
        data_quality: 'partial',
        confidence: 'high',
        code_source: {
          host_type: 'codepublishing' as const,
          url: 'https://codepublishing.com/WA/Snohomish',
        },
      }).success,
    ).toBe(true)
  })
})

// a4: the judge caught `host_type: "encodeplus"` asserted over a URL with no
// such evidence. The host is in the URL, so the label is read, not guessed.
describe('the host-type-from-URL invariant', () => {
  const withSource = (hostType: string, url: string) =>
    parse({
      code_found: true,
      data_quality: 'ok',
      confidence: 'high',
      code_source: { host_type: hostType, url },
    })

  it('refuses a codifier label its URL does not support', () => {
    expect(
      withSource('encodeplus', 'https://codepublishing.com/WA/Snohomish')
        .success,
    ).toBe(false)
  })

  it('refuses city_gov on a codifier URL', () => {
    expect(
      withSource('city_gov', 'https://library.municode.com/ut/moab').success,
    ).toBe(false)
  })

  it('accepts the family its URL belongs to, and its subdomains', () => {
    expect(
      withSource('municode', 'https://library.municode.com/ut/moab').success,
    ).toBe(true)
    expect(
      withSource('municipalcodeonline', 'https://moab.municipal.codes').success,
    ).toBe(true)
  })

  it('allows city_gov and other on a non-codifier host, when the edition is named', () => {
    expect(
      parse({
        code_found: true,
        data_quality: 'ok',
        confidence: 'high',
        code_source: {
          host_type: 'city_gov',
          url: 'https://www.fairfaxva.gov/city-code',
          edition_or_date: 'Effective June 15, 2026',
        },
      }).success,
    ).toBe(true)
    expect(withSource('other', 'https://example.org/code').success).toBe(true)
  })
})

// a9: a posted PDF edition is versioned, so "current law" needs a date.
describe('the city-hosted edition invariant', () => {
  const cityCode = (editionOrDate: string | null, quality = 'ok') =>
    parse({
      code_found: true,
      data_quality: quality,
      confidence: 'high',
      code_source: {
        host_type: 'city_gov',
        url: 'https://www.amherstma.gov/DocumentCenter/View/87221',
        ...(editionOrDate !== null && { edition_or_date: editionOrDate }),
      },
    })

  it('refuses ok for a city-hosted code with no edition date', () => {
    expect(cityCode(null).success).toBe(false)
    expect(cityCode('  ').success).toBe(false)
  })

  it('allows ok once the edition is named', () => {
    expect(cityCode('Effective June 15, 2026').success).toBe(true)
  })

  // A town's own page can designate one copy as the current one. That is stated
  // evidence the run read, so an undated artifact may still say "ok" — the rule
  // is "show it is current", not "always be partial unless dated".
  it('allows ok when the official site marks this copy as current', () => {
    expect(
      parse({
        code_found: true,
        data_quality: 'ok',
        confidence: 'high',
        jurisdiction: {
          state: 'MA',
          place: 'Amherst',
          verified_evidence:
            'Clerk page lists this under "Current General Bylaws"',
        },
        code_source: {
          host_type: 'city_gov',
          url: 'https://www.amherstma.gov/DocumentCenter/View/87221',
        },
      }).success,
    ).toBe(true)
  })

  it('does not accept an unrelated use of the word current', () => {
    expect(
      parse({
        code_found: true,
        data_quality: 'ok',
        confidence: 'high',
        jurisdiction: {
          state: 'MA',
          place: 'Amherst',
          verified_evidence: 'The page currently loads and looks official',
        },
        code_source: {
          host_type: 'city_gov',
          url: 'https://www.amherstma.gov/DocumentCenter/View/87221',
        },
      }).success,
    ).toBe(false)
  })

  // A named edition with "partial" is the honest shape for a dated but not
  // body-verified code, and stays allowed.
  it('allows partial with or without a date', () => {
    expect(cityCode('November 2024', 'partial').success).toBe(true)
    expect(cityCode(null, 'partial').success).toBe(true)
  })

  // A codifier's own answer is not a posted PDF, so its edition stays optional.
  it('does not require an edition for a codifier source', () => {
    expect(
      parse({
        code_found: true,
        data_quality: 'ok',
        confidence: 'high',
        code_source: {
          host_type: 'municode',
          url: 'https://library.municode.com/ut/moab',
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
