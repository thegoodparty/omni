import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import * as aeh from './analytics-event-health'
import * as esa from './event-state-assembler'
import * as gcs from './governance-console-snapshot'

type Row = Record<string, unknown>

/** Every cause key the monitor can emit, base form. */
const monitorCauses = (): string[] => Object.keys(aeh.CAUSE_LABELS)

const record = (over: Row = {}): Row => ({
  event_type: 'E',
  family: 'f',
  status: 'dormant',
  elevated: false,
  on_watchlist: true,
  okr: null,
  event_count_30d: 0,
  last_seen_date: '2026-08-01',
  anomaly: null,
  instrumented_pr: '',
  call_site_count: null,
  call_site_retired_date: null,
  divergence: null,
  gpmeta: {},
  has_description: true,
  rank: 8,
  watchlist_status: 'tracked',
  ...over,
})

const report = (over: Row = {}): Row => ({
  run_date: '2026-09-28',
  total_events: 3,
  status_counts: { active: 2, dormant: 1 },
  metadata_coverage: {
    scored: 3,
    with_description: 2,
    elevated_missing: ['A'],
    other_missing_count: 1,
  },
  flagged: [],
  records: [],
  proposals: [],
  anchor_alignment: [],
  ...over,
})

const explorerEvent = (eventType: string, over: Row = {}): Row => ({
  event_type: eventType,
  display_name: eventType,
  area: 'A',
  description: 'd',
  status: 'active',
  fires_on: 'somewhere',
  url: '',
  fires_on_source: '',
  anchor_confidence: '',
  anchor_flag_reason: '',
  count_30d: 5,
  count_total: 50,
  last_seen: '2026-09-20',
  first_seen: '2026-01-01',
  series: [1, 2],
  tags: [],
  okr: '',
  supersession: '',
  declared_intent: '',
  watchlist_status: '',
  questions: [],
  used_by: [],
  provenance: { instrumented_date: '2026-01-01' },
  internal_only: 'must not travel',
  ...over,
})

const tmpJson = (name: string, doc: unknown): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-'))
  const file = path.join(dir, name)
  fs.writeFileSync(file, JSON.stringify(doc))
  return file
}

describe('buildOverview', () => {
  test('carries totals, statuses, areas and described percentage', () => {
    const overview = gcs.buildOverview(report(), {
      areas: [
        { name: 'Outreach', total: 2, counts: { active: 2 } },
        { name: 'Profile', total: 1, counts: { dormant: 1 } },
      ],
    })
    expect(overview.totals).toEqual({ events: 3, flagged: 0 })
    expect(overview.by_status).toEqual({ active: 2, dormant: 1 })
    expect((overview.by_area as Row[]).map((a) => a.name)).toEqual([
      'Outreach',
      'Profile',
    ])
    expect((overview.metadata_coverage as Row).with_description).toBe(2)
    expect((overview.metadata_coverage as Row).described_pct).toBe(67)
  })

  test('tolerates an explorer with no areas', () => {
    const overview = gcs.buildOverview(
      report({
        total_events: 0,
        status_counts: {},
        metadata_coverage: {
          scored: 0,
          with_description: 0,
          elevated_missing: [],
          other_missing_count: 0,
        },
      }),
      {},
    )
    expect(overview.by_area).toEqual([])
    expect((overview.metadata_coverage as Row).described_pct).toBe(0)
  })
})

describe('the flags queue', () => {
  test('groups by cause and keeps the digest key', () => {
    const queue = gcs.buildFlagQueue({
      flagged: [
        record({
          event_type: 'A',
          rank: 2,
          status: 'dormant',
          call_site_count: 0,
          call_site_retired_date: '2026-09-01',
        }),
        record({
          event_type: 'B',
          rank: 2,
          status: 'dormant',
          call_site_count: 0,
          call_site_retired_date: '2026-09-01',
        }),
        record({
          event_type: 'C',
          rank: 7,
          status: 'instrumented_never_observed',
        }),
      ],
    })
    expect(queue.map((i) => i.id)).toEqual([
      'call_site_removed@2026-09-01',
      'never_observed',
    ])
    expect(queue[0].count).toBe(2)
    expect(queue[0].events).toEqual(['A', 'B'])
    expect(queue[0].label).toBe('call sites removed on 2026-09-01')
    expect(queue.every((i) => i.queue === 'flags')).toBe(true)
  })

  test('leads with the cause holding an OKR break', () => {
    // The digest posts an OKR break as its one red item every run; the console must not
    // bury it under worse-ranked causes.
    const queue = gcs.buildFlagQueue({
      flagged: [
        record({
          event_type: 'A',
          rank: 0,
          status: 'active',
          call_site_count: 0,
        }),
        record({
          event_type: 'B',
          rank: 2,
          status: 'dormant',
          call_site_count: 0,
          call_site_retired_date: '2026-09-01',
        }),
        record({
          event_type: 'OKR',
          rank: 6,
          elevated: true,
          okr: 'activated_serve_users',
        }),
        record({ event_type: 'D', rank: 6, elevated: true }),
      ],
    })
    expect(queue[0].okr_break).toEqual(['OKR'])
    expect(
      queue.slice(1).every((i) => (i.okr_break as unknown[]).length === 0),
    ).toBe(true)
    const ranks = queue.slice(1).map((i) => Number(i.rank))
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
  })

  test('evidence carries what a ruling needs', () => {
    const [item] = gcs.buildFlagQueue({
      flagged: [
        record({
          event_type: 'A',
          rank: 1,
          status: 'orphaned_firing',
          event_count_30d: 373,
          last_seen_date: '2026-09-13',
          divergence: 'declared not-in-use but still firing',
        }),
      ],
    })
    expect(item.evidence).toEqual([
      {
        event_type: 'A',
        status: 'orphaned_firing',
        event_count_30d: 373,
        last_seen_date: '2026-09-13',
        divergence: 'declared not-in-use but still firing',
        instrumented_pr: '',
        okr: null,
        elevated: false,
        instrumented_date: null,
        days_since_instrumented: null,
        provenance: 'not found in code',
        removed_by_pr: null,
      },
    ])
    expect(item.proof_hint).toBe('')
  })

  test('proof_hint names each removing PR once', () => {
    const omni = 'https://github.com/thegoodparty/omni/pull/'
    const evidence = [
      { removed_by_pr: `${omni}1640` },
      { removed_by_pr: `${omni}1636` },
      { removed_by_pr: `${omni}1640` },
      { removed_by_pr: null },
      { removed_by_pr: 'https://github.com/thegoodparty/gp-webapp/pull/88' },
    ]
    expect(gcs.removalProof(evidence as Row[])).toBe(
      '#1640, #1636, https://github.com/thegoodparty/gp-webapp/pull/88',
    )
  })

  test('stranded call sites recommend a Govern write, not an investigation', () => {
    const [item] = gcs.buildFlagQueue({
      flagged: [
        record({
          event_type: 'A',
          rank: 2,
          status: 'dormant',
          call_site_count: 0,
          call_site_retired_date: '2026-09-01',
        }),
      ],
    })
    expect(item.recommended).toBe('govern')
    expect(String(item.recommendation_reason)).toContain(
      'Retiring them is the fix',
    )
  })

  test('orphaned firing recommends looking, because it points both ways', () => {
    const [item] = gcs.buildFlagQueue({
      flagged: [
        record({
          event_type: 'A',
          rank: 1,
          status: 'orphaned_firing',
          divergence: 'declared not-in-use but still firing',
        }),
      ],
    })
    expect(item.recommended).toBe('investigate')
  })

  test('the judgment causes get no recommendation', () => {
    const queue = gcs.buildFlagQueue({
      flagged: [
        record({
          event_type: 'A',
          rank: 7,
          status: 'instrumented_never_observed',
        }),
        record({ event_type: 'B', rank: 8, status: 'dormant' }),
        record({ event_type: 'C', rank: 6, status: 'dormant', elevated: true }),
      ],
    })
    expect(queue.map((i) => i.recommended)).toEqual(['', '', ''])
  })

  test('a flag is never offered the dismiss verb', () => {
    const [item] = gcs.buildFlagQueue({
      flagged: [
        record({
          event_type: 'A',
          rank: 2,
          status: 'active',
          call_site_count: 0,
          event_count_30d: 1471,
        }),
      ],
    })
    expect(item.id).toBe('call_site_removed@unknown')
    expect(Object.keys(item.verbs as Row).sort()).toEqual([
      'govern',
      'investigate',
      'ticket',
    ])
    expect(item.dismissable).toBe(false)
    expect(item.dismissed).toBeNull()
  })

  test('an undated removal is looked at before it is retired', () => {
    expect(gcs.recommendFlag('call_site_removed@unknown')[0]).toBe(
      'investigate',
    )
    expect(gcs.recommendFlag('call_site_removed@2026-09-01')[0]).toBe('govern')
  })

  test('a never-fired cause explains why none of it is elevated', () => {
    const [item] = gcs.buildFlagQueue({
      flagged: [record({ event_type: 'A', rank: 7, family: null })],
    })
    expect(String(item.elevated_note)).toContain('none can be')
  })

  test('a partly elevated cause says how many and why', () => {
    const [item] = gcs.buildFlagQueue({
      flagged: [
        record({ event_type: 'A', rank: 6, elevated: true }),
        record({ event_type: 'B', rank: 6, elevated: false }),
      ],
    })
    expect(String(item.elevated_note)).toContain('1 of 2 elevated')
  })

  test('evidence puts the oldest first and the undated last', () => {
    const code = {
      Old: { instrumented_date: '2026-06-01' },
      New: { instrumented_date: '2026-09-24' },
    }
    const [item] = gcs.buildFlagQueue(
      {
        run_date: '2026-10-01',
        flagged: [
          record({ event_type: 'Undated', rank: 7, family: null }),
          record({ event_type: 'New', rank: 7 }),
          record({ event_type: 'Old', rank: 7 }),
        ],
      },
      code,
    )
    expect((item.evidence as Row[]).map((r) => r.event_type)).toEqual([
      'Old',
      'New',
      'Undated',
    ])
    expect((item.evidence as Row[])[0].days_since_instrumented).toBe(122)
  })

  test('a dormant cause with a watched member offers unwatch', () => {
    const [item] = gcs.buildFlagQueue({
      flagged: [record({ event_type: 'A', rank: 8, on_watchlist: true })],
    })
    expect('unwatch' in (item.verbs as Row)).toBe(true)
    expect(gcs.verbEffects.flags.unwatch).toBeTruthy()
  })

  test('unwatch is not offered when no member is watched', () => {
    const [item] = gcs.buildFlagQueue({
      flagged: [record({ event_type: 'A', rank: 8, on_watchlist: false })],
    })
    expect('unwatch' in (item.verbs as Row)).toBe(false)
  })

  test('unwatch is not offered on a non-dormant cause', () => {
    const [item] = gcs.buildFlagQueue({
      flagged: [
        record({ event_type: 'A', rank: 1, status: 'orphaned_firing' }),
      ],
    })
    expect('unwatch' in (item.verbs as Row)).toBe(false)
  })
})

describe('event cards', () => {
  test('queueEventTypes collects flag members, proposed events and removal ids', () => {
    const queues: Row[] = [
      { queue: 'flags', items: [{ id: 'c', events: ['A', 'B'] }] },
      { queue: 'proposals', items: [{ id: 'C' }] },
      { queue: 'gaps', items: [{ id: 'some/path#form' }] },
    ]
    expect(gcs.queueEventTypes(queues)).toEqual(new Set(['A', 'B', 'C']))
  })

  test('a removal item gets a card under its event name', () => {
    const queues: Row[] = [
      {
        queue: 'proposals',
        items: gcs.buildProposalQueue({
          removal_proposals: [{ event_type: 'Old' }],
        }),
      },
    ]
    expect(gcs.queueEventTypes(queues)).toEqual(new Set(['Old']))
  })

  test('carries only the events under a decision, and only the card fields', () => {
    const cards = gcs.buildEventCards(
      { events: [explorerEvent('A'), explorerEvent('Unrelated')] },
      new Set(['A']),
    )
    expect(new Set(Object.keys(cards))).toEqual(new Set(['A']))
    expect('internal_only' in cards.A).toBe(false)
    expect(cards.A.description).toBe('d')
  })

  test('an event the catalog never saw simply has no card', () => {
    const cards = gcs.buildEventCards(
      { events: [explorerEvent('A')] },
      new Set(['A', 'NeverArrived']),
    )
    expect(new Set(Object.keys(cards))).toEqual(new Set(['A']))
  })

  test('a card carries the call-site pair, not just the name dates', () => {
    const cards = gcs.buildEventCards(
      { events: [explorerEvent('A')] },
      new Set(['A']),
      {
        A: { call_site_count: 0, call_site_retired_date: '2026-09-01' },
      },
    )
    expect(cards.A.call_site_count).toBe(0)
    expect(cards.A.call_site_retired_date).toBe('2026-09-01')
  })

  test('an unresolvable key path stays null on the card, never zero', () => {
    const cards = gcs.buildEventCards(
      { events: [explorerEvent('A')] },
      new Set(['A']),
      {
        A: { call_site_count: null, call_site_retired_date: '' },
      },
    )
    expect(cards.A.call_site_count).toBeNull()
    expect(cards.A.call_site_retired_date).toBeNull()
  })

  test('the call-site count reaches the page as a number', () => {
    const cards = gcs.buildEventCards(
      { events: [explorerEvent('A'), explorerEvent('B'), explorerEvent('C')] },
      new Set(['A', 'B', 'C']),
      {
        A: { call_site_count: '0' },
        B: { call_site_count: '3' },
        C: { call_site_count: '' },
      },
    )
    expect(cards.A.call_site_count).toBe(0)
    expect(cards.B.call_site_count).toBe(3)
    expect(cards.C.call_site_count).toBeNull()
  })

  test('the snapshot carries cards for its own queues', () => {
    const snapshot = gcs.buildSnapshot({
      report: report({ flagged: [record({ event_type: 'A' })] }),
      gaps: {},
      explorer: {
        events: [explorerEvent('A'), explorerEvent('B')],
        series_weeks: ['2026-09-14'],
      },
      previous: null,
    })
    expect(new Set(Object.keys(snapshot.event_cards as Row))).toEqual(
      new Set(['A']),
    )
    expect(snapshot.series_weeks).toEqual(['2026-09-14'])
  })
})

describe('what a verb does', () => {
  test('every verb on every queue says what it does', () => {
    const verbs: Record<string, Set<string>> = {
      flags: new Set([...Object.keys(gcs.flagVerbs), 'unwatch']),
      gaps: new Set(Object.keys(gcs.gapVerbs)),
      proposals: new Set([
        ...Object.keys(gcs.proposalVerbs),
        ...Object.keys(gcs.removalVerbs),
      ]),
      alignment: new Set(Object.keys(gcs.alignmentVerbs)),
      surface: new Set(Object.keys(gcs.surfaceVerbs)),
      labels: new Set(Object.keys(gcs.labelVerbs)),
    }
    const effects = new Map<string, Set<string>>()
    for (const [queue, table] of Object.entries(gcs.verbEffects)) {
      const plain = new Set(Object.keys(table).filter((k) => !k.includes(':')))
      effects.set(queue, plain)
    }
    for (const [queue, wanted] of Object.entries(verbs)) {
      const available = effects.get(queue) ?? new Set()
      const missing = [...wanted].filter((v) => !available.has(v))
      expect(missing, `${queue} verbs with no effect line`).toEqual([])
    }
  })

  test('a Govern correction is not described as a retirement', () => {
    const retire = gcs.verbEffects.flags.govern
    const correct = gcs.verbEffects.flags['govern:correction']
    expect(retire).not.toBe(correct)
    expect(correct.toLowerCase()).toContain('nothing is retired')
  })

  test('a permanent verb says that it is permanent', () => {
    for (const effects of Object.values(gcs.verbEffects)) {
      for (const text of Object.values(effects)) {
        if (/permanent/i.test(text)) expect(text).toMatch(/[Pp]ermanent/)
      }
    }
  })

  test('the snapshot carries the effects once, not per item', () => {
    const snapshot = gcs.buildSnapshot({
      report: report(),
      gaps: {},
      explorer: {},
      previous: null,
    })
    expect(snapshot.verb_effects).toEqual(gcs.verbEffects)
    for (const queue of snapshot.queues as Row[]) {
      for (const item of queue.items as Row[])
        expect('verb_effects' in item).toBe(false)
    }
  })

  test('no internal name leaks into the prose', () => {
    const internal = /[a-z_]+_[a-z_]+|[A-Z]{2,}-\d+/i
    const caveats = [
      ...Object.entries(gcs.causeCaveats),
      ...Object.entries(gcs.queueCaveats),
    ]
    for (const [key, entry] of caveats) {
      for (const field of ['measured', 'means', 'wrong', 'check'] as const) {
        const text = entry[field]
        if (text === null) continue
        expect(internal.test(text), `${key}.${field}: ${text}`).toBe(false)
      }
    }
  })

  test('no internal name leaks into a suggestion either', () => {
    const internal = /_[a-z]|\b[A-Z]{2,}-\d+\b/
    const reasons = [
      ...Object.values(gcs.flagRecommendations).map(([, why]) => why),
      ...Object.values(gcs.alignmentRecommendations).map(([, why]) => why),
    ]
    for (const why of reasons) expect(internal.test(why), why).toBe(false)
  })

  test('no caveat renders a literal double hyphen', () => {
    const caveats = [
      ...Object.entries(gcs.causeCaveats),
      ...Object.entries(gcs.queueCaveats),
    ]
    for (const [key, entry] of caveats) {
      for (const field of ['measured', 'means', 'wrong', 'check'] as const) {
        const text = entry[field]
        if (text === null) continue
        expect(text.includes('--'), `${key}.${field}`).toBe(false)
      }
    }
  })

  test('every caveat says what was measured and what it means', () => {
    const caveats = [
      ...Object.entries(gcs.causeCaveats),
      ...Object.entries(gcs.queueCaveats),
    ]
    for (const [key, entry] of caveats) {
      expect(entry.measured.length, key).toBeGreaterThan(20)
      expect(entry.means.length, key).toBeGreaterThan(20)
      expect(entry.reference.length, key).toBeGreaterThan(0)
    }
  })

  test('a dated call-site cause carries the same caveat as an undated one', () => {
    const [first, second] = gcs.buildFlagQueue({
      flagged: [
        record({
          event_type: 'A',
          rank: 2,
          call_site_retired_date: '2026-09-01',
        }),
        record({
          event_type: 'B',
          rank: 2,
          call_site_retired_date: '2026-07-14',
        }),
      ],
    })
    expect(first.caveat).toEqual(gcs.causeCaveats.call_site_removed)
    expect(second.caveat).toEqual(gcs.causeCaveats.call_site_removed)
  })

  test('every cause the monitor can raise has a caveat', () => {
    expect(monitorCauses().filter((c) => !(c in gcs.causeCaveats))).toEqual([])
  })

  test('a known problem always comes with a way to check', () => {
    for (const [cause, caveat] of Object.entries(gcs.causeCaveats)) {
      if (caveat.wrong === null) continue
      expect(caveat.check, cause).not.toBeNull()
      expect(String(caveat.check).length, cause).toBeGreaterThan(20)
    }
  })
})

describe('the other queues', () => {
  test('the proposal queue says its signal is clean', () => {
    const [item] = gcs.buildProposalQueue({
      proposals: [
        { event_type: 'E', family: 'f', first_seen_date: '2026-01-01' },
      ],
    })
    expect(item.queue).toBe('proposals')
    expect(item.caveat).toEqual(gcs.queueCaveats.proposals)
    expect(item.recommended).toBe('accept')
  })

  test('a report without removals still builds', () => {
    expect(gcs.buildProposalQueue({})).toEqual([])
  })

  test('removal proposals join with their own verbs', () => {
    const [item] = gcs.buildProposalQueue({
      removal_proposals: [
        {
          event_type: 'Old',
          reason: 'retired in code',
          retired_date: '2026-09-01',
        },
      ],
    })
    expect(item.id).toBe('remove:Old')
    expect(Object.keys(item.verbs as Row).sort()).toEqual(
      Object.keys(gcs.removalVerbs).sort(),
    )
    expect(item.dismissable).toBe(false)
  })

  test('the gap queue carries the blind backend detectors', () => {
    const [item] = gcs.buildGapQueue({
      'a/b.tsx#form': {
        id: 'a/b.tsx#form',
        disposition: 'new',
        rank: 2,
        judge_reason: 'r',
      },
    })
    expect(item.caveat).toEqual(gcs.queueCaveats.gaps)
    expect(String((item.caveat as Row).wrong)).toContain('backend')
  })

  test('the gap queue returns only untriaged rows, worst rank first', () => {
    const queue = gcs.buildGapQueue({
      a: { id: 'a', disposition: 'new', rank: 5 },
      b: { id: 'b', disposition: 'open', rank: 1 },
      c: { id: 'c', disposition: 'accepted', rank: 0 },
    })
    expect(queue.map((i) => i.id)).toEqual(['b', 'a'])
  })

  test('gap verbs are not the stored dispositions', () => {
    expect(Object.keys(gcs.gapVerbs).sort()).toEqual([
      'accept',
      'defer',
      'dismiss',
    ])
    expect(
      Object.keys(gcs.gapVerbs).every((v) => !(v in gcs.untriagedGaps)),
    ).toBe(true)
  })

  test('a gap row offers three verbs and the judge reason', () => {
    const [item] = gcs.buildGapQueue({
      x: { id: 'x', disposition: 'new', rank: 3, judge_reason: 'J' },
    })
    expect(Object.keys(item.verbs as Row).sort()).toEqual([
      'accept',
      'defer',
      'dismiss',
    ])
    expect(item.recommendation_reason).toBe('J')
  })

  test('a prior ruling overrides the judge and says so', () => {
    const [item] = gcs.buildGapQueue({
      x: {
        id: 'x',
        disposition: 'new',
        rank: 3,
        judge_reason: 'J',
        prior_ruling: {
          disposition: 'dismissed',
          ruled_on: '2026-08-01',
          reason: 'not needed',
        },
      },
    })
    expect(item.recommended).toBe('dismiss')
    expect(String(item.recommendation_reason)).toContain('2026-08-01')
    expect(String(item.recommendation_reason)).toContain('not needed')
  })

  test('a low-value gap gets no recommendation so it stays rejudged', () => {
    expect(gcs.recommendGap({ value: 'low', judge_reason: 'r' })[0]).toBe('')
    expect(gcs.recommendGap({ judge_reason: 'r' })[0]).toBe('accept')
  })

  test('the alignment queue carries the unqualified-leg trap', () => {
    const [item] = gcs.buildAlignmentQueue({
      anchor_alignment: [{ key: 'k', metric: 'm', case: 2, summary: 's' }],
    })
    expect(item.caveat).toEqual(gcs.queueCaveats.alignment)
    expect(String((item.caveat as Row).wrong)).toContain('narrows')
  })

  test('alignment case 1 is ours to fix and cannot be dismissed', () => {
    const [item] = gcs.buildAlignmentQueue({
      anchor_alignment: [{ key: 'k', metric: 'm', case: 1, summary: 's' }],
    })
    expect(item.recommended).toBe('fix_omni')
    expect(item.dismissable).toBe(false)
    expect('dismiss' in (item.verbs as Row)).toBe(false)
  })

  test('alignment case 2 drafts upstream rather than editing here', () => {
    const [item] = gcs.buildAlignmentQueue({
      anchor_alignment: [{ key: 'k', metric: 'm', case: 2, summary: 's' }],
    })
    expect(item.recommended).toBe('draft_upstream')
    expect(item.dismissable).toBe(true)
  })

  test('the alignment queue is empty when there are no findings', () => {
    expect(gcs.buildAlignmentQueue({ anchor_alignment: [] })).toEqual([])
  })

  test('the surface queue lists only open rows and prechecks high confidence', () => {
    const drift = {
      rows: {
        Open: {
          disposition: 'new',
          confidence: 'high',
          claimed: 'Profile',
          areas: ['Additional Questions'],
          removal_commit: '93cb4a414 2026-06-19',
          display_name: 'Profile - X',
          proposed_surface: 'additional-questions',
          proposed_display_name: 'Additional Questions - X',
          proposed_fires_on: 'Additional Questions (/dashboard/questions)',
          live_routes: ['/dashboard/questions'],
          signal: { coverage: 0.75, agreement: 1, users: 20 },
        },
        Decided: { disposition: 'accepted', confidence: 'high' },
      },
    }
    const items = gcs.buildSurfaceQueue(drift)
    expect(items).toHaveLength(1)
    expect(items[0].recommended).toBe('accept')
    expect(items.every((i) => i.queue === 'surface')).toBe(true)
    expect(items[0].verbs).toEqual(gcs.surfaceVerbs)
    expect(((items[0].relabel as Row).proposed as Row).surface).toBe(
      'additional-questions',
    )
  })

  test('surface verbs all have effects and rows get event cards', () => {
    expect(new Set(Object.keys(gcs.surfaceVerbs))).toEqual(
      new Set(['accept', 'dismiss', 'defer']),
    )
    for (const verb of Object.keys(gcs.surfaceVerbs)) {
      expect(gcs.verbEffects.surface[verb]).toBeTruthy()
    }
    const queues = [
      {
        queue: 'surface',
        items: gcs.buildSurfaceQueue({
          rows: {
            'Profile - Running Against: Click Save': {
              disposition: 'open',
              areas: [],
              claims: '',
            },
          },
        }),
      },
    ]
    expect(gcs.queueEventTypes(queues)).toContain(
      'Profile - Running Against: Click Save',
    )
  })

  test('a snapshot without drift still has an empty surface queue', () => {
    const snapshot = gcs.buildSnapshot({
      report: report(),
      gaps: {},
      explorer: { events: [], areas: [] },
      previous: null,
      code: {},
    })
    const surface = (snapshot.queues as Row[]).find(
      (q) => q.queue === 'surface',
    )
    expect(surface?.items).toEqual([])
  })

  test('a multi-area row has no proposal and one option per area', () => {
    const [item] = gcs.buildSurfaceQueue({
      rows: {
        E: {
          disposition: 'new',
          confidence: 'proposed',
          claimed: 'Campaign Story',
          areas: ['Additional Questions', 'Voter Data'],
          area_options: [
            {
              area: 'Additional Questions',
              surface: 'additional-questions',
              surface_options: [],
            },
            {
              area: 'Voter Data',
              surface: 'voter-data',
              surface_options: ['constituent-data', 'voter-data'],
            },
          ],
        },
      },
    })
    const relabel = item.relabel as Row
    expect(relabel.proposed).toBeNull()
    expect((relabel.options as Row[]).map((o) => o.area)).toEqual([
      'Additional Questions',
      'Voter Data',
    ])
    expect(
      ((relabel.options as Row[])[1].surface_options as string[]).sort(),
    ).toEqual(['constituent-data', 'voter-data'])
  })

  test('the surface queue shows the slug options', () => {
    const [item] = gcs.buildSurfaceQueue({
      rows: {
        E: {
          disposition: 'new',
          areas: ['Voter Data'],
          proposed_surface: 'voter-data',
          surface_options: ['constituent-data', 'voter-data'],
        },
      },
    })
    const proposed = (item.relabel as Row).proposed as Row
    expect(proposed.surface_options).toEqual(['constituent-data', 'voter-data'])
  })

  test('every removal evidence key has a column label', () => {
    const [item] = gcs.buildProposalQueue({
      removal_proposals: [{ event_type: 'Old', retired_date: '2026-09-01' }],
    })
    for (const row of item.evidence as Row[]) {
      for (const key of Object.keys(row)) expect(key).toBe('retired_date')
    }
  })

  test('the label queue reads the same findings the digest prints, in order', () => {
    const findings = [
      {
        event_type: 'C',
        kind: 'product_label_conflict',
        family: 'f',
        first_seen_date: '2026-01-01',
      },
      {
        event_type: 'M',
        kind: 'no_product_label',
        family: 'f',
        first_seen_date: '2026-01-02',
      },
    ]
    const items = gcs.buildLabelQueue({ label_findings: findings })
    expect(items.map((i) => i.id)).toEqual(['C', 'M'])
  })

  test('a missing label is offered label and a conflict fix, never both', () => {
    const conflictItem = gcs.buildLabelQueue({
      label_findings: [{ event_type: 'C', kind: 'product_label_conflict' }],
    })[0]
    const missingItem = gcs.buildLabelQueue({
      label_findings: [{ event_type: 'M', kind: 'no_product_label' }],
    })[0]
    expect(conflictItem.recommended).toBe('fix')
    expect(Object.keys(conflictItem.verbs as Row).sort()).toEqual([
      'dismiss',
      'fix',
    ])
    expect(missingItem.recommended).toBe('label')
    expect(Object.keys(missingItem.verbs as Row).sort()).toEqual([
      'dismiss',
      'label',
    ])
  })

  test('label verbs are the triage skill queue E verbs', () => {
    expect(Object.keys(gcs.labelVerbs).sort()).toEqual([
      'dismiss',
      'fix',
      'label',
    ])
  })
})

describe('the triage handoff', () => {
  // A handoff verb the skill does not name is a ruling the applying session has to guess
  // at; fix_omni and draft_upstream went unmapped this way until DATA-2716.
  const skillDir = path.resolve(
    esa.repoRoot,
    '.claude/skills/triage-instrumentation-gaps',
  )
  const verbTableRows = (file: string): Set<string> => {
    const text = fs.readFileSync(path.join(skillDir, file), 'utf8')
    const rows = new Set<string>()
    for (const line of text.split('\n')) {
      const match = /^\|\s*`([a-z_]+)`/.exec(line)
      if (match) rows.add(match[1])
    }
    return rows
  }

  const queues: [string, Record<string, string>][] = [
    ['queue-0-flags.md', { ...gcs.flagVerbs, unwatch: '' }],
    ['queue-a-gaps.md', gcs.gapVerbs],
    ['queue-b-watchlist.md', { ...gcs.proposalVerbs, ...gcs.removalVerbs }],
    ['queue-c-alignment.md', gcs.alignmentVerbs],
    ['queue-d-e-labels.md', gcs.surfaceVerbs],
  ]

  for (const [file, verbs] of queues) {
    test(`every console verb is mapped in ${file}`, () => {
      const rows = verbTableRows(file)
      expect(Object.keys(verbs).filter((v) => !rows.has(v))).toEqual([])
    })
  }

  test('label verbs are the triage skill queue E verbs', () => {
    const text = fs.readFileSync(
      path.join(skillDir, 'queue-d-e-labels.md'),
      'utf8',
    )
    const queueE = text.split('## Queue E: product labels')[1].split('\n## ')[0]
    for (const verb of Object.keys(gcs.labelVerbs)) {
      expect(queueE).toContain(`| \`${verb}\``)
    }
  })
})

describe('provenanceState', () => {
  test('distinguishes the four walk outcomes', () => {
    expect(
      gcs.provenanceState({ instrumented_commit: 'c', instrumented_pr: 'p' }),
    ).toBe('full')
    expect(gcs.provenanceState({ instrumented_commit: 'c' })).toBe(
      'commit only',
    )
    expect(gcs.provenanceState({ instrumented_pr: 'p' })).toBe('provisional')
    expect(gcs.provenanceState({})).toBe('not found in code')
    expect(gcs.provenanceState(null)).toBe('not found in code')
  })

  test('evidence carries when it was instrumented and how long ago', () => {
    const [item] = gcs.buildFlagQueue(
      {
        run_date: '2026-10-01',
        flagged: [record({ event_type: 'A', rank: 7 })],
      },
      { A: { instrumented_date: '2026-09-01', instrumented_pr: 'p1' } },
    )
    const [row] = item.evidence as Row[]
    expect(row.instrumented_date).toBe('2026-09-01')
    expect(row.days_since_instrumented).toBe(30)
    expect(row.provenance).toBe('provisional')
  })

  test('days since is null when nothing knows the date', () => {
    const [item] = gcs.buildFlagQueue(
      { run_date: '2026-10-01', flagged: [record({ event_type: 'A' })] },
      {},
    )
    expect((item.evidence as Row[])[0].days_since_instrumented).toBeNull()
  })
})

describe('changes', () => {
  test('a first run treats everything as new', () => {
    const changes = gcs.buildChanges(
      report({ flagged: [record({ event_type: 'A' })] }),
      null,
    )
    expect(changes.new).toEqual(['A'])
    expect(changes.resolved).toEqual([])
  })

  test('reads the previous snapshot as its own prior state', () => {
    const previous = { prior_flagged: { A: 'dormant', B: 'active' } }
    const changes = gcs.buildChanges(
      report({ flagged: [record({ event_type: 'A' })] }),
      previous,
    )
    expect(changes.still_open).toEqual(['A'])
    expect(changes.resolved).toEqual(['B'])
  })

  test('currentFlaggedMap maps event type to status', () => {
    expect(
      gcs.currentFlaggedMap({
        flagged: [
          record({ event_type: 'A', status: 'dormant' }),
          record({ event_type: 'B', status: 'active' }),
        ],
      }),
    ).toEqual({ A: 'dormant', B: 'active' })
  })

  test('priorFlagged distinguishes no snapshot from an empty one', () => {
    expect(gcs.priorFlagged(null)).toBeNull()
    expect(gcs.priorFlagged({})).toBeNull()
    expect(gcs.priorFlagged({ prior_flagged: {} })).toEqual({})
  })
})

describe('buildSnapshot', () => {
  test('refuses a report that predates the gaps state', () => {
    let caught: unknown = null
    try {
      gcs.buildSnapshot({
        report: report({ run_date: '2026-09-01' }),
        gaps: { g: { id: 'g', disposition: 'new', last_seen: '2026-09-20' } },
        explorer: {},
        previous: null,
      })
    } catch (exc) {
      caught = exc
    }
    expect(caught).toBeInstanceOf(gcs.StaleReport)
    expect((caught as Error).message).toContain('predates')
  })

  test('stamps its own prior flagged map for the next run', () => {
    const snapshot = gcs.buildSnapshot({
      report: report({
        flagged: [record({ event_type: 'A', status: 'dormant' })],
      }),
      gaps: {},
      explorer: {},
      previous: null,
    })
    expect(snapshot.prior_flagged).toEqual({ A: 'dormant' })
  })

  test('counts open decisions across every queue and settles judged gaps', () => {
    const snapshot = gcs.buildSnapshot({
      report: report({
        flagged: [record({ event_type: 'A' })],
        proposals: [{ event_type: 'P' }],
      }),
      gaps: {
        open: { id: 'open', disposition: 'new', rank: 1 },
        settled: { id: 'settled', disposition: 'accepted', rank: 2 },
      },
      explorer: {},
      previous: null,
    })
    const queues = snapshot.queues as Row[]
    expect(queues.map((q) => q.queue)).toEqual([
      'flags',
      'gaps',
      'proposals',
      'alignment',
      'surface',
      'labels',
    ])
    const total = queues.reduce(
      (sum, q) => sum + (q.items as unknown[]).length,
      0,
    )
    expect((snapshot.overview as Row).totals).toMatchObject({
      events: 3,
      open_decisions: total,
    })
    expect((snapshot.settled as Row[]).map((r) => r.id)).toEqual(['settled'])
  })
})

describe('main', () => {
  const writeInputs = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-cli-'))
    const files = {
      report: path.join(dir, 'report.json'),
      gaps: path.join(dir, 'gaps.json'),
      explorer: path.join(dir, 'explorer.json'),
      code: path.join(dir, 'code.csv'),
      drift: path.join(dir, 'drift.json'),
      out: path.join(dir, 'out.json'),
    }
    fs.writeFileSync(
      files.report,
      JSON.stringify(report({ flagged: [record({ event_type: 'A' })] })),
    )
    fs.writeFileSync(files.gaps, JSON.stringify({}))
    fs.writeFileSync(
      files.explorer,
      JSON.stringify({ events: [explorerEvent('A')], areas: [] }),
    )
    fs.writeFileSync(
      files.code,
      'event_type,call_site_count,call_site_retired_date\nA,0,2026-09-01\n',
    )
    return files
  }

  test('wires the code axis into the written snapshot', async () => {
    const files = writeInputs()
    const code = await gcs.main([
      '--report',
      files.report,
      '--gaps',
      files.gaps,
      '--explorer',
      files.explorer,
      '--code',
      files.code,
      '--drift',
      files.drift,
      '-o',
      files.out,
    ])
    expect(code).toBe(0)
    const snapshot = JSON.parse(fs.readFileSync(files.out, 'utf8')) as Row
    expect((snapshot.event_cards as Row).A).toMatchObject({
      call_site_count: 0,
      call_site_retired_date: '2026-09-01',
    })
  })

  test('refuses a missing input', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-missing-'))
    const code = await gcs.main([
      '--report',
      path.join(dir, 'nope.json'),
      '-o',
      path.join(dir, 'out.json'),
    ])
    expect(code).toBe(1)
  })
})
