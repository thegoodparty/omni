import { addDays, format, isAfter, isWeekend, startOfDay } from 'date-fns'

// The days Civic Panel invites can start on. The rules are gp-api's:
// tomorrow at the earliest, never a weekend (staff do not send then), and no
// further out than the server allows. Kept free of the welcome's copy so the
// dashboard can read them too.

// The waves run for about two weeks from the first send.
const BUILD_DAYS = 14

export const pastWeekend = (day: Date): Date => {
  let next = day
  while (isWeekend(next)) next = addDays(next, 1)
  return next
}

// Tomorrow, or Monday when tomorrow is a weekend day.
export const earliestSend = (today: Date): Date =>
  pastWeekend(addDays(startOfDay(today), 1))

export const latestSend = (today: Date, maxDaysOut: number): Date =>
  addDays(startOfDay(today), maxDaysOut)

// "11 am"
export const sendHourLabel = (hour: number): string =>
  `${((hour + 11) % 12) + 1} ${hour < 12 ? 'am' : 'pm'}`

// "Tuesday, November 24"
export const sendDayLong = (day: Date): string => format(day, 'EEEE, MMMM d')

// The Monday of the week the panel should be ready, as "December 7", for a
// sentence on screen: the space is a no-break one, so the day never drops
// to a line of its own.
export const readyWeekLabel = (firstSend: Date): string => {
  const done = addDays(firstSend, BUILD_DAYS)
  return format(addDays(done, -((done.getDay() + 6) % 7)), "MMMM'\u00a0'd")
}

// Whether a day typed into the date field is one the invites can start on.
export const canSendOn = (
  day: Date,
  today: Date,
  maxDaysOut: number,
): boolean =>
  !isWeekend(day) &&
  !isAfter(earliestSend(today), day) &&
  !isAfter(day, latestSend(today, maxDaysOut))
