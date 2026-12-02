import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  unlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  API_REGISTRY,
  CHOOSE_INTENT,
  COMMENT_LIMIT,
  GuardError,
  PRODUCT_MAP,
  PROVENANCE,
  RETIRE_FIX,
  TITLES,
  WATCHLIST,
  areasText,
  WEB_REGISTRY,
  buildSnapshot,
  deadListings,
  dictTree,
  evaluate,
  hubspotProtected,
  hubspotWarnings,
  intentFix,
  loadBaseAnchors,
  main,
  newKeyWarnings,
  okrFindings,
  pageRoute,
  relabelFix,
  renderMarkdown,
  silentNewPages,
  staleSurfacePaths,
  unassertedNewEvents,
  watchedLegs,
  watchlistFindings,
  type AnchorLeg,
  type Snapshot,
} from './governance-guard'
import {
  applyIntents,
  applyRelabels,
  finding,
  intentProblems,
  loadWatchlist,
  surfacePaths,
  type Report,
} from './ledger'
import { loadAll } from 'js-yaml'
import { ReachIndex, type Reach } from './event-reach'
import { extractRefs } from './guard-refs'
import { resolve } from './governance-guard'

const WEB_REG = `export const EVENTS = {
  Outreach: {
    CampaignScheduled: 'Voter Outreach - Campaign Scheduled',
    CampaignCompleted: 'Voter Outreach - Campaign Completed',
  },
  Settings: {
    Saved: 'Settings - Saved',
  },
}
`
const API_REG = `export const EVENTS = {
  //  ⚠️  DO NOT MODIFY - Used by HubSpot workflows
  CandidateWebsite: {
    Published: 'Candidate Website - Published',
  },
  Account: {
    UserDeleted: 'Account - User Deleted',
  },
}
`
const WATCHLIST_YAML = 'events: []\nbehaviors: []\ndismissed: []\nintents: []\n'

type TreeOptions = {
  web?: string
  api?: string
  watchlist?: string
  provenance?: string
}

const tree = (extra: Record<string, string>, options: TreeOptions = {}) =>
  dictTree({
    [WEB_REGISTRY]: options.web ?? WEB_REG,
    [API_REGISTRY]: options.api ?? API_REG,
    [WATCHLIST]: options.watchlist ?? WATCHLIST_YAML,
    [PROVENANCE]: options.provenance ?? 'event_type\n',
    ...extra,
  })

const SEND = 'packages/gp-webapp/app/dashboard/outreach/Send.tsx'
const DOOR = 'packages/gp-webapp/app/dashboard/door-knocking/Walk.tsx'
const MODAL = 'packages/gp-webapp/app/dashboard/components/RecordModal.tsx'
const TASKFLOW = 'packages/gp-webapp/app/dashboard/components/TaskFlow.tsx'
const APPD = 'packages/gp-webapp/app/'

const leg = (event: string, extra: Partial<AnchorLeg> = {}): AnchorLeg => ({
  event,
  watched: true,
  ...extra,
})
const LEGS: Record<string, AnchorLeg[]> = {
  win_activated_users: [
    leg('Voter Outreach - Campaign Completed'),
    leg('Viewed', { path: '/dashboard' }),
    leg('Old - Thing', { watched: false }),
  ],
}

describe('snapshot', () => {
  it('counts key paths and literals per file', () => {
    const snap = buildSnapshot(
      tree({
        [`${APPD}dashboard/outreach/Send.tsx`]:
          'trackEvent(EVENTS.Outreach.CampaignScheduled)',
        [`${APPD}dashboard/door/Walk.tsx`]:
          "trackEvent('Voter Outreach - Campaign Scheduled')",
      }),
    )
    expect(
      Object.fromEntries(snap.filesFor('Voter Outreach - Campaign Scheduled')),
    ).toEqual({
      [`${APPD}dashboard/outreach/Send.tsx`]: 1,
      [`${APPD}dashboard/door/Walk.tsx`]: 1,
    })
    expect(snap.count('Voter Outreach - Campaign Scheduled')).toBe(2)
  })

  it('does not count tests or the registries as call sites', () => {
    const snap = buildSnapshot(
      tree({
        [`${APPD}dashboard/outreach/Send.test.tsx`]:
          'trackEvent(EVENTS.Outreach.CampaignScheduled)',
        'packages/gp-webapp/__tests__/x.tsx':
          'trackEvent(EVENTS.Outreach.CampaignScheduled)',
      }),
    )
    expect(snap.count('Voter Outreach - Campaign Scheduled')).toBe(0)
  })

  it('does not count a web key path in gp-api', () => {
    const snap = buildSnapshot(
      tree({
        'packages/gp-api/src/x.ts': 'track(EVENTS.Outreach.CampaignScheduled)',
      }),
    )
    expect(snap.count('Voter Outreach - Campaign Scheduled')).toBe(0)
  })

  it('reads hubspot-protected names from the backend registry', () => {
    expect(buildSnapshot(tree({})).hubspot).toEqual(
      new Set(['Candidate Website - Published']),
    )
  })

  it('resolves relative and alias importers', () => {
    const snap = buildSnapshot(
      tree({
        [`${APPD}dashboard/page.tsx`]: "import Card from './components/Card'",
        [`${APPD}dashboard/components/Card.tsx`]:
          'trackEvent(EVENTS.Settings.Saved)',
        [`${APPD}other/page.tsx`]:
          "import Card from '@/app/dashboard/components/Card'",
      }),
    )
    expect(
      snap.importers(`${APPD}dashboard/components/Card.tsx`).sort(),
    ).toEqual([`${APPD}dashboard/page.tsx`, `${APPD}other/page.tsx`])
  })

  it('drops route groups from a page route', () => {
    const snap = buildSnapshot(
      tree({
        [`${APPD}(candidate)/dashboard/page.tsx`]:
          'export default function P() {}',
      }),
    )
    expect(snap.pageRoutes.has('/dashboard')).toBe(true)
  })

  it('throws when a registry exists but parses to zero events', () => {
    expect(() =>
      buildSnapshot(
        tree(
          {},
          {
            web: "export const EVENTS: Record<string, unknown> = {\n  A: 'B',\n}\n",
          },
        ),
      ),
    ).toThrow(GuardError)
  })

  it('treats a registry absent on a side as empty, not an error', () => {
    const snap = buildSnapshot(
      dictTree({
        [WATCHLIST]: WATCHLIST_YAML,
        [PROVENANCE]: 'event_type\n',
        [API_REGISTRY]: API_REG,
      }),
    )
    expect(snap.registries.web.size).toBe(0)
  })

  it('carries route texts and the product map', () => {
    const snap = buildSnapshot(
      tree({
        [`${APPD}dashboard/page.tsx`]:
          'export default function P() { return <div/> }',
        [`${APPD}dashboard/components/Card.tsx`]: 'export const Card = 1',
        [PRODUCT_MAP]: "name: 'Profile',\n    path: '/dashboard/profile',",
      }),
    )
    expect([...snap.routeTexts.keys()]).toEqual([`${APPD}dashboard/page.tsx`])
    expect(snap.productMap).toContain('Profile')
  })

  it('reads a page route and only a page route', () => {
    expect(pageRoute(`${APPD}(x)/dashboard/page.tsx`)).toBe('/dashboard')
    expect(pageRoute(`${APPD}dashboard/layout.tsx`)).toBeNull()
  })

  it('collects hubspot names at leaf or group', () => {
    expect(
      hubspotProtected(
        "// DO NOT MODIFY\nexport const X = {\n  A: {\n    B: 'Leaf One',\n  },\n}\n",
      ),
    ).toEqual(new Set(['Leaf One']))
  })
})

describe('dead listings', () => {
  it('blocks an event whose last call site went while its key stayed', () => {
    const base = buildSnapshot(
      tree({ [SEND]: 'trackEvent(EVENTS.Settings.Saved)' }),
    )
    const head = buildSnapshot(tree({ [SEND]: 'noop()' }))
    const [item] = deadListings(base, head)
    expect([item.rule, item.level, item.event]).toStrictEqual([
      'dead_listing',
      'block',
      'Settings - Saved',
    ])
    expect(item.fix).toContain('Delete its key')
  })

  it('clears when the key goes too', () => {
    const base = buildSnapshot(
      tree({ [SEND]: 'trackEvent(EVENTS.Settings.Saved)' }),
    )
    const head = buildSnapshot(
      tree(
        { [SEND]: 'noop()' },
        { web: WEB_REG.replace("    Saved: 'Settings - Saved',\n", '') },
      ),
    )
    expect(deadListings(base, head)).toEqual([])
  })

  it('skips an event that never had a call site', () => {
    expect(
      deadListings(buildSnapshot(tree({})), buildSnapshot(tree({}))),
    ).toEqual([])
  })

  it('tells a dead hubspot event to check hubspot', () => {
    const api = 'packages/gp-api/src/website/website.service.ts'
    const base = buildSnapshot(
      tree({
        [api]: 'this.analytics.track(id, EVENTS.CandidateWebsite.Published)',
      }),
    )
    const head = buildSnapshot(tree({ [api]: 'noop()' }))
    expect(deadListings(base, head)[0].detail).toContain('HubSpot')
  })

  it('warns when a hubspot key is removed', () => {
    const base = buildSnapshot(tree({}))
    const head = buildSnapshot(
      tree(
        {},
        {
          api: API_REG.replace(
            "    Published: 'Candidate Website - Published',\n",
            '',
          ),
        },
      ),
    )
    const [item] = hubspotWarnings(base, head)
    expect([item.rule, item.level]).toStrictEqual([
      'hubspot_event_removed',
      'warn',
    ])
  })
})

describe('okr legs', () => {
  it('guards event legs by call site and path legs separately', () => {
    const [events, paths] = [watchedLegs(LEGS).events, watchedLegs(LEGS).paths]
    expect(Object.fromEntries(events)).toEqual({
      'Voter Outreach - Campaign Completed': ['win_activated_users'],
    })
    expect([...paths]).toEqual([
      [['Viewed', '/dashboard'], ['win_activated_users']],
    ])
  })

  it('blocks when one of several call sites is lost', () => {
    const cc = 'trackEvent(EVENTS.Outreach.CampaignCompleted)'
    const base = buildSnapshot(tree({ [TASKFLOW]: cc, [MODAL]: cc }))
    const head = buildSnapshot(tree({ [MODAL]: cc }))
    const [item] = okrFindings(
      base,
      head,
      watchedLegs(LEGS).events,
      watchedLegs(LEGS).paths,
      new Map(),
    )
    expect([item.rule, item.level, item.event]).toStrictEqual([
      'okr_call_site_lost',
      'block',
      'Voter Outreach - Campaign Completed',
    ])
    expect(item.detail).toContain(TASKFLOW)
    expect(item.metrics).toEqual(['win_activated_users'])
    expect(item.fix).toContain('intents:')
  })

  it('does not flag a rename that keeps the count', () => {
    const cc = 'trackEvent(EVENTS.Outreach.CampaignCompleted)'
    const moved = 'packages/gp-webapp/app/dashboard/components/TaskFlowV2.tsx'
    const base = buildSnapshot(tree({ [TASKFLOW]: cc }))
    const head = buildSnapshot(tree({ [moved]: cc }))
    expect(
      okrFindings(
        base,
        head,
        watchedLegs(LEGS).events,
        watchedLegs(LEGS).paths,
        new Map([[TASKFLOW, moved]]),
      ),
    ).toEqual([])
  })

  it('blocks when the page behind a path leg is removed', () => {
    const page = `${APPD}dashboard/page.tsx`
    const base = buildSnapshot(
      tree({ [page]: 'export default function P() {}' }),
    )
    const head = buildSnapshot(tree({}))
    const [item] = okrFindings(
      base,
      head,
      watchedLegs(LEGS).events,
      watchedLegs(LEGS).paths,
      new Map(),
    )
    expect([item.rule, item.event]).toStrictEqual([
      'okr_page_removed',
      'Viewed',
    ])
  })

  it('blocks when an okr call-site file is no longer imported', () => {
    const page = `${APPD}dashboard/door-knocking/page.tsx`
    const cc = 'trackEvent(EVENTS.Outreach.CampaignCompleted)'
    const base = buildSnapshot(
      tree({ [page]: "import Walk from './Walk'", [DOOR]: cc }),
    )
    const head = buildSnapshot(
      tree({ [page]: 'export default function P() {}', [DOOR]: cc }),
    )
    const [item] = okrFindings(
      base,
      head,
      watchedLegs(LEGS).events,
      watchedLegs(LEGS).paths,
      new Map(),
    )
    expect([item.rule, item.event]).toStrictEqual([
      'okr_file_unused',
      'Voter Outreach - Campaign Completed',
    ])
  })

  it('names the head path and the rename on an unused-file finding', () => {
    const page = `${APPD}dashboard/door-knocking/page.tsx`
    const moved = `${APPD}dashboard/door-knocking/WalkV2.tsx`
    const cc = 'trackEvent(EVENTS.Outreach.CampaignCompleted)'
    const base = buildSnapshot(
      tree({ [page]: "import Walk from './Walk'", [DOOR]: cc }),
    )
    const head = buildSnapshot(
      tree({ [page]: 'export default function P() {}', [moved]: cc }),
    )
    const [item] = okrFindings(
      base,
      head,
      watchedLegs(LEGS).events,
      watchedLegs(LEGS).paths,
      new Map([[DOOR, moved]]),
    )
    expect(item.detail.startsWith(moved)).toBe(true)
    expect(item.detail).toContain(`(renamed from ${DOOR})`)
  })

  it('offers the choice placeholder when the event still fires elsewhere', () => {
    const cc = 'trackEvent(EVENTS.Outreach.CampaignCompleted)'
    const base = buildSnapshot(tree({ [TASKFLOW]: cc, [MODAL]: cc }))
    const head = buildSnapshot(tree({ [MODAL]: cc }))
    const [item] = okrFindings(
      base,
      head,
      watchedLegs(LEGS).events,
      watchedLegs(LEGS).paths,
      new Map(),
    )
    expect(item.fix).toContain(CHOOSE_INTENT)
  })

  it('offers retire_activity only with no call site left', () => {
    expect(intentFix('E', ['m'], 0)).toContain('intent: retire_activity')
    const still = intentFix('E', ['m'], 3)
    expect(still).toContain(`intent: ${CHOOSE_INTENT}`)
    expect(still).not.toContain('intent: retire_activity,')
  })

  it('offers the one-line moved row first when a file gained a call site', () => {
    const section = `${APPD}dashboard/plan/Section.tsx`
    const hook = `${APPD}dashboard/plan/useCompleteTask.tsx`
    const cc = 'trackEvent(EVENTS.Outreach.CampaignCompleted)'
    const base = buildSnapshot(tree({ [section]: cc }))
    const head = buildSnapshot(
      tree({ [section]: "import { t } from './useCompleteTask'", [hook]: cc }),
    )
    const [item] = okrFindings(
      base,
      head,
      watchedLegs(LEGS).events,
      watchedLegs(LEGS).paths,
      new Map(),
    )
    expect(item.fix.startsWith('Moved the call into another file')).toBe(true)
    expect(item.fix).toContain(`intent: moved, to: "${hook}"`)
  })

  it('does not offer moved when no file gained a call site', () => {
    const cc = 'trackEvent(EVENTS.Outreach.CampaignCompleted)'
    const base = buildSnapshot(tree({ [TASKFLOW]: cc, [MODAL]: cc }))
    const head = buildSnapshot(tree({ [MODAL]: cc }))
    const [item] = okrFindings(
      base,
      head,
      watchedLegs(LEGS).events,
      watchedLegs(LEGS).paths,
      new Map(),
    )
    expect(item.fix).not.toContain('intent: moved')
  })
})

describe('surface paths and watchlist', () => {
  it('blocks a surface path this change deletes', () => {
    const watchlist =
      'behaviors:\n  - id: b\n    surfaces:\n      - path: ' +
      SEND +
      '\n        label: x\n        instrumented_by: ["Settings - Saved"]\nintents: []\n'
    const base = buildSnapshot(tree({ [SEND]: 'x' }, { watchlist }))
    const head = buildSnapshot(tree({}, { watchlist }))
    const [item] = staleSurfacePaths(base, head)
    expect([item.rule, item.level]).toStrictEqual([
      'stale_surface_path',
      'block',
    ])
    expect(item.detail).toContain(SEND)
  })

  it('does not block a surface path already stale on main', () => {
    const watchlist =
      'behaviors:\n  - id: b\n    surfaces:\n      - path: packages/gp-webapp/gone.tsx\n' +
      '        label: x\nintents: []\n'
    const base = buildSnapshot(tree({}, { watchlist }))
    expect(
      staleSurfacePaths(base, buildSnapshot(tree({}, { watchlist }))),
    ).toEqual([])
  })

  it('names the behavior and label on a stale surface', () => {
    const watchlist =
      'behaviors:\n  - id: outreach_sent\n    surfaces:\n      - path: ' +
      SEND +
      '\n        label: Text send\nintents: []\n'
    const base = buildSnapshot(tree({ [SEND]: 'x' }, { watchlist }))
    const head = buildSnapshot(tree({}, { watchlist }))
    const [item] = staleSurfacePaths(base, head)
    expect(item.event).toBe('outreach_sent')
    expect(item.detail).toContain('Text send')
    expect(item.fix).toBe(
      "Move the surface's path: to where the code lives now, or delete the surface " +
        'entry if the feature is gone.',
    )
  })

  it('counts a directory surface as present by its files', () => {
    const story = 'packages/gp-webapp/app/dashboard/story'
    const watchlist =
      'behaviors:\n  - id: b\n    surfaces:\n      - path: ' +
      story +
      '\n        label: x\nintents: []\n'
    const base = buildSnapshot(
      tree({ [`${story}/Page.tsx`]: 'x' }, { watchlist }),
    )
    const head = buildSnapshot(tree({}, { watchlist }))
    const [item] = staleSurfacePaths(base, head)
    expect([item.rule, item.level]).toStrictEqual([
      'stale_surface_path',
      'block',
    ])
    expect(item.detail).toContain(story)
  })

  it('does not call a directory surface stale when it is present on both sides', () => {
    const story = 'packages/gp-webapp/app/dashboard/story'
    const watchlist =
      'behaviors:\n  - id: b\n    surfaces:\n      - path: ' +
      story +
      '\n        label: x\nintents: []\n'
    const files = { [`${story}/Page.tsx`]: 'x' }
    expect(
      staleSurfacePaths(
        buildSnapshot(tree(files, { watchlist })),
        buildSnapshot(tree(files, { watchlist })),
      ),
    ).toEqual([])
  })

  it('lists only surfaces that name a path', () => {
    const snap = buildSnapshot(
      tree(
        {},
        {
          watchlist:
            'behaviors:\n  - id: a\n    surfaces:\n      - label: no path\n' +
            '      - path: /x\n        label: One\nintents: []\n',
        },
      ),
    )
    expect(surfacePaths(snap)).toEqual([['a', 'One', '/x']])
  })

  it('blocks a watchlist this change breaks and only warns on one already broken', () => {
    const bad = 'intents: []\n  - {event: x}\n'
    const broken = buildSnapshot(tree({}, { watchlist: bad }))
    const [item] = watchlistFindings(buildSnapshot(tree({})), broken)
    expect([item.rule, item.level]).toStrictEqual([
      'watchlist_unparseable',
      'block',
    ])
    expect(item.detail).toContain('monitored_events.yaml no longer parses')
    expect(watchlistFindings(broken, broken)[0].level).toBe('warn')
  })

  it('reads an empty or comment-only watchlist as an empty mapping', () => {
    expect(loadWatchlist('')).toEqual({ watchlist: {}, error: null })
    expect(loadWatchlist('# only a comment\n').error).toBeNull()
    expect(loadWatchlist('- 1\n').error).toBe(
      'the top level is a list, not a mapping',
    )
    expect(loadWatchlist('a: 1\n---\nb: 2\n').error).toContain(
      'single document',
    )
  })
})

describe('new keys', () => {
  it('warns on a new key with a colon in its name', () => {
    const web = WEB_REG.replace(
      "    Saved: 'Settings - Saved',\n",
      "    Saved: 'Settings - Saved',\n    Click: 'Settings - Page: Click Save',\n",
    )
    const base = buildSnapshot(
      tree({}, { provenance: 'event_type\nSettings - Saved\n' }),
    )
    const head = buildSnapshot(
      tree({}, { web, provenance: 'event_type\nSettings - Saved\n' }),
    )
    expect(newKeyWarnings(base, head).map((item) => item.rule)).toEqual([
      'naming',
    ])
  })

  it('warns when a new event has a provenance row but no product label', () => {
    const opened = WEB_REG.replace(
      "    Saved: 'Settings - Saved',\n",
      "    Saved: 'Settings - Saved',\n    Opened: 'Settings - Opened',\n",
    )
    const base = buildSnapshot(
      tree({}, { provenance: 'event_type,product\nSettings - Saved,\n' }),
    )
    const head = buildSnapshot(
      tree(
        {},
        {
          web: opened,
          provenance:
            'event_type,product\nSettings - Saved,\nSettings - Opened,\n',
        },
      ),
    )
    const warnings = newKeyWarnings(base, head)
    expect(warnings.map((item) => [item.rule, item.level, item.event])).toEqual(
      [['no_product_label', 'warn', 'Settings - Opened']],
    )
  })

  it('is quiet when the new event has a product', () => {
    const opened = WEB_REG.replace(
      "    Saved: 'Settings - Saved',\n",
      "    Saved: 'Settings - Saved',\n    Opened: 'Settings - Opened',\n",
    )
    const base = buildSnapshot(
      tree({}, { provenance: 'event_type,product\nSettings - Saved,\n' }),
    )
    const head = buildSnapshot(
      tree(
        {},
        {
          web: opened,
          provenance:
            'event_type,product\nSettings - Saved,\nSettings - Opened,serve\n',
        },
      ),
    )
    expect(newKeyWarnings(base, head)).toEqual([])
  })

  it('is quiet when a new event has no provenance row at all', () => {
    const opened = WEB_REG.replace(
      "    Saved: 'Settings - Saved',\n",
      "    Saved: 'Settings - Saved',\n    Opened: 'Settings - Opened',\n",
    )
    expect(
      newKeyWarnings(
        buildSnapshot(tree({})),
        buildSnapshot(tree({}, { web: opened })),
      ),
    ).toEqual([])
  })
})

const SPEC = 'packages/gp-webapp/e2e-tests/tests/app/settings/settings.spec.ts'
const OPENED_REG = WEB_REG.replace(
  "    Saved: 'Settings - Saved',\n",
  "    Saved: 'Settings - Saved',\n    Opened: 'Settings - Opened',\n",
)

describe('new events and pages', () => {
  it('warns on a new web event no spec asserts', () => {
    const [item] = unassertedNewEvents(
      buildSnapshot(tree({})),
      buildSnapshot(tree({}, { web: OPENED_REG })),
    )
    expect([item.rule, item.level, item.event]).toStrictEqual([
      'no_event_assertion',
      'warn',
      'Settings - Opened',
    ])
  })

  it('clears on an expectEvent in any spec', () => {
    const spec = {
      [SPEC]:
        "await analytics.expectEvent(\n  'Settings - Opened',\n  { tab: 'x' },\n)",
    }
    const head = buildSnapshot(tree(spec, { web: OPENED_REG }))
    expect(head.assertedEvents).toEqual(new Set(['Settings - Opened']))
    expect(unassertedNewEvents(buildSnapshot(tree({})), head)).toEqual([])
  })

  it('does not clear on a spec that only mentions the name', () => {
    const head = buildSnapshot(
      tree(
        { [SPEC]: "// TODO assert 'Settings - Opened'" },
        { web: OPENED_REG },
      ),
    )
    expect(
      unassertedNewEvents(buildSnapshot(tree({})), head).map(
        (item) => item.event,
      ),
    ).toEqual(['Settings - Opened'])
  })

  it('leaves a new backend event out of reach', () => {
    const api = API_REG.replace(
      "    UserDeleted: 'Account - User Deleted',\n",
      "    UserDeleted: 'Account - User Deleted',\n    Merged: 'Account - Merged',\n",
    )
    expect(
      unassertedNewEvents(
        buildSnapshot(tree({})),
        buildSnapshot(tree({}, { api })),
      ),
    ).toEqual([])
  })
})

const PAGE_REG = `export const EVENTS = {
  Polls: {
    ResultsViewed: 'Polls - Results Viewed',
  },
  Org: {
    Switched: 'Org - Switcher Switched',
  },
}
`
const RESULTS = `${APPD}dashboard/polls/results/page.tsx`
const RESULTS_VIEW = `${APPD}dashboard/polls/results/ResultsView.tsx`
const CHROME: Record<string, string> = {
  [`${APPD}dashboard/layout.tsx`]:
    "import Switcher from './Switcher'\nexport default function L({children}) { return <Switcher/> }",
  [`${APPD}dashboard/Switcher.tsx`]:
    'export default function Switcher() { trackEvent(EVENTS.Org.Switched) }',
  [`${APPD}dashboard/page.tsx`]:
    'export default function P() { return <div/> }',
}

const pageWarns = (
  baseFiles: Record<string, string>,
  headFiles: Record<string, string>,
  renames = new Map<string, string>(),
) => {
  const base = buildSnapshot(tree(baseFiles, { web: PAGE_REG }))
  const head = buildSnapshot(tree(headFiles, { web: PAGE_REG }))
  const reach = new ReachIndex(head, resolve).reachAll()
  return silentNewPages(base, head, reach, renames)
}

describe('new pages', () => {
  it('warns on a new page that fires nothing', () => {
    const [item] = pageWarns(CHROME, {
      ...CHROME,
      [RESULTS]: 'export default function P() { return <div/> }',
    })
    expect(item.event).toBe('/dashboard/polls/results')
    expect(item.detail).toContain('dashboard/polls/results/page.tsx')
  })

  it('is quiet when a component the new page renders fires an event', () => {
    expect(
      pageWarns(CHROME, {
        ...CHROME,
        [RESULTS]:
          "import ResultsView from './ResultsView'\nexport default function P() { return <ResultsView/> }",
        [RESULTS_VIEW]:
          'export default function ResultsView() { trackEvent(EVENTS.Polls.ResultsViewed) }',
      }),
    ).toEqual([])
  })

  it('does not count shared chrome on the new page', () => {
    const head = {
      ...CHROME,
      [RESULTS]:
        "import Switcher from '../../Switcher'\nexport default function P() { return <Switcher/> }",
    }
    expect(pageWarns(CHROME, head).map((item) => item.event)).toEqual([
      '/dashboard/polls/results',
    ])
  })

  it('lets a section layout that fires cover the pages under it', () => {
    const layout = {
      [`${APPD}dashboard/polls/layout.tsx`]:
        "import ResultsView from './results/ResultsView'\nexport default function L({children}) { return <ResultsView/> }",
      [RESULTS_VIEW]:
        'export default function ResultsView() { trackEvent(EVENTS.Polls.ResultsViewed) }',
    }
    const base = { ...CHROME, ...layout }
    expect(
      pageWarns(base, {
        ...base,
        [RESULTS]: 'export default function P() { return <div/> }',
      }),
    ).toEqual([])
  })

  it('skips redirects, dev pages, moves and existing routes', () => {
    const quiet = 'export default function P() { return <div/> }'
    const redirect =
      "import { redirect } from 'next/navigation'\nexport default async function P(): Promise<never> {\n  redirect('/x')\n}\n"
    expect(pageWarns(CHROME, { ...CHROME, [RESULTS]: redirect })).toEqual([])
    expect(
      pageWarns(CHROME, {
        ...CHROME,
        [`${APPD}dev/templates/page.tsx`]: quiet,
      }),
    ).toEqual([])
    const old = `${APPD}dashboard/old-results/page.tsx`
    expect(
      pageWarns(
        { ...CHROME, [old]: quiet },
        { ...CHROME, [RESULTS]: quiet },
        new Map([[old, RESULTS]]),
      ),
    ).toEqual([])
    const grouped = `${APPD}(app)/dashboard/page.tsx`
    const withoutPage = Object.fromEntries(
      Object.entries(CHROME).filter(
        ([path]) => !path.endsWith('dashboard/page.tsx'),
      ),
    )
    expect(pageWarns(CHROME, { ...withoutPage, [grouped]: quiet })).toEqual([])
  })
})

const ROW =
  '  - {metric: win_activated_users, event: "Voter Outreach - Campaign Completed", ' +
  'intent: retire_activity, reason: "Scheduling flow retired", date: "2026-10-01"}\n'
const wl = (rows: string) =>
  rows ? `behaviors: []\nintents:\n${rows}` : 'behaviors: []\nintents: []\n'
const okrFinding = () =>
  finding(
    'okr_call_site_lost',
    'block',
    'Voter Outreach - Campaign Completed',
    'x',
    'fix',
    ['win_activated_users'],
  )

describe('intent ledger', () => {
  it('clears an okr finding with a row added in this change', () => {
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(ROW) }))
    const applied = applyIntents([okrFinding()], base, head)
    expect(applied.remaining).toEqual([])
    expect(applied.cleared).toHaveLength(1)
  })

  it('does not let a row already on main clear a new finding', () => {
    const base = buildSnapshot(tree({}, { watchlist: wl(ROW) }))
    const applied = applyIntents(
      [okrFinding()],
      base,
      buildSnapshot(tree({}, { watchlist: wl(ROW) })),
    )
    expect(applied.remaining.map((item) => item.rule)).toEqual([
      'okr_call_site_lost',
    ])
    expect(applied.cleared).toEqual([])
  })

  it('needs one row per metric of a shared leg', () => {
    const shared = finding(
      'okr_call_site_lost',
      'block',
      'Voter Outreach - Campaign Completed',
      'x',
      'fix',
      ['win_activated_users', 'win_product_output_users'],
    )
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(ROW) }))
    expect(
      applyIntents([shared], base, head).remaining.map((item) => item.rule),
    ).toEqual(['okr_call_site_lost'])
  })

  it('refuses a successor with no call site', () => {
    const row =
      '  - {metric: win_activated_users, event: "Voter Outreach - Campaign Completed", ' +
      'intent: successor, successor: "Outreach - Campaign Completed", reason: "renamed", date: "2026-10-01"}\n'
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(row) }))
    expect(
      applyIntents([okrFinding()], base, head)
        .remaining.map((item) => item.rule)
        .sort(),
    ).toEqual(['invalid_intent', 'okr_call_site_lost'])
  })

  it('refuses a row missing its reason', () => {
    const row =
      '  - {metric: win_activated_users, event: "Voter Outreach - Campaign Completed", ' +
      'intent: retire_activity, reason: "", date: "2026-10-01"}\n'
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(row) }))
    expect(
      applyIntents([], base, head).remaining.map((item) => item.rule),
    ).toEqual(['invalid_intent'])
  })

  it('does not clear a dead listing with a metric row', () => {
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(ROW) }))
    const dead = finding(
      'dead_listing',
      'block',
      'Voter Outreach - Campaign Completed',
      'x',
      'fix',
    )
    expect(
      applyIntents([dead], base, head)
        .remaining.filter((item) => item.level === 'block')
        .map((item) => item.rule),
    ).toEqual(['dead_listing'])
  })

  it('clears a dead listing with a metric-less not_a_change row', () => {
    const row =
      '  - {event: "Settings - Saved", intent: not_a_change, ' +
      'reason: "fired through a dynamic lookup the guard cannot read", date: "2026-10-01"}\n'
    const dead = finding(
      'dead_listing',
      'block',
      'Settings - Saved',
      'x',
      RETIRE_FIX,
    )
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(row) }))
    const applied = applyIntents([dead], base, head)
    expect(applied.remaining).toEqual([])
    expect(applied.cleared).toEqual([dead])
  })

  it('does not clear a dead listing with a reasonless not_a_change row', () => {
    const row =
      '  - {event: "Settings - Saved", intent: not_a_change, reason: "", date: "2026-10-01"}\n'
    const dead = finding(
      'dead_listing',
      'block',
      'Settings - Saved',
      'x',
      RETIRE_FIX,
    )
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(row) }))
    expect(
      applyIntents([dead], base, head)
        .remaining.map((item) => item.rule)
        .sort(),
    ).toEqual(['dead_listing', 'invalid_intent'])
  })

  it('allows an intent without a metric for a changed event outside a key metric', () => {
    const row =
      '  - {event: "Settings - Saved", intent: retire_activity, reason: "r", date: "2026-10-01"}\n'
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(row) }))
    expect(
      applyIntents([], base, head, new Map(), new Set(['Settings - Saved']))
        .remaining,
    ).toEqual([])
  })

  it('warns on an added row that matches no finding', () => {
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(ROW) }))
    const [item] = applyIntents([], base, head).remaining
    expect([item.rule, item.level, item.event]).toStrictEqual([
      'intent_unused',
      'warn',
      'Voter Outreach - Campaign Completed',
    ])
  })

  it('does not warn on a used row', () => {
    const base = buildSnapshot(tree({}, { watchlist: wl('') }))
    const head = buildSnapshot(tree({}, { watchlist: wl(ROW) }))
    expect(applyIntents([okrFinding()], base, head).remaining).toEqual([])
  })

  it('does not treat an edited old row as a new decision', () => {
    const edited = wl(
      ROW.replace(
        'Scheduling flow retired',
        'Scheduling flow retired in Q3',
      ).replace('2026-10-01', '2026-10-02'),
    )
    const base = buildSnapshot(tree({}, { watchlist: wl(ROW) }))
    const head = buildSnapshot(tree({}, { watchlist: edited }))
    const applied = applyIntents([okrFinding()], base, head)
    expect(applied.cleared).toEqual([])
    expect(applied.remaining.map((item) => item.rule)).toEqual([
      'okr_call_site_lost',
    ])
  })

  it('rejects placeholder and malformed values', () => {
    const row: Record<string, unknown> = {
      metric: 'win_activated_users',
      event: 'E',
      intent: 'retire_activity',
      reason: 'real reason',
      date: '2026-10-01',
    }
    expect(intentProblems(row)).toEqual([])
    for (const [field, value] of [
      ['reason', '<why>'],
      ['date', 'YYYY-MM-DD'],
      ['date', 'next week'],
      ['date', '2026-13-01'],
      ['intent', CHOOSE_INTENT],
    ] as const) {
      expect(intentProblems({ ...row, [field]: value }).length).toBeGreaterThan(
        0,
      )
    }
  })

  it('accepts an unquoted YAML date', () => {
    const row = loadAll(
      'row:\n  - {metric: m, event: E, intent: retire_activity, reason: r, date: 2026-10-01}',
    )[0] as { row: Record<string, unknown>[] }
    expect(intentProblems(row.row[0]!)).toEqual([])
  })

  it('names the not_a_change escape in the dead-listing fix', () => {
    expect(RETIRE_FIX).toContain('intent: not_a_change')
    expect(RETIRE_FIX).toContain('guard bug')
  })
})

const SECTION = `${APPD}dashboard/plan/Section.tsx`
const HOOK = `${APPD}dashboard/plan/useCompleteTask.tsx`
const CC = 'trackEvent(EVENTS.Outreach.CampaignCompleted)'

const movedRow = (to: string) =>
  '  - {event: "Voter Outreach - Campaign Completed", intent: moved, ' +
  `to: "${to}", reason: "pulled into a hook", date: "2026-10-06"}\n`

const hookRefactor = (rows = '', hookImported = true) => {
  const base = buildSnapshot(tree({ [SECTION]: CC }, { watchlist: wl('') }))
  const head = buildSnapshot(
    tree(
      {
        [SECTION]: hookImported
          ? "import { useCompleteTask } from './useCompleteTask'"
          : 'noop()',
        [HOOK]: CC,
      },
      { watchlist: wl(rows) },
    ),
  )
  const [item] = okrFindings(
    base,
    head,
    watchedLegs(LEGS).events,
    watchedLegs(LEGS).paths,
    new Map(),
  )
  return { base, head, item }
}

describe('moved rows', () => {
  it('clears the finding for every metric with one row', () => {
    const { base, head, item } = hookRefactor(movedRow(HOOK))
    const shared = finding(
      item.rule,
      item.level,
      item.event,
      item.detail,
      item.fix,
      ['win_activated_users', 'win_product_output_users'],
    )
    const applied = applyIntents([shared], base, head)
    expect(applied.remaining).toEqual([])
    expect(applied.cleared).toEqual([shared])
  })

  it('refuses a row naming a file that gained nothing', () => {
    const { base, head, item } = hookRefactor(movedRow(MODAL))
    const applied = applyIntents([item], base, head)
    expect(applied.cleared).toEqual([])
    expect(applied.remaining.map((entry) => entry.rule).sort()).toEqual([
      'invalid_intent',
      'okr_call_site_lost',
    ])
  })

  it('refuses a row naming a file nothing imports', () => {
    const { base, head, item } = hookRefactor(movedRow(HOOK), false)
    expect(
      applyIntents([item], base, head).remaining.map((entry) => entry.rule),
    ).toContain('invalid_intent')
  })

  it('does not clear a removed page', () => {
    const { base, head } = hookRefactor(movedRow(HOOK))
    const removed = finding(
      'okr_page_removed',
      'block',
      'Voter Outreach - Campaign Completed',
      'x',
      'fix',
      ['win_activated_users'],
    )
    expect(
      applyIntents([removed], base, head)
        .remaining.filter((entry) => entry.level === 'block')
        .map((entry) => entry.rule),
    ).toEqual(['okr_page_removed'])
  })

  it('does not clear when the suggested row is copied with its placeholders', () => {
    const { item } = hookRefactor()
    const row = item.fix
      .split('\n')
      .find((line) => line.includes('intent: moved'))!
    const head = buildSnapshot(
      tree(
        {
          [SECTION]: "import { useCompleteTask } from './useCompleteTask'",
          [HOOK]: CC,
        },
        { watchlist: wl(row + '\n') },
      ),
    )
    const base = buildSnapshot(tree({ [SECTION]: CC }, { watchlist: wl('') }))
    const applied = applyIntents([item], base, head)
    expect(applied.cleared).toEqual([])
    expect(applied.remaining.map((entry) => entry.rule)).toContain(
      'invalid_intent',
    )
  })

  it('does not clear when the OKR row is copied verbatim', () => {
    const base = buildSnapshot(
      tree({ [TASKFLOW]: CC, [MODAL]: CC }, { watchlist: wl('') }),
    )
    const head0 = buildSnapshot(tree({ [MODAL]: CC }, { watchlist: wl('') }))
    const [item] = okrFindings(
      base,
      head0,
      watchedLegs(LEGS).events,
      watchedLegs(LEGS).paths,
      new Map(),
    )
    const row = item.fix.split('\n').find((line) => line.startsWith('  - {'))!
    const head = buildSnapshot(
      tree({ [MODAL]: CC }, { watchlist: wl(row + '\n') }),
    )
    const applied = applyIntents([item], base, head)
    expect(applied.cleared).toEqual([])
    expect(applied.remaining.map((entry) => entry.rule)).toContain(
      'invalid_intent',
    )
  })

  it('does not offer moved for an unimported call-site file', () => {
    const page = `${APPD}dashboard/plan/page.tsx`
    const base = buildSnapshot(
      tree({ [SECTION]: CC, [page]: "import S from './Section'" }),
    )
    const head = buildSnapshot(tree({ [SECTION]: CC, [HOOK]: CC }))
    const [item] = okrFindings(
      base,
      head,
      watchedLegs(LEGS).events,
      watchedLegs(LEGS).paths,
      new Map(),
    )
    expect(item.rule).toBe('okr_file_unused')
    expect(item.fix).not.toContain('intent: moved')
  })
})

const SURFACE_REG = `export const EVENTS = {
  Office: {
    Searched: 'Onboarding - Candidate Office Searched',
  },
}
`
const OFFICE_STEP = `${APPD}onboarding/step/components/OfficeStep.tsx`
const LIVE_ONBOARDING: Record<string, string> = {
  [`${APPD}onboarding/step/page.tsx`]:
    "import OfficeStep from './components/OfficeStep'\nexport default function P() { return <OfficeStep/> }",
  [OFFICE_STEP]:
    'export default function OfficeStep() { trackEvent(EVENTS.Office.Searched) }',
  [`${APPD}dashboard/profile/page.tsx`]:
    "import OfficeStep from 'app/onboarding/step/components/OfficeStep'\nexport default function P() { return <OfficeStep/> }",
}
const REDIRECTED = {
  ...LIVE_ONBOARDING,
  [`${APPD}onboarding/step/page.tsx`]:
    "import { redirect } from 'next/navigation'\nexport default async function P(): Promise<never> {\n  redirect('/x')\n}\n",
}
const GOOD_ROW =
  '  - {event: "Onboarding - Candidate Office Searched", surface: "step", ' +
  'display_name: "Profile - Candidate Office Searched", reason: "moved to profile", date: "2026-10-02"}\n'

const surfaceReport = (
  baseFiles: Record<string, string>,
  headFiles: Record<string, string>,
  headWatchlist = WATCHLIST_YAML,
): Report => {
  const base = buildSnapshot(tree(baseFiles, { web: SURFACE_REG }))
  const head = buildSnapshot(
    tree(headFiles, { web: SURFACE_REG, watchlist: headWatchlist }),
  )
  return evaluate(
    base,
    head,
    { m: [leg('Some - Okr')] },
    '2026-10-01',
    new Map(),
  )
}

describe('surface drift', () => {
  it('warns surface_moved when the old page becomes a redirect', () => {
    const report = surfaceReport(LIVE_ONBOARDING, REDIRECTED)
    const hits = report.warns.filter((item) => item.rule === 'surface_moved')
    expect(hits.map((item) => item.event)).toEqual([
      'Onboarding - Candidate Office Searched',
    ])
    expect(hits[0].fix.toLowerCase()).toContain('do not rename')
    expect(report.blocks).toEqual([])
  })

  it('does not warn when a component mounts on one more page', () => {
    const base = Object.fromEntries(
      Object.entries(LIVE_ONBOARDING).filter(
        ([path]) => !path.includes('dashboard/profile'),
      ),
    )
    expect(
      surfaceReport(base, LIVE_ONBOARDING).warns.filter(
        (item) => item.rule === 'surface_moved',
      ),
    ).toEqual([])
  })

  it('warns when a dead component is revived elsewhere', () => {
    const base = Object.fromEntries(
      Object.entries(REDIRECTED).filter(
        ([path]) => !path.includes('dashboard/profile'),
      ),
    )
    expect(
      surfaceReport(base, REDIRECTED)
        .warns.filter((item) => item.rule === 'surface_moved')
        .map((item) => item.event),
    ).toEqual(['Onboarding - Candidate Office Searched'])
  })

  const profileAt = (route: string, name = 'Profile') => ({
    [OFFICE_STEP]: LIVE_ONBOARDING[OFFICE_STEP]!,
    [`${APPD}${route.replace(/^\//, '')}/page.tsx`]:
      "import OfficeStep from 'app/onboarding/step/components/OfficeStep'\nexport default function P() { return <OfficeStep/> }",
    [PRODUCT_MAP]: `name: '${name}',\n    path: '${route}',`,
  })

  it('does not warn when a page moves route under the same area name', () => {
    expect(
      surfaceReport(
        profileAt('/dashboard/profile'),
        profileAt('/profile'),
      ).warns.filter((item) => item.rule === 'surface_moved'),
    ).toEqual([])
  })

  it('warns when a page moves into a differently named area', () => {
    const hits = surfaceReport(
      profileAt('/dashboard/profile'),
      profileAt('/account', 'Account'),
    ).warns.filter((item) => item.rule === 'surface_moved')
    expect(hits.map((item) => item.event)).toEqual([
      'Onboarding - Candidate Office Searched',
    ])
    expect(hits[0].detail).toContain('from Profile')
    expect(hits[0].detail).toContain('only from Account')
  })

  it('skips flow-prefix events', () => {
    const watch = `${WATCHLIST_YAML}flow_prefixes:\n  - Onboarding\n`
    expect(
      surfaceReport(LIVE_ONBOARDING, REDIRECTED, watch).warns.filter(
        (item) => item.rule === 'surface_moved',
      ),
    ).toEqual([])
  })

  it('clears the warning with a relabel row added in the change', () => {
    const watch =
      'events: []\nbehaviors: []\ndismissed: []\nintents:\nrelabels:\n' +
      GOOD_ROW.replace('"step"', '"profile"')
    const report = surfaceReport(LIVE_ONBOARDING, REDIRECTED, watch)
    expect(
      report.warns.filter((item) => item.rule === 'surface_moved'),
    ).toEqual([])
    expect(report.cleared.map((item) => item.rule)).toEqual(['surface_moved'])
  })

  it('rejects a relabel row with an unknown surface or a placeholder', () => {
    for (const row of [
      GOOD_ROW.replace('"step"', '"nowhere-at-all"'),
      GOOD_ROW.replace('"step"', '"profile"').replace(
        '"moved to profile"',
        '"<why>"',
      ),
    ]) {
      const watch =
        'events: []\nbehaviors: []\ndismissed: []\nintents:\nrelabels:\n' + row
      expect(
        surfaceReport(LIVE_ONBOARDING, REDIRECTED, watch).warns.some(
          (item) => item.rule === 'invalid_relabel',
        ),
      ).toBe(true)
    }
  })

  it('counts traced events in examined', () => {
    const report = surfaceReport(LIVE_ONBOARDING, REDIRECTED)
    expect(report.examined.surface_traced).toBe(1)
    expect(renderMarkdown(report)).toContain('traced 1 webapp events')
  })

  it('proposes the label slug, not the alphabetically first name', () => {
    const after: Reach = {
      areas: [
        {
          key: '/dashboard/profile',
          label: 'Profile',
          names: new Set(['profile', 'my-profile']),
        },
      ],
      liveRoutes: new Set(['/dashboard/profile']),
      deadRoutes: new Set(),
      gapFiles: new Set(),
      dashboardWide: false,
      visited: new Set(),
    }
    const fix = relabelFix('Onboarding - Candidate Office Searched', after)
    expect(fix).toContain('surface: "profile"')
    expect(fix).toContain('display_name: "Profile - Candidate Office Searched"')
  })

  it('warns once and keeps every okr block when the surface pass crashes', () => {
    const base = buildSnapshot(tree({ [TASKFLOW]: CC, [MODAL]: CC }))
    const head = buildSnapshot(tree({ [MODAL]: CC }))
    const expected = evaluate(base, head, LEGS, '2026-10-01', new Map())
    // A route table that cannot be read is the surface pass failing, which must cost the
    // PR a warning and not its OKR blocks.
    const broken = {
      ...head,
      routeTexts: null as unknown as Map<string, string>,
    }
    const report = evaluate(base, broken, LEGS, '2026-10-01', new Map())
    expect(report.blocks.map((item) => item.rule)).toEqual(
      expected.blocks.map((item) => item.rule),
    )
    const failed = report.warns.filter(
      (item) => item.rule === 'surface_check_failed',
    )
    expect(failed).toHaveLength(1)
    expect(report.examined.surface_traced).toBe(0)
    expect(renderMarkdown(report)).toContain(
      `#### ${TITLES.surface_check_failed}`,
    )
  })

  it('lists area names that differ only in case once', () => {
    const reach: Reach = {
      areas: [
        { key: '/a', label: 'briefings', names: new Set(['briefings']) },
        { key: '/b', label: 'Briefings', names: new Set(['briefings']) },
      ],
      liveRoutes: new Set(),
      deadRoutes: new Set(),
      gapFiles: new Set(),
      dashboardWide: false,
      visited: new Set(),
    }
    expect(areasText(reach)).toBe('briefings')
  })
})

describe('report', () => {
  it('reports what it examined', () => {
    const base = buildSnapshot(
      tree({ [SEND]: 'trackEvent(EVENTS.Settings.Saved)' }),
    )
    const head = buildSnapshot(tree({ [SEND]: 'noop()' }))
    const report = evaluate(base, head, LEGS, '2026-10-01', new Map())
    expect(report.blocks.map((item) => item.rule)).toEqual(['dead_listing'])
    expect(report.examined.okr_legs).toBe(2)
    expect(report.examined.sem_copy_date).toBe('2026-10-01')
    expect(report.examined.events_compared).toBeGreaterThanOrEqual(3)
  })

  it('treats zero okr legs as a guard error, not a pass', () => {
    const snap = buildSnapshot(tree({}))
    expect(() => evaluate(snap, snap, {}, null, new Map())).toThrow(GuardError)
  })

  it('carries the marker, the fix and the examined counts', () => {
    const base = buildSnapshot(
      tree({ [SEND]: 'trackEvent(EVENTS.Settings.Saved)' }),
    )
    const head = buildSnapshot(tree({ [SEND]: 'noop()' }))
    const md = renderMarkdown(
      evaluate(base, head, LEGS, '2026-10-01', new Map()),
    )
    expect(md.startsWith('<!-- analytics-guard -->')).toBe(true)
    expect(md).toContain('Settings - Saved')
    expect(md).toContain('Delete its key')
    expect(md).toContain('Examined')
  })

  it('groups findings by rule and prints a shared fix once', () => {
    const report: Report = {
      blocks: [
        finding('dead_listing', 'block', 'A - One', 'gone', RETIRE_FIX),
        finding('dead_listing', 'block', 'B - Two', 'gone', RETIRE_FIX),
      ],
      warns: [],
      cleared: [],
      examined: {
        events_compared: 1,
        okr_legs: 1,
        files_scanned: 1,
        sem_copy_date: 'd',
        unmatched_path_legs: [],
        surface_traced: 0,
      },
    }
    const md = renderMarkdown(report)
    expect(md.split('Delete its key').length - 1).toBe(1)
    expect(md.split(TITLES.dead_listing!).length - 1).toBe(1)
    expect(md).toContain('`A - One`')
    expect(md).toContain('`B - Two`')
    expect(md.split('\n')).toContain('**Blocks merge**')
  })

  it('caps the markdown with a pointer to the job summary', () => {
    const many = Array.from({ length: 400 }, (_, index) =>
      finding(
        'okr_call_site_lost',
        'block',
        `E${index}`,
        'x'.repeat(200),
        `fix ${index} ${'y'.repeat(300)}`,
        ['m'],
      ),
    )
    const report: Report = {
      blocks: many,
      warns: [],
      cleared: [],
      examined: {
        events_compared: 1,
        okr_legs: 1,
        files_scanned: 1,
        sem_copy_date: 'd',
        unmatched_path_legs: [],
        surface_traced: 0,
      },
    }
    const full = renderMarkdown(report)
    const capped = renderMarkdown(report, COMMENT_LIMIT)
    expect(full.length).toBeGreaterThan(COMMENT_LIMIT)
    expect(capped.length).toBeLessThanOrEqual(COMMENT_LIMIT)
    expect(capped).toContain('job summary')
    expect(capped.startsWith('<!-- analytics-guard -->')).toBe(true)
  })

  it('caps and explains the footer the way the Python guard does', () => {
    const report: Report = {
      blocks: [finding('okr_call_site_lost', 'block', 'E', 'x', 'fix', ['m'])],
      warns: [],
      cleared: [],
      examined: {
        events_compared: 7,
        okr_legs: 2,
        files_scanned: 3,
        sem_copy_date: null,
        unmatched_path_legs: ['A@/b', 'C@/d'],
        surface_traced: 12,
        choice_judge: { status: 'failed: no key', candidates: 3 },
      },
    }
    const md = renderMarkdown(report)
    expect(md).toContain(
      '_Examined 7 events, 2 OKR legs, 3 files; traced 12 webapp events to their pages. ' +
        'OKR definitions as of None._',
    )
    expect(md).toContain(
      '_Choice check did not run (failed: no key); 3 choice-shaped files unchecked._',
    )
    expect(md).toContain(
      '_Path legs with no matching page (not guarded): A@/b, C@/d._',
    )

    const judged = renderMarkdown({
      ...report,
      examined: {
        ...report.examined,
        choice_judge: { status: 'ok', candidates: 3 },
      },
    })
    expect(judged).toContain('_Choice check judged 3 choice-shaped files._')
    const none = renderMarkdown({
      ...report,
      examined: {
        ...report.examined,
        choice_judge: { status: 'no-candidates', candidates: 0 },
      },
    })
    expect(none).not.toContain('Choice check')
  })

  it('reports unmatched path legs separately', () => {
    const none = buildSnapshot(tree({}))
    const bare = evaluate(none, none, LEGS, '2026-10-01', new Map())
    expect(bare.examined.unmatched_path_legs).toEqual(['Viewed@/dashboard'])
    expect(renderMarkdown(bare)).toContain(
      '_Path legs with no matching page (not guarded): Viewed@/dashboard._',
    )

    const withPage = buildSnapshot(
      tree({ [`${APPD}dashboard/page.tsx`]: 'export default function P() {}' }),
    )
    const matched = evaluate(withPage, withPage, LEGS, '2026-10-01', new Map())
    expect(matched.examined.unmatched_path_legs).toEqual([])
    expect(renderMarkdown(matched)).not.toContain('no matching page')
  })
})

describe('anchor loading', () => {
  const SEM_WIN =
    'packages/runbooks/scripts/python/instrumentation_data/sem/sem_analytics__users_win.yml'
  const SEM_TEXT =
    '# Refreshed from x on 2026-09-30 by sem_anchors.py refresh-vendored.\n' +
    'metrics:\n  - name: win_activated_users\n    config:\n      meta:\n' +
    '        anchored_on:\n          - event: "Voter Outreach - Campaign Completed"\n'

  it('reads okr legs from the base tree', () => {
    const [anchors, date] = loadBaseAnchors(dictTree({ [SEM_WIN]: SEM_TEXT }))
    expect(anchors.win_activated_users!.map((item) => item.event)).toEqual([
      'Voter Outreach - Campaign Completed',
    ])
    expect(date).toBe('2026-09-30')
  })

  it('falls back to disk when the base has no vendored copy', () => {
    const [anchors] = loadBaseAnchors(dictTree({}))
    expect(Object.keys(anchors).length).toBeGreaterThan(0)
  })
})

describe('cli', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, stdio: 'pipe' })

  const commit = (
    cwd: string,
    files: Record<string, string>,
    message: string,
  ) => {
    for (const [path, text] of Object.entries(files)) {
      const target = join(cwd, path)
      if (text === '') {
        unlinkSync(target)
        continue
      }
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, text)
    }
    git(cwd, 'add', '-A')
    git(
      cwd,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      message,
    )
    return git(cwd, 'rev-parse', 'HEAD').toString().trim()
  }

  const scratch = () => {
    const cwd = mkdtempSync(join(tmpdir(), 'analytics-governance-'))
    git(cwd, 'init', '-q')
    return cwd
  }

  const SEM_WIN =
    'packages/runbooks/scripts/python/instrumentation_data/sem/sem_analytics__users_win.yml'
  const SEM_TEXT =
    '# Refreshed from x on 2026-09-30 by sem_anchors.py refresh-vendored.\n' +
    'metrics:\n  - name: win_activated_users\n    config:\n      meta:\n' +
    '        anchored_on:\n          - event: "Voter Outreach - Campaign Completed"\n'
  const FILES: Record<string, string> = {
    [WEB_REGISTRY]: WEB_REG,
    [API_REGISTRY]: API_REG,
    [WATCHLIST]: WATCHLIST_YAML,
    [PROVENANCE]: 'event_type\n',
    [SEM_WIN]: SEM_TEXT,
  }

  it('exits 1 on a bad ref and never 2', async () => {
    const cwd = scratch()
    try {
      const out = join(cwd, 'g.json')
      expect(
        await main([
          'check',
          '--base',
          'not-a-ref-xyz',
          '--head',
          'HEAD',
          '--repo',
          cwd,
          '--json',
          out,
        ]),
      ).toBe(1)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('still blocks a PR that deletes the leg it breaks', async () => {
    const cwd = scratch()
    try {
      const base = commit(
        cwd,
        {
          ...FILES,
          [TASKFLOW]: 'trackEvent(EVENTS.Outreach.CampaignCompleted)',
          [MODAL]: 'trackEvent(EVENTS.Outreach.CampaignCompleted)',
        },
        'base',
      )
      const head = commit(
        cwd,
        {
          [TASKFLOW]: '',
          [SEM_WIN]: SEM_TEXT.replace(
            'Voter Outreach - Campaign Completed',
            'Something Else',
          ),
        },
        'head',
      )
      const out = join(cwd, 'g.json')
      const code = await main([
        'check',
        '--base',
        base,
        '--head',
        head,
        '--repo',
        cwd,
        '--json',
        out,
      ])
      const report = JSON.parse(String(execFileSync('cat', [out])))
      expect(code).toBe(2)
      expect(
        report.blocks.map((item: { rule: string }) => item.rule),
      ).toContain('okr_call_site_lost')
      expect(report.examined.sem_copy_date).toBe('2026-09-30')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('exits 1 when a registry does not parse', async () => {
    const cwd = scratch()
    try {
      const base = commit(cwd, FILES, 'base')
      const head = commit(
        cwd,
        {
          [WEB_REGISTRY]: 'export const EVENTS: Record<string, unknown> = {\n',
        },
        'head',
      )
      const out = join(cwd, 'g.json')
      expect(
        await main([
          'check',
          '--base',
          base,
          '--head',
          head,
          '--repo',
          cwd,
          '--json',
          out,
        ]),
      ).toBe(1)
      expect(JSON.parse(String(execFileSync('cat', [out]))).status).toBe(
        'error',
      )
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('blocks a changed event with no intent row and clears it with one', async () => {
    const cwd = scratch()
    try {
      const base = commit(
        cwd,
        { ...FILES, [SEND]: "trackEvent('Settings - Saved')" },
        'base',
      )
      const head = commit(
        cwd,
        { ...FILES, [SEND]: "trackEvent('Settings - Saved', { a: 1 })" },
        'head',
      )
      const out = join(cwd, 'g.json')
      expect(
        await main([
          'check',
          '--base',
          base,
          '--head',
          head,
          '--repo',
          cwd,
          '--json',
          out,
        ]),
      ).toBe(2)
      const report = JSON.parse(String(execFileSync('cat', [out])))
      const missing = report.blocks.filter(
        (item: { rule: string }) => item.rule === 'missing_intent',
      )
      expect(missing.map((item: { event: string }) => item.event)).toContain(
        'Settings - Saved',
      )
      expect(report.examined.changed_events).toContain('Settings - Saved')

      const row =
        '  - {event: "Settings - Saved", intent: changed, ' +
        'reason: "added a property to the same event", date: "2026-12-03"}\n'
      // The real watchlist leaves `intents:` bare so a row can be appended under it;
      // appending under `intents: []` is the YAML break the guard refuses.
      const head2 = commit(
        cwd,
        { [WATCHLIST]: `events: []\nbehaviors: []\nintents:\n${row}` },
        'intent',
      )
      const out2 = join(cwd, 'g2.json')
      expect(
        await main([
          'check',
          '--base',
          base,
          '--head',
          head2,
          '--repo',
          cwd,
          '--json',
          out2,
        ]),
      ).toBe(0)
      expect(
        JSON.parse(String(execFileSync('cat', [out2]))).blocks.filter(
          (item: { rule: string }) => item.rule === 'missing_intent',
        ),
      ).toEqual([])
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('does not ask twice for an event a dead listing already explains', async () => {
    const cwd = scratch()
    try {
      const base = commit(
        cwd,
        { ...FILES, [SEND]: "trackEvent('Settings - Saved')" },
        'base',
      )
      const head = commit(cwd, { ...FILES, [SEND]: 'noop()' }, 'head')
      const out = join(cwd, 'g.json')
      expect(
        await main([
          'check',
          '--base',
          base,
          '--head',
          head,
          '--repo',
          cwd,
          '--json',
          out,
        ]),
      ).toBe(2)
      const rules = JSON.parse(String(execFileSync('cat', [out]))).blocks.map(
        (item: { rule: string }) => item.rule,
      )
      expect(rules).toContain('dead_listing')
      expect(rules).not.toContain('missing_intent')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
