import { format, parseISO } from 'date-fns'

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

// The day a row is shown under: a paid draft's planned day, then the day a
// text goes out, then its send instant, then when it was made. A Serve text
// has no instant, so without its day it read as the day it was bought, days
// before it went out.
export const outreachRowDate = (row: {
  plannedSendAt?: Date | string | null
  scheduledLocalDate?: string | null
  date?: Date | string | null
  createdAt?: Date | string
}): { raw: Date | string; dayOnly: boolean } | null => {
  if (row.plannedSendAt) return { raw: row.plannedSendAt, dayOnly: false }
  if (row.scheduledLocalDate) {
    return { raw: row.scheduledLocalDate, dayOnly: true }
  }
  const raw = row.date ?? row.createdAt
  return raw ? { raw, dayOnly: false } : null
}
