/**
 * Weekly surface drift detector (DATA-2531).
 *
 * Finds analytics events whose label (a `surface:` tag, else the name prefix) no longer
 * matches where the code can fire them, grades each finding by how much independent
 * evidence agrees, and records proposals in instrumentation_data/surface_drift.json for
 * the event health console's surface queue. Nothing here writes to Amplitude: triage
 * applies accepted rows through the event-metadata skill.
 *
 * Usage:
 *   npx tsx scripts/analytics-governance/surface-drift.ts run [--no-signals]
 *   npx tsx scripts/analytics-governance/surface-drift.ts dispose <event> --as accepted --reason "..."
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as er from './event-reach'

const here = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(here, '../..')
export const dataDir = path.resolve(
  here,
  '../../packages/runbooks/scripts/python/instrumentation_data',
)

export const surfaceTag = 'surface:'
export const actionable = new Set([
  'moved',
  'moved_then_quiet',
  'stale_area_name',
])

export type ClaimedLabel = { kind: 'tag' | 'prefix'; raw: string }

export const claimedLabel = (
  displayName: string,
  tags: string[],
): ClaimedLabel | null => {
  for (const tag of tags) {
    if (tag.startsWith(surfaceTag) && tag.slice(surfaceTag.length).trim()) {
      return { kind: 'tag', raw: er.slug(tag.slice(surfaceTag.length)) }
    }
  }
  if (displayName.includes(' - ')) {
    return { kind: 'prefix', raw: displayName.split(' - ')[0].trim() }
  }
  return null
}

export const namesMatch = (labelSlug: string, name: string): boolean => {
  const want = labelSlug.split('-')
  const have = name.split('-')
  for (let i = 0; i <= have.length - want.length; i += 1) {
    if (want.every((w, j) => have[i + j] === w)) return true
  }
  return false
}

export type ClassifyOptions = {
  known: er.Area[]
  flowPrefixes: Set<string>
  prefixAreas: Record<string, string>
  count30d: number
}

export const classify = (
  label: ClaimedLabel | null,
  reach: er.Reach | null,
  options: ClassifyOptions,
): string => {
  if (reach === null) return 'unclear'
  if (label === null) return 'unmapped'
  const { kind, raw } = label
  if (kind === 'prefix' && options.flowPrefixes.has(raw)) return 'flow'
  if (reach.dashboardWide) return 'dashboard_wide'
  if (reach.gapFiles.size > 0 || reach.areas.length === 0) return 'unclear'
  const aliased = kind === 'prefix' && raw in options.prefixAreas
  const target = aliased
    ? er.slug(options.prefixAreas[raw])
    : kind === 'tag'
      ? raw
      : er.slug(raw)

  const own = kind === 'prefix' ? er.slug(raw) : raw

  // An alias adds the area it names; the prefix still matches areas it names itself, so
  // one alias can cover a prefix that spans two differently named pages.
  const hits = (area: er.Area): boolean =>
    (aliased && area.names.has(target)) ||
    [...area.names].some((n) => namesMatch(own, n))

  if (reach.areas.some(hits)) return 'consistent'

  const segments = new Set<string>()
  for (const route of reach.liveRoutes) {
    for (const segment of route.split('/')) {
      if (segment && !segment.startsWith('[')) segments.add(segment)
    }
  }
  if (segments.has(target)) return 'stale_area_name'
  if (options.known.some(hits))
    return options.count30d === 0 ? 'moved_then_quiet' : 'moved'
  return kind === 'tag' ? 'stale_area_name' : 'unmapped'
}

export const proposedDisplayName = (
  displayName: string,
  area: er.Area | null,
): string => {
  if (area === null) return ''
  const rest = displayName.includes(' - ')
    ? displayName.split(' - ').slice(1).join(' - ')
    : displayName
  return `${area.label} - ${rest}`
}

/** What an accept would write if the human files a multi-area event under `area`. */
export const areaOption = (
  displayName: string,
  area: er.Area,
  routes: string[],
): Record<string, unknown> => {
  const mine = [...routes]
    .filter(
      (r) => r === area.key || r.startsWith(`${area.key.replace(/\/+$/, '')}/`),
    )
    .sort()
  const option: Record<string, unknown> = {
    area: area.label,
    surface: er.slug(area.label),
    display_name: proposedDisplayName(displayName, area),
    fires_on: mine.length ? `${area.label} (${mine.join(', ')})` : area.label,
    url: mine.length === 1 ? mine[0] : '',
  }
  if (area.names.size > 1) option.surface_options = [...area.names].sort()
  return option
}

export const statePath = path.join(dataDir, 'surface_drift.json')
export const explorerPath = path.resolve(
  here,
  '../../packages/runbooks/surfaces/event-explorer/data/event-explorer.json',
)
export const agreementThreshold = 0.8
export const minAttributed = 10
export const minCoverage = 0.5
export const minUsers = 5
export const openDispositions = new Set(['new', 'open'])
export const dispositions = new Set([
  'accepted',
  'dismissed',
  'open',
  'applied',
])

export type Signal = {
  fires: number
  attributed: number
  on_reached: number
  impersonated: number
  users: number
}

export const coverageOf = (s: Signal): number =>
  s.fires ? s.attributed / s.fires : 0
export const agreementOf = (s: Signal): number =>
  s.attributed ? s.on_reached / s.attributed : 0

// The app's own `Viewed` event carries the page path. Each fire is attributed to the
// latest Viewed by the same user within 30 minutes before it. A modal or client-side step
// may emit no Viewed, which is why coverage is measured and gated, not assumed.
export const signalSql = `
with ev as (
  select user_id, event_type, event_time,
    case when get_json_object(cast(event_properties as string), '$.impersonation') = 'true' then 1 else 0 end imp
  from {table}
  where event_time >= current_date() - interval 60 days and user_id is not null
    and event_type in ({events})),
users as (select event_type, count(distinct user_id) users from ev group by 1),
pv as (
  select user_id, event_time, get_json_object(cast(event_properties as string), '$.path') path
  from {table}
  where event_time >= current_date() - interval 61 days and user_id is not null
    and event_type = 'Viewed'),
j as (
  select ev.event_type, ev.imp, pv.path,
    row_number() over (partition by ev.user_id, ev.event_type, ev.event_time
                       order by pv.event_time desc nulls last) rn
  from ev left join pv on pv.user_id = ev.user_id and pv.event_time <= ev.event_time
    and pv.event_time >= ev.event_time - interval 30 minutes)
select j.event_type, j.path, count(*) n, sum(j.imp) imp, max(users.users) users
from j join users on users.event_type = j.event_type where j.rn = 1 group by 1, 2
`

export type SignalRow = [string, string | null, number, number, number]

export type SignalRowLoader = (names: string[]) => Promise<SignalRow[]>

export const fetchSignalRows: SignalRowLoader = async (names) => {
  const [aeh, dbo] = await Promise.all([
    import('./analytics-event-health'),
    import('./databricks-query'),
  ])
  const quoted = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(',')
  const rows = await dbo.runQuery(
    signalSql.replace('{table}', aeh.STREAM_TABLE).replace('{events}', quoted),
  )
  return rows.map((r) => [
    String(r[0]),
    r[1] === null || r[1] === undefined ? null : String(r[1]),
    Math.trunc(Number(r[2])),
    Math.trunc(Number(r[3] ?? 0)),
    Math.trunc(Number(r[4] ?? 0)),
  ])
}

export const signalsFromRows = (
  rows: SignalRow[],
  reaches: Record<string, er.Reach> | Map<string, er.Reach>,
  areas: er.AreaIndex,
): Record<string, Signal> => {
  const lookup =
    reaches instanceof Map
      ? (name: string) => reaches.get(name)
      : (name: string) => reaches[name]
  const acc: Record<string, number[]> = {}
  for (const [event, pathValue, n, imp, users] of rows) {
    acc[event] = acc[event] ?? [0, 0, 0, 0, 0]
    const totals = acc[event]
    totals[0] += n
    totals[3] += imp
    totals[4] = users
    if (pathValue) {
      totals[1] += n
      const area = areas.areaForPath(pathValue)
      const reach = lookup(event)
      if (area && reach && er.areaKeys(reach).has(area.key)) totals[2] += n
    }
  }
  return Object.fromEntries(
    Object.entries(acc).map(([event, t]) => [
      event,
      {
        fires: t[0],
        attributed: t[1],
        on_reached: t[2],
        impersonated: t[3],
        users: t[4],
      },
    ]),
  )
}

/**
 * Non-fatal by design: without the signal nothing can reach high confidence, and
 * meta.signals says why, so a quiet queue is never read as a clean one.
 */
export const loadSignals = async (
  names: string[],
  reaches: Record<string, er.Reach> | Map<string, er.Reach>,
  areas: er.AreaIndex | null,
  loader: SignalRowLoader = fetchSignalRows,
): Promise<{ signals: Record<string, Signal>; status: string }> => {
  if (names.length === 0) return { signals: {}, status: 'ok (no candidates)' }
  try {
    const rows = await loader(names)
    return {
      signals: signalsFromRows(rows, reaches, areas as er.AreaIndex),
      status: 'ok',
    }
  } catch (exc) {
    const name = (exc as Error)?.name ?? 'Error'
    return {
      signals: {},
      status: `failed: ${name}: ${(exc as Error)?.message ?? ''}`.trim(),
    }
  }
}

export type GitRunner = (...args: string[]) => string

// A whole-file `git show` of the webapp tree runs well past Node's default 1 MB buffer,
// which surfaced as a bare ENOBUFS on the first real run.
export const git: GitRunner = (...args) =>
  execFileSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
  })

// A real `git show` groups every file's hunk under its own `diff --git` header; a test
// double that hands back one file's hunk with no header is still one file.
const diffFiles = (diff: string): string[] => {
  const parts = diff.split('diff --git')
  return parts.length === 1 ? parts : parts.slice(1)
}

const netRemoved = (diff: string, stem: string): boolean => {
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const removed = new RegExp(`^-\\s*import\\b.*\\b${escaped}\\b`, 'gm')
  const added = new RegExp(`^\\+\\s*import\\b.*\\b${escaped}\\b`, 'gm')
  // A reformat can delete and re-add the same import line in one file (e.g. wrapping a
  // named import onto its own line); only a net removal is proof the stem is gone.
  return diffFiles(diff).some(
    (f) => (f.match(removed) ?? []).length > (f.match(added) ?? []).length,
  )
}

export const removalCommit = (
  stems: string[],
  gitRunner: GitRunner = git,
): string | null => {
  let best: { sha: string; day: string } | null = null
  const app = er.APP.replace(/\/+$/, '')
  for (const stem of [...new Set(stems)].sort()) {
    const log = gitRunner('log', '--format=%H %cs', `-S${stem}`, '--', app)
    for (const line of log.split('\n').filter(Boolean)) {
      const [sha, day] = line.split(/\s+/)
      const diff = gitRunner('show', '--format=', '-U0', sha, '--', app)
      if (netRemoved(diff, stem)) {
        if (best === null || day > best.day)
          best = { sha: sha.slice(0, 9), day }
        break
      }
    }
  }
  return best ? `${best.sha} ${best.day}` : null
}

const stems = (reach: er.Reach): string[] =>
  [
    ...new Set(
      [...reach.visited]
        .filter((p) => !er.routeKind(p))
        .map((p) => path.basename(p).replace(/\.[^.]+$/, '')),
    ),
  ]
    .filter((s) => s !== 'index')
    .sort()

export const confidence = (
  verdict: string,
  reach: er.Reach,
  removal: string | null,
  signal: Signal | null,
  okr: boolean,
): string => {
  if (
    verdict !== 'moved' ||
    okr ||
    reach.gapFiles.size > 0 ||
    reach.areas.length !== 1 ||
    !removal
  ) {
    return 'proposed'
  }
  // An area with several names (Win and Serve vocabulary) leaves the slug a human choice.
  if (reach.areas[0].names.size > 1) return 'proposed'
  if (
    signal === null ||
    signal.attributed < minAttributed ||
    coverageOf(signal) < minCoverage ||
    signal.users < minUsers
  ) {
    return 'proposed'
  }
  return agreementOf(signal) >= agreementThreshold ? 'high' : 'proposed'
}

export const buildRow = (
  name: string,
  verdict: string,
  label: ClaimedLabel,
  reach: er.Reach,
  event: Record<string, unknown>,
  removal: string | null,
  signal: Signal | null,
  today: string,
): Record<string, unknown> => {
  const okr = Boolean((event.okr_metrics as unknown[])?.length)
  const single = reach.areas.length === 1 ? reach.areas[0] : null
  const display = String(event.display_name || name)
  const routes = [...reach.liveRoutes].sort()
  const row: Record<string, unknown> = {
    verdict,
    confidence: confidence(verdict, reach, removal, signal, okr),
    claimed: label.raw,
    claimed_kind: label.kind,
    areas: reach.areas.map((a) => a.label),
    area_keys: [...er.areaKeys(reach)].sort(),
    live_routes: routes,
    dead_routes: [...reach.deadRoutes].sort(),
    gap_files: [...reach.gapFiles].sort(),
    removal_commit: removal,
    signal: signal
      ? {
          ...signal,
          coverage: Math.round(coverageOf(signal) * 1000) / 1000,
          agreement: Math.round(agreementOf(signal) * 1000) / 1000,
        }
      : null,
    okr,
    display_name: display,
    proposed_surface: single ? er.slug(single.label) : '',
    proposed_display_name: proposedDisplayName(display, single),
    proposed_fires_on: single ? `${single.label} (${routes.join(', ')})` : '',
    proposed_url: single && routes.length === 1 ? routes[0] : '',
    disposition: 'new',
    dismissed_areas: [],
    reason: '',
    source: 'detector',
    first_seen: today,
    last_seen: today,
    applied_date: '',
  }
  if (single && single.names.size > 1)
    row.surface_options = [...single.names].sort()
  if (reach.areas.length > 1) {
    row.area_options = reach.areas.map((a) => areaOption(display, a, routes))
  }
  return row
}

type Row = Record<string, unknown>

export const merge = (
  prev: Record<string, Row>,
  fresh: Record<string, Row>,
  today: string,
): Record<string, Row> => {
  const out: Record<string, Row> = {}
  for (const [name, freshRow] of Object.entries(fresh)) {
    const old = prev[name]
    const row: Row = { ...freshRow, last_seen: today }
    if (old) {
      row.first_seen = old.first_seen || today
      const kept = old.disposition
      const oldAreas = [...((old.dismissed_areas as string[]) ?? [])].sort()
      const newAreas = [...((row.area_keys as string[]) ?? [])].sort()
      if (
        kept === 'dismissed' &&
        JSON.stringify(oldAreas) === JSON.stringify(newAreas)
      ) {
        row.disposition = 'dismissed'
        row.dismissed_areas = old.dismissed_areas
        row.reason = old.reason ?? ''
      } else if (kept === 'accepted' || kept === 'applied') {
        // The proposed_* fields are the human's decision once accepted or applied, never
        // the detector's fresh guess: otherwise ingestRelabels' idempotency check (which
        // compares against the human proposed_surface) stops matching.
        Object.assign(row, {
          disposition: kept,
          applied_date: old.applied_date ?? '',
          source: old.source ?? 'detector',
          reason: old.reason ?? '',
          proposed_surface: old.proposed_surface ?? '',
          proposed_display_name: old.proposed_display_name ?? '',
          proposed_fires_on: old.proposed_fires_on ?? '',
          proposed_url: old.proposed_url ?? '',
        })
        if (old.chosen_area) row.chosen_area = old.chosen_area
      } else if (kept === 'open') {
        row.disposition = 'open'
        row.reason = old.reason ?? ''
      }
    }
    out[name] = row
  }
  for (const [name, old] of Object.entries(prev)) {
    if (!(name in out) && !openDispositions.has(String(old.disposition)))
      out[name] = { ...old }
  }
  return out
}

export const ingestRelabels = (
  rows: Record<string, Row>,
  relabels: Record<string, unknown>[],
  today: string,
): Record<string, Row> => {
  for (const r of relabels) {
    if (!r || !r.event || !r.surface) continue
    const name = String(r.event)
    const cur = rows[name]
    if (
      cur &&
      cur.disposition === 'applied' &&
      cur.proposed_surface === r.surface
    )
      continue
    const base: Row = cur
      ? { ...cur }
      : {
          verdict: 'relabel',
          confidence: 'proposed',
          first_seen: today,
          area_keys: [],
          dismissed_areas: [],
          applied_date: '',
        }
    Object.assign(base, {
      disposition: 'accepted',
      source: 'relabels',
      proposed_surface: String(r.surface),
      proposed_display_name: String(r.display_name ?? ''),
      reason: String(r.reason ?? ''),
      last_seen: today,
    })
    rows[name] = base
  }
  return rows
}

export const dispose = (
  state: { rows: Record<string, Row> },
  event: string,
  disposition: string,
  reason: string,
  today: string,
  area = '',
): { rows: Record<string, Row> } => {
  if (!dispositions.has(disposition)) {
    throw new Error(
      `disposition must be one of ${[...dispositions].sort().join(', ')}`,
    )
  }
  const row = state.rows[event]
  if (!row) throw new Error(event)
  const options = (row.area_options as Row[]) ?? []
  if (area) {
    if (disposition !== 'accepted') {
      throw new Error(
        '--area picks where an accepted relabel files the event; it needs --as accepted',
      )
    }
    const chosen = options.find(
      (o) => String(o.area).toLowerCase() === area.toLowerCase(),
    )
    if (!chosen) {
      throw new Error(
        `${event} does not fire from ${JSON.stringify(area)}; its areas are ${JSON.stringify(
          options.map((o) => o.area),
        )}`,
      )
    }
    Object.assign(row, {
      proposed_surface: chosen.surface,
      proposed_display_name: chosen.display_name,
      proposed_fires_on: chosen.fires_on,
      proposed_url: chosen.url,
      chosen_area: chosen.area,
    })
    delete row.surface_options
    if (chosen.surface_options) row.surface_options = chosen.surface_options
  } else if (
    disposition === 'accepted' &&
    options.length &&
    !row.proposed_surface
  ) {
    // Accepting without a target would hand event-metadata a relabel with no surface.
    throw new Error(
      `${event} fires from several areas; pass --area, one of ${JSON.stringify(
        options.map((o) => o.area),
      )}`,
    )
  }
  row.disposition = disposition
  if (reason) row.reason = reason
  if (disposition === 'dismissed')
    row.dismissed_areas = [...((row.area_keys as string[]) ?? [])]
  if (disposition === 'applied') row.applied_date = today
  return state
}

export type RunOptions = {
  noSignals: boolean
  today: string
  signalLoader?: SignalRowLoader
  snapshot?: {
    registries: Record<string, Map<string, string>>
    watchlist: Record<string, unknown>
  } & er.SnapshotLike
  explorer?: Record<string, unknown>
  // Where the detector's own state lives; the CLI uses the committed file.
  statePath?: string
  explorerPath?: string
}

export const run = async (
  options: RunOptions,
): Promise<Record<string, unknown>> => {
  let gg: typeof import('./governance-guard') | null = null
  let guardError = ''
  try {
    gg = await import('./governance-guard')
  } catch (exc) {
    guardError = (exc as Error)?.message ?? String(exc)
  }
  const snap =
    options.snapshot ??
    (() => {
      // The guard owns the code-reach snapshot; without it there is no verdict to reach,
      // so name the real reason rather than a bare "unavailable".
      if (!gg)
        throw new Error(
          `governance-guard is unavailable, so no code-reach snapshot can be built: ${guardError}`,
        )
      return gg.buildSnapshot(
        new gg.WorkTree(repoRoot),
      ) as unknown as RunOptions['snapshot']
    })()
  const snapshot = snap as NonNullable<RunOptions['snapshot']>
  const idx = new er.ReachIndex(snapshot, gg?.resolve ?? ((_i, _s) => null))
  const reaches = idx.reachAll()
  const explorer =
    options.explorer ??
    (JSON.parse(
      fs.readFileSync(options.explorerPath ?? explorerPath, 'utf8'),
    ) as Record<string, unknown>)
  const events: Record<string, Record<string, unknown>> = Object.fromEntries(
    ((explorer.events as Record<string, unknown>[]) ?? []).map((e) => [
      String(e.event_type),
      e,
    ]),
  )
  const watch = snapshot.watchlist as Record<string, unknown>
  const flows = new Set((watch.flow_prefixes as string[]) ?? [])
  const aliases = { ...((watch.prefix_areas as Record<string, string>) ?? {}) }
  const known = idx.areas.allAreas()
  const verdicts: Record<string, number> = {}
  const unmapped: Record<string, number> = {}
  const candidates: Record<
    string,
    {
      verdict: string
      label: ClaimedLabel
      reach: er.Reach
      event: Record<string, unknown>
    }
  > = {}
  for (const name of [...snapshot.registries.web.keys()].sort()) {
    const ev = events[name] ?? {}
    const r = reaches.get(name) ?? null
    const label = claimedLabel(
      String(ev.display_name || name),
      (ev.tags as string[]) ?? [],
    )
    const v = classify(label, r, {
      known,
      flowPrefixes: flows,
      prefixAreas: aliases,
      count30d: Math.trunc(Number(ev.count_30d ?? 0)),
    })
    verdicts[v] = (verdicts[v] ?? 0) + 1
    if (v === 'unmapped' && label)
      unmapped[label.raw] = (unmapped[label.raw] ?? 0) + 1
    if (actionable.has(v) && label && r)
      candidates[name] = { verdict: v, label, reach: r, event: ev }
  }

  let signals: Record<string, Signal> = {}
  let status: string
  if (options.noSignals) {
    status = 'skipped (--no-signals)'
  } else {
    const loaded = await loadSignals(
      Object.keys(candidates).sort(),
      reaches,
      idx.areas,
      options.signalLoader,
    )
    signals = loaded.signals
    status = loaded.status
  }

  const fresh: Record<string, Row> = {}
  for (const [name, { verdict, label, reach, event }] of Object.entries(
    candidates,
  )) {
    const okr = Boolean((event.okr_metrics as unknown[])?.length)
    const wantsProof =
      verdict === 'moved' &&
      reach.areas.length === 1 &&
      reach.gapFiles.size === 0 &&
      !okr
    fresh[name] = buildRow(
      name,
      verdict,
      label,
      reach,
      event,
      wantsProof ? removalCommit(stems(reach)) : null,
      signals[name] ?? null,
      options.today,
    )
  }
  // The previous run's file is the detector's own state: a ruling on a row survives until
  // the areas under it change.
  const priorFile = options.statePath ?? statePath
  const prev = fs.existsSync(priorFile)
    ? (JSON.parse(fs.readFileSync(priorFile, 'utf8')) as {
        rows?: Record<string, Row>
      })
    : {}
  const rows = ingestRelabels(
    merge(prev.rows ?? {}, fresh, options.today),
    (watch.relabels as Record<string, unknown>[]) ?? [],
    options.today,
  )
  const sortKeys = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)))
  return {
    run_date: options.today,
    meta: {
      web_events: snapshot.registries.web.size,
      traced: reaches.size,
      backend_not_examined: snapshot.registries.api.size,
      verdicts: sortKeys(verdicts),
      unmapped_prefixes: sortKeys(unmapped),
      signals: status,
      thresholds: {
        agreement: agreementThreshold,
        min_attributed: minAttributed,
        min_coverage: minCoverage,
        min_users: minUsers,
        dashboard_wide_areas: er.DASHBOARD_WIDE_AREAS,
      },
    },
    rows: sortKeys(rows),
  }
}

const todayIso = (): string => new Date().toISOString().slice(0, 10)

// The detector's own state file used to be written by json.dumps(sort_keys=True); a stable
// key order keeps the committed diff to the rows that actually changed.
const sortedJson = (value: unknown): string => {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort)
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, inner]) => [key, sort(inner)]),
      )
    }
    return v
  }
  return `${JSON.stringify(sort(value), null, 1)}\n`
}

export type MainOptions = {
  statePath?: string
  runner?: typeof run
}

export const main = async (
  argv: string[] = process.argv.slice(2),
  options: MainOptions = {},
): Promise<number> => {
  const [command, ...rest] = argv
  const today = todayIso()
  const stateFile = options.statePath ?? statePath
  const runner = options.runner ?? run
  if (command === 'run') {
    const state = await runner({
      noSignals: rest.includes('--no-signals'),
      today,
    })
    fs.writeFileSync(stateFile, sortedJson(state))
    const meta = state.meta as Record<string, unknown>
    const rows = state.rows as Record<string, Row>
    const openRows = Object.entries(rows)
      .filter(([, row]) => openDispositions.has(String(row.disposition)))
      .map(([name]) => name)
    const high = openRows.filter((n) => rows[n].confidence === 'high')
    process.stdout.write(
      `traced ${String(meta.traced)}/${String(meta.web_events)} webapp events; ` +
        `${String(meta.backend_not_examined)} backend not examined\n`,
    )
    process.stdout.write(`verdicts: ${JSON.stringify(meta.verdicts)}\n`)
    process.stdout.write(
      `open proposals: ${openRows.length} (${high.length} high); signals: ${String(meta.signals)}\n`,
    )
    const signalStatus = String(meta.signals)
    if (!signalStatus.startsWith('ok') && !signalStatus.startsWith('skipped')) {
      process.stdout.write(
        '::warning::surface drift ran without the page-path signal, so nothing can be ' +
          `high: ${signalStatus}\n`,
      )
    }
    if (Object.keys(meta.unmapped_prefixes as Record<string, number>).length) {
      process.stdout.write(
        `unmapped prefixes: ${JSON.stringify(meta.unmapped_prefixes)}\n`,
      )
    }
    return 0
  }
  if (command === 'dispose') {
    const event = rest[0]
    let disposition = ''
    let reason = ''
    let area = ''
    for (let i = 1; i < rest.length; i += 1) {
      if (rest[i] === '--as') {
        disposition = rest[i + 1]
        i += 1
      } else if (rest[i] === '--reason') {
        reason = rest[i + 1]
        i += 1
      } else if (rest[i] === '--area') {
        area = rest[i + 1]
        i += 1
      }
    }
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as {
      rows: Record<string, Row>
    }
    dispose(state, event, disposition, reason, today, area)
    fs.writeFileSync(stateFile, sortedJson(state))
    process.stdout.write(
      `${event}: ${disposition}${area ? ` under ${area}` : ''}\n`,
    )
    return 0
  }
  process.stderr.write(`unknown command: ${command ?? '(none)'}\n`)
  return 2
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().then((code) => process.exit(code))
}
