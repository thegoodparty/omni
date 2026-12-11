'use client'

import { useMemo, useState } from 'react'
import {
  Alert,
  AlertDescription,
  Button,
  Calendar,
  cn,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@styleguide'
import {
  CalendarIcon,
  CircleAlertIcon,
  ClockIcon,
} from '@styleguide/components/ui/icons'
import { Intro } from '../social/Intro'

// 9:00 AM through 8:00 PM hourly, plus a custom time clamped by validation.
// The last slot is 8 PM, not the 9 PM compliance cutoff: the chosen time is
// the Peerly window START and the window always closes at 9 PM, so a 9 PM
// start would leave a zero-width send window.
// "Send now" is deliberately absent (scheduling decision: 48h minimum, 24h with automated review).
export const TIME_OPTIONS: {
  id: string
  label: string
  time: string | null
}[] = [
  ...Array.from({ length: 12 }, (_, i) => {
    const hour24 = 9 + i
    const period = hour24 >= 12 ? 'PM' : 'AM'
    const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12
    return {
      id: String(hour24),
      label: `${hour12}:00 ${period}`,
      time: `${String(hour24).padStart(2, '0')}:00`,
    }
  }),
  { id: 'custom', label: 'Custom time…', time: null },
]

// "Central Time" for the campaign's zone; the IANA name if Intl can't.
export const timeZoneCaption = (timeZone: string): string => {
  try {
    return (
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        timeZoneName: 'longGeneric',
      })
        .formatToParts(new Date())
        .find((part) => part.type === 'timeZoneName')?.value ?? timeZone
    )
  } catch {
    return timeZone
  }
}

const fmtDate = (d: Date) =>
  d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })

const fmtDateTime = (d: Date, timeZone: string) =>
  `${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone })} at ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone })}`

// Build mode's version of this step (design: the locked "when" step): a
// candidate who cannot send yet names the campaign and nothing else, since a
// draft carries no date.
export const NAME_ONLY_COPY = {
  title: 'What do you want to call this text?',
  body: "You pick the send date once you're approved to send texts.",
}

interface SmsScheduleStepProps {
  name: string
  onNameChange: (value: string) => void
  nameOnly?: boolean
  date: Date | undefined
  onDateChange: (date: Date | undefined) => void
  timeSlot: string
  onTimeSlotChange: (value: string) => void
  customTime: string
  onCustomTimeChange: (value: string) => void
  timeZone: string
  earliestSend: number
  calendarFloor: number
  violatesLeadTime: boolean
  leadTimeHours: number
  outsideWindow: boolean
}

export const SmsScheduleStep = ({
  name,
  onNameChange,
  nameOnly = false,
  date,
  onDateChange,
  timeSlot,
  onTimeSlotChange,
  customTime,
  onCustomTimeChange,
  timeZone,
  earliestSend,
  calendarFloor,
  violatesLeadTime,
  leadTimeHours,
  outsideWindow,
}: SmsScheduleStepProps) => {
  const [calOpen, setCalOpen] = useState(false)
  const tz = useMemo(() => timeZoneCaption(timeZone), [timeZone])
  const earliestDay = useMemo(() => {
    const d = new Date(calendarFloor)
    d.setHours(0, 0, 0, 0)
    return d
  }, [calendarFloor])

  return (
    <div className="space-y-6">
      {nameOnly ? (
        <Intro
          channel="text"
          title={NAME_ONLY_COPY.title}
          body={NAME_ONLY_COPY.body}
        />
      ) : (
        <Intro
          channel="text"
          title="When do you want to send it?"
          body={`We recommend mid-morning or early evening for higher engagement. Sends require at least ${leadTimeHours} hours' notice.`}
        />
      )}

      <div className="space-y-2">
        <Label htmlFor="sms-name">Name</Label>
        <Input
          id="sms-name"
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="e.g. Renter outreach — May"
          maxLength={60}
        />
        <p className="text-sm text-muted-foreground">
          Only you see this name, in your outreach history.
        </p>
      </div>

      {nameOnly ? null : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Send date</Label>
            <Popover open={calOpen} onOpenChange={setCalOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  className={cn(
                    'w-full justify-start rounded-md border-components-input-border bg-components-input-base px-3 text-base font-normal text-foreground hover:bg-muted md:text-sm',
                    !date && 'text-muted-foreground',
                  )}
                  aria-invalid={violatesLeadTime}
                >
                  <CalendarIcon className="size-4 text-muted-foreground" />
                  {date ? fmtDate(date) : 'Pick a date'}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-auto p-0">
                <Calendar
                  mode="single"
                  selected={date}
                  onSelect={(d) => {
                    onDateChange(d ?? undefined)
                    setCalOpen(false)
                  }}
                  disabled={(day) => day < earliestDay}
                />
                {/* w-0 + min-w-full: contribute nothing to the popover's
                  intrinsic width (the calendar sets it) and wrap inside it. */}
                <div className="w-0 min-w-full border-t border-border px-3 py-2 text-xs text-muted-foreground">
                  Dates inside the {leadTimeHours}-hour window can&rsquo;t be
                  scheduled.
                </div>
              </PopoverContent>
            </Popover>
            <p className="text-sm text-muted-foreground">
              Earliest send: {fmtDateTime(new Date(earliestSend), timeZone)}.
            </p>
          </div>

          <div className="space-y-2">
            <Label>Send time</Label>
            <Select value={timeSlot} onValueChange={onTimeSlotChange}>
              <SelectTrigger className="w-full" aria-invalid={violatesLeadTime}>
                <ClockIcon className="size-4 text-muted-foreground" />
                <SelectValue placeholder="Select time" />
              </SelectTrigger>
              <SelectContent>
                {TIME_OPTIONS.map((o) => (
                  <SelectItem key={o.id} value={o.id}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {timeSlot === 'custom' && (
              <Input
                type="time"
                value={customTime}
                onChange={(e) => onCustomTimeChange(e.target.value)}
              />
            )}
            <p className="text-sm text-muted-foreground">{tz}</p>
          </div>
        </div>
      )}

      {violatesLeadTime && (
        <Alert variant="destructive" icon={<CircleAlertIcon />}>
          <AlertDescription>
            <p>
              Sends need at least {leadTimeHours} hours&rsquo; notice. Pick a
              date and time on or after{' '}
              {fmtDateTime(new Date(earliestSend), timeZone)}.
            </p>
          </AlertDescription>
        </Alert>
      )}
      {!violatesLeadTime && outsideWindow && (
        <Alert variant="destructive" icon={<CircleAlertIcon />}>
          <AlertDescription>
            Send times must be between 9:00 AM and 8:00 PM.
          </AlertDescription>
        </Alert>
      )}
    </div>
  )
}
