// Compare omni's behavior registry against the semantic layer's declared legs.
//
// Two directions, one loop. The definition flows down: a metric's events are
// whatever gp-data-platform's anchored_on says, and nothing here overrides that.
// Evidence flows up: omni is where a product change shows first, and when a
// declared leg dies while a behavior already names its successor, the only correct
// output is a recommendation upstream.
//
// Each finding carries a case that says who is behind:
//   1  omni is behind the declaration        -> edit monitored_events.yaml
//   2  the declaration is behind the product -> draft an anchored_on change for gp-data-platform
//   3  the two disagree on scope             -> a human decides, then case 1 or 2
//
// A reviewer's dismissal, recorded in `dismissed:` with the metric name, silences
// the case 2 or case 3 finding it names; case 1 has no dismiss.

import { existsSync, readFileSync } from 'node:fs'
import { load } from 'js-yaml'
import {
  metricList,
  surfaceKey,
  type Behavior,
  type Surface,
} from './behavior-registry'
import { isQualifiedKey, type AnchorMap, type Leg } from './sem-anchors'

const LIVE = new Set(['active'])
const DEAD = new Set(['retired', 'dormant'])
export const LIVE_WINDOW_DAYS = 30

const DAY_MS = 24 * 60 * 60 * 1000

const asRecord = (value: unknown): Record<string, any> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : undefined

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

// ISO calendar dates, so a date and its string form compare and print the same.
export const toDay = (value: Date | string): string =>
  value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10)

const daysBefore = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) - days * DAY_MS)
    .toISOString()
    .slice(0, 10)

export type SeriesPoint = readonly [Date | string, number]
export type Series = Record<string, ReadonlyArray<SeriesPoint>>
export type RecordMap = Record<string, Record<string, any>>
export type CodeMap = Record<string, Record<string, any>>
export type LatchMap = Record<string, Record<string, any>>
export type Dismissal = Record<string, any>

export type Finding = {
  case: number
  kind: string
  behavior_id: string | null
  metric: string
  surface_label: string | null
  event_key: string
  suggested: string
  evidence: Record<string, any>
  headline: string
}

// A bare event is live when health called it active. A qualified leg has no
// catalog record, so its own weekly rows are the only honest source.
const isLive = (
  key: string,
  recordsByType: RecordMap,
  series: Series,
  today: string,
): boolean => {
  if (isQualifiedKey(key)) {
    const cutoff = daysBefore(today, LIVE_WINDOW_DAYS)
    return (series[key] ?? []).some(
      ([weekStart, n]) => toDay(weekStart) >= cutoff && n > 0,
    )
  }
  return LIVE.has(recordsByType[key]?.status)
}

type DeadLegEvidence = {
  retired_date: string | null
  latched: boolean
  latched_since: string | null
  status: string | null
  last_seen_date: string | null
  call_site_count: number | null
}

const deadLegEvidence = (
  leg: Leg,
  recordsByType: RecordMap,
  code: CodeMap,
  latches: LatchMap,
  series: Series,
  today: string,
): DeadLegEvidence | null => {
  // A qualified leg is judged from its own weekly rows: the whole event's record
  // reads active whenever any other page — or any excluded property value — still
  // fires it, which would hide a dead slice. That is how the outreach terminal read
  // healthy for weeks after the in-product send died and only the self-report path
  // was left.
  const retired = code[leg.event]?.retired_date ?? null
  const latched = Boolean(latches[leg.key]?.latched)
  if (leg.qualified) {
    // Judged from its own rows, not the whole event's catalog record: a
    // retired_date on the event does not make a still-firing slice dead. Only a
    // latch, or rows that are missing or gone quiet, can.
    const rows = series[leg.key] ?? []
    if (
      !latched &&
      (!rows.length || isLive(leg.key, recordsByType, series, today))
    ) {
      return null
    }
    // The last week the slice fired is the date the historical era should carry.
    const firing = rows
      .filter(([, n]) => n > 0)
      .map(([weekStart]) => toDay(weekStart))
    return {
      retired_date: retired,
      latched,
      latched_since: latches[leg.key]?.since ?? null,
      status: null,
      last_seen_date: firing.length
        ? firing.reduce((a, b) => (a > b ? a : b))
        : null,
      call_site_count: null,
    }
  }
  const rec = recordsByType[leg.event] ?? {}
  if (!retired && !latched && !DEAD.has(rec.status)) return null
  return {
    retired_date: retired,
    latched,
    latched_since: latches[leg.key]?.since ?? null,
    status: rec.status ?? null,
    last_seen_date: rec.last_seen_date ?? null,
    call_site_count: rec.call_site_count ?? null,
  }
}

type FindingInput = {
  metric: string
  headline: string
  behaviorId?: string | null
  surfaceLabel?: string | null
  eventKey?: string
  suggested?: string
  evidence?: Record<string, any>
}

const finding = (
  caseNumber: number,
  kind: string,
  {
    metric,
    headline,
    behaviorId = null,
    surfaceLabel = null,
    eventKey = '',
    suggested = '',
    evidence,
  }: FindingInput,
): Finding => ({
  case: caseNumber,
  kind,
  behavior_id: behaviorId,
  metric,
  surface_label: surfaceLabel,
  event_key: eventKey,
  suggested,
  evidence: evidence ?? {},
  headline,
})

// Queue C dismissals: the two `dismissed:` rows that name a metric. Queue B rows
// have no metric and are the proposal queue's business.
export const loadDismissals = (path: string): Dismissal[] => {
  if (!existsSync(path)) return []
  const doc = asRecord(load(readFileSync(path, 'utf8'))) ?? {}
  return asArray(doc.dismissed)
    .map((row) => asRecord(row))
    .filter(
      (row): row is Record<string, any> =>
        Boolean(row) && Boolean(row?.event) && Boolean(row?.metric),
    )
}

const INTENT_ACTIONS: Record<string, string> = {
  retire_activity: 'remove this leg from anchored_on',
  successor: 'replace this leg with {successor}',
  relocated: 'keep the leg; check any path: qualifier against {route}',
  not_a_change:
    'no anchored_on change; review it as a possible guard false positive',
}

const formatAction = (intent: string, row: Record<string, any>): string => {
  const template = INTENT_ACTIONS[intent] ?? 'review'
  return template.replace(/\{(successor|route)\}/g, (_match, key: string) => {
    const value = row[key]
    return value === undefined || value === null ? 'None' : String(value)
  })
}

// Intent rows written to clear a pre-merge guard block (DATA-2432). Each is a
// decision already taken in omni that the semantic layer has not caught up with,
// which is case 2. Once the metric stops watching the event (no leg, or only a
// historical one, which the guard does not watch either), the row has done its
// job.
//
// A row with no metric is a dead-listing false positive a PR reported, not a
// metric change, so it is skipped here; the triage skill reviews those as guard
// bugs. A moved row is a refactor the guard already checked against the code, so
// it is skipped too.
export const intentFindings = (
  watchlistPath: string,
  anchors: AnchorMap,
): Finding[] => {
  if (!Object.keys(anchors).length) {
    // Same as align(): without the declaration nothing can be compared, and the
    // monitor already reports the read failure in red.
    return []
  }
  if (!existsSync(watchlistPath)) return []
  const doc = asRecord(load(readFileSync(watchlistPath, 'utf8'))) ?? {}
  const out: Finding[] = []
  for (const rawRow of asArray(doc.intents)) {
    const row = asRecord(rawRow)
    if (!row || !row.metric || row.intent === 'moved') continue
    const metric = String(row.metric)
    const event = String(row.event)
    const watched = new Set(
      (anchors[metric] ?? [])
        .filter((leg) => leg.watched)
        .map((leg) => leg.event),
    )
    if (!watched.has(event)) {
      out.push(
        finding(1, 'intent_row_resolved', {
          metric,
          eventKey: event,
          headline:
            `'${metric}' no longer watches ${event}, so its intent row in ` +
            'monitored_events.yaml has done its job. Delete the row.',
        }),
      )
      continue
    }
    const action = formatAction(String(row.intent), row)
    out.push(
      finding(2, 'declared_leg_changed_by_pr', {
        metric,
        eventKey: event,
        suggested: String(row.successor ?? ''),
        evidence: { ...row },
        headline:
          `A PR changed ${event}, which '${metric}' counts: ` +
          `${String(row.intent)}, "${String(row.reason)}" ` +
          `(${String(row.date)}). Draft the anchored_on change: ${action}.`,
      }),
    )
  }
  return out
}

export type AlignOptions = {
  recordsByType?: RecordMap
  series?: Series
  code?: CodeMap
  watchlistEvents?: Iterable<string>
  latches?: LatchMap
  today: Date | string
  dismissed?: Iterable<Dismissal>
  partialRead?: boolean
}

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

// `partialRead` says some sem file failed to read, so `anchors` is incomplete.
// "No sem file declares this metric" is then unknowable, and case 1 would accuse
// a correct pointer, so that one check is skipped. The read failure itself is
// already reported red through the monitor's anchor problems.
export const align = (
  behaviors: ReadonlyArray<Behavior>,
  anchors: AnchorMap,
  {
    recordsByType = {},
    series = {},
    code = {},
    watchlistEvents = [],
    latches = {},
    today,
    dismissed = [],
    partialRead = false,
  }: AlignOptions,
): Finding[] => {
  if (!Object.keys(anchors).length) {
    // No declaration was read. Comparing against nothing would report every
    // behavior; the monitor already reports the read failure in red.
    return []
  }
  const day = toDay(today)
  const dismissedKeys = new Set(
    [...dismissed].map((r) => `${String(r.metric)}\u0000${String(r.event)}`),
  )
  const isDismissed = (metric: string, key: string) =>
    dismissedKeys.has(`${metric}\u0000${key}`)

  const monitored = new Set(watchlistEvents)
  for (const b of behaviors) {
    for (const raw of asArray(b.surfaces)) {
      // The leg key alone. A path surface watches one slice, so adding the bare
      // event too would let a '/dashboard' surface silence an unwatched declared
      // 'Viewed' or 'Viewed[path=/home]'.
      const key = surfaceKey(asRecord(raw) ?? {})
      if (key) monitored.add(key)
    }
  }

  const findings: Finding[] = []
  // A leg is unmonitored once per metric, however many behaviors point at that
  // metric.
  const seenUnmonitored = new Set<string>()
  for (const b of behaviors) {
    const bid = (b.id ?? null) as string | null
    for (const metric of metricList(b)) {
      const legs = anchors[metric]
      if (legs === undefined) {
        if (!partialRead) {
          findings.push(
            finding(1, 'metric_undeclared', {
              metric,
              behaviorId: bid,
              headline:
                `${bid} points at metric '${metric}', which no sem file ` +
                'declares. Fix the pointer, or the metric is not governed yet.',
            }),
          )
        }
        continue
      }
      const liveLegs = legs.filter((leg) => leg.watched)
      if (!liveLegs.length) continue // an all-historical metric is already reported
      // Registry keys, not series keys. An exclusion narrows what the metric
      // counts over one event; it does not change which call site instruments the
      // behavior, so a surface naming the bare event still matches the leg. A path
      // is the other way round: the slice IS the instrument, so it must match.
      const liveKeys = new Set(liveLegs.map((leg) => leg.registryKey))
      const histKeys = new Set(
        legs.filter((leg) => !leg.watched).map((leg) => leg.registryKey),
      )
      const surfaces = asArray(b.surfaces)
        .map((s) => asRecord(s) ?? {})
        .filter((s): s is Surface => Boolean(surfaceKey(s)))
      const liveUndeclared = surfaces.filter((s) => {
        const key = surfaceKey(s) as string
        return (
          !liveKeys.has(key) &&
          !histKeys.has(key) &&
          isLive(key, recordsByType, series, day)
        )
      })
      const undeclaredKeys = new Set(
        liveUndeclared.map((s) => surfaceKey(s) as string),
      )
      const consumed = new Set<string>()

      for (const leg of liveLegs) {
        const evidence = deadLegEvidence(
          leg,
          recordsByType,
          code,
          latches,
          series,
          day,
        )
        if (evidence === null || !liveUndeclared.length) continue
        // Shift, so a second dead leg pairs with the next unmatched surface rather
        // than telling the reader to replace both legs with the same event. A
        // dismissal rules out that one candidate, not the rest of the queue. A
        // chosen successor is consumed so it is not also reported as a case 3; a
        // dismissed candidate is kept out of case 3 by that same dismissal row,
        // because one dismissal means the surface is not part of the metric for
        // either case.
        let successor: Surface | null = null
        while (liveUndeclared.length) {
          const candidate = liveUndeclared.shift() as Surface
          const key = surfaceKey(candidate) as string
          if (!isDismissed(metric, key)) {
            successor = candidate
            consumed.add(key)
            break
          }
        }
        if (successor === null) continue
        findings.push(
          finding(2, 'declared_leg_dead_with_live_successor', {
            metric,
            behaviorId: bid,
            surfaceLabel: successor.label ?? null,
            eventKey: leg.key,
            suggested: surfaceKey(successor) as string,
            evidence,
            headline:
              `'${metric}' still declares ${leg.key}, which is no longer ` +
              `firing, while ${bid} now fires ${surfaceKey(successor)} on the ` +
              'same behavior. The declaration is behind the product.',
          }),
        )
      }

      for (const s of surfaces) {
        const key = surfaceKey(s) as string
        if (histKeys.has(key)) {
          const suggested = [...liveKeys].sort().join(', ')
          findings.push(
            finding(1, 'surface_on_historical_leg', {
              metric,
              behaviorId: bid,
              surfaceLabel: s.label ?? null,
              eventKey: key,
              suggested,
              headline:
                `${bid}.${String(s.label)} names ${key}, which '${metric}' ` +
                `marks historical. Point it at ${suggested}.`,
            }),
          )
        } else if (
          undeclaredKeys.has(key) &&
          !consumed.has(key) &&
          !isDismissed(metric, key)
        ) {
          findings.push(
            finding(3, 'live_instrument_not_declared', {
              metric,
              behaviorId: bid,
              surfaceLabel: s.label ?? null,
              eventKey: key,
              headline:
                `${bid}.${String(s.label)} fires ${key}, which '${metric}' ` +
                'does not declare. Either the metric should count it, or the ' +
                'behavior overclaims.',
            }),
          )
        }
      }

      for (const leg of liveLegs) {
        if (monitored.has(leg.registryKey)) continue
        const dedupeKey = `${metric}\u0000${leg.registryKey}`
        if (seenUnmonitored.has(dedupeKey)) continue
        seenUnmonitored.add(dedupeKey)
        findings.push(
          finding(1, 'declared_leg_unmonitored', {
            metric,
            behaviorId: bid,
            eventKey: leg.registryKey,
            suggested: leg.registryKey,
            headline:
              `'${metric}' declares ${leg.registryKey}, but no behavior ` +
              'surface or watchlist row names it. Add it to the behavior that ' +
              'answers this metric.',
          }),
        )
      }
    }
  }

  findings.sort(
    (a, b) =>
      a.case - b.case ||
      compareStrings(a.metric, b.metric) ||
      compareStrings(a.behavior_id ?? '', b.behavior_id ?? '') ||
      compareStrings(a.surface_label ?? '', b.surface_label ?? ''),
  )
  return findings
}

const CASE_LABELS: ReadonlyArray<readonly [number, string]> = [
  [1, 'omni is behind the declaration'],
  [2, 'the declaration is behind the product'],
  [3, 'the two disagree on scope'],
]

export const renderSection = (findings: ReadonlyArray<Finding>): string[] => {
  if (!findings.length) return []
  const lines = ['', '### Registry vs semantic layer', '']
  for (const [caseNumber, label] of CASE_LABELS) {
    const rows = findings.filter((f) => f.case === caseNumber)
    if (!rows.length) continue
    lines.push(`**Case ${caseNumber}, ${label}**`)
    lines.push(...rows.map((f) => `- ${f.headline}`))
    lines.push('')
  }
  lines.push('Triage: `/triage-instrumentation-gaps`, Queue C.')
  return lines
}

// Only case 2 reaches Slack: a declaration behind the product is the one shape a
// human outside this loop must hear about. Cases 1 and 3 are registry housekeeping.
export const slackItems = (
  findings: ReadonlyArray<Finding>,
): Record<string, unknown>[] =>
  findings
    .filter((f) => f.case === 2)
    .map((f) => ({
      id: '(anchor alignment)',
      event_type: f.event_key || '(anchor alignment)',
      rank: 5,
      okr: f.metric,
      rules_tier: 'yellow',
      tier: 'yellow',
      headline: f.headline,
      action:
        'Run /triage-instrumentation-gaps Queue C to draft the anchored_on change.',
    }))
