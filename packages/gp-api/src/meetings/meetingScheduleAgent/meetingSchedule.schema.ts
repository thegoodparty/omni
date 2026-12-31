import type { MeetingSchedule as MeetingScheduleContract } from '@/generated/agent-job-contracts'
import { cityFromDistrictName } from '@goodparty_org/contracts'
import { z } from 'zod'
import {
  hasPotentialMeetingOccurrence,
  MEETING_RRULE_FREQUENCY,
  MEETING_RRULE_MAX_LENGTH,
  MEETING_TIME,
} from '../util/meetingRecurrence.util'

// The original input contract, in gp-api's names, plus the run's date.
// `elected_office_id` is left out: the office that owns the location hint and
// the chained briefing is the run's organization's, and
// ElectedOffice.organizationSlug is unique.
export const MeetingScheduleInputSchema = z.object({
  organizationSlug: z.string().min(1),
  state: z.string().regex(/^[A-Z]{2}$/),
  office: z.string().min(1).max(200),
  l2DistrictType: z.string().min(1).max(100).optional(),
  l2DistrictName: z.string().min(1).max(200).optional(),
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

// The original output contract, which the artifact's readers already take
// (src/generated/agent-job-contracts.ts). `generated_at` is a plain string
// rather than a datetime because nothing reads it; the prompt has the model
// write the run's `today` into it.
const MeetingExceptionDatesSchema = z.array(z.iso.date()).max(100)

const MeetingScheduleFoundSchema = z.strictObject({
  generated_at: z.string().min(1),
  status: z.literal('found'),
  jurisdiction: z.string().min(1).max(200),
  meeting_name: z.string().min(1).max(200),
  location: z.string().min(1).max(300),
  rrule: z
    .string()
    .min(1)
    .max(MEETING_RRULE_MAX_LENGTH)
    .regex(MEETING_RRULE_FREQUENCY),
  exdates: MeetingExceptionDatesSchema,
  rdates: MeetingExceptionDatesSchema,
  human: z.string().min(1).max(500),
  time: z.string().regex(MEETING_TIME),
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
  jurisdiction: z.literal(''),
  meeting_name: z.literal(''),
  location: z.literal(''),
  rrule: z.literal(''),
  exdates: z.array(z.iso.date()).max(0),
  rdates: z.array(z.iso.date()).max(0),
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
  exdates?: readonly string[]
  rdates?: readonly string[]
}): boolean => {
  if (!MEETING_RRULE_FREQUENCY.test(schedule.rrule)) return false

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: schedule.timezone })
    return hasPotentialMeetingOccurrence(schedule)
  } catch {
    return false
  }
}

export const StoredMeetingScheduleSchema = z
  .object({
    status: z.enum(['found', 'not_found']),
    generated_at: z.string().catch(''),
    jurisdiction: z.string().catch(''),
    meeting_name: z.string().catch(''),
    location: z.string().catch(''),
    rrule: z.string().catch(''),
    exdates: z.array(z.string()).catch([]),
    rdates: z.array(z.string()).catch([]),
    human: z.string().catch(''),
    time: z.string().catch(''),
    timezone: z.string().catch(''),
    duration_minutes: z.number().catch(0),
    sources: z.array(StoredScheduleSourceSchema).catch([]),
    discovered_schedule_location: z.string().nullable().catch(null),
  })
  .passthrough()
export type StoredMeetingSchedule = z.infer<typeof StoredMeetingScheduleSchema>

// The artifact's readers take the generated contract's shape, whose `sources`
// is a 1-to-20 tuple. The schema above has already held the output to the same
// bounds, so this is where the two spellings meet and nowhere else. A stored
// artifact is held to nothing but its status, so the same cast is what lets a
// legacy document through to the readers that already tolerate it.
export const toMeetingSchedule = (
  output: StoredMeetingSchedule,
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
): MeetingScheduleContract => output as unknown as MeetingScheduleContract

const PLACE_IGNORED_WORDS = new Set([
  'city',
  'town',
  'village',
  'borough',
  'boro',
  'township',
  'parish',
  'of',
  'ward',
  'district',
])

const PLACE_TOKEN_ALIASES: Record<string, string> = {
  st: 'saint',
  ste: 'sainte',
  mt: 'mount',
  ft: 'fort',
  twp: 'township',
}

const MUNICIPAL_TYPE_WORDS = new Set([
  'city',
  'town',
  'village',
  'borough',
  'boro',
  'township',
  'parish',
])

type DistrictKind = 'municipal' | 'county'

// The jurisdiction check compares a place name, so it only applies to district
// types whose L2 name carries a place: municipal and county districts. School,
// state legislative and commissioner-district names cannot be compared to a
// city and would refuse every valid schedule.
const districtKind = (districtType?: string): DistrictKind | null => {
  const normalized = districtType
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim()
  if (!normalized) return null
  if (normalized === 'county') return 'county'
  const words = normalized.split(' ')
  if (words.includes('school') || words.includes('schools')) return null
  const [firstWord] = words
  return firstWord && MUNICIPAL_TYPE_WORDS.has(firstWord) ? 'municipal' : null
}

const placeKind = (value: string): DistrictKind | null => {
  const words = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .split(' ')
    .filter(Boolean)
  if (words.includes('county')) return 'county'
  if (words.some((word) => MUNICIPAL_TYPE_WORDS.has(word))) {
    return 'municipal'
  }
  return null
}

const normalizedPlaceTokens = (value: string, state?: string): string[] => {
  const stateCode = state?.trim().toLowerCase()
  const tokens = (cityFromDistrictName(value) ?? value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(?:ward|district|precinct|seat)\s+[\w-]+\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((token) => token.length > 0)
    .map((token) => PLACE_TOKEN_ALIASES[token] ?? token)
    .filter((token) => !PLACE_IGNORED_WORDS.has(token))
  if (stateCode && tokens.at(-1) === stateCode) tokens.pop()
  return tokens
}

const withoutCounty = (tokens: string[]): string[] =>
  tokens.at(-1) === 'county' ? tokens.slice(0, -1) : tokens

export const jurisdictionMatchesDistrict = (
  jurisdiction: string,
  districtName: string,
  state?: string,
  districtType?: string,
): boolean => {
  const expectedKind = districtKind(districtType)
  if (!expectedKind) return true
  const expectedTokens = normalizedPlaceTokens(districtName, state)
  const expected =
    expectedKind === 'county' ? withoutCounty(expectedTokens) : expectedTokens
  if (expected.length === 0) return true
  const actualKind = placeKind(jurisdiction)
  // A county-equivalent district can carry a municipal word in its own name
  // (ORLEANS PARISH, RICHMOND CITY), so its name kind differs from the type's
  // kind. When both sides use that same name kind, compare tokens instead of
  // refusing on the type clash.
  const expectedNameKind = placeKind(districtName)
  if (
    actualKind &&
    actualKind !== expectedKind &&
    actualKind !== expectedNameKind
  ) {
    return false
  }
  const actualTokens = normalizedPlaceTokens(jurisdiction, state)
  const actual =
    expectedKind === 'county' ? withoutCounty(actualTokens) : actualTokens
  return actual.join(' ') === expected.join(' ')
}
