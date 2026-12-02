import { ABSOLUTE_FLOOR, MIN_BASELINE_WEEKS } from './analytics-event-health'

export const LATCH_AFTER_WEEKS = 2
export const LATCH_BREAK_PCT = 0.1
export const RECOVERY_PCT = 0.5

export type Week = [Date, number]
export type WeekSeries = Record<string, Week[]>

export type LatchRecord = {
  metric: string
  since: string
  reference: number
  consecutive: number
  latched: boolean
}

export type LatchState = Record<string, LatchRecord>

const DAY_MS = 86_400_000

const asUtcDate = (value: Date | string): Date => {
  if (value instanceof Date) {
    return new Date(
      Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
    )
  }
  const [year, month, day] = value.slice(0, 10).split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

export const addDays = (value: Date, days: number): Date =>
  new Date(asUtcDate(value).getTime() + days * DAY_MS)

const dayOfWeek = (value: Date): number => asUtcDate(value).getUTCDay()

export const startOfWeek = (value: Date): Date => {
  const date = asUtcDate(value)
  const offset = (dayOfWeek(date) + 6) % 7
  return addDays(date, -offset)
}

export const isoDate = (value: Date): string =>
  asUtcDate(value).toISOString().slice(0, 10)

const reference = (weeks: Week[]): number | null => {
  if (weeks.length < MIN_BASELINE_WEEKS) return null
  const baseline = weeks.slice(-MIN_BASELINE_WEEKS, -1).map(([, n]) => n)
  if (!baseline.length) return null
  const mean = baseline.reduce((sum, n) => sum + n, 0) / baseline.length
  return mean > 0 ? mean : null
}

const isBroken = (current: number, reference: number): boolean =>
  reference < ABSOLUTE_FLOOR
    ? current === 0
    : current < LATCH_BREAK_PCT * reference

const isRecovered = (current: number, reference: number): boolean =>
  current >= RECOVERY_PCT * reference

const consecutiveBroken = (weeks: Week[], reference: number): number => {
  let count = 0
  for (const [, n] of [...weeks].reverse()) {
    if (!isBroken(n, reference)) break
    count += 1
  }
  return count
}

export const warehouseLastLoaded = (series: WeekSeries): Date | null => {
  let last: Date | null = null
  for (const weeks of Object.values(series)) {
    for (const [weekStart] of weeks) {
      if (last === null || weekStart.getTime() > last.getTime()) last = weekStart
    }
  }
  return last
}

export const densify = (
  weeks: Week[],
  today: Date,
  lastLoaded: Date | null,
): Week[] => {
  if (!weeks.length) return []
  const step = 7 * DAY_MS
  const lastComplete = addDays(startOfWeek(today), -7)
  const ceiling =
    lastLoaded !== null && lastLoaded.getTime() < lastComplete.getTime()
      ? lastLoaded
      : lastComplete
  const observed = new Map(weeks.map(([week, n]) => [week.getTime(), n]))
  const filled: Week[] = []
  for (let cursor = weeks[0][0].getTime(); cursor <= ceiling.getTime(); cursor += step) {
    filled.push([new Date(cursor), observed.get(cursor) ?? 0])
  }
  return filled
}

const sanitizeRecord = (raw: unknown): Partial<LatchRecord> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = { ...(raw as Record<string, unknown>) }
  const stored = record.reference
  if (stored !== undefined && stored !== null) {
    const parsed = typeof stored === 'number' ? stored : Number(stored)
    if (!Number.isFinite(parsed)) return {}
    record.reference = parsed
  }
  if (Object.keys(record).length && record.since == null) return {}
  return record as Partial<LatchRecord>
}

export const updateLatches = (
  prior: LatchState,
  series: WeekSeries,
  watched: Record<string, string>,
  today: Date,
): LatchState => {
  const state: LatchState = {}
  const lastLoaded = warehouseLastLoaded(series)
  for (const [key, metric] of Object.entries(watched)) {
    const rawWeeks = series[key] ?? []
    const record = sanitizeRecord((prior as Record<string, unknown>)[key])
    const hasRecord = Object.keys(record).length > 0

    if (!rawWeeks.length) {
      if (hasRecord) state[key] = { ...(record as LatchRecord), metric }
      continue
    }

    const weeks = densify(rawWeeks, today, lastLoaded)
    if (!weeks.length) {
      if (hasRecord) state[key] = { ...(record as LatchRecord), metric }
      continue
    }
    const current = weeks[weeks.length - 1][1]

    const storedReference = record.reference
    const base =
      storedReference !== undefined && storedReference !== null
        ? storedReference
        : reference(weeks)
    if (base === null || base === undefined) continue

    if (!hasRecord) {
      if (!isBroken(current, base)) continue
      const consecutive = consecutiveBroken(weeks, base)
      state[key] = {
        metric,
        since: isoDate(weeks[weeks.length - consecutive][0]),
        reference: Math.round(base * 10) / 10,
        consecutive,
        latched: consecutive >= LATCH_AFTER_WEEKS,
      }
      continue
    }

    if (isRecovered(current, base)) continue

    const consecutive = consecutiveBroken(weeks, base)
    const since =
      record.since ?? isoDate(weeks[weeks.length - consecutive][0])

    state[key] = {
      metric,
      since,
      reference: Math.round(base * 10) / 10,
      consecutive,
      latched:
        Boolean(record.latched) || consecutive >= LATCH_AFTER_WEEKS,
    }
  }
  return state
}
