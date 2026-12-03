// Everything the merge gate reads: a tree (git or a fixture dict), the two event
// registries, the intent watchlist, the governed OKR anchors and the provenance CSV.
// Kept in one small module so the guard imports no scheduled analytics tooling.

import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'
import { readEventRegistry } from '../analytics-event-diff'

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
export const VENDORED_NAMES = [
  'sem_analytics__users_win.yml',
  'sem_analytics__users_serve.yml',
]
export const VENDORED_DIR = join(REPO_ROOT, SEM_DIR)

export class GuardError extends Error {}

export type Tree = {
  paths: () => Set<string>
  readMany: (paths: Iterable<string>) => Map<string, string>
  /** Paths this tree holds as a symbolic link. A symlink is still listed by `paths()`, so
   * every reader behaves as before; the guard refuses to treat a link as a record. */
  links: () => Set<string>
  /** What `analytics-event-diff.ts` diffs. A fixture tree names a revision pair some
   * other caller set up; only a git tree knows its own. */
  ref: string
  cwd: string
}

export const dictTree = (
  files: Record<string, string>,
  ref = '',
  cwd = REPO_ROOT,
  links: Iterable<string> = [],
): Tree => {
  const linked = new Set(links)
  const known = new Map(Object.entries(files))
  return {
    ref,
    cwd,
    paths: () => new Set(known.keys()),
    links: () => new Set(linked),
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
  private readonly linked: Set<string>

  get cwd() {
    return this.repo
  }

  constructor(repo: string, ref: string) {
    this.repo = repo
    this.ref = ref
    const entries = git(repo, ['ls-tree', '-r', '-z', ref])
      .toString()
      .split('\0')
      .filter(Boolean)
    this.known = new Set<string>()
    this.linked = new Set<string>()
    for (const entry of entries) {
      const [header, path] = [
        entry.slice(0, entry.indexOf('\t')),
        entry.slice(entry.indexOf('\t') + 1),
      ]
      if (!path) continue
      if (header.startsWith('120000 ')) this.linked.add(path)
      this.known.add(path)
    }
  }

  paths() {
    return this.known
  }

  links() {
    return new Set(this.linked)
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
  private readonly linked: Set<string>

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
      '--stage',
    ])
      .toString()
      .split('\n')
      .filter(Boolean)
    this.known = new Set<string>()
    this.linked = new Set<string>()
    for (const line of listed) {
      const path = line.slice(line.indexOf('\t') + 1)
      if (!path || !existsSync(join(root, path))) continue
      this.known.add(path)
      // lstat, not the index mode: an untracked link is not in the index yet.
      if (lstatSync(join(root, path)).isSymbolicLink()) this.linked.add(path)
    }
  }

  paths() {
    return this.known
  }

  links() {
    return new Set(
      [...this.linked].filter((path) => existsSync(join(this.root, path))),
    )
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

export type Registries = { web: Map<string, string>; api: Map<string, string> }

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

export const parseEventsMap = (text: string): Map<string, string> =>
  new Map(
    [...readEventRegistry('registry.ts', text)].map(([key, event]) => [
      event,
      key,
    ]),
  )

/** The provenance CSV's two columns the guard reads: which events have a row, and the
 * product label on it. */
export const parseProvenance = (text: string) => {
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
  const events = new Set<string>()
  const products = new Map<string, string>()
  const [header, ...body] = rows
  if (!header) return { events, products }
  const eventColumn = header.indexOf('event_type')
  const productColumn = header.indexOf('product')
  if (eventColumn < 0) return { events, products }
  for (const values of body) {
    const event = values[eventColumn]
    if (!event) continue
    events.add(event)
    products.set(
      event,
      (productColumn < 0 ? '' : (values[productColumn] ?? '')).trim(),
    )
  }
  return { events, products }
}

export type AnchorLeg = {
  event: string
  path?: string
  /** An `era: historical` leg is kept so old numbers stay right, but it is not expected
   * to fire, so watching it would alarm forever. */
  watched: boolean
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

/** The governed metrics' `config.meta.anchored_on` legs, keyed by metric name. */
export const parseAnchors = (text: string): Record<string, AnchorLeg[]> => {
  const doc = asRecord(load(text)) ?? {}
  const anchors: Record<string, AnchorLeg[]> = {}
  for (const rawMetric of asArray(doc.metrics)) {
    const metric = asRecord(rawMetric)
    if (!metric) {
      throw new TypeError('every metrics entry must be a mapping')
    }
    const name = metric.name
    if (!name) throw new TypeError('every governed metric needs a name')
    const declared = asRecord(asRecord(metric.config)?.meta)?.anchored_on
    if (!declared) continue
    if (!Array.isArray(declared)) {
      throw new TypeError(`${String(name)}: anchored_on must be a list of legs`)
    }
    anchors[String(name)] = declared.map((rawLeg) => {
      const leg = asRecord(rawLeg)
      if (!leg) {
        throw new TypeError(
          `${String(name)}: every anchored_on leg must be a mapping`,
        )
      }
      if (!leg.event) {
        throw new Error(
          `${String(name)}: every anchored_on leg needs an 'event' key`,
        )
      }
      return {
        event: String(leg.event),
        ...(leg.path ? { path: String(leg.path) } : {}),
        watched: leg.era !== 'historical',
      }
    })
  }
  return anchors
}

const REFRESHED = /^# Refreshed from \S+ on (\d{4}-\d{2}-\d{2})/m

/** Anchors across the vendored sem copies, plus the oldest refresh date among them. */
export const parseVendoredTexts = (
  texts: Iterable<string>,
): { anchors: Record<string, AnchorLeg[]>; refreshed: string | null } => {
  const anchors: Record<string, AnchorLeg[]> = {}
  const dates: string[] = []
  for (const text of texts) {
    Object.assign(anchors, parseAnchors(text))
    const match = REFRESHED.exec(text)
    if (match?.[1]) dates.push(match[1])
  }
  return { anchors, refreshed: dates.length ? [...dates].sort()[0]! : null }
}

export const loadVendoredAnchors = (
  directory: string = VENDORED_DIR,
): { anchors: Record<string, AnchorLeg[]>; refreshed: string | null } => {
  const files = VENDORED_NAMES.map((name) => join(directory, name))
  return parseVendoredTexts(
    files
      .filter((file) => existsSync(file))
      .map((f) => readFileSync(f, 'utf8')),
  )
}
