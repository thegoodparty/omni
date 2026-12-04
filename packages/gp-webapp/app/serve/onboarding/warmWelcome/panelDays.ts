import { addDays, format, isAfter, startOfDay } from 'date-fns'
import {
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
  // "Tue, Nov 24 at 11 am", or "Any day at 11 am" for the picker.
  sub: string
  // Null for "Pick a day", which opens a date field.
  date: Date | null
}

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
  const at = ` at ${sendHourLabel(sendHour)}`
  const short = (day: Date): string => `${format(day, 'EEE, MMM d')}${at}`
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
    { key: 'pick', label: copy.pick, sub: `${copy.anyDay}${at}`, date: null },
  ]
}
