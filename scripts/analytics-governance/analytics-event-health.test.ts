import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CODE_CSV,
  CATALOG_SQL,
  NEVER_OBSERVED_GRACE_DAYS,
  ORPHAN_GRACE_DAYS,
  PROPOSAL_WINDOW_DAYS,
  WEEKLY_SQL,
  type CatalogEvent,
  type CodeAxis,
  type QueryResultRow,
  type WeeklyRow,
  buildQualifiedWeeklySql,
  causeKey,
  causeLabel,
  classifyStatus,
  clusterFlagged,
  detectAnomaly,
  diffFlagged,
  divergence,
  hasCodeProvenance,
  isElevated,
  isSystem,
  labelFindings,
  loadCodeAxis,
  loadWatchlist,
  loadWatchlistKept,
  parseArgs,
  parseGpmeta,
  prependLog,
  proposeWatchlistAdditions,
  proposeWatchlistRemovals,
  rankRecord,
  reconcile,
  renderDigestSection,
  runMonitor,
  toDate,
  weeklySeries,
} from './analytics-event-health'
import {
  buildDigestBlocks,
  buildGapSummaryLine,
  buildGapThreadBlocks,
  buildMetadataBlocks,
  buildTriageInvocation,
  fyiThreadLines,
  postDigest,
  postMessage,
  shouldPost,
  flattenText,
  type Block,
} from './event-state-slack'
import { Leg } from './sem-anchors'

const TODAY = new Date(Date.UTC(2026, 5, 25))
const MONDAY = new Date(Date.UTC(2026, 5, 22))
const day = 86_400_000
const shift = (base: Date, days: number) => new Date(base.getTime() + days * day)
const iso = (value: Date) => value.toISOString().slice(0, 10)

const tempDir = () => mkdtempSync(join(tmpdir(), 'analytics-health-'))

const cat = (
  eventType: string,
  family: string,
  description: string | null,
  cnt30 = 10,
  extra: Partial<CatalogEvent> = {},
): CatalogEvent => ({
  event_type: eventType,
  family,
  is_win: true,
  first_seen_date: null,
  last_seen_date: new Date(Date.UTC(2026, 5, 24)),
  event_count: 100,
  event_count_30d: cnt30,
  govern_description: description,
  in_govern_taxonomy: true,
  ...extra,
})

describe('SQL constants', () => {
  it('reads the mart_analytics exposures, never the dbt relations', () => {
    expect(CATALOG_SQL).toContain('mart_analytics.amplitude_event_catalog')
    expect(WEEKLY_SQL).toContain('mart_analytics.amplitude_events')
    expect(CATALOG_SQL).not.toContain('dbt.')
    expect(WEEKLY_SQL).not.toContain('dbt.')
  })

  it('reads the label columns', () => {
    expect(CATALOG_SQL).toContain('govern_product')
    expect(CATALOG_SQL).toContain('product_label_conflict')
  })
})

describe('toDate', () => {
  it('coerces a datetime to a plain UTC date', () => {
    expect(iso(toDate(new Date(2026, 5, 25, 13, 30)) as Date)).toBe('2026-06-25')
  })

  it('reads ISO strings and empty values', () => {
    expect(iso(toDate('2026-01-02T00:00:00') as Date)).toBe('2026-01-02')
    expect(toDate('')).toBeNull()
    expect(toDate(null)).toBeNull()
    expect(toDate(undefined)).toBeNull()
  })
})

describe('parseGpmeta', () => {
  it('returns null only for an empty description', () => {
    expect(parseGpmeta(null)).toBeNull()
    expect(parseGpmeta('')).toBeNull()
    expect(parseGpmeta('   \n  ')).toBeNull()
  })

  it('treats a prose-only description as the purpose', () => {
    const meta = parseGpmeta('Fired when a candidate publishes their website.')
    expect(meta?.purpose).toBe(
      'Fired when a candidate publishes their website.',
    )
    expect(meta?.intent).toBeNull()
    expect(meta?.intent_date).toBeNull()
    expect(meta?.supersession).toBeNull()
  })

  it('collapses multiline prose to one line', () => {
    expect(
      parseGpmeta('Fired on publish.\n\nCounts once per campaign.\n')?.purpose,
    ).toBe('Fired on publish. Counts once per campaign.')
  })

  it('falls back to prose outside a block with no purpose line', () => {
    const meta = parseGpmeta(
      'Fired when a member submits an issue.\n' +
        '<!-- gp-meta -->\n' +
        'supersession: original |\n' +
        'in use: 2026-06-16 (#171)\n' +
        '<!-- /gp-meta -->\n',
    )
    expect(meta?.purpose).toBe('Fired when a member submits an issue.')
    expect(meta?.intent).toBe('in_use')
  })

  it('extracts intent and supersession', () => {
    const meta = parseGpmeta(
      '<!-- gp-meta -->\n' +
        'Fires when a member submits an issue.\n' +
        'supersession: superseded by serve-community-issues-v1 (adds category)\n' +
        'not in use: 2026-06-18 (replaced, #1234)\n' +
        '<!-- /gp-meta -->\n',
    )
    expect(meta?.intent).toBe('not_in_use')
    expect(meta?.supersession?.startsWith('superseded by')).toBe(true)
  })

  it('extracts the intent date, and none when the line has no date', () => {
    expect(
      parseGpmeta(
        '<!-- gp-meta -->\npurpose\nnot in use: 2026-05-05 (retired, #1790)\n<!-- /gp-meta -->',
      )?.intent_date,
    ).toBe('2026-05-05')
    const dateless = parseGpmeta(
      '<!-- gp-meta -->\npurpose\nin use\n<!-- /gp-meta -->',
    )
    expect(dateless?.intent).toBe('in_use')
    expect(dateless?.intent_date).toBeNull()
  })

  it('extracts purpose, supersession and a trailing separator', () => {
    const meta = parseGpmeta(
      '<!-- gp-meta -->\n' +
        'Fired when user completes the "Pledge" step in Onboarding. |\n' +
        'supersession: superseded by Onboarding V2 - Pledge Completed (rebuild) |\n' +
        'not in use: 2026-05-05 (#1790)\n' +
        '<!-- /gp-meta -->',
    )
    expect(meta?.purpose).toBe(
      'Fired when user completes the "Pledge" step in Onboarding.',
    )
    expect(meta?.supersession).toBe(
      'superseded by Onboarding V2 - Pledge Completed (rebuild)',
    )
    expect(meta?.intent).toBe('not_in_use')
  })

  it('leaves purpose null when there is no prose anywhere', () => {
    const meta = parseGpmeta(
      '<!-- gp-meta -->\nsupersession: original |\nin use: 2026-06-16 (#171)\n<!-- /gp-meta -->',
    )
    expect(meta?.purpose).toBeNull()
    expect(meta?.supersession).toBe('original')
  })

  it('extracts fires_on and url', () => {
    const meta = parseGpmeta(
      '<!-- gp-meta -->\n' +
        'Confirms an admin approved a campaign for sending. |\n' +
        'fires_on: Admin SMS outreach queue, Approve & book send. |\n' +
        'url: /dashboard/sms-outreach/:id (gp-admin) |\n' +
        'supersession: original |\n' +
        'in use: 2026-09-09 (#1)\n' +
        '<!-- /gp-meta -->',
    )
    expect(meta?.fires_on).toBe(
      'Admin SMS outreach queue, Approve & book send.',
    )
    expect(meta?.url).toBe('/dashboard/sms-outreach/:id (gp-admin)')
    expect(meta?.purpose).toBe(
      'Confirms an admin approved a campaign for sending.',
    )
  })

  it('leaves absent anchor fields null', () => {
    const meta = parseGpmeta(
      '<!-- gp-meta -->\npurpose line\nin use: 2026-06-18 (#1)\n<!-- /gp-meta -->',
    )
    expect(meta?.fires_on).toBeNull()
    expect(meta?.url).toBeNull()
    expect(parseGpmeta('prose only, no block')?.url).toBeNull()
  })

  it('does not mistake an anchor line above the prose for the purpose', () => {
    expect(
      parseGpmeta(
        '<!-- gp-meta -->\n' +
          'fires_on: Campaign plan page, Generate button. |\n' +
          'The question this event answers. |\n' +
          'in use: 2026-09-09 (#1)\n' +
          '<!-- /gp-meta -->',
      )?.purpose,
    ).toBe('The question this event answers.')
  })

  it('keeps a purpose that starts with the word URL', () => {
    expect(
      parseGpmeta(
        '<!-- gp-meta -->\nURL of the shared plan was opened. |\nin use: 2026-09-09\n<!-- /gp-meta -->',
      )?.purpose,
    ).toBe('URL of the shared plan was opened.')
  })

  it('raises no divergence from a prose-only description', () => {
    const meta = parseGpmeta('A plain prose description, no markers.')
    expect(divergence(meta, 'retired', false)).toBeNull()
    expect(divergence(meta, 'active', true)).toBeNull()
  })

  it('never leaks an unclosed marker into the purpose', () => {
    const meta = parseGpmeta(
      'Real prose here.\n<!-- gp-meta -->\nfires_on: Admin page. |\nin use: 2026-01-01 (#1)\n',
    )
    expect(meta?.purpose).toBe('Real prose here.')
    expect(meta?.purpose).not.toContain('gp-meta')
    expect(meta?.purpose).not.toContain('fires_on')
  })

  it('does not let a supersession substring inside fires_on hijack the field', () => {
    const meta = parseGpmeta(
      '<!-- gp-meta -->\n' +
        'fires_on: Page X, supersession: nope |\n' +
        'The purpose line. |\n' +
        'supersession: original |\n' +
        'in use: 2026-09-09 (#1)\n' +
        '<!-- /gp-meta -->',
    )
    expect(meta?.supersession).toBe('original')
    expect(meta?.fires_on).toBe('Page X, supersession: nope')
  })

  it('reads a URL-prefixed purpose line as the url field', () => {
    const meta = parseGpmeta(
      '<!-- gp-meta -->\nURL: the shared plan link was opened. |\nin use: 2026-09-09\n<!-- /gp-meta -->',
    )
    expect(meta?.purpose).toBeNull()
    expect(meta?.url).toBe('the shared plan link was opened.')
  })
})

describe('isSystem / hasDescription / isElevated', () => {
  it('flags system families and auto-tracked names', () => {
    expect(isSystem('amplitude_autotrack', 'anything')).toBe(true)
    expect(isSystem('session_or_browser', 'x')).toBe(true)
    expect(isSystem('other', 'gtm.js')).toBe(true)
    expect(isSystem('other', 'Page Viewed')).toBe(true)
    expect(isSystem('other', 'Viewed /elections/pa')).toBe(true)
    expect(isSystem('other', '[Amplitude] Network Request')).toBe(true)
    expect(isSystem('win_onboarding', 'Onboarding - User Created')).toBe(false)
  })

  it('elevates on family, family prefix and text', () => {
    expect(isElevated('win_onboarding', 'x', null)).toBe(true)
    expect(isElevated('win_compliance_or_registration', 'x', null)).toBe(true)
    expect(isElevated('serve', 'Serve Onboarding - Welcome Viewed', null)).toBe(
      true,
    )
    expect(isElevated('other', 'x', 'fires on registration submit')).toBe(true)
    expect(isElevated('win_dashboard', 'Dashboard - Tab Switched', 'a normal view')).toBe(
      false,
    )
    expect(
      isElevated('win_dashboard', 'Dashboard - Tab Switched', 'a normal view', true),
    ).toBe(true)
  })
})

describe('detectAnomaly', () => {
  const series = (counts: number[]) => counts.map((n) => [MONDAY, n] as [Date, number])

  it('needs enough weeks', () => {
    expect(detectAnomaly(series([100, 100, 100]))).toBeNull()
  })

  it('flags a drop below the percentage floor', () => {
    expect(detectAnomaly(series([100, 100, 100, 100, 2]))).toEqual({
      current: 2,
      baseline: 100,
    })
  })

  it('does not flag a stable series', () => {
    expect(detectAnomaly(series([100, 100, 100, 100, 60]))).toBeNull()
  })

  it('uses drop-to-zero under the absolute floor', () => {
    expect(detectAnomaly(series([2, 2, 2, 2, 0]))).toEqual({
      current: 0,
      baseline: 2,
    })
    expect(detectAnomaly(series([2, 2, 2, 2, 1]))).toBeNull()
  })

  it('never flags against a zero baseline', () => {
    expect(detectAnomaly(series([0, 0, 0, 0, 0]))).toBeNull()
  })
})

describe('classifyStatus', () => {
  const classify = (overrides: Record<string, unknown> = {}) =>
    classifyStatus({
      inCode: true,
      firingRecent: true,
      retiredDate: null,
      lastSeenDate: null,
      today: TODAY,
      ...overrides,
    })

  it('covers every branch', () => {
    expect(classify({ inCode: null })).toBe('code_unknown')
    expect(classify()).toBe('active')
    expect(classify({ firingRecent: false })).toBe('dormant')
    expect(
      classify({
        retiredDate: new Date(Date.UTC(2026, 5, 1)),
        lastSeenDate: new Date(Date.UTC(2026, 5, 24)),
      }),
    ).toBe('orphaned_firing')
    expect(
      classify({ retiredDate: new Date(Date.UTC(2026, 5, 1)) }),
    ).toBe('orphaned_firing')
    expect(
      classify({
        retiredDate: new Date(Date.UTC(2026, 5, 20)),
        firingRecent: false,
      }),
    ).toBe('deprecating')
    expect(
      classify({
        retiredDate: new Date(Date.UTC(2026, 5, 20)),
        firingRecent: false,
        lastSeenDate: new Date(Date.UTC(2026, 5, 19)),
      }),
    ).toBe('deprecating')
    expect(
      classify({
        retiredDate: new Date(Date.UTC(2026, 0, 1)),
        firingRecent: false,
        lastSeenDate: new Date(Date.UTC(2025, 11, 30)),
      }),
    ).toBe('retired')
  })

  it('does not call a quiet recent retiree orphaned', () => {
    expect(
      classify({
        retiredDate: new Date(Date.UTC(2026, 5, 20)),
        lastSeenDate: new Date(Date.UTC(2026, 5, 10)),
      }),
    ).toBe('deprecating')
  })

  it('absorbs deploy lag inside the grace window', () => {
    expect(
      classify({
        retiredDate: new Date(Date.UTC(2026, 5, 20)),
        lastSeenDate: shift(new Date(Date.UTC(2026, 5, 20)), ORPHAN_GRACE_DAYS),
      }),
    ).toBe('deprecating')
    expect(
      classify({
        retiredDate: new Date(Date.UTC(2026, 5, 20)),
        lastSeenDate: shift(new Date(Date.UTC(2026, 5, 20)), ORPHAN_GRACE_DAYS + 1),
      }),
    ).toBe('orphaned_firing')
  })
})

describe('divergence', () => {
  it('flags both directions and stays quiet without gp-meta', () => {
    expect(
      divergence(
        { intent: 'not_in_use', intent_date: null, supersession: null, purpose: null, fires_on: null, url: null },
        'active',
        true,
      )?.endsWith('still firing'),
    ).toBe(true)
    expect(
      divergence(
        { intent: 'in_use', intent_date: null, supersession: null, purpose: null, fires_on: null, url: null },
        'retired',
        false,
      ),
    ).toContain('code removed')
    expect(divergence(null, 'active', true)).toBeNull()
  })

  it('requires firing after the not-in-use declaration', () => {
    const dated = {
      intent: 'not_in_use' as const,
      intent_date: '2026-06-20',
      supersession: null,
      purpose: null,
      fires_on: null,
      url: null,
    }
    expect(
      divergence(dated, 'active', true, new Date(Date.UTC(2026, 5, 10))),
    ).toBeNull()
    expect(
      divergence(dated, 'active', true, new Date(Date.UTC(2026, 5, 25)))?.endsWith(
        'still firing',
      ),
    ).toBe(true)
    expect(
      divergence(
        dated,
        'active',
        true,
        shift(new Date(Date.UTC(2026, 5, 20)), ORPHAN_GRACE_DAYS),
      ),
    ).toBeNull()
    expect(divergence(dated, 'active', true, null)?.endsWith('still firing')).toBe(
      true,
    )
    expect(
      divergence(
        { ...dated, intent_date: null },
        'active',
        true,
        new Date(Date.UTC(2026, 5, 10)),
      )?.endsWith('still firing'),
    ).toBe(true)
  })
})

describe('rankRecord', () => {
  const rec = (overrides: Record<string, unknown> = {}) => ({
    status: 'active',
    elevated: false,
    anomaly: null,
    divergence: null,
    call_site_count: null,
    ...overrides,
  })

  it('orders the ranks', () => {
    expect(rankRecord(rec({ call_site_count: 0 }))).toBe(2)
    expect(rankRecord(rec({ status: 'orphaned_firing' }))).toBe(1)
    expect(rankRecord(rec({ status: 'dormant', call_site_count: 0 }))).toBe(2)
    expect(rankRecord(rec({ status: 'code_unknown' }))).toBe(99)
    expect(rankRecord(rec({ status: 'dormant', elevated: true }))).toBe(6)
    expect(rankRecord(rec({ status: 'instrumented_never_observed' }))).toBe(7)
    expect(rankRecord(rec({ status: 'dormant' }))).toBe(8)
    expect(rankRecord(rec())).toBe(99)
  })

  it('keeps a latched OKR anchor at rank zero', () => {
    expect(rankRecord(rec({ latched: true }))).toBe(0)
    expect(
      rankRecord(rec({ latched: true, call_site_count: 0 })),
    ).toBe(0)
  })

  it('treats a never-observed event inside the grace period as unflagged', () => {
    expect(
      rankRecord(rec({ status: 'instrumented_never_observed', in_grace: true })),
    ).toBe(99)
  })

  it('treats zero call sites on a still-firing event as a removal', () => {
    expect(
      rankRecord(rec({ call_site_count: 0, event_count_30d: 1883 })),
    ).toBe(2)
  })
})

describe('hasCodeProvenance', () => {
  const blank = (eventType: string) => ({
    event_type: eventType,
    event_type_slug: eventType.toLowerCase(),
    instrumented_commit: '',
    instrumented_pr: '',
    instrumented_date: '',
    retired_date: '',
    call_site_count: '',
    call_site_retired_date: '',
    updated_at: '2026-09-21T11:07:29',
  })

  it('reads CSV blanks as absent', () => {
    expect(hasCodeProvenance(blank('X'))).toBe(false)
    expect(
      hasCodeProvenance({ ...blank('X'), instrumented_date: '2026-01-01' }),
    ).toBe(true)
    expect(hasCodeProvenance({ ...blank('X'), call_site_count: '0' })).toBe(true)
  })
})

describe('weeklySeries', () => {
  it('excludes the in-progress week and sorts ascending', () => {
    const rows: WeeklyRow[] = [
      { event_type: 'A', week_start: new Date(Date.UTC(2026, 5, 8)), n: 10 },
      { event_type: 'A', week_start: new Date(Date.UTC(2026, 5, 1)), n: 5 },
      { event_type: 'A', week_start: new Date(Date.UTC(2026, 5, 22)), n: 99 },
    ]
    expect(weeklySeries(rows, MONDAY).A).toEqual([
      [new Date(Date.UTC(2026, 5, 1)), 5],
      [new Date(Date.UTC(2026, 5, 8)), 10],
    ])
  })
})

describe('proposeWatchlistAdditions', () => {
  const prop = (
    eventType: string,
    family: string,
    firstSeen: Date,
    cnt30 = 10,
  ): CatalogEvent => ({
    event_type: eventType,
    family,
    first_seen_date: firstSeen,
    event_count_30d: cnt30,
  })

  it('proposes only live, recent, in-family, unwatched events', () => {
    const catalog = [
      prop('Onboarding - New Step', 'win_onboarding', new Date(Date.UTC(2026, 5, 1))),
      prop('Onboarding - User Created', 'win_onboarding', new Date(Date.UTC(2026, 5, 2))),
      prop('Onboarding - Old Step', 'win_onboarding', new Date(Date.UTC(2025, 0, 1))),
      prop('Misc Thing', 'other', new Date(Date.UTC(2026, 5, 3))),
      prop('page', 'win_onboarding', new Date(Date.UTC(2026, 5, 4))),
      prop('Onboarding - Dead Step', 'win_onboarding', new Date(Date.UTC(2026, 5, 5)), 0),
      prop('Onboarding - Renamed Away', 'win_onboarding', new Date(Date.UTC(2026, 5, 6))),
    ]
    const code: CodeAxis = {
      'Onboarding - Renamed Away': { retired_date: '2026-06-10', instrumented_pr: '#1' },
    }
    const proposals = proposeWatchlistAdditions(
      catalog,
      code,
      ['win_onboarding'],
      ['Onboarding - User Created'],
      TODAY,
    )
    expect(proposals.map((p) => p.event_type)).toEqual(['Onboarding - New Step'])
    expect(proposals[0].family).toBe('win_onboarding')
  })

  it('skips dismissed events', () => {
    const catalog = [
      prop('Kept Proposal', 'win_onboarding', new Date(Date.UTC(2026, 6, 20))),
      prop('Rejected Proposal', 'win_onboarding', new Date(Date.UTC(2026, 6, 20))),
    ]
    const names = proposeWatchlistAdditions(
      catalog,
      {},
      ['win_onboarding'],
      [],
      new Date(Date.UTC(2026, 7, 3)),
      PROPOSAL_WINDOW_DAYS,
      ['Rejected Proposal'],
    ).map((p) => p.event_type)
    expect(names).toEqual(['Kept Proposal'])
  })
})

describe('reconcile', () => {
  it('classifies, counts and ranks', () => {
    const catalog: CatalogEvent[] = [
      {
        event_type: 'Active One',
        family: 'win_dashboard',
        last_seen_date: new Date(Date.UTC(2026, 5, 24)),
        event_count_30d: 100,
        govern_description: null,
      },
      {
        event_type: 'Onboarding - User Created',
        family: 'win_onboarding',
        last_seen_date: new Date(Date.UTC(2026, 0, 1)),
        event_count_30d: 0,
        govern_description: null,
      },
      {
        event_type: 'Orphan Event',
        family: 'win_voter_data',
        last_seen_date: new Date(Date.UTC(2026, 5, 20)),
        event_count_30d: 5,
        govern_description: null,
      },
      {
        event_type: 'page',
        family: 'amplitude_autotrack',
        last_seen_date: new Date(Date.UTC(2026, 0, 1)),
        event_count_30d: 0,
        govern_description: null,
      },
      {
        event_type: 'Brand New',
        family: 'other',
        last_seen_date: new Date(Date.UTC(2026, 5, 24)),
        event_count_30d: 10,
        govern_description: null,
      },
    ]
    const code: CodeAxis = {
      'Active One': { retired_date: '', instrumented_pr: '#1' },
      'Onboarding - User Created': { retired_date: '', instrumented_pr: '#2' },
      'Orphan Event': { retired_date: '2026-06-01', instrumented_pr: '#3' },
      page: { retired_date: '', instrumented_pr: '' },
      'Never Fired': { retired_date: '', instrumented_pr: '#9' },
    }
    const result = reconcile(catalog, [], code, TODAY)
    expect(result.status_counts).toMatchObject({
      active: 1,
      dormant: 1,
      orphaned_firing: 1,
      system: 1,
      code_unknown: 1,
      instrumented_never_observed: 1,
    })
    expect(result.flagged.map((r) => r.event_type)).toEqual([
      'Orphan Event',
      'Onboarding - User Created',
      'Never Fired',
    ])
  })

  it('flags a removed call site behind a surviving constant', () => {
    const result = reconcile(
      [
        {
          event_type: 'Dashboard - Candidate Dashboard Viewed',
          family: 'win_dashboard',
          event_count_30d: 0,
          last_seen_date: new Date(Date.UTC(2026, 5, 13)),
          govern_description: null,
        },
      ],
      [],
      {
        'Dashboard - Candidate Dashboard Viewed': {
          retired_date: '',
          instrumented_pr: '#10',
          call_site_count: '0',
          call_site_retired_date: '2026-06-13',
        },
      },
      TODAY,
    )
    expect(result.records[0].status).toBe('dormant')
    expect(result.records[0].call_site_count).toBe(0)
    expect(result.records[0].rank).toBe(2)
    expect(result.flagged.map((r) => r.event_type)).toEqual([
      'Dashboard - Candidate Dashboard Viewed',
    ])
  })

  it('elevates and stamps watchlist membership without re-proposing', () => {
    const result = reconcile(
      [
        {
          event_type: 'Dashboard - Tab Switched',
          family: 'win_dashboard',
          first_seen_date: new Date(Date.UTC(2026, 5, 1)),
          last_seen_date: new Date(Date.UTC(2026, 0, 1)),
          event_count_30d: 0,
          govern_description: null,
        },
      ],
      [],
      { 'Dashboard - Tab Switched': { retired_date: '', instrumented_pr: '#1' } },
      TODAY,
      {
        watchlistEvents: ['Dashboard - Tab Switched'],
        watchedFamilies: ['win_dashboard'],
      },
    )
    expect(result.records[0].on_watchlist).toBe(true)
    expect(result.records[0].elevated).toBe(true)
    expect(result.records[0].rank).toBe(6)
    expect(result.proposals).toEqual([])
  })

  it('stamps every watchlist status', () => {
    const catalog: CatalogEvent[] = [
      { event_type: 'Sign Up Clicked', family: 'win_onboarding', govern_description: '', event_count_30d: 5, last_seen_date: '2026-08-01', first_seen_date: '2024-01-01' },
      { event_type: 'Noise Event', family: 'win_onboarding', govern_description: '', event_count_30d: 5, last_seen_date: '2026-08-01', first_seen_date: '2026-07-20' },
      { event_type: 'Fresh Live Event', family: 'win_onboarding', govern_description: '', event_count_30d: 5, last_seen_date: '2026-08-01', first_seen_date: '2026-07-25' },
      { event_type: 'Old Untracked', family: 'win_onboarding', govern_description: '', event_count_30d: 5, last_seen_date: '2026-08-01', first_seen_date: '2020-01-01' },
    ]
    const result = reconcile(catalog, [], {}, new Date(Date.UTC(2026, 7, 3)), {
      watchlistEvents: ['Sign Up Clicked'],
      watchedFamilies: ['win_onboarding'],
      dismissedEvents: ['Noise Event'],
      okrByEvent: { 'Fresh Live Event': 'win_activated_users' },
    })
    const status = Object.fromEntries(
      result.records.map((r) => [r.event_type, r.watchlist_status]),
    )
    expect(status).toEqual({
      'Sign Up Clicked': 'tracked',
      'Noise Event': 'dismissed',
      'Fresh Live Event': 'proposed',
      'Old Untracked': '—',
    })
  })

  it('does not call a quiet recent retiree orphaned', () => {
    const result = reconcile(
      [
        {
          event_type: 'Dashboard - Campaign Plan: Community Events Displayed',
          family: 'win_dashboard',
          first_seen_date: new Date(Date.UTC(2026, 0, 1)),
          last_seen_date: new Date(Date.UTC(2026, 5, 27)),
          event_count_30d: 126,
          govern_description: null,
        },
      ],
      [],
      {
        'Dashboard - Campaign Plan: Community Events Displayed': {
          retired_date: '2026-07-13',
          instrumented_pr: '#700',
        },
      },
      new Date(Date.UTC(2026, 6, 16)),
    )
    expect(result.records[0].status).toBe('deprecating')
    expect(result.flagged).toEqual([])
  })

  it('flags a genuine orphan firing after retirement', () => {
    const result = reconcile(
      [
        {
          event_type: 'Old Rename Half',
          family: 'win_voter_data',
          last_seen_date: new Date(Date.UTC(2026, 6, 15)),
          event_count_30d: 300,
          govern_description: null,
        },
      ],
      [],
      { 'Old Rename Half': { retired_date: '2026-06-01', instrumented_pr: '#1' } },
      new Date(Date.UTC(2026, 6, 16)),
    )
    expect(result.records[0].status).toBe('orphaned_firing')
    expect(result.records[0].rank).toBe(1)
  })

  it('raises no divergence for a quiet pre-declaration window', () => {
    const result = reconcile(
      [
        {
          event_type: 'Legacy Step Completed',
          family: 'win_dashboard',
          last_seen_date: new Date(Date.UTC(2026, 5, 25)),
          event_count_30d: 50,
          govern_description:
            '<!-- gp-meta -->\npurpose line\nnot in use: 2026-07-01 (#123)\n<!-- /gp-meta -->',
        },
      ],
      [],
      { 'Legacy Step Completed': { retired_date: '', instrumented_pr: '#1' } },
      new Date(Date.UTC(2026, 6, 16)),
    )
    expect(result.records[0].divergence).toBeNull()
    expect(result.flagged).toEqual([])
  })

  it('scores metadata coverage over non-system events only', () => {
    const catalog = [
      cat('Onboarding - Office Step', 'win_onboarding', 'Fires on the office step.'),
      cat('Onboarding - Party Step', 'win_onboarding', ''),
      cat('Dashboard - Tab', 'win_dashboard', ''),
      cat('page', 'amplitude_autotrack', ''),
    ]
    const code: CodeAxis = Object.fromEntries(
      catalog.map((row) => [
        row.event_type,
        { retired_date: '', instrumented_pr: '' },
      ]),
    )
    const mc = reconcile(catalog, [], code, TODAY).metadata_coverage
    expect(mc).toEqual({
      scored: 3,
      with_description: 1,
      elevated_missing: ['Onboarding - Party Step'],
      other_missing_count: 1,
    })
  })

  it('treats a blank provenance row as code_unknown', () => {
    const blank = (eventType: string) => ({
      event_type: eventType,
      instrumented_pr: '',
      instrumented_date: '',
      retired_date: '',
      call_site_count: '',
      updated_at: '2026-09-21T11:07:29',
    })
    const result = reconcile([], [], {
      'Pro Upgrade - Pitch Viewed': blank('Pro Upgrade - Pitch Viewed'),
      'Built Never Fired': {
        ...blank('Built Never Fired'),
        instrumented_date: '2026-05-01',
      },
    }, TODAY)
    const by = Object.fromEntries(result.records.map((r) => [r.event_type, r]))
    expect(by['Pro Upgrade - Pitch Viewed'].status).toBe('code_unknown')
    expect(by['Built Never Fired'].status).toBe('instrumented_never_observed')
    expect(result.flagged.map((r) => r.event_type)).toEqual(['Built Never Fired'])
  })

  it('marks a fired blank row as code_unknown and an auto-tracked one as system', () => {
    const blank = (eventType: string) => ({
      event_type: eventType,
      retired_date: '',
      updated_at: '2026-09-21T11:07:29',
    })
    const by = Object.fromEntries(
      reconcile(
        [cat('Fires Without Code', 'other', null), cat('page', 'amplitude_autotrack', null)],
        [],
        { 'Fires Without Code': blank('Fires Without Code'), page: blank('page') },
        TODAY,
      ).records.map((r) => [r.event_type, r]),
    )
    expect(by['Fires Without Code'].status).toBe('code_unknown')
    expect(by.page.status).toBe('system')
  })

  it('holds a never-observed event inside the grace period out of the flags', () => {
    const blank = (eventType: string, extra: Record<string, string> = {}) => ({
      event_type: eventType,
      retired_date: '',
      updated_at: '2026-09-21T11:07:29',
      ...extra,
    })
    const result = reconcile([], [], {
      'Shipped Last Week': blank('Shipped Last Week', { instrumented_date: '2026-06-18' }),
      'Exactly Thirty': blank('Exactly Thirty', { instrumented_date: '2026-05-26' }),
      'Thirty One': blank('Thirty One', { instrumented_date: '2026-05-25' }),
    }, TODAY)
    expect(result.status_counts.instrumented_never_observed).toBe(3)
    expect(result.flagged.map((r) => r.event_type)).toEqual(['Thirty One'])
    expect(result.never_observed_in_grace).toEqual([
      'Exactly Thirty',
      'Shipped Last Week',
    ])
  })

  it('gives no grace without a parseable instrumented date', () => {
    const undated = reconcile([], [], {
      Undated: { event_type: 'Undated', retired_date: '', instrumented_pr: '#9' },
    }, TODAY)
    expect(undated.flagged.map((r) => r.event_type)).toEqual(['Undated'])
    expect(undated.never_observed_in_grace).toEqual([])

    const junk = reconcile([], [], {
      Junk: { event_type: 'Junk', retired_date: '', instrumented_date: 'not a date' },
    }, TODAY)
    expect(junk.flagged.map((r) => r.event_type)).toEqual(['Junk'])
  })

  it('still flags an elevated never-observed event inside the grace period', () => {
    const result = reconcile([], [], {
      'Onboarding - Account Created': {
        event_type: 'Onboarding - Account Created',
        retired_date: '',
        instrumented_date: '2026-06-18',
      },
    }, TODAY)
    expect(result.records[0].elevated).toBe(true)
    expect(result.flagged.map((r) => r.event_type)).toEqual([
      'Onboarding - Account Created',
    ])
    expect(result.never_observed_in_grace).toEqual([])
  })

  it('gives a watchlisted never-observed event elevation and no grace', () => {
    const result = reconcile([], [], {
      'Watched Step': {
        event_type: 'Watched Step',
        retired_date: '',
        instrumented_date: '2026-06-18',
      },
    }, TODAY, { watchlistEvents: ['Watched Step'] })
    expect(result.records[0].elevated).toBe(true)
    expect(result.records[0].on_watchlist).toBe(true)
    expect(result.flagged.map((r) => r.event_type)).toEqual(['Watched Step'])
  })

  it('stamps okr from the declaration', () => {
    const result = reconcile(
      [
        {
          event_type: 'Dashboard - Candidate Dashboard Viewed',
          family: 'win_dashboard',
          govern_description: null,
          event_count_30d: 0,
          last_seen_date: null,
        },
      ],
      [],
      {},
      new Date(Date.UTC(2026, 7, 4)),
      {
        watchlistEvents: ['Dashboard - Candidate Dashboard Viewed'],
        watchedFamilies: ['win_dashboard'],
        okrByEvent: {
          'Dashboard - Candidate Dashboard Viewed': 'win_active_candidates_30d',
        },
      },
    )
    expect(result.records[0].okr).toBe('win_active_candidates_30d')
    expect(result.records[0].on_watchlist).toBe(true)
  })

  it('lists only OKR-leg proposals and counts the rest', () => {
    const result = reconcile(
      [
        { event_type: 'Leg Event', family: 'win_onboarding', govern_description: '', event_count_30d: 5, last_seen_date: '2026-08-01', first_seen_date: '2026-07-25' },
        { event_type: 'Other Event', family: 'win_onboarding', govern_description: '', event_count_30d: 5, last_seen_date: '2026-08-01', first_seen_date: '2026-07-25' },
      ],
      [],
      {},
      new Date(Date.UTC(2026, 7, 3)),
      {
        watchedFamilies: ['win_onboarding'],
        okrByEvent: { 'Leg Event': 'win_activated_users' },
      },
    )
    expect(result.proposals.map((p) => p.event_type)).toEqual(['Leg Event'])
    expect(result.unneeded_proposal_count).toBe(1)
    const status = Object.fromEntries(
      result.records.map((r) => [r.event_type, r.watchlist_status]),
    )
    expect(status['Other Event']).toBe('—')
  })

  it('derives base events from qualified leg keys when okrEvents is absent', () => {
    const result = reconcile(
      [{ event_type: 'Leg Event', family: 'win_onboarding', govern_description: '', event_count_30d: 5, last_seen_date: '2026-08-01', first_seen_date: '2026-07-25' }],
      [],
      {},
      new Date(Date.UTC(2026, 7, 3)),
      {
        watchedFamilies: ['win_onboarding'],
        okrByEvent: { 'Leg Event[excluding product=serve]': 'win_activated_users' },
      },
    )
    expect(result.records[0].okr_base).toBe(true)
    expect(result.proposals.map((p) => p.event_type)).toEqual(['Leg Event'])
  })
})

describe('proposeWatchlistRemovals', () => {
  it('proposes retired watched rows, skipping OKR legs and kept rows', () => {
    const code: CodeAxis = {
      A: { retired_date: '2026-07-13' },
      B: { retired_date: '' },
      C: { retired_date: '2026-09-01' },
    }
    expect(proposeWatchlistRemovals(['A', 'B'], code, [], [])).toEqual([
      { event_type: 'A', reason: 'retired', retired_date: new Date(Date.UTC(2026, 6, 13)) },
    ])
    expect(proposeWatchlistRemovals(['A'], code, ['A'], [])).toEqual([])
    expect(proposeWatchlistRemovals(['A'], code, [], ['A'])).toEqual([])
    expect(proposeWatchlistRemovals(['A'], {}, [], [])).toEqual([])
    expect(
      proposeWatchlistRemovals(['A', 'C'], code, [], []).map((r) => r.event_type),
    ).toEqual(['A', 'C'])
  })
})

describe('labelFindings', () => {
  const lab = (
    eventType: string,
    overrides: Partial<CatalogEvent> = {},
  ): CatalogEvent => ({
    event_type: eventType,
    family: 'other',
    first_seen_date: new Date(Date.UTC(2026, 5, 10)),
    event_count_30d: 10,
    govern_product: null,
    product_label_conflict: false,
    ...overrides,
  })

  it('flags a new unlabeled other event', () => {
    expect(labelFindings([lab('New Thing')], TODAY)).toEqual([
      {
        event_type: 'New Thing',
        kind: 'no_product_label',
        family: 'other',
        first_seen_date: new Date(Date.UTC(2026, 5, 10)),
      },
    ])
  })

  it('skips dismissed, system, old, quiet, labeled and placed rows', () => {
    expect(
      labelFindings(
        [
          lab('Dismissed Thing'),
          lab('page', { family: 'amplitude_autotrack' }),
          lab('Old Thing', { first_seen_date: shift(TODAY, -(PROPOSAL_WINDOW_DAYS + 1)) }),
          lab('Quiet Thing', { event_count_30d: 0 }),
          lab('Labeled Thing', { govern_product: 'win' }),
          lab('Placed Thing', { family: 'win_onboarding' }),
        ],
        TODAY,
        ['Dismissed Thing'],
      ),
    ).toEqual([])
  })

  it('flags a conflict at any age', () => {
    const out = labelFindings(
      [
        lab('Old Conflict', {
          family: 'win_onboarding',
          first_seen_date: new Date(Date.UTC(2024, 0, 1)),
          event_count_30d: 0,
          govern_product: 'win',
          product_label_conflict: true,
        }),
        lab('Dismissed Conflict', { product_label_conflict: true }),
      ],
      TODAY,
      ['Dismissed Conflict'],
    )
    expect(out.map((r) => [r.event_type, r.kind])).toEqual([
      ['Old Conflict', 'product_label_conflict'],
    ])
  })
})

describe('diffFlagged', () => {
  const flagged = (eventType: string, status: string) =>
    ({ event_type: eventType, status }) as never

  it('treats a first run as all new', () => {
    expect(diffFlagged([flagged('A', 'dormant'), flagged('B', 'orphaned_firing')], null)).toEqual({
      new: ['A', 'B'],
      resolved: [],
      still_open: [],
      escalated: [],
    })
  })

  it('diffs against a prior map', () => {
    expect(
      diffFlagged([flagged('B', 'orphaned_firing'), flagged('C', 'dormant')], {
        A: 'dormant',
        B: 'orphaned_firing',
      }),
    ).toEqual({ new: ['C'], resolved: ['A'], still_open: ['B'], escalated: [] })
  })

  it('surfaces a status escalation', () => {
    expect(diffFlagged([flagged('B', 'orphaned_firing')], { B: 'dormant' })).toEqual({
      new: [],
      resolved: [],
      still_open: [],
      escalated: ['B'],
    })
  })
})

describe('watchlist loading', () => {
  it('reads dismissed rows but ignores Queue C dismissals', () => {
    const dir = tempDir()
    const path = join(dir, 'mon.yaml')
    writeFileSync(
      path,
      'watched_families: [win_onboarding]\n' +
        'events:\n  - {event: "Sign Up Clicked", product: win, family: win_onboarding}\n' +
        'dismissed:\n' +
        '  - {event: "Noise Event", reason: "UI micro-interaction", date: "2026-08-03"}\n' +
        '  - {event: "Viewed[path=/polls]", reason: "r", date: "2026-09-23", metric: win_active_candidates_30d}\n',
    )
    expect(loadWatchlist(path)).toEqual([
      ['win_onboarding'],
      ['Sign Up Clicked'],
      ['Noise Event'],
    ])
  })

  it('returns empty for a missing file', () => {
    const dir = tempDir()
    expect(loadWatchlist(join(dir, 'absent.yaml'))).toEqual([[], [], []])
    expect(loadWatchlistKept(join(dir, 'absent.yaml'))).toEqual(new Set())
  })

  it('reads kept rows', () => {
    const dir = tempDir()
    const path = join(dir, 'w.yaml')
    writeFileSync(path, 'kept:\n  - {event: "A", reason: "r", date: "2026-10-21"}\n')
    expect(loadWatchlistKept(path)).toEqual(new Set(['A']))
  })
})

describe('prependLog', () => {
  const HEADER = '# Analytics event-health log\n\nPreamble.\n\n## Status legend\n\n| a | b |\n'

  it('inserts below the header and above prior runs', () => {
    const dir = tempDir()
    const path = join(dir, 'log.md')
    writeFileSync(path, `${HEADER}\n## 2026-06-26\n\nolder digest\n`)
    prependLog(path, '## 2026-07-13\n\nnewer digest\n')
    const text = readFileSync(path, 'utf8')
    expect(text.startsWith(HEADER)).toBe(true)
    expect(text.indexOf('## 2026-07-13')).toBeLessThan(
      text.indexOf('## 2026-06-26'),
    )
    expect(text).toContain('newer digest\n\n## 2026-06-26')
  })

  it('appends when no dated section exists yet', () => {
    const dir = tempDir()
    const path = join(dir, 'log.md')
    writeFileSync(path, HEADER)
    prependLog(path, '## 2026-07-13\n\nfirst digest\n')
    expect(readFileSync(path, 'utf8')).toBe(
      `${HEADER}\n## 2026-07-13\n\nfirst digest\n`,
    )
  })

  it('creates a missing file', () => {
    const dir = tempDir()
    const path = join(dir, 'nested', 'log.md')
    prependLog(path, '## 2026-07-13\n\nfirst digest\n')
    expect(readFileSync(path, 'utf8')).toBe('## 2026-07-13\n\nfirst digest\n')
  })
})

describe('renderDigestSection', () => {
  const flag = (eventType: string, rank: number, status: string, extra: Record<string, unknown> = {}) =>
    ({
      event_type: eventType,
      rank,
      status,
      elevated: false,
      event_count_30d: 0,
      last_seen_date: null,
      anomaly: null,
      instrumented_pr: null,
      call_site_count: null,
      call_site_retired_date: null,
      divergence: null,
      ...extra,
    }) as never

  const noChanges = { new: [], resolved: [], still_open: [], escalated: [] }

  const digest = (flagged: never[], overrides: Record<string, unknown> = {}) =>
    renderDigestSection(
      {
        run_date: new Date(Date.UTC(2026, 5, 26)),
        current_week_basis: 'complete weeks before 2026-06-22',
        total_events: 100,
        status_counts: { active: 90 },
        metadata_coverage: null,
        proposals: [],
        label_findings: [],
        unneeded_proposal_count: 0,
        removal_proposals: [],
        flagged,
        records: flagged,
        never_observed_in_grace: [],
        ...overrides,
      } as never,
      noChanges,
    )

  it('splits call-site removals by deploy in the cause key', () => {
    const sept1 = flag('A', 2, 'dormant', { call_site_count: 0, call_site_retired_date: '2026-09-01' })
    const sept8 = flag('B', 2, 'dormant', { call_site_count: 0, call_site_retired_date: '2026-09-08' })
    expect(causeKey(sept1)).toBe('call_site_removed@2026-09-01')
    expect(causeKey(sept1)).not.toBe(causeKey(sept8))
    expect(causeLabel(causeKey(sept1))).toBe('call sites removed on 2026-09-01')
  })

  it('orders clusters by rank then size and keeps elevated visible', () => {
    const clusters = clusterFlagged([
      flag('Orphan', 1, 'orphaned_firing'),
      flag('Gone A', 2, 'dormant', { call_site_count: 0, call_site_retired_date: '2026-09-01' }),
      flag('Gone B', 2, 'dormant', { call_site_count: 0, call_site_retired_date: '2026-09-01' }),
      flag('Gone C', 2, 'dormant', { call_site_count: 0, call_site_retired_date: '2026-09-01', elevated: true }),
    ])
    expect(clusters.map((c) => c.cause)).toEqual([
      'orphaned_firing',
      'call_site_removed@2026-09-01',
    ])
    expect(clusters.map((c) => c.count)).toEqual([1, 3])
    expect(clusters[1].elevated).toEqual(['Gone C'])
  })

  it('groups by cause and folds per-event detail into a details block', () => {
    const out = digest([
      flag('Gone A', 2, 'dormant', { call_site_count: 0, call_site_retired_date: '2026-09-01' }),
      flag('Gone B', 2, 'dormant', { call_site_count: 0, call_site_retired_date: '2026-09-01' }),
    ])
    expect(out).toContain('### Flagged (by cause)')
    expect(out).toContain('**call sites removed on 2026-09-01** — 2 event(s)')
    expect(out).toContain('Gone A · Gone B')
    expect(out).toContain('<details><summary>Per-event detail (2)</summary>')
    expect(out).toContain('| Gone A |')
    expect(out).toContain('2 priority in 1 cause(s)')
  })

  it('collapses the dormant tail and caps the changes line', () => {
    const out = digest(
      [
        flag('Orphan', 1, 'orphaned_firing', { elevated: true, event_count_30d: 9 }),
        flag('Tail A', 8, 'dormant'),
        flag('Tail B', 8, 'dormant'),
      ],
      {
        status_counts: { active: 90, dormant: 8, orphaned_firing: 1, system: 1 },
        metadata_coverage: {
          scored: 60,
          with_description: 45,
          elevated_missing: ['Onboarding - Party Step'],
          other_missing_count: 14,
        },
        proposals: [
          {
            event_type: 'Onboarding - New Step',
            family: 'win_onboarding',
            first_seen_date: new Date(Date.UTC(2026, 5, 1)),
          },
        ],
      },
    )
    expect(out).toContain('## 2026-06-26')
    expect(out).toContain('1 priority in 1 cause(s), 2 dormant tail')
    expect(out).toContain('| 1 orphaned-firing')
    expect(out).toContain('**Dormant tail (2)**')
    expect(out).toContain('Tail A · Tail B')
    expect(out).not.toContain('Tail A |')
    expect(out).not.toContain('- new: 20')
    expect(out).toContain('### Metadata completeness')
    expect(out).toContain('45/60 (75%)')
    expect(out).toContain('fill first): Onboarding - Party Step')
    expect(out).toContain('missing a description: 14 (not listed)')
    expect(out).toContain('### Watchlist proposals (OKR legs)')
    expect(out).toContain(
      '- {event: "Onboarding - New Step", product: win, family: win_onboarding',
    )
  })

  it('caps a long changes list', () => {
    const out = renderDigestSection(
      {
        run_date: new Date(Date.UTC(2026, 5, 26)),
        current_week_basis: 'x',
        total_events: 1,
        status_counts: {},
        metadata_coverage: null,
        proposals: [],
        label_findings: [],
        unneeded_proposal_count: 0,
        removal_proposals: [],
        flagged: [],
        records: [],
        never_observed_in_grace: [],
      } as never,
      {
        new: Array.from({ length: 20 }, (_, i) => `e${i}`),
        resolved: ['x'],
        still_open: [],
        escalated: [],
      },
    )
    expect(out).toContain('- new: 20 (see flagged table)')
    expect(out).toContain('- resolved: x')
  })

  it('renders the call_sites=0 evidence', () => {
    const out = digest([
      flag('Dashboard - Candidate Dashboard Viewed', 2, 'dormant', {
        call_site_count: 0,
        call_site_retired_date: '2026-06-13',
      }),
    ])
    expect(out).toContain('| 2 call site removed, name constant remains |')
    expect(out).toContain('call_sites=0 (removed 2026-06-13)')
  })

  it('renders the latched anchor table and omits it when nothing is latched', () => {
    const latched = digest([], {
      latches: {
        'Viewed[path=/dashboard]': {
          metric: 'win_active_candidates_30d',
          since: '2026-05-18',
          reference: 1234.5,
          consecutive: 4,
          latched: true,
        },
      },
    })
    expect(latched).toContain('### OKR anchors dormant (latched)')
    expect(latched).toContain(
      '| Viewed[path=/dashboard] | win_active_candidates_30d | 2026-05-18 | 1234.5 /wk |',
    )
    expect(latched).toContain('There is no dismiss path.')

    const unlatched = digest([], {
      latches: {
        'Viewed[path=/dashboard]': {
          metric: 'm',
          since: '2026-05-18',
          reference: 1,
          consecutive: 1,
          latched: false,
        },
      },
    })
    expect(unlatched).not.toContain('### OKR anchors dormant (latched)')
  })

  it('survives a latch record a hand edit broke', () => {
    const out = digest([], {
      latches: { 'Viewed[path=/dashboard]': { latched: true, since: '2026-05-18' } },
    })
    expect(out).toContain('| Viewed[path=/dashboard] | ? | 2026-05-18 | ? /wk |')
  })

  it('shouts when the anchor read failed, and keeps rendering', () => {
    const out = digest([], { anchor_problems: ['token missing'] })
    expect(out).toContain('> **OKR dormancy checks degraded.** token missing')
    expect(out).toContain('### Flagged (by cause)')
  })

  it('counts events held by the grace period', () => {
    expect(
      digest([], {
        never_observed_in_grace: ['Shipped Last Week', 'Exactly Thirty'],
      }),
    ).toContain(
      `**Too new to judge (2)**: instrumented in the last ${NEVER_OBSERVED_GRACE_DAYS} ` +
        'days and not fired yet, so not flagged: Shipped Last Week · Exactly Thirty',
    )
    expect(digest([])).not.toContain('Too new to judge')
  })

  it('renders removals, the no-question count and labels', () => {
    const out = digest([], {
      removal_proposals: [
        { event_type: 'Old Step', reason: 'retired', retired_date: new Date(Date.UTC(2026, 6, 13)) },
      ],
      unneeded_proposal_count: 7,
      label_findings: [
        { event_type: 'New Thing', kind: 'no_product_label', family: 'other', first_seen_date: new Date(Date.UTC(2026, 5, 10)) },
        { event_type: 'Mixed', kind: 'product_label_conflict', family: 'other', first_seen_date: null },
      ],
    })
    expect(out).toContain('### Watchlist removals')
    expect(out).toContain('| Old Step | 2026-07-13 |')
    expect(out).toContain(
      '7 new event(s) in watched families with no question; see the JSON report.',
    )
    expect(out).toContain('### Labels')
    expect(out).toContain('no_product_label')
    expect(out).toContain('product_label_conflict')

    const heading = out.indexOf('### Watchlist proposals (OKR legs)')
    expect(out).toContain('No OKR leg to add.')
    expect(
      out.indexOf('7 new event(s) in watched families with no question'),
    ).toBeGreaterThan(heading)

    const bare = digest([])
    expect(bare).not.toContain('Watchlist removals')
    expect(bare).not.toContain('no question')
    expect(bare).not.toContain('### Labels')
  })

  it('labels the latched rank', () => {
    const out = digest([
      flag('Campaign Plan - Campaign Tracker Viewed', 0, 'active', {
        elevated: true,
        call_site_count: 0,
        okr: 'win_active_candidates_30d',
        latched: true,
      }),
    ])
    const causes = out.split('### Flagged (by cause)')[1].split('<details>')[0]
    expect(causes).toContain('OKR anchor dormant')
  })
})

describe('qualified legs SQL', () => {
  it('ANDs the event and path predicates', () => {
    const sql = buildQualifiedWeeklySql([
      new Leg('Viewed', '/dashboard'),
    ])
    expect(sql).toContain(
      "(event_type = 'Viewed' and event_properties:path::string = '/dashboard')",
    )
    expect(sql).toContain('mart_analytics.amplitude_events')
  })

  it('excludes the declared property value with a coalesce', () => {
    const leg = new Leg('VO - Completed', null, null, [['method', ['manual']]])
    const sql = buildQualifiedWeeklySql([leg])
    expect(sql).toContain(
      "(event_type = 'VO - Completed' and coalesce(event_properties:method::string, '') not in ('manual'))",
    )
    expect(sql).not.toContain("event_properties:method::string <>")
    expect(sql).toContain("then 'VO - Completed[excluding method=manual]'")
  })

  it('escapes single quotes in a declared event name', () => {
    expect(
      buildQualifiedWeeklySql([new Leg("Wizard's View", '/x')]),
    ).toContain("'Wizard''s View'")
  })

  it('is empty for no qualified legs', () => {
    expect(
      buildQualifiedWeeklySql([new Leg('Viewed')]),
    ).toBe('')
  })

  it('refuses a property name that is not an identifier', () => {
    expect(() =>
      buildQualifiedWeeklySql([
        new Leg('E', null, null, [['a::string) or (1=1', ['x']]]),
      ]),
    ).toThrow(/not a plain identifier/)
  })

  it('keys legs the way the registry does', () => {
    expect(new Leg('Viewed', '/dashboard').key).toBe('Viewed[path=/dashboard]')
    expect(new Leg('Viewed', '/dashboard').registryKey).toBe(
      'Viewed[path=/dashboard]',
    )
    expect(new Leg('VO', null, null, [['method', ['manual']]]).registryKey).toBe(
      'VO',
    )
  })
})

describe('loadCodeAxis', () => {
  it('reads the committed provenance CSV into a keyed map', () => {
    const dir = tempDir()
    const path = join(dir, 'p.csv')
    writeFileSync(
      path,
      'event_type,retired_date,instrumented_pr\nA,,"#1"\n"B, with comma",2026-01-01,#2\n',
    )
    expect(loadCodeAxis(path)).toMatchObject({
      A: { event_type: 'A', retired_date: '', instrumented_pr: '#1' },
      'B, with comma': { event_type: 'B, with comma', retired_date: '2026-01-01' },
    })
  })

  it('defaults to the committed path beside the module', () => {
    expect(CODE_CSV.endsWith('instrumentation_data/amplitude_event_provenance.csv')).toBe(
      true,
    )
  })
})

describe('qualified weekly SQL in the leg predicate', () => {
  it('quotes declared values so an apostrophe cannot break out', () => {
    expect(
      buildQualifiedWeeklySql([new Leg("Wizard's View")]),
    ).toBe('')
  })
})

describe('runMonitor', () => {
  const TRACKER = 'Campaign Plan - Campaign Tracker Viewed'
  const METRIC = 'win_active_candidates_30d'
  const PATH_KEY = 'Viewed[path=/dashboard]'
  const CODE_COLS = [
    'event_type',
    'retired_date',
    'instrumented_pr',
    'call_site_count',
    'call_site_retired_date',
  ]

  const weeksBefore = (
    eventType: string,
    counts: number[],
    pagePathOrExcluding: string | null | [string, string[]][] = null,
  ): WeeklyRow[] => {
    const key =
      typeof pagePathOrExcluding === 'string' || pagePathOrExcluding === null
        ? new Leg(eventType, pagePathOrExcluding).key
        : new Leg(eventType, null, null, pagePathOrExcluding).key
    return [...counts].reverse().map((n, index) => ({
      event_type: key,
      week_start: shift(MONDAY, -7 * (index + 1)),
      n,
    }))
  }

  const fakeQuery =
    (
      catalogRows: CatalogEvent[],
      weeklyRows: WeeklyRow[],
      pathRows: WeeklyRow[] = [],
      seenSql?: string[],
    ) =>
    async (sql: string): Promise<QueryResultRow[]> => {
      seenSql?.push(sql)
      if (sql.includes('amplitude_event_catalog')) {
        return catalogRows as unknown as QueryResultRow[]
      }
      if (sql.includes('leg_key')) {
        return pathRows as unknown as QueryResultRow[]
      }
      return weeklyRows as unknown as QueryResultRow[]
    }

  const env = (
    codeRows: Record<string, unknown>[],
    latches: Record<string, unknown> | null = null,
    watchlist = 'events: []\n',
  ) => {
    const dir = tempDir()
    const csvPath = join(dir, 'provenance.csv')
    writeFileSync(
      csvPath,
      [
        CODE_COLS.join(','),
        ...codeRows.map((row) =>
          CODE_COLS.map((col) => String(row[col] ?? '')).join(','),
        ),
      ].join('\n') + '\n',
    )
    const watchlistPath = join(dir, 'watchlist.yaml')
    writeFileSync(watchlistPath, watchlist)
    const statePath = join(dir, 'state.json')
    if (latches !== null) {
      writeFileSync(statePath, JSON.stringify({ latches, flagged: {} }))
    }
    return { csvPath, watchlistPath, statePath }
  }

  const latch = (reference = 1000, latched = true) => ({
    metric: METRIC,
    since: '2026-05-18',
    reference,
    consecutive: 4,
    latched,
  })

  it('reaches the flagged list after the rolling baseline absorbs the break', async () => {
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: TRACKER, call_site_count: 3 }],
      { [TRACKER]: latch() },
    )
    const [result, changes] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 8)], weeksBefore(TRACKER, [2, 2, 2, 2, 2])),
      { today: TODAY, csvPath, watchlistPath, statePath, anchors: { [METRIC]: [new Leg(TRACKER)] } },
    )
    const record = result.records.find((r) => r.event_type === TRACKER)
    expect(record?.anomaly).toBeNull()
    const flagged = result.flagged.filter((r) => r.event_type === TRACKER)
    expect(flagged).toHaveLength(1)
    expect(flagged[0]).toBe(record)
    expect(flagged[0].rank).toBe(0)
    expect(flagged[0].latched).toBe(true)
    expect(changes.new).toContain(TRACKER)
  })

  it('flags nothing for the same data without the latch', async () => {
    const { csvPath, watchlistPath } = env([{ event_type: TRACKER, call_site_count: 3 }])
    const [result] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 8)], weeksBefore(TRACKER, [2, 2, 2, 2, 2])),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath: join(tempDir(), 'absent.json'),
        anchors: { [METRIC]: [new Leg(TRACKER)] },
      },
    )
    expect(result.flagged.map((r) => r.event_type)).not.toContain(TRACKER)
  })

  const runWithLatchedPathLeg = async () => {
    const { csvPath, watchlistPath, statePath } = env(
      [
        { event_type: TRACKER, call_site_count: 3 },
        { event_type: 'Ghost Event', call_site_count: 1 },
      ],
      { [PATH_KEY]: latch(500) },
    )
    return runMonitor(
      fakeQuery(
        [
          cat('Viewed', 'amplitude_autotrack', '', 4_460_000),
          cat(TRACKER, 'win_dashboard', 'Tracker.', 8),
        ],
        weeksBefore('Viewed', [100, 100, 100, 100, 100]),
        weeksBefore('Viewed', [3, 3], '/dashboard'),
      ),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: { [METRIC]: [new Leg('Viewed', '/dashboard')] },
      },
    )
  }

  it('synthesizes a flagged row for a latched path leg', async () => {
    const [result] = await runWithLatchedPathLeg()
    const synthetic = result.flagged[0]
    expect(synthetic.event_type).toBe(PATH_KEY)
    expect(synthetic.rank).toBe(0)
    expect(synthetic.okr).toBe(METRIC)
    expect(synthetic.status).toBe('okr_anchor_dormant')
    expect(synthetic.event_count_30d).toBe(6)
  })

  it('keeps the synthesized row out of the catalog counts', async () => {
    const [result] = await runWithLatchedPathLeg()
    expect(result.records.map((r) => r.event_type)).not.toContain(PATH_KEY)
    expect(result.total_events).toBe(3)
    expect(result.status_counts.okr_anchor_dormant).toBeUndefined()
  })

  it('passes the whole warehouse series to the latch', async () => {
    const { csvPath, watchlistPath, statePath } = env([
      { event_type: TRACKER, call_site_count: 3 },
    ])
    const seen: Record<string, unknown> = {}
    const mod = await import('./okr-latch')
    const spy = vi.spyOn(mod, 'updateLatches')
    const [result] = await runMonitor(
      fakeQuery(
        [cat(TRACKER, 'win_dashboard', 'Tracker.', 8), cat('Unrelated Event', 'win_other', 'Other.', 99)],
        [...weeksBefore(TRACKER, [2, 2]), ...weeksBefore('Unrelated Event', [99, 99])],
      ),
      { today: TODAY, csvPath, watchlistPath, statePath, anchors: { [METRIC]: [new Leg(TRACKER)] } },
    )
    for (const call of spy.mock.calls) seen.series = call[1]
    spy.mockRestore()
    expect(Object.keys(seen.series as object)).toContain('Unrelated Event')
    expect(result.records.find((r) => r.event_type === TRACKER)?.okr).toBe(METRIC)
  })

  it('reports anchor problems from the live read', async () => {
    const { csvPath, watchlistPath, statePath } = env([
      { event_type: TRACKER, call_site_count: 3 },
    ])
    const mod = await import('./sem-anchors')
    const spy = vi
      .spyOn(mod, 'loadAnchors')
      .mockResolvedValue({ anchors: {}, problems: ['token missing'] })
    const [result, changes] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 8)], []),
      { today: TODAY, csvPath, watchlistPath, statePath },
    )
    spy.mockRestore()
    expect(result.anchor_problems).toEqual(['token missing'])
    expect(result.latches).toEqual({})
    expect(result.okr_markers_unavailable).toBe(true)
    expect(renderDigestSection(result, changes)).toContain(
      'OKR markers are unavailable this run',
    )
  })

  it('holds the latches across a degraded anchor read', async () => {
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: TRACKER, call_site_count: 3 }],
      { [TRACKER]: latch() },
    )
    const mod = await import('./sem-anchors')
    const spy = vi
      .spyOn(mod, 'loadAnchors')
      .mockResolvedValue({ anchors: {}, problems: ['token missing'] })
    const [result] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 8)], []),
      { today: TODAY, csvPath, watchlistPath, statePath },
    )
    spy.mockRestore()
    expect(result.latches?.[TRACKER].reference).toBe(1000)
    expect(
      result.flagged.some((r) => r.event_type === TRACKER && r.rank === 0),
    ).toBe(true)
  })

  it('clears a latch the semantic layer stopped declaring', async () => {
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: TRACKER, call_site_count: 3 }],
      { [TRACKER]: latch() },
    )
    const [result] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 8)], []),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: { [METRIC]: [new Leg('Some Other Event')] },
      },
    )
    expect(result.latches).toEqual({})
    expect(result.flagged.map((r) => r.event_type)).not.toContain(TRACKER)
  })

  it('creates a latch from the series with no prior state', async () => {
    const weekly: WeeklyRow[] = [
      ...[5, 4, 3].map((offset) => ({
        event_type: TRACKER,
        week_start: shift(MONDAY, -7 * offset),
        n: 1000,
      })),
      ...weeksBefore('Unrelated Event', [99, 99, 99, 99, 99]),
    ]
    const { csvPath, watchlistPath } = env([{ event_type: TRACKER, call_site_count: 3 }])
    const [result] = await runMonitor(
      fakeQuery(
        [cat(TRACKER, 'win_dashboard', 'Tracker.', 0), cat('Unrelated Event', 'win_other', 'Other.', 99)],
        weekly,
      ),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath: join(tempDir(), 'no-prior.json'),
        anchors: { [METRIC]: [new Leg(TRACKER)] },
      },
    )
    const record = result.latches?.[TRACKER]
    expect(record?.latched).toBe(true)
    expect(record?.consecutive).toBe(2)
    expect(record?.reference).toBe(750)
    expect(
      result.flagged.some((r) => r.event_type === TRACKER && r.rank === 0),
    ).toBe(true)
  })

  it('never watches or queries a historical leg', async () => {
    const { csvPath, watchlistPath, statePath } = env([
      { event_type: TRACKER, call_site_count: 3 },
    ])
    const seenSql: string[] = []
    const mod = await import('./okr-latch')
    const spy = vi.spyOn(mod, 'updateLatches')
    await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 8)], [], [], seenSql),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: {
          [METRIC]: [
            new Leg('Old Name', '/old', 'historical'),
            new Leg(TRACKER),
          ],
        },
      },
    )
    const watched = (spy.mock.calls[0][2] ?? {}) as Record<string, string>
    spy.mockRestore()
    expect(Object.keys(watched)).not.toContain('Old Name[path=/old]')
    expect(Object.keys(watched)).toContain(TRACKER)
    expect(seenSql.some((sql) => sql.includes('/old'))).toBe(false)
  })

  it('queries the path surface a registry names but the declaration omits', async () => {
    const behavior =
      'behaviors:\n' +
      '  - id: polls_viewed\n' +
      '    product: win\n' +
      `    metric: ${METRIC}\n` +
      '    surfaces:\n' +
      '      - {path: a.tsx, label: polls, instrumented_by: "Viewed", page_path: "/polls"}\n'
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: 'Viewed', call_site_count: 1 }],
      null,
      behavior,
    )
    const seenSql: string[] = []
    await runMonitor(
      fakeQuery(
        [cat('Viewed', 'amplitude_autotrack', '', 4_460_000)],
        weeksBefore('Viewed', [100, 100, 100, 100, 100]),
        [
          ...weeksBefore('Viewed', [3, 3], '/dashboard'),
          ...weeksBefore('Viewed', [5, 5], '/polls'),
        ],
        seenSql,
      ),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: { [METRIC]: [new Leg('Viewed', '/dashboard')] },
      },
    )
    expect(seenSql.some((sql) => sql.includes('/polls'))).toBe(true)
  })

  it('does not latch an undeclared path surface', async () => {
    const behavior =
      'behaviors:\n' +
      '  - id: polls_viewed\n' +
      '    product: win\n' +
      `    metric: ${METRIC}\n` +
      '    surfaces:\n' +
      '      - {path: a.tsx, label: polls, instrumented_by: "Viewed", page_path: "/polls"}\n'
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: 'Viewed', call_site_count: 1 }],
      null,
      behavior,
    )
    const [result] = await runMonitor(
      fakeQuery(
        [cat('Viewed', 'amplitude_autotrack', '', 4_460_000)],
        weeksBefore('Viewed', [100, 100, 100, 100, 100]),
        [
          ...weeksBefore('Viewed', [3, 3], '/dashboard'),
          ...weeksBefore('Viewed', [5, 5], '/polls'),
        ],
      ),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: { [METRIC]: [new Leg('Viewed', '/dashboard')] },
      },
    )
    expect(result.latches?.['Viewed[path=/polls]']).toBeUndefined()
  })

  it('watches the narrowed slice rather than the whole event', async () => {
    const OUTREACH = 'Voter Outreach - Campaign Completed'
    const key = 'Voter Outreach - Campaign Completed[excluding method=manual]'
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: OUTREACH, call_site_count: 2 }],
      { [key]: { ...latch(300), metric: 'win_activated_users' } },
    )
    const seenSql: string[] = []
    const [result] = await runMonitor(
      fakeQuery(
        [cat(OUTREACH, 'win_voter_outreach', 'Outreach terminal.', 900)],
        weeksBefore(OUTREACH, [300, 300, 300, 300, 300]),
        weeksBefore(OUTREACH, [1, 1], [['method', ['manual']]]),
        seenSql,
      ),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: {
          win_activated_users: [
            new Leg(OUTREACH, null, null, [['method', ['manual']]]),
          ],
        },
      },
    )
    expect(
      seenSql.some((sql) =>
        sql.includes("coalesce(event_properties:method::string, '')"),
      ),
    ).toBe(true)
    const synthetic = result.flagged[0]
    expect(synthetic.event_type).toBe(key)
    expect(synthetic.okr).toBe('win_activated_users')
    expect(result.flagged.map((r) => r.event_type)).not.toContain(OUTREACH)
  })

  it('reports a metric whose every leg is historical', async () => {
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: TRACKER, call_site_count: 3 }],
      { 'Old Name': { ...latch(), metric: 'win_dead_metric' } },
    )
    const [result] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 8)], []),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: { win_dead_metric: [new Leg('Old Name', null, 'historical')] },
      },
    )
    expect(
      result.anchor_problems?.some((p) => p.includes('win_dead_metric')),
    ).toBe(true)
    expect(result.latches).toEqual({})
  })

  it('does not resurrect a recovered latch on a partial read', async () => {
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: TRACKER, call_site_count: 3 }],
      { [TRACKER]: latch() },
    )
    const mod = await import('./sem-anchors')
    const spy = vi.spyOn(mod, 'loadAnchors').mockResolvedValue({
      anchors: { [METRIC]: [new Leg(TRACKER)] },
      problems: ['one sem file unreadable'],
    })
    const [result] = await runMonitor(
      fakeQuery(
        [cat(TRACKER, 'win_dashboard', 'Tracker.', 5000)],
        weeksBefore(TRACKER, [1000, 1000, 1000, 1000, 1000]),
      ),
      { today: TODAY, csvPath, watchlistPath, statePath },
    )
    spy.mockRestore()
    expect(TRACKER in (result.latches ?? {})).toBe(false)
    expect(result.flagged.every((r) => r.rank !== 0)).toBe(true)
  })

  it('skips records a hand edit broke when holding latches', async () => {
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: TRACKER, call_site_count: 3 }],
      {
        'No Metric Leg': { latched: true, since: '2026-05-18' },
        'Junk Leg': 'not a mapping',
        [PATH_KEY]: latch(),
      },
    )
    const mod = await import('./sem-anchors')
    const spy = vi
      .spyOn(mod, 'loadAnchors')
      .mockResolvedValue({ anchors: {}, problems: ['token missing'] })
    const [result] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 8)], []),
      { today: TODAY, csvPath, watchlistPath, statePath },
    )
    spy.mockRestore()
    expect('No Metric Leg' in (result.latches ?? {})).toBe(false)
    expect('Junk Leg' in (result.latches ?? {})).toBe(false)
    expect(result.latches?.[PATH_KEY].metric).toBe(METRIC)
  })

  it('reports warehouse staleness without holding a latch clear open', async () => {
    const weekly = (oldestOffset: number) =>
      Array.from({ length: 5 }, (_, index) => ({
        event_type: TRACKER,
        week_start: shift(MONDAY, -7 * (oldestOffset + index)),
        n: 500,
      }))
    const { csvPath, watchlistPath, statePath } = env([
      { event_type: TRACKER, call_site_count: 3 },
    ])
    const [stale] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 2000)], weekly(2)),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: { [METRIC]: [new Leg(TRACKER)] },
      },
    )
    expect(stale.warehouse_lag_problems).toHaveLength(1)
    expect(stale.warehouse_lag_problems?.[0]).toContain('2026-06-08')
    expect(stale.warehouse_lag_problems?.[0]).toContain('2026-06-15')
    expect(stale.anchor_problems).toEqual(stale.warehouse_lag_problems)

    const [current] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 2000)], weekly(1)),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath: join(tempDir(), 'fresh.json'),
        anchors: { [METRIC]: [new Leg(TRACKER)] },
      },
    )
    expect(current.warehouse_lag_problems).toEqual([])
    expect(current.anchor_problems).toEqual([])
  })

  it('never claims staleness on an empty weekly result', async () => {
    const { csvPath, watchlistPath, statePath } = env([
      { event_type: TRACKER, call_site_count: 3 },
    ])
    const [result] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 8)], []),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: { [METRIC]: [new Leg(TRACKER)] },
      },
    )
    expect(result.warehouse_lag_problems).toEqual([])
  })

  it('lets a recovered leg clear while the warehouse is stale', async () => {
    const weekly = Array.from({ length: 5 }, (_, index) => ({
      event_type: TRACKER,
      week_start: shift(MONDAY, -7 * (2 + index)),
      n: 1000,
    }))
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: TRACKER, call_site_count: 3 }],
      { [TRACKER]: latch(1000) },
    )
    const [result] = await runMonitor(
      fakeQuery([cat(TRACKER, 'win_dashboard', 'Tracker.', 5000)], weekly),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: { [METRIC]: [new Leg(TRACKER)] },
      },
    )
    expect(result.warehouse_lag_problems?.length).toBeGreaterThan(0)
    expect(TRACKER in (result.latches ?? {})).toBe(false)
  })

  it('proposes removing a retired events row, and not a behavior-only event', async () => {
    const watchlist =
      'events:\n  - {event: "Old Step", product: win, family: win_onboarding}\n'
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: 'Old Step', retired_date: '2026-03-01' }],
      null,
      watchlist,
    )
    const [result] = await runMonitor(
      fakeQuery([cat('Old Step', 'win_onboarding', 'Old.', 0)], []),
      { today: TODAY, csvPath, watchlistPath, statePath, anchors: {} },
    )
    expect(result.removal_proposals.map((r) => r.event_type)).toEqual(['Old Step'])
    expect(
      result.records.find((r) => r.event_type === 'Old Step')?.watchlist_status,
    ).toBe('remove_proposed')
    expect(result.new_removal_proposals).toEqual(['Old Step'])

    const behaviorOnly =
      'events: []\n' +
      'behaviors:\n' +
      '  - id: b1\n' +
      '    question: Q?\n' +
      '    surfaces:\n' +
      '      - {path: x.tsx, label: x, instrumented_by: "Old Step"}\n'
    const second = env(
      [{ event_type: 'Old Step', retired_date: '2026-03-01' }],
      null,
      behaviorOnly,
    )
    const [result2] = await runMonitor(
      fakeQuery([cat('Old Step', 'win_onboarding', 'Old.', 0)], []),
      {
        today: TODAY,
        csvPath: second.csvPath,
        watchlistPath: second.watchlistPath,
        statePath: second.statePath,
        anchors: {},
      },
    )
    expect(result2.removal_proposals).toEqual([])
  })

  it('respects a kept row', async () => {
    const watchlist =
      'events:\n  - {event: "Old Step", product: win, family: win_onboarding}\n' +
      'kept:\n  - {event: "Old Step", reason: "still read", date: "2026-10-21"}\n'
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: 'Old Step', retired_date: '2026-03-01' }],
      null,
      watchlist,
    )
    const [result] = await runMonitor(
      fakeQuery([cat('Old Step', 'win_onboarding', 'Old.', 0)], []),
      { today: TODAY, csvPath, watchlistPath, statePath, anchors: {} },
    )
    expect(result.removal_proposals).toEqual([])
  })

  it('treats a first run as all-new removals and a repeat as standing', async () => {
    const watchlist =
      'events:\n  - {event: "Old Step", product: win, family: win_onboarding}\n'
    const { csvPath, watchlistPath, statePath } = env(
      [{ event_type: 'Old Step', retired_date: '2026-03-01' }],
      null,
      watchlist,
    )
    const run = () =>
      runMonitor(fakeQuery([cat('Old Step', 'win_onboarding', 'Old.', 0)], []), {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: {},
      })
    expect((await run())[0].new_removal_proposals).toEqual(['Old Step'])
    writeFileSync(
      statePath,
      JSON.stringify({ flagged: {}, removal_proposals: ['Old Step'] }),
    )
    expect((await run())[0].new_removal_proposals).toEqual([])
  })

  it('proposes adding a qualified leg base event and never removing it', async () => {
    const catalog = [
      {
        ...cat('Leg Event', 'win_onboarding', 'L.', 5),
        first_seen_date: shift(TODAY, -10),
      },
    ]
    const first = env([], null, 'watched_families: [win_onboarding]\nevents: []\n')
    const [result] = await runMonitor(fakeQuery(catalog, []), {
      today: TODAY,
      csvPath: first.csvPath,
      watchlistPath: first.watchlistPath,
      statePath: first.statePath,
      anchors: {
        [METRIC]: [new Leg('Leg Event', null, null, [['product', ['serve']]])],
      },
    })
    expect(result.proposals.map((p) => p.event_type)).toEqual(['Leg Event'])

    const second = env(
      [{ event_type: 'Leg Event', retired_date: '2026-03-01' }],
      null,
      'events:\n  - {event: "Leg Event", product: win, family: win_onboarding}\n',
    )
    const [removals] = await runMonitor(
      fakeQuery([cat('Leg Event', 'win_onboarding', 'L.', 0)], []),
      {
        today: TODAY,
        csvPath: second.csvPath,
        watchlistPath: second.watchlistPath,
        statePath: second.statePath,
        anchors: {
          [METRIC]: [new Leg('Leg Event', null, null, [['product', ['serve']]])],
        },
      },
    )
    expect(removals.removal_proposals).toEqual([])
    expect(
      removals.records.find((r) => r.event_type === 'Leg Event')?.okr_base,
    ).toBe(true)
  })

  it('reports alignment findings for the registry', async () => {
    const dead = 'Dashboard - Candidate Dashboard Viewed'
    const watchlist =
      'behaviors:\n' +
      '  - id: weekly_active_candidates\n' +
      '    metric: win_active_candidates_30d\n' +
      '    product: win\n' +
      '    surfaces:\n' +
      `      - {path: a.tsx, label: dashboard_visit, instrumented_by: "${dead}"}\n` +
      `      - {path: b.tsx, label: tracker, instrumented_by: "${TRACKER}"}\n`
    const { csvPath, watchlistPath, statePath } = env(
      [
        { event_type: TRACKER, call_site_count: 3 },
        { event_type: dead, retired_date: '2026-07-13' },
      ],
      null,
      watchlist,
    )
    const [result, changes] = await runMonitor(
      fakeQuery(
        [cat(TRACKER, 'win_dashboard', 'Tracker.', 8), cat(dead, 'win_dashboard', 'Old.', 0)],
        [],
      ),
      {
        today: TODAY,
        csvPath,
        watchlistPath,
        statePath,
        anchors: {
          [METRIC]: [
            new Leg('Viewed', '/dashboard'),
            new Leg(dead, null, 'historical'),
            new Leg(TRACKER),
          ],
        },
      },
    )
    const kinds = new Set((result.anchor_alignment ?? []).map((f) => f.kind))
    expect(kinds.has('surface_on_historical_leg')).toBe(true)
    expect(kinds.has('declared_leg_unmonitored')).toBe(true)
    expect(renderDigestSection(result, changes)).toContain(
      '### Registry vs semantic layer',
    )
  })
})

describe('runMonitor with a partial sem read', () => {
  it('does not accuse a correct metric pointer', async () => {
    const TRACKER = 'Campaign Plan - Campaign Tracker Viewed'
    const dir = tempDir()
    const csvPath = join(dir, 'p.csv')
    writeFileSync(
      csvPath,
      'event_type,retired_date,instrumented_pr,call_site_count,call_site_retired_date\n' +
        `${TRACKER},,,3,\n`,
    )
    const watchlistPath = join(dir, 'w.yaml')
    writeFileSync(
      watchlistPath,
      'behaviors:\n' +
        '  - id: weekly_active_candidates\n' +
        '    metric: win_active_candidates_30d\n' +
        '    product: win\n' +
        '    surfaces:\n' +
        `      - {path: b.tsx, label: tracker, instrumented_by: "${TRACKER}"}\n` +
        '  - id: serve_behavior\n' +
        '    metric: serve_missing_metric\n' +
        '    product: serve\n' +
        '    surfaces:\n' +
        `      - {path: c.tsx, label: tracker_serve, instrumented_by: "${TRACKER}"}\n`,
    )
    const mod = await import('./sem-anchors')
    const spy = vi.spyOn(mod, 'loadAnchors').mockResolvedValue({
      anchors: { win_active_candidates_30d: [new Leg(TRACKER)] },
      problems: ['the serve sem file could not be read'],
    })
    const [result] = await runMonitor(
      async (sql) => {
        if (sql.includes('amplitude_event_catalog')) {
          return [cat(TRACKER, 'win_dashboard', 'Tracker.', 8)] as unknown as QueryResultRow[]
        }
        return []
      },
      { today: TODAY, csvPath, watchlistPath, statePath: join(dir, 's.json') },
    )
    spy.mockRestore()
    expect(
      (result.anchor_alignment ?? []).filter((f) => f.kind === 'metric_undeclared'),
    ).toEqual([])
    expect(result.anchor_problems).not.toEqual([])
  })
})

describe('parseArgs', () => {
  it('reads every flag the scheduled run passes', () => {
    expect(
      parseArgs([
        '--slack',
        '--gap-slack',
        '/tmp/gap.json',
        '--json',
        '/tmp/report.json',
        '--today',
        '2026-06-25',
        '--csv',
        'c.csv',
        '--watchlist',
        'w.yaml',
        '--state',
        's.json',
        '--log',
        'l.md',
      ]),
    ).toEqual({
      slack: true,
      gapSlack: '/tmp/gap.json',
      json: '/tmp/report.json',
      today: '2026-06-25',
      csv: 'c.csv',
      watchlist: 'w.yaml',
      state: 's.json',
      log: 'l.md',
      noLog: false,
    })
  })

  it('recognizes --no-log and rejects unknown flags', () => {
    expect(parseArgs(['--no-log']).noLog).toBe(true)
    expect(() => parseArgs(['--nope'])).toThrow(/unrecognized argument/)
    expect(() => parseArgs(['--today'])).toThrow(/needs a value/)
  })
})

describe('main CLI', () => {
  const stubResult = (overrides: Record<string, unknown> = {}) =>
    ({
      run_date: new Date(Date.UTC(2026, 6, 21)),
      current_week_basis: 'x',
      flagged: [],
      status_counts: {},
      total_events: 0,
      metadata_coverage: null,
      proposals: [],
      label_findings: [],
      unneeded_proposal_count: 0,
      removal_proposals: [],
      records: [],
      never_observed_in_grace: [],
      ...overrides,
    }) as never

  const stubMonitor = (
    result: unknown,
    changes: Record<string, string[]> = {
      new: [],
      escalated: [],
      resolved: [],
      still_open: [],
    },
  ) => (async () => [result, changes]) as never

  const baseArgs = (dir: string) => [
    '--today',
    '2026-07-21',
    '--csv',
    join(dir, 'c.csv'),
    '--watchlist',
    join(dir, 'w.yaml'),
    '--state',
    join(dir, 'state.json'),
  ]

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('leaves the cron-authored state file byte-identical under --no-log', async () => {
    const dir = tempDir()
    const statePath = join(dir, 'state.json')
    const before = '{"run_date": "2026-07-14", "flagged": {}, "latches": {}}\n'
    writeFileSync(statePath, before)
    const { main } = await import('./analytics-event-health')
    const code = await main([...baseArgs(dir), '--no-log', '--log', join(dir, 'log.md')], {
      runMonitor: stubMonitor(stubResult()),
    })
    expect(code).toBe(0)
    expect(readFileSync(statePath, 'utf8')).toBe(before)
  })

  it('persists flagged, anomalous, latches and removal proposals for the next run', async () => {
    const dir = tempDir()
    const statePath = join(dir, 'state.json')
    const latches = {
      'Viewed[path=/dashboard]': {
        metric: 'win_active_candidates_30d',
        since: '2026-05-18',
        reference: 1234.5,
        consecutive: 4,
        latched: true,
      },
    }
    const { main } = await import('./analytics-event-health')
    const code = await main([...baseArgs(dir), '--log', join(dir, 'log.md')], {
      runMonitor: stubMonitor(
        stubResult({
          flagged: [
            { event_type: 'A', status: 'dormant', anomaly: { current: 1, baseline: 9 } },
            { event_type: 'B', status: 'active', anomaly: null },
          ],
          latches,
          removal_proposals: [
            { event_type: 'B', reason: 'retired', retired_date: new Date(Date.UTC(2026, 6, 13)) },
            { event_type: 'A', reason: 'retired', retired_date: new Date(Date.UTC(2026, 6, 13)) },
          ],
        }),
      ),
    })
    expect(code).toBe(0)
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual({
      run_date: '2026-07-21',
      flagged: { A: 'dormant', B: 'active' },
      anomalous: ['A'],
      latches,
      removal_proposals: ['A', 'B'],
    })
  })

  it('writes the JSON report with dates serialized as ISO strings', async () => {
    const dir = tempDir()
    const jsonPath = join(dir, 'report.json')
    const { main } = await import('./analytics-event-health')
    await main([...baseArgs(dir), '--no-log', '--json', jsonPath], {
      runMonitor: stubMonitor(
        stubResult({
          removal_proposals: [
            { event_type: 'A', reason: 'retired', retired_date: new Date(Date.UTC(2026, 6, 13)) },
          ],
        }),
      ),
    })
    expect(JSON.parse(readFileSync(jsonPath, 'utf8')).removal_proposals[0]).toEqual({
      event_type: 'A',
      reason: 'retired',
      retired_date: '2026-07-13',
    })
  })

  it('survives a Date inside a latch record', async () => {
    const dir = tempDir()
    const statePath = join(dir, 'state.json')
    const { main } = await import('./analytics-event-health')
    const code = await main([...baseArgs(dir), '--log', join(dir, 'log.md')], {
      runMonitor: stubMonitor(
        stubResult({
          latches: {
            'Viewed[path=/dashboard]': {
              metric: 'm',
              since: '2026-05-18',
              reference: 1,
              consecutive: 2,
              latched: true,
              first_seen: new Date(Date.UTC(2026, 4, 18)),
            },
          },
        }),
      ),
    })
    expect(code).toBe(0)
    expect(
      JSON.parse(readFileSync(statePath, 'utf8')).latches['Viewed[path=/dashboard]']
        .first_seen,
    ).toBe('2026-05-18')
  })

  it('passes the gap payload through to the digest poster', async () => {
    const dir = tempDir()
    const gapPath = join(dir, 'gap.json')
    writeFileSync(
      gapPath,
      JSON.stringify({
        new_count: 2,
        status: 'ok',
        pending_count: 0,
        new_gaps: [],
        browse_url: null,
        feedback_url: null,
      }),
    )
    vi.stubEnv('SLACK_APP_BOT_TOKEN', 't')
    vi.stubEnv('SLACK_EVENT_LIFECYCLE_CHANNEL_ID', 'c')
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const seen: Record<string, unknown> = {}
    const { main } = await import('./analytics-event-health')
    const code = await main(
      [...baseArgs(dir), '--no-log', '--slack', '--gap-slack', gapPath],
      {
        runMonitor: stubMonitor(stubResult({ flagged: [], proposals: [] })),
        postDigest: (async (_result: unknown, _changes: unknown, options: Record<string, unknown>) => {
          Object.assign(seen, options)
          return '1.1'
        }) as never,
      },
    )
    expect(code).toBe(0)
    expect((seen.gap as { new_count: number }).new_count).toBe(2)
  })

  it('degrades to a health-only post when the gap file is missing', async () => {
    const dir = tempDir()
    vi.stubEnv('SLACK_APP_BOT_TOKEN', 't')
    vi.stubEnv('SLACK_EVENT_LIFECYCLE_CHANNEL_ID', 'c')
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    let posted = false
    const { main } = await import('./analytics-event-health')
    const code = await main(
      [...baseArgs(dir), '--no-log', '--slack', '--gap-slack', join(dir, 'nope.json')],
      {
        // A real change, so the post is not suppressed and the gap argument is reached.
        runMonitor: stubMonitor(
          stubResult({
            flagged: [
              {
                event_type: 'A',
                status: 'dormant',
                rank: 8,
                okr: null,
                on_watchlist: false,
                elevated: false,
                anomaly: null,
                event_count_30d: 0,
                last_seen_date: null,
                instrumented_pr: null,
                divergence: null,
                gpmeta: null,
              },
            ],
          }),
          { new: ['A'], escalated: [], resolved: [], still_open: [] },
        ),
        postDigest: (async (_r: unknown, _c: unknown, options: Record<string, unknown>) => {
          posted = true
          expect(options.gap).toBeNull()
          return null
        }) as never,
      },
    )
    expect(code).toBe(0)
    expect(posted).toBe(true)
  })

  it('skips the Slack post cleanly without credentials', async () => {
    const dir = tempDir()
    vi.stubEnv('SLACK_APP_BOT_TOKEN', '')
    vi.stubEnv('SLACK_EVENT_LIFECYCLE_CHANNEL_ID', '')
    const { main } = await import('./analytics-event-health')
    expect(
      await main([...baseArgs(dir), '--no-log', '--slack'], {
        runMonitor: stubMonitor(stubResult()),
      }),
    ).toBe(0)
  })

  it('rejects a malformed --today', async () => {
    const { main } = await import('./analytics-event-health')
    expect(await main(['--today', 'not-a-date'], {})).toBe(2)
  })

  it('stamps the run-level anchor problems and warehouse lag as triage items', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const lag =
      'The warehouse has loaded no event rows past the week of 2026-06-08.'
    const { buildSlackTriage } = await import('./analytics-event-health')
    const result = stubResult({
      anchor_problems: ['GP_DATA_PLATFORM_READ_TOKEN is not set', lag],
      warehouse_lag_problems: [lag],
      flagged: [
        {
          event_type: 'A',
          status: 'dormant',
          rank: 8,
          okr: null,
          on_watchlist: false,
          elevated: false,
          anomaly: null,
          event_count_30d: 0,
          last_seen_date: null,
          instrumented_pr: null,
          divergence: null,
          gpmeta: null,
        },
      ],
    })
    const triage = await buildSlackTriage(
      result,
      { new: ['A'], escalated: [], resolved: [], still_open: [] },
      null,
      null,
    )
    const tiers: Record<string, string> = {}
    for (const item of triage?.items ?? []) tiers[item.headline] = item.tier
    expect(tiers['GP_DATA_PLATFORM_READ_TOKEN is not set']).toBe('red')
    expect(tiers[lag]).toBe('yellow')
    expect(
      (triage?.items ?? []).filter((item) => item.headline === lag),
    ).toHaveLength(1)
    expect((triage?.items ?? []).some((item) => item.okr === 'run-level')).toBe(true)
  })

  it('does not force a post for a stale warehouse alone', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const lag = 'The warehouse has loaded no event rows past the week of 2026-06-08.'
    const { buildSlackTriage } = await import('./analytics-event-health')
    expect(
      await buildSlackTriage(
        stubResult({ anchor_problems: [lag], warehouse_lag_problems: [lag] }),
        { new: [], escalated: [], resolved: [], still_open: [] },
        null,
        null,
      ),
    ).toBeNull()
  })

  it('keeps the anchor problem text intact after the judge runs', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const { buildSlackTriage } = await import('./analytics-event-health')
    const triage = await buildSlackTriage(
      stubResult({ anchor_problems: ['first problem', 'second problem'] }),
      { new: [], escalated: [], resolved: [], still_open: [] },
      null,
      null,
    )
    expect((triage?.items ?? []).slice(0, 2).map((i) => i.headline)).toEqual([
      'first problem',
      'second problem',
    ])
    expect((triage?.items ?? [])[0].action).toContain(
      'GP_DATA_PLATFORM_READ_TOKEN',
    )
  })

  it('adds the unavailable-OKR-markers item as red', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const { buildSlackTriage } = await import('./analytics-event-health')
    const triage = await buildSlackTriage(
      stubResult({ okr_markers_unavailable: true, anchor_problems: ['token missing'] }),
      { new: [], escalated: [], resolved: [], still_open: [] },
      null,
      null,
    )
    const item = (triage?.items ?? []).find((i) =>
      String(i.headline).includes('OKR markers are unavailable'),
    )
    expect(item?.tier).toBe('red')
  })

  it('includes only case-2 alignment findings, as yellow', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const { buildSlackTriage } = await import('./analytics-event-health')
    const triage = await buildSlackTriage(
      stubResult({
        flagged: [
          {
            event_type: 'A',
            status: 'dormant',
            rank: 8,
            okr: null,
            on_watchlist: false,
            elevated: false,
            anomaly: null,
            event_count_30d: 0,
            last_seen_date: null,
            instrumented_pr: null,
            divergence: null,
            gpmeta: null,
          },
        ],
        anchor_alignment: [
          { case: 1, kind: 'metric_undeclared', behavior_id: 'b', metric: 'm', surface_label: null, event_key: '', suggested: '', evidence: {}, headline: 'case one' },
          { case: 2, kind: 'k', behavior_id: 'b', metric: 'm', surface_label: 's', event_key: 'Old', suggested: 'New', evidence: {}, headline: 'case two' },
        ],
      }),
      { new: ['A'], escalated: [], resolved: [], still_open: [] },
      null,
      null,
    )
    const heads = (triage?.items ?? []).map((i) => i.headline)
    expect(heads).toContain('case two')
    expect(heads).not.toContain('case one')
    expect(
      (triage?.items ?? []).find((i) => i.headline === 'case two')?.tier,
    ).toBe('yellow')
  })

  it('returns null on a quiet run with no items', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const { buildSlackTriage } = await import('./analytics-event-health')
    expect(
      await buildSlackTriage(
        stubResult(),
        { new: [], escalated: [], resolved: [], still_open: [] },
        null,
        null,
      ),
    ).toBeNull()
  })

  it('keeps an undated removal that still fires', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const base = {
      okr: null,
      on_watchlist: false,
      elevated: false,
      anomaly: null,
      last_seen_date: null,
      instrumented_pr: null,
      divergence: null,
      gpmeta: null,
      call_site_retired_date: null,
    }
    const { buildSlackTriage } = await import('./analytics-event-health')
    const triage = await buildSlackTriage(
      stubResult({
        total_events: 2,
        flagged: [
          { ...base, event_type: 'Aliased', status: 'active', rank: 2, call_site_count: 0, event_count_30d: 2167 },
          { ...base, event_type: 'Orphan', status: 'orphaned_firing', rank: 1, call_site_count: null, event_count_30d: 9 },
        ],
      }),
      { new: ['Aliased', 'Orphan'], escalated: [], resolved: [], still_open: [] },
      null,
      null,
    )
    expect((triage?.items ?? []).map((i) => i.event_type).sort()).toEqual([
      'Aliased',
      'Orphan',
    ])
  })
})

describe('event-state-slack', () => {
  const CREATED = {
    event: 'Onboarding Step Completed',
    change_type: 'created',
    status: 'active',
    product: 'product:win',
    family: 'win_onboarding',
    purpose: 'Fires when a candidate completes an onboarding step.',
    source: 'PR #591',
    author: 'tristan',
    supersession: 'original',
    explorer_url: 'https://explorer.example/events',
  }

  const RESULT = {
    run_date: '2026-07-01',
    total_events: 472,
    status_counts: { active: 312, dormant: 88, retired: 72 },
    proposals: [
      { event_type: 'ai_chat_message_sent', family: 'win_ai' },
    ],
    flagged: [
      {
        event_type: 'donation_submitted',
        status: 'active',
        family: 'serve_donate',
        event_count_30d: 96,
        anomaly: { current: 96, baseline: 1204 },
        rank: 4,
      },
      {
        event_type: 'meeting_rsvp',
        status: 'active',
        family: 'win_onboarding',
        event_count_30d: 40,
        anomaly: null,
        rank: 6,
      },
    ],
  }

  const CHANGES = {
    new: ['donation_submitted', 'meeting_rsvp'],
    resolved: [],
    still_open: [],
    escalated: ['poll_created'],
  }
  const QUIET = { new: [], resolved: [], still_open: ['x'], escalated: [] }

  const triage = (items: unknown[], status = 'ok') =>
    ({ status, items }) as never

  const titem = (
    event: string,
    tier: string,
    extra: Record<string, unknown> = {},
  ) => ({
    id: event,
    event_type: event,
    tier,
    rules_tier: tier,
    headline: 'h',
    action: '',
    okr: null,
    change: 'new',
    prior_status: null,
    status: 'dormant',
    instrumented_pr: null,
    ...extra,
  })

  class FakeTransport {
    calls: { url: string; body: unknown; headers: Record<string, string> }[] = []
    constructor(private readonly tsSeq: string[] = ['1111.1', '2222.2']) {}
    async call(url: string, init: { headers: Record<string, string>; body: string }) {
      this.calls.push({ url, body: JSON.parse(init.body), headers: init.headers })
      const index = this.calls.length - 1
      const ts = this.tsSeq[index] ?? '9999.9'
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        text: JSON.stringify({ ok: true, ts }),
      }
    }
  }

  it('renders Source A metadata blocks', () => {
    const blocks = buildMetadataBlocks(CREATED)
    const text = flattenText(blocks)
    expect(blocks[0].type).toBe('header')
    expect(blocks[0].text?.text).toContain('🆕')
    expect(text).toContain('Onboarding Step Completed')
    expect(text).toContain('active')
    expect(text).toContain('win_onboarding')
    expect(text).toContain('PR #591')
    expect(text).toContain('tristan')
    expect(text).toContain('https://explorer.example/events')
  })

  it('shows a supersession only when it is not "original"', () => {
    const text = flattenText(
      buildMetadataBlocks({
        ...CREATED,
        change_type: 'retired',
        supersession: 'superseded by Share Link Copied',
        source: 'manual (dev feedback)',
      }),
    )
    expect(text).toContain('→ superseded by Share Link Copied')
    expect(text).toContain('manual (dev feedback)')
    expect(flattenText(buildMetadataBlocks(CREATED))).not.toContain('→ original')
  })

  it('lists changed fields on an update', () => {
    const text = flattenText(
      buildMetadataBlocks({
        ...CREATED,
        change_type: 'updated',
        changed: ['purpose', 'tags'],
      }),
    )
    expect(text).toContain('✏️')
    expect(text).toContain('Changed: purpose, tags')
  })

  it('gates on changes, anomalies, gaps, removals and red items', () => {
    expect(shouldPost(RESULT, CHANGES)).toBe(true)
    expect(
      shouldPost(RESULT, { new: [], resolved: ['x'], still_open: [], escalated: [] }),
    ).toBe(true)
    expect(
      shouldPost(RESULT, { new: [], resolved: [], still_open: [], escalated: ['a'] }),
    ).toBe(true)
    expect(
      shouldPost(RESULT, QUIET, { priorAnomalous: new Set(['donation_submitted']) }),
    ).toBe(false)
    expect(shouldPost(RESULT, QUIET, { priorAnomalous: new Set() })).toBe(true)
    expect(
      shouldPost(RESULT, QUIET, {
        priorAnomalous: new Set(['donation_submitted']),
        gap: { new_count: 1 },
      }),
    ).toBe(true)
    expect(shouldPost(RESULT, QUIET, { priorAnomalous: new Set(['donation_submitted']) })).toBe(
      false,
    )
    expect(shouldPost(RESULT, QUIET, { priorAnomalous: null })).toBe(false)
    expect(shouldPost(RESULT, QUIET)).toBe(false)
    expect(
      shouldPost(
        { ...RESULT, removal_proposals: [{ event_type: 'A', retired_date: '2026-07-13' }], new_removal_proposals: ['A'] },
        QUIET,
        { priorAnomalous: new Set(['donation_submitted']) },
      ),
    ).toBe(true)
    expect(
      shouldPost(
        { ...RESULT, removal_proposals: [{ event_type: 'A', retired_date: '2026-07-13' }], new_removal_proposals: [] },
        QUIET,
        { priorAnomalous: new Set(['donation_submitted']) },
      ),
    ).toBe(false)
    expect(shouldPost(RESULT, QUIET, { redOpen: true })).toBe(true)
    expect(shouldPost(RESULT, QUIET, { redOpen: false })).toBe(false)
    expect(shouldPost(RESULT, QUIET, { redOpen: true, priorAnomalous: new Set() })).toBe(true)
    expect(
      shouldPost(
        { ...RESULT, flagged: [] },
        QUIET,
        { priorAnomalous: null, gap: { new_count: 1 } },
      ),
    ).toBe(true)
    expect(
      shouldPost(
        { ...RESULT, flagged: [] },
        QUIET,
        { priorAnomalous: new Set(['donation_submitted']) },
      ),
    ).toBe(false)
  })

  it('builds a digest parent and thread', () => {
    const [parent, thread] = buildDigestBlocks(RESULT, CHANGES, { triage: triage([]) })
    expect(parent.length).toBeGreaterThan(0)
    expect(thread.length).toBeGreaterThan(0)
    const text = flattenText(thread)
    expect(text).toContain('donation_submitted')
    expect(text).toContain('1,204')
    expect(text).toContain('96')
    expect(text).toContain('ai_chat_message_sent')
  })

  it('truncates a long proposal list with an overflow indicator', () => {
    const many = {
      ...RESULT,
      proposals: Array.from({ length: 20 }, (_, i) => ({
        event_type: `evt_${i}`,
        family: 'win_ai',
      })),
    }
    const text = flattenText(
      buildDigestBlocks(many, CHANGES, { triage: triage([]) })[1],
    )
    expect(text).toContain('evt_0')
    expect(text).not.toContain('evt_19')
    expect(text).toContain('…and 5 more')
  })

  it('summarizes the gap section in three states', () => {
    expect(buildGapSummaryLine({ new_count: 3, status: 'ok', pending_count: 0 })).toContain(
      '3 new',
    )
    expect(buildGapSummaryLine({ new_count: 0, status: 'ok', pending_count: 0 })).toContain(
      'No new',
    )
    const unavailable = buildGapSummaryLine({
      new_count: 0,
      status: 'skipped: ANTHROPIC_API_KEY unset',
      pending_count: 7,
    })
    expect(unavailable).toContain('unavailable')
    expect(unavailable).toContain('7')
    const singular = buildGapSummaryLine({
      new_count: 1,
      status: 'ok',
      pending_count: 0,
    })
    expect(singular).toContain('1 new instrumentation gap')
    expect(singular).not.toContain('1 new instrumentation gaps')
    expect(buildGapSummaryLine({ status: 'ok', new_count: 1, low_value_count: 3 })).toBe(
      '🧭 1 new instrumentation gap (+3 low value, not listed)',
    )
  })

  it('keeps a single judge blip quiet and escalates a sustained one', () => {
    const blip = buildGapSummaryLine({
      new_count: 0,
      status: 'failed: overloaded',
      pending_count: 25,
      judge_consecutive_failures: 1,
    })
    expect(blip).toContain('this run')
    expect(blip).not.toContain('consecutive')

    const sustained = buildGapSummaryLine({
      new_count: 0,
      status: 'failed: overloaded',
      pending_count: 25,
      judge_consecutive_failures: 4,
    })
    expect(sustained).toContain('4 consecutive runs')
    expect(sustained).toContain('25')
    expect(sustained).not.toContain('this run')

    expect(
      buildGapSummaryLine({
        new_count: 0,
        status: 'failed: overloaded',
        pending_count: 3,
        judge_consecutive_failures: 2,
      }),
    ).toContain('2 consecutive runs')

    expect(
      buildGapSummaryLine({
        new_count: 0,
        status: 'failed: overloaded',
        pending_count: 7,
      }),
    ).toContain('unavailable this run')
  })

  it('renders the gap thread only when there are new gaps', () => {
    expect(buildGapThreadBlocks({ new_gaps: [], browse_url: 'http://browse' })).toEqual([])
    expect(buildGapThreadBlocks({})).toEqual([])

    const blocks = buildGapThreadBlocks({
      new_count: 1,
      status: 'ok',
      pending_count: 0,
      new_gaps: [
        { rank: 0, id: '/a', surface_type: 'route', dashboard_question: 'q' },
      ],
      browse_url: 'http://browse',
      feedback_url: 'http://fb',
    })
    const text = flattenText(blocks)
    expect(text).toContain('/a')
    expect(text).toContain('http://browse')
    expect(text).toContain('http://fb')
  })

  it('shows gap overflow when the list is capped', () => {
    const text = flattenText(
      buildGapThreadBlocks({
        new_count: 15,
        new_gaps: Array.from({ length: 10 }, (_, i) => ({
          rank: 0,
          id: `/g${i}`,
          surface_type: 'route',
          dashboard_question: 'q',
        })),
        browse_url: 'http://browse',
        feedback_url: 'http://fb',
      }),
    )
    expect(text).toContain('5 more')
  })

  it('omits an absent link label and renders an extend fix in place of the question', () => {
    const text = flattenText(
      buildGapThreadBlocks({
        new_count: 1,
        new_gaps: [
          {
            rank: 1,
            id: 'a',
            surface_type: 'form_submit',
            dashboard_question: 'q',
            fix: 'extend',
            extend_event: 'E',
            extend_property: 'p',
          },
        ],
        browse_url: 'http://browse',
        feedback_url: null,
      }),
    )
    expect(text).toContain('Browse gaps')
    expect(text).not.toContain('Set disposition')
    expect(text).toContain('extend `E` with `p`')
    expect(text).not.toContain(' — q')
  })

  const gapWithNew = (runDate = '2026-08-03') => ({
    status: 'ok',
    run_date: runDate,
    new_count: 1,
    new_gaps: [
      {
        rank: 1,
        id: 'a',
        surface_type: 'route',
        dashboard_question: 'q',
      },
    ],
    browse_url: 'https://console',
    feedback_url: 'https://gh',
  })

  it('shows the triage invocation whenever either queue has work', () => {
    const quiet = { new: ['X'], escalated: [], resolved: [], still_open: [] }
    const empty = {
      run_date: '2026-08-03',
      flagged: [],
      proposals: [],
      status_counts: {},
      total_events: 0,
    }
    expect(
      JSON.stringify(
        buildDigestBlocks(empty, quiet, { gap: gapWithNew(), triage: triage([]) })[1],
      ),
    ).toContain('/triage-instrumentation-gaps 2026-08-03')

    const proposalsOnly = {
      run_date: '2026-08-05',
      flagged: [],
      proposals: [{ event_type: 'E', family: 'serve' }],
      status_counts: {},
      total_events: 1,
    }
    const noNewGap = {
      status: 'ok',
      run_date: '2026-08-05',
      new_count: 0,
      new_gaps: [],
    }
    expect(
      JSON.stringify(
        buildDigestBlocks(proposalsOnly, quiet, { gap: noNewGap, triage: triage([]) })[1],
      ),
    ).toContain('/triage-instrumentation-gaps 2026-08-05')
    expect(
      JSON.stringify(
        buildDigestBlocks(proposalsOnly, quiet, { gap: null, triage: triage([]) })[1],
      ),
    ).toContain('/triage-instrumentation-gaps 2026-08-05')

    const noWork = {
      run_date: '2026-08-05',
      flagged: [],
      proposals: [],
      status_counts: {},
      total_events: 1,
    }
    expect(
      JSON.stringify(
        buildDigestBlocks(noWork, quiet, { gap: noNewGap, triage: triage([]) })[1],
      ),
    ).not.toContain('/triage-instrumentation-gaps')
  })

  it('renders the triage line for a standing removal alone', () => {
    expect(
      buildTriageInvocation(
        {
          ...RESULT,
          removal_proposals: [{ event_type: 'A', retired_date: '2026-07-13' }],
          new_removal_proposals: [],
        },
        null,
      ),
    ).not.toBeNull()
    expect(buildGapSummaryLine({ new_count: 5, status: 'ok' })).toContain('5 new')
    expect(
      buildTriageInvocation(
        { run_date: '2026-08-05', flagged: [], proposals: [] },
        { status: 'ok', new_count: 0, new_gaps: [] },
      ),
    ).toBeNull()
  })

  it('appends the gap line to the parent and its detail to the thread', () => {
    const [parent, thread] = buildDigestBlocks(RESULT, CHANGES, {
      gap: gapWithNew(),
      triage: triage([]),
    })
    expect(flattenText(parent)).toContain('1 new gap')
    const text = flattenText(thread)
    expect(text).toContain('`a`')
    expect(text).toContain('https://console')
    expect(buildDigestBlocks(RESULT, CHANGES, { gap: gapWithNew(), triage: triage([]) })[0].length).toBeGreaterThan(
      0,
    )
  })

  it('orders red, yellow and fyi and keeps fyi detail in the thread', () => {
    const items = [
      titem('OkrEvent', 'red', { headline: 'went quiet', action: 'check PR #1124', okr: 'Active Candidates' }),
      titem('WatchEvent', 'yellow', { headline: 'newly dormant' }),
      titem('PlainEvent', 'fyi'),
    ]
    const changes = {
      new: ['OkrEvent', 'WatchEvent', 'PlainEvent'],
      escalated: [],
      resolved: [],
      still_open: [],
    }
    const [parent, thread] = buildDigestBlocks(
      { run_date: '2026-08-04', flagged: [], proposals: [], status_counts: { active: 300 }, total_events: 300 },
      changes,
      { triage: triage(items) },
    )
    const text = flattenText(parent)
    expect(text).toContain('🔴 Needs action (1)')
    expect(text).toContain('OKR: Active Candidates')
    expect(text).toContain('went quiet')
    expect(text).toContain('→ check PR #1124')
    expect(text).toContain('🟡 Worth watching (1)')
    expect(text.indexOf('🔴')).toBeLessThan(text.indexOf('🟡'))
    expect(text.indexOf('🟡')).toBeLessThan(text.indexOf('ℹ️'))
    expect(text).toContain('1 informational change')
    expect(text).not.toContain('PlainEvent')
    expect(flattenText(thread)).toContain('PlainEvent')
  })

  it('mentions the channel only when something is red', () => {
    const changes = { new: ['E'], escalated: [], resolved: [], still_open: [] }
    const base = {
      run_date: '2026-08-04',
      flagged: [],
      proposals: [],
      status_counts: {},
      total_events: 0,
    }
    expect(
      flattenText(
        buildDigestBlocks(base, changes, {
          triage: triage([titem('E', 'red', { okr: 'Signups' })]),
        })[0],
      ),
    ).toContain('<!here>')
    expect(
      flattenText(
        buildDigestBlocks(base, changes, {
          triage: triage([titem('E', 'yellow')]),
        })[0],
      ),
    ).not.toContain('<!here>')
  })

  it('caps the yellow tier with an overflow line', () => {
    const items = Array.from({ length: 12 }, (_, i) => titem(`E${i}`, 'yellow'))
    const text = flattenText(
      buildDigestBlocks(
        { run_date: '2026-08-04', flagged: [], proposals: [], status_counts: {}, total_events: 0 },
        { new: items.map((i) => i.id), escalated: [], resolved: [], still_open: [] },
        { triage: triage(items) },
      )[0],
    )
    expect(text).toContain('🟡 Worth watching (12)')
    expect(text).toContain('…and 2 more')
  })

  it('chunks the red and yellow sections under the Slack text cap', () => {
    const red = Array.from({ length: 12 }, (_, i) =>
      titem(`Red${i}`, 'red', { headline: `broke at ts ${i}`.repeat(10), okr: 'OKR' }),
    )
    const base = {
      run_date: '2026-08-04',
      flagged: [],
      proposals: [],
      status_counts: {},
      total_events: 0,
    }
    const parent = buildDigestBlocks(base, { new: [], escalated: [], resolved: [], still_open: [] }, {
      triage: triage(red),
    })[0]
    const redSections = parent.filter(
      (block) =>
        block.type === 'section' && /Red\d+/.test(block.text?.text ?? ''),
    )
    expect(redSections.length).toBeGreaterThan(1)
    for (const block of redSections) {
      expect((block.text?.text ?? '').length).toBeLessThanOrEqual(3000)
    }
    expect(flattenText(parent)).toContain('🔴 Needs action (12)')

    const yellow = Array.from({ length: 12 }, (_, i) =>
      titem(`Very Long Yellow Event Name Number ${String(i).padStart(2, '0')} With Extra Padding`, 'yellow', {
        headline: 'h'.repeat(200),
      }),
    )
    const yellowParent = buildDigestBlocks(
      base,
      { new: [], escalated: [], resolved: [], still_open: [] },
      { triage: triage(yellow) },
    )[0]
    const yellowSections = yellowParent.filter(
      (block) =>
        block.type === 'section' &&
        ((block.text?.text ?? '').includes('🟡') ||
          (block.text?.text ?? '').includes('Yellow Event Name')),
    )
    expect(yellowSections.length).toBeGreaterThan(1)
    for (const block of yellowSections) {
      expect((block.text?.text ?? '').length).toBeLessThanOrEqual(3000)
    }
  })

  it('groups fyi new events by PR in numeric order', () => {
    const items = [
      titem('A', 'fyi', { instrumented_pr: 'https://github.com/thegoodparty/omni/pull/99' }),
      titem('B', 'fyi', { instrumented_pr: 'https://github.com/thegoodparty/omni/pull/1124' }),
      titem('C', 'fyi', { instrumented_pr: null }),
    ]
    const text = flattenText(
      buildDigestBlocks(
        { run_date: '2026-08-04', flagged: [], proposals: [], status_counts: {}, total_events: 0 },
        { new: ['A', 'B', 'C'], escalated: [], resolved: [], still_open: [] },
        { triage: triage(items) },
      )[1],
    )
    expect(text.indexOf('PR #1124')).toBeLessThan(text.indexOf('PR #99'))
    expect(text.indexOf('PR #99')).toBeLessThan(text.indexOf('newly flagged'))
  })

  it('groups two events under one PR', () => {
    const items = [
      titem('A', 'fyi', { instrumented_pr: 'https://github.com/thegoodparty/omni/pull/1049' }),
      titem('B', 'fyi', { instrumented_pr: 'https://github.com/thegoodparty/omni/pull/1049' }),
      titem('C', 'fyi', { instrumented_pr: null }),
    ]
    const text = flattenText(
      buildDigestBlocks(
        { run_date: '2026-08-04', flagged: [], proposals: [], status_counts: {}, total_events: 0 },
        { new: ['A', 'B', 'C'], escalated: [], resolved: [], still_open: [] },
        { triage: triage(items) },
      )[1],
    )
    expect(text).toContain(
      '<https://github.com/thegoodparty/omni/pull/1049|PR #1049> — 2 new events',
    )
    expect(text).toContain('`C`')
  })

  it('caps the fyi thread by lines with an overflow line', () => {
    const fyi = Array.from({ length: 20 }, (_, i) =>
      titem(`E${i}`, 'fyi', { change: 'escalated' }),
    )
    const lines = fyiThreadLines(fyi as never)
    expect(lines).toHaveLength(16)
    expect(lines.at(-1)).toBe('…and 5 more (see the explorer)')
    const joined = lines.slice(0, -1).join('\n')
    expect(joined).toContain('E0')
    expect(joined).toContain('E14')
    expect(joined).not.toContain('E19')
  })

  it('notes a triage judgment fallback', () => {
    expect(
      flattenText(
        buildDigestBlocks(
          { run_date: '2026-08-04', flagged: [], proposals: [], status_counts: {}, total_events: 0 },
          { new: [], escalated: [], resolved: [], still_open: [] },
          { triage: triage([titem('E', 'yellow')], 'failed: api down') },
        )[0],
      ),
    ).toContain('triage judgment unavailable')
  })

  it('lists new removals in the thread and counts the standing ones', () => {
    const removal = (event: string) => ({
      event_type: event,
      reason: 'retired',
      retired_date: '2026-07-13',
    })
    const [parent, thread] = buildDigestBlocks(
      {
        run_date: '2026-08-04',
        flagged: [],
        proposals: [],
        status_counts: {},
        total_events: 1,
        removal_proposals: [removal('A'), removal('B')],
        new_removal_proposals: ['A'],
      },
      { new: [], escalated: [], resolved: [], still_open: [] },
      { triage: triage([]) },
    )
    const text = flattenText(thread)
    expect(text).toContain('*Watchlist removals*')
    expect(text).toContain('• `A`  retired 2026-07-13')
    expect(text).not.toContain('`B`')
    expect(text).toContain('(1 already proposed)')
    expect(flattenText(parent)).toContain('1 watchlist removal')

    const noneNew = flattenText(
      buildDigestBlocks(
        {
          run_date: '2026-08-04',
          flagged: [],
          proposals: [],
          status_counts: {},
          total_events: 1,
          removal_proposals: [removal('A')],
          new_removal_proposals: [],
        },
        { new: [], escalated: [], resolved: [], still_open: [] },
        { triage: triage([]) },
      )[1],
    )
    expect(noneNew).toContain('*Watchlist removals*')
    expect(noneNew).toContain('1 already proposed')
  })

  it('renders and omits product label findings', () => {
    const labels = [
      { event_type: 'lbl_1', kind: 'no_product_label' },
      { event_type: 'lbl_2', kind: 'product_label_conflict' },
    ]
    const [parent, thread] = buildDigestBlocks(
      { ...RESULT, label_findings: labels },
      CHANGES,
      { triage: triage([]) },
    )
    expect(flattenText(parent)).toContain('2 label findings')
    expect(flattenText(thread)).toContain('*Product labels*')
    expect(flattenText(thread)).toContain('lbl_1')

    const [bareParent, bareThread] = buildDigestBlocks(
      { ...RESULT, label_findings: [] },
      CHANGES,
      { triage: triage([]) },
    )
    expect(flattenText(bareParent)).not.toContain('label finding')
    expect(flattenText(bareThread)).not.toContain('Product labels')
  })

  it('truncates label findings with an overflow line', () => {
    const many = {
      ...RESULT,
      label_findings: Array.from({ length: 18 }, (_, i) => ({
        event_type: `lbl_${i}`,
        kind: 'no_product_label',
      })),
    }
    const text = flattenText(buildDigestBlocks(many, CHANGES, { triage: triage([]) })[1])
    expect(text).toContain('…and 3 more')
    expect(text).not.toContain('lbl_15`')
  })

  it('posts blocks and returns the ts', async () => {
    const transport = new FakeTransport()
    const ts = await postMessage(
      [{ type: 'section', text: { type: 'mrkdwn', text: 'hi' } }],
      { token: 'xoxb-t', channel: 'C0BECEK0603', text: 'hi', transport: transport.call.bind(transport) },
    )
    expect(ts).toBe('1111.1')
    expect(transport.calls).toHaveLength(1)
    expect(transport.calls[0].url).toContain('chat.postMessage')
    expect(transport.calls[0].headers.Authorization).toBe('Bearer xoxb-t')
    const body = transport.calls[0].body as Record<string, unknown>
    expect(body.channel).toBe('C0BECEK0603')
    expect(body.text).toBe('hi')
  })

  it('raises on a Slack ok:false response', async () => {
    await expect(
      postMessage([], {
        token: 't',
        channel: 'c',
        transport: async () => ({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: JSON.stringify({ ok: false, error: 'channel_not_found' }),
        }),
      }),
    ).rejects.toThrow(/channel_not_found/)
  })

  it('posts the parent then a threaded reply', async () => {
    const transport = new FakeTransport()
    const ts = await postDigest(RESULT, CHANGES, {
      token: 'xoxb-t',
      channel: 'C0BECEK0603',
      transport: transport.call.bind(transport),
      triage: triage([]),
    })
    expect(ts).toBe('1111.1')
    expect(transport.calls).toHaveLength(2)
    const parent = transport.calls[0].body as Record<string, unknown>
    const reply = transport.calls[1].body as Record<string, unknown>
    expect(parent.thread_ts).toBeUndefined()
    expect(reply.thread_ts).toBe('1111.1')
    expect(parent.text).toBe(`📊 Analytics event health — ${RESULT.run_date}`)
  })

  it('survives a thread failure and still returns the parent ts', async () => {
    const bodies: Record<string, unknown>[] = []
    const ts = await postDigest(RESULT, CHANGES, {
      token: 'xoxb-t',
      channel: 'C0BECEK0603',
      transport: async (_url, init) => {
        const body = JSON.parse(init.body) as Record<string, unknown>
        bodies.push(body)
        if (body.thread_ts) throw new Error('rate_limited')
        return { ok: true, status: 200, statusText: 'OK', text: JSON.stringify({ ok: true, ts: '1111.1' }) }
      },
      triage: triage([]),
    })
    expect(ts).toBe('1111.1')
    expect(bodies).toHaveLength(2)
  })

  it('is a no-op on a quiet run', async () => {
    const transport = new FakeTransport()
    expect(
      await postDigest(RESULT, QUIET, {
        token: 'xoxb-t',
        channel: 'C0BECEK0603',
        transport: transport.call.bind(transport),
        priorAnomalous: new Set(['donation_submitted']),
        triage: triage([]),
      }),
    ).toBeNull()
    expect(transport.calls).toEqual([])
  })

  it('posts on a quiet run with an open red item', async () => {
    const transport = new FakeTransport()
    expect(
      await postDigest(
        { run_date: '2026-08-04', flagged: [], proposals: [], status_counts: {}, total_events: 0 },
        { new: [], escalated: [], resolved: [], still_open: [] },
        {
          token: 'xoxb-t',
          channel: 'C0BECEK0603',
          transport: transport.call.bind(transport),
          priorAnomalous: new Set(),
          triage: triage([titem('RedEvt', 'red', { okr: 'Signups' })]),
        },
      ),
    ).toBe('1111.1')
    expect(transport.calls).toHaveLength(2)
  })

  it('threads the gap payload through the quiet gate', async () => {
    const transport = new FakeTransport()
    expect(
      await postDigest(RESULT, QUIET, {
        token: 'xoxb-t',
        channel: 'C0BECEK0603',
        transport: transport.call.bind(transport),
        priorAnomalous: new Set(['donation_submitted']),
        gap: {
          new_count: 1,
          status: 'ok',
          pending_count: 0,
          new_gaps: [],
          browse_url: 'http://browse',
          feedback_url: 'http://fb',
        },
        triage: triage([]),
      }),
    ).toBe('1111.1')
    expect(transport.calls).toHaveLength(2)
  })

  it('links the explorer in the parent', () => {
    const [parent] = buildDigestBlocks(
      { run_date: '2026-08-04', flagged: [], proposals: [], status_counts: { active: 300 }, total_events: 300 },
      { new: [], escalated: [], resolved: [], still_open: [] },
      { triage: triage([]) },
    )
    expect(JSON.stringify(parent)).toContain('claude.ai/artifact')
  })
})

describe('event-state-slack CLI', () => {
  const runCli = async (argv: string[], transport: unknown) => {
    const mod = await import('./event-state-slack')
    return mod.main(argv, transport as never)
  }

  const fakeTransport = () => {
    const calls: unknown[] = []
    const fn = async (_url: string, init: { body: string }) => {
      calls.push(JSON.parse(init.body))
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        text: JSON.stringify({ ok: true, ts: '1111.1' }),
      }
    }
    return { calls, fn }
  }

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('skips cleanly without the shared credentials', async () => {
    vi.stubEnv('SLACK_APP_BOT_TOKEN', '')
    vi.stubEnv('SLACK_EVENT_LIFECYCLE_CHANNEL_ID', '')
    expect(
      await runCli(['notify-metadata', '--event', 'X', '--change', 'created'], undefined),
    ).toBe(0)
  })

  it('posts a metadata update when configured', async () => {
    vi.stubEnv('SLACK_APP_BOT_TOKEN', 'xoxb-t')
    vi.stubEnv('SLACK_EVENT_LIFECYCLE_CHANNEL_ID', 'C0BECEK0603')
    const transport = fakeTransport()
    expect(
      await runCli(
        [
          'notify-metadata',
          '--event',
          'X',
          '--change',
          'created',
          '--status',
          'active',
          '--source',
          'PR #1',
          '--author',
          'tristan',
        ],
        transport.fn,
      ),
    ).toBe(0)
    expect(transport.calls).toHaveLength(1)
    expect((transport.calls[0] as { channel: string }).channel).toBe('C0BECEK0603')
    expect(JSON.stringify(transport.calls[0])).toContain('claude.ai/artifact')
  })

  it('is non-fatal when Slack rejects the post', async () => {
    vi.stubEnv('SLACK_APP_BOT_TOKEN', 'xoxb-t')
    vi.stubEnv('SLACK_EVENT_LIFECYCLE_CHANNEL_ID', 'C0BECEK0603')
    expect(
      await runCli(['notify-metadata', '--event', 'X', '--change', 'created'], async () => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: JSON.stringify({ ok: false, error: 'ratelimited' }),
      })),
    ).toBe(0)
  })

  it('rejects a bad change type and a missing subcommand', async () => {
    expect(await runCli([], undefined)).toBe(2)
    expect(
      await runCli(['notify-metadata', '--event', 'X', '--change', 'nope'], undefined),
    ).toBe(2)
    expect(await runCli(['notify-metadata', '--change', 'created'], undefined)).toBe(2)
  })
})
