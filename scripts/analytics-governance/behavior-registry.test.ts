import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  instrumentingEvents,
  loadBehaviors,
  loadValidatedBehaviors,
  metricList,
  surfaceKey,
  validateBehaviors,
  type Behavior,
} from './behavior-registry'
import { Leg } from './sem-anchors'

const TODAY = '2026-08-13'
const VALID: Behavior = {
  id: 'voter_file_exported',
  question: 'How many candidates export a voter file each week?',
  question_ref: '86ak1111',
  product: 'win',
  surfaces: [
    {
      path: 'a/b/One.tsx',
      label: 'crm',
      instrumented_by: 'Voter Data - List Exported',
    },
    { path: 'a/b/Two.tsx', label: 'outreach', instrumented_by: null },
  ],
  review: {
    interval_days: 90,
    last_reviewed: '2026-08-13',
    reviewed_by: 't@goodparty.org',
  },
}
const CATALOG = new Set(['Voter Data - List Exported'])

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'behavior-registry-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const errs = (...behaviors: Behavior[]) =>
  validateBehaviors(behaviors, {
    catalogEventTypes: CATALOG,
    watchlistEvents: [],
    today: TODAY,
  })

const withWatchlist = (behaviors: Behavior[], watchlistEvents: string[]) =>
  validateBehaviors(behaviors, {
    catalogEventTypes: CATALOG,
    watchlistEvents,
    today: TODAY,
  })

const withField = (extra: Record<string, unknown>): Behavior => ({
  ...VALID,
  ...extra,
})

describe('behavior registry reads', () => {
  it('returns empty for a missing key', () => {
    const path = join(dir, 'm.yaml')
    writeFileSync(path, 'watched_families: []\nevents: []\n')
    expect(loadBehaviors(path)).toEqual([])
  })

  it('reads rows', () => {
    const path = join(dir, 'm.yaml')
    writeFileSync(
      path,
      [
        'behaviors:',
        '  - id: a',
        '    question: Q',
        '    product: win',
        '    surfaces:',
        '      - {path: x.tsx, label: one, instrumented_by: "E"}',
        '    review: {interval_days: 90, last_reviewed: 2026-08-13, reviewed_by: t@goodparty.org}',
        '',
      ].join('\n'),
    )
    expect(loadBehaviors(path).map((row) => row.id)).toEqual(['a'])
  })

  it('reads the committed registry', () => {
    const behaviors = loadValidatedBehaviors(undefined, {
      watchlistEvents: [],
      today: '2099-01-01',
    })
    expect(behaviors.length).toBeGreaterThan(0)
  })

  it('throws with every problem rather than degrading to partial coverage', () => {
    const path = join(dir, 'm.yaml')
    writeFileSync(path, 'behaviors:\n  - id: bad\n')
    expect(() =>
      loadValidatedBehaviors(path, { watchlistEvents: [], today: TODAY }),
    ).toThrow(/invalid behavior registry:/)
  })

  it('skips null instruments and keeps declared ones', () => {
    expect(instrumentingEvents(VALID)).toEqual(['Voter Data - List Exported'])
  })

  it('reads a metric pointer that may be a list', () => {
    expect(metricList(withField({ metric: ['a', 'b'] }))).toEqual(['a', 'b'])
    expect(metricList(withField({ metric: 'a' }))).toEqual(['a'])
    expect(metricList(VALID)).toEqual([])
  })
})

describe('surface keys', () => {
  it('appends page_path', () => {
    expect(
      surfaceKey({ instrumented_by: 'Viewed', page_path: '/dashboard' }),
    ).toBe('Viewed[path=/dashboard]')
    expect(surfaceKey({ instrumented_by: 'E' })).toBe('E')
    expect(surfaceKey({ instrumented_by: null, page_path: '/x' })).toBeNull()
  })

  it('matches the leg key', () => {
    expect(
      surfaceKey({ instrumented_by: 'Viewed', page_path: '/dashboard' }),
    ).toBe(new Leg('Viewed', '/dashboard').key)
    expect(surfaceKey({ instrumented_by: 'Viewed' })).toBe(
      new Leg('Viewed', null).key,
    )
  })
})

describe('behavior validation rules', () => {
  it('accepts a valid behavior', () => {
    expect(errs(VALID)).toEqual([])
  })

  it('rule 1: duplicate id', () => {
    expect(
      errs(VALID, VALID).some(
        (e) => e.includes('duplicate id') && e.includes('voter_file_exported'),
      ),
    ).toBe(true)
  })

  it('rule 2: empty surfaces', () => {
    const refless: Behavior = { ...VALID }
    delete refless.question_ref
    expect(
      errs({ ...refless, surfaces: [] }).some((e) => e.includes('no surfaces')),
    ).toBe(true)
  })

  it('lets an intake stub with a question_ref have no surfaces', () => {
    expect(
      errs({ ...VALID, surfaces: [] }).some((e) => e.includes('no surfaces')),
    ).toBe(false)
    expect(
      errs({
        ...VALID,
        surfaces: [],
        metric: 'win_active_candidates_30d',
      }).some((e) =>
        e.includes('metric declared but the behavior has no surfaces'),
      ),
    ).toBe(true)
  })

  it('rule 3: instrumented_by absent from the catalog', () => {
    const bad = {
      ...VALID,
      surfaces: [{ path: 'x.tsx', label: 'l', instrumented_by: 'Typo' }],
    }
    expect(
      errs(bad).some(
        (e) => e.includes('not in the Amplitude catalog') && e.includes('Typo'),
      ),
    ).toBe(true)
  })

  it('rule 4: metric without surfaces', () => {
    const bad = { ...VALID, surfaces: [], metric: 'win_active_candidates_30d' }
    expect(errs(bad).some((e) => e.includes('metric'))).toBe(true)
  })

  it('rule 5: future last_reviewed', () => {
    const bad = {
      ...VALID,
      review: { ...VALID.review, last_reviewed: '2099-01-01' },
    }
    expect(errs(bad).some((e) => e.includes('in the future'))).toBe(true)
  })

  it('rule 6: unknown field', () => {
    expect(
      errs(withField({ quesion: 'typo' })).some(
        (e) => e.includes('unknown field') && e.includes('quesion'),
      ),
    ).toBe(true)
  })

  it('rule 8: an event already migrated must leave the events key', () => {
    expect(
      withWatchlist([VALID], ['Voter Data - List Exported']).some((e) =>
        e.includes('already migrated'),
      ),
    ).toBe(true)
  })

  it('rule 9: duplicate question_ref', () => {
    expect(
      errs(VALID, { ...VALID, id: 'other' }).some((e) =>
        e.includes('duplicate question_ref'),
      ),
    ).toBe(true)
  })

  it('allows two behaviors to point at the same metric', () => {
    expect(
      errs(
        withField({ metric: 'win_active_candidates_30d' }),
        withField({
          id: 'other',
          question_ref: '86ak2222',
          metric: 'win_active_candidates_30d',
        }),
      ),
    ).toEqual([])
  })

  it('accepts a metric list but requires non-empty strings', () => {
    expect(
      errs(withField({ metric: ['win_activated_users', 'win_users'] })),
    ).toEqual([])
    expect(
      errs(withField({ metric: 3 })).some((e) => e.includes('metric must be')),
    ).toBe(true)
    expect(
      errs(withField({ metric: ['a', 2] })).some((e) =>
        e.includes('metric must be'),
      ),
    ).toBe(true)
  })

  it('treats the legacy okr key as unknown', () => {
    expect(
      errs(withField({ okr: 'Active Candidates' })).some(
        (e) => e.includes('unknown field') && e.includes('okr'),
      ),
    ).toBe(true)
  })

  it('knows page_path and requires a leading slash', () => {
    const good = {
      path: 'x.tsx',
      label: 'l',
      instrumented_by: 'Voter Data - List Exported',
      page_path: '/dashboard',
    }
    expect(errs({ ...VALID, surfaces: [good] })).toEqual([])
    expect(
      errs({ ...VALID, surfaces: [{ ...good, page_path: 'dashboard' }] }).some(
        (e) => e.includes('page_path') && e.includes('leading slash'),
      ),
    ).toBe(true)
  })

  it('accepts an explicit null instrumented_by but not a missing key', () => {
    const bad = {
      ...VALID,
      surfaces: [{ path: 'x.tsx', label: 'l' }],
    }
    expect(errs(bad).some((e) => e.includes('must set instrumented_by'))).toBe(
      true,
    )
  })

  it('rejects an empty-string instrumented_by instead of reading it as a gap', () => {
    const bad = {
      ...VALID,
      surfaces: [{ path: 'x.tsx', label: 'l', instrumented_by: '' }],
    }
    expect(errs(bad).some((e) => e.includes('empty instrumented_by'))).toBe(
      true,
    )
  })
})
