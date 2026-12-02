import { loadAll } from 'js-yaml'

export type Level = 'block' | 'warn'

export type Finding = {
  rule: string
  level: Level
  event: string
  detail: string
  fix: string
  metrics: string[]
}

export const finding = (
  rule: string,
  level: Level,
  event: string,
  detail: string,
  fix: string,
  metrics: string[] = [],
): Finding => ({ rule, level, event, detail, fix, metrics })

export type Row = Record<string, unknown>

export type Watchlist = Record<string, unknown>

export type WatchlistLoad = { watchlist: Watchlist; error: string | null }

const typeName = (value: unknown) => {
  if (Array.isArray(value)) return 'list'
  if (value === null) return 'NoneType'
  if (typeof value === 'string') return 'str'
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'number')
    return Number.isInteger(value) ? 'int' : 'float'
  return 'dict'
}

/** `yaml.safe_load` in the Python guard: an unparseable watchlist is a finding, never a
 * crash, so the error is carried on the snapshot instead of thrown. `loadAll` rather than
 * `load`, because js-yaml throws on an empty or comment-only file where Python returns
 * None: a branch predating the watchlist has no YAML at all. */
export const loadWatchlist = (text: string): WatchlistLoad => {
  try {
    const documents = loadAll(text)
    if (documents.length > 1) {
      throw new Error(
        'expected a single document in the stream, but found more',
      )
    }
    // Python's `safe_load(...) or {}`: every falsey document is an empty watchlist, not an
    // error, so a branch that predates the file reads as a mapping with no rows.
    const loaded: unknown = documents[0] || {}
    if (typeof loaded !== 'object' || Array.isArray(loaded)) {
      return {
        watchlist: {},
        error: `the top level is a ${typeName(loaded)}, not a mapping`,
      }
    }
    return { watchlist: loaded as Watchlist, error: null }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { watchlist: {}, error: message.replace(/\n/g, ' ') }
  }
}

export type LedgerSnapshot = {
  watchlist: Watchlist
  filesFor: (event: string) => Map<string, number>
  count: (event: string) => number
  importers: (target: string) => string[]
  hasKey: (name: string) => boolean
}

export type Renames = Map<string, string>

export const APP = 'packages/gp-webapp/app/'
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

export const isRouteFile = (path: string) =>
  path.startsWith(APP) &&
  ROUTE_FILE_STEMS.has(
    path
      .split('/')
      .at(-1)!
      .replace(/\.[^.]*$/, ''),
  )

export const rowsOf = (watchlist: Watchlist, key: string): Row[] =>
  (Array.isArray(watchlist[key]) ? (watchlist[key] as unknown[]) : []).filter(
    (row): row is Row =>
      !!row && typeof row === 'object' && !Array.isArray(row),
  )

export const intentRows = (snap: LedgerSnapshot) =>
  rowsOf(snap.watchlist, 'intents')
export const relabelRows = (snap: LedgerSnapshot) =>
  rowsOf(snap.watchlist, 'relabels')

/** (behavior id, surface label, path) for every surface that names a path. */
export const surfacePaths = (snap: LedgerSnapshot) => {
  const out = new Map<string, [string, string, string]>()
  for (const behavior of rowsOf(snap.watchlist, 'behaviors')) {
    const surfaces = Array.isArray(behavior.surfaces) ? behavior.surfaces : []
    for (const surface of surfaces) {
      if (!surface || typeof surface !== 'object' || Array.isArray(surface))
        continue
      const path = (surface as Row).path
      if (!path) continue
      const row: [string, string, string] = [
        String(behavior.id),
        String((surface as Row).label),
        String(path),
      ]
      out.set(JSON.stringify(row), row)
    }
  }
  return [...out.keys()].sort().map((key) => out.get(key)!)
}

export const INTENT_KINDS = [
  'retire_activity',
  'successor',
  'relocated',
  'not_a_change',
  'moved',
]
const INTENT_REQUIRED = ['metric', 'event', 'intent', 'reason', 'date']
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

const text = (value: unknown) =>
  value === undefined || value === null ? '' : String(value)

/** Python's `repr`, so a finding reads the same as the rule it was ported from. */
export const repr = (value: unknown): string => {
  if (typeof value === 'string') {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  }
  if (value === null || value === undefined) return 'None'
  if (Array.isArray(value)) return `[${value.map(repr).join(', ')}]`
  return String(value)
}

const realDate = (value: string) => {
  const [year, month, day] = value.split('-').map(Number)
  const at = new Date(Date.UTC(year!, month! - 1, day!))
  return (
    at.getUTCFullYear() === year &&
    at.getUTCMonth() === month! - 1 &&
    at.getUTCDate() === day
  )
}

export const isoDate = (value: unknown) => {
  const asText = text(value)
  return ISO_DATE.test(asText) && realDate(asText)
}

const placeholder = (value: string) =>
  value.includes('<') || value === 'YYYY-MM-DD'

const dateProblems = (row: Row, kind: string, label: string) => {
  const value = text(row.date)
  if (!value || placeholder(value) || isoDate(row.date)) return []
  return [`${label} ${kind} ${repr(row.date)}; use YYYY-MM-DD`]
}

/** metric is optional for not_a_change, which reports a dead listing the guard got wrong,
 * and for moved, which changes no metric: the activity still fires, from another file. */
export const intentProblems = (row: Row): string[] => {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return [`intent row is not a mapping: ${repr(row)}`]
  }
  const kind = text(row.intent)
  const required = INTENT_REQUIRED.filter(
    (key) =>
      !(key === 'metric' && (kind === 'not_a_change' || kind === 'moved')),
  )
  const problems = required
    .filter((key) => !text(row[key]).trim())
    .map((key) => `intent row for ${repr(row.event)} is missing ${key}`)
  for (const key of [
    'metric',
    'event',
    'reason',
    'date',
    'successor',
    'route',
    'to',
  ]) {
    const value = text(row[key])
    if (placeholder(value)) {
      problems.push(
        `intent row for ${repr(row.event)} still has the placeholder ${key}: ` +
          `${repr(value)}; replace it with the real value`,
      )
    }
  }
  problems.push(
    ...dateProblems(row, `for ${repr(row.event)} has date`, 'intent row'),
  )
  if (kind && !INTENT_KINDS.includes(kind)) {
    problems.push(
      `intent ${repr(kind)} is not one of ${repr([...INTENT_KINDS].sort())}`,
    )
  }
  if (kind === 'successor' && !row.successor) {
    problems.push(`successor intent for ${repr(row.event)} needs successor:`)
  }
  if (kind === 'relocated' && !row.route) {
    problems.push(`relocated intent for ${repr(row.event)} needs route:`)
  }
  if (kind === 'moved' && !row.to) {
    problems.push(
      `moved intent for ${repr(row.event)} needs to: (the file the call moved into)`,
    )
  }
  return problems
}

/** Identity only. Rewording an old row's reason or date on main is not a new decision. */
export const rowKey = (row: Row) =>
  JSON.stringify(
    ['metric', 'event', 'intent', 'successor', 'route', 'to'].map((key) =>
      text(row[key]),
    ),
  )

/** Files holding more call sites of an event than they did at the base, renames followed. */
export const gainedFiles = (
  before: Map<string, number>,
  after: Map<string, number>,
  renames: Renames,
) => {
  const was = new Map<string, number>()
  for (const [path, count] of before) {
    const from = renames.get(path) ?? path
    was.set(from, (was.get(from) ?? 0) + count)
  }
  return [...after.entries()]
    .filter(([path, count]) => count > (was.get(path) ?? 0))
    .map(([path]) => path)
    .sort()
}

export const movedProblems = (
  row: Row,
  base: LedgerSnapshot,
  head: LedgerSnapshot,
  renames: Renames,
) => {
  const event = text(row.event)
  const to = text(row.to)
  if (
    !gainedFiles(base.filesFor(event), head.filesFor(event), renames).includes(
      to,
    )
  ) {
    return [
      `moved intent for ${repr(event)} names ${to}, which gained no call site ` +
        'of it in this change; name the file the call moved into',
    ]
  }
  if (!isRouteFile(to) && !head.importers(to).length) {
    return [
      `moved intent for ${repr(event)} names ${to}, but nothing imports it, ` +
        'so it never runs',
    ]
  }
  return []
}

export type Applied = { remaining: Finding[]; cleared: Finding[] }

/** Only rows this change adds can clear a finding. A row left on main from an earlier
 * retirement would otherwise pre-approve every later break of the same event. */
export const applyIntents = (
  findings: readonly Finding[],
  base: LedgerSnapshot,
  head: LedgerSnapshot,
  renames: Renames = new Map(),
): Applied => {
  const onBase = new Set(intentRows(base).map(rowKey))
  const added = intentRows(head).filter((row) => !onBase.has(rowKey(row)))
  const remaining: Finding[] = []
  const cleared: Finding[] = []
  const usable: Row[] = []
  for (const row of added) {
    const problems = intentProblems(row)
    if (text(row.intent) === 'moved' && row.to && !problems.length) {
      problems.push(...movedProblems(row, base, head, renames))
    }
    if (
      text(row.intent) === 'successor' &&
      row.successor &&
      head.count(text(row.successor)) === 0
    ) {
      problems.push(
        `successor ${repr(row.successor)} has no call site in this change, so ` +
          'nothing would carry the activity forward',
      )
    }
    if (problems.length) {
      remaining.push(
        ...problems.map((problem) =>
          finding(
            'invalid_intent',
            'block',
            text(row.event),
            problem,
            'Fix the row in monitored_events.yaml intents:.',
          ),
        ),
      )
    } else {
      usable.push(row)
    }
  }
  const used = new Set<number>()
  for (const item of findings) {
    if (item.rule === 'okr_call_site_lost') {
      const rows = usable
        .map((row, index) => ({ row, index }))
        .filter(
          ({ row }) =>
            text(row.intent) === 'moved' && text(row.event) === item.event,
        )
        .map(({ index }) => index)
      if (rows.length) {
        rows.forEach((index) => used.add(index))
        cleared.push(item)
        continue
      }
    }
    if (item.rule.startsWith('okr_')) {
      const rows = usable
        .map((row, index) => ({ row, index }))
        .filter(
          ({ row }) =>
            text(row.metric) &&
            text(row.event) === item.event &&
            item.metrics.includes(text(row.metric)),
        )
        .map(({ index }) => index)
      rows.forEach((index) => used.add(index))
      const covered = new Set(rows.map((index) => text(usable[index]!.metric)))
      if (item.metrics.every((metric) => covered.has(metric))) {
        cleared.push(item)
        continue
      }
    }
    if (item.rule === 'dead_listing') {
      const rows = usable
        .map((row, index) => ({ row, index }))
        .filter(
          ({ row }) =>
            !text(row.metric) &&
            text(row.intent) === 'not_a_change' &&
            text(row.event) === item.event,
        )
        .map(({ index }) => index)
      if (rows.length) {
        rows.forEach((index) => used.add(index))
        cleared.push(item)
        continue
      }
    }
    remaining.push(item)
  }
  usable.forEach((row, index) => {
    if (used.has(index)) return
    remaining.push(
      finding(
        'intent_unused',
        'warn',
        text(row.event),
        'This intent row was added in this change but matches no guard finding, so it ' +
          'clears nothing.',
        'Delete the row, or make its event and metric match the block it was meant to clear.',
      ),
    )
  })
  return { remaining, cleared }
}

const RELABEL_REQUIRED = ['event', 'surface', 'display_name', 'reason', 'date']

export type RelabelContext = {
  hasKey: (name: string) => boolean
  areaNames: ReadonlySet<string>
}

export const relabelProblems = (
  row: Row,
  context: RelabelContext,
): string[] => {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return [`relabel row is not a mapping: ${repr(row)}`]
  }
  const event = row.event
  const problems = RELABEL_REQUIRED.filter((key) => !text(row[key]).trim()).map(
    (key) => `relabel row for ${repr(event)} is missing ${key}`,
  )
  for (const key of RELABEL_REQUIRED) {
    const value = text(row[key])
    if (placeholder(value)) {
      problems.push(
        `relabel row for ${repr(event)} still has the placeholder ${key}: ` +
          repr(value),
      )
    }
  }
  problems.push(
    ...dateProblems(row, `for ${repr(event)} has date`, 'relabel row'),
  )
  if (event && !context.hasKey(text(event))) {
    problems.push(
      `relabel row names ${repr(event)}, which is not in the EVENTS registry`,
    )
  }
  const surface = text(row.surface)
  if (surface && !surface.includes('<') && !context.areaNames.has(surface)) {
    problems.push(
      `relabel row for ${repr(event)} has surface ${repr(surface)}, ` +
        'which is not a nav label or page title slug this repo has',
    )
  }
  return problems
}

export const applyRelabels = (
  findings: readonly Finding[],
  base: LedgerSnapshot,
  head: LedgerSnapshot,
  context: RelabelContext,
): Applied => {
  const key = (row: Row) => JSON.stringify([text(row.event), text(row.surface)])
  const onBase = new Set(relabelRows(base).map(key))
  const added = relabelRows(head).filter((row) => !onBase.has(key(row)))
  const invalid: Finding[] = []
  const validEvents = new Set<string>()
  for (const row of added) {
    const problems = relabelProblems(row, context)
    if (problems.length) {
      invalid.push(
        ...problems.map((problem) =>
          finding(
            'invalid_relabel',
            'warn',
            text(row.event),
            problem,
            'Fix the row in monitored_events.yaml relabels:.',
          ),
        ),
      )
    } else {
      validEvents.add(text(row.event))
    }
  }
  const remaining: Finding[] = []
  const cleared: Finding[] = []
  for (const item of findings) {
    if (item.rule === 'surface_moved' && validEvents.has(item.event))
      cleared.push(item)
    else remaining.push(item)
  }
  return { remaining: [...remaining, ...invalid], cleared }
}

export type Examined = {
  events_compared: number
  okr_legs: number
  files_scanned: number
  sem_copy_date: string | null
  unmatched_path_legs: string[]
  surface_traced: number
  changed_events?: string[]
  choice_judge?: { status: string; candidates: number }
}

export type Report = {
  blocks: Finding[]
  warns: Finding[]
  cleared: Finding[]
  examined: Examined
}

const serializeFinding = (item: Finding) => ({
  rule: item.rule,
  level: item.level,
  event: item.event,
  detail: item.detail,
  fix: item.fix,
  metrics: item.metrics,
})

export const serializeReport = (report: Report) => ({
  status: report.blocks.length ? 'block' : 'pass',
  blocks: report.blocks.map(serializeFinding),
  warns: report.warns.map(serializeFinding),
  cleared: report.cleared.map(serializeFinding),
  examined: report.examined,
})
