import { z } from 'zod'
import {
  OutreachDetailSchema,
  OutreachDraftStateSchema,
} from './OutreachSocial.schema'

// A candidate who cannot send a text or robocall yet keeps the work instead of
// losing it at the pay step, and a paid one keeps any of these to finish
// later. Social, phone banking, door knocking and poll drafts carry their
// flow in `draftState`. `text` and `poll` are an elected official's, saved on
// the Serve route only.
export const OUTREACH_DRAFT_TYPES = [
  'p2p',
  'text',
  'robocall',
  'socialMedia',
  'nativePhoneBanking',
  'nativeDoorKnocking',
  'poll',
] as const

// A text or robocall draft is the send's own columns; the others are flows.
const COLUMN_DRAFT_TYPES: ReadonlyArray<(typeof OUTREACH_DRAFT_TYPES)[number]> =
  ['p2p', 'text', 'robocall']

const FLOW_DRAFT_CHANNEL = {
  socialMedia: 'social',
  nativePhoneBanking: 'phoneBanking',
  nativeDoorKnocking: 'doorKnocking',
  poll: 'poll',
} as const

const parseJsonField = (value: unknown): unknown => {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

// Multipart carries every field as a string (a p2p draft sends its image on
// the same request), so the numeric id is coerced.
export const CreateOutreachDraftRequestSchema = z
  .object({
    outreachType: z.enum(OUTREACH_DRAFT_TYPES),
    name: z.string().trim().min(1).max(120),
    // Every channel but social has one; phone banking only once the list is
    // picked.
    voterFileFilterId: z.coerce.number().int().positive().optional(),
    // Multipart encoding turns each line break into CRLF; the saved script
    // keeps the message's own LF, as the send's script does.
    script: z
      .string()
      .transform((value) => value.replace(/\r\n/g, '\n'))
      .pipe(z.string().trim().min(1))
      .optional(),
    audioKey: z.string().min(1).optional(),
    callbackNumber: z.string().min(1).optional(),
    // The campaign-plan task the flow was opened from. Kept on the draft so
    // the task still closes once a later resume schedules it.
    trackerTaskId: z.string().min(1).optional(),
    // The chat card a texting draft was written from (the card's key, never
    // the model's). A keyed draft has its own slot, so it neither collides
    // with the draft the candidate saved from the hub nor replaces it, and
    // saving again under the same key updates that one row.
    proposalKey: z.string().uuid().optional(),
    // When a paid candidate plans to send it. A draft is not scheduled, so
    // this never becomes the send's date until the resume schedules it.
    plannedSendAt: z.coerce.date().optional(),
    // How many people the list reached when the draft was saved, for the
    // history row. Display only: a draft holds the list, not its members, and
    // the send recounts at schedule time.
    plannedRecipientCount: z.coerce.number().int().nonnegative().optional(),
    // Where a social, phone banking or door knocking draft's flow stood, or
    // the chat card a text draft came from. A text posts multipart, which
    // carries it as a JSON string.
    draftState: z
      .preprocess(parseJsonField, OutreachDraftStateSchema)
      .optional(),
  })
  .superRefine((data, ctx) => {
    const managedInvite = data.draftState?.channel === 'managed_invite'
    if (
      data.outreachType !== 'p2p' &&
      data.outreachType !== 'text' &&
      data.proposalKey
    ) {
      ctx.addIssue({
        path: ['proposalKey'],
        code: z.ZodIssueCode.custom,
        message: 'proposalKey is only accepted on a texting draft',
      })
    }
    if (
      COLUMN_DRAFT_TYPES.includes(data.outreachType) &&
      data.voterFileFilterId === undefined &&
      !managedInvite
    ) {
      ctx.addIssue({
        path: ['voterFileFilterId'],
        code: z.ZodIssueCode.custom,
        message: 'voterFileFilterId is required for this draft',
      })
    }
    if (data.outreachType === 'text') {
      // An elected official's card text keeps the card's context; the
      // managed civic panel invite is the one text with no card.
      if (managedInvite) {
        if (data.proposalKey) {
          ctx.addIssue({
            path: ['proposalKey'],
            code: z.ZodIssueCode.custom,
            message: 'proposalKey is not accepted on the civic panel invite',
          })
        }
        for (const field of [
          'voterFileFilterId',
          'plannedRecipientCount',
        ] as const) {
          if (data[field] != null) {
            ctx.addIssue({
              path: [field],
              code: z.ZodIssueCode.custom,
              message: `${field} is not accepted on the civic panel invite`,
            })
          }
        }
      } else if (data.draftState && data.draftState.channel !== 'text') {
        ctx.addIssue({
          path: ['draftState'],
          code: z.ZodIssueCode.custom,
          message: 'draftState must match the draft channel',
        })
      } else if (data.draftState && !data.proposalKey) {
        ctx.addIssue({
          path: ['draftState'],
          code: z.ZodIssueCode.custom,
          message: 'draftState is only accepted on a chat card text',
        })
      }
    } else if (
      data.outreachType === 'p2p' ||
      data.outreachType === 'robocall'
    ) {
      if (data.draftState) {
        ctx.addIssue({
          path: ['draftState'],
          code: z.ZodIssueCode.custom,
          message: 'draftState is only accepted on a flow draft',
        })
      }
    } else if (
      data.draftState?.channel !== FLOW_DRAFT_CHANNEL[data.outreachType]
    ) {
      ctx.addIssue({
        path: ['draftState'],
        code: z.ZodIssueCode.custom,
        message: 'draftState must match the draft channel',
      })
    }
    if (
      (data.outreachType === 'p2p' || data.outreachType === 'text') &&
      !data.script
    ) {
      ctx.addIssue({
        path: ['script'],
        code: z.ZodIssueCode.custom,
        message: 'script is required for a texting draft',
      })
    }
    if (
      data.outreachType === 'robocall' &&
      (!data.audioKey || !data.callbackNumber)
    ) {
      ctx.addIssue({
        path: ['audioKey'],
        code: z.ZodIssueCode.custom,
        message:
          'audioKey and callbackNumber are required for a robocall draft',
      })
    }
  })

export type CreateOutreachDraftRequest = z.infer<
  typeof CreateOutreachDraftRequestSchema
>

// The flow saves its draft again on every step, so an update replaces the
// whole draft. A texting draft keeps its image unless a new one rides along.
// A chat card's keyed draft is updated through its key on create instead.
export const UpdateOutreachDraftRequestSchema =
  CreateOutreachDraftRequestSchema.superRefine((data, ctx) => {
    if (data.proposalKey) {
      ctx.addIssue({
        path: ['proposalKey'],
        code: z.ZodIssueCode.custom,
        message: 'proposalKey is not accepted on a draft update',
      })
    }
  })
export type UpdateOutreachDraftRequest = z.infer<
  typeof UpdateOutreachDraftRequestSchema
>

// The 409 body when a draft of that type already exists (one unkeyed draft per
// type per campaign), so the client can offer "resume" instead of "start".
export const OutreachDraftConflictSchema = z.object({
  existingId: z.number().int(),
})
export type OutreachDraftConflict = z.infer<typeof OutreachDraftConflictSchema>

// The office's saved civic panel invite, or null when it has none.
export const ManagedInviteDraftResponseSchema = z.object({
  draft: OutreachDetailSchema.nullable(),
})
export type ManagedInviteDraftResponse = z.infer<
  typeof ManagedInviteDraftResponseSchema
>
