import { describe, expect, it } from 'vitest'
import {
  anotherDayStart,
  canSendOn,
  earliestSend,
  readyWeekLabel,
  sendDayLong,
  sendDayShort,
  sendHourLabel,
  sendOptions,
  stepWeekday,
} from './panelDays'

// Wednesday, November 25, 2026
const WEDNESDAY = new Date(2026, 10, 25)
// Friday, November 27, 2026
const FRIDAY = new Date(2026, 10, 27)

const options = (today: Date, swornIn: Date | null = null) =>
  sendOptions({ today, swornIn, sendHour: 11, planMaxDaysOut: 365 })

describe('earliestSend', () => {
  it('is tomorrow on a weekday', () => {
    expect(earliestSend(WEDNESDAY)).toEqual(new Date(2026, 10, 26))
  })

  it('is Monday when tomorrow is a weekend day', () => {
    expect(earliestSend(FRIDAY)).toEqual(new Date(2026, 10, 30))
  })
})

describe('sendOptions', () => {
  it('offers tomorrow, the next Tuesday or Thursday, and another day', () => {
    expect(options(WEDNESDAY)).toEqual([
      {
        key: 'first',
        label: 'Tomorrow',
        sub: 'Thu, Nov 26 at 11 am',
        date: new Date(2026, 10, 26),
      },
      {
        key: 'weekday',
        label: 'Tuesday',
        sub: 'Tue, Dec 1 at 11 am',
        date: new Date(2026, 11, 1),
      },
      {
        key: 'pick',
        label: 'Another day',
        sub: 'Any weekday at 11 am',
        date: null,
      },
    ])
  })

  it('calls the first day Monday after a weekend', () => {
    const [first, weekday] = options(FRIDAY)
    expect(first).toMatchObject({
      label: 'Monday',
      date: new Date(2026, 10, 30),
    })
    expect(weekday).toMatchObject({
      label: 'Tuesday',
      date: new Date(2026, 11, 1),
    })
  })

  it('offers "After I’m sworn in" when that day is later and within reach', () => {
    const sworn = options(WEDNESDAY, new Date(2027, 0, 4)).find(
      (option) => option.key === 'sworn',
    )
    expect(sworn).toEqual({
      key: 'sworn',
      label: 'After I’m sworn in',
      sub: 'Mon, Jan 4 at 11 am',
      date: new Date(2027, 0, 4),
    })
  })

  it('moves a weekend swearing-in to the Monday after', () => {
    // Saturday, January 2, 2027
    const sworn = options(WEDNESDAY, new Date(2027, 0, 2)).find(
      (option) => option.key === 'sworn',
    )
    expect(sworn?.date).toEqual(new Date(2027, 0, 4))
    expect(sworn?.sub).toBe('Mon, Jan 4 at 11 am')
  })

  it('leaves it out when they are sworn in before the weekday on offer', () => {
    expect(
      options(WEDNESDAY, new Date(2026, 10, 30)).map((option) => option.key),
    ).toEqual(['first', 'weekday', 'pick'])
  })

  it('still offers it when it is further off than invites can be scheduled', () => {
    // Monday, March 15, 2027: 110 days out. It is saved as a plan.
    const sworn = options(WEDNESDAY, new Date(2027, 2, 15)).find(
      (option) => option.key === 'sworn',
    )
    expect(sworn?.date).toEqual(new Date(2027, 2, 15))
  })

  it('leaves it out when it is further off than a plan can look', () => {
    expect(
      options(WEDNESDAY, new Date(2028, 0, 3)).map((option) => option.key),
    ).toEqual(['first', 'weekday', 'pick'])
  })
})

describe('canSendOn', () => {
  it('takes a weekday from tomorrow up to the limit', () => {
    expect(canSendOn(new Date(2026, 10, 26), WEDNESDAY, 29)).toBe(true)
    expect(canSendOn(new Date(2026, 11, 24), WEDNESDAY, 29)).toBe(true)
  })

  it('refuses today, a weekend and a day past the limit', () => {
    expect(canSendOn(WEDNESDAY, WEDNESDAY, 29)).toBe(false)
    expect(canSendOn(new Date(2026, 10, 28), WEDNESDAY, 29)).toBe(false)
    expect(canSendOn(new Date(2026, 11, 25), WEDNESDAY, 29)).toBe(false)
  })
})

describe('Another day', () => {
  it('opens on the first weekday after the Tuesday or Thursday on offer', () => {
    // Tuesday, December 1 is on offer, so it opens on the Wednesday.
    expect(anotherDayStart(WEDNESDAY, 30)).toEqual(new Date(2026, 11, 2))
  })

  it('opens past the weekend when that weekday is a Thursday', () => {
    // Monday, November 30: Tuesday is the earliest, Thursday is on offer,
    // and the day after it is a Friday.
    expect(anotherDayStart(new Date(2026, 10, 30), 30)).toEqual(
      new Date(2026, 11, 4),
    )
    // Tuesday, December 1: Thursday the 3rd is on offer, then Friday.
    // Wednesday, December 2: Tuesday the 8th is on offer, then Wednesday.
    expect(anotherDayStart(new Date(2026, 11, 2), 30)).toEqual(
      new Date(2026, 11, 9),
    )
  })

  it('opens on the earliest day when nothing later can be sent on', () => {
    expect(anotherDayStart(WEDNESDAY, 3)).toEqual(new Date(2026, 10, 26))
  })

  it('moves a weekday at a time and steps over the weekend', () => {
    const friday = new Date(2026, 10, 27)
    const monday = new Date(2026, 10, 30)
    expect(stepWeekday(friday, 1)).toEqual(monday)
    expect(stepWeekday(monday, -1)).toEqual(friday)
    expect(stepWeekday(monday, 1)).toEqual(new Date(2026, 11, 1))
  })
})

describe('how the days read', () => {
  it('writes a day short, with the hour', () => {
    expect(sendDayShort(new Date(2026, 11, 16), 11)).toBe(
      'Wed, Dec 16 at 11 am',
    )
  })

  it('writes the hour, the day, and the week the panel is ready', () => {
    expect(sendHourLabel(11)).toBe('11 am')
    expect(sendHourLabel(13)).toBe('1 pm')
    expect(sendDayLong(new Date(2026, 11, 1))).toBe('Tuesday, December 1')
    // Two weeks of waves from December 1 end on the 15th; the Monday of
    // that week is the 14th.
    // A no-break space: the day never drops to a line of its own.
    expect(readyWeekLabel(new Date(2026, 11, 1))).toBe('December\u00a014')
  })
})
