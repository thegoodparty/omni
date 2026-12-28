import { describe, expect, it, vi } from 'vitest'
import { formatInTimeZone } from 'date-fns-tz'
import { rrulestr } from 'rrule'
import { isUsableFoundSchedule } from '../meetingScheduleAgent/meetingSchedule.schema'
import {
  dayInZone,
  meetingStart,
  meetingsInWindow,
  recurrenceDays,
  shiftDay,
  stateTimezone,
} from './meetingWindow.util'

const EASTERN = 'America/New_York'
const PACIFIC = 'America/Los_Angeles'

// The daily job's hour: 07:00 UTC is 2 am Eastern in winter.
const run = (day: string) => new Date(`${day}T07:00:00Z`)

const thursdayAt7pm = { meetingDate: '2027-01-07', meetingTime: '19:00' }

const inWindow = (
  now: Date,
  overrides: Partial<Parameters<typeof meetingsInWindow>[0]> = {},
) =>
  meetingsInWindow({
    scheduled: [thursdayAt7pm],
    stated: null,
    timezone: EASTERN,
    now,
    windowDays: 3,
    ...overrides,
  })

describe('dayInZone', () => {
  it('reads the day on the zone’s own clock, not UTC’s', () => {
    const lateEvening = new Date('2027-01-08T01:30:00Z')

    expect(dayInZone(lateEvening, EASTERN)).toBe('2027-01-07')
    expect(dayInZone(lateEvening, 'UTC')).toBe('2027-01-08')
  })
})

describe('shiftDay', () => {
  it('moves by calendar days across a month and a clock change', () => {
    expect(shiftDay('2027-01-30', 3)).toBe('2027-02-02')
    expect(shiftDay('2027-03-13', 3)).toBe('2027-03-16')
    expect(shiftDay('2027-01-07', -3)).toBe('2027-01-04')
  })
})

describe('meetingStart', () => {
  it('is the instant of the meeting’s wall clock in its zone', () => {
    expect(meetingStart(thursdayAt7pm, EASTERN).toISOString()).toBe(
      '2027-01-08T00:00:00.000Z',
    )
    expect(meetingStart(thursdayAt7pm, PACIFIC).toISOString()).toBe(
      '2027-01-08T03:00:00.000Z',
    )
  })
})

describe('recurrenceDays', () => {
  it('lists the days a weekly rule lands on between two days', () => {
    expect(
      recurrenceDays(
        { rrule: 'FREQ=WEEKLY;BYDAY=TH', time: '19:00' },
        '2027-01-04',
        '2027-01-21',
      ),
    ).toEqual(['2027-01-07', '2027-01-14', '2027-01-21'])
  })

  it('combines weekly Tuesdays and third Thursdays from one monthly rule', () => {
    expect(
      recurrenceDays(
        { rrule: 'FREQ=MONTHLY;BYDAY=TU,3TH', time: '19:00' },
        '2027-01-01',
        '2027-02-28',
      ),
    ).toEqual([
      '2027-01-05',
      '2027-01-12',
      '2027-01-19',
      '2027-01-21',
      '2027-01-26',
      '2027-02-02',
      '2027-02-09',
      '2027-02-16',
      '2027-02-18',
      '2027-02-23',
    ])
  })

  it.each(['COUNT=2', 'BYSETPOS=1'])(
    'does not apply %s separately to each BYDAY group',
    (limit) => {
      expect(
        recurrenceDays(
          { rrule: `FREQ=MONTHLY;BYDAY=TU,3TU;${limit}`, time: '19:00' },
          '2027-01-01',
          '2027-02-28',
        ),
      ).toHaveLength(2)
    },
  )

  it('bounds the calendar search for an impossible yearly rule', () => {
    const schedule = {
      rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30',
      time: '19:00',
      timezone: EASTERN,
    }

    const utc = vi.spyOn(Date, 'UTC')
    try {
      expect(isUsableFoundSchedule(schedule)).toBe(false)
      expect(recurrenceDays(schedule, '2027-01-01', '2027-05-31')).toEqual([])
      expect(utc.mock.calls.length).toBeLessThan(64)
    } finally {
      utc.mockRestore()
    }
  })

  it('stops validation at an UNTIL with no matching date before it', () => {
    const schedule = {
      rrule:
        'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;BYDAY=MO;UNTIL=20010101T000000Z',
      time: '19:00',
      timezone: EASTERN,
    }

    const utc = vi.spyOn(Date, 'UTC')
    try {
      expect(isUsableFoundSchedule(schedule)).toBe(false)
      expect(utc.mock.calls.length).toBeLessThan(3000)
    } finally {
      utc.mockRestore()
    }
  })

  it('keeps searching sparse valid leap-day rules when they reach a window', () => {
    const schedule = {
      rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;BYDAY=TH',
      time: '19:00',
      timezone: EASTERN,
    }

    expect(isUsableFoundSchedule(schedule)).toBe(true)
    expect(recurrenceDays(schedule, '2023-01-01', '2023-03-01')).toEqual([])
    expect(recurrenceDays(schedule, '2024-02-01', '2024-02-29')).toEqual([
      '2024-02-29',
    ])
  })

  it('keeps an annual interval and a sparse positive ordinal from its start', () => {
    const schedule = {
      rrule:
        'FREQ=YEARLY;INTERVAL=50;BYMONTH=2;BYDAY=5TU;DTSTART=20500101T190000',
      time: '19:00',
      timezone: EASTERN,
    }

    expect(isUsableFoundSchedule(schedule)).toBe(true)
    expect(recurrenceDays(schedule, '2400-02-01', '2400-02-29')).toEqual([
      '2400-02-29',
    ])
  })

  it('starts the final monthly period at its first day, preserving UNTIL', () => {
    const schedule = {
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=1;UNTIL=20270201T190000Z',
      time: '19:00',
    }

    expect(recurrenceDays(schedule, '2027-01-28', '2027-02-01')).toEqual([
      '2027-02-01',
    ])
    expect(recurrenceDays(schedule, '2027-01-28', '2027-03-01')).toEqual([
      '2027-02-01',
    ])
  })

  it('starts the final yearly period in January even with a December anchor', () => {
    expect(
      recurrenceDays(
        { rrule: 'BYMONTH=1;BYMONTHDAY=1;FREQ=YEARLY', time: '19:00' },
        '2026-12-28',
        '2027-01-01',
      ),
    ).toEqual(['2027-01-01'])
  })

  it('preserves COUNT with custom week starts and date exceptions', () => {
    expect(
      recurrenceDays(
        {
          rrule:
            'FREQ=WEEKLY;WKST=SU;INTERVAL=2;BYDAY=SU,TH;COUNT=3\n' +
            'EXDATE:20270107T190000Z\nRDATE:20270108T190000Z',
          time: '19:00',
        },
        '2027-01-06',
        '2027-02-01',
      ),
    ).toEqual(['2027-01-08', '2027-01-17', '2027-01-21'])
  })

  it('skips a wide daily interval without scanning intermediate months', () => {
    const utc = vi.spyOn(Date, 'UTC')
    try {
      expect(
        recurrenceDays(
          { rrule: 'FREQ=DAILY;INTERVAL=1000000', time: '19:00' },
          '2027-01-01',
          '2027-01-02',
        ),
      ).toEqual(['2027-01-01'])
      expect(utc.mock.calls.length).toBeLessThan(64)
    } finally {
      utc.mockRestore()
    }
  })

  it('projects 90 days from a daily schedule that started in 2000', () => {
    const dates = recurrenceDays(
      { rrule: 'FREQ=DAILY;DTSTART=20000101T190000', time: '19:00' },
      '2026-11-01',
      '2027-01-29',
    )

    expect(dates).toHaveLength(90)
    expect(dates[0]).toBe('2026-11-01')
    expect(dates.at(-1)).toBe('2027-01-29')
  })

  it.each([
    [
      'FREQ=YEARLY;DTSTART=19000101T190000;BYMONTH=1;BYMONTHDAY=2',
      ['2027-01-02'],
    ],
    ['FREQ=MONTHLY;DTSTART=19500101T190000;BYDAY=3TU', ['2027-01-19']],
    [
      'FREQ=WEEKLY;DTSTART=19700101T190000;BYDAY=TU,TH',
      ['2027-01-05', '2027-01-07', '2027-01-12', '2027-01-14', '2027-01-19'],
    ],
  ])('projects an older explicit start: %s', (rrule, expected) => {
    expect(
      recurrenceDays({ rrule, time: '19:00' }, '2027-01-01', '2027-01-19'),
    ).toEqual(expected)
  })

  it('consumes COUNT before the window without rezoning each old date', () => {
    const rrule =
      'FREQ=DAILY;DTSTART;TZID=America/Los_Angeles:20000101T120000;' +
      'BYDAY=TU,TH;COUNT=2820'

    expect(
      recurrenceDays({ rrule, time: '12:00' }, '2027-01-01', '2027-01-19'),
    ).toEqual(['2027-01-05', '2027-01-07'])
  })

  it('bounds projection when old rules still need too much calendar work', () => {
    const rrule =
      'FREQ=MONTHLY;DTSTART=19070101T190000;BYDAY=TU,TH;BYSETPOS=1;COUNT=2000'

    expect(() =>
      recurrenceDays({ rrule, time: '19:00' }, '2027-01-01', '2027-01-19'),
    ).toThrow('Meeting recurrence work budget exceeded')
  })

  it.each([
    [3270, ['2026-11-01', '2026-11-04', '2026-11-07']],
    [3267, []],
  ])(
    'preserves the remaining COUNT=%s on an older daily rule',
    (count, dates) => {
      expect(
        recurrenceDays(
          {
            rrule: `FREQ=DAILY;DTSTART=20000101T190000;INTERVAL=3;COUNT=${count}`,
            time: '19:00',
          },
          '2026-11-01',
          '2027-01-29',
        ),
      ).toEqual(dates)
    },
  )

  it('projects the 23 Wayzata 2027 Council dates with exdates and rdates', () => {
    const dates = recurrenceDays(
      {
        rrule: 'FREQ=MONTHLY;BYDAY=1TU,3TU',
        time: '19:00',
        exdates: ['2027-07-06', '2027-08-03'],
        rdates: ['2027-08-04'],
      },
      '2027-01-01',
      '2027-12-31',
    )

    expect(dates).toEqual([
      '2027-01-05',
      '2027-01-19',
      '2027-02-02',
      '2027-02-16',
      '2027-03-02',
      '2027-03-16',
      '2027-04-06',
      '2027-04-20',
      '2027-05-04',
      '2027-05-18',
      '2027-06-01',
      '2027-06-15',
      '2027-07-20',
      '2027-08-04',
      '2027-08-17',
      '2027-09-07',
      '2027-09-21',
      '2027-10-05',
      '2027-10-19',
      '2027-11-02',
      '2027-11-16',
      '2027-12-07',
      '2027-12-21',
    ])
    expect(dates).toHaveLength(23)
    expect(dates).not.toContain('2027-07-06')
    expect(dates).not.toContain('2027-08-03')
    expect(dates).toContain('2027-08-04')
  })

  it('rejects an impossible exception date in a stored schedule', () => {
    expect(
      isUsableFoundSchedule({
        rrule: 'FREQ=MONTHLY;BYDAY=1TU,3TU',
        time: '19:00',
        timezone: EASTERN,
        exdates: ['2027-02-30'],
      }),
    ).toBe(false)
  })

  it('supports a date exception after a bare legacy rule', () => {
    expect(
      recurrenceDays(
        { rrule: 'FREQ=DAILY\nEXDATE:20270104T190000Z', time: '19:00' },
        '2027-01-04',
        '2027-01-05',
      ),
    ).toEqual(['2027-01-05'])
  })

  it('bounds exclusion rules even when none of their dates exist', () => {
    const utc = vi.spyOn(Date, 'UTC')
    try {
      expect(
        recurrenceDays(
          {
            rrule:
              'FREQ=DAILY;COUNT=2\nEXRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30',
            time: '19:00',
          },
          '2027-01-04',
          '2027-01-05',
        ),
      ).toEqual(['2027-01-04', '2027-01-05'])
      expect(utc.mock.calls.length).toBeLessThan(64)
    } finally {
      utc.mockRestore()
    }
  })

  it('keeps a zoned legacy start on the date projected by rrule', () => {
    const rrule =
      'FREQ=DAILY;DTSTART;TZID=Pacific/Kiritimati:20270108T010000;COUNT=1'
    const [occurrence] = rrulestr(
      `DTSTART:20270101T190000\nRRULE:${rrule}`,
    ).all()
    if (!occurrence) throw new Error('Expected a legacy occurrence')
    const day = formatInTimeZone(occurrence, 'UTC', 'yyyy-MM-dd')

    expect(recurrenceDays({ rrule, time: '19:00' }, day, day)).toEqual([day])
  })

  it('refuses a sub-daily frequency even if the rule starts with DAILY', () => {
    expect(() =>
      recurrenceDays(
        { rrule: 'FREQ=DAILY;FREQ=HOURLY;COUNT=1', time: '19:00' },
        '2027-01-01',
        '2027-01-02',
      ),
    ).toThrow('Unsupported meeting recurrence options')
  })

  it('keeps an evening meeting on its own day', () => {
    // 11:30 pm Eastern is already the next day in UTC.
    expect(
      recurrenceDays(
        { rrule: 'FREQ=WEEKLY;BYDAY=TH', time: '23:30' },
        '2027-01-07',
        '2027-01-07',
      ),
    ).toEqual(['2027-01-07'])
  })

  it('throws on a rule it cannot read', () => {
    expect(() =>
      recurrenceDays(
        { rrule: 'not a rule', time: '19:00' },
        '2027-01-04',
        '2027-01-07',
      ),
    ).toThrow()
  })
})

describe('meetingsInWindow', () => {
  it('takes a 7 pm meeting three calendar days ahead, not two', () => {
    // Monday's run. Read as UTC, the meeting's 7 pm falls outside the 72
    // hours after 07:00 and was only caught on Tuesday.
    expect(inWindow(run('2027-01-03'))).toEqual([])
    expect(inWindow(run('2027-01-04'))).toEqual([thursdayAt7pm])
  })

  it('counts the days on the meeting’s clock when the run is the evening before there', () => {
    // 07:00 UTC is 11 pm the previous day in Pacific winter time, so the run
    // dated Monday in UTC is still Sunday for the meeting.
    expect(inWindow(run('2027-01-04'), { timezone: PACIFIC })).toEqual([])
    expect(inWindow(run('2027-01-05'), { timezone: PACIFIC })).toEqual([
      thursdayAt7pm,
    ])
  })

  it('takes a meeting later today and drops one that has started', () => {
    expect(inWindow(new Date('2027-01-07T23:59:00Z'))).toEqual([thursdayAt7pm])
    expect(inWindow(new Date('2027-01-08T00:01:00Z'))).toEqual([])
  })

  it('returns the meetings earliest first', () => {
    const tuesday = { meetingDate: '2027-01-05', meetingTime: '19:00' }

    expect(
      inWindow(run('2027-01-04'), { scheduled: [thursdayAt7pm, tuesday] }),
    ).toEqual([tuesday, thursdayAt7pm])
  })

  describe('with a first meeting the official stated', () => {
    const stated = { meetingDate: '2027-01-06', meetingTime: '18:30' }
    const tuesday = { meetingDate: '2027-01-05', meetingTime: '19:00' }

    it('leaves out the scheduled meetings before it and adds it', () => {
      expect(
        inWindow(run('2027-01-04'), {
          scheduled: [tuesday, thursdayAt7pm],
          stated,
        }),
      ).toEqual([stated, thursdayAt7pm])
    })

    it('replaces the scheduled meeting on its own day', () => {
      const sameDay = { meetingDate: '2027-01-07', meetingTime: '17:00' }

      expect(inWindow(run('2027-01-04'), { stated: sameDay })).toEqual([
        sameDay,
      ])
    })

    it('waits for the window like any other meeting', () => {
      const later = { meetingDate: '2027-01-21', meetingTime: '19:00' }

      expect(
        inWindow(run('2027-01-04'), {
          scheduled: [thursdayAt7pm],
          stated: later,
        }),
      ).toEqual([])
      expect(
        inWindow(run('2027-01-18'), { scheduled: [], stated: later }),
      ).toEqual([later])
    })

    it('stops shaping the schedule once its day has passed', () => {
      const lastWeek = { meetingDate: '2026-12-30', meetingTime: '19:00' }

      expect(inWindow(run('2027-01-04'), { stated: lastWeek })).toEqual([
        thursdayAt7pm,
      ])
    })
  })
})

describe('stateTimezone', () => {
  it('names the state’s main zone the tz-database way', () => {
    expect(stateTimezone('MA')).toBe('America/New_York')
    expect(stateTimezone('tx')).toBe('America/Chicago')
    expect(stateTimezone('AZ')).toBe('America/Phoenix')
    expect(stateTimezone('HI')).toBe('Pacific/Honolulu')
  })

  it('falls back to Eastern when the state is unknown', () => {
    expect(stateTimezone(null)).toBe('America/New_York')
    expect(stateTimezone('ZZ')).toBe('America/New_York')
  })
})
