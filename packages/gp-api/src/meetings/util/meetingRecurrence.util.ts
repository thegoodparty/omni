import { rrulestr } from 'rrule'

const WEEKDAY = /^(?:[+-]?(?:0?[1-9]|[1-4]\d|5[0-3]))?(?:MO|TU|WE|TH|FR|SA|SU)$/

export const parseMeetingRecurrence = (
  schedule: { rrule: string; time: string },
  anchorDay: string,
) => {
  const start = `DTSTART:${anchorDay.replaceAll('-', '')}T${schedule.time.replace(':', '')}00`
  const byDay = /^FREQ=MONTHLY;BYDAY=([^;\s]+)$/.exec(schedule.rrule)?.[1]
  const days = byDay?.split(',')

  // rrule intersects plain and ordinal weekdays. A bare monthly BYDAY can
  // be split into a union without applying COUNT or BYSETPOS twice.
  if (days?.every((day) => WEEKDAY.test(day))) {
    const plain = days.filter((day) => day.length === 2)
    const ordinal = days.filter((day) => day.length > 2)
    if (plain.length && ordinal.length) {
      return rrulestr(
        `${start}\nRRULE:FREQ=MONTHLY;BYDAY=${plain.join(',')}\nRRULE:FREQ=MONTHLY;BYDAY=${ordinal.join(',')}`,
      )
    }
  }

  return rrulestr(`${start}\nRRULE:${schedule.rrule}`)
}
