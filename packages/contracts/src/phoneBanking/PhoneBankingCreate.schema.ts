import { z } from 'zod'
import {
  BUILD_CITIZENS_PANEL_PURPOSE,
  COMMUNITY_INPUT_PURPOSE,
  COMMUNITY_INPUT_QUESTION_MAX_LENGTH,
  OUTREACH_PURPOSE_VALUES,
  SERVE_OUTREACH_PURPOSE_VALUES,
} from '../outreach/OutreachPurpose.schema'
import { ProposalLinkSchema } from '../chats/ChatCard.schema'

// Phone banking shares the canonical outreach vocabulary
// (OutreachPurpose.schema.ts) — its storage enum used to be the one
// divergent, kebab/snake-translated vocabulary; now the wire and DB values
// agree, so no mapping layer is needed.
export const PHONE_BANKING_PURPOSE_VALUES = OUTREACH_PURPOSE_VALUES
export const PhoneBankingPurposeSchema = z.enum(PHONE_BANKING_PURPOSE_VALUES)
export type PhoneBankingPurpose = z.infer<typeof PhoneBankingPurposeSchema>

// Serve's purpose vocabulary is shared the same way the Win one above is
// (OutreachPurpose.schema.ts) — constituent framing, no election mechanics,
// so it does not adopt early_voting / election_day_turnout — plus the civic
// panel invite, which a call can ask. Door knocking reads the same list.
export const SERVE_PHONE_BANKING_PURPOSE_VALUES = [
  BUILD_CITIZENS_PANEL_PURPOSE,
  ...SERVE_OUTREACH_PURPOSE_VALUES,
] as const
export const ServePhoneBankingPurposeSchema = z.enum(
  SERVE_PHONE_BANKING_PURPOSE_VALUES,
)
export type ServePhoneBankingPurpose = z.infer<
  typeof ServePhoneBankingPurposeSchema
>

export const PHONE_BANKING_NAME_MAX_LENGTH = 60
// Distinct from PHONE_BANKING_SCRIPT_MAX_LENGTH (outreach/PhoneBankingScript
// .schema.ts, 2000) — that one caps an AI-generated draft; this caps the
// user-edited script saved with the audience at create time.
export const PHONE_BANKING_CREATE_SCRIPT_MAX_LENGTH = 5000
export const PHONE_BANKING_MAX_SHEET_COUNT = 20
// The frozen artifact's household grouping: how many entries print per call
// sheet. sheetCount (1-20) x this = the entry cap (max 1,200). Shared by
// gp-api (entry cap + freeze) and the webapp (sheets-step coverage copy).
export const PHONE_BANKING_SHEET_SIZE = 60

// What this effort is asking, when the purpose is `community_input` (Win's
// "Hear from voters", Serve's community input). Same field and same rule as
// the door-knocking turf's — the question a caller reads is the same question
// a canvasser reads, and issue capture hands both to the same extraction.
const communityInputQuestionSchema = z
  .string()
  .min(1)
  .max(COMMUNITY_INPUT_QUESTION_MAX_LENGTH)
  .optional()

const questionMatchesPurpose = {
  check: (input: { purpose: string; communityInputQuestion?: string }) =>
    (input.purpose === COMMUNITY_INPUT_PURPOSE) ===
    (input.communityInputQuestion !== undefined),
  params: {
    message:
      'communityInputQuestion is required for community_input and refused otherwise',
    path: ['communityInputQuestion'],
  },
}

// The audience is always a saved VoterFileFilter — the webapp's shared
// outreach audience step (useOutreachAudience) persists a built list via
// POST /v1/voters/voter-file/filter before ever reaching this endpoint,
// mirroring DoorKnockingTurf's saved-filter-only model. There is no inline
// filters variant here (ENG-10931 removed it — the webapp was its only
// caller).
export const PhoneBankingCreateSchema = z
  .object({
    name: z.string().min(1).max(PHONE_BANKING_NAME_MAX_LENGTH),
    script: z.string().min(1).max(PHONE_BANKING_CREATE_SCRIPT_MAX_LENGTH),
    sheetCount: z.number().int().min(1).max(PHONE_BANKING_MAX_SHEET_COUNT),
    voterFileFilterId: z.number().int().positive(),
    purpose: PhoneBankingPurposeSchema,
    communityInputQuestion: communityInputQuestionSchema,
    // The campaign-plan task the flow was opened from. Stored on the list's
    // outreach so the task list can mark that task done.
    trackerTaskId: z.string().min(1).optional(),
    // The Campaign Manager card this list was started from. Win carries the
    // key alone: its card puts out no priority check.
    proposalKey: z.string().uuid().optional(),
    // The saved draft this list was finished from; deleted once it builds.
    sourceDraftOutreachId: z.number().int().positive().optional(),
  })
  .strict()
  .refine(questionMatchesPurpose.check, questionMatchesPurpose.params)

export type PhoneBankingCreate = z.infer<typeof PhoneBankingCreateSchema>

// PhoneBankingCreateSchema with the purpose field swapped to the serve
// vocabulary, plus the proposal link a Serve chat card hands the flow.
export const ServePhoneBankingCreateSchema = z
  .object({
    name: z.string().min(1).max(PHONE_BANKING_NAME_MAX_LENGTH),
    script: z.string().min(1).max(PHONE_BANKING_CREATE_SCRIPT_MAX_LENGTH),
    sheetCount: z.number().int().min(1).max(PHONE_BANKING_MAX_SHEET_COUNT),
    voterFileFilterId: z.number().int().positive(),
    purpose: ServePhoneBankingPurposeSchema,
    communityInputQuestion: communityInputQuestionSchema,
    sourceDraftOutreachId: z.number().int().positive().optional(),
  })
  .extend(ProposalLinkSchema.shape)
  .strict()
  .refine(questionMatchesPurpose.check, questionMatchesPurpose.params)

export type ServePhoneBankingCreate = z.infer<
  typeof ServePhoneBankingCreateSchema
>

export const PhoneBankingCreateResponseSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  sheetCount: z.number().int(),
  entryCount: z.number().int(),
  personCount: z.number().int(),
  outreachId: z.number().int().nullable(),
  // True when usable contacts remain beyond this batch — the build hit the
  // sheetCount x sheet-size entry cap with people left over. Re-running the
  // flow with the same saved list continues where this batch stopped, since
  // people frozen into earlier batches of a filter are excluded at build
  // time (ENG-10958).
  hasMore: z.boolean(),
})
export type PhoneBankingCreateResponse = z.infer<
  typeof PhoneBankingCreateResponseSchema
>
