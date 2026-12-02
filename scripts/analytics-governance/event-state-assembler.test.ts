import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import * as esa from './event-state-assembler'
import * as sem from './sem-anchors'

const csv = (lines: string[][]): string =>
  lines.map((l) => l.join(',')).join('\n') + '\n'

type Rec = Record<string, unknown>

const record = (eventType: string, status: string, over: Rec = {}): Rec => ({
  event_type: eventType,
  family: over.family ?? null,
  status,
  event_count_30d: over.event_count_30d ?? 0,
  last_seen_date: over.last_seen_date ?? null,
  gpmeta: over.gpmeta ?? null,
  ...over,
})

const tmpFile = (name: string, body: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assembler-'))
  const file = path.join(dir, name)
  fs.writeFileSync(file, body)
  return file
}

describe('the SQL read target', () => {
  test('reads the mart_analytics catalog exposure, not the dbt relation', () => {
    // Guard the read target: the assembler tests inject runQuery and discard the SQL, so
    // without this a revert to the dbt relation would pass silently.
    expect(esa.eventStateSql).toContain(
      'mart_analytics.amplitude_event_catalog',
    )
    expect(esa.eventStateSql).not.toContain('dbt.')
  })
})

describe('columns', () => {
  test('lead with what the event is, then reality, then governance', () => {
    // DATA-2426: identity and meaning first, firing reality second, governance and
    // provenance last.
    expect([...esa.columns]).toEqual([
      'event',
      'description',
      'where_it_fires',
      'url',
      'status',
      'last_seen_date',
      'event_count_30d',
      'event_count',
      'first_seen_date',
      'family',
      'tags',
      'questions',
      'okr',
      'watchlist_status',
      'event_type',
      'declared_intent',
      'intent_date',
      'supersession',
      'instrumented_pr',
      'instrumented_date',
      'instrumented_author_email',
      'retired_pr',
      'retired_date',
      'retired_author_email',
    ])
    expect(esa.columns).toHaveLength(24)
  })
})

describe('buildRows', () => {
  test('event_type carries the ingested name when the display name diverges', () => {
    const rows = esa.buildRows(
      [record('session_start', 'active')],
      { session_start: { govern_display_name: '[Amplitude] Start Session' } },
      {},
    )
    expect(rows[0].event).toBe('[Amplitude] Start Session')
    expect(rows[0].event_type).toBe('session_start')
  })

  test('projects in column order and sorts by last code change desc', () => {
    const records = [
      record('Old Event', 'retired', { event_count_30d: 0 }),
      record('New Event', 'active', { event_count_30d: 50 }),
    ]
    const catalog = {
      'Old Event': {
        govern_display_name: 'Old Event',
        family: 'win_x',
        first_seen_date: '2024-01-01',
        last_seen_date: '2026-01-01',
        event_count_30d: 0,
        event_count: 9,
        govern_tags: ['product:win'],
      },
      'New Event': {
        govern_display_name: 'New Event',
        family: 'win_y',
        first_seen_date: '2026-05-01',
        last_seen_date: '2026-06-30',
        event_count_30d: 50,
        event_count: 50,
        govern_tags: null,
      },
    }
    const code = {
      'Old Event': { last_code_change_date: '2026-02-01' },
      'New Event': { last_code_change_date: '2026-05-01' },
    }
    const rows = esa.buildRows(records, catalog, code)
    expect(rows.map((r) => r.event)).toEqual(['New Event', 'Old Event'])
    expect(Object.keys(rows[0])).toEqual([...esa.columns])
    expect(rows[0].tags).toBe('')
    expect(rows[1].tags).toBe('product:win')
  })

  test('blanks supersession when original and fills it when superseded', () => {
    const records = [
      record('A', 'active', {
        gpmeta: { purpose: 'does a thing', supersession: 'original' },
      }),
      record('B', 'dormant', {
        gpmeta: {
          purpose: 'old thing',
          supersession: 'superseded by A (rebuild)',
        },
      }),
    ]
    const catalog = {
      A: { govern_display_name: 'A' },
      B: { govern_display_name: 'B' },
    }
    const code = {
      A: { last_code_change_date: '2026-06-01' },
      B: { last_code_change_date: '2026-05-01' },
    }
    const rows = Object.fromEntries(
      esa.buildRows(records, catalog, code).map((r) => [r.event, r]),
    )
    expect(rows.A.supersession).toBe('')
    expect(rows.A.description).toBe('does a thing')
    expect(rows.B.supersession).toBe('superseded by A (rebuild)')
  })

  test('projects declared intent and its date', () => {
    const records = [
      record('Live', 'active', {
        gpmeta: { intent: 'in_use', intent_date: '2026-01-01' },
      }),
      record('Dead', 'dormant', {
        gpmeta: { intent: 'not_in_use', intent_date: '2026-05-05' },
      }),
      record('Unstamped', 'active', { gpmeta: null }),
    ]
    const catalog = Object.fromEntries(
      ['Live', 'Dead', 'Unstamped'].map((n) => [n, { govern_display_name: n }]),
    )
    const code = Object.fromEntries(
      ['Live', 'Dead', 'Unstamped'].map((n) => [
        n,
        { last_code_change_date: '2026-06-01' },
      ]),
    )
    const rows = Object.fromEntries(
      esa.buildRows(records, catalog, code).map((r) => [r.event, r]),
    )
    expect(rows.Live.declared_intent).toBe('in use')
    expect(rows.Live.intent_date).toBe('2026-01-01')
    expect(rows.Dead.declared_intent).toBe('not in use')
    expect(rows.Dead.intent_date).toBe('2026-05-05')
    expect(rows.Unstamped.declared_intent).toBe('')
    expect(rows.Unstamped.intent_date).toBe('')
  })

  test('handles a never-observed event with no author columns', () => {
    const rows = esa.buildRows(
      [record('Ghost', 'instrumented_never_observed')],
      {},
      {
        Ghost: {
          instrumented_pr: 'p3',
          instrumented_date: '2026-03-01',
          last_code_change_date: '2026-03-01',
        },
      },
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].event).toBe('Ghost')
    expect(rows[0].status).toBe('instrumented_never_observed')
    expect(rows[0].family).toBe('')
    expect(rows[0].instrumented_author_email).toBe('')
    expect(rows[0].event_count_30d).toBe(0)
  })

  test('sorts rows with no provenance date last', () => {
    const records = [
      record('HasDate', 'active'),
      record('NoProv', 'code_unknown'),
    ]
    const catalog = {
      HasDate: { govern_display_name: 'HasDate' },
      NoProv: { govern_display_name: 'NoProv' },
    }
    const rows = esa.buildRows(records, catalog, {
      HasDate: { last_code_change_date: '2026-01-01' },
    })
    expect(rows.map((r) => r.event)).toEqual(['HasDate', 'NoProv'])
  })

  test('preserves catalog zeros instead of falling through to the record', () => {
    // Regression: an `||` chain treated 0 as falsy and fell through.
    const rows = esa.buildRows(
      [record('DormantEvent', 'dormant', { event_count_30d: 99 })],
      {
        DormantEvent: {
          govern_display_name: 'DormantEvent',
          event_count_30d: 0,
          event_count: 0,
        },
      },
      { DormantEvent: { last_code_change_date: '2026-01-01' } },
    )
    expect(rows[0].event_count_30d).toBe(0)
    expect(rows[0].event_count).toBe(0)
  })

  test('coerces a NaN count to zero', () => {
    // Databricks returns NaN for SQL NULLs; NaN would break JSON and make the sort
    // non-deterministic.
    const rows = esa.buildRows(
      [record('NullCounts', 'active')],
      {
        NullCounts: {
          govern_display_name: 'NullCounts',
          event_count_30d: NaN,
          event_count: NaN,
        },
      },
      { NullCounts: { last_code_change_date: '2026-01-01' } },
    )
    expect(rows[0].event_count_30d).toBe(0)
    expect(rows[0].event_count).toBe(0)
  })

  test('carries the okr column and blanks it when unset', () => {
    const [tracked] = esa.buildRows(
      [
        {
          event_type: 'Dashboard - Candidate Dashboard Viewed',
          status: 'active',
          family: 'win_dashboard',
          event_count_30d: 5,
          gpmeta: null,
          watchlist_status: 'tracked',
          okr: 'Active Candidates',
        },
      ],
      {},
      {},
    )
    expect(tracked.okr).toBe('Active Candidates')
    const [unset] = esa.buildRows(
      [
        {
          event_type: 'Sign Up Clicked',
          status: 'active',
          family: 'win_onboarding',
          event_count_30d: 5,
          gpmeta: null,
          watchlist_status: '—',
        },
      ],
      {},
      {},
    )
    expect(unset.okr).toBe('')
  })

  test('renders the questions column from the behavior registry', () => {
    const rows = esa.buildRows(
      [record('E', 'active', { family: 'win_dashboard' })],
      { E: {} },
      {},
      {
        E: ['Q1', 'Q2'],
      },
    )
    expect(rows[0].questions).toBe('Q1; Q2')
    expect(
      esa.buildRows(
        [record('E', 'active', { family: 'win_dashboard' })],
        { E: {} },
        {},
      )[0].questions,
    ).toBe('')
  })

  test('maps the anchor fields out of gp-meta', () => {
    const [row] = esa.buildRows(
      [
        record('E', 'active', {
          gpmeta: {
            intent: null,
            intent_date: null,
            supersession: null,
            purpose: 'p',
            fires_on: 'Campaign plan page, Generate button.',
            url: '/dashboard/campaign-plan',
          },
        }),
      ],
      { E: {} },
      {},
    )
    expect(row.where_it_fires).toBe('Campaign plan page, Generate button.')
    expect(row.url).toBe('/dashboard/campaign-plan')
  })

  test('blanks the anchor columns when the block has no anchor', () => {
    const [row] = esa.buildRows(
      [record('E', 'active', { gpmeta: { intent: null, purpose: 'p' } })],
      { E: {} },
      {},
    )
    expect(row.where_it_fires).toBe('')
    expect(row.url).toBe('')
  })

  test('falls back to an accepted anchor when Govern is blank', () => {
    // DATA-2426: the accepted backfill rows never reached Govern.
    const [row] = esa.buildRows(
      [record('E', 'active', { gpmeta: { purpose: 'p' } })],
      { E: {} },
      {},
      undefined,
      {
        E: {
          fires_on: 'Voter contacts list, Download button.',
          url: '/dashboard/contacts',
        },
      },
    )
    expect(row.where_it_fires).toBe('Voter contacts list, Download button.')
    expect(row.url).toBe('/dashboard/contacts')
  })

  test('prefers Govern over the accepted anchor', () => {
    const [row] = esa.buildRows(
      [
        record('E', 'active', {
          gpmeta: {
            fires_on: 'Campaign plan page, Generate button.',
            url: '/dashboard/campaign-plan',
          },
        }),
      ],
      { E: {} },
      {},
      undefined,
      { E: { fires_on: 'Stale draft.', url: '/stale' } },
    )
    expect(row.where_it_fires).toBe('Campaign plan page, Generate button.')
    expect(row.url).toBe('/dashboard/campaign-plan')
  })
})

describe('formatTags', () => {
  test('renders every shape Databricks hands back', () => {
    expect(esa.formatTags(['a', 'b'])).toBe('a, b')
    expect(esa.formatTags(null)).toBe('')
    expect(esa.formatTags(undefined)).toBe('')
    expect(esa.formatTags('solo')).toBe('solo')
    expect(esa.formatTags([])).toBe('')
    expect(esa.formatTags(['product:serve'])).toBe('product:serve')
    expect(esa.formatTags(['product:win', 'x'])).toBe('product:win, x')
    expect(esa.formatTags(NaN)).toBe('')
  })
})

describe('acceptedAnchors', () => {
  test('reads only the rows a reviewer accepted', () => {
    const file = tmpFile(
      'event_anchors.json',
      JSON.stringify({
        Accepted: { disposition: 'accepted', fires_on: 'a', url: '/a' },
        Queued: { disposition: 'new', fires_on: 'b', url: '/b' },
        Dismissed: { disposition: 'dismissed', fires_on: 'c', url: '/c' },
      }),
    )
    expect(Object.keys(esa.acceptedAnchors(file)).sort()).toEqual(['Accepted'])
  })

  test('treats a missing state file as no anchors', () => {
    expect(
      esa.acceptedAnchors(
        path.join(os.tmpdir(), 'definitely-missing-anchors.json'),
      ),
    ).toEqual({})
  })
})

describe('questionsByEvent', () => {
  test('maps instruments to their questions, sorted and deduplicated', () => {
    const behaviors = [
      {
        id: 'a',
        question: 'Q1',
        surfaces: [{ path: 'x.tsx', label: 'l', instrumented_by: 'E' }],
      },
      {
        id: 'b',
        question: 'Q2',
        answers: ['Composite'],
        surfaces: [{ path: 'y.tsx', label: 'l', instrumented_by: 'E' }],
      },
    ]
    expect(esa.questionsByEvent(behaviors)).toEqual({
      E: ['Composite', 'Q1', 'Q2'],
    })
  })
})

const catalogRow = (over: Rec): Rec => ({
  event_type: 'Sign Up Clicked',
  govern_display_name: 'Sign Up Clicked',
  family: 'win_onboarding',
  first_seen_date: '2024-01-01',
  last_seen_date: '2026-08-01',
  event_count: 100,
  event_count_30d: 5,
  govern_description: '',
  govern_tags: null,
  ...over,
})

describe('assemble', () => {
  test('derives status through the real reconcile', async () => {
    const prov = tmpFile(
      'prov.csv',
      csv([
        [
          'event_type',
          'instrumented_pr',
          'instrumented_date',
          'retired_pr',
          'retired_date',
          'last_code_change_date',
        ],
        ['Live Event', 'p1', '2026-01-01', '', '', '2026-01-01'],
        ['Quiet Event', 'p2', '2025-01-01', '', '', '2025-01-01'],
      ]),
    )
    const catalog = [
      catalogRow({
        event_type: 'Live Event',
        govern_display_name: 'Live Event',
        family: 'win_x',
        first_seen_date: '2026-01-01',
        last_seen_date: '2026-06-30',
        event_count: 100,
        event_count_30d: 40,
        govern_description:
          '<!-- gp-meta -->\nLive purpose. |\nsupersession: original |\nin use: 2026-01-01 (#1)\n<!-- /gp-meta -->',
        govern_tags: ['product:win'],
      }),
      catalogRow({
        event_type: 'Quiet Event',
        govern_display_name: 'Quiet Event',
        family: 'win_y',
        first_seen_date: '2025-01-01',
        last_seen_date: '2025-12-01',
        event_count: 5,
        event_count_30d: 0,
        govern_description: null,
        govern_tags: null,
      }),
    ]
    const result = await esa.assemble('2026-06-30', {
      runQuery: async (_sql: string) => catalog,
      codeCsv: prov,
      anchors: {},
    })
    const rows = Object.fromEntries(result.rows.map((r) => [r.event, r]))
    expect(rows['Live Event'].status).toBe('active')
    expect(rows['Quiet Event'].status).toBe('dormant')
    expect(rows['Live Event'].description).toBe('Live purpose.')
    expect(result.meta.event_count).toBe(2)
    expect(result.meta.refreshed_at).toBeTruthy()
  })

  test('stamps the okr column from the semantic layer', async () => {
    const prov = tmpFile('code.csv', 'event_type\n')
    const watchlist = tmpFile(
      'w.yaml',
      'events:\n  - {event: "E", product: win, family: f}\n',
    )
    const result = await esa.assemble('2026-09-23', {
      runQuery: async () => [
        catalogRow({ event_type: 'E', govern_display_name: 'E', family: 'f' }),
      ],
      codeCsv: prov,
      anchors: { win_activated_users: [new sem.Leg('E', null, null)] },
    })
    void watchlist
    expect(result.rows[0].okr).toBe('win_activated_users')
  })

  test('reports a failed semantic-layer read on stderr instead of a silent blank column', async () => {
    const prov = tmpFile('code.csv', 'event_type\n')
    const chunks: string[] = []
    const original = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      chunks.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    try {
      const result = await esa.assemble('2026-09-23', {
        runQuery: async () => [
          catalogRow({
            event_type: 'E',
            govern_display_name: 'E',
            family: 'f',
          }),
        ],
        codeCsv: prov,
        anchors: null,
        semRead: () => {
          throw new Error('token missing')
        },
      })
      expect(result.rows[0].okr).toBe('')
    } finally {
      process.stderr.write = original
    }
    const err = chunks.join('')
    expect(err).toContain('event_state_assembler: ')
    expect(err).toContain('token missing')
  })
})
