import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  SmsScheduleStep,
  TIME_OPTIONS,
  timeZoneCaption,
} from './SmsScheduleStep'

describe('timeZoneCaption', () => {
  it('names the zone generically, without a daylight/standard split', () => {
    expect(timeZoneCaption('America/Chicago')).toBe('Central Time')
    expect(timeZoneCaption('America/Los_Angeles')).toBe('Pacific Time')
  })

  it('falls back to the zone id when Intl rejects it', () => {
    expect(timeZoneCaption('Not/AZone')).toBe('Not/AZone')
  })
})

// The chosen time is the Peerly window START and the window always closes
// at the 9 PM compliance cutoff, so the last bookable slot is 8 PM — a
// 9 PM start would leave a zero-width send window.
describe('TIME_OPTIONS', () => {
  it('offers hourly slots from 9 AM through 8 PM plus a custom entry', () => {
    const hourly = TIME_OPTIONS.filter((o) => o.time !== null)
    expect(hourly[0]).toMatchObject({ label: '9:00 AM', time: '09:00' })
    expect(hourly.at(-1)).toMatchObject({ label: '8:00 PM', time: '20:00' })
    expect(hourly).toHaveLength(12)
    expect(TIME_OPTIONS.at(-1)).toMatchObject({ id: 'custom', time: null })
  })

  it('never offers a slot at or past the 9 PM window close', () => {
    expect(TIME_OPTIONS.some((o) => o.time === '21:00')).toBe(false)
  })
})

describe('SmsScheduleStep lead-time copy', () => {
  const renderStep = (leadTimeHours: number, violatesLeadTime: boolean) =>
    render(
      <SmsScheduleStep
        name="Spring push"
        onNameChange={vi.fn()}
        date={undefined}
        onDateChange={vi.fn()}
        timeSlot="10"
        onTimeSlotChange={vi.fn()}
        customTime="10:00"
        onCustomTimeChange={vi.fn()}
        timeZone="America/Chicago"
        earliestSend={Date.now() + leadTimeHours * 3600_000}
        calendarFloor={Date.now() + leadTimeHours * 3600_000}
        violatesLeadTime={violatesLeadTime}
        leadTimeHours={leadTimeHours}
        outsideWindow={false}
      />,
    )

  it('names 24 hours when automated review is on', () => {
    renderStep(24, true)

    expect(screen.getByText(/at least 24 hours' notice/)).toBeInTheDocument()
    expect(screen.getByText(/need at least 24 hours/)).toBeInTheDocument()
    // Scoped to the phrase, not a bare /48/: the "Earliest send" line renders a
    // clock time, and any minute or second reading 48 used to fail this on
    // timing alone.
    expect(screen.queryByText(/48 hours/)).toBeNull()
  })

  it('names 48 hours when it is off', () => {
    renderStep(48, false)

    expect(screen.getByText(/at least 48 hours' notice/)).toBeInTheDocument()
  })
})

describe('SmsScheduleStep earliest send', () => {
  // 18:00 UTC on Jan 15, 2026 is noon in Chicago and 1 PM in New York.
  const earliestSend = Date.UTC(2026, 0, 15, 18, 0)

  const renderStep = (timeZone: string) =>
    render(
      <SmsScheduleStep
        name="Spring push"
        onNameChange={vi.fn()}
        date={undefined}
        onDateChange={vi.fn()}
        timeSlot="10"
        onTimeSlotChange={vi.fn()}
        customTime="10:00"
        onCustomTimeChange={vi.fn()}
        timeZone={timeZone}
        earliestSend={earliestSend}
        calendarFloor={earliestSend}
        violatesLeadTime
        leadTimeHours={24}
        outsideWindow={false}
      />,
    )

  it("shows the time in the campaign's timezone", () => {
    renderStep('America/Chicago')

    expect(
      screen.getByText('Earliest send: Thu, Jan 15 at 12:00 PM.'),
    ).toBeInTheDocument()
  })

  it('follows the campaign timezone, not the browser', () => {
    renderStep('America/New_York')

    expect(
      screen.getByText('Earliest send: Thu, Jan 15 at 1:00 PM.'),
    ).toBeInTheDocument()
  })

  it('keeps the spaces in the lead-time alert', () => {
    renderStep('America/Chicago')

    expect(
      screen.getByText(
        'Sends need at least 24 hours’ notice. Pick a date and time on or after Thu, Jan 15 at 12:00 PM.',
      ),
    ).toBeInTheDocument()
  })
})
