import type { MeetingSchedule as MeetingScheduleContract } from '@/generated/agent-job-contracts'
import { isValid } from 'date-fns'
import { RRuleSet } from 'rrule'
import { z } from 'zod'
import { parseMeetingRecurrence } from '../util/meetingRecurrence.util'

// The manifest's input_schema, in gp-api's names, plus the run's date.
// `elected_office_id` is left out: the office that owns the location hint and
// the chained briefing is the run's organization's, and
// ElectedOffice.organizationSlug is unique.
export const MeetingScheduleInputSchema = z.object({
  organizationSlug: z.string().min(1),
  state: z.string().regex(/^[A-Z]{2}$/),
  office: z.string().min(1).max(200),
  knownScheduleLocation: z.string().min(1).max(2000).optional(),
  today: z.iso.date(),
})
export type MeetingScheduleInput = z.infer<typeof MeetingScheduleInputSchema>

const SourceSchema = z.strictObject({
  url: z
    .string()
    .regex(/^https?:\/\//)
    .max(2048),
  note: z.string().min(1).max(500),
})

// The manifest's output_schema, which the artifact's readers already take
// (src/generated/agent-job-contracts.ts). `generated_at` is a plain string
// rather than a datetime because nothing reads it; the prompt has the model
// write the run's `today` into it.
const MeetingScheduleFoundSchema = z.strictObject({
  generated_at: z.string().min(1),
  status: z.literal('found'),
  meeting_name: z.string().min(1).max(200),
  location: z.string().min(1).max(300),
  rrule: z
    .string()
    .min(1)
    .max(500)
    .regex(/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/),
  human: z.string().min(1).max(500),
  time: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
  timezone: z
    .string()
    .max(64)
    .regex(/^[A-Za-z]+(\/[A-Za-z_]+)+$/),
  duration_minutes: z.int().min(15).max(1440),
  sources: z.array(SourceSchema).min(1).max(20),
  discovered_schedule_location: z.string().max(2000).nullable(),
})

const MeetingScheduleNotFoundSchema = z.strictObject({
  generated_at: z.string().min(1),
  status: z.literal('not_found'),
  meeting_name: z.literal(''),
  location: z.literal(''),
  rrule: z.literal(''),
  human: z.literal(''),
  time: z.literal(''),
  timezone: z.literal(''),
  duration_minutes: z.literal(0),
  sources: z.array(SourceSchema).max(20),
  discovered_schedule_location: z.string().max(2000).nullable(),
})

export const MeetingScheduleOutputSchema = z.discriminatedUnion('status', [
  MeetingScheduleFoundSchema,
  MeetingScheduleNotFoundSchema,
])
export type MeetingScheduleOutput = z.infer<typeof MeetingScheduleOutputSchema>

// A schedule artifact that is already stored: today's validated output, or one
// an earlier output schema published. It is read leniently on purpose. A stored
// artifact cannot be re-run, so rejecting one over a legacy or extra field
// empties that office's meetings list, its imminence gate and its briefings;
// unknown fields pass through and a missing known one takes a default. Only a
// document with no recognizable status is refused.
const StoredScheduleSourceSchema = z
  .object({ url: z.string(), note: z.string() })
  .passthrough()

export const isUsableFoundSchedule = (schedule: {
  rrule: string
  time: string
  timezone: string
}): boolean => {
  if (
    !/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/.test(schedule.rrule) ||
    !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(schedule.time)
  ) {
    return false
  }
  try {
    const rule = parseMeetingRecurrence(schedule, '2000-01-01')
    const rules =
      rule instanceof RRuleSet ? [...rule.rrules(), ...rule.exrules()] : [rule]
    if (
      rules.some(
        ({ options: { interval, count } }) =>
          !Number.isInteger(interval) ||
          interval <= 0 ||
          (count !== null && (!Number.isInteger(count) || count <= 0)),
      )
    ) {
      return false
    }
    new Intl.DateTimeFormat('en-US', { timeZone: schedule.timezone })
    let hasOccurrence = false
    rule.all((occurrence) => {
      hasOccurrence ||= isValid(occurrence)
      return false
    })
    return hasOccurrence
  } catch {
    return false
  }
}

export const StoredMeetingScheduleSchema = z
  .object({
    status: z.enum(['found', 'not_found']),
    generated_at: z.string().catch(''),
    meeting_name: z.string().catch(''),
    location: z.string().catch(''),
    rrule: z.string().catch(''),
    human: z.string().catch(''),
    time: z.string().catch(''),
    timezone: z.string().catch(''),
    duration_minutes: z.number().catch(0),
    sources: z.array(StoredScheduleSourceSchema).catch([]),
    discovered_schedule_location: z.string().nullable().catch(null),
  })
  .passthrough()
export type StoredMeetingSchedule = z.infer<typeof StoredMeetingScheduleSchema>

export const UsableStoredMeetingScheduleSchema =
  StoredMeetingScheduleSchema.refine(
    (schedule) =>
      schedule.status === 'not_found' || isUsableFoundSchedule(schedule),
  )

// The artifact's readers take the generated contract's shape, whose `sources`
// is a 1-to-20 tuple. The schema above has already held the output to the same
// bounds, so this is where the two spellings meet and nowhere else. A stored
// artifact is held to nothing but its status, so the same cast is what lets a
// legacy document through to the readers that already tolerate it.
export const toMeetingSchedule = (
  output: StoredMeetingSchedule,
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
): MeetingScheduleContract => output as unknown as MeetingScheduleContract
