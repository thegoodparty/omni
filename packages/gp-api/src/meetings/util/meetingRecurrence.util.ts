import { isAfter, isValid } from 'date-fns'
import { RRule, RRuleSet, rrulestr } from 'rrule'

export const MEETING_RRULE_MAX_LENGTH = 500
export const MEETING_RRULE_FREQUENCY = /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/
export const MEETING_TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/

const MAX_STORED_RRULE_LENGTH = 2048
const MAX_TIMES_PER_DAY = 64
const VALIDATION_WORK_BUDGET = 8192
const PROJECTION_WORK_BUDGET = 65_536
const VALIDATION_ANCHOR = '2000-01-01'
const WEEKDAY = /^(?:[+-]?(?:0?[1-9]|[1-4]\d|5[0-3]))?(?:MO|TU|WE|TH|FR|SA|SU)$/
const MAX_DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

export type MeetingRecurrence = {
  rrule: string
  time: string
  exdates?: readonly string[]
  rdates?: readonly string[]
}

const EXCEPTION_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

class MeetingRecurrenceBudgetExceeded extends Error {
  constructor() {
    super('Meeting recurrence work budget exceeded')
  }
}

const validTimeParts = (values: number[], max: number): boolean =>
  Array.isArray(values) &&
  values.length > 0 &&
  values.every((value) => Number.isInteger(value) && value >= 0 && value <= max)

const isSupportedRule = ({ options }: RRule): boolean => {
  const { freq, interval, count, byhour, byminute, bysecond } = options
  return (
    freq <= RRule.DAILY &&
    Number.isSafeInteger(interval) &&
    interval > 0 &&
    (count === null || (Number.isSafeInteger(count) && count > 0)) &&
    validTimeParts(byhour, 23) &&
    validTimeParts(byminute, 59) &&
    validTimeParts(bysecond, 60) &&
    byhour.length * byminute.length * bysecond.length <= MAX_TIMES_PER_DAY
  )
}

const hasPossibleMonthDay = ({ options }: RRule): boolean => {
  const { bymonth, bymonthday, bynmonthday } = options
  const monthDays = [...bymonthday, ...bynmonthday]
  return (
    !bymonth?.length ||
    !monthDays.length ||
    bymonth.some((month) => {
      const maxDays = MAX_DAYS_IN_MONTH[month - 1] ?? 0
      return monthDays.some((day) => Math.abs(day) <= maxDays)
    })
  )
}

const dateStamp = (date: string, time: string): string => {
  const match = EXCEPTION_DATE.exec(date)
  if (!match) throw new Error('Unsupported meeting recurrence')
  const [, year, month, day] = match
  const parsed = new Date(
    Date.UTC(Number(year), Number(month) - 1, Number(day)),
  )
  if (
    parsed.getUTCFullYear() !== Number(year) ||
    parsed.getUTCMonth() !== Number(month) - 1 ||
    parsed.getUTCDate() !== Number(day)
  ) {
    throw new Error('Unsupported meeting recurrence')
  }
  return `${year}${month}${day}T${time.replace(':', '')}00`
}

const boundedMeetingRecurrence = (
  schedule: MeetingRecurrence,
  anchorDay: string,
  limit: number,
): RRule => {
  const { rrule, time, exdates = [], rdates = [] } = schedule
  if (rrule.length > MAX_STORED_RRULE_LENGTH || !MEETING_TIME.test(time)) {
    throw new Error('Unsupported meeting recurrence')
  }

  let remaining = limit
  const iterationBudget = (work: number) => {
    remaining -= work
    if (remaining < 0) throw new MeetingRecurrenceBudgetExceeded()
  }
  const start = `DTSTART:${anchorDay.replaceAll('-', '')}T${time.replace(':', '')}00`
  const byDay = /^FREQ=MONTHLY;BYDAY=([^;\s]+)$/.exec(rrule)?.[1]
  const days = byDay?.split(',')
  const ruleLines = [`RRULE:${rrule}`]

  // rrule intersects plain and ordinal weekdays. A bare monthly BYDAY can
  // be split into a union without applying COUNT or BYSETPOS twice.
  if (days?.every((day) => WEEKDAY.test(day))) {
    const plain = days.filter((day) => day.length === 2)
    const ordinal = days.filter((day) => day.length > 2)
    if (plain.length && ordinal.length) {
      ruleLines.splice(
        0,
        1,
        `RRULE:FREQ=MONTHLY;BYDAY=${plain.join(',')}`,
        `RRULE:FREQ=MONTHLY;BYDAY=${ordinal.join(',')}`,
      )
    }
  }
  if (exdates.length) {
    ruleLines.push(
      `EXDATE:${exdates.map((date) => dateStamp(date, time)).join(',')}`,
    )
  }
  if (rdates.length) {
    const stamps = [
      ...new Set(rdates.map((date) => dateStamp(date, time))),
    ].sort()
    ruleLines.push(`RDATE:${stamps.join(',')}`)
  }
  const text = [start, ...ruleLines].join('\n')

  const rule = rrulestr(text)
  // The set accessors reparse copies; the iterator uses these originals.
  const rules =
    rule instanceof RRuleSet ? [...rule._rrule, ...rule._exrule] : [rule]
  for (const member of rules) {
    if (!isSupportedRule(member)) {
      throw new Error('Unsupported meeting recurrence options')
    }
    member.options.iterationBudget = iterationBudget
  }
  return rule
}

export const hasPotentialMeetingOccurrence = (
  schedule: MeetingRecurrence,
): boolean => {
  const rule = boundedMeetingRecurrence(
    schedule,
    VALIDATION_ANCHOR,
    VALIDATION_WORK_BUDGET,
  )
  const rules = rule instanceof RRuleSet ? rule._rrule : [rule]
  const hasExplicitDates = rule instanceof RRuleSet && rule.rdates().length > 0
  if (!hasExplicitDates && !rules.some(hasPossibleMonthDay)) return false

  let found = false
  try {
    rule.all((occurrence) => {
      found ||= isValid(occurrence)
      return false
    })
  } catch (err) {
    // A sparse calendar can have an occurrence beyond the validation budget.
    if (!(err instanceof MeetingRecurrenceBudgetExceeded)) throw err
    return true
  }
  return found
}

export const meetingOccurrencesInWindow = (
  schedule: MeetingRecurrence,
  anchorDay: string,
  from: Date,
  to: Date,
): Date[] => {
  if (isAfter(from, to)) return []
  return boundedMeetingRecurrence(
    schedule,
    anchorDay,
    PROJECTION_WORK_BUDGET,
  ).between(from, to, true)
}
