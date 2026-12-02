/**
 * Assemble the consumer-facing event-state table (DATA-2052, sub-ticket A).
 *
 * Joins the Amplitude event catalog (Databricks), the git-provenance CSV, and the SOP
 * status derived by `analytics-event-health`'s reconcile into one ordered,
 * output-agnostic list of row dicts. The explorer snapshot consumes buildRows()'s output;
 * the status column is byte-identical to the health monitor's because both go through
 * reconcile/classifyStatus.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as aeh from './analytics-event-health'
import * as br from './behavior-registry'
import * as sem from './sem-anchors'
import { runQuery as defaultRunQuery } from './databricks-query'

const here = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(here, '../..')
export const pythonDir = path.join(repoRoot, 'packages/runbooks/scripts/python')
export const dataDir = path.join(pythonDir, 'instrumentation_data')

// Read through the mart_analytics exposure so access is granted at the mart schema.
export const catalogTable =
  'goodparty_data_catalog.mart_analytics.amplitude_event_catalog'
export const eventStateSql = `
select event_type, govern_display_name, family, first_seen_date, last_seen_date,
       event_count, event_count_30d, govern_description, govern_tags
from ${catalogTable}
`

// 24 columns, render order. Identity and meaning first, firing reality next, governance
// and provenance last: the sheet's readers are mostly non-engineers confirming that an
// event is the one they mean (DATA-2426). `event` renders the Amplitude display name when
// one is set, so it can diverge from the name in code; `event_type` carries the ingested
// name so a reader can still map a row back to the string in the codebase, the provenance
// CSV, and HubSpot — but it duplicates `event` for 99.3% of rows, so it sits right.
export const columns = [
  'event',
  'description',
  'where_it_fires',
  'url',
  'status',
  'last_seen_date',
  'event_count_30d',
  'event_count',
  'first_seen_date',
  'family',
  'tags',
  'questions',
  'okr',
  'watchlist_status',
  'event_type',
  'declared_intent',
  'intent_date',
  'supersession',
  'instrumented_pr',
  'instrumented_date',
  'instrumented_author_email',
  'retired_pr',
  'retired_date',
  'retired_author_email',
] as const

export type DataRow = Record<string, unknown>
export type RunQuery = (sql: string) => Promise<DataRow[]>

// govern_tags is array<string> in the catalog (returned as a numpy ndarray by the
// Databricks connector). Render as a comma list; blank for null/empty.
export const formatTags = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' && Number.isNaN(value)) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && Symbol.iterator in value) {
    const items = Array.from(value as Iterable<unknown>)
      .map((v) => String(v))
      .filter((v) => v !== '')
    return items.join(', ')
  }
  return String(value)
}

const blank = (value: unknown): unknown =>
  value === null || value === undefined ? '' : value

const num = (value: unknown): unknown => {
  if (value === null || value === undefined) return 0
  if (typeof value === 'number' && Number.isNaN(value)) return 0
  return value
}

export const anchorState = path.join(dataDir, 'event_anchors.json')
// The monitor's own constants are relative to the python scripts dir; resolve them here so
// the assembler works from any cwd.
export const defaultCodeCsv = path.join(
  dataDir,
  'amplitude_event_provenance.csv',
)
export const defaultWatchlist = path.join(pythonDir, 'monitored_events.yaml')

/**
 * `{eventType: anchor}` for the rows a reviewer accepted in the one-time 2026-09
 * backfill. Govern is the source of truth for `fires_on`/`url`; buildRows only reaches
 * for an anchor where Govern carries nothing. The file is frozen: nothing drafts new
 * rows (DATA-2718), so events added since have a location only if Govern does.
 */
export const acceptedAnchors = (
  statePath?: string,
): Record<string, DataRow> => {
  const file = statePath ?? anchorState
  if (!fs.existsSync(file)) return {}
  const state = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
    string,
    DataRow
  >
  return Object.fromEntries(
    Object.entries(state).filter(
      ([, entry]) => entry?.disposition === 'accepted',
    ),
  )
}

/**
 * `{eventType: sorted questions it helps answer}`, shown on the event's own row so
 * "why do we track this" is answered where people already look.
 */
export const questionsByEvent = (
  behaviors: DataRow[],
): Record<string, string[]> => {
  const out: Record<string, Set<string>> = {}
  for (const b of behaviors) {
    const qs = new Set<string>()
    if (b.question) qs.add(String(b.question))
    for (const a of (b.answers as unknown[]) ?? []) qs.add(String(a))
    for (const name of br.instrumentingEvents(b)) {
      out[name] = out[name] ?? new Set()
      for (const q of qs) out[name].add(q)
    }
  }
  return Object.fromEntries(
    Object.entries(out).map(([name, qs]) => [name, [...qs].sort()]),
  )
}

/**
 * Project reconcile records + catalog + provenance into `columns` rows, most-recently
 * touched-in-code first (rows with no provenance date sort last; 30d volume breaks ties).
 */
export const buildRows = (
  records: DataRow[],
  catalogByType: Record<string, DataRow>,
  codeMap: Record<string, DataRow>,
  questionsByType?: Record<string, string[]>,
  anchorsByType?: Record<string, DataRow>,
): DataRow[] => {
  const rows: DataRow[] = []
  for (const rec of records) {
    const eventType = String(rec.event_type)
    const cat = catalogByType[eventType] ?? {}
    const prov = codeMap[eventType] ?? {}
    const gpmeta = (rec.gpmeta as DataRow) ?? {}
    const anchor = anchorsByType?.[eventType] ?? {}
    let supersession = String(gpmeta.supersession ?? '').trim()
    if (supersession.toLowerCase() === 'original') supersession = ''
    const intentMap: Record<string, string> = {
      in_use: 'in use',
      not_in_use: 'not in use',
    }
    rows.push({
      event: cat.govern_display_name || eventType,
      description: blank(gpmeta.purpose),
      where_it_fires: blank(gpmeta.fires_on || anchor.fires_on),
      url: blank(gpmeta.url || anchor.url),
      status: rec.status,
      last_seen_date: blank(cat.last_seen_date),
      event_count_30d: num(cat.event_count_30d ?? rec.event_count_30d ?? 0),
      event_count: num(cat.event_count ?? 0),
      first_seen_date: blank(cat.first_seen_date),
      family: blank(rec.family || cat.family),
      tags: formatTags(cat.govern_tags),
      questions: (questionsByType?.[eventType] ?? []).join('; '),
      okr: blank(rec.okr),
      watchlist_status: rec.watchlist_status ?? '—',
      event_type: eventType,
      declared_intent: intentMap[String(gpmeta.intent)] ?? '',
      intent_date: blank(gpmeta.intent_date),
      supersession,
      instrumented_pr: blank(prov.instrumented_pr),
      instrumented_date: blank(prov.instrumented_date),
      instrumented_author_email: blank(prov.instrumented_author_email),
      retired_pr: blank(prov.retired_pr),
      retired_date: blank(prov.retired_date),
      retired_author_email: blank(prov.retired_author_email),
      _sort_date: prov.last_code_change_date ?? '',
    })
  }
  rows.sort((a, b) => {
    const da = String(a._sort_date ?? '')
    const db = String(b._sort_date ?? '')
    if (da !== db) return da < db ? 1 : -1
    return Number(b.event_count_30d) - Number(a.event_count_30d)
  })
  for (const row of rows) delete row._sort_date
  return rows
}

export const fetchCatalog = async (
  runQuery: RunQuery = defaultRunQuery,
): Promise<DataRow[]> => runQuery(eventStateSql)

export type AssembleOptions = {
  runQuery?: RunQuery
  codeCsv?: string
  anchorsPath?: string
  anchors?: sem.AnchorMap | null
  // Injected so a test can make the semantic-layer read fail without a network call.
  semRead?: sem.SemReader
}

/**
 * Load the catalog + provenance, derive status via the shared reconcile, and project into
 * the 24-column table. `weeklyRows: []` skips the monitor's anomaly query — irrelevant to
 * this surface — while still yielding the authoritative status for every event.
 * `anchorsPath` overrides the accepted-anchor state the `where_it_fires`/`url` fallback
 * reads (DATA-2426). `anchors` maps metric -> [Leg, ...] from the semantic layer
 * (DATA-2421); absent means a live read, so the `okr` column is stamped from the same
 * declaration the health monitor watches rather than a hand-typed label.
 */
export const assemble = async (
  today: Date | string,
  options: AssembleOptions = {},
): Promise<{ rows: DataRow[]; meta: Record<string, unknown> }> => {
  const catalog = await fetchCatalog(options.runQuery ?? defaultRunQuery)
  const codeMap = aeh.loadCodeAxis(options.codeCsv ?? defaultCodeCsv)
  let anchors = options.anchors
  if (anchors === undefined || anchors === null) {
    const loaded = await sem.loadAnchors(null, options.semRead)
    anchors = loaded.anchors
    // A blank okr column looks identical whether nothing is anchored or the read failed,
    // so say which one happened where the sheet step's log will show it.
    for (const problem of loaded.problems) {
      process.stderr.write(`event_state_assembler: ${problem}\n`)
    }
  }
  const okrByEvent: Record<string, string> = {}
  for (const [metric, legs] of Object.entries(anchors)) {
    for (const leg of legs) if (leg.watched) okrByEvent[leg.key] = metric
  }
  const [families, watchlistEvents, dismissedEvents] =
    aeh.loadMonitoredEvents(defaultWatchlist)
  const reconciled = aeh.reconcile(
    catalog as aeh.CatalogEvent[],
    [],
    codeMap,
    today instanceof Date ? today : new Date(`${today}T00:00:00Z`),
    { watchlistEvents, watchedFamilies: families, dismissedEvents, okrByEvent },
  )
  const catalogByType = Object.fromEntries(
    catalog.map((row) => [String(row.event_type), row]),
  )
  const behaviors = br.loadBehaviors(defaultWatchlist)
  const rows = buildRows(
    reconciled.records as unknown as DataRow[],
    catalogByType,
    codeMap as Record<string, DataRow>,
    questionsByEvent(behaviors as unknown as DataRow[]),
    acceptedAnchors(options.anchorsPath),
  )
  return {
    rows,
    meta: {
      refreshed_at: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
      event_count: rows.length,
      provenance_path: String(options.codeCsv ?? defaultCodeCsv),
    },
  }
}
