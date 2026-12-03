import { z } from 'zod'
import { ROBOCALL_SCRIPT_MAX_LENGTH } from './OutreachScript.const'

// POST /v1/outreach/robocall — creates the robocall as a `pending_payment`
// draft BEFORE payment (mirrors the p2p draft-first flow), storing everything
// the later hold/settlement slices need. The billable count and amount are NOT
// accepted from the client: the server re-derives them from voterFileFilterId
// (landline dimension) and returns them so the pay step can show the estimate.
export const RobocallDraftCreateRequestSchema = z.object({
  // The saved voter list the send targets. The billable landline count is
  // derived from this server-side; a client count is never trusted.
  voterFileFilterId: z.number().int().positive(),
  // The recorded audio's S3 object key (from the presign step). Confirmed to
  // belong to this campaign server-side before the draft is written.
  audioKey: z.string().min(1),
  // The rented CallHub caller-ID number the candidate reads aloud.
  callbackNumber: z.string().min(1).max(32),
  // When the robocall should go out, ISO-8601 WITH a timezone offset (not UTC
  // 'Z'). The offset is required because the server takes the local calendar
  // day from this string (its date portion) to schedule the dial — a bare 'Z'
  // erases the offset, so an evening US send would record the next UTC day.
  scheduledAt: z
    .string()
    .datetime({ offset: true })
    .refine((value) => !value.endsWith('Z'), {
      message:
        'scheduledAt must include a timezone offset, not UTC Z, so the ' +
        'local send day is unambiguous',
    }),
  // The script the candidate read into the recording (display/record only).
  script: z.string().min(1).max(ROBOCALL_SCRIPT_MAX_LENGTH).optional(),
  name: z.string().min(1).max(120).optional(),
  // The campaign-plan task's due date, when the flow was opened from a tracker
  // or manager task. Carried so it can ride the outreach record the way the
  // p2p create already does (POST /v1/outreach); the flow never derives it.
  campaignPlanDueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'campaignPlanDueDate must be YYYY-MM-DD')
    .refine((value) => !Number.isNaN(Date.parse(value)), {
      message: 'campaignPlanDueDate must be a valid calendar date',
    })
    .optional(),
  // The campaign-plan task the flow was opened from. Stored on the outreach
  // so the task list can mark that task done once the robocall is scheduled.
  trackerTaskId: z.string().min(1).optional(),
  // Converts an existing `draft` row in place instead of inserting (resume).
  draftOutreachId: z.number().int().positive().optional(),
})
export type RobocallDraftCreateRequest = z.infer<
  typeof RobocallDraftCreateRequestSchema
>

// The robocall satellite as `GET /v1/outreach/:id` reads it back: the two
// fields a resume cannot re-derive (the recording it was saved with and the
// number the candidate already read aloud, both of which the resume's own
// create has to send again), plus the landline count the purchase priced,
// which is the history's People figure for a call. Null on a draft, which
// has not been priced yet.
export const OutreachRobocallDetailSchema = z.object({
  audioKey: z.string(),
  callbackNumber: z.string(),
  billableCount: z.number().int().nullable(),
  // Payment-settlement state (pending → held → captured, or null before
  // hold). Read by the E2E spec to confirm the capture job ran.
  settleState: z.string().optional(),
})
export type OutreachRobocallDetail = z.infer<
  typeof OutreachRobocallDetailSchema
>

export const RobocallDraftCreateResponseSchema = z.object({
  // The draft's Outreach id — the anchor the later hold/settlement slices act
  // on, the way the p2p draft's id does.
  outreachId: z.number().int().positive(),
  // The server-derived landline count and the estimate authorized for it, so
  // the pay step renders the same numbers the hold will place. `amountInCents`
  // is the TOTAL (per-call cost + the flat number-rental fee); `numberFeeInCents`
  // is that fee alone, so the pay step can show the breakdown without computing
  // any money figure itself (the per-call subtotal is amount − fee).
  billableCount: z.number().int().min(0),
  amountInCents: z.number().int().min(0),
  numberFeeInCents: z.number().int().min(0),
  // A reward promotion code remembered on the draft (null when none). The
  // discount and the amount left to authorize are server-derived: the client
  // never subtracts money itself. `coversTotal` means nothing is left to hold,
  // so the pay step schedules without a card.
  promoCode: z.string().nullable(),
  promoDiscountInCents: z.number().int().min(0),
  amountDueInCents: z.number().int().min(0),
  coversTotal: z.boolean(),
})
export type RobocallDraftCreateResponse = z.infer<
  typeof RobocallDraftCreateResponseSchema
>

// POST /v1/outreach/robocall/:outreachId/promo applies a reward promotion code
// to a pending_payment draft; DELETE removes it. Both return the draft's promo
// state. Applying only remembers the code and prices the discount — the code is
// consumed (and deactivated in Stripe) when the hold places or the fully
// covered run is scheduled, so abandoning the flow costs the candidate nothing.
export const RobocallPromoApplyRequestSchema = z.object({
  code: z.string().trim().min(1).max(64),
})
export type RobocallPromoApplyRequest = z.infer<
  typeof RobocallPromoApplyRequestSchema
>

export const RobocallPromoStateResponseSchema = z.object({
  promoCode: z.string().nullable(),
  promoDiscountInCents: z.number().int().min(0),
  amountDueInCents: z.number().int().min(0),
  coversTotal: z.boolean(),
})
export type RobocallPromoStateResponse = z.infer<
  typeof RobocallPromoStateResponseSchema
>

// Leaving checkout unpaid hands the robocall back as a saved draft. `returned`
// is false once money has touched it (a card, hold or charge): it stays put.
export const RobocallReturnToDraftResponseSchema = z.object({
  returned: z.boolean(),
})
export type RobocallReturnToDraftResponse = z.infer<
  typeof RobocallReturnToDraftResponseSchema
>
