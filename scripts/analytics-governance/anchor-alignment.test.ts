import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  align,
  intentFindings,
  loadDismissals,
  renderSection,
  slackItems,
  type Finding,
} from './anchor-alignment'
import type { Behavior, Surface } from './behavior-registry'
import { Leg, type AnchorMap } from './sem-anchors'

const TODAY = '2026-09-23'
const M = 'win_active_candidates_30d'
const LIVE = new Leg('Viewed', '/dashboard', null)
const TRACKER = new Leg('Campaign Plan - Campaign Tracker Viewed', null, null)
const DEAD = new Leg(
  'Dashboard - Candidate Dashboard Viewed',
  null,
  'historical',
)

type SurfaceTuple = [string, string | null]

const behavior = (
  bid: string,
  metric: string | null,
  ...surfaces: SurfaceTuple[]
): Behavior => ({
  id: bid,
  metric,
  surfaces: surfaces.map(([name, pagePath], i) => ({
    path: `${i}.tsx`,
    label: `s${i}`,
    instrumented_by: name,
    ...(pagePath ? { page_path: pagePath } : {}),
  })) as Surface[],
})

const rec = (status = 'active', extra: Record<string, unknown> = {}) => ({
  status,
  last_seen_date: TODAY,
  call_site_count: 1,
  ...extra,
})

const series = (key: string, n: number) => ({
  [key]: [...Array(4).keys()].map((i) => [weeksAgo(i + 1), n] as const),
})

const DAY_MS = 24 * 60 * 60 * 1000
const weeksAgo = (weeks: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) - weeks * 7 * DAY_MS)
    .toISOString()
    .slice(0, 10)

const run = (behaviors: Behavior[], anchors: AnchorMap, extra = {}) =>
  align(behaviors, anchors, {
    recordsByType: {},
    series: {},
    code: {},
    watchlistEvents: [],
    latches: {},
    today: TODAY,
    ...extra,
  })

const kinds = (findings: Finding[], kind: string) =>
  findings.filter((f) => f.kind === kind)

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'anchor-alignment-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('align', () => {
  it('reports nothing when no anchors were read', () => {
    expect(run([behavior('b', M, ['Anything', null])], {})).toEqual([])
  })

  it('calls a metric nobody declares case 1', () => {
    const [f] = run(
      [behavior('b', 'pro_conversions', ['X', null])],
      { [M]: [LIVE] },
      { recordsByType: { X: rec() } },
    )
    expect([f.case, f.kind, f.metric]).toEqual([
      1,
      'metric_undeclared',
      'pro_conversions',
    ])
  })

  it('lets a partial read suppress metric_undeclared only', () => {
    // One sem file failed to read, so "no sem file declares this metric" is
    // unknowable and would accuse a correct pointer.
    const findings = run(
      [
        behavior('undeclared', 'pro_conversions', ['X', null]),
        behavior('historical', M, [DEAD.event, null]),
      ],
      { [M]: [LIVE, DEAD, TRACKER] },
      {
        recordsByType: { X: rec(), [DEAD.event]: rec('retired') },
        partialRead: true,
      },
    )
    expect(kinds(findings, 'metric_undeclared')).toEqual([])
    const [f] = kinds(findings, 'surface_on_historical_leg')
    expect(f.case).toBe(1)
    expect(f.behavior_id).toBe('historical')
  })

  it('names the live legs on a historical surface', () => {
    const findings = run(
      [behavior('b', M, [DEAD.event, null])],
      { [M]: [LIVE, DEAD, TRACKER] },
      { recordsByType: { [DEAD.event]: rec('retired') } },
    )
    const [f] = kinds(findings, 'surface_on_historical_leg')
    expect(f.case).toBe(1)
    expect(f.event_key).toBe(DEAD.event)
    expect(f.suggested).toBe(`${TRACKER.key}, ${LIVE.key}`)
  })

  it('produces no surface finding for an all-historical metric', () => {
    expect(
      run([behavior('b', M, [DEAD.event, null])], { [M]: [DEAD] }),
    ).toEqual([])
  })

  it('calls a declared live leg nobody monitors case 1', () => {
    const findings = run(
      [behavior('b', M, ['Viewed', '/dashboard'])],
      { [M]: [LIVE, TRACKER] },
      { recordsByType: { Viewed: rec() }, series: series(LIVE.key, 5) },
    )
    const [f] = kinds(findings, 'declared_leg_unmonitored')
    expect(f.event_key).toBe(TRACKER.key)
    expect(f.case).toBe(1)
  })

  it('counts an events: row naming the leg as monitored', () => {
    const findings = run(
      [behavior('b', M, ['Viewed', '/dashboard'])],
      { [M]: [LIVE, TRACKER] },
      {
        recordsByType: { Viewed: rec() },
        series: series(LIVE.key, 5),
        watchlistEvents: [TRACKER.event],
      },
    )
    expect(kinds(findings, 'declared_leg_unmonitored')).toEqual([])
  })

  it('does not let a bare event surface monitor a path leg', () => {
    const findings = run(
      [behavior('b', M, ['Viewed', null], [TRACKER.event, null])],
      { [M]: [LIVE, TRACKER] },
      { recordsByType: { Viewed: rec(), [TRACKER.event]: rec() } },
    )
    const [f] = kinds(findings, 'declared_leg_unmonitored')
    expect(f.event_key).toBe(LIVE.key)
  })

  it('does not let a bare watchlist row monitor a path leg', () => {
    const findings = run(
      [behavior('b', M, [TRACKER.event, null])],
      { [M]: [LIVE, TRACKER] },
      {
        recordsByType: { [TRACKER.event]: rec() },
        watchlistEvents: ['Viewed'],
      },
    )
    const [f] = kinds(findings, 'declared_leg_unmonitored')
    expect(f.event_key).toBe(LIVE.key)
  })

  it('calls a live undeclared instrument case 3 with the leg key', () => {
    const findings = run(
      [behavior('b', M, ['Viewed', '/dashboard'], ['Viewed', '/polls'])],
      { [M]: [LIVE] },
      {
        recordsByType: { Viewed: rec() },
        series: {
          ...series(LIVE.key, 5),
          ...series('Viewed[path=/polls]', 5),
        },
      },
    )
    const [f] = kinds(findings, 'live_instrument_not_declared')
    expect(f.case).toBe(3)
    expect(f.event_key).toBe('Viewed[path=/polls]')
  })

  it('does not treat a dead undeclared instrument as a scope question', () => {
    const findings = run(
      [behavior('b', M, ['Viewed', '/dashboard'], ['Old', null])],
      { [M]: [LIVE] },
      {
        recordsByType: { Viewed: rec(), Old: rec('retired') },
        series: series(LIVE.key, 5),
      },
    )
    expect(kinds(findings, 'live_instrument_not_declared')).toEqual([])
  })

  it('calls a dead declared leg with a live successor case 2', () => {
    const findings = run(
      [
        behavior(
          'b',
          M,
          [TRACKER.event, null],
          ['Campaign Plan - Tracker Opened', null],
        ),
      ],
      { [M]: [TRACKER] },
      {
        recordsByType: {
          [TRACKER.event]: rec('retired'),
          'Campaign Plan - Tracker Opened': rec(),
        },
        code: { [TRACKER.event]: { retired_date: '2026-09-01' } },
      },
    )
    const [f] = kinds(findings, 'declared_leg_dead_with_live_successor')
    expect(f.case).toBe(2)
    expect(f.event_key).toBe(TRACKER.key)
    expect(f.suggested).toBe('Campaign Plan - Tracker Opened')
    expect(f.evidence.retired_date).toBe('2026-09-01')
    // The successor is consumed by case 2, not re-reported as a case 3.
    expect(kinds(findings, 'live_instrument_not_declared')).toEqual([])
  })

  it('calls a quiet path leg dead even when the bare event is active', () => {
    // The site-wide 'Viewed' record is active because other pages still fire it.
    // The /dashboard slice fired and stopped, and the slice is what the
    // declaration names.
    const findings = run(
      [
        behavior(
          'b',
          M,
          ['Viewed', '/dashboard'],
          ['Dashboard - Home Viewed', null],
        ),
      ],
      { [M]: [LIVE] },
      {
        recordsByType: { Viewed: rec(), 'Dashboard - Home Viewed': rec() },
        series: {
          [LIVE.key]: [...Array(4).keys()].map((i) => [weeksAgo(i + 5), 5]),
        },
      },
    )
    const [f] = kinds(findings, 'declared_leg_dead_with_live_successor')
    expect(f.case).toBe(2)
    expect(f.event_key).toBe(LIVE.key)
    expect(f.suggested).toBe('Dashboard - Home Viewed')
    expect(f.evidence.status).toBeNull()
  })

  it('reports the last week a quiet path leg fired', () => {
    const findings = run(
      [
        behavior(
          'b',
          M,
          ['Viewed', '/dashboard'],
          ['Dashboard - Home Viewed', null],
        ),
      ],
      { [M]: [LIVE] },
      {
        recordsByType: { Viewed: rec(), 'Dashboard - Home Viewed': rec() },
        series: {
          [LIVE.key]: [...Array(8).keys()].map((i) => [
            weeksAgo(i + 1),
            i >= 5 ? 5 : 0,
          ]),
        },
      },
    )
    const [f] = kinds(findings, 'declared_leg_dead_with_live_successor')
    expect(f.evidence.last_seen_date).toBe(weeksAgo(6))
  })

  it('does not call a firing path leg dead just because the bare event retired', () => {
    const findings = run(
      [
        behavior(
          'b',
          M,
          ['Viewed', '/dashboard'],
          ['Dashboard - Home Viewed', null],
        ),
      ],
      { [M]: [LIVE] },
      {
        recordsByType: {
          Viewed: rec('retired'),
          'Dashboard - Home Viewed': rec(),
        },
        code: { Viewed: { retired_date: '2026-09-01' } },
        series: series(LIVE.key, 5),
      },
    )
    expect(kinds(findings, 'declared_leg_dead_with_live_successor')).toEqual([])
    const [f] = kinds(findings, 'live_instrument_not_declared')
    expect(f.case).toBe(3)
    expect(f.event_key).toBe('Dashboard - Home Viewed')
  })

  it('does not call a never-observed path leg dead', () => {
    // No rows at all is the first run after a leg is declared, or a pipeline
    // delay. A leg that has never been observed has not died.
    const findings = run(
      [
        behavior(
          'b',
          M,
          ['Viewed', '/dashboard'],
          ['Dashboard - Home Viewed', null],
        ),
      ],
      { [M]: [LIVE] },
      {
        recordsByType: { Viewed: rec(), 'Dashboard - Home Viewed': rec() },
        series: {},
      },
    )
    expect(kinds(findings, 'declared_leg_dead_with_live_successor')).toEqual([])
  })

  it('does not call a firing path leg dead', () => {
    const findings = run(
      [
        behavior(
          'b',
          M,
          ['Viewed', '/dashboard'],
          ['Dashboard - Home Viewed', null],
        ),
      ],
      { [M]: [LIVE] },
      {
        recordsByType: { Viewed: rec(), 'Dashboard - Home Viewed': rec() },
        series: series(LIVE.key, 5),
      },
    )
    expect(kinds(findings, 'declared_leg_dead_with_live_successor')).toEqual([])
  })

  it('pairs two dead legs with distinct successors', () => {
    const findings = run(
      [
        behavior(
          'b',
          M,
          ['A', null],
          ['B', null],
          ['NewA', null],
          ['NewB', null],
        ),
      ],
      { [M]: [new Leg('A'), new Leg('B')] },
      {
        recordsByType: {
          A: rec('retired'),
          B: rec('retired'),
          NewA: rec(),
          NewB: rec(),
        },
        code: {
          A: { retired_date: '2026-09-01' },
          B: { retired_date: '2026-09-01' },
        },
      },
    )
    const case2 = kinds(findings, 'declared_leg_dead_with_live_successor')
    expect(case2.map((f) => f.event_key)).toEqual(['A', 'B'])
    expect(case2.map((f) => f.suggested)).toEqual(['NewA', 'NewB'])
    expect(kinds(findings, 'live_instrument_not_declared')).toEqual([])
  })

  it('emits nothing for a second dead leg with no successor left', () => {
    const findings = run(
      [behavior('b', M, ['A', null], ['B', null], ['NewA', null])],
      { [M]: [new Leg('A'), new Leg('B')] },
      {
        recordsByType: { A: rec('retired'), B: rec('retired'), NewA: rec() },
        code: {
          A: { retired_date: '2026-09-01' },
          B: { retired_date: '2026-09-01' },
        },
      },
    )
    const case2 = kinds(findings, 'declared_leg_dead_with_live_successor')
    expect(case2.map((f) => [f.event_key, f.suggested])).toEqual([
      ['A', 'NewA'],
    ])
  })

  it('does not let a path surface count as monitoring the bare event', () => {
    const findings = run(
      [behavior('b', M, ['Viewed', '/dashboard'])],
      { [M]: [new Leg('Viewed')] },
      { recordsByType: { Viewed: rec() }, series: series(LIVE.key, 5) },
    )
    const [f] = kinds(findings, 'declared_leg_unmonitored')
    expect(f.event_key).toBe('Viewed')
    expect(f.case).toBe(1)
  })

  it('does not let a path surface cover a different path leg', () => {
    const home = new Leg('Viewed', '/home', null)
    const findings = run(
      [behavior('b', M, ['Viewed', '/dashboard'])],
      { [M]: [LIVE, home] },
      { recordsByType: { Viewed: rec() }, series: series(LIVE.key, 5) },
    )
    const [f] = kinds(findings, 'declared_leg_unmonitored')
    expect(f.event_key).toBe(home.key)
    expect(f.case).toBe(1)
  })

  it('counts a latched declared leg as dead', () => {
    const findings = run(
      [behavior('b', M, [TRACKER.event, null], ['New', null])],
      { [M]: [TRACKER] },
      {
        recordsByType: { [TRACKER.event]: rec('active'), New: rec() },
        latches: { [TRACKER.key]: { latched: true, metric: M } },
      },
    )
    expect(findings.map((f) => f.kind)).toEqual([
      'declared_leg_dead_with_live_successor',
    ])
    expect(findings[0].evidence.latched).toBe(true)
  })

  it('carries the latch date when a latched path leg has no firing week', () => {
    const findings = run(
      [
        behavior(
          'b',
          M,
          ['Viewed', '/dashboard'],
          ['Dashboard - Home Viewed', null],
        ),
      ],
      { [M]: [LIVE] },
      {
        recordsByType: { Viewed: rec(), 'Dashboard - Home Viewed': rec() },
        series: series(LIVE.key, 0),
        latches: {
          [LIVE.key]: { latched: true, metric: M, since: '2026-08-10' },
        },
      },
    )
    const [f] = kinds(findings, 'declared_leg_dead_with_live_successor')
    expect(f.case).toBe(2)
    expect(f.evidence.latched).toBe(true)
    expect(f.evidence.last_seen_date).toBeNull()
    expect(f.evidence.latched_since).toBe('2026-08-10')
  })

  it('sorts findings by case then metric', () => {
    const findings = run(
      [
        behavior('b', M, ['Viewed', '/dashboard'], ['Viewed', '/polls']),
        behavior('c', 'nope', ['Viewed', '/dashboard']),
      ],
      { [M]: [LIVE] },
      {
        recordsByType: { Viewed: rec() },
        series: {
          ...series(LIVE.key, 5),
          ...series('Viewed[path=/polls]', 5),
        },
      },
    )
    const cases = findings.map((f) => f.case)
    expect(cases).toEqual([...cases].sort((a, b) => a - b))
    expect(cases).toEqual([1, 3])
  })

  it('lets a dismissed successor suppress the case 2 finding', () => {
    const behaviors = [
      behavior(
        'b',
        M,
        [TRACKER.event, null],
        ['Campaign Plan - Tracker Opened', null],
      ),
    ]
    const anchors = { [M]: [TRACKER] }
    const extra = {
      recordsByType: {
        [TRACKER.event]: rec('retired'),
        'Campaign Plan - Tracker Opened': rec(),
      },
      code: { [TRACKER.event]: { retired_date: '2026-09-01' } },
    }
    expect(run(behaviors, anchors, extra).map((f) => f.kind)).toEqual([
      'declared_leg_dead_with_live_successor',
    ])
    expect(
      run(behaviors, anchors, {
        ...extra,
        dismissed: [
          {
            event: 'Campaign Plan - Tracker Opened',
            metric: M,
            reason: 'r',
            date: '2026-09-23',
          },
        ],
      }),
    ).toEqual([])
  })

  it('yields to the next successor when the first candidate is dismissed', () => {
    // A dismissal says "not this one", not "stop looking".
    const findings = run(
      [behavior('b', M, [TRACKER.event, null], ['NewA', null], ['NewB', null])],
      { [M]: [TRACKER] },
      {
        recordsByType: {
          [TRACKER.event]: rec('retired'),
          NewA: rec(),
          NewB: rec(),
        },
        code: { [TRACKER.event]: { retired_date: '2026-09-01' } },
        dismissed: [{ event: 'NewA', metric: M }],
      },
    )
    const case2 = kinds(findings, 'declared_leg_dead_with_live_successor')
    expect(case2.map((f) => [f.event_key, f.suggested])).toEqual([
      [TRACKER.key, 'NewB'],
    ])
    expect(kinds(findings, 'live_instrument_not_declared')).toEqual([])
  })

  it('keeps a dismissed candidate out of case 3 by the dismissal, not consumption', () => {
    // The dismissal says NewA is not part of the metric, for either case. It is
    // never chosen as a successor, so consumption is not what keeps it out of
    // case 3.
    const findings = run(
      [behavior('b', M, [TRACKER.event, null], ['NewA', null])],
      { [M]: [TRACKER] },
      {
        recordsByType: { [TRACKER.event]: rec('retired'), NewA: rec() },
        code: { [TRACKER.event]: { retired_date: '2026-09-01' } },
        dismissed: [{ event: 'NewA', metric: M }],
      },
    )
    expect(findings).toEqual([])
  })

  it('still reaches case 3 for an unchosen undeclared surface', () => {
    const findings = run(
      [behavior('b', M, [TRACKER.event, null], ['NewA', null], ['NewB', null])],
      { [M]: [TRACKER] },
      {
        recordsByType: {
          [TRACKER.event]: rec('retired'),
          NewA: rec(),
          NewB: rec(),
        },
        code: { [TRACKER.event]: { retired_date: '2026-09-01' } },
      },
    )
    expect(
      kinds(findings, 'declared_leg_dead_with_live_successor').map(
        (f) => f.suggested,
      ),
    ).toEqual(['NewA'])
    expect(
      kinds(findings, 'live_instrument_not_declared').map((f) => f.event_key),
    ).toEqual(['NewB'])
  })

  it('emits one unmonitored finding for two behaviors on one metric', () => {
    const findings = run(
      [
        behavior('a', M, ['Viewed', '/dashboard']),
        behavior('b', M, ['Viewed', '/dashboard']),
      ],
      { [M]: [LIVE, TRACKER] },
      { recordsByType: { Viewed: rec() }, series: series(LIVE.key, 5) },
    )
    expect(
      kinds(findings, 'declared_leg_unmonitored').map((f) => f.event_key),
    ).toEqual([TRACKER.key])
  })

  it('lets a dismissed surface suppress the case 3 finding by leg key', () => {
    const behaviors = [
      behavior('b', M, ['Viewed', '/dashboard'], ['Viewed', '/polls']),
    ]
    const anchors = { [M]: [LIVE] }
    const extra = {
      recordsByType: { Viewed: rec() },
      series: {
        ...series(LIVE.key, 5),
        ...series('Viewed[path=/polls]', 5),
      },
    }
    expect(run(behaviors, anchors, extra).map((f) => f.kind)).toEqual([
      'live_instrument_not_declared',
    ])
    expect(
      run(behaviors, anchors, {
        ...extra,
        dismissed: [
          {
            event: 'Viewed[path=/polls]',
            metric: M,
            reason: 'r',
            date: '2026-09-23',
          },
        ],
      }),
    ).toEqual([])
  })

  it('does not suppress on a dismissal for another metric', () => {
    const findings = run(
      [behavior('b', M, ['Viewed', '/dashboard'], ['Viewed', '/polls'])],
      { [M]: [LIVE] },
      {
        recordsByType: { Viewed: rec() },
        series: {
          ...series(LIVE.key, 5),
          ...series('Viewed[path=/polls]', 5),
        },
        dismissed: [{ event: 'Viewed[path=/polls]', metric: 'other_metric' }],
      },
    )
    expect(findings.map((f) => f.kind)).toEqual([
      'live_instrument_not_declared',
    ])
  })

  it('ignores dismissals for case 1', () => {
    const findings = run(
      [behavior('b', M, [DEAD.event, null])],
      { [M]: [LIVE, DEAD] },
      {
        recordsByType: { [DEAD.event]: rec('retired') },
        dismissed: [{ event: DEAD.event, metric: M }],
      },
    )
    expect(kinds(findings, 'surface_on_historical_leg')).toHaveLength(1)
  })
})

describe('excluding-qualified legs (DATA-2422)', () => {
  const ACTIVATED = 'win_activated_users'
  const OUTREACH = new Leg('Voter Outreach - Campaign Completed', null, null, [
    ['method', ['manual']],
  ])

  it('calls a quiet excluding leg with a live successor case 2', () => {
    // The bare event's catalog record reads active off the self-report path, so
    // judging the leg from that record would see nothing; only the narrowed
    // slice's own rows show the in-product send has stopped.
    const [f] = run(
      [
        behavior(
          'outreach_sent',
          ACTIVATED,
          [OUTREACH.event, null],
          ['VO - Campaign Scheduled', null],
        ),
      ],
      { [ACTIVATED]: [OUTREACH] },
      {
        recordsByType: {
          [OUTREACH.event]: rec(),
          'VO - Campaign Scheduled': rec(),
        },
        series: {
          [OUTREACH.key]: [...Array(4).keys()].map((i) => [weeksAgo(i + 6), 3]),
          ...series('VO - Campaign Scheduled', 40),
        },
      },
    )
    expect([f.case, f.kind]).toEqual([
      2,
      'declared_leg_dead_with_live_successor',
    ])
    expect(f.event_key).toBe(OUTREACH.key)
    expect(f.suggested).toBe('VO - Campaign Scheduled')
  })

  it('produces no dead-leg finding for a still-firing excluding leg', () => {
    expect(
      run(
        [behavior('outreach_sent', ACTIVATED, [OUTREACH.event, null])],
        { [ACTIVATED]: [OUTREACH] },
        {
          recordsByType: { [OUTREACH.event]: rec() },
          series: series(OUTREACH.key, 40),
        },
      ),
    ).toEqual([])
  })

  it('counts a latched excluding leg dead even with recent rows', () => {
    // A latch is omni's own verdict that the slice broke, and it outranks the
    // rows: a trickle above zero must not read as alive.
    const [f] = run(
      [
        behavior(
          'outreach_sent',
          ACTIVATED,
          [OUTREACH.event, null],
          ['VO - Campaign Scheduled', null],
        ),
      ],
      { [ACTIVATED]: [OUTREACH] },
      {
        recordsByType: {
          [OUTREACH.event]: rec(),
          'VO - Campaign Scheduled': rec(),
        },
        series: {
          ...series(OUTREACH.key, 2),
          ...series('VO - Campaign Scheduled', 40),
        },
        latches: {
          [OUTREACH.key]: { latched: true, since: '2026-09-08' },
        },
      },
    )
    expect(f.case).toBe(2)
    expect(f.evidence.latched).toBe(true)
    expect(f.evidence.latched_since).toBe('2026-09-08')
  })
})

describe('intent rows', () => {
  const write = (body: string) => {
    const path = join(dir, 'w.yaml')
    writeFileSync(path, body)
    return path
  }

  it('turns an intent row into a case 2 finding', () => {
    const path = write(
      'intents:\n  - {metric: win_activated_users, event: "Door Knocking - ' +
        'Door Logged", intent: retire_activity, reason: "stopping door ' +
        'knocking", date: "2026-10-01"}\n',
    )
    const [f] = intentFindings(path, {
      win_activated_users: [new Leg('Door Knocking - Door Logged')],
    })
    expect([f.case, f.kind, f.metric]).toEqual([
      2,
      'declared_leg_changed_by_pr',
      'win_activated_users',
    ])
    expect(f.headline).toContain('stopping door knocking')
    expect(f.headline).toContain('remove this leg from anchored_on')
  })

  it('asks for the row to be deleted once the change landed upstream', () => {
    const path = write(
      'intents:\n  - {metric: win_activated_users, event: "Door Knocking - ' +
        'Door Logged", intent: retire_activity, reason: "r", date: "2026-10-01"}\n',
    )
    const [f] = intentFindings(path, {
      win_activated_users: [new Leg('Outreach - Campaign Completed')],
    })
    expect([f.case, f.kind]).toEqual([1, 'intent_row_resolved'])
  })

  it('resolves a row whose leg is now only historical', () => {
    const path = write(
      'intents:\n  - {metric: win_activated_users, event: "Door Knocking - ' +
        'Door Logged", intent: retire_activity, reason: "r", date: "2026-10-01"}\n',
    )
    const [f] = intentFindings(path, {
      win_activated_users: [
        new Leg('Door Knocking - Door Logged', null, 'historical'),
        new Leg('Outreach - Campaign Completed'),
      ],
    })
    expect([f.case, f.kind]).toEqual([1, 'intent_row_resolved'])
  })

  it('skips a metric-less not_a_change row', () => {
    const path = write(
      'intents:\n  - {event: "Settings - Saved", intent: not_a_change, ' +
        'reason: "dynamic lookup", date: "2026-10-01"}\n',
    )
    expect(
      intentFindings(path, {
        win_activated_users: [new Leg('Outreach - Campaign Completed')],
      }),
    ).toEqual([])
  })

  it('loads a bare intents key as no rows', () => {
    expect(intentFindings(write('intents:\n'), { m: [new Leg('X')] })).toEqual(
      [],
    )
  })

  it('reports no rows when the anchors could not be read', () => {
    const path = write(
      'intents:\n  - {metric: win_activated_users, event: "Door Knocking - ' +
        'Door Logged", intent: retire_activity, reason: "r", date: "2026-10-01"}\n',
    )
    expect(intentFindings(path, {})).toEqual([])
  })

  it('skips a moved row', () => {
    const path = write(
      'intents:\n  - {metric: m, event: E, intent: moved, to: "a.tsx", ' +
        'reason: r, date: "2026-10-06"}\n',
    )
    expect(intentFindings(path, { m: [new Leg('E')] })).toEqual([])
  })
})

describe('dismissals and rendering', () => {
  it('loads only the dismissal rows that name a metric', () => {
    const path = join(dir, 'w.yaml')
    writeFileSync(
      path,
      'dismissed:\n' +
        '  - {event: "Queue B row", reason: "r", date: "2026-08-06"}\n' +
        '  - {event: "Viewed[path=/polls]", reason: "r", date: "2026-09-23", ' +
        'metric: win_active_candidates_30d}\n',
    )
    expect(loadDismissals(path)).toEqual([
      {
        event: 'Viewed[path=/polls]',
        reason: 'r',
        date: '2026-09-23',
        metric: 'win_active_candidates_30d',
      },
    ])
    expect(loadDismissals(join(dir, 'absent.yaml'))).toEqual([])
  })

  const f = (caseNumber: number, headline = 'h'): Finding => ({
    case: caseNumber,
    kind: 'k',
    behavior_id: 'b',
    metric: 'm',
    surface_label: null,
    event_key: 'E',
    suggested: '',
    evidence: {},
    headline,
  })

  it('renders nothing without findings and lists each case', () => {
    expect(renderSection([])).toEqual([])
    const lines = renderSection([f(1, 'h1'), f(3, 'h3')])
    expect(lines[1]).toBe('### Registry vs semantic layer')
    expect(lines.some((l) => l.includes('h1'))).toBe(true)
    expect(lines.some((l) => l.includes('h3'))).toBe(true)
    expect(lines.some((l) => l.includes('Case 1'))).toBe(true)
    expect(lines.some((l) => l.includes('Case 2'))).toBe(false)
  })

  it('carries only case 2 to Slack, as yellow', () => {
    const items = slackItems([f(1, 'a'), f(2, 'b'), f(3, 'c')])
    expect(items.map((i) => i.headline)).toEqual(['b'])
    expect(items[0].tier).toBe('yellow')
    expect(items[0].rank).toBe(5)
  })
})
