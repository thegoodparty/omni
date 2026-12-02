/**
 * Build the analytics-event explorer's data file: everything the page renders, in one JSON.
 *
 * Joins, all in one pass:
 *   - event-state-assembler's assemble()
 *   - accepted rows of event_anchors.json (where_it_fires / url, where Govern has none)
 *   - monitored_events.yaml behaviors + derived coverage (the questions layer)
 *   - area rollup derived from the event display-name prefix
 *   - optional 9-week series per event from Databricks (--series)
 *
 * Usage:
 *   npx tsx scripts/analytics-governance/event-explorer-snapshot.ts --series \
 *     -o packages/runbooks/surfaces/event-explorer/data/event-explorer.json
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as aeh from './analytics-event-health'
import * as bcov from './behavior-coverage'
import * as brg from './behavior-registry'
import * as esa from './event-state-assembler'
import * as sem from './sem-anchors'

export const anchors = path.join(esa.dataDir, 'event_anchors.json')

export const provenanceCols = [
  'instrumented_pr',
  'instrumented_date',
  'instrumented_author_email',
  'retired_pr',
  'retired_date',
  'retired_author_email',
] as const

// --- hand-kept consumer links -------------------------------------------------------
// Where a question has actually been answered, and where an event is consumed downstream.
// Hand-maintained until the registry carries an "Answer link" field and the data
// dictionary names its source events (see the DATA-2506 follow-ups). Empty entries
// simply render nothing, so a stale map degrades to the previous behaviour.

type Answer = { label: string; url: string }

// question id -> the report or one-pager that answers it. Which questions DATA-2247
// actually closed is a judgement call, recorded here rather than inferred at render time
// so it is one line to correct.
export const answers: Record<string, Answer> = {
  // The report's central claim: engagement against real electoral outcome.
  usage_to_election_outcome: {
    label: 'Win engagement report (DATA-2247)',
    url: 'https://claude.ai/code/artifact/f9f3474a-d05f-4dcd-90da-bc9b2ee43aac',
  },
  // The report defines the sender/viewer engagement ladder, which is the "what does
  // active mean" half of this question.
  weekly_active_candidates: {
    label: 'Win engagement report (DATA-2247)',
    url: 'https://claude.ai/code/artifact/f9f3474a-d05f-4dcd-90da-bc9b2ee43aac',
  },
  // The one-page framing note: who signs up has changed, and how.
  acquisition_source_to_activation: {
    label: 'Who uses Win (one-pager)',
    url: 'https://claude.ai/code/artifact/1b812614-a5e2-41cf-a3dc-cfe9bd100553',
  },
}

// Events the report consumed. Its viewer leg rests on the DATA-2173 dashboard-event
// union, so all three legs of that union are consumers, including the retired one.
export const reportConsumers = [
  'Dashboard - Candidate Dashboard Viewed',
  'Dashboard - Campaign Plan Viewed',
  'Campaign Plan - Campaign Tracker Viewed',
]

const winReport = {
  kind: 'report',
  label: 'Win engagement report (DATA-2247)',
  url: 'https://claude.ai/code/artifact/f9f3474a-d05f-4dcd-90da-bc9b2ee43aac',
}

// event display name -> the columns and reports that consume it. No column entries until
// the data dictionary names its source events (DATA-2473).
export const usedBy: Record<string, Record<string, string>[]> =
  Object.fromEntries(reportConsumers.map((name) => [name, [winReport]]))

/**
 * The sheet stringified everything on the way out; the assembler hands back real dates
 * and nulls. The page's fields are strings or numbers, so flatten here.
 */
export const cell = (value: unknown): unknown => {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString()
  return value
}

/**
 * The sheet's own rows, from the assembler rather than from the sheet. Reading the
 * published tab would make this wait on the sheet step, need Google credentials, and leave
 * the page one run behind whenever that step skips.
 */
export const assembled = async (
  options: esa.AssembleOptions = {},
): Promise<{
  rows: Record<string, unknown>[]
  meta: Record<string, unknown>
}> => {
  const result = await esa.assemble(todayIso(), options)
  const rows = result.rows.map((row) =>
    Object.fromEntries(Object.entries(row).map(([k, v]) => [k, cell(v)])),
  )
  return { rows, meta: result.meta }
}

export const surfaceTag = 'surface:'

/**
 * `campaign-details` -> `Campaign Details`, matching the prefix-derived areas.
 * Capitalises rather than title-cases so `10dlc` is not mangled into `10Dlc`.
 */
export const label = (slug: string): string =>
  slug
    .replace(/-/g, ' ')
    .split(' ')
    .filter((w) => w !== '')
    .map((w) => w.slice(0, 1).toUpperCase() + w.slice(1))
    .join(' ')

/**
 * Product area: a declared `surface:` tag when there is one, the nav-label prefix of the
 * display name otherwise.
 *
 * The prefix files an event by what it is called, so renaming an event silently re-files
 * it — and five events renamed in DATA-2525 needed exactly that separated (DATA-2532). A
 * `surface:` tag says where the event fires independently of its name; `product:` already
 * says which product owns it. The prefix stays as the fallback because it groups 449 of
 * 592 events correctly with no tagging work at all.
 */
export const areaOf = (displayName: string, tags: string[] = []): string => {
  for (const tag of tags) {
    if (tag.startsWith(surfaceTag)) {
      const declared = label(tag.slice(surfaceTag.length).trim())
      if (declared) return declared
    }
  }
  return displayName.includes(' - ')
    ? displayName.split(' - ')[0].trim()
    : 'Uncategorised'
}

export const loadAcceptedAnchors = (
  statePath = anchors,
): Record<string, Record<string, unknown>> => {
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<
    string,
    Record<string, unknown>
  >
  return Object.fromEntries(
    Object.entries(state).filter(([, v]) => v.disposition === 'accepted'),
  )
}

/**
 * event_type -> every governed metric it feeds, from the semantic layer's legs.
 *
 * Keyed on the leg's plain event name, not its series key. The assembler's `okr` column
 * serves the dormancy watch, so it drops historical legs, keys a qualified leg as
 * `Event[excluding method=manual]` (which matches no event) and keeps one metric per
 * event. That is right for an alarm and wrong for "does this feed an OKR": it left
 * Campaign Completed, which feeds two metrics, with none.
 */
export const okrLegs = (
  semAnchors: sem.AnchorMap,
): Record<string, Record<string, unknown>[]> => {
  const out: Record<string, Record<string, unknown>[]> = {}
  for (const [metric, legs] of Object.entries(semAnchors)) {
    for (const leg of legs) {
      const quals: string[] = leg.path ? [`on ${leg.path}`] : []
      for (const [prop, vals] of leg.excluding) {
        quals.push(`excluding ${prop}=${vals.join(', ')}`)
      }
      out[leg.event] = out[leg.event] ?? []
      out[leg.event].push({
        metric,
        qualifier: quals.join('; '),
        historical: !leg.watched,
      })
    }
  }
  return out
}

export const buildEvents = (
  rows: Record<string, unknown>[],
  anchorIndex: Record<string, Record<string, unknown>>,
  series: Record<string, number[]>,
  okr: Record<string, Record<string, unknown>[]> = {},
): Record<string, unknown>[] => {
  const out: Record<string, unknown>[] = []
  for (const r of rows) {
    const name = String(r.event)
    // Anchors are keyed on the display name in the queue file.
    const a = anchorIndex[name] ?? anchorIndex[String(r.event_type)] ?? {}
    const tags = String(r.tags)
      .split(', ')
      .filter((t) => t !== '')
    out.push({
      event_type: r.event_type,
      display_name: name,
      area: areaOf(name, tags),
      description: r.description,
      status: r.status,
      fires_on: r.where_it_fires || a.fires_on || '',
      url: r.url || a.url || '',
      fires_on_source: r.where_it_fires ? 'govern' : a.fires_on ? 'anchor' : '',
      anchor_confidence: a.confidence ?? '',
      anchor_flag_reason: a.flag_reason ?? '',
      // Call-site path: lets the page fall back to "which product owns this directory"
      // when nobody applied a product tag.
      code_path: String(a.evidence ?? '').split(':')[0],
      count_30d: Math.trunc(Number(r.event_count_30d || 0)),
      count_total: Math.trunc(Number(r.event_count || 0)),
      last_seen: r.last_seen_date,
      first_seen: r.first_seen_date,
      series: series[String(r.event_type)] ?? [],
      tags,
      okr: r.okr,
      okr_metrics: okr[String(r.event_type)] ?? [],
      supersession: r.supersession,
      declared_intent: r.declared_intent,
      watchlist_status: r.watchlist_status,
      questions: String(r.questions)
        .split('; ')
        .filter((q) => q !== ''),
      used_by: usedBy[name] ?? [],
      provenance: Object.fromEntries(provenanceCols.map((c) => [c, r[c]])),
    })
  }
  return out
}

/**
 * One entry per behavior, keeping the human surface labels and the caveat. The headline is
 * the readable half of that caveat; the prose stays, one click down, for whoever has to
 * write the query.
 */
export const buildQuestions = (
  byType: Record<string, Record<string, unknown>>,
  watchlist = brg.WATCHLIST,
): Record<string, unknown>[] => {
  const behaviors = brg.loadValidatedBehaviors(watchlist) as unknown as Record<
    string,
    unknown
  >[]
  const out: Record<string, unknown>[] = []
  for (const b of behaviors) {
    const st = bcov.behaviorState(b, byType)
    const id = String(b.id ?? '')
    out.push({
      id,
      question: b.question ?? '',
      also_answers: ((b.answers as unknown[]) ?? []).map((a) => String(a)),
      coverage: st.coverage,
      product: b.product ?? '',
      asked_by: b.asked_by ?? '',
      headline: b.headline ?? '',
      caveats: b.caveats ?? '',
      okr: b.okr ?? '',
      clickup_task: b.question_ref ?? '',
      answer_url: answers[id]?.url ?? '',
      answer_label: answers[id]?.label ?? '',
      surfaces: st.surfaces,
    })
  }
  const order: Record<string, number> = {
    uncovered: 0,
    orphaned: 0,
    partial: 1,
    covered: 2,
  }
  out.sort((a, b) => {
    const oa = order[String(a.coverage)] ?? 9
    const ob = order[String(b.coverage)] ?? 9
    if (oa !== ob) return oa - ob
    const qa = String(a.question)
    const qb = String(b.question)
    return qa < qb ? -1 : qa > qb ? 1 : 0
  })
  return out
}

export const buildAreas = (
  events: Record<string, unknown>[],
): Record<string, unknown>[] => {
  const by: Record<string, Record<string, number>> = {}
  for (const e of events) {
    const area = String(e.area)
    by[area] = by[area] ?? {}
    const status = String(e.status)
    by[area][status] = (by[area][status] ?? 0) + 1
  }
  const areas = Object.entries(by).map(([name, counts]) => ({
    name,
    total: Object.values(counts).reduce((sum, n) => sum + n, 0),
    counts,
  }))
  areas.sort((a, b) => b.total - a.total)
  return areas
}

export type WeeklySeries = Record<string, number[]>

/**
 * Dense 9-week series per event, ascending, from the monitor's existing query.
 *
 * `weeklySeries` omits weeks with no rows entirely, so a silent week would otherwise
 * vanish rather than render as a zero — the exact shape a sparkline exists to show.
 * Densify against the full week axis.
 */
export const fetchSeries = async (
  runQuery: aeh.QueryRunner,
): Promise<{ weeks: string[]; series: WeeklySeries }> => {
  const rows = await aeh.fetchWeekly(runQuery)
  const today = new Date()
  const currentMonday = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()),
  )
  currentMonday.setUTCDate(
    currentMonday.getUTCDate() - ((currentMonday.getUTCDay() + 6) % 7),
  )
  const raw = aeh.weeklySeries(rows, currentMonday)
  const weekSet = new Set<string>()
  for (const pairs of Object.values(raw))
    for (const [w] of pairs) weekSet.add(isoWeek(w))
  const weeks = [...weekSet].sort()
  const axis = new Map(weeks.map((w, i) => [w, i]))
  const dense: WeeklySeries = {}
  for (const [et, pairs] of Object.entries(raw)) {
    const vec = new Array(weeks.length).fill(0)
    for (const [w, n] of pairs)
      vec[axis.get(isoWeek(w)) as number] = Math.trunc(n)
    dense[et] = vec
  }
  return { weeks, series: dense }
}

const isoWeek = (d: Date): string => d.toISOString().slice(0, 10)

export const todayIso = (): string => new Date().toISOString().slice(0, 10)

export type BuildDocumentOptions = {
  runQuery?: aeh.QueryRunner
  withSeries?: boolean
  series?: { weeks: string[]; series: WeeklySeries }
  anchorsPath?: string
  semRead?: sem.SemReader
}

/**
 * The page's one JSON. Split out from the CLI so a test can drive the whole build from
 * fixtures: the CLI is I/O and flags, this is the document.
 */
export const buildDocument = async (
  options: BuildDocumentOptions = {},
): Promise<Record<string, unknown>> => {
  const { rows, meta } = await assembled(
    options.runQuery ? { runQuery: options.runQuery } : {},
  )
  const anchorIndex = loadAcceptedAnchors(options.anchorsPath)

  let weeks: string[] = []
  let series: WeeklySeries = {}
  if (options.series) {
    weeks = options.series.weeks
    series = options.series.series
  } else if (options.withSeries && options.runQuery) {
    const fetched = await fetchSeries(options.runQuery)
    weeks = fetched.weeks
    series = fetched.series
  }

  const { anchors: semAnchors, problems } = await sem.loadAnchors(
    null,
    options.semRead,
  )
  for (const problem of problems)
    process.stderr.write(`  OKR legs: ${problem}\n`)
  const events = buildEvents(rows, anchorIndex, series, okrLegs(semAnchors))
  const byType = Object.fromEntries(
    events.map((e) => [String(e.event_type), { status: e.status }]),
  )
  const questions = buildQuestions(byType, esa.defaultWatchlist)
  const areas = buildAreas(events)

  return {
    refreshed_at: meta.refreshed_at ?? '',
    generated_at: todayIso(),
    source: 'assembled event state + accepted anchors + question registry',
    series_weeks: weeks,
    events,
    questions,
    areas,
    okr_labels: await sem.loadMetricLabels(null, options.semRead),
  }
}

const parseArgs = (argv: string[]) => {
  const args = { series: false, out: 'event-explorer.json' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--series') args.series = true
    else if (arg === '-o' || arg === '--out') {
      args.out = argv[i + 1]
      i += 1
    }
  }
  return args
}

export const main = async (
  argv: string[] = process.argv.slice(2),
): Promise<number> => {
  const args = parseArgs(argv)
  process.stdout.write('assembling event state...\n')
  let doc: Record<string, unknown>
  if (args.series) {
    process.stdout.write('querying Databricks for weekly series...\n')
    try {
      doc = await buildDocument({
        withSeries: true,
        runQuery: (await import('./databricks-query')).runQuery,
      })
    } catch (exc) {
      // Fail the run rather than write a sparkline-less file. The workflow commits
      // whatever this writes and the republish puts it on the live page, so degrading
      // here would silently replace every working sparkline with "no data" until the
      // next good run.
      process.stderr.write(`  SERIES FAILED: ${String(exc)}\n`)
      return 1
    }
  } else {
    doc = await buildDocument()
  }

  const events = doc.events as Record<string, unknown>[]
  const questions = doc.questions as Record<string, unknown>[]
  const areas = doc.areas as Record<string, unknown>[]
  const weeks = doc.series_weeks as string[]
  fs.writeFileSync(args.out, JSON.stringify(doc, null, 1))
  const kb = fs.statSync(args.out).size / 1024

  const filled = events.filter((e) => e.fires_on).length
  const coverage: Record<string, number> = {}
  for (const q of questions) {
    const k = String(q.coverage)
    coverage[k] = (coverage[k] ?? 0) + 1
  }
  process.stdout.write(`\nwrote ${args.out}  (${Math.round(kb)} KB)\n`)
  process.stdout.write(
    `  events    ${events.length}   fires_on filled ${filled} (${
      events.length ? Math.floor((100 * filled) / events.length) : 0
    }%)\n`,
  )
  process.stdout.write(
    `  questions ${questions.length}  ${JSON.stringify(coverage)}\n`,
  )
  process.stdout.write(`  areas     ${areas.length}\n`)
  process.stdout.write(`  series    ${weeks.length ? 'yes' : 'no'}\n`)
  process.stdout.write(
    `  okr       ${events.filter((e) => (e.okr_metrics as unknown[]).length).length} events feed a governed metric\n`,
  )
  return 0
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().then((code) => process.exit(code))
}
