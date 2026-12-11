import { addDays, format, isAfter, isWeekend, startOfDay } from 'date-fns'
import {
  canSendOn,
  earliestSend,
  latestSend,
  pastWeekend,
  sendHourLabel,
} from './sendDays'
import { WARM_WELCOME_COPY } from './warmWelcomeConfig'

export {
  canSendOn,
  earliestSend,
  latestSend,
  readyWeekLabel,
  sendDayLong,
  sendHourLabel,
} from './sendDays'

// The choices for when the first Civic Panel invites go out.

export type SendChoice = 'first' | 'weekday' | 'sworn' | 'pick'

export interface SendOption {
  key: SendChoice
  label: string
  // "Tue, Nov 24 at 11 am", or "Any weekday at 11 am" for "Another day".
  sub: string
  // Null for "Another day", which opens one date with two arrows.
  date: Date | null
}

// "Tue, Nov 24 at 11 am"
export const sendDayShort = (day: Date, sendHour: number): string =>
  `${format(day, 'EEE, MMM d')} at ${sendHourLabel(sendHour)}`

const nextTuesdayOrThursday = (from: Date): Date => {
  let day = startOfDay(from)
  while (day.getDay() !== 2 && day.getDay() !== 4) day = addDays(day, 1)
  return day
}

// The days most officials would want: the earliest, the next Tuesday or
// Thursday (those get the most replies), after they take office, and any
// day they choose. "After I'm sworn in" is offered when their first day in
// office is known and later than the weekday on offer; a weekend moves to
// the Monday after. It can be further out than invites can be scheduled:
// that choice is saved as a plan, and they confirm it once the day is
// within reach (`planMaxDaysOut` is how far a plan can look).
export const sendOptions = ({
  today,
  swornIn,
  sendHour,
  planMaxDaysOut,
}: {
  today: Date
  swornIn: Date | null
  sendHour: number
  planMaxDaysOut: number
}): SendOption[] => {
  const copy = WARM_WELCOME_COPY.residents
  const short = (day: Date): string => sendDayShort(day, sendHour)
  const first = earliestSend(today)
  const weekday = nextTuesdayOrThursday(addDays(first, 1))
  const sworn = swornIn ? pastWeekend(startOfDay(swornIn)) : null
  const tomorrow = first.getTime() === addDays(startOfDay(today), 1).getTime()
  return [
    {
      key: 'first',
      label: tomorrow ? copy.tomorrow : copy.monday,
      sub: short(first),
      date: first,
    },
    {
      key: 'weekday',
      label: format(weekday, 'EEEE'),
      sub: short(weekday),
      date: weekday,
    },
    ...(sworn &&
    isAfter(sworn, weekday) &&
    !isAfter(sworn, latestSend(today, planMaxDaysOut))
      ? [
          {
            key: 'sworn' as const,
            label: copy.sworn,
            sub: short(sworn),
            date: sworn,
          },
        ]
      : []),
    {
      key: 'pick',
      label: copy.pick,
      sub: copy.anyDay(sendHourLabel(sendHour)),
      date: null,
    },
  ]
}

// "Another day" moves a weekday at a time; a weekend is stepped over.
export const stepWeekday = (day: Date, direction: 1 | -1): Date => {
  let next = addDays(day, direction)
  while (isWeekend(next)) next = addDays(next, direction)
  return next
}

// Where "Another day" opens: the first weekday after the Tuesday or
// Thursday on offer, so the first thing it shows is a day the cards do not.
// Where that is out of reach it is the next day that can be sent on, else
// the earliest.
export const anotherDayStart = (today: Date, maxDaysOut: number): Date => {
  const first = earliestSend(today)
  const last = latestSend(today, maxDaysOut)
  let day = addDays(nextTuesdayOrThursday(addDays(first, 1)), 1)
  while (!canSendOn(day, today, maxDaysOut) && isAfter(last, day)) {
    day = addDays(day, 1)
  }
  return canSendOn(day, today, maxDaysOut) ? day : first
}
