// The `behaviors:` key of monitored_events.yaml: what we are trying to measure
// (DATA-2316).
//
// A behavior is a question plus the surfaces where it happens plus the event
// instrumenting each surface. Validation fails the run loudly rather than
// degrading to empty coverage: silent degradation is what made divergence() inert
// for a month, and a registry that quietly reports zero surfaces would report
// perfect health.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'
import { Leg } from './sem-anchors'

const HERE = dirname(fileURLToPath(import.meta.url))

// The watchlist itself stays owned by the health monitor; this module only needs
// the path so its readers work with no other module loaded.
export const WATCHLIST = resolve(
  HERE,
  '../../packages/runbooks/scripts/python/monitored_events.yaml',
)

export const BEHAVIOR_FIELDS = new Set([
  'id',
  'question',
  'question_ref',
  'answers',
  'product',
  'metric',
  'surfaces',
  'superseded',
  'headline',
  'caveats',
  'asked_by',
  'review',
])

export const SURFACE_FIELDS = new Set([
  'path',
  'label',
  'instrumented_by',
  'page_path',
])

export const PRODUCTS = new Set(['win', 'serve', 'both'])

export type Surface = {
  path?: string
  label?: string
  instrumented_by?: string | null
  page_path?: string | null
  [key: string]: unknown
}

export type Review = {
  interval_days?: unknown
  last_reviewed?: unknown
  reviewed_by?: unknown
  [key: string]: unknown
}

export type Behavior = {
  id?: string
  question?: string
  question_ref?: string | null
  product?: string
  metric?: string | string[] | null
  surfaces?: Surface[]
  review?: Review
  [key: string]: unknown
}

const asRecord = (value: unknown): Record<string, any> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : undefined

export const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

// Python's `repr` for the values these messages interpolate: strings in single
// quotes, lists in brackets. The messages are the operator interface, so they
// stay byte-identical to the Python module's.
const repr = (value: unknown): string => {
  if (typeof value === 'string') return `'${value}'`
  if (Array.isArray(value)) return `[${value.map(repr).join(', ')}]`
  return String(value)
}

export const readYamlText = (path: string): Record<string, any> =>
  asRecord(load(readFileSync(path, 'utf8'))) ?? {}

// Absent key or absent file -> [], so the surface can land before any behavior
// exists.
export const loadBehaviors = (path: string = WATCHLIST): Behavior[] =>
  existsSync(path)
    ? asArray(readYamlText(path).behaviors)
        .map((row) => asRecord(row))
        .filter((row): row is Record<string, any> => Boolean(row?.id))
    : []

// An explicit null instrumented_by means the surface is known-uninstrumented,
// which is how partial coverage is declared. It is a fact, not an absence to be
// filled in.
export const instrumentingEvents = (behavior: Behavior): string[] =>
  asArray(behavior.surfaces)
    .map((surface) => asRecord(surface)?.instrumented_by)
    .filter((name): name is string => Boolean(name))

// The semantic-layer metric name(s) this behavior answers. A pointer, never a
// definition: the metric's events live in gp-data-platform's anchored_on.
export const metricList = (behavior: Behavior): string[] => {
  const metric = behavior.metric
  if (!metric) return []
  const values = Array.isArray(metric) ? metric : [metric]
  return values.map((value) => String(value))
}

// The key the monitor watches this surface under. Delegates to
// `Leg.registryKey` rather than restating the format, so a page_path surface and
// a path-qualified leg cannot drift apart.
export const surfaceKey = (surface: Surface): string | null => {
  const name = surface.instrumented_by
  if (!name) return null
  return new Leg(name, surface.page_path).registryKey
}

export const parseIsoDate = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const [, year, month, day] = match
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().slice(0, 10) === `${year}-${month}-${day}`
    ? parsed.toISOString().slice(0, 10)
    : null
}

export const todayIso = (): string => new Date().toISOString().slice(0, 10)

export type ValidateOptions = {
  catalogEventTypes: Set<string>
  watchlistEvents: string[]
  today?: string
}

// Return every problem found, so one run names all of them rather than one per
// fix cycle.
//
// Rule 8 is a hard failure and not a warning: during migration `events:` and
// `behaviors:` coexist, and a duplicated anchor is the one place they can
// silently contradict each other.
export const validateBehaviors = (
  behaviors: Behavior[],
  { catalogEventTypes, watchlistEvents, today = todayIso() }: ValidateOptions,
): string[] => {
  const errors: string[] = []
  const seenIds = new Set<string>()
  const seenRefs = new Map<string, string>()
  const watchlist = new Set(watchlistEvents)

  for (const b of behaviors) {
    const rawId = b.id
    const bid = rawId === undefined ? '<missing id>' : rawId
    const surfaces = asArray(b.surfaces).map((s) => asRecord(s) ?? {})

    for (const field of Object.keys(b)
      .filter((key) => !BEHAVIOR_FIELDS.has(key))
      .sort()) {
      errors.push(`${bid}: unknown field ${repr(field)}`)
    }

    if (seenIds.has(bid)) errors.push(`${bid}: duplicate id`)
    seenIds.add(bid)

    const ref = b.question_ref
    if (ref) {
      const refKey = String(ref)
      const owner = seenRefs.get(refKey)
      if (owner !== undefined && owner !== bid) {
        errors.push(
          `${bid}: duplicate question_ref ${repr(refKey)}, also on ${owner}`,
        )
      }
      if (owner === undefined) seenRefs.set(refKey, bid)
    }

    // A behavior carrying a question_ref is a filed question accepted before
    // anyone enumerated where it happens, which is legal and reads as uncovered
    // downstream. Without a ref there is no such excuse — the entry is just
    // incomplete.
    if (!surfaces.length && !ref) {
      errors.push(`${bid}: no surfaces declared`)
    }

    if (!PRODUCTS.has(String(b.product))) {
      errors.push(
        `${bid}: product must be one of ${repr([...PRODUCTS].sort())}`,
      )
    }

    const metric = b.metric
    if (metric !== undefined && metric !== null) {
      const values = Array.isArray(metric) ? metric : [metric]
      if (
        !values.every((value) => typeof value === 'string' && value.length > 0)
      ) {
        errors.push(
          `${bid}: metric must be a non-empty string or a list of them`,
        )
      } else if (!surfaces.length) {
        errors.push(`${bid}: metric declared but the behavior has no surfaces`)
      }
    }

    for (const s of surfaces) {
      for (const field of Object.keys(s)
        .filter((key) => !SURFACE_FIELDS.has(key))
        .sort()) {
        errors.push(`${bid}: surface has unknown field ${repr(field)}`)
      }
      if (!s.path) errors.push(`${bid}: surface missing path`)
      if (!s.label) {
        errors.push(`${bid}: surface ${String(s.path)} missing label`)
      }
      if (!('instrumented_by' in s)) {
        errors.push(
          `${bid}: surface ${String(s.path)} must set instrumented_by ` +
            '(use null to declare it uninstrumented)',
        )
      } else if (s.instrumented_by === '') {
        // An empty string would silently read as a declared gap downstream; only
        // an explicit null carries that intent.
        errors.push(
          `${bid}: surface ${String(s.path)} has an empty instrumented_by ` +
            '(use null to declare it uninstrumented)',
        )
      }
      const name = s.instrumented_by
      if (name && !catalogEventTypes.has(name)) {
        errors.push(
          `${bid}: instrumented_by ${repr(name)} is not in the Amplitude ` +
            'catalog',
        )
      }
      if (name && watchlist.has(name)) {
        errors.push(
          `${bid}: ${repr(name)} already migrated to a behavior; delete its ` +
            'events: row',
        )
      }
      const pagePath = s.page_path
      if (
        pagePath !== undefined &&
        pagePath !== null &&
        !(typeof pagePath === 'string' && pagePath.startsWith('/'))
      ) {
        errors.push(
          `${bid}: surface ${String(s.label)} page_path needs a leading slash`,
        )
      }
    }

    const review = asRecord(b.review) ?? {}
    const last = parseIsoDate(review.last_reviewed)
    if (last === null) {
      errors.push(`${bid}: review.last_reviewed missing or not an ISO date`)
    } else if (last > today) {
      errors.push(`${bid}: review.last_reviewed is in the future`)
    }
    if (!review.reviewed_by) errors.push(`${bid}: review.reviewed_by missing`)
    if (!Number.isInteger(review.interval_days)) {
      errors.push(`${bid}: review.interval_days must be an int`)
    }
  }

  return errors
}

export type ValidatedOptions = {
  watchlistEvents?: string[]
  today?: string
}

// The entry point for the explorer's questions layer, so the registry's rules
// bind the scheduled loop and not just the test suite. Throws on any error rather
// than degrading to partial coverage. `event_state_assembler`'s assembly
// deliberately stays on `loadBehaviors`: its event rows must survive a corrupt
// registry (blank questions column), while the explorer snapshot still fails its
// step loudly.
//
// `catalogEventTypes` is the set of names the registry itself uses, not the live
// Amplitude catalog: an instrumented-but-not-yet-ingested event is legitimate and
// would turn rule 3 red on the first scheduled run. Checking instrumented_by
// against the live catalog is deferred to DATA-2302.
//
// `watchlistEvents` is passed in rather than read here, so this module keeps no
// dependency on the health monitor.
export const loadValidatedBehaviors = (
  path: string = WATCHLIST,
  { watchlistEvents = [], today }: ValidatedOptions = {},
): Behavior[] => {
  const behaviors = loadBehaviors(path)
  const named = new Set(behaviors.flatMap((b) => instrumentingEvents(b)))
  const errors = validateBehaviors(behaviors, {
    catalogEventTypes: named,
    watchlistEvents,
    today,
  })
  if (errors.length) {
    throw new Error('invalid behavior registry:\n' + errors.join('\n'))
  }
  return behaviors
}
