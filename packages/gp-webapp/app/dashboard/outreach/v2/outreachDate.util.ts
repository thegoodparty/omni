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
const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/

export const shortOutreachDate = (
  raw: string | Date,
  { instant = false }: { instant?: boolean } = {},
): string => {
  if (typeof raw !== 'string' || instant) return format(raw, 'MMM d')
  const dateOnly = DATE_ONLY.exec(raw)
  return format(parseISO(dateOnly?.[1] ?? raw), 'MMM d')
}

// The calendar day shortOutreachDate shows for a non-email value.
const shownDay = (raw: string | Date): string => {
  if (typeof raw !== 'string') return format(raw, 'yyyy-MM-dd')
  const dateOnly = DATE_ONLY.exec(raw)
  return dateOnly?.[1] ?? format(parseISO(raw), 'yyyy-MM-dd')
}

// The day a row is shown under: a paid draft's planned day, then the day a
// text goes out, then its send instant, then when it was made. A Serve text
// has no instant, so without its day it read as the day it was bought, days
// before it went out. Fulfilment can text before the scheduled day, so a
// first reply on an earlier day dates the send instead: no row reads as sent
// after someone answered it. A recorded `sentOn` (staff's, or the results
// upload's) is the real day and beats all of these.
export const outreachRowDate = (row: {
  plannedSendAt?: Date | string | null
  sentOn?: string | null
  scheduledLocalDate?: string | null
  date?: Date | string | null
  createdAt?: Date | string
  firstReplyAt?: Date | string | null
}): { raw: Date | string; dayOnly: boolean } | null => {
  if (row.sentOn) return { raw: row.sentOn, dayOnly: true }
  if (row.plannedSendAt) return { raw: row.plannedSendAt, dayOnly: false }
  const raw = row.date ?? row.createdAt
  const shown = row.scheduledLocalDate
    ? { raw: row.scheduledLocalDate, dayOnly: true }
    : raw
      ? { raw, dayOnly: false }
      : null
  if (!shown || !row.firstReplyAt) return shown
  // A Date, so an instant at midnight UTC is never read as a UTC day.
  const replied = new Date(row.firstReplyAt)
  return format(replied, 'yyyy-MM-dd') < shownDay(shown.raw)
    ? { raw: replied, dayOnly: false }
    : shown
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
