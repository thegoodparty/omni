import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse as parseCsv } from 'csv-parse/sync'
import { load as loadYaml } from 'js-yaml'
import {
  type Finding as AlignmentFinding,
  align,
  intentFindings,
  loadDismissals,
  renderSection as renderAlignmentSection,
  slackItems as alignmentSlackItems,
} from './anchor-alignment'
import { loadBehaviors, surfaceKey } from './behavior-registry'
import { runQuery as databricksRunQuery } from './databricks-query'
import { buildItems, runTriage } from './digest-triage'
import {
  type GapRunData,
  postDigest,
  shouldPost,
  CHANNEL_ENV as SLACK_CHANNEL_ENV,
  TOKEN_ENV as SLACK_TOKEN_ENV,
} from './event-state-slack'
import {
  type LatchState,
  type Week,
  addDays,
  isoDate,
  startOfWeek,
  updateLatches,
  warehouseLastLoaded,
} from './okr-latch'
import { Leg, loadAnchors } from './sem-anchors'

export const CATALOG = 'goodparty_data_catalog'
export const CATALOG_TABLE = `${CATALOG}.mart_analytics.amplitude_event_catalog`
export const STREAM_TABLE = `${CATALOG}.mart_analytics.amplitude_events`
export const DATA_DIR = join('instrumentation_data')

export const CODE_CSV = join(DATA_DIR, 'amplitude_event_provenance.csv')
export const WATCHLIST = 'monitored_events.yaml'
export const DEFAULT_STATE = join(DATA_DIR, 'analytics_event_health_state.json')
export const DEFAULT_LOG = join(DATA_DIR, 'analytics-event-health-log.md')

export const DORMANT_DAYS = 30
export const ORPHAN_GRACE_DAYS = 2
export const NEVER_OBSERVED_GRACE_DAYS = 30
export const RETIREMENT_FLOOR_PCT = 0.05
export const ABSOLUTE_FLOOR = 5
export const MIN_BASELINE_WEEKS = 5
export const PROPOSAL_WINDOW_DAYS = 90

export const ELEVATED_FAMILIES = new Set(['win_onboarding'])
export const ELEVATED_FAMILY_PREFIXES = ['win_compliance_or']
export const ELEVATION_TEXT =
  /onboard|activat|getting started|welcome|sign ?up|registration|compliant/i
export const SYSTEM_FAMILIES = new Set([
  'amplitude_autotrack',
  'session_or_browser',
])
export const SYSTEM_NAME =
  /^gtm\.|^\[Amplitude\]|^\[AI Visibility\]|^Viewed \/|^page$|^page_view$|^page viewed$|^screen$|^likelihood-to-cancel$/i
export const GPMETA = /<!--\s*gp-meta\s*-->([\s\S]*?)<!--\s*\/gp-meta\s*-->/

export const CATALOG_SQL = `
select event_type, family, is_win, first_seen_date, last_seen_date,
       event_count, event_count_30d, govern_description, in_govern_taxonomy,
       govern_product, product_label_conflict
from ${CATALOG_TABLE}
`

export const WEEKLY_SQL = `
select event_type,
       date_trunc('week', cast(event_time as date)) as week_start,
       count(*) as n
from ${STREAM_TABLE}
where cast(event_time as date) >= date_sub(current_date(), 63)
  and event_type is not null
group by event_type, date_trunc('week', cast(event_time as date))
`

export const LATCHED_STATUS = 'okr_anchor_dormant'

export const PRIORITY_RANK_MAX = 7
export const CHANGES_NAME_CAP = 15
export const PROPOSAL_CAP = 15

const DAY_MS = 86_400_000

export type QueryValue = string | number | boolean | Date | null | undefined
export type QueryResultRow = Record<string, QueryValue>
export type QueryRunner = (sql: string) => Promise<QueryResultRow[]>

export type CodeRow = Record<string, string | number | null | undefined>
export type CodeAxis = Record<string, CodeRow>

export type Anomaly = { current: number; baseline: number }

export type GpMeta = {
  intent: 'in_use' | 'not_in_use' | null
  intent_date: string | null
  supersession: string | null
  purpose: string | null
  fires_on: string | null
  url: string | null
}

export type CatalogEvent = {
  event_type: string
  family: string | null
  is_win?: boolean
  first_seen_date?: Date | string | null
  last_seen_date?: Date | string | null
  event_count?: number
  event_count_30d?: number | string | null
  govern_description?: string | null
  in_govern_taxonomy?: boolean
  govern_product?: string | null
  product_label_conflict?: boolean
}

export type WeeklyRow = {
  event_type: string
  week_start: Date | string
  n: number | string
}

export type EventRecord = {
  event_type: string
  family: string | null
  status: string
  elevated: boolean
  on_watchlist: boolean
  okr: string | null
  okr_base: boolean
  event_count_30d: number
  last_seen_date: Date | null
  anomaly: Anomaly | null
  instrumented_pr: string | null
  call_site_count: number | null
  call_site_retired_date: string | null
  divergence: string | null
  gpmeta: GpMeta | null
  has_description: boolean | null
  rank: number
  instrumented_date?: Date | null
  in_grace?: boolean
  latched?: boolean
  watchlist_status?: string
}

export type Proposal = {
  event_type: string
  family: string | null
  first_seen_date: Date
}

export type LabelFinding = {
  event_type: string
  kind: 'no_product_label' | 'product_label_conflict'
  family: string | null
  first_seen_date: Date | null
}

export type RemovalProposal = {
  event_type: string
  reason: string
  retired_date: Date
}

export type MetadataCoverage = {
  scored: number
  with_description: number
  elevated_missing: string[]
  other_missing_count: number
}

export type Changes = {
  new: string[]
  resolved: string[]
  still_open: string[]
  escalated: string[]
}

export type HealthResult = {
  run_date: Date
  current_week_basis: string
  total_events: number
  status_counts: Record<string, number>
  metadata_coverage: MetadataCoverage | null
  proposals: Proposal[]
  label_findings: LabelFinding[]
  unneeded_proposal_count: number
  removal_proposals: RemovalProposal[]
  flagged: EventRecord[]
  records: EventRecord[]
  never_observed_in_grace: string[]
  latches?: LatchState
  anchor_problems?: string[]
  warehouse_lag_problems?: string[]
  anchor_alignment?: AlignmentFinding[]
  okr_markers_unavailable?: boolean
  new_removal_proposals?: string[]
}

export type ReconcileOptions = {
  watchlistEvents?: Iterable<string>
  watchedFamilies?: Iterable<string>
  dismissedEvents?: Iterable<string>
  okrByEvent?: Record<string, string>
  watchedRows?: Iterable<string>
  keptEvents?: Iterable<string>
  okrEvents?: Iterable<string>
}

export const utcDate = (value: Date | string): Date => {
  if (value instanceof Date) {
    return new Date(
      Date.UTC(
        value.getUTCFullYear(),
        value.getUTCMonth(),
        value.getUTCDate(),
      ),
    )
  }
  const [year, month, day] = value.slice(0, 10).split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

export const toDate = (value: QueryValue): Date | null => {
  if (!value) return null
  if (value instanceof Date) return utcDate(value)
  const text = String(value).slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new Error(`not an ISO date: ${String(value)}`)
  }
  return utcDate(text)
}

const dateOrNone = (value: QueryValue): Date | null => {
  try {
    return toDate(value)
  } catch {
    return null
  }
}

const daysBetween = (later: Date, earlier: Date): number =>
  Math.round((utcDate(later).getTime() - utcDate(earlier).getTime()) / DAY_MS)

const round1 = (value: number): number => Math.round(value * 10) / 10

const prose = (text: string): string | null => {
  const joined = text
    .split('<!--')[0]
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
  return joined || null
}

const stripSep = (value: string): string =>
  value.trimEnd().replace(/\|$/, '').trimEnd()

const lineMatch = (
  block: string,
  pattern: string,
): RegExpMatchArray | null =>
  new RegExp(`^\\s*${pattern}[^\\n]*`, 'im').exec(block)

export const parseGpmeta = (description: string | null): GpMeta | null => {
  if (!description || !description.trim()) return null
  const match = GPMETA.exec(description)
  if (!match) {
    return {
      intent: null,
      intent_date: null,
      supersession: null,
      purpose: prose(description),
      fires_on: null,
      url: null,
    }
  }
  const block = match[1]
  let statusLine = lineMatch(block, 'not in use')
  let intent: 'in_use' | 'not_in_use' | null = null
  if (statusLine) {
    intent = 'not_in_use'
  } else {
    statusLine = lineMatch(block, 'in use')
    if (statusLine) intent = 'in_use'
  }
  const intentDate = statusLine
    ? /\d{4}-\d{2}-\d{2}/.exec(statusLine[0])
    : null
  const sup = /^\s*supersession\s*:\s*(.+)$/im.exec(block)
  const firesOn = /^\s*fires_on\s*:\s*(.+)$/im.exec(block)
  const url = /^\s*url\s*:\s*(.+)$/im.exec(block)

  let purpose: string | null = null
  for (const raw of block.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (/^(supersession|in use|not in use|change-set)\b/i.test(line)) continue
    if (/^(fires_on|url)\s*:/i.test(line)) continue
    purpose = stripSep(line)
    break
  }
  if (purpose === null) {
    purpose = prose(`${description.slice(0, match.index)} ${description.slice(match.index + match[0].length)}`)
  }
  return {
    intent,
    intent_date: intentDate ? intentDate[0] : null,
    supersession: sup ? stripSep(sup[1]) : null,
    purpose,
    fires_on: firesOn ? stripSep(firesOn[1]) : null,
    url: url ? stripSep(url[1]) : null,
  }
}

export const isSystem = (
  family: string | null,
  eventType: string | null,
): boolean => {
  if (family && SYSTEM_FAMILIES.has(family)) return true
  return SYSTEM_NAME.test(eventType ?? '')
}

export const hasDescription = (description: string | null): boolean =>
  Boolean(description && description.trim())

export const isElevated = (
  family: string | null,
  eventType: string | null,
  description: string | null,
  onWatchlist = false,
): boolean => {
  if (onWatchlist) return true
  if (family && ELEVATED_FAMILIES.has(family)) return true
  if (family && ELEVATED_FAMILY_PREFIXES.some((p) => family.startsWith(p))) {
    return true
  }
  return ELEVATION_TEXT.test(`${eventType ?? ''} ${description ?? ''}`)
}

export const detectAnomaly = (weeks: Week[]): Anomaly | null => {
  if (weeks.length < MIN_BASELINE_WEEKS) return null
  const current = weeks[weeks.length - 1][1]
  const baselineVals = weeks
    .slice(-MIN_BASELINE_WEEKS, -1)
    .map(([, n]) => n)
  const baseline = baselineVals.reduce((sum, n) => sum + n, 0) / baselineVals.length
  if (baseline <= 0) return null
  const drop =
    baseline < ABSOLUTE_FLOOR
      ? current === 0
      : current < RETIREMENT_FLOOR_PCT * baseline
  return drop ? { current, baseline: round1(baseline) } : null
}

const NON_EVIDENCE_COLS = ['event_type', 'event_type_slug', 'updated_at']

export const hasCodeProvenance = (row: CodeRow): boolean =>
  Object.entries(row).some(
    ([key, value]) =>
      !NON_EVIDENCE_COLS.includes(key) && value !== null && value !== undefined &&
      value !== '',
  )

export const classifyStatus = (input: {
  inCode: boolean | null
  firingRecent: boolean
  retiredDate: Date | null
  lastSeenDate: Date | null
  today: Date
}): string => {
  const { inCode, firingRecent, retiredDate, lastSeenDate, today } = input
  if (inCode === null) return 'code_unknown'
  if (retiredDate === null) return firingRecent ? 'active' : 'dormant'
  const firedAfterRetirement =
    lastSeenDate === null ||
    daysBetween(lastSeenDate, retiredDate) > ORPHAN_GRACE_DAYS
  if (firingRecent && firedAfterRetirement) return 'orphaned_firing'
  return daysBetween(today, retiredDate) <= DORMANT_DAYS
    ? 'deprecating'
    : 'retired'
}

export const divergence = (
  gpmeta: GpMeta | null,
  status: string,
  firingRecent: boolean,
  lastSeenDate: Date | null = null,
): string | null => {
  if (!gpmeta) return null
  if (gpmeta.intent === 'in_use' && (status === 'retired' || status === 'deprecating')) {
    return 'declared in-use but code removed + quiet'
  }
  if (gpmeta.intent === 'not_in_use' && firingRecent) {
    const intentDate = toDate(gpmeta.intent_date)
    if (
      intentDate === null ||
      lastSeenDate === null ||
      daysBetween(lastSeenDate, intentDate) > ORPHAN_GRACE_DAYS
    ) {
      return 'declared not-in-use but still firing'
    }
  }
  return null
}

export const rankRecord = (record: {
  status: string
  elevated: boolean
  anomaly: Anomaly | null
  divergence: string | null
  call_site_count: number | null
  latched?: boolean
  in_grace?: boolean
}): number => {
  const div = record.divergence ?? ''
  if (record.latched) return 0
  if (record.status === 'orphaned_firing' || div.endsWith('still firing')) {
    return 1
  }
  if (
    record.call_site_count === 0 &&
    (record.status === 'active' || record.status === 'dormant')
  ) {
    return 2
  }
  if (record.anomaly && record.status === 'active' && record.elevated) return 3
  if (
    record.anomaly &&
    ['active', 'system', 'code_unknown'].includes(record.status)
  ) {
    return 4
  }
  if (div.startsWith('declared')) return 5
  if (record.status === 'dormant' && record.elevated) return 6
  if (record.status === 'instrumented_never_observed') {
    return record.in_grace ? 99 : 7
  }
  if (record.status === 'dormant') return 8
  return 99
}

export const CAUSE_LABELS: Record<string, string> = {
  okr_anchor_dormant: 'OKR anchor dormant',
  orphaned_firing: 'declared not-in-use, still firing',
  call_site_removed: 'call sites removed',
  anomaly_drop: 'anomaly drop',
  intent_divergence: 'intent divergence',
  dormant_elevated: 'dormant, elevated',
  never_observed: 'instrumented, never observed',
  dormant: 'dormant',
}

const RANK_CAUSE: Record<number, string> = {
  1: 'orphaned_firing',
  3: 'anomaly_drop',
  4: 'anomaly_drop',
  5: 'intent_divergence',
  6: 'dormant_elevated',
  7: 'never_observed',
  8: 'dormant',
}

export const causeKey = (record: EventRecord): string => {
  if (record.latched) return 'okr_anchor_dormant'
  if (record.rank === 2) {
    return `call_site_removed@${record.call_site_retired_date || 'unknown'}`
  }
  return RANK_CAUSE[record.rank] ?? 'dormant'
}

export const causeLabel = (cause: string): string => {
  const [base, qualifier] = cause.split('@')
  const label = CAUSE_LABELS[base] ?? base
  return qualifier ? `${label} on ${qualifier}` : label
}

export type Cluster = {
  cause: string
  label: string
  rank: number
  events: string[]
  elevated: string[]
  count: number
}

export const clusterFlagged = (records: EventRecord[]): Cluster[] => {
  const groups = new Map<string, Cluster>()
  for (const record of records) {
    const cause = causeKey(record)
    let group = groups.get(cause)
    if (!group) {
      group = {
        cause,
        label: causeLabel(cause),
        rank: record.rank,
        events: [],
        elevated: [],
        count: 0,
      }
      groups.set(cause, group)
    }
    group.rank = Math.min(group.rank, record.rank)
    group.events.push(record.event_type)
    if (record.elevated) group.elevated.push(record.event_type)
  }
  const clusters = [...groups.values()]
  for (const group of clusters) {
    group.events.sort()
    group.elevated.sort()
    group.count = group.events.length
  }
  return clusters.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.count - a.count ||
      (a.cause < b.cause ? -1 : a.cause > b.cause ? 1 : 0),
  )
}

export const weeklySeries = (
  rows: Iterable<WeeklyRow>,
  currentMonday: Date,
): Record<string, Week[]> => {
  const byEvent = new Map<string, Map<number, Week>>()
  for (const row of rows) {
    if (!row || row.event_type === undefined || row.event_type === null) continue
    const week = toDate(row.week_start)
    if (!week) continue
    if (week.getTime() >= currentMonday.getTime()) continue
    let weeks = byEvent.get(row.event_type)
    if (!weeks) {
      weeks = new Map()
      byEvent.set(row.event_type, weeks)
    }
    weeks.set(week.getTime(), [week, Number(row.n)])
  }
  const out: Record<string, Week[]> = {}
  for (const [event, weeks] of byEvent) {
    out[event] = [...weeks.values()].sort(
      (a, b) => a[0].getTime() - b[0].getTime(),
    )
  }
  return out
}

export const proposeWatchlistAdditions = (
  catalog: CatalogEvent[],
  code: CodeAxis,
  watchedFamilies: Iterable<string>,
  watchlistEvents: Iterable<string>,
  today: Date,
  windowDays = PROPOSAL_WINDOW_DAYS,
  dismissedEvents: Iterable<string> = [],
): Proposal[] => {
  const families = new Set(watchedFamilies)
  const watched = new Set(watchlistEvents)
  const dismissed = new Set(dismissedEvents)
  const cutoff = addDays(today, -windowDays)
  const out: Proposal[] = []
  for (const row of catalog) {
    const eventType = row.event_type
    const family = row.family ?? null
    if (!family || !families.has(family) || watched.has(eventType)) continue
    if (dismissed.has(eventType)) continue
    if (isSystem(family, eventType)) continue
    if (Number(row.event_count_30d || 0) <= 0) continue
    const crow = code[eventType]
    if (crow && toDate(crow.retired_date ?? null)) continue
    const firstSeen = toDate(row.first_seen_date ?? null)
    if (firstSeen === null || firstSeen.getTime() < cutoff.getTime()) continue
    out.push({ event_type: eventType, family, first_seen_date: firstSeen })
  }
  return out.sort((a, b) => {
    const byDate = b.first_seen_date.getTime() - a.first_seen_date.getTime()
    if (byDate !== 0) return byDate
    return a.event_type < b.event_type ? 1 : a.event_type > b.event_type ? -1 : 0
  })
}

export const labelFindings = (
  catalog: CatalogEvent[],
  today: Date,
  dismissedEvents: Iterable<string> = [],
  windowDays = PROPOSAL_WINDOW_DAYS,
): LabelFinding[] => {
  const dismissed = new Set(dismissedEvents)
  const cutoff = addDays(today, -windowDays)
  const out: LabelFinding[] = []
  for (const row of catalog) {
    const eventType = row.event_type
    const family = row.family ?? null
    if (dismissed.has(eventType)) continue
    const firstSeen = toDate(row.first_seen_date ?? null)
    let kind: LabelFinding['kind']
    if (row.product_label_conflict) {
      kind = 'product_label_conflict'
    } else if (
      family === 'other' &&
      !row.govern_product &&
      !isSystem(family, eventType) &&
      Number(row.event_count_30d || 0) > 0 &&
      firstSeen !== null &&
      firstSeen.getTime() >= cutoff.getTime()
    ) {
      kind = 'no_product_label'
    } else {
      continue
    }
    out.push({ event_type: eventType, kind, family, first_seen_date: firstSeen })
  }
  const ordinal = (value: Date) => Math.floor(value.getTime() / DAY_MS)
  return out.sort((a, b) => {
    const aConflict = a.kind === 'product_label_conflict' ? 0 : 1
    const bConflict = b.kind === 'product_label_conflict' ? 0 : 1
    if (aConflict !== bConflict) return aConflict - bConflict
    const aOrd = a.first_seen_date ? ordinal(a.first_seen_date) : 0
    const bOrd = b.first_seen_date ? ordinal(b.first_seen_date) : 0
    if (aOrd !== bOrd) return bOrd - aOrd
    return a.event_type < b.event_type ? -1 : a.event_type > b.event_type ? 1 : 0
  })
}

export const proposeWatchlistRemovals = (
  watchedRows: Iterable<string>,
  code: CodeAxis,
  okrEvents: Iterable<string>,
  kept: Iterable<string>,
): RemovalProposal[] => {
  const okr = new Set(okrEvents)
  const keptSet = new Set(kept)
  const out: RemovalProposal[] = []
  for (const eventType of watchedRows) {
    if (okr.has(eventType) || keptSet.has(eventType)) continue
    const retired = toDate((code[eventType] ?? {}).retired_date ?? null)
    if (retired === null) continue
    out.push({ event_type: eventType, reason: 'retired', retired_date: retired })
  }
  return out.sort((a, b) => {
    const byDate = a.retired_date.getTime() - b.retired_date.getTime()
    if (byDate !== 0) return byDate
    return a.event_type < b.event_type ? -1 : a.event_type > b.event_type ? 1 : 0
  })
}

const callSiteCount = (value: QueryValue): number | null =>
  value === null || value === undefined || value === ''
    ? null
    : Number(value)

export const reconcile = (
  catalog: CatalogEvent[],
  weeklyRows: Iterable<WeeklyRow>,
  code: CodeAxis,
  today: Date,
  options: ReconcileOptions = {},
): HealthResult => {
  const currentMonday = startOfWeek(today)
  const series = weeklySeries(weeklyRows, currentMonday)
  const watchlistEvents = new Set(options.watchlistEvents ?? [])
  const dismissedEvents = new Set(options.dismissedEvents ?? [])
  const okrByEvent = { ...(options.okrByEvent ?? {}) }
  const okrEvents = new Set(
    options.okrEvents ??
      Object.keys(okrByEvent).map((key) => key.split('[')[0]),
  )
  const watchedFamilies = options.watchedFamilies ?? []
  const seenInCatalog = new Set(catalog.map((row) => row.event_type))
  const records: EventRecord[] = []

  for (const row of catalog) {
    const eventType = row.event_type
    const family = row.family ?? null
    const description = row.govern_description ?? null
    const cnt30 = Number(row.event_count_30d || 0)
    const firingRecent = cnt30 > 0
    const lastSeen = toDate(row.last_seen_date ?? null)
    const crow = code[eventType]
    const gpmeta = parseGpmeta(description)
    const anomaly = detectAnomaly(series[eventType] ?? [])
    const onWatchlist = watchlistEvents.has(eventType)
    const callSites = crow ? callSiteCount(crow.call_site_count) : null

    let status: string
    if (isSystem(family, eventType)) {
      status = 'system'
    } else {
      const inCode = crow && hasCodeProvenance(crow) ? true : null
      const retired = crow ? toDate(crow.retired_date ?? null) : null
      status = classifyStatus({
        inCode,
        firingRecent,
        retiredDate: retired,
        lastSeenDate: lastSeen,
        today,
      })
    }

    records.push({
      event_type: eventType,
      family,
      status,
      elevated: isElevated(family, eventType, description, onWatchlist),
      on_watchlist: onWatchlist,
      okr: okrByEvent[eventType] ?? null,
      okr_base: okrEvents.has(eventType),
      event_count_30d: cnt30,
      last_seen_date: lastSeen,
      anomaly,
      instrumented_pr: (crow?.instrumented_pr as string) ?? null,
      call_site_count: callSites,
      call_site_retired_date:
        (crow?.call_site_retired_date as string) || null,
      divergence: divergence(gpmeta, status, firingRecent, lastSeen),
      gpmeta,
      has_description: hasDescription(description),
      rank: 99,
    })
  }

  for (const [eventType, crow] of Object.entries(code)) {
    if (seenInCatalog.has(eventType)) continue
    if (toDate(crow.retired_date ?? null)) continue
    const instrumented = dateOrNone(crow.instrumented_date)
    const onWatchlist = watchlistEvents.has(eventType)
    const elevated = isElevated(null, eventType, null, onWatchlist)
    const inGrace =
      instrumented !== null &&
      !elevated &&
      daysBetween(today, instrumented) <= NEVER_OBSERVED_GRACE_DAYS
    records.push({
      event_type: eventType,
      family: null,
      status: hasCodeProvenance(crow)
        ? 'instrumented_never_observed'
        : 'code_unknown',
      elevated,
      on_watchlist: onWatchlist,
      okr: okrByEvent[eventType] ?? null,
      okr_base: okrEvents.has(eventType),
      event_count_30d: 0,
      last_seen_date: null,
      anomaly: null,
      instrumented_pr: (crow.instrumented_pr as string) ?? null,
      call_site_count: callSiteCount(crow.call_site_count),
      call_site_retired_date:
        (crow.call_site_retired_date as string) || null,
      divergence: null,
      gpmeta: null,
      has_description: null,
      instrumented_date: instrumented,
      in_grace: inGrace,
      rank: 99,
    })
  }

  for (const record of records) record.rank = rankRecord(record)

  const flagged = records
    .filter((record) => record.rank < 99)
    .sort(
      (a, b) => a.rank - b.rank || b.event_count_30d - a.event_count_30d,
    )

  const statusCounts: Record<string, number> = {}
  for (const record of records) {
    statusCounts[record.status] = (statusCounts[record.status] ?? 0) + 1
  }

  const scored = records.filter(
    (record) => record.status !== 'system' && record.has_description !== null,
  )
  const metadataCoverage: MetadataCoverage = {
    scored: scored.length,
    with_description: scored.filter((record) => record.has_description).length,
    elevated_missing: scored
      .filter((record) => !record.has_description && record.elevated)
      .map((record) => record.event_type)
      .sort(),
    other_missing_count: scored.filter(
      (record) => !record.has_description && !record.elevated,
    ).length,
  }

  const eligible = proposeWatchlistAdditions(
    catalog,
    code,
    watchedFamilies,
    watchlistEvents,
    today,
    PROPOSAL_WINDOW_DAYS,
    dismissedEvents,
  )
  const proposals = eligible.filter((p) => okrEvents.has(p.event_type))
  const removals = proposeWatchlistRemovals(
    options.watchedRows ?? [],
    code,
    okrEvents,
    options.keptEvents ?? [],
  )

  const proposedTypes = new Set(proposals.map((p) => p.event_type))
  const removalTypes = new Set(removals.map((r) => r.event_type))
  for (const record of records) {
    const eventType = record.event_type
    if (removalTypes.has(eventType)) record.watchlist_status = 'remove_proposed'
    else if (record.on_watchlist) record.watchlist_status = 'tracked'
    else if (dismissedEvents.has(eventType)) record.watchlist_status = 'dismissed'
    else if (proposedTypes.has(eventType)) record.watchlist_status = 'proposed'
    else record.watchlist_status = '—'
  }

  return {
    run_date: today,
    current_week_basis: `complete weeks before ${isoDate(currentMonday)}`,
    total_events: records.length,
    status_counts: statusCounts,
    metadata_coverage: metadataCoverage,
    proposals,
    label_findings: labelFindings(catalog, today, dismissedEvents),
    unneeded_proposal_count: eligible.length - proposals.length,
    removal_proposals: removals,
    flagged,
    records,
    never_observed_in_grace: records
      .filter(
        (record) =>
          record.status === 'instrumented_never_observed' && record.in_grace,
      )
      .map((record) => record.event_type)
      .sort(),
  }
}

export const diffFlagged = (
  flagged: EventRecord[],
  prior: Record<string, string> | null,
): Changes => {
  const current: Record<string, string> = {}
  for (const record of flagged) current[record.event_type] = record.status
  if (prior === null) {
    return { new: Object.keys(current).sort(), resolved: [], still_open: [], escalated: [] }
  }
  const sorted = (values: string[]) => values.sort()
  return {
    new: sorted(Object.keys(current).filter((e) => !(e in prior))),
    resolved: sorted(Object.keys(prior).filter((e) => !(e in current))),
    still_open: sorted(
      Object.keys(current).filter((e) => e in prior && current[e] === prior[e]),
    ),
    escalated: sorted(
      Object.keys(current).filter((e) => e in prior && current[e] !== prior[e]),
    ),
  }
}

const RANK_LABEL: Record<number, string> = {
  0: 'OKR anchor dormant (latched)',
  1: 'orphaned-firing / not-in-use still firing',
  2: 'call site removed, name constant remains',
  3: 'anomaly drop, active (elevated)',
  4: 'anomaly drop, active',
  5: 'intent divergence',
  6: 'dormant (elevated)',
  7: 'instrumented, never observed',
  8: 'dormant',
}

export const rankLabel = (rank: number): string => RANK_LABEL[rank] ?? ''

const evidence = (record: EventRecord): string => {
  const parts = [`30d=${record.event_count_30d}`]
  if (record.anomaly) {
    parts.push(
      `week ${record.anomaly.current} vs base ${record.anomaly.baseline}`,
    )
  }
  if (record.last_seen_date) parts.push(`last_seen ${isoDate(record.last_seen_date)}`)
  if (record.call_site_count === 0) {
    const removed = record.call_site_retired_date
    parts.push(removed ? `call_sites=0 (removed ${removed})` : 'call_sites=0')
  }
  if (record.instrumented_pr) parts.push(`PR ${record.instrumented_pr}`)
  return parts.join('; ')
}

const changesLine = (label: string, names: string[]): string => {
  if (!names.length) return `- ${label}: none`
  if (names.length > CHANGES_NAME_CAP) {
    return `- ${label}: ${names.length} (see flagged table)`
  }
  return `- ${label}: ${names.join(', ')}`
}

const proposalYamlRow = (proposal: Proposal): string => {
  const family = proposal.family ?? ''
  const product = String(family).startsWith('win') ? 'win' : 'serve'
  return (
    `  - {event: "${proposal.event_type}", product: ${product}, ` +
    `family: ${family}, floor: null, owner: TBD}`
  )
}

export const renderDigestSection = (
  result: HealthResult,
  changes: Changes,
): string => {
  const sc = result.status_counts
  const flagged = result.flagged
  const priority = flagged.filter((r) => r.rank <= PRIORITY_RANK_MAX)
  const tail = flagged.filter((r) => r.rank > PRIORITY_RANK_MAX)
  const clusters = clusterFlagged(priority)
  const statusBits = Object.entries(sc)
    .sort((a, b) => b[1] - a[1])
    .map(([key, value]) => `${key} ${value}`)
    .join(', ')
  const lines = [
    `## ${isoDate(result.run_date)}`,
    '',
    `Basis: ${result.current_week_basis}. ` +
      `${result.total_events} events — ` +
      `${statusBits}. ${flagged.length} flagged (${priority.length} priority in ` +
      `${clusters.length} cause(s), ${tail.length} dormant tail).`,
  ]

  const latched = Object.entries(result.latches ?? {}).filter(
    ([, value]) => value.latched,
  )
  if (latched.length) {
    lines.push('')
    lines.push('### OKR anchors dormant (latched)')
    lines.push('')
    lines.push('| instrument | metric | broken since | pre-break level |')
    lines.push('| --- | --- | --- | --- |')
    for (const [key, rec] of latched.sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      lines.push(
        `| ${key} | ${rec.metric ?? '?'} | ${rec.since ?? '?'} | ` +
          `${rec.reference ?? '?'} /wk |`,
      )
    }
    lines.push('')
    lines.push(
      "Clears on recovery, or when the metric's `anchored_on` changes in the " +
        'semantic layer. There is no dismiss path.',
    )
  }

  for (const problem of result.anchor_problems ?? []) {
    lines.push('')
    lines.push(`> **OKR dormancy checks degraded.** ${problem}`)
  }
  if (result.okr_markers_unavailable) {
    lines.push('')
    lines.push(
      '> **OKR markers are unavailable this run.** Some or all OKR events below ' +
        'are unmarked, because the semantic layer could not be read in full. ' +
        'Red OKR items may render yellow.',
    )
  }

  lines.push(...renderAlignmentSection(result.anchor_alignment ?? []))
  lines.push('')
  lines.push('### Flagged (by cause)')
  lines.push('')
  if (!clusters.length) lines.push('Nothing to decide.')
  for (const group of clusters) {
    const note = group.elevated.length
      ? ` · elevated: ${group.elevated.join(', ')}`
      : ''
    lines.push(`- **${group.label}** — ${group.count} event(s)${note}`)
    lines.push(`  ${group.events.join(' · ')}`)
  }

  lines.push(
    '',
    `<details><summary>Per-event detail (${priority.length})</summary>`,
    '',
    '| rank | event | status | elev | evidence | divergence |',
    '| --- | --- | --- | --- | --- | --- |',
  )
  for (const record of priority) {
    const elev = record.elevated ? 'yes' : ''
    lines.push(
      `| ${record.rank} ${rankLabel(record.rank)} | ${record.event_type} | ` +
        `${record.status} | ${elev} | ${evidence(record)} | ${record.divergence ?? ''} |`,
    )
  }
  lines.push('', '</details>')

  if (tail.length) {
    lines.push(
      '',
      `**Dormant tail (${tail.length})** — code present, 0 fires/30d, not ` +
        `elevated: ${tail.map((r) => r.event_type).join(' · ')}`,
    )
  }
  const grace = result.never_observed_in_grace ?? []
  if (grace.length) {
    lines.push(
      '',
      `**Too new to judge (${grace.length})**: instrumented in the last ` +
        `${NEVER_OBSERVED_GRACE_DAYS} days and not fired yet, so not flagged: ` +
        grace.join(' · '),
    )
  }
  lines.push(
    '',
    '### Changes since last run',
    '',
    changesLine('new', changes.new),
    changesLine('escalated', changes.escalated),
    changesLine('resolved', changes.resolved),
    `- still open: ${changes.still_open.length} event(s)`,
  )

  const mc = result.metadata_coverage
  if (mc) {
    const pct = mc.scored
      ? Math.round((100 * mc.with_description) / mc.scored)
      : 0
    const missing = mc.elevated_missing.join(' · ') || 'none'
    lines.push(
      '',
      '### Metadata completeness (description field)',
      '',
      `- Non-system events with a description: ${mc.with_description}/${mc.scored} ` +
        `(${pct}%). Remaining are blank pending the historical backfill.`,
      `- Onboarding / activation / compliance missing a description (fill first): ${missing}`,
      `- Other non-system events missing a description: ${mc.other_missing_count} (not listed).`,
    )
  }

  const proposals = result.proposals ?? []
  if (proposals.length) {
    const shown = proposals.slice(0, PROPOSAL_CAP)
    lines.push(
      '',
      '### Watchlist proposals (OKR legs)',
      '',
      `${proposals.length} OKR leg(s) in a watched family, first seen in the last ` +
        `${PROPOSAL_WINDOW_DAYS}d, not yet on the watchlist. Triage in the runbook, ` +
        'confirm in code, then paste the agreed rows into `monitored_events.yaml`:',
      '',
      '```yaml',
      ...shown.map(proposalYamlRow),
      '```',
    )
    if (proposals.length > PROPOSAL_CAP) {
      lines.push(
        `(${proposals.length - PROPOSAL_CAP} more — see the JSON report.)`,
      )
    }
  }
  const unneeded = result.unneeded_proposal_count ?? 0
  if (unneeded) {
    if (!proposals.length) {
      lines.push('', '### Watchlist proposals (OKR legs)', '', 'No OKR leg to add.')
    }
    lines.push(
      '',
      `${unneeded} new event(s) in watched families with no question; see the JSON report.`,
    )
  }

  const labels = result.label_findings ?? []
  if (labels.length) {
    lines.push(
      '',
      '### Labels',
      '',
      `${labels.length} event(s) with a missing or conflicting product label. Label each ` +
        'in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in ' +
        '`monitored_events.yaml`:',
      '',
      '| event | finding | family | first seen |',
      '|---|---|---|---|',
      ...labels
        .slice(0, PROPOSAL_CAP)
        .map(
          (r) =>
            `| ${r.event_type} | ${r.kind} | ${r.family ?? ''} | ` +
            `${r.first_seen_date ? isoDate(r.first_seen_date) : ''} |`,
        ),
    )
    if (labels.length > PROPOSAL_CAP) {
      lines.push(`(${labels.length - PROPOSAL_CAP} more; see the JSON report.)`)
    }
  }

  const removals = result.removal_proposals ?? []
  if (removals.length) {
    lines.push(
      '',
      '### Watchlist removals',
      '',
      `${removals.length} watched event(s) retired in code. Remove each ` +
        '`events:` row in triage, or record a `kept:` row to keep watching it:',
      '',
      '| event | retired |',
      '|---|---|',
      ...removals
        .slice(0, PROPOSAL_CAP)
        .map((r) => `| ${r.event_type} | ${isoDate(r.retired_date)} |`),
    )
    if (removals.length > PROPOSAL_CAP) {
      lines.push(`(${removals.length - PROPOSAL_CAP} more — see the JSON report.)`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

type WatchlistDoc = {
  watched_families?: string[]
  events?: { event?: string }[]
  dismissed?: { event?: string; metric?: string }[]
  kept?: { event?: string }[]
  behaviors?: Record<string, never>[]
}

const readYaml = (path: string): WatchlistDoc => {
  if (!existsSync(path)) return {}
  return (loadYaml(readFileSync(path, 'utf8')) ?? {}) as WatchlistDoc
}

export const loadWatchlist = (
  path = WATCHLIST,
): [string[], string[], string[]] => {
  const doc = readYaml(path)
  const families = doc.watched_families ?? []
  const rows = (doc.events ?? []).filter((row) => row.event)
  const events = rows.map((row) => row.event as string)
  const dismissed = (doc.dismissed ?? [])
    .filter((row) => row.event && !row.metric)
    .map((row) => row.event as string)
  return [families, events, dismissed]
}

export const loadMonitoredEvents = (
  path = WATCHLIST,
): [string[], string[], string[]] => {
  const [families, events, dismissed] = loadWatchlist(path)
  if (!existsSync(path)) return [families, events, dismissed]
  for (const behavior of loadBehaviors(path)) {
    for (const surface of behavior.surfaces ?? []) {
      const name = surfaceKey(surface)
      if (name && !events.includes(name)) events.push(name)
    }
  }
  return [families, events, dismissed]
}

export const loadWatchlistKept = (path = WATCHLIST): Set<string> => {
  const doc = readYaml(path)
  return new Set(
    (doc.kept ?? []).filter((row) => row.event).map((row) => row.event as string),
  )
}

export const loadCodeAxis = (csvPath = CODE_CSV): CodeAxis => {
  const rows = parseCsv(readFileSync(csvPath, 'utf8'), {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
  }) as CodeRow[]
  const out: CodeAxis = {}
  for (const row of rows) {
    const eventType = row.event_type
    if (typeof eventType === 'string' && eventType) out[eventType] = row
  }
  return out
}

export const fetchCatalog = async (
  runQuery: QueryRunner,
): Promise<CatalogEvent[]> => (await runQuery(CATALOG_SQL)) as CatalogEvent[]

export const fetchWeekly = async (
  runQuery: QueryRunner,
): Promise<WeeklyRow[]> => (await runQuery(WEEKLY_SQL)) as WeeklyRow[]

const SQL_PROPERTY = /^[A-Za-z_][A-Za-z0-9_]*$/

export const sqlQuote = (value: string): string =>
  `'${value.replace(/'/g, "''")}'`

export const legPredicate = (leg: Leg): string => {
  const parts = [`event_type = ${sqlQuote(leg.event)}`]
  if (leg.path) {
    parts.push(`event_properties:path::string = ${sqlQuote(leg.path)}`)
  }
  for (const [prop, values] of leg.excluding) {
    if (!SQL_PROPERTY.test(prop)) {
      throw new Error(
        `${leg.event}: excluding property ${prop} is not a plain identifier`,
      )
    }
    const excluded = values.map((value) => sqlQuote(value)).join(', ')
    parts.push(`coalesce(event_properties:${prop}::string, '') not in (${excluded})`)
  }
  return `(${parts.join(' and ')})`
}

export const buildQualifiedWeeklySql = (legs: Leg[]): string => {
  const qualified = legs.filter((leg) => leg.qualified)
  if (!qualified.length) return ''
  const predicates = qualified.map(legPredicate)
  const branches = qualified
    .map(
      (leg, index) =>
        `when ${predicates[index]} then ${sqlQuote(leg.key)}`,
    )
    .join('\n              ')
  return `
select leg_key as event_type, week_start, count(*) as n
from (
  select case
              ${branches}
         end as leg_key,
         date_trunc('week', cast(event_time as date)) as week_start
  from ${STREAM_TABLE}
  where cast(event_time as date) >= date_sub(current_date(), 63)
    and (${predicates.join(' or ')})
)
where leg_key is not null
group by leg_key, week_start
`
}

export const fetchQualifiedWeekly = async (
  runQuery: QueryRunner,
  legs: Leg[],
): Promise<WeeklyRow[]> => {
  const sql = buildQualifiedWeeklySql(legs)
  if (!sql) return []
  const rows = await runQuery(sql)
  return rows.map((row) => ({
    event_type: String(row.event_type),
    week_start: row.week_start as Date | string,
    n: Number(row.n),
  }))
}

const atomicWrite = (path: string, text: string): void => {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, path)
}

const readJson = (path: string | null | undefined): Record<string, unknown> | null => {
  if (!path || !existsSync(path)) return null
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

export const loadPriorState = (
  path: string | null | undefined,
): Record<string, string> | null => {
  const data = readJson(path)
  const flagged = data?.flagged
  return flagged && typeof flagged === 'object' && !Array.isArray(flagged)
    ? (flagged as Record<string, string>)
    : null
}

export const loadPriorRemovals = (
  path: string | null | undefined,
): Set<string> | null => {
  const removals = readJson(path)?.removal_proposals
  return Array.isArray(removals) ? new Set(removals.map(String)) : null
}

export const loadPriorLatches = (
  path: string | null | undefined,
): LatchState => {
  const latches = readJson(path)?.latches
  return latches && typeof latches === 'object' && !Array.isArray(latches)
    ? (latches as LatchState)
    : {}
}

export const loadPriorAnomalous = (
  path: string | null | undefined,
): Set<string> | null => {
  const anomalous = readJson(path)?.anomalous
  return Array.isArray(anomalous) ? new Set(anomalous.map(String)) : null
}

export const latchedLegRecord = (
  key: string,
  latch: { metric: string },
  weeks: Week[],
  today: Date,
): EventRecord => {
  const cutoff = addDays(today, -DORMANT_DAYS)
  const record: EventRecord = {
    event_type: key,
    family: null,
    status: LATCHED_STATUS,
    elevated: true,
    on_watchlist: false,
    okr: latch.metric,
    okr_base: true,
    event_count_30d: weeks
      .filter(([weekStart]) => weekStart.getTime() >= cutoff.getTime())
      .reduce((sum, [, n]) => sum + n, 0),
    last_seen_date: null,
    anomaly: null,
    instrumented_pr: null,
    call_site_count: null,
    call_site_retired_date: null,
    divergence: null,
    gpmeta: null,
    has_description: null,
    watchlist_status: '—',
    latched: true,
    rank: 99,
  }
  record.rank = rankRecord(record)
  return record
}

export type RunMonitorOptions = {
  today: Date
  csvPath?: string
  watchlistPath?: string
  statePath?: string | null
  anchors?: Record<string, Leg[]>
}

export const runMonitor = async (
  runQuery: QueryRunner,
  options: RunMonitorOptions,
): Promise<[HealthResult, Changes]> => {
  const {
    today,
    csvPath = CODE_CSV,
    watchlistPath = WATCHLIST,
    statePath = null,
  } = options

  let readProblems: string[] = []
  let anchors: Record<string, Leg[]>
  if (options.anchors === undefined) {
    const loaded = await loadAnchors()
    anchors = loaded.anchors
    readProblems = loaded.problems
  } else {
    anchors = options.anchors
  }

  const anchorProblems = [
    ...readProblems,
    ...Object.entries(anchors)
      .filter(([, legs]) => legs.length && !legs.some((leg) => leg.watched))
      .map(
        ([metric]) =>
          `'${metric}' declares anchored_on but every leg is historical, so no live ` +
          'instrument is being watched for it. Either the metric is retired, or its ' +
          'current instrument was never declared.',
      )
      .sort(),
  ]

  const watchedLegs = Object.values(anchors)
    .flat()
    .filter((leg) => leg.watched)
  const watchedByKey: Record<string, string> = {}
  for (const [metric, legs] of Object.entries(anchors)) {
    for (const leg of legs) {
      if (leg.watched) watchedByKey[leg.key] = metric
    }
  }

  const behaviors = loadBehaviors(watchlistPath)
  const qualifiedLegs = new Map<string, Leg>()
  for (const leg of watchedLegs) {
    if (leg.qualified) qualifiedLegs.set(leg.key, leg)
  }
  for (const behavior of behaviors) {
    for (const surface of behavior.surfaces ?? []) {
      if (!surface.instrumented_by || !surface.page_path) continue
      const leg = new Leg(surface.instrumented_by, surface.page_path)
      if (!qualifiedLegs.has(leg.key)) qualifiedLegs.set(leg.key, leg)
    }
  }

  const catalog = await fetchCatalog(runQuery)
  const weekly = [
    ...(await fetchWeekly(runQuery)),
    ...(await fetchQualifiedWeekly(runQuery, [...qualifiedLegs.values()])),
  ]
  const code = loadCodeAxis(csvPath)
  const [watchedFamilies, watchlistEvents, dismissedEvents] =
    loadMonitoredEvents(watchlistPath)
  const result = reconcile(catalog, weekly, code, today, {
    watchlistEvents,
    watchedFamilies,
    dismissedEvents,
    okrByEvent: watchedByKey,
    watchedRows: loadWatchlist(watchlistPath)[1],
    keptEvents: loadWatchlistKept(watchlistPath),
    okrEvents: watchedLegs.map((leg) => leg.event),
  })
  result.okr_markers_unavailable = readProblems.length > 0

  const currentMonday = startOfWeek(today)
  const series = weeklySeries(weekly, currentMonday)

  const lastCompleteWeek = addDays(currentMonday, -7)
  const lastLoaded = warehouseLastLoaded(series)
  const lagProblems: string[] = []
  if (lastLoaded && lastLoaded.getTime() < lastCompleteWeek.getTime()) {
    lagProblems.push(
      'The warehouse has loaded no event rows past the week of ' +
        `${isoDate(lastLoaded)}, but the most recent complete week is ` +
        `${isoDate(lastCompleteWeek)}. Every dormancy verdict below is as of the ` +
        'older week, and a break in the missing weeks is invisible to the latch.',
    )
  }
  anchorProblems.push(...lagProblems)

  const priorLatches = loadPriorLatches(statePath)
  let latches = updateLatches(priorLatches, series, watchedByKey, today)

  if (readProblems.length) {
    const held: LatchState = {}
    for (const [key, value] of Object.entries(priorLatches)) {
      if (watchedByKey[key]) continue
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      if (!value.metric) continue
      held[key] = value
    }
    latches = { ...held, ...latches }
  }
  result.latches = latches
  result.anchor_problems = anchorProblems
  result.warehouse_lag_problems = lagProblems

  const recordsByType: Record<string, EventRecord> = {}
  for (const record of result.records) recordsByType[record.event_type] = record
  result.anchor_alignment = [
    ...align(behaviors, anchors, {
      recordsByType,
      series,
      code,
      watchlistEvents,
      latches,
      today,
      dismissed: loadDismissals(watchlistPath),
      partialRead: readProblems.length > 0,
    }),
    ...intentFindings(watchlistPath, anchors),
  ]

  const byEvent: Record<string, EventRecord> = {}
  for (const record of result.records) byEvent[record.event_type] = record
  const alreadyFlagged = new Set(result.flagged)
  for (const [key, latch] of Object.entries(latches)) {
    if (!latch.latched) continue
    const record = byEvent[key]
    if (!record) {
      result.flagged.push(
        latchedLegRecord(key, latch, series[key] ?? [], today),
      )
      continue
    }
    record.latched = true
    record.okr = latch.metric
    record.rank = rankRecord(record)
    if (!alreadyFlagged.has(record)) result.flagged.push(record)
  }
  result.flagged.sort(
    (a, b) => a.rank - b.rank || b.event_count_30d - a.event_count_30d,
  )

  const priorRemovals = loadPriorRemovals(statePath)
  result.new_removal_proposals = result.removal_proposals
    .map((r) => r.event_type)
    .filter((event) => priorRemovals === null || !priorRemovals.has(event))

  return [result, diffFlagged(result.flagged, loadPriorState(statePath))]
}

// Dates become `YYYY-MM-DD` before stringify, not through a JSON replacer: a Date's
// own toJSON runs first, so a replacer would only ever see the full timestamp and the
// report's serialized shape would drift from the schema the explorer and console read.
const toPlain = (value: unknown): unknown => {
  if (value instanceof Date) return isoDate(value)
  if (Array.isArray(value)) return value.map(toPlain)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        toPlain(item),
      ]),
    )
  }
  return value
}

export const toJson = (value: unknown, indent = 2): string =>
  JSON.stringify(toPlain(value), null, indent)

export const prependLog = (logPath: string, section: string): void => {
  mkdirSync(dirname(logPath), { recursive: true })
  const existing = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  const match = /^## \d{4}-\d{2}-\d{2}$/m.exec(existing)
  if (match) {
    writeFileSync(
      logPath,
      `${existing.slice(0, match.index)}${section}\n${existing.slice(match.index)}`,
    )
  } else {
    writeFileSync(logPath, existing + (existing ? '\n' : '') + section)
  }
}

export type { GapRunData } from './event-state-slack'

export type TriageItem = {
  id: string
  event_type: string
  rank: number
  okr: string | null
  rules_tier: string
  tier: string
  headline: string
  action: string
  change?: string | null
  [key: string]: QueryValue | undefined
}

export type Triage = { status: string; items: TriageItem[] }

export const buildSlackTriage = async (
  result: HealthResult,
  changes: Changes,
  statePath: string | null,
  gap: GapRunData | null,
): Promise<Triage | null> => {
  const priorAnomalous = loadPriorAnomalous(statePath)
  const items = buildItems(
    result as unknown as Parameters<typeof buildItems>[0],
    changes,
    {
      priorState: loadPriorState(statePath),
      priorAnomalous,
    },
  ) as unknown as TriageItem[]
  const triage = (await runTriage(items as never, {
    apiKey: process.env.ANTHROPIC_API_KEY ?? null,
  })) as unknown as Triage

  const lagProblems = result.warehouse_lag_problems ?? []
  triage.items.splice(
    0,
    0,
    ...(result.anchor_problems ?? [])
      .filter((problem) => !lagProblems.includes(problem))
      .map(
        (problem) =>
          ({
            id: '(OKR dormancy checks)',
            event_type: '(OKR dormancy checks)',
            rank: 0,
            okr: 'run-level',
            rules_tier: 'red',
            tier: 'red',
            headline: problem,
            action:
              'Check GP_DATA_PLATFORM_READ_TOKEN and the sem files in ' +
              'gp-data-platform, then re-run.',
          }) as TriageItem,
      ),
  )
  if (result.okr_markers_unavailable) {
    triage.items.unshift({
      id: '(okr markers)',
      event_type: '(okr markers)',
      rank: 0,
      okr: 'run-level',
      rules_tier: 'red',
      tier: 'red',
      headline:
        'OKR markers are unavailable this run: the semantic layer could not be ' +
        'read in full.',
      action: 'Restore the semantic-layer read before trusting any tier below.',
    })
  }
  triage.items.push(
    ...lagProblems.map(
      (problem) =>
        ({
          id: '(warehouse freshness)',
          event_type: '(warehouse freshness)',
          rank: 5,
          okr: 'run-level',
          rules_tier: 'yellow',
          tier: 'yellow',
          headline: problem,
          action:
            "Check the Databricks load for the Amplitude event tables before " +
            "acting on this run's dormancy verdicts.",
        }) as TriageItem,
    ),
  )
  triage.items.push(...(alignmentSlackItems(result.anchor_alignment ?? []) as TriageItem[]))

  const redOpen = triage.items.some((item) => item.tier === 'red')
  if (!shouldPost(result, changes, { priorAnomalous, gap, redOpen })) return null
  return triage
}

type CliArgs = {
  csv: string
  watchlist: string
  json: string | null
  log: string
  noLog: boolean
  state: string
  slack: boolean
  gapSlack: string | null
  today: string | null
}

const parseToday = (value: string | null): Date => {
  if (!value) {
    const now = new Date()
    return new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    )
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`--today must be YYYY-MM-DD, got ${value}`)
  }
  return utcDate(value)
}

export const parseArgs = (argv: string[]): CliArgs => {
  const parsed: CliArgs = {
    csv: CODE_CSV,
    watchlist: WATCHLIST,
    json: null,
    log: DEFAULT_LOG,
    noLog: false,
    state: DEFAULT_STATE,
    slack: false,
    gapSlack: null,
    today: null,
  }
  const valued: Record<string, keyof CliArgs> = {
    '--csv': 'csv',
    '--watchlist': 'watchlist',
    '--json': 'json',
    '--log': 'log',
    '--state': 'state',
    '--gap-slack': 'gapSlack',
    '--today': 'today',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--no-log') {
      parsed.noLog = true
      continue
    }
    if (arg === '--slack') {
      parsed.slack = true
      continue
    }
    const key = valued[arg]
    if (!key) throw new Error(`unrecognized argument: ${arg}`)
    const value = argv[i + 1]
    if (value === undefined) throw new Error(`${arg} needs a value`)
    ;(parsed as unknown as Record<string, string | null>)[key] = value
    i += 1
  }
  return parsed
}

const readGap = (path: string): GapRunData | null => {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as GapRunData)
      : null
  } catch {
    return null
  }
}

export type MainDeps = {
  runMonitor?: typeof runMonitor
  postDigest?: typeof postDigest
}

export const main = async (
  argv: string[],
  deps: MainDeps = {},
): Promise<number> => {
  let args: CliArgs
  let today: Date
  try {
    args = parseArgs(argv)
    today = parseToday(args.today)
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`)
    return 2
  }

  const [result, changes] = await (deps.runMonitor ?? runMonitor)(
    databricksRunQuery,
    {
      today,
      csvPath: args.csv,
      watchlistPath: args.watchlist,
      statePath: args.state,
    },
  )

  const section = renderDigestSection(result, changes)
  process.stdout.write(section)

  if (!args.noLog) prependLog(args.log, section)
  if (args.json) writeFileSync(args.json, `${toJson(result)}\n`)

  if (args.slack) {
    const token = process.env[SLACK_TOKEN_ENV]
    const channel = process.env[SLACK_CHANNEL_ENV]
    if (!token || !channel) {
      process.stderr.write(
        `--slack set but ${SLACK_TOKEN_ENV}/${SLACK_CHANNEL_ENV} unset; skipping the Slack post.\n`,
      )
    } else {
      const gap = args.gapSlack ? readGap(args.gapSlack) : null
      if (args.gapSlack && gap === null) {
        process.stderr.write(
          `--gap-slack ${args.gapSlack} unreadable; posting health only.\n`,
        )
      }
      try {
        const priorAnomalous = loadPriorAnomalous(args.state)
        const triage = await buildSlackTriage(result, changes, args.state, gap)
        const ts =
          triage === null
            ? null
            : await (deps.postDigest ?? postDigest)(result, changes, {
                token,
                channel,
                priorAnomalous,
                gap,
                triage,
              })
        process.stderr.write(
          ts ? `slack: posted digest (ts ${ts})\n` : 'slack: quiet (no change)\n',
        )
      } catch (error) {
        process.stderr.write(
          `slack: post failed (${(error as Error).message}); monitor run unaffected.\n`,
        )
      }
    }
  }

  if (!args.noLog) {
    const state = {
      run_date: isoDate(today),
      flagged: Object.fromEntries(
        result.flagged.map((record) => [record.event_type, record.status]),
      ),
      anomalous: result.flagged
        .filter((record) => record.anomaly)
        .map((record) => record.event_type)
        .sort(),
      latches: result.latches ?? {},
      removal_proposals: (result.removal_proposals ?? [])
        .map((r) => r.event_type)
        .sort(),
    }
    atomicWrite(args.state, `${toJson(state)}\n`)
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error: Error) => {
      process.stderr.write(`${error.stack ?? error.message}\n`)
      process.exitCode = 1
    },
  )
}
