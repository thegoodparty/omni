// Read governed metric anchors from gp-data-platform's semantic layer (DATA-2421).
//
// The semantic layer is the kernel. This monitor derives what to watch from the
// metric's own `config.meta.anchored_on` rather than a hand-maintained list,
// because a hand-maintained copy is exactly what went stale and let a broken OKR
// metric run quiet for a month.
//
// Cross-repo read. CI holds a read token; a human running the monitor without one
// falls back to their own `gh` auth instead. Only when both are unavailable do the
// anchored checks disable themselves. The rest of the monitor runs unchanged: the
// weekly digest is more valuable degraded than not posted at all.

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { load } from 'js-yaml'

export const TOKEN_ENV = 'GP_DATA_PLATFORM_READ_TOKEN'
export const GH_FALLBACK_ENV = 'SEM_ANCHORS_NO_GH'
export const REPO = 'thegoodparty/gp-data-platform'
export const SEM_PATHS = [
  'dbt/project/models/marts/analytics/sem_analytics__users_win.yml',
  'dbt/project/models/marts/analytics/sem_analytics__users_serve.yml',
] as const
export const VENDORED_NAMES = SEM_PATHS.map((path) => basename(path))

const API = 'https://api.github.com/repos/{repo}/contents/{path}'
const TIMEOUT_MS = 20_000
const HERE = dirname(fileURLToPath(import.meta.url))
export const VENDORED_DIR = resolve(
  HERE,
  '../../packages/runbooks/scripts/python/instrumentation_data/sem',
)
const REFRESHED = /^# Refreshed from \S+ on (\d{4}-\d{2}-\d{2})/m

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export type FreezeEntry = readonly [string, readonly string[]]

export const freezeExcluding = (raw: unknown): ReadonlyArray<FreezeEntry> => {
  const record = asRecord(raw)
  if (!record) return []
  return Object.keys(record)
    .sort()
    .map((prop) => {
      const value = record[prop]
      const values = Array.isArray(value) ? value : [value]
      return [prop, values.map((v) => String(v)).sort()] as FreezeEntry
    })
}

export type AnchorMap = Record<string, Leg[]>

export class Leg {
  readonly event: string
  readonly path?: string
  readonly era?: string
  readonly excluding: ReadonlyArray<FreezeEntry>

  constructor(
    event: string,
    path?: string | null,
    era?: string | null,
    excluding: ReadonlyArray<FreezeEntry> = [],
  ) {
    this.event = event
    this.path = path ?? undefined
    this.era = era ?? undefined
    this.excluding = excluding
  }

  // Series key. A qualified leg needs its own: 'Viewed' is site-wide at 4.46M rows
  // and only its '/dashboard' slice is the instrument, and 'Voter Outreach -
  // Campaign Completed' covers three moments of which the metric counts two.
  // Watching the bare event in either case watches something wider than the
  // metric counts.
  get key(): string {
    const quals: string[] = []
    if (this.path) quals.push(`path=${this.path}`)
    for (const [prop, values] of this.excluding) {
      quals.push(`excluding ${prop}=${values.join(',')}`)
    }
    return quals.length ? `${this.event}[${quals.join(', ')}]` : this.event
  }

  // True when the leg is narrower than its event, so Amplitude's catalog has no
  // record for it and its own weekly rows are the only honest source.
  get qualified(): boolean {
    return Boolean(this.path || this.excluding.length)
  }

  // The key a behavior-registry surface names this leg under. A path slice is its
  // own instrument, so the registry names the slice. An exclusion is a scope rule
  // the metric applies over one event, not a different call site, so the registry
  // names the bare event and the two must still compare equal.
  get registryKey(): string {
    return this.path ? `${this.event}[path=${this.path}]` : this.event
  }

  // Historical legs are kept so old numbers stay right, but they are not expected
  // to fire, so watching them would alarm forever.
  get watched(): boolean {
    return this.era !== 'historical'
  }
}

// Whether a series key names a slice of an event rather than a whole event.
// String-level because the alignment checks are handed registry surface keys,
// which are strings with no Leg behind them.
export const isQualifiedKey = (key: string): boolean =>
  key.includes('[path=') || key.includes('[excluding ')

// Parse a sem YAML into `{metric_name: [Leg, ...]}` for metrics declaring one.
//
// Every qualifier the declaration carries is kept. A parser that drops one
// reports a leg as wider than the metric actually counts, which is the monitor
// watching the wrong thing while reading green.
export const parseAnchors = (text: string): AnchorMap => {
  const doc = asRecord(load(text)) ?? {}
  const anchors: AnchorMap = {}
  for (const rawMetric of asArray(doc.metrics)) {
    const metric = asRecord(rawMetric)
    if (!metric) {
      throw new TypeError('every metrics entry must be a mapping')
    }
    const name = metric.name
    if (!name) {
      throw new TypeError('every governed metric needs a name')
    }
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
      const event = leg.event
      if (!event) {
        throw new Error(
          `${String(name)}: every anchored_on leg needs an 'event' key`,
        )
      }
      return new Leg(
        String(event),
        leg.path ? String(leg.path) : null,
        leg.era ? String(leg.era) : null,
        freezeExcluding(leg.excluding),
      )
    })
  }
  return anchors
}

export type SemReader = (path: string) => string | Promise<string>

const fetchSem = async (path: string, token: string): Promise<string> => {
  const url = API.replace('{repo}', REPO).replace('{path}', path)
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github.raw+json',
      'User-Agent': 'gp-analytics-event-health',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`HTTP Error ${response.status}: ${response.statusText}`)
  }
  return await response.text()
}

// The reviewer's own GitHub auth. A triage session on a laptop has no reason to
// hold the CI token, and gh already knows who they are.
const fetchSemViaGh = (path: string): string => {
  const proc = spawnSync(
    'gh',
    [
      'api',
      '-H',
      'Accept: application/vnd.github.raw+json',
      `repos/${REPO}/contents/${path}`,
    ],
    { encoding: 'utf8', timeout: TIMEOUT_MS },
  )
  if (proc.error) throw proc.error
  if (proc.status !== 0) {
    throw new Error(
      (proc.stderr ?? '').trim() || `gh api exited ${proc.status}`,
    )
  }
  return proc.stdout
}

const readerFor = (
  token: string | null | undefined,
  read: SemReader | null | undefined,
  useGh: boolean,
): SemReader => {
  if (read) return read
  const resolved = token ?? ''
  return useGh ? fetchSemViaGh : (path: string) => fetchSem(path, resolved)
}

// All declared anchors across the governed sem files, plus any read failures.
//
// Degrades rather than crashes when the token is missing or GitHub is
// unreachable, so a provisioning gap does not cost the whole weekly digest. But
// it returns the reason alongside, because a guard that disables itself quietly
// is the failure mode this ticket exists to remove — degrading silently here
// would rebuild the original bug in the alarm itself.
//
// A malformed declaration is reported, not raised. The spec's requirement is
// "loud, never a silent empty watch set", and raising here is loud in the wrong
// place: it is another repo's file, so one bad leg merged in gp-data-platform
// would fail omni's CI step outright — no digest, no Slack post, no state
// write-back. Routing it into `problems` is louder in the place that matters (a
// red digest line and a red Slack item) and costs only that one file's anchors.
// `parseAnchors` stays strict for direct callers.
//
// A read that succeeds but finds zero anchored_on blocks is ALSO not swallowed:
// that is the live condition while gp-data-platform's Part A PR is unmerged, and
// reporting nothing here would recreate the exact silent-disable bug this ticket
// exists to fix.
export const loadAnchors = async (
  token?: string | null,
  read?: SemReader | null,
): Promise<{ anchors: AnchorMap; problems: string[] }> => {
  const resolved = token ?? process.env[TOKEN_ENV]
  const useGh = !resolved && !process.env[GH_FALLBACK_ENV]
  if (!resolved && !useGh) {
    return {
      anchors: {},
      problems: [
        `${TOKEN_ENV} is not set and ${GH_FALLBACK_ENV} is set, so neither ` +
          'the token nor the gh CLI fallback is available. Every OKR ' +
          'dormancy check is DISABLED this run.',
      ],
    }
  }
  const readText = readerFor(resolved, read, useGh)
  const anchors: AnchorMap = {}
  const problems: string[] = []
  for (const path of SEM_PATHS) {
    let text: string
    try {
      text = await readText(path)
    } catch (error) {
      const via = useGh ? 'gh api' : 'the GitHub API'
      problems.push(
        `could not read ${path} from ${REPO} via ${via} (${describe(error)}). ` +
          'Anchors from this file are not being watched this run.',
      )
      continue
    }
    try {
      Object.assign(anchors, parseAnchors(text))
    } catch (error) {
      problems.push(
        `${path} in ${REPO} has a malformed anchored_on declaration ` +
          `(${describe(error)}). Anchors from this file are not being ` +
          'watched this run.',
      )
    }
  }
  if (
    !Object.keys(anchors).length &&
    problems.length &&
    problems.every((p) => p.includes('could not read'))
  ) {
    problems.push('Every OKR dormancy check is DISABLED this run.')
  }
  if (!problems.length && !Object.keys(anchors).length) {
    problems.push(
      `Read every governed sem file from ${REPO} successfully but found no ` +
        'anchored_on declarations in any of them. Either the declaration has ' +
        'not merged into main yet, or it was removed from the sem files. ' +
        'Every OKR dormancy check is DISABLED this run.',
    )
  }
  return { anchors, problems }
}

export type RefreshOptions = {
  token?: string | null
  today?: string
  read?: SemReader | null
}

const todayIso = () => new Date().toISOString().slice(0, 10)

// Rewrite the committed copy of each governed sem file from gp-data-platform main.
//
// The pre-merge guard reads only this copy, so a network failure can never stop a
// merge. A file that fails to read, fails to parse, or declares no anchors keeps
// its previous copy: a stale definition still guards, an empty one would silently
// guard nothing.
export const refreshVendored = async (
  directory: string = VENDORED_DIR,
  options: RefreshOptions = {},
): Promise<string[]> => {
  const { token = process.env[TOKEN_ENV], read, today = todayIso() } = options
  const readText = readerFor(token, read, !token)
  mkdirSync(directory, { recursive: true })
  const problems: string[] = []
  for (const path of SEM_PATHS) {
    const name = basename(path)
    let text: string
    try {
      text = await readText(path)
    } catch (error) {
      problems.push(
        `could not read ${path}: ${describe(error)}; kept the previous ` +
          `copy of ${name}`,
      )
      continue
    }
    let anchors: AnchorMap
    try {
      anchors = parseAnchors(text)
    } catch (error) {
      problems.push(
        `${path} is malformed (${describe(error)}); kept the previous ` +
          `copy of ${name}`,
      )
      continue
    }
    if (!Object.keys(anchors).length) {
      problems.push(
        `${path} has no anchored_on declarations; kept the previous copy ` +
          `of ${name}`,
      )
      continue
    }
    const header =
      `# Refreshed from ${REPO} on ${today} by sem_anchors.py ` +
      'refresh-vendored.\n# Do not edit by hand: the analytics-governance ' +
      'run rewrites it every Monday and Thursday.\n'
    writeFileSync(join(directory, name), header + text)
  }
  return problems
}

// Anchors across vendored copies, plus the oldest refresh date among them.
export const parseVendoredTexts = (
  texts: Iterable<string>,
): { anchors: AnchorMap; refreshed: string | null } => {
  const anchors: AnchorMap = {}
  const dates: string[] = []
  for (const text of texts) {
    Object.assign(anchors, parseAnchors(text))
    const match = REFRESHED.exec(text)
    if (match?.[1]) dates.push(match[1])
  }
  return { anchors, refreshed: dates.length ? [...dates].sort()[0] : null }
}

export const loadVendoredAnchors = (
  directory: string = VENDORED_DIR,
): { anchors: AnchorMap; refreshed: string | null } => {
  const files = VENDORED_NAMES.map((name) => join(directory, name))
  return parseVendoredTexts(
    files
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file, 'utf8')),
  )
}

// `{metric_name: label}` across the governed sem files, for display only.
//
// Best effort, unlike `loadAnchors`: a missing label costs a page its readable
// name and nothing else, so a failed read returns what it has and the page shows
// the id.
export const loadMetricLabels = async (
  token?: string | null,
  read?: SemReader | null,
): Promise<Record<string, string>> => {
  const resolved = token ?? process.env[TOKEN_ENV]
  const useGh = !resolved && !process.env[GH_FALLBACK_ENV]
  if (!resolved && !useGh) return {}
  const readText = readerFor(resolved, read, useGh)
  const labels: Record<string, string> = {}
  for (const path of SEM_PATHS) {
    try {
      const text = await readText(path)
      for (const rawMetric of asArray(asRecord(load(text))?.metrics)) {
        const metric = asRecord(rawMetric)
        if (metric?.name && metric?.label) {
          labels[String(metric.name)] = String(metric.label)
        }
      }
    } catch {
      continue
    }
  }
  return labels
}

export const main = async (
  argv: string[] = process.argv.slice(2),
): Promise<number> => {
  const [command, ...extra] = argv
  if (command !== 'refresh-vendored' || extra.length) {
    console.error('usage: tsx sem-anchors.ts refresh-vendored')
    return 2
  }
  const problems = await refreshVendored()
  for (const problem of problems) console.error(problem)
  return problems.length === SEM_PATHS.length ? 1 : 0
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().then((code) => {
    process.exitCode = code
  })
}
