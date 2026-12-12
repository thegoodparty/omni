import { format, parseISO } from 'date-fns'
import type { DateTexts } from '@shared/ui/ViewerLocalDate'

// Prototype date display ("Sent Sep 8") — short month, no year.
//
// Not dateUsHelper: its +8h shim exists for date-only values parsed as UTC
// midnight, and applied to the real send instants v2 rows carry it pushes any
// send scheduled in the evening onto the next calendar day (Sep 7 23:00Z
// rendered "Sep 8"). Format real instants in the viewer's timezone; a
// midnight-UTC timestamp is a legacy date-only value, so keep its UTC
// calendar day instead of letting western timezones shift it a day back.
//
// An email row's date is always a real send time, and 7 PM Eastern in winter
// is exactly midnight UTC, so `instant` skips the date-only reading.
export const shortOutreachDate = (
  raw: string | Date,
  { instant = false }: { instant?: boolean } = {},
): string => {
  if (typeof raw !== 'string' || instant) return format(raw, 'MMM d')
  const dateOnly = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/.exec(raw)
  return format(parseISO(dateOnly?.[1] ?? raw), 'MMM d')
}

// The UTC calendar day of an instant, formatted the way the row's local text
// is. Built as a local date from the UTC parts so date-fns, which formats in
// the runtime's zone, prints the day the server already has.
const utcCalendarDay = (raw: string | Date): string => {
  const d = new Date(raw)
  return format(
    new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
    'MMM d',
  )
}

// A bare `yyyy-MM-dd` has no time, so it names the same day in every zone.
// Parsed as an instant it is UTC midnight (`new Date('2026-09-07')`), which a
// western viewer reads as the day before, so it must not be routed through
// `utcCalendarDay` or through `shortOutreachDate`'s instant branch.
const isBareDate = (raw: string | Date): boolean =>
  typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)

/**
 * The two texts a history row's date renders as: `stable` says the same thing
 * on the server and in the browser's first pass, `local` is the viewer's zone
 * and replaces it after mount. Render them through <ViewerLocalDate>; a real
 * send instant formatted straight into server markup is what threw React #418
 * (ENG-11892). A date-only row parses at local midnight, so its day is the
 * same everywhere and both texts already match.
 */
export const shortOutreachDateTexts = (
  raw: string | Date,
  { instant = false }: { instant?: boolean } = {},
): DateTexts => {
  // A bare `yyyy-MM-dd` names a day, not an instant, so the `instant` reading
  // does not apply: parsed as an instant it is UTC midnight, which moves the
  // day back one for any viewer west of UTC. Keep both texts on the written
  // day, which date-fns reads at local midnight and so prints everywhere.
  const bareDate = isBareDate(raw)
  const local = shortOutreachDate(raw, { instant: instant && !bareDate })
  const stable = bareDate ? local : utcCalendarDay(raw)
  return { stable, local }
}
