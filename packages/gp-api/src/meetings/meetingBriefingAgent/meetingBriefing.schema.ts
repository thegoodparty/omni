import { z } from 'zod'
import { isRecord } from '@/llm/tools/util/isRecord.util'
import { MEETING_BRIEFING_ARTIFACT_SCHEMA } from './meetingBriefing.artifact.schema'

// The meeting_briefing experiment's input_schema, in gp-api's names, plus the
// run's own organization and the submission a user-supplied agenda was
// dispatched for. `elected_office_id` is left out: the office that owns the
// location hint, the agenda upload and the dispatch is the run's
// organization's, and ElectedOffice.organizationSlug is unique.
//
// `meetingDate` is the target the caller chose from the official's
// meeting_schedule. The agent verifies it and never picks another.
export const MeetingBriefingInputSchema = z.object({
  organizationSlug: z.string().min(1),
  officialName: z.string().min(1),
  state: z.string().regex(/^[A-Z]{2}$/),
  meetingDate: z.iso.date(),
  meetingTime: z
    .string()
    .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/)
    .optional(),
  meetingTimezone: z.string().min(1).max(64).optional(),
  positionName: z.string().min(1).optional(),
  l2DistrictType: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
    .optional(),
  l2DistrictName: z.string().min(1).optional(),
  knownAgendaLocation: z.string().min(1).max(2000).optional(),
  // The user's own pasted URL. Never a presigned S3 URL: an uploaded file
  // arrives through the run's UserAgendaUpload row instead, which `readAgenda`
  // reads, so the model is never handed a bucket, a key or a signed link.
  agendaPacketUrl: z
    .string()
    .regex(/^https?:\/\//)
    .max(2048)
    .optional(),
  // The submission the upload row and this run both name. A submission with no
  // packet URL is the private-upload path and is read through `readAgenda`; the
  // model never needs it, and the tool reads it from the run, not from here.
  submissionId: z.uuid().optional(),
})
export type MeetingBriefingInput = z.infer<typeof MeetingBriefingInputSchema>

// The deployed artifact contract, mechanically: the manifest's
// output_schema is the JSON Schema every reader of a MeetingBriefing row
// already takes, so the run is held to the same document rather than to a
// second hand-written spelling of it. Zod's own converter supplies every
// bound the schema states (ids, enums, lengths, item counts, date shapes);
// nothing here re-implements a rule the schema already carries.
const ConvertedArtifactSchema = z.fromJSONSchema(
  MEETING_BRIEFING_ARTIFACT_SCHEMA,
)

// The one keyword the converter drops: `claims` is `maxItems: 0` with no
// `items`, and a bare maxItems on an untyped array is not applied. A
// placeholder that carries claims is the shape the PMF Engine's gate refused.
const PLACEHOLDER_STATUSES = new Set([
  'awaiting_agenda',
  'no_meeting_found',
  'error',
])

export const MeetingBriefingOutputSchema = ConvertedArtifactSchema.check(
  (ctx) => {
    if (!isRecord(ctx.value)) return
    const status = ctx.value.briefing_status
    const claims = ctx.value.claims
    if (
      typeof status === 'string' &&
      PLACEHOLDER_STATUSES.has(status) &&
      Array.isArray(claims) &&
      claims.length > 0
    ) {
      ctx.issues.push({
        code: 'custom',
        input: claims,
        path: ['claims'],
        message: `a ${status} artifact carries no claims; leave claims empty`,
      })
    }
  },
)
export type MeetingBriefingOutput = z.infer<typeof MeetingBriefingOutputSchema>

// The artifact's readers take the generated contract's shape, which is this
// same JSON Schema, so this is where the two spellings meet and nowhere else.
export const toMeetingBriefingArtifact = (
  output: MeetingBriefingOutput,
): PrismaJson.MeetingBriefingArtifact =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  output as unknown as PrismaJson.MeetingBriefingArtifact
