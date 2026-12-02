import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  APP as WEB_APP,
  ReachIndex,
  PRODUCT_MAP,
  WIDE_LAYOUT_ROUTES,
  EXCLUDED_ROUTE_PREFIXES,
  isBareRedirect,
  routeKind,
  routeOf,
  slug,
  type Area,
  type Reach,
} from './event-reach'
import { extractRefs, type FileRefs } from './guard-refs'
import {
  applyIntents,
  applyRelabels,
  finding,
  intentProblems,
  intentRows,
  rowKey,
  loadWatchlist,
  movedProblems,
  serializeReport,
  surfacePaths,
  type Examined,
  type Finding,
  type Report as LedgerReport,
  type Row,
  type Watchlist,
} from './ledger'
import {
  loadVendoredAnchors,
  parseVendoredTexts,
  VENDORED_DIR,
  VENDORED_NAMES,
} from './sem-anchors'
import { parseEventsMap } from './amplitude-event-provenance-backfill'
import { runChoiceJudge } from './choice-judge'
import { diffAnalyticsEvents } from '../analytics-event-diff'

// The detector lives at scripts/analytics-event-diff.ts and is owned by its own lane, so
// its change shape is read off the function rather than re-declared here.
type Change = ReturnType<typeof diffAnalyticsEvents>[number]

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolvePath(HERE, '..', '..')
export const WEB_REGISTRY = 'packages/gp-webapp/helpers/analyticsHelper.ts'
export const API_REGISTRY =
  'packages/gp-api/src/vendors/segment/segment.types.ts'
export const WATCHLIST =
  'packages/runbooks/scripts/python/monitored_events.yaml'
export const PROVENANCE =
  'packages/runbooks/scripts/python/instrumentation_data/amplitude_event_provenance.csv'
export const SEM_DIR =
  'packages/runbooks/scripts/python/instrumentation_data/sem'
export { PRODUCT_MAP }
// GitHub rejects an issue comment over 65,536 characters; leave room for the shadow-mode
// rewrite and the truncation note.
export const COMMENT_LIMIT = 60_000
export const SCAN_ROOTS = [
  'packages/gp-webapp/',
  'packages/gp-api/',
  'packages/gp-admin/',
]
export const SOURCE_SUFFIXES = ['.ts', '.tsx', '.js', '.jsx']
// Same exclusions as the provenance walk and the anchor locator, so the guard and the
// weekly monitor agree on what a call site is.
const TEST_DIRS = new Set([
  'node_modules',
  '.next',
  '__tests__',
  '__mocks__',
  'tests',
  'e2e',
])
const TEST_SUFFIXES = [
  '.test.ts',
  '.test.tsx',
  '.spec.ts',
  '.spec.tsx',
  '.test.js',
  '.test.jsx',
]
const TEST_PREFIXES = ['test-', 'test_']
const ROUTE_FILE_STEMS = new Set([
  'page',
  'layout',
  'template',
  'default',
  'error',
  'loading',
  'not-found',
  'route',
  'global-error',
])
export const E2E_DIR = 'packages/gp-webapp/e2e-tests/'
// Specs name events as literals: e2e-tests cannot import the app's EVENTS registry.
const EXPECT_EVENT = /\bexpectEvent\(\s*(['"`])([^'"`]+)\1/g

export class GuardError extends Error {}

export type Tree = {
  paths: () => Set<string>
  readMany: (paths: Iterable<string>) => Map<string, string>
  /** What `analytics-event-diff.ts` diffs. A fixture tree names a revision pair some
   * other caller set up; only a git tree knows its own. */
  ref: string
  cwd: string
}

export const dictTree = (
  files: Record<string, string>,
  ref = '',
  cwd = REPO_ROOT,
): Tree => {
  const known = new Map(Object.entries(files))
  return {
    ref,
    cwd,
    paths: () => new Set(known.keys()),
    readMany: (wanted) => {
      const out = new Map<string, string>()
      for (const path of wanted) {
        const text = known.get(path)
        if (text !== undefined) out.set(path, text)
      }
      return out
    },
  }
}

const git = (repo: string, args: string[], input?: string) =>
  execFileSync('git', ['-C', repo, ...args], {
    input,
    maxBuffer: 512 * 1024 * 1024,
  })

export class GitTree implements Tree {
  private readonly repo: string
  readonly ref: string
  private readonly known: Set<string>

  get cwd() {
    return this.repo
  }

  constructor(repo: string, ref: string) {
    this.repo = repo
    this.ref = ref
    this.known = new Set(
      git(repo, ['ls-tree', '-r', '--name-only', ref])
        .toString()
        .split('\n')
        .filter(Boolean),
    )
  }

  paths() {
    return this.known
  }

  readMany(wanted: Iterable<string>) {
    const list = [...wanted].filter((path) => this.known.has(path))
    const out = new Map<string, string>()
    if (!list.length) return out
    const raw = git(
      this.repo,
      ['cat-file', '--batch'],
      list.map((path) => `${this.ref}:${path}\n`).join(''),
    )
    let pos = 0
    for (const path of list) {
      const end = raw.indexOf(0x0a, pos)
      if (end < 0) break
      const header = raw.subarray(pos, end).toString()
      pos = end + 1
      if (header.endsWith(' missing')) continue
      const size = Number(header.split(' ')[2])
      out.set(path, raw.subarray(pos, pos + size).toString('utf8'))
      pos += size + 1
    }
    return out
  }
}

export class WorkTree implements Tree {
  private readonly root: string
  private readonly known: Set<string>

  readonly ref = 'HEAD'
  readonly cwd: string

  constructor(root: string) {
    this.root = root
    this.cwd = root
    const listed = git(root, [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
    ])
      .toString()
      .split('\n')
      .filter(Boolean)
    this.known = new Set(listed.filter((path) => existsSync(join(root, path))))
  }

  paths() {
    return this.known
  }

  readMany(wanted: Iterable<string>) {
    const out = new Map<string, string>()
    for (const path of wanted) {
      if (!this.known.has(path)) continue
      out.set(path, readFileSync(join(this.root, path), 'utf8'))
    }
    return out
  }
}

const inScope = (path: string) =>
  SCAN_ROOTS.some((root) => path.startsWith(root)) &&
  SOURCE_SUFFIXES.some((suffix) => path.endsWith(suffix))

const isTest = (path: string) => {
  const name = path.split('/').at(-1)!
  return (
    path.split('/').some((part) => TEST_DIRS.has(part)) ||
    TEST_SUFFIXES.some((suffix) => name.endsWith(suffix)) ||
    TEST_PREFIXES.some((prefix) => name.startsWith(prefix))
  )
}

const scopeOf = (path: string) =>
  path.startsWith('packages/gp-api/') ? 'api' : 'web'

const isRouteFile = (path: string) =>
  path.startsWith(WEB_APP) &&
  ROUTE_FILE_STEMS.has(
    path
      .split('/')
      .at(-1)!
      .replace(/\.[^.]*$/, ''),
  )

export const pageRoute = (path: string): string | null => {
  if (
    !path.startsWith(WEB_APP) ||
    path
      .split('/')
      .at(-1)!
      .replace(/\.[^.]*$/, '') !== 'page'
  )
    return null
  const segs = path
    .slice(WEB_APP.length)
    .split('/')
    .slice(0, -1)
    .filter((part) => !/^\(.*\)$/.test(part))
  return '/' + segs.join('/')
}

/** Event names in segment.types.ts under a DO NOT MODIFY comment, at leaf or group. */
export const hubspotProtected = (text: string) => {
  const out = new Set<string>()
  let pending = false
  let depth = 0
  let groupDepth: number | null = null
  for (const line of text.split('\n')) {
    const st = line.trim()
    if (st.startsWith('//') || st.startsWith('*') || st.startsWith('/*')) {
      pending = pending || st.includes('DO NOT MODIFY')
      continue
    }
    if (/^[A-Za-z0-9_]+\s*:\s*\{/.test(st)) {
      depth += 1
      if (pending && groupDepth === null) groupDepth = depth
      pending = false
      continue
    }
    if (st.startsWith('}')) {
      if (groupDepth !== null && depth === groupDepth) groupDepth = null
      depth -= 1
      continue
    }
    const leaf = /'([^']+)'/.exec(st)
    if (leaf && (pending || groupDepth !== null)) out.add(leaf[1])
    if (leaf) pending = false
  }
  return out
}

const RESOLVE_SUFFIXES = [
  '',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
]

export const resolve = (
  importer: string,
  spec: string,
  paths: Set<string>,
): string | null => {
  const root = importer.split('/').slice(0, 2).join('/')
  let candidates: string[]
  if (spec.startsWith('.')) {
    candidates = [normalizePath(joinPosix(dirnamePosix(importer), spec))]
  } else if (spec.startsWith('@/')) {
    candidates = [`${root}/src/${spec.slice(2)}`, `${root}/${spec.slice(2)}`]
  } else if (spec.startsWith('@shared/')) {
    candidates = [
      `packages/gp-webapp/app/shared/${spec.slice('@shared/'.length)}`,
    ]
  } else {
    candidates = [`${root}/${spec}`, `${root}/src/${spec}`]
  }
  for (const candidate of candidates) {
    for (const suffix of RESOLVE_SUFFIXES) {
      if (paths.has(candidate + suffix)) return candidate + suffix
    }
  }
  return null
}

const joinPosix = (base: string, rest: string) =>
  base ? `${base}/${rest}` : rest

const dirnamePosix = (path: string) => path.split('/').slice(0, -1).join('/')

const normalizePath = (path: string) => {
  const absolute = path.startsWith('/')
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length && parts.at(-1) !== '..') parts.pop()
      else if (!absolute) parts.push('..')
      continue
    }
    parts.push(part)
  }
  const joined = parts.join('/')
  return absolute ? '/' + joined : joined || '.'
}

export type Registries = { web: Map<string, string>; api: Map<string, string> }

export type Snapshot = {
  ref: string
  cwd: string
  files: Map<string, FileRefs>
  allPaths: Set<string>
  registries: Registries
  hubspot: Set<string>
  watchlist: Watchlist
  provenanceEvents: Set<string>
  provenanceProducts: Map<string, string>
  pageRoutes: Set<string>
  watchlistError: string | null
  routeTexts: Map<string, string>
  productMap: string
  assertedEvents: Set<string>
  registered: () => Set<string>
  hasKey: (name: string) => boolean
  filesFor: (name: string) => Map<string, number>
  count: (name: string) => number
  importers: (target: string) => string[]
}

const parseCsv = (text: string): Row[] => {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else quoted = false
      } else field += char
      continue
    }
    if (char === '"') quoted = true
    else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (char !== '\r') field += char
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  const [header, ...body] = rows
  if (!header) return []
  return body
    .filter((values) => values.length > 1 || values[0])
    .map((values) => {
      const record: Row = {}
      header.forEach((key, index) => {
        record[key] = values[index]
      })
      return record
    })
}

export const buildSnapshot = (tree: Tree): Snapshot => {
  const paths = tree.paths()
  const scan = [...paths]
    .filter(
      (path) =>
        inScope(path) &&
        !isTest(path) &&
        path !== WEB_REGISTRY &&
        path !== API_REGISTRY,
    )
    .sort()
  const specs = [...paths]
    .filter((path) => path.startsWith(E2E_DIR) && path.endsWith('.ts'))
    .sort()
  const texts = tree.readMany([
    ...scan,
    ...specs,
    WEB_REGISTRY,
    API_REGISTRY,
    WATCHLIST,
    PROVENANCE,
    PRODUCT_MAP,
  ])
  const apiText = texts.get(API_REGISTRY) ?? ''
  const provenanceRows = parseCsv(texts.get(PROVENANCE) ?? '').filter(
    (row) => row.event_type,
  )
  const registries: Registries = { web: new Map(), api: new Map() }
  for (const [scope, registry] of [
    ['web', WEB_REGISTRY],
    ['api', API_REGISTRY],
  ] as const) {
    registries[scope] = parseEventsMap(texts.get(registry) ?? '')
    // Zero events from a registry that exists is the parser failing to read it, and
    // would report every call site as unregistered.
    if (texts.has(registry) && !registries[scope].size) {
      throw new GuardError(
        `${registry} exists but no events parsed from it; refusing to compare`,
      )
    }
  }
  const loaded = loadWatchlist(texts.get(WATCHLIST) ?? '')

  const files = new Map<string, FileRefs>()
  for (const path of scan) {
    const text = texts.get(path)
    if (text !== undefined) files.set(path, extractRefs(text))
  }
  const byLiteral = new Map<string, Map<string, number>>()
  const byKey = new Map<string, Map<string, number>>()
  for (const [path, refs] of files) {
    for (const [value, count] of refs.literals) {
      const at = byLiteral.get(value) ?? new Map()
      at.set(path, count)
      byLiteral.set(value, at)
    }
    for (const [key, count] of refs.keyPaths) {
      if (!count) continue
      const grouped = `${scopeOf(path)}\u0000${key}`
      const at = byKey.get(grouped) ?? new Map()
      at.set(path, count)
      byKey.set(grouped, at)
    }
  }

  const pageRoutes = new Set<string>()
  const routeTexts = new Map<string, string>()
  for (const path of paths) {
    const route = pageRoute(path)
    if (route) pageRoutes.add(route)
    const text = files.get(path)
    if (text && routeKind(path)) routeTexts.set(path, texts.get(path) ?? '')
  }

  const registriesOf = () => registries
  const registered = () =>
    new Set([...registriesOf().web.keys(), ...registriesOf().api.keys()])
  const hasKey = (name: string) =>
    registriesOf().web.has(name) || registriesOf().api.has(name)

  const filesFor = (name: string) => {
    const merged = new Map(byLiteral.get(name) ?? [])
    for (const scope of ['web', 'api'] as const) {
      const key = registriesOf()[scope].get(name)
      if (key === undefined) continue
      for (const [path, count] of byKey.get(`${scope}\u0000${key}`) ?? []) {
        merged.set(path, (merged.get(path) ?? 0) + count)
      }
    }
    return new Map([...merged].filter(([, count]) => count > 0))
  }

  const importers = (target: string) => {
    const stem = target
      .split('/')
      .at(-1)!
      .replace(/\.[^.]*$/, '')
    const parent = target.split('/').slice(-2)[0]
    const out: string[] = []
    for (const [path, refs] of files) {
      if (path === target) continue
      for (const spec of refs.imports) {
        const last = spec.replace(/\/+$/, '').split('/').at(-1)
        if (last !== stem && !(stem === 'index' && last === parent)) continue
        if (resolve(path, spec, paths) === target) {
          out.push(path)
          break
        }
      }
    }
    return out
  }

  return {
    ref: tree.ref,
    cwd: tree.cwd,
    files,
    allPaths: paths,
    registries,
    hubspot: hubspotProtected(apiText),
    watchlist: loaded.watchlist,
    provenanceEvents: new Set(
      provenanceRows.map((row) => String(row.event_type)),
    ),
    provenanceProducts: new Map(
      provenanceRows.map((row) => [
        String(row.event_type),
        (row.product === undefined ? '' : String(row.product)).trim(),
      ]),
    ),
    pageRoutes,
    watchlistError: loaded.error,
    routeTexts,
    productMap: texts.get(PRODUCT_MAP) ?? '',
    assertedEvents: new Set(
      specs.flatMap((path) =>
        [...(texts.get(path) ?? '').matchAll(EXPECT_EVENT)].map(
          (match) => match[2],
        ),
      ),
    ),
    registered,
    hasKey,
    filesFor,
    count: (name: string) =>
      [...filesFor(name).values()].reduce((total, value) => total + value, 0),
    importers,
  }
}

export const RETIRE_FIX =
  'Delete its key from the EVENTS registry in this PR, then follow the ' +
  "instrument-analytics-event skill's 'When a change removes an event' steps " +
  '(provenance upsert --direction retire, event-metadata RETIRE). If the event still ' +
  'fires in a way the guard cannot see, add ' +
  '`- {event: "<name>", intent: not_a_change, reason: "<why>", date: "YYYY-MM-DD"}` ' +
  'to intents: instead; triage reviews it as a guard bug.'

export const deadListings = (base: Snapshot, head: Snapshot): Finding[] => {
  const out: Finding[] = []
  for (const name of [...head.registered()].sort()) {
    if (base.count(name) >= 1 && head.count(name) === 0) {
      let detail =
        'Its last call site was removed, but its registry key is still there.'
      if (head.hubspot.has(name)) {
        detail +=
          ' HubSpot workflows use this event; check them before merging.'
      }
      out.push(finding('dead_listing', 'block', name, detail, RETIRE_FIX))
    }
  }
  return out
}

export const hubspotWarnings = (base: Snapshot, head: Snapshot): Finding[] =>
  [...base.hubspot]
    .sort()
    .filter((name) => !head.hasKey(name))
    .map((name) =>
      finding(
        'hubspot_event_removed',
        'warn',
        name,
        'This backend event is used by HubSpot workflows and was removed from the registry.',
        'Check the HubSpot workflow that triggers on it (see segment.types.ts) before merging.',
      ),
    )

export type AnchorLeg = {
  event: string
  path?: string | null
  watched: boolean
}

/** Event legs are guarded by call site; path legs by the page that serves the path. A
 * path leg like `Viewed` on `/dashboard` is a generic page event, so counting its name
 * across the codebase would measure nothing. */
export const watchedLegs = (anchors: Record<string, readonly AnchorLeg[]>) => {
  const events = new Map<string, Set<string>>()
  const paths = new Map<string, Set<string>>()
  for (const [metric, legs] of Object.entries(anchors)) {
    for (const leg of legs) {
      if (!leg.watched) continue
      if (leg.path) {
        const key = JSON.stringify([leg.event, leg.path])
        const metrics = paths.get(key) ?? new Set()
        metrics.add(metric)
        paths.set(key, metrics)
      } else {
        const metrics = events.get(leg.event) ?? new Set()
        metrics.add(metric)
        events.set(leg.event, metrics)
      }
    }
  }
  const sorted = (values: Set<string>) => [...values].sort()
  return {
    events: new Map(
      [...events].map(([event, metrics]) => [event, sorted(metrics)]),
    ),
    paths: new Map(
      [...paths].map(([key, metrics]) => [
        JSON.parse(key) as [string, string],
        sorted(metrics),
      ]),
    ),
  }
}

export const CHOOSE_INTENT =
  '<relocated|not_a_change|successor|retire_activity>'

/** Suggests retire_activity only when nothing sends the event any more. While it still
 * fires elsewhere the right kind is a judgment, so the row carries a placeholder that
 * validation refuses until someone picks one. When another file gained a call site, the
 * likeliest story is a refactor, so the one-line moved row is offered first. */
export const intentFix = (
  event: string,
  metrics: readonly string[],
  headCount: number,
  gained: readonly string[] = [],
) => {
  const kind = headCount === 0 ? 'retire_activity' : CHOOSE_INTENT
  // A changed event that feeds no metric still needs a row; one without `metric:` is the
  // only shape validation accepts there, so the fix cannot offer the per-metric template.
  const row = (metric: string | null) =>
    metric === null
      ? `  - {event: "${event}", intent: ${kind}, reason: "<why>", date: "YYYY-MM-DD"}`
      : `  - {metric: ${metric}, event: "${event}", intent: ${kind}, reason: "<why>", date: "YYYY-MM-DD"}`
  const rows = (metrics.length ? metrics : [null]).map(row).join('\n')
  let lead: string
  if (gained.length) {
    const to =
      gained.length === 1 ? gained[0] : '<one of: ' + gained.join(', ') + '>'
    lead =
      'Moved the call into another file (a hook, a shared component) and it still fires ' +
      'the same way? Add this one line to the intents: block of packages/runbooks/scripts/' +
      `python/monitored_events.yaml:\n\`\`\`yaml\n  - {event: "${event}", intent: moved, ` +
      `to: "${to}", reason: "<why>", date: "YYYY-MM-DD"}\n\`\`\`\n` +
      'Otherwise, say what is happening to the activity with one line per metric:\n'
  } else if (metrics.length) {
    lead =
      'This event counts toward an OKR, so say what is happening to the activity. Add one ' +
      'line per metric to the intents: block of packages/runbooks/scripts/python/' +
      'monitored_events.yaml:\n'
  } else {
    lead =
      'Say what is happening to this event. Add this row to the intents: block of ' +
      'packages/runbooks/scripts/python/monitored_events.yaml:\n'
  }
  return (
    `${lead}\`\`\`yaml\n${rows}\n\`\`\`\n` +
    'intent is one of: retire_activity (stop counting it), successor (add successor: ' +
    '"<event>"), relocated (the page moved; add route: "/path"), not_a_change (the guard ' +
    'is wrong; say why). If you removed it by mistake, restoring it clears this.'
  )
}

export const okrFindings = (
  base: Snapshot,
  head: Snapshot,
  eventLegs: Map<string, string[]>,
  pathLegs: Map<[string, string], string[]>,
  renames: Map<string, string>,
): Finding[] => {
  const out: Finding[] = []
  for (const [event, metrics] of [...eventLegs].sort()) {
    const before = base.filesFor(event)
    const after = head.filesFor(event)
    const fix = intentFix(event, metrics, head.count(event))
    const lostFix = intentFix(
      event,
      metrics,
      head.count(event),
      gainedFiles(before, after, renames),
    )
    for (const [path, count] of [...before].sort()) {
      const next = renames.get(path) ?? path
      const now = after.get(next) ?? 0
      if (now < count) {
        out.push(
          finding(
            'okr_call_site_lost',
            'block',
            event,
            `${path} had ${count} call site(s) of this OKR event and now has ${now}.`,
            lostFix,
            metrics,
          ),
        )
      } else if (
        !isRouteFile(path) &&
        head.files.has(next) &&
        base.importers(path).length &&
        !head.importers(next).length
      ) {
        const moved = next !== path ? ` (renamed from ${path})` : ''
        out.push(
          finding(
            'okr_file_unused',
            'block',
            event,
            `${next}${moved} still sends this OKR event, but nothing imports it any more, ` +
              'so it never runs.',
            fix,
            metrics,
          ),
        )
      }
    }
  }
  const pathEntries = [...pathLegs.keys()].sort(([ae, ap], [be, bp]) =>
    ae === be ? (ap < bp ? -1 : 1) : ae < be ? -1 : 1,
  )
  for (const key of pathEntries) {
    const [event, route] = key
    const metrics = pathLegs.get(key)!
    if (base.pageRoutes.has(route) && !head.pageRoutes.has(route)) {
      out.push(
        finding(
          'okr_page_removed',
          'block',
          event,
          `The page for ${route} was removed or moved; this OKR counts '${event}' on that path.`,
          intentFix(event, metrics, head.count(event)),
          metrics,
        ),
      )
    }
  }
  return out
}

const gainedFiles = (
  before: Map<string, number>,
  after: Map<string, number>,
  renames: Map<string, string>,
) => {
  const was = new Map<string, number>()
  for (const [path, count] of before) {
    const from = renames.get(path) ?? path
    was.set(from, (was.get(from) ?? 0) + count)
  }
  return [...after]
    .filter(([path, count]) => count > (was.get(path) ?? 0))
    .map(([path]) => path)
    .sort()
}

const dirPrefixes = (paths: Iterable<string>) => {
  const out = new Set<string>()
  for (const path of paths) {
    let prefix = ''
    for (const part of path.split('/').slice(0, -1)) {
      prefix = prefix ? `${prefix}/${part}` : part
      out.add(prefix)
    }
  }
  return out
}

/** A surface path from monitored_events.yaml may name a directory (e.g. a whole feature
 * folder), not just one file, so presence is file-or-directory-prefix. */
const present = (path: string, paths: Set<string>, dirs: Set<string>) =>
  paths.has(path) || dirs.has(path)

export const staleSurfacePaths = (
  base: Snapshot,
  head: Snapshot,
): Finding[] => {
  const baseDirs = dirPrefixes(base.allPaths)
  const headDirs = dirPrefixes(head.allPaths)
  return surfacePaths(head)
    .filter(
      ([, , path]) =>
        present(path, base.allPaths, baseDirs) &&
        !present(path, head.allPaths, headDirs),
    )
    .map(([id, label, path]) =>
      finding(
        'stale_surface_path',
        'block',
        id,
        `monitored_events.yaml behavior ${id}, surface '${label}', points at ${path}, ` +
          'and this change removed it.',
        "Move the surface's path: to where the code lives now, or delete the surface " +
          'entry if the feature is gone.',
      ),
    )
}

/** A watchlist this change breaks blocks: it is how intent rows and surfaces reach the
 * guard, so a broken one would silently disable both. One already broken on main is not
 * this PR's doing. */
export const watchlistFindings = (
  base: Snapshot,
  head: Snapshot,
): Finding[] => {
  if (!head.watchlistError) return []
  const level = base.watchlistError ? 'warn' : 'block'
  return [
    finding(
      'watchlist_unparseable',
      level,
      'monitored_events.yaml',
      `monitored_events.yaml no longer parses: ${head.watchlistError}`,
      'Fix the YAML. A row added under intents: must sit on its own line as ' +
        '`  - {...}`, and the block must not still read `intents: []`.',
    ),
  ]
}

export const areasText = (reach: Reach) => {
  const names = new Map<string, string>()
  for (const area of reach.areas) {
    const key = slug(area.label)
    if (!names.has(key)) names.set(key, area.label)
  }
  return [...names.values()].join(', ') || 'nowhere live'
}

export const areaNames = (reach: Reach) =>
  new Set(reach.areas.map((area) => slug(area.label)))

export const relabelFix = (event: string, after: Reach) => {
  const target =
    after.areas.length === 1 ? slug(after.areas[0]!.label) : '<area-slug>'
  const label = after.areas.length === 1 ? after.areas[0]!.label : '<Area>'
  const rest = event.includes(' - ')
    ? event.split(' - ').slice(1).join(' - ')
    : event
  return (
    'Relabel, do not rename: the raw event name stays, so charts and OKR legs keep ' +
    'working. Add a row to relabels: in packages/runbooks/scripts/python/' +
    `monitored_events.yaml:\n\`\`\`yaml\n  - {event: "${event}", surface: "${target}", ` +
    `display_name: "${label} - ${rest}", reason: "<why>", date: "YYYY-MM-DD"}\n\`\`\`\n` +
    'The surface is the nav label, or the page title for a page not in the nav, in ' +
    'lower-kebab. Triage writes it to Amplitude Govern after merge. This warning never ' +
    'blocks.'
  )
}

/** Warn when a change stops an event firing from an area it fired from, or brings a dead
 * one back somewhere new. `revived` also fires when the base side had only a gap (no live
 * area), since that reads the same as dead. A change that leaves an event with no live
 * page is not warned here. A component mounted on one more page does not warn: the label
 * may still be right, and the weekly detector reads labels, which this cannot. */
export const surfaceFindings = (
  base: Snapshot,
  head: Snapshot,
  baseIdx: ReachIndex,
  headIdx: ReachIndex,
): Finding[] => {
  const flows = new Set(
    (Array.isArray(head.watchlist.flow_prefixes)
      ? (head.watchlist.flow_prefixes as unknown[])
      : []
    ).map(String),
  )
  const out: Finding[] = []
  const names = [...base.registries.web.keys()]
    .filter((name) => head.registries.web.has(name))
    .sort()
  for (const name of names) {
    if (name.includes(' - ') && flows.has(name.split(' - ')[0]!.trim()))
      continue
    const before = baseIdx.reach(name)
    const after = headIdx.reach(name)
    if (!before || !after || !after.areas.length) continue
    if (before.dashboardWide && after.dashboardWide) continue
    // By name, not route: a page that moves (/dashboard/profile to /profile) under the
    // same area name leaves the label right, and a relabel row would change nothing.
    const beforeNames = areaNames(before)
    const afterNames = areaNames(after)
    const dropped = [...beforeNames].filter((key) => !afterNames.has(key))
    const revived = !before.areas.length
    if (dropped.length || revived) {
      out.push(
        finding(
          'surface_moved',
          'warn',
          name,
          `It fired from ${areasText(before)}; after this change it fires only from ` +
            `${areasText(after)}.`,
          relabelFix(name, after),
        ),
      )
    }
  }
  return out
}

const GROUPED_TITLES: Record<string, string> = {
  okr_call_site_lost: 'OKR activity lost a call site',
  okr_file_unused: 'OKR call site no longer runs',
  okr_page_removed: 'OKR page removed',
  dead_listing: 'Event removed but still listed',
  stale_surface_path: 'Registry points at a deleted file',
  watchlist_unparseable: 'monitored_events.yaml does not parse',
  invalid_intent: 'Intent row is not valid',
  intent_unused: 'Intent row clears nothing',
  hubspot_event_removed: 'HubSpot event removed',
  naming: 'Event name',
  no_product_label: 'No product label',
  surface_moved: 'Event now fires from a different place',
  invalid_relabel: 'Relabel row is not valid',
  surface_check_failed: 'Surface check did not run',
  page_without_event: 'New page fires no frontend event',
  no_event_assertion: 'New event no E2E spec asserts',
  missing_intent: 'New event changed with no intent',
  event_diff_failed: 'Changed-event check did not run',
  choice_not_recorded: 'New choice not recorded on an event',
}

export const TITLES = GROUPED_TITLES

/** One heading per rule, and each distinct fix printed once under the events it fixes:
 * twenty dead listings share one fix, and repeating it twenty times buries the list. */
const grouped = (items: readonly Finding[]) => {
  const lines: string[] = []
  const byRule = new Map<string, Map<string, Finding[]>>()
  for (const item of items) {
    const byFix = byRule.get(item.rule) ?? new Map()
    const group = byFix.get(item.fix) ?? []
    group.push(item)
    byFix.set(item.fix, group)
    byRule.set(item.rule, byFix)
  }
  for (const [rule, byFix] of byRule) {
    lines.push(`#### ${GROUPED_TITLES[rule] ?? rule}`, '')
    for (const [fix, group] of byFix) {
      lines.push(...group.map((item) => `- \`${item.event}\`: ${item.detail}`))
      lines.push('', fix, '')
    }
  }
  return lines
}

const truncated = (limit: number) =>
  `_This comment was cut at ${limit.toLocaleString('en-US')} characters. The full ` +
  "report is in this check's job summary._"

export const renderMarkdown = (
  report: LedgerReport,
  limit: number | null = null,
): string => {
  const lines = ['<!-- analytics-guard -->', '### Analytics guard', '']
  if (!report.blocks.length && !report.warns.length) {
    lines.push('No analytics governance problems found.')
  }
  for (const [heading, items] of [
    ['Blocks merge', report.blocks],
    ['Warnings', report.warns],
  ] as const) {
    if (!items.length) continue
    lines.push(`**${heading}**`, '', ...grouped(items))
  }
  if (report.cleared.length) {
    lines.push('**Cleared by a row in this change**', '')
    lines.push(
      ...report.cleared.map(
        (item) =>
          `- \`${item.event}\` (${
            item.metrics.join(', ') ||
            (item.rule === 'surface_moved' ? 'relabel' : 'not_a_change')
          })`,
      ),
      '',
    )
  }
  const examined = report.examined
  const footer = [
    `_Examined ${examined.events_compared} events, ${examined.okr_legs} OKR legs, ` +
      `${examined.files_scanned} files; traced ${examined.surface_traced ?? 0} webapp ` +
      `events to their pages. OKR definitions as of ${examined.sem_copy_date ?? 'None'}._`,
  ]
  const judged = examined.choice_judge
  if (judged && judged.status !== 'ok' && judged.status !== 'no-candidates') {
    footer.push(
      `_Choice check did not run (${judged.status}); ` +
        `${judged.candidates} choice-shaped files unchecked._`,
    )
  } else if (judged && judged.candidates) {
    footer.push(
      `_Choice check judged ${judged.candidates} choice-shaped files._`,
    )
  }
  if (examined.unmatched_path_legs.length) {
    footer.push(
      '_Path legs with no matching page (not guarded): ' +
        `${examined.unmatched_path_legs.join(', ')}._`,
    )
  }
  const text = [...lines, ...footer].join('\n') + '\n'
  if (limit === null || text.length <= limit) return text
  const tail = ['', truncated(limit), '', ...footer].join('\n') + '\n'
  const body = lines.join('\n')
  const head = body.slice(0, Math.max(0, limit - tail.length))
  const cut = head.includes('\n') ? head.slice(0, head.lastIndexOf('\n')) : head
  return cut + '\n' + tail
}

export const gitRenames = (
  repo: string,
  base: string,
  head: string | null,
): Map<string, string> => {
  // -l0: no rename limit, or a large move PR silently loses rename detection and every
  // moved call site reads as lost.
  const args = ['diff', '-M50%', '-l0', '--name-status', base]
  if (head) args.push(head)
  const out = new Map<string, string>()
  for (const line of git(repo, args).toString().split('\n')) {
    const parts = line.split('\t')
    if (parts[0]?.startsWith('R') && parts.length === 3) {
      out.set(parts[1]!, parts[2]!)
    }
  }
  return out
}

/** OKR legs as the merge base declares them, not as the PR's own copy does: a PR that
 * deleted a leg from its vendored copy would otherwise dodge the block it causes. History
 * from before the copy existed falls back to the copy on disk, file by file, so a base
 * holding only one of the two files never silently drops the other file's legs. */
export const loadBaseAnchors = (
  base: Tree,
): [Record<string, AnchorLeg[]>, string | null] => {
  const texts = base.readMany(
    VENDORED_NAMES.map((name) => `${SEM_DIR}/${name}`),
  )
  if (!texts.size) {
    const { anchors, refreshed } = loadVendoredAnchors()
    return [anchors, refreshed]
  }
  for (const name of VENDORED_NAMES) {
    const key = `${SEM_DIR}/${name}`
    const disk = join(VENDORED_DIR, name)
    if (!texts.has(key) && existsSync(disk)) {
      texts.set(key, readFileSync(disk, 'utf8'))
    }
  }
  const { anchors, refreshed } = parseVendoredTexts(
    [...texts.keys()].sort().map((key) => texts.get(key)!),
  )
  return [anchors, refreshed]
}

export const newKeyWarnings = (base: Snapshot, head: Snapshot): Finding[] => {
  const out: Finding[] = []
  const fresh = [...head.registered()].filter(
    (name) => !base.registered().has(name),
  )
  for (const name of fresh.sort()) {
    if (name.includes(':') || /\bClick\b/.test(name)) {
      out.push(
        finding(
          'naming',
          'warn',
          name,
          "New event names use 'Area - Object Action' with no colon and no 'Click'.",
          'Rename it per the instrument-analytics-event skill before it ships.',
        ),
      )
    }
    // The Monday walk fills a missing provenance row on its own, so only a row that
    // exists can be missing its product label.
    if (head.provenanceEvents.has(name) && !head.provenanceProducts.get(name)) {
      out.push(
        finding(
          'no_product_label',
          'warn',
          name,
          'New event with no product label.',
          'Run the event-metadata step (it writes the Govern product tag), then ' +
            're-run the provenance upsert with the same --product.',
        ),
      )
    }
  }
  return out
}

export const ASSERT_FIX =
  "Assert it in the E2E spec that drives this flow: `await analytics.expectEvent('<name>', " +
  "{ <the choice>: <value> })` (packages/gp-webapp/e2e-tests/AGENTS.md, 'Assert the events " +
  "a flow fires'). If no spec reaches the flow yet, say so in the PR body."

/** The registry is where a new webapp event shows up first, so it is the cheapest place to
 * ask for its E2E assertion. Backend events are out of reach: the E2E helper records
 * trackEvent calls in the browser only. */
export const unassertedNewEvents = (
  base: Snapshot,
  head: Snapshot,
): Finding[] => {
  const fresh = [...head.registries.web.keys()].filter(
    (name) => !base.registries.web.has(name),
  )
  return fresh
    .filter((name) => !head.assertedEvents.has(name))
    .sort()
    .map((name) =>
      finding(
        'no_event_assertion',
        'warn',
        name,
        'New webapp event that no E2E spec asserts.',
        ASSERT_FIX,
      ),
    )
}

export const PAGE_FIX =
  'If a gp-api event already records what people do here, name it in the PR. Otherwise add the ' +
  'event that says someone used it, with the instrument-analytics-event skill. If the ' +
  'page has a choice that changes what the product produces, put the choice on the flow’s ' +
  'Created/Completed event as a property. A page that only displays information still gets ' +
  'one event for the main thing a person does there.'

/** A page added in this change that no webapp event can fire from. Reach walks each call
 * site up through its importers, so a page fires an event when some walk visits the page
 * file or a layout above it. The app-wide layouts don't count: an event there fires on
 * every page and says nothing about this one. */
export const silentNewPages = (
  base: Snapshot,
  head: Snapshot,
  reach: Map<string, Reach>,
  renames: Map<string, string>,
): Finding[] => {
  const baseRoutes = new Set(
    [...base.routeTexts]
      .filter(([path]) => routeKind(path) === 'page')
      .map(([path]) => routeOf(path)),
  )
  const movedIn = new Set(renames.values())
  const fresh: [string, string][] = []
  for (const [path, text] of head.routeTexts) {
    if (
      routeKind(path) !== 'page' ||
      base.allPaths.has(path) ||
      movedIn.has(path)
    ) {
      continue
    }
    const route = routeOf(path)
    if (
      baseRoutes.has(route) ||
      isBareRedirect(text) ||
      EXCLUDED_ROUTE_PREFIXES.some(
        (prefix) => route === prefix || route.startsWith(prefix + '/'),
      )
    )
      continue
    fresh.push([path, route])
  }
  if (!fresh.length) return []
  // Shared chrome (the org switcher, the 10DLC banners) renders on nearly every page, so an
  // event that reaches five or more areas says nothing about whether this page is measured.
  const specific = [...reach.values()].filter((item) => !item.dashboardWide)
  const visited = new Set<string>()
  for (const item of specific)
    for (const path of item.visited) visited.add(path)
  const layoutRoutes = new Set(
    [...visited]
      .filter((path) => routeKind(path) === 'layout')
      .map((path) => routeOf(path))
      .filter((route) => !WIDE_LAYOUT_ROUTES.has(route)),
  )
  const out: Finding[] = []
  for (const [path, route] of fresh.sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (visited.has(path)) continue
    if (
      [...layoutRoutes].some(
        (layout) => route === layout || route.startsWith(layout + '/'),
      )
    )
      continue
    out.push(
      finding(
        'page_without_event',
        'warn',
        route,
        `New page \`${path.slice(WEB_APP.length)}\`: no frontend analytics event fires ` +
          'from it or anything it renders. The guard cannot see gp-api events.',
        PAGE_FIX,
      ),
    )
  }
  return out
}

export const evaluate = (
  base: Snapshot,
  head: Snapshot,
  anchors: Record<string, readonly AnchorLeg[]>,
  semDate: string | null,
  renames: Map<string, string> = new Map(),
): LedgerReport => {
  const { events: eventLegs, paths: pathLegs } = watchedLegs(anchors)
  if (!eventLegs.size && !pathLegs.size) {
    throw new GuardError(
      'no watched OKR legs loaded from instrumentation_data/sem; refusing to report a pass',
    )
  }
  let found = [
    ...okrFindings(base, head, eventLegs, pathLegs, renames),
    ...deadListings(base, head),
    ...staleSurfacePaths(base, head),
    ...watchlistFindings(base, head),
    ...hubspotWarnings(base, head),
    ...newKeyWarnings(base, head),
    ...unassertedNewEvents(base, head),
  ]
  let relabelCleared: Finding[] = []
  let traced = 0
  let reach: Map<string, Reach> | null = null
  try {
    const baseIdx = new ReachIndex(base, resolve)
    const headIdx = new ReachIndex(head, resolve)
    const surface = applyRelabels(
      [...found, ...surfaceFindings(base, head, baseIdx, headIdx)],
      base,
      head,
      {
        hasKey: (name) => head.hasKey(name),
        areaNames: new Set(
          headIdx.areas.allAreas().flatMap((area: Area) => [...area.names]),
        ),
      },
    )
    found = surface.remaining
    relabelCleared = surface.cleared
    reach = headIdx.reachAll()
    traced = reach.size
  } catch (error) {
    // The surface rule only ever warns, so a bug in it must not cost the PR its OKR
    // blocks the way a GUARD ERROR exit would.
    found = [
      ...found,
      finding(
        'surface_check_failed',
        'warn',
        'surface drift',
        `The surface check did not run: ${errorName(error)}: ${errorMessage(error)}`,
        'Nothing to do in this PR; report it so the guard can be fixed.',
      ),
    ]
    relabelCleared = []
    traced = 0
    reach = null
  }
  if (reach) {
    try {
      found = [...found, ...silentNewPages(base, head, reach, renames)]
    } catch (error) {
      found = [
        ...found,
        finding(
          'surface_check_failed',
          'warn',
          'new pages',
          `The new-page check did not run: ${errorName(error)}: ${errorMessage(error)}`,
          'Nothing to do in this PR; report it so the guard can be fixed.',
        ),
      ]
    }
  }
  const changes =
    base.ref && head.ref
      ? diffAnalyticsEvents(base.ref, head.ref, base.cwd)
      : []
  const changedEvents = new Set(changes.map(({ event }) => event))
  const applied = applyIntents(found, base, head, renames, changedEvents)
  const missingIntent = missingIntentRows(
    base,
    head,
    changes,
    applied.remaining.filter(({ level }) => level === 'block'),
    renames,
  )
  // A path leg whose route matches no page is silently unguarded by okrFindings (which only
  // reacts to a route disappearing between base and head), so surface it explicitly: a
  // disabled check must not look like a passing one.
  const unmatched = [...pathLegs.keys()]
    .filter(([, route]) => !base.pageRoutes.has(route))
    .map(([event, route]) => `${event}@${route}`)
    .sort()
  const examined: Examined = {
    events_compared: new Set([...base.registered(), ...head.registered()]).size,
    okr_legs: eventLegs.size + pathLegs.size,
    files_scanned: head.files.size,
    sem_copy_date: semDate,
    unmatched_path_legs: unmatched,
    surface_traced: traced,
    changed_events: [...changedEvents].sort(),
  }
  const remaining = [...applied.remaining, ...missingIntent]
  return {
    blocks: remaining.filter((item) => item.level === 'block'),
    warns: remaining.filter((item) => item.level === 'warn'),
    cleared: [...applied.cleared, ...relabelCleared],
    examined,
  }
}

/** The kinds of change `analytics-event-diff.ts` reports, in the words a person reads. */
const CHANGE_LABELS: Record<string, string> = {
  definition: 'its registry entry changed',
  'call-sites': 'a call site changed',
  references: 'a static reference to it changed',
}

/** DATA-2432 keeps the OKR and dead-listing rules; this is the wider net beside them.
 * Every event the detector says this PR changed needs a human intent saying what happened
 * to it, whether or not it feeds a metric. A dead listing and an OKR block already carry
 * their own rows, so a change they explain is not asked for twice. */
export const missingIntentRows = (
  base: Snapshot,
  head: Snapshot,
  changes: readonly Change[],
  explained: readonly Finding[],
  renames: Map<string, string>,
): Finding[] => {
  if (!changes.length) return []
  // Only a row this change adds is a decision about this change, the same rule the OKR
  // blocks use: a row left on main would pre-approve every later change of that event.
  const onBase = new Set(intentRows(base).map(rowKey))
  const rows = intentRows(head).filter((row) => !onBase.has(rowKey(row)))
  const covered = new Set(explained.map((item) => item.event))
  return changes
    .filter((change) => !covered.has(change.event))
    .filter(
      (change) =>
        !rows.some((row) => intentCovers(row, change, base, head, renames)),
    )
    .map((change) =>
      finding(
        'missing_intent',
        'block',
        change.event,
        `This change touched this event (${change.changes
          .map((kind) => CHANGE_LABELS[kind] ?? kind)
          .join(
            ', ',
          )}) and no row in this change says what is happening to it.`,
        'Ask the human who requested the change what it does and why. Add a row to ' +
          '`intents:` in `packages/runbooks/scripts/python/monitored_events.yaml`.\n' +
          '```yaml\n' +
          `  - {event: ${JSON.stringify(change.event)}, intent: <added|changed|moved|successor|retire_activity|relocated|not_a_change>, ` +
          'reason: "<human-confirmed reason>", date: "YYYY-MM-DD"}\n```',
      ),
    )
}

/** A row covers a changed event when it names that event and says something a reviewer can
 * act on. The row does not have to sit on a metric: most changed events feed no OKR. */
const intentCovers = (
  row: Row,
  change: Change,
  base: Snapshot,
  head: Snapshot,
  renames: Map<string, string>,
) => {
  if (String(row.event ?? '') !== change.event) return false
  const problems = intentProblems(row)
  if (problems.length) return false
  if (String(row.intent) !== 'moved') return true
  return !row.to || !movedProblems(row, base, head, renames).length
}

const errorName = (error: unknown) =>
  error instanceof Error ? error.name : typeof error
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export const CHOICE_FIX =
  'Put the chosen value as a property on the event this flow already fires (its ' +
  '`Created` or `Completed`), the way robocall carries `purpose`, and assert it in the ' +
  "flow's E2E spec. Not a new event per option. If this choice does not change what " +
  'the product produces, say so in the PR body.'

export type CliOptions = {
  base: string
  head: string | null
  repo: string
  json: string | null
  markdown: string | null
  summary: string | null
  extraLeg: string[]
  judgeChoices: boolean
}

export const runCheck = async (options: CliOptions): Promise<LedgerReport> => {
  const repo = options.repo
  const baseTree = new GitTree(repo, options.base)
  const [loadedAnchors, semDate] = loadBaseAnchors(baseTree)
  const anchors: Record<string, AnchorLeg[]> = {}
  for (const [metric, legs] of Object.entries(loadedAnchors)) {
    anchors[metric] = [...legs]
  }
  for (const spec of options.extraLeg) {
    const cut = spec.lastIndexOf('=')
    const event = spec.slice(0, cut)
    const metric = spec.slice(cut + 1)
    const legs = anchors[metric] ?? []
    anchors[metric] = [...legs, { event, watched: true }]
  }
  const base = buildSnapshot(baseTree)
  const headTree = options.head
    ? new GitTree(repo, options.head)
    : new WorkTree(repo)
  const head = buildSnapshot(headTree)
  const report = evaluate(
    base,
    head,
    anchors,
    semDate,
    gitRenames(repo, options.base, options.head),
  )
  if (options.judgeChoices) {
    const judged = await runChoiceJudge(
      repo,
      options.base,
      options.head,
      headTree,
      {
        apiKey: process.env.ANTHROPIC_API_KEY ?? null,
      },
    )
    report.examined.choice_judge = {
      status: judged.status,
      candidates: judged.candidates,
    }
    report.warns.push(
      ...judged.findings.map((verdict) =>
        finding(
          'choice_not_recorded',
          'warn',
          verdict.choice ?? verdict.id,
          `\`${verdict.id.startsWith(WEB_APP) ? verdict.id.slice(WEB_APP.length) : verdict.id}\`: ${verdict.reason ?? ''}`,
          CHOICE_FIX,
        ),
      ),
    )
  }
  return report
}

const USAGE =
  'Usage: tsx scripts/analytics-governance/governance-guard.ts check --base <ref> [--head <ref>] [--markdown out.md] [--summary full.md] [--json out.json]'

const parseArgs = (argv: string[]): CliOptions => {
  const [command, ...rest] = argv
  if (command !== 'check') throw new GuardError(USAGE)
  const options: CliOptions = {
    base: '',
    head: null,
    repo: REPO_ROOT,
    json: null,
    markdown: null,
    summary: null,
    extraLeg: [],
    judgeChoices: false,
  }
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!
    const value = () => {
      const next = rest[i + 1]
      if (next === undefined)
        throw new GuardError(`${arg} needs a value\n${USAGE}`)
      i += 1
      return next
    }
    if (arg === '--base') options.base = value()
    else if (arg === '--head') options.head = value()
    else if (arg === '--repo') options.repo = value()
    else if (arg === '--json') options.json = value()
    else if (arg === '--markdown') options.markdown = value()
    else if (arg === '--summary') options.summary = value()
    else if (arg === '--extra-leg') options.extraLeg.push(value())
    else if (arg === '--judge-choices') options.judgeChoices = true
    else throw new GuardError(`unrecognized arguments: ${arg}\n${USAGE}`)
  }
  if (!options.base) throw new GuardError(USAGE)
  return options
}

export const main = async (argv: string[]): Promise<number> => {
  let options: CliOptions
  try {
    options = parseArgs(argv)
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`)
    return 1
  }
  try {
    const report = await runCheck(options)
    const markdown = renderMarkdown(report)
    process.stdout.write(markdown)
    if (options.markdown) {
      writeFileSync(options.markdown, renderMarkdown(report, COMMENT_LIMIT))
    }
    if (options.summary) writeFileSync(options.summary, markdown)
    if (options.json) {
      writeFileSync(
        options.json,
        JSON.stringify(serializeReport(report), null, 1),
      )
    }
    return report.blocks.length ? 2 : 0
  } catch (error) {
    // A guard bug is a mechanical failure, not a finding a developer can clear.
    const message = `GUARD ERROR: ${errorName(error)}: ${errorMessage(error)}`
    process.stderr.write(`${message}\n`)
    if (options.json) {
      writeFileSync(
        options.json,
        JSON.stringify({ status: 'error', error: message }),
      )
    }
    return 1
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
