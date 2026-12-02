// The three published surfaces build from one set of shared partials (DATA-2580), and
// the product map is the explorer's page with its tree (DATA-2547, DATA-2835, DATA-2586).
// Each build is a bare-Node script, so these run them as subprocesses the way the
// republish routines do, then check the one thing sharing is for: the card that opens on
// every page is the same card.
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  check,
  checkAll,
  drawnSteps,
} from '../../packages/runbooks/surfaces/product-map/drift.mts'
import { productAreas } from '../../packages/runbooks/surfaces/product-map/build.mts'
import {
  LINKS,
  inline,
} from '../../packages/runbooks/surfaces/shared/partials.mts'
import {
  readJson,
  writeJson,
} from '../../packages/runbooks/surfaces/shared/pythonJson.mts'

const REPO = resolve(import.meta.dirname, '..', '..')
const SURFACES = join(REPO, 'packages/runbooks/surfaces')

const BUILDS = {
  console: {
    script: join(SURFACES, 'governance-console/build.mts'),
    out: join(SURFACES, 'governance-console/governance-console.html'),
  },
  map: {
    script: join(SURFACES, 'product-map/build.mts'),
    out: join(SURFACES, 'product-map/product-map.html'),
  },
  explorer: {
    script: join(SURFACES, 'event-explorer/build.mts'),
    out: join(SURFACES, 'event-explorer/analytics-event-explorer.html'),
  },
} as const

type Page = keyof typeof BUILDS

const PAGES = Object.keys(BUILDS) as Page[]

const CARD_SENTENCES = [
  'Display name · a label, changeable',
  'Event type · the identifier, fixed',
  'times in the last 30 days, most recently',
  'Feeds OKR metrics',
]

const text = (path: string) => readFileSync(path, 'utf8')

const built = {} as Record<Page, string>

beforeAll(() => {
  for (const page of PAGES) {
    const { script, out } = BUILDS[page]
    const run = execFileSync(process.execPath, [script], {
      cwd: resolve(script, '..'),
      encoding: 'utf8',
      stdio: 'pipe',
    })
    expect(run, `${page} build printed nothing`).toContain('wrote ')
    built[page] = text(out)
  }
}, 120_000)

const MAP_TS = join(
  REPO,
  'packages/gp-api/src/chats/general/product-knowledge/productMap.ts',
)

const tmpRoots: string[] = []

afterAll(() => {
  for (const root of tmpRoots) rmSync(root, { recursive: true, force: true })
})

const fakeRepo = (code: string): string => {
  const root = mkdtempSync(join(tmpdir(), 'surface-drift-'))
  tmpRoots.push(root)
  mkdirSync(join(root, 'packages/gp-webapp'), { recursive: true })
  writeFileSync(join(root, 'packages/gp-webapp/Flow.tsx'), code)
  return root
}

const mapStrings = (block: string): string[] =>
  [...block.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map((match) =>
    (match[1] ?? match[2]).replaceAll("\\'", "'"),
  )

const mapEventNames = (): Set<string> => {
  const js = text(join(SURFACES, 'product-map/map.js'))
  const names = new Set<string>()
  for (const block of js.matchAll(/\bevs:\s*\[(.*?)\]/gs))
    for (const name of mapStrings(block[1])) names.add(name)
  for (const block of js.matchAll(
    /\bshared:\s*\[((?:\s*\[[^\]]*\]\s*,?)*)\s*\]/gs,
  ))
    for (const pair of block[1].matchAll(/\[([^\]]*)\]/g))
      names.add(mapStrings(pair[1])[0])
  return names
}

// Named on the map, and newer than the committed explorer snapshot (2026-10-19). The next
// scheduled snapshot carries them; delete an entry once it does. Never add one to make
// this pass: a name missing from the snapshot is a step the map says is instrumented
// while the page has nothing to show for it.
const MAP_EVENTS_NEWER_THAN_SNAPSHOT = new Set<string>()

describe('the shared partials', () => {
  it.each(PAGES)('fills every placeholder on the %s page', (page) => {
    expect(built[page].match(/__[A-Z][A-Z_]+__/g) ?? []).toEqual([])
  })

  it.each(PAGES)('puts the shared card on the %s page', (page) => {
    for (const sentence of CARD_SENTENCES)
      expect(built[page]).toContain(sentence)
  })

  it('keeps the shared card in one file', () => {
    const card = text(join(SURFACES, 'shared/card.js'))
    for (const sentence of CARD_SENTENCES) expect(card).toContain(sentence)
  })

  it('links the pages to each other', () => {
    const explorer = LINKS['__EXPLORER_URL__']
    const map = LINKS['__MAP_URL__']
    const console = LINKS['__CONSOLE_URL__']
    expect(built.explorer).toContain(map)
    expect(built.explorer).toContain(console)
    expect(built.map).toContain(explorer)
    expect(built.map).toContain(console)
    expect(built.console).toContain(explorer)
    expect(built.console).toContain(map)
  })

  it('refuses an unfilled placeholder', () => {
    expect(() =>
      inline('<style>/* __THEME_CSS__ */</style> __NOT_A_PARTIAL__ __DATA__'),
    ).toThrow(/__NOT_A_PARTIAL__/)
  })

  it('refuses an unknown page part', () => {
    expect(() =>
      inline('<title>__PAGE_TITLE__</title>', { __NOT_A_PART__: 'x' }),
    ).toThrow(/__NOT_A_PART__/)
  })
})

describe('the product map', () => {
  it('is the explorer page with its tree', () => {
    for (const page of ['explorer', 'map'] as const) {
      expect(built[page]).toContain('id="q"')
      expect(built[page]).toContain('function narrow(list)')
    }
    expect(built.map).toContain('var ProductMap')
    expect(built.map).toContain('<title>Product map</title>')
    expect(built.explorer).not.toContain('var ProductMap')
    expect(built.explorer).toContain('<title>Analytics Events Explorer</title>')
  })

  it('draws only events the snapshot has', () => {
    const snapshot = JSON.parse(
      text(join(SURFACES, 'event-explorer/data/event-explorer.json')),
    ) as { events: { event_type: string }[] }
    const known = new Set(snapshot.events.map((event) => event.event_type))
    const names = mapEventNames()
    expect(names.size).toBeGreaterThan(50)
    const unknown = [...names].filter((name) => !known.has(name))
    expect(
      unknown.filter((name) => !MAP_EVENTS_NEWER_THAN_SNAPSHOT.has(name)),
    ).toEqual([])
  })

  it('reads every area in productMap', () => {
    const ts = text(MAP_TS)
    const areas = productAreas(ts)
    // Counted a second way, by the indented keys rather than the object split, so an
    // area the split drops cannot pass unnoticed.
    const declared = ts.match(/^    name: /gm)?.length ?? 0
    const aliases = ts.match(/^    aliasOf: /gm)?.length ?? 0
    expect(areas.length).toBe(declared - aliases)
    expect(
      areas.every((area) => area.name && area.path && area.modes.length),
    ).toBe(true)
    const serve = areas
      .filter((area) => area.modes.includes('serve'))
      .map((a) => a.name)
    expect(serve).toEqual(
      expect.arrayContaining([
        'Community Issues',
        'Briefing Assistant',
        'Chief of Staff',
      ]),
    )
  })

  it('fails the build on a productMap it cannot read', () => {
    expect(() =>
      productAreas('const WIN_AREAS: ProductArea[] = [\n]\n'),
    ).toThrow()
  })

  it('carries the app areas on the page', () => {
    expect(built.map).toContain('"product_areas"')
    expect(built.map).toContain('Briefing Assistant')
  })
})

// DATA-2586: the drift guard. A drawn flow whose code gains or loses a step is marked
// "changed since drawn" on the page. Drift never fails these tests (the person changing
// a flow is not the one keeping its drawing); a drawing with no sources entry does.
describe('the drift guard', () => {
  it('catches a step added in code and one removed', () => {
    const root = fakeRepo("type StepId = 'purpose' | 'who' | 'review'\n")
    const spec = {
      files: ['packages/gp-webapp/Flow.tsx'],
      lists: [
        {
          file: 'packages/gp-webapp/Flow.tsx',
          from: 'type StepId =',
          to: '\n',
        },
      ],
    }
    const drawn = ['purpose', 'who', 'schedule']
    const result = check(root, 'Flow', spec, drawn)
    expect(result.changed).toBe(true)
    expect(result.added).toEqual(['review'])
    expect(result.removed).toEqual(['schedule'])
    expect(
      check(root, 'Flow', spec, ['purpose', 'who', 'review']).changed,
    ).toBe(false)
    // An exclusion with a reason is not drift, and an alias draws two code steps as one.
    expect(
      check(root, 'Flow', { ...spec, not_drawn: { review: 'why' } }, [
        'purpose',
        'who',
      ]).changed,
    ).toBe(false)
    expect(
      check(
        root,
        'Flow',
        { ...spec, aliases: { 'who + review': ['who', 'review'] } },
        ['purpose', 'who + review'],
      ).changed,
    ).toBe(false)
  })

  it('matches whole tokens only in the weaker check', () => {
    const root = fakeRepo('router.push(`/${id}/expand-payment-success`)\n')
    const result = check(
      root,
      'Flow',
      { files: ['packages/gp-webapp/Flow.tsx'] },
      ['expand-payment', 'expand-payment-success'],
    )
    expect(result.level).toBe('ids')
    expect(result.removed).toEqual(['expand-payment'])
  })

  it('marks a flow whose file or marker is gone, and never raises', () => {
    const root = fakeRepo('nothing here\n')
    const result = check(
      root,
      'Flow',
      {
        files: ['packages/gp-webapp/Flow.tsx', 'packages/gp-webapp/Gone.tsx'],
        lists: [
          {
            file: 'packages/gp-webapp/Flow.tsx',
            from: 'type StepId =',
            to: '\n',
          },
        ],
      },
      ['purpose'],
    )
    expect(result.changed).toBe(true)
    expect(result.missing_files).toEqual(['packages/gp-webapp/Gone.tsx'])
    expect(result.unreadable.length).toBeGreaterThan(0)
    expect(result.added).toEqual([])
    expect(result.removed).toEqual([])
  })

  it('checks every drawn surface against a sources entry', () => {
    const js = text(join(SURFACES, 'product-map/map.js'))
    const sources = JSON.parse(
      text(join(SURFACES, 'product-map/sources.json')),
    ) as Record<string, unknown>
    const drawn = drawnSteps(js)
    // Counted a second way: the surface constants the TREE places under its areas.
    const placed = new Set<string>()
    for (const block of js.matchAll(/surfaces: \[([^\]]*)\]/g))
      for (const name of block[1].matchAll(/\b[A-Z][A-Z_]+\b/g))
        placed.add(name[0])
    expect(Object.keys(drawn).length).toBe(placed.size)
    const results = checkAll(REPO, sources, js)
    expect(Object.keys(results).sort()).toEqual(Object.keys(drawn).sort())
    expect(Object.keys(drawn).sort()).toEqual(Object.keys(sources).sort())
    expect(results['Serve onboarding'].level).toBe('list')
    // Without its entry a drawing still builds, as unchecked, so the republish routine
    // keeps publishing; the set comparison above is what fails.
    const { 'Social wizard': _dropped, ...partial } = sources
    const unchecked = checkAll(REPO, partial, js)
    expect(unchecked['Social wizard'].level).toBe('none')
    expect(unchecked['Social wizard'].changed).toBe(false)
  })

  it('carries the explorer snapshot as the same document the file holds', () => {
    const snapshot =
      /<script id="snapshot" type="application\/json">([\s\S]*?)<\/script>/.exec(
        built.explorer,
      )?.[1]
    const source = text(
      join(SURFACES, 'event-explorer/data/event-explorer.json'),
    )
    expect(JSON.parse(snapshot as string)).toEqual(JSON.parse(source))
  })

  it('embeds the snapshot compactly, with no </ to close the block early', () => {
    const snapshot =
      /<script id="snapshot" type="application\/json">([\s\S]*?)<\/script>/.exec(
        built.explorer,
      )?.[1] as string
    expect(snapshot).not.toContain('</')
    expect(snapshot).toBe(
      '\n  ' +
        writeJson(
          readJson(
            text(join(SURFACES, 'event-explorer/data/event-explorer.json')),
          ),
        ) +
        '\n',
    )
  })

  it('carries the drift result on the map page', () => {
    const snapshot =
      /<script id="snapshot" type="application\/json">([\s\S]*?)<\/script>/.exec(
        built.map,
      )?.[1]
    expect(snapshot).toBeTruthy()
    const doc = JSON.parse(snapshot as string) as {
      map_drift: Record<string, { level: string }>
    }
    expect(Object.keys(doc.map_drift).length).toBe(20)
    expect(doc.map_drift['Serve onboarding'].level).toBe('list')
    expect(built.map).toContain('Changed since drawn')
  })
})
