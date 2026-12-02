import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import * as er from './event-reach'
import * as sd from './surface-drift'

const area = (key: string, label: string, names: string[]): er.Area => ({
  key,
  label,
  names: new Set(names),
})

const PROFILE = area('/dashboard/profile', 'Profile', ['profile', 'my-profile'])
const QUESTIONS = area('/dashboard/questions', 'Additional Questions', [
  'additional-questions',
])
const ONBOARDING = area('/onboarding', 'Candidate Onboarding', [
  'candidate-onboarding',
])
const ACCOUNT = area('/dashboard/account', 'Account Settings', [
  'account-settings',
])
const CONTACTS = area('/dashboard/contacts', 'Voter Data', [
  'voter-data',
  'constituent-data',
])
const PLAN = area('/dashboard/campaign-plan', 'Campaign Plan', [
  'campaign-plan',
])
const KNOWN = [PROFILE, QUESTIONS, ONBOARDING, ACCOUNT, CONTACTS, PLAN]

const reach = (...areas: er.Area[]): er.Reach => reachWith(areas)

const reachWith = (
  areas: er.Area[],
  {
    routes,
    gaps = [],
    wide = false,
  }: { routes?: string[]; gaps?: string[]; wide?: boolean } = {},
): er.Reach => ({
  areas,
  liveRoutes: new Set<string>(routes ?? areas.map((a) => a.key)),
  deadRoutes: new Set<string>(),
  gapFiles: new Set<string>(gaps),
  dashboardWide: wide,
  visited: new Set(),
})

type VerdictOptions = {
  tags?: string[]
  count?: number
  flows?: string[]
  aliases?: Record<string, string>
}

const verdict = (
  name: string,
  r: er.Reach | null,
  { tags = [], count = 10, flows = [], aliases = {} }: VerdictOptions = {},
) =>
  sd.classify(sd.claimedLabel(name, tags), r, {
    known: KNOWN,
    flowPrefixes: new Set(flows),
    prefixAreas: aliases,
    count30d: count,
  })

describe('labels', () => {
  test('claimedLabel prefers the surface tag', () => {
    expect(
      sd.claimedLabel('Onboarding - X', [
        'product:win',
        'surface:campaign-details',
      ]),
    ).toEqual({ kind: 'tag', raw: 'campaign-details' })
    expect(sd.claimedLabel('Onboarding - X', [])).toEqual({
      kind: 'prefix',
      raw: 'Onboarding',
    })
    expect(sd.claimedLabel('question_complete', [])).toBeNull()
  })

  test('namesMatch is a contiguous word match', () => {
    expect(sd.namesMatch('onboarding', 'candidate-onboarding')).toBe(true)
    expect(sd.namesMatch('settings', 'account-settings')).toBe(true)
    expect(sd.namesMatch('onboarding-v2', 'candidate-onboarding')).toBe(false)
    expect(sd.namesMatch('data', 'metadata')).toBe(false)
  })

  test('the five onboarding events moved', () => {
    expect(
      verdict('Onboarding - Candidate Office Searched', reach(PROFILE)),
    ).toBe('moved')
  })

  test('running against moved to additional questions', () => {
    expect(
      verdict('Profile - Running Against: Click Save', reach(QUESTIONS)),
    ).toBe('moved')
  })

  test('settings upload moved to profile', () => {
    expect(
      verdict('Settings - Personal Info: Click Upload', reach(PROFILE)),
    ).toBe('moved')
  })

  test('a moved event with no recent fires is quiet, not a relabel', () => {
    expect(
      verdict('Profile - Top Issues: Cancel Edit', reach(QUESTIONS), {
        count: 0,
      }),
    ).toBe('moved_then_quiet')
  })

  test('old vocabulary on the right page is a stale area name', () => {
    expect(verdict('Contacts - Segment Created', reach(CONTACTS))).toBe(
      'stale_area_name',
    )
    expect(
      verdict(
        'Dashboard - Campaign Plan: Plan Shared',
        reachWith([PLAN], { routes: ['/dashboard/campaign-plan'] }),
      ),
    ).toBe('stale_area_name')
  })

  test('a tag naming an area that no longer exists is stale', () => {
    expect(
      verdict('Profile - Office Details: Click Edit', reach(PROFILE), {
        tags: ['surface:campaign-details'],
      }),
    ).toBe('stale_area_name')
  })

  test('a matching label is consistent', () => {
    expect(
      verdict('Profile - Campaign Details: Click Save', reach(PROFILE)),
    ).toBe('consistent')
    expect(
      verdict('Onboarding V2 - Office Completed', reach(ONBOARDING), {
        aliases: { 'Onboarding V2': 'candidate-onboarding' },
      }),
    ).toBe('consistent')
  })

  test('an alias adds an area without losing the prefix own match', () => {
    const serve = area('/serve/onboarding', 'onboarding', ['onboarding'])
    const polls = area(
      '/polls/onboarding',
      'Welcome to GoodParty.org Serve Onboarding',
      ['welcome-to-goodparty-org-serve-onboarding'],
    )
    const aliases = { 'Serve Onboarding': 'onboarding' }
    expect(
      verdict(
        'Serve Onboarding - Pledge Viewed',
        reachWith([serve], { routes: ['/serve/onboarding'] }),
        {
          aliases,
        },
      ),
    ).toBe('consistent')
    expect(
      verdict(
        'Serve Onboarding - Poll Preview Viewed',
        reachWith([polls], { routes: ['/polls/onboarding'] }),
        { aliases },
      ),
    ).toBe('consistent')
  })

  test('flow prefixes, dashboard-wide, gaps and unknowns', () => {
    expect(
      verdict('Pro Upgrade - Banner Viewed', reach(PROFILE), {
        flows: ['Pro Upgrade'],
      }),
    ).toBe('flow')
    expect(
      verdict('Navigation - Click', reachWith([PROFILE], { wide: true })),
    ).toBe('dashboard_wide')
    expect(
      verdict('Onboarding - X', reachWith([PROFILE], { gaps: ['a.tsx'] })),
    ).toBe('unclear')
    expect(verdict('Onboarding - X', null)).toBe('unclear')
    expect(
      verdict('Candidacy - Did You Win Modal Viewed', reach(QUESTIONS)),
    ).toBe('unmapped')
  })

  test('proposedDisplayName swaps only the prefix', () => {
    expect(
      sd.proposedDisplayName(
        'Profile - Running Against: Click Save',
        QUESTIONS,
      ),
    ).toBe('Additional Questions - Running Against: Click Save')
    expect(sd.proposedDisplayName('Profile - X', null)).toBe('')
  })
})

describe('signals', () => {
  test('agreement counts only attributed fires on reached areas', () => {
    const idx = new er.AreaIndex(
      '',
      new Map([
        ['/dashboard/questions', "title: 'Additional Questions'"],
        ['/dashboard/content', "title: 'Content'"],
      ]),
    )
    const reaches = {
      E: reachWith([idx.area('/dashboard/questions')], {
        routes: ['/dashboard/questions'],
      }),
    }
    const rows: sd.SignalRow[] = [
      ['E', '/dashboard/questions', 8, 0, 6],
      ['E', '/dashboard/content', 2, 1, 6],
      ['E', null, 5, 0, 6],
    ]
    const s = sd.signalsFromRows(rows, reaches, idx).E
    expect(s).toEqual({
      fires: 15,
      attributed: 10,
      on_reached: 8,
      impersonated: 1,
      users: 6,
    })
    expect(sd.coverageOf(s)).toBeCloseTo(10 / 15)
    expect(sd.agreementOf(s)).toBeCloseTo(0.8)
  })

  test('a failed signal query leaves everything proposed and says why', async () => {
    const loaded = await sd.loadSignals(['E'], {}, null, () => {
      throw new TypeError('warehouse asleep')
    })
    expect(loaded.signals).toEqual({})
    expect(loaded.status).toBe('failed: TypeError: warehouse asleep')
  })

  test('no candidates is an ok status, not a silent empty queue', async () => {
    const loaded = await sd.loadSignals([], {}, null)
    expect(loaded.status).toBe('ok (no candidates)')
  })
})

describe('removalCommit', () => {
  test('finds the newest commit dropping an import', () => {
    const logs: Record<string, string> = {
      RunningAgainstSection:
        '93cb4a414aaa 2026-06-19\nc9682908d000 2026-02-08\n',
      QuestionsPage: '',
    }
    const diffs: Record<string, string> = {
      '93cb4a414aaa':
        "-import RunningAgainstSection from './RunningAgainstSection'\n",
      c9682908d000:
        "+import RunningAgainstSection from './RunningAgainstSection'\n",
    }
    const git = (...args: string[]) => {
      if (args[0] === 'log') {
        const stem = args.find((a) => a.startsWith('-S'))?.slice(2) ?? ''
        return logs[stem]
      }
      return diffs[args[3]]
    }
    expect(
      sd.removalCommit(['RunningAgainstSection', 'QuestionsPage'], git),
    ).toBe('93cb4a414 2026-06-19')
    expect(sd.removalCommit(['QuestionsPage'], git)).toBeNull()
  })

  test('rejects a same-file reformat that re-adds the import', () => {
    const logs: Record<string, string> = {
      CreateListSurface: '586ae16dfaaa 2026-08-01\n',
    }
    const diffs: Record<string, string> = {
      '586ae16dfaaa':
        'diff --git a/packages/gp-webapp/app/x/Y.tsx b/packages/gp-webapp/app/x/Y.tsx\n' +
        '--- a/packages/gp-webapp/app/x/Y.tsx\n' +
        '+++ b/packages/gp-webapp/app/x/Y.tsx\n' +
        '@@ -1,2 +1,2 @@\n' +
        '-import CreateListSurface, {\n' +
        "+import CreateListSurface, { useCreateListDraw } from './CreateListSurface'\n",
    }
    const git = (...args: string[]) => {
      if (args[0] === 'log')
        return logs[args.find((a) => a.startsWith('-S'))?.slice(2) ?? '']
      return diffs[args[3]]
    }
    expect(sd.removalCommit(['CreateListSurface'], git)).toBeNull()
  })
})

const sig = (over: Partial<sd.Signal> = {}): sd.Signal => ({
  fires: 20,
  attributed: 15,
  on_reached: 14,
  impersonated: 0,
  users: 12,
  ...over,
})

describe('confidence', () => {
  test('high needs every kind of evidence', () => {
    const one = reach(QUESTIONS)
    expect(
      sd.confidence('moved', one, '93cb4a414 2026-06-19', sig(), false),
    ).toBe('high')
    expect(sd.confidence('moved', one, null, sig(), false)).toBe('proposed')
    expect(sd.confidence('moved', one, 'x', null, false)).toBe('proposed')
    expect(
      sd.confidence(
        'moved',
        one,
        'x',
        sig({ attributed: 5, on_reached: 5 }),
        false,
      ),
    ).toBe('proposed')
    expect(
      sd.confidence(
        'moved',
        one,
        'x',
        sig({ fires: 40, attributed: 15, on_reached: 15 }),
        false,
      ),
    ).toBe('proposed')
    expect(
      sd.confidence('moved', one, 'x', sig({ on_reached: 10 }), false),
    ).toBe('proposed')
    expect(sd.confidence('moved', one, 'x', sig(), true)).toBe('proposed')
    expect(
      sd.confidence(
        'moved',
        reachWith([QUESTIONS, PROFILE]),
        'x',
        sig(),
        false,
      ),
    ).toBe('proposed')
    expect(sd.confidence('stale_area_name', one, 'x', sig(), false)).toBe(
      'proposed',
    )
  })

  test('a signal from four users cannot be high', () => {
    const one = reach(QUESTIONS)
    expect(sd.confidence('moved', one, 'x', sig({ users: 4 }), false)).toBe(
      'proposed',
    )
    expect(sd.confidence('moved', one, 'x', sig({ users: 5 }), false)).toBe(
      'high',
    )
  })

  test('never promotes moved_then_quiet, even with full evidence', () => {
    expect(
      sd.confidence(
        'moved_then_quiet',
        reach(QUESTIONS),
        '93cb4a414 2026-06-19',
        sig(),
        false,
      ),
    ).toBe('proposed')
  })
})

describe('buildRow', () => {
  test('proposes the surface, display name and fires-on', () => {
    const row = sd.buildRow(
      'Profile - Running Against: Click Save',
      'moved',
      { kind: 'prefix', raw: 'Profile' },
      reachWith([QUESTIONS], { routes: ['/dashboard/questions'] }),
      {
        display_name: 'Profile - Running Against: Click Save',
        okr_metrics: [],
      },
      '93cb4a414 2026-06-19',
      sig(),
      '2026-10-02',
    )
    expect(row.proposed_surface).toBe('additional-questions')
    expect(row.proposed_display_name).toBe(
      'Additional Questions - Running Against: Click Save',
    )
    expect(row.proposed_url).toBe('/dashboard/questions')
    expect(row.confidence).toBe('high')
    expect(row.disposition).toBe('new')
    expect(JSON.parse(JSON.stringify(row))).toEqual(row)
  })

  test('an area with two names lists the slug options and is never high', () => {
    const row = sd.buildRow(
      'Settings - Personal Info: Click Upload',
      'moved',
      { kind: 'prefix', raw: 'Settings' },
      reach(PROFILE),
      {
        display_name: 'Settings - Personal Info: Click Upload',
        okr_metrics: [],
      },
      '93cb4a414 2026-06-19',
      sig(),
      '2026-10-02',
    )
    expect(row.proposed_surface).toBe('profile')
    expect(row.surface_options).toEqual(['my-profile', 'profile'])
    expect(row.confidence).toBe('proposed')
  })

  test('an area with one name has no surface options', () => {
    const row = sd.buildRow(
      'Profile - Running Against: Click Save',
      'moved',
      { kind: 'prefix', raw: 'Profile' },
      reach(QUESTIONS),
      {
        display_name: 'Profile - Running Against: Click Save',
        okr_metrics: [],
      },
      '93cb4a414 2026-06-19',
      sig(),
      '2026-10-02',
    )
    expect('surface_options' in row).toBe(false)
    expect('area_options' in row).toBe(false)
  })

  const multiArea = (): Record<string, unknown> =>
    sd.buildRow(
      'Campaign Story - Rewrite Accepted',
      'stale_area_name',
      { kind: 'prefix', raw: 'Campaign Story' },
      reachWith([QUESTIONS, CONTACTS], {
        routes: ['/dashboard/questions', '/dashboard/contacts/[id]'],
      }),
      { display_name: 'Campaign Story - Rewrite Accepted', okr_metrics: [] },
      null,
      null,
      '2026-10-16',
    )

  test('an event in several areas offers one relabel per area and proposes none', () => {
    const row = multiArea()
    expect(row.proposed_surface).toBe('')
    const options = row.area_options as Record<string, unknown>[]
    expect(options.map((o) => o.area)).toEqual([
      'Additional Questions',
      'Voter Data',
    ])
    expect(options[0]).toEqual({
      area: 'Additional Questions',
      surface: 'additional-questions',
      display_name: 'Additional Questions - Rewrite Accepted',
      fires_on: 'Additional Questions (/dashboard/questions)',
      url: '/dashboard/questions',
    })
    expect(options[1].fires_on).toBe('Voter Data (/dashboard/contacts/[id])')
    expect(options[1].surface_options).toEqual([
      'constituent-data',
      'voter-data',
    ])
  })

  test('accepting under an area writes that area as the proposal', () => {
    const state: { rows: Record<string, Record<string, unknown>> } = {
      rows: { E: { ...multiArea(), disposition: 'new' } },
    }
    sd.dispose(state, 'E', 'accepted', '', '2026-10-16', 'additional questions')
    const row = state.rows.E
    expect(row.disposition).toBe('accepted')
    expect(row.chosen_area).toBe('Additional Questions')
    expect(row.proposed_surface).toBe('additional-questions')
    expect(row.proposed_display_name).toBe(
      'Additional Questions - Rewrite Accepted',
    )
    expect(row.proposed_url).toBe('/dashboard/questions')
    expect('surface_options' in row).toBe(false)
  })

  test('accepting under an area with two names carries its slug options', () => {
    const state = { rows: { E: { ...multiArea(), disposition: 'new' } } }
    sd.dispose(state, 'E', 'accepted', '', '2026-10-16', 'Voter Data')
    expect((state.rows.E as Record<string, unknown>).surface_options).toEqual([
      'constituent-data',
      'voter-data',
    ])
  })

  test('a multi-area accept without an area or with a wrong one refuses', () => {
    for (const area of ['', 'Profile']) {
      const state = { rows: { E: { ...multiArea(), disposition: 'new' } } }
      expect(() =>
        sd.dispose(state, 'E', 'accepted', '', '2026-10-16', area),
      ).toThrow()
      expect(state.rows.E.disposition).toBe('new')
    }
  })

  test('an area is only meaningful on an accept', () => {
    const state = { rows: { E: { ...multiArea(), disposition: 'new' } } }
    expect(() =>
      sd.dispose(state, 'E', 'open', '', '2026-10-16', 'Voter Data'),
    ).toThrow()
  })
})

describe('merge', () => {
  test('keeps rulings and re-raises a dismissal only when the areas change', () => {
    const prev = {
      A: {
        disposition: 'dismissed',
        dismissed_areas: ['/dashboard/questions'],
        first_seen: '2026-09-01',
      },
      B: { disposition: 'open', first_seen: '2026-09-01' },
      C: { disposition: 'new', first_seen: '2026-09-01' },
      D: {
        disposition: 'applied',
        first_seen: '2026-08-01',
        applied_date: '2026-09-02',
      },
    }
    const fresh = {
      A: { area_keys: ['/dashboard/questions'], disposition: 'new' },
      B: { area_keys: ['/x'], disposition: 'new' },
    }
    const out = sd.merge(prev, fresh, '2026-10-02')
    expect(out.A.disposition).toBe('dismissed')
    expect(out.B.disposition).toBe('open')
    expect(out.B.first_seen).toBe('2026-09-01')
    expect('C' in out).toBe(false)
    expect(out.D.disposition).toBe('applied')
    const movedAgain = sd.merge(
      prev,
      { A: { area_keys: ['/elsewhere'], disposition: 'new' } },
      '2026-10-02',
    )
    expect(movedAgain.A.disposition).toBe('new')
  })

  test('keeps a human proposed_surface so relabel ingestion does not revert it', () => {
    const prev = {
      E: {
        disposition: 'applied',
        first_seen: '2026-09-01',
        applied_date: '2026-09-02',
        source: 'relabels',
        proposed_surface: 'profile',
        reason: 'label was wrong',
      },
    }
    const fresh = {
      E: {
        area_keys: ['/dashboard/questions'],
        disposition: 'new',
        proposed_surface: 'additional-questions',
        reason: '',
      },
    }
    const merged = sd.merge(prev, fresh, '2026-10-09')
    expect(merged.E.disposition).toBe('applied')
    expect(merged.E.proposed_surface).toBe('profile')
    const again = sd.ingestRelabels(
      merged,
      [
        {
          event: 'E',
          surface: 'profile',
          display_name: 'Profile - E',
          reason: 'label was wrong',
          date: '2026-10-09',
        },
      ],
      '2026-10-09',
    )
    expect(again.E.disposition).toBe('applied')
  })

  test('carries the reason forward for every human disposition', () => {
    for (const disposition of ['dismissed', 'accepted', 'applied', 'open']) {
      const prev = {
        E: {
          disposition,
          first_seen: '2026-09-01',
          reason: `r-${disposition}`,
          dismissed_areas: ['/q'],
          area_keys: ['/q'],
          proposed_surface: 'x',
        },
      }
      const merged = sd.merge(
        prev,
        { E: { area_keys: ['/q'], disposition: 'new', reason: '' } },
        '2026-10-09',
      )
      expect(merged.E.reason).toBe(`r-${disposition}`)
    }
  })

  test('keeps the chosen area of an accepted row', () => {
    const prev = {
      E: {
        disposition: 'accepted',
        chosen_area: 'Voter Data',
        proposed_surface: 'voter-data',
        first_seen: '2026-10-16',
      },
    }
    const merged = sd.merge(prev, { E: {} }, '2026-10-19')
    expect(merged.E.chosen_area).toBe('Voter Data')
    expect(merged.E.proposed_surface).toBe('voter-data')
  })
})

describe('ingestRelabels and dispose', () => {
  test('turns PR rows into accepted proposals once', () => {
    const row = {
      event: 'E',
      surface: 'profile',
      display_name: 'Profile - E',
      reason: 'r',
      date: '2026-10-02',
    }
    const rows = sd.ingestRelabels({}, [row], '2026-10-02')
    expect(rows.E.disposition).toBe('accepted')
    expect(rows.E.source).toBe('relabels')
    rows.E.disposition = 'applied'
    const again = sd.ingestRelabels(rows, [row], '2026-10-09')
    expect(again.E.disposition).toBe('applied')
  })

  test('records dismissed areas and the applied date', () => {
    const state: { rows: Record<string, Record<string, unknown>> } = {
      rows: { E: { area_keys: ['/q'], disposition: 'new' } },
    }
    sd.dispose(state, 'E', 'dismissed', 'label is right', '2026-10-02')
    expect(state.rows.E.dismissed_areas).toEqual(['/q'])
    sd.dispose(state, 'E', 'applied', '', '2026-10-03')
    expect(state.rows.E.applied_date).toBe('2026-10-03')
    expect(() =>
      sd.dispose(state, 'missing', 'open', '', '2026-10-03'),
    ).toThrow()
  })
})

describe('run', () => {
  // A local fixture snapshot: no git, no warehouse, no live queries.
  const snapshot = () => {
    const empty = () => ({
      keyPaths: new Map<string, number>(),
      literals: new Map<string, number>(),
      imports: [] as string[],
    })
    const files = new Map<string, ReturnType<typeof empty>>()
    files.set('packages/gp-webapp/app/dashboard/profile/page.tsx', empty())
    files.set('packages/gp-webapp/app/dashboard/questions/page.tsx', empty())
    const registries = {
      web: new Map([
        [
          'Profile - Running Against: Click Save',
          'packages/gp-webapp/app/dashboard/questions/page.tsx',
        ],
      ]),
      api: new Map([['Backend Event', 'packages/gp-api/x.ts']]),
    }
    const filesFor = (name: string) => {
      const out = new Map<string, number>()
      if (name === 'Profile - Running Against: Click Save') {
        out.set('packages/gp-webapp/app/dashboard/questions/page.tsx', 1)
      }
      return out
    }
    return {
      files,
      allPaths: new Set(files.keys()),
      routeTexts: new Map([
        [
          'packages/gp-webapp/app/dashboard/questions/page.tsx',
          "export const metadata = { title: 'Additional Questions' }",
        ],
        [
          'packages/gp-webapp/app/dashboard/profile/page.tsx',
          "export const metadata = { title: 'Profile' }",
        ],
      ]),
      productMap: '',
      registries,
      filesFor,
      watchlist: {} as Record<string, unknown>,
    }
  }

  const explorerFixture = () => ({
    events: [
      {
        event_type: 'Profile - Running Against: Click Save',
        display_name: 'Profile - Running Against: Click Save',
        tags: [],
        count_30d: 10,
        okr_metrics: [],
      },
    ],
    series_weeks: [],
  })

  const withTempState = async (
    fn: (stateFile: string) => Promise<void>,
  ): Promise<void> => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-run-'))
    await fn(path.join(dir, 'surface_drift.json'))
  }

  test('classifies every registry event and records the actionable ones', async () => {
    await withTempState(async (stateFile) => {
      const state = await sd.run({
        noSignals: true,
        today: '2026-10-02',
        snapshot: snapshot(),
        explorer: explorerFixture(),
        statePath: stateFile,
      })
      const meta = state.meta as Record<string, unknown>
      expect(meta.web_events).toBe(1)
      expect(meta.backend_not_examined).toBe(1)
      expect(meta.signals).toBe('skipped (--no-signals)')
      const rows = state.rows as Record<string, Record<string, unknown>>
      const [row] = Object.values(rows)
      expect(row.verdict).toBe('moved')
      expect(row.disposition).toBe('new')
      expect(row.proposed_display_name).toBe(
        'Additional Questions - Running Against: Click Save',
      )
      expect(row.confidence).toBe('proposed')
      expect(JSON.parse(JSON.stringify(state))).toEqual(state)
    })
  })

  test('ingests the watchlist relabels into the same rows', async () => {
    const snap = snapshot()
    snap.watchlist = {
      relabels: [
        {
          event: 'Profile - Running Against: Click Save',
          surface: 'additional-questions',
          display_name: 'Additional Questions - Running Against: Click Save',
          reason: 'moved in DATA-2531',
        },
      ],
    }
    await withTempState(async (stateFile) => {
      const state = await sd.run({
        noSignals: true,
        today: '2026-10-02',
        snapshot: snap,
        explorer: explorerFixture(),
        statePath: stateFile,
      })
      const row = (state.rows as Record<string, Record<string, unknown>>)[
        'Profile - Running Against: Click Save'
      ]
      expect(row.disposition).toBe('accepted')
      expect(row.source).toBe('relabels')
      expect(row.proposed_surface).toBe('additional-questions')
    })
  })

  test('keeps a human dismissal across the next run unless the areas move', async () => {
    await withTempState(async (stateFile) => {
      const first = await sd.run({
        noSignals: true,
        today: '2026-10-02',
        snapshot: snapshot(),
        explorer: explorerFixture(),
        statePath: stateFile,
      })
      fs.writeFileSync(stateFile, JSON.stringify(first))
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as {
        rows: Record<string, Record<string, unknown>>
      }
      sd.dispose(
        state,
        'Profile - Running Against: Click Save',
        'dismissed',
        'label is right',
        '2026-10-02',
      )
      fs.writeFileSync(stateFile, JSON.stringify(state))

      const second = await sd.run({
        noSignals: true,
        today: '2026-10-09',
        snapshot: snapshot(),
        explorer: explorerFixture(),
        statePath: stateFile,
      })
      const row = (second.rows as Record<string, Record<string, unknown>>)[
        'Profile - Running Against: Click Save'
      ]
      expect(row.disposition).toBe('dismissed')
      expect(row.reason).toBe('label is right')
      expect(row.last_seen).toBe('2026-10-09')
    })
  })
})

describe('main', () => {
  const fakeState = (signals: string) => ({
    meta: {
      traced: 1,
      web_events: 1,
      backend_not_examined: 0,
      verdicts: {},
      unmapped_prefixes: {},
      signals,
    },
    rows: {},
  })

  const captureStdout = async (fn: () => Promise<unknown>): Promise<string> => {
    const chunks: string[] = []
    const original = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(String(chunk))
      return true
    }) as typeof process.stdout.write
    try {
      await fn()
    } finally {
      process.stdout.write = original
    }
    return chunks.join('')
  }

  const runWith = async (signals: string): Promise<string> => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-'))
    return captureStdout(() =>
      sd.main(['run'], {
        statePath: path.join(dir, 'surface_drift.json'),
        runner: async () => fakeState(signals),
      }),
    )
  }

  test('warns when the signal query did not run', async () => {
    const out = await runWith('failed: RuntimeError: warehouse asleep')
    expect(
      out
        .split('\n')
        .some(
          (line) =>
            line.startsWith('::warning::') && line.includes('warehouse asleep'),
        ),
    ).toBe(true)
  })

  for (const status of ['ok', 'ok (no candidates)', 'skipped (--no-signals)']) {
    test(`does not warn when signals ran or were skipped (${status})`, async () => {
      expect(await runWith(status)).not.toContain('::warning::')
    })
  }
})
