import { z } from 'zod'
import { zDate } from '../shared/Date.schema'
import { SMS_COMPOSED_MAX_LENGTH } from '../outreach/OutreachSms.schema'

// The civic panel GoodParty builds for an office once the official approves
// it (/v1/contacts/civic-panel/managed). The official approves one invite
// text; GoodParty then sends it in free, texts-only waves until the panel
// reaches the district's goal.

export const MANAGED_CIVIC_PANEL_STATUSES = [
  'building',
  'ready',
  'paused',
  'stopped',
  // Nobody is left to invite by text before the goal.
  'exhausted',
] as const
export const ManagedCivicPanelStatusSchema = z.enum(
  MANAGED_CIVIC_PANEL_STATUSES,
)
export type ManagedCivicPanelStatus = z.infer<
  typeof ManagedCivicPanelStatusSchema
>

// How far ahead the official may set the day the first invites go out: the
// same 30 days every other send gets. Here so the webapp's picker reads the
// number gp-api enforces.
export const MANAGED_PANEL_FIRST_SEND_MAX_DAYS = 30

// The approval. The invite must carry the locked JOIN line and the STOP
// opt-out; gp-api checks both, since the words are what the reply reader
// and the opt-out depend on.
export const ApproveManagedCivicPanelInputSchema = z
  .object({
    inviteMessage: z.string().trim().min(1).max(SMS_COMPOSED_MAX_LENGTH),
    consentVersion: z.string().trim().min(1).max(100),
    // The day the first invites go out, yyyy-MM-dd: tomorrow at the
    // earliest, no weekend, at most 30 days out. Omitted, two days out.
    firstSendDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict()
export type ApproveManagedCivicPanelInput = z.infer<
  typeof ApproveManagedCivicPanelInputSchema
>

// A plan: the invite and the first send day an official chose when that day
// is further out than MANAGED_PANEL_FIRST_SEND_MAX_DAYS, kept until it is
// within reach (/v1/contacts/civic-panel/managed/plan). Nothing is drawn,
// sent or scheduled from it; the official approves the panel then, and the
// approval removes the plan.
export const MANAGED_PANEL_PLAN_MAX_DAYS = 365

export const SaveManagedCivicPanelPlanInputSchema = z
  .object({
    inviteMessage: z.string().trim().min(1).max(SMS_COMPOSED_MAX_LENGTH),
    consentVersion: z.string().trim().min(1).max(100),
    // yyyy-MM-dd: tomorrow at the earliest, no weekend, at most
    // MANAGED_PANEL_PLAN_MAX_DAYS out.
    firstSendDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict()
export type SaveManagedCivicPanelPlanInput = z.infer<
  typeof SaveManagedCivicPanelPlanInputSchema
>

// `createdAt` is when the plan as it stands was saved: saving again
// replaces the plan and moves it.
export const ManagedCivicPanelPlanSchema = z.object({
  inviteMessage: z.string(),
  consentVersion: z.string(),
  firstSendDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  createdAt: zDate(),
})
export type ManagedCivicPanelPlan = z.infer<typeof ManagedCivicPanelPlanSchema>

// Null when the office has no plan saved.
export const ManagedCivicPanelPlanResponseSchema = z.object({
  plan: ManagedCivicPanelPlanSchema.nullable(),
})
export type ManagedCivicPanelPlanResponse = z.infer<
  typeof ManagedCivicPanelPlanResponseSchema
>

export const MANAGED_CIVIC_PANEL_ACTIONS = ['pause', 'resume'] as const
export const UpdateManagedCivicPanelInputSchema = z
  .object({ action: z.enum(MANAGED_CIVIC_PANEL_ACTIONS) })
  .strict()
export type UpdateManagedCivicPanelInput = z.infer<
  typeof UpdateManagedCivicPanelInputSchema
>

// `nextWaveAt` is the day the next wave goes out while the panel is building
// (11am Eastern on that day, so it reads as the same calendar day across the
// US), projected from when the latest sent wave's replies close; null
// otherwise.
// `firstSendDate` and `readyWeekOf` are yyyy-MM-dd days from the approval:
// the day the first wave goes out, and the Monday of the week the panel
// should be ready, about two weeks of waves later.
export const ManagedCivicPanelProgressSchema = z.object({
  members: z.number().int(),
  goalMembers: z.number().int(),
  wavesSent: z.number().int(),
  nextWaveAt: zDate().nullable(),
  firstSendDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  readyWeekOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})
export type ManagedCivicPanelProgress = z.infer<
  typeof ManagedCivicPanelProgressSchema
>

export const ManagedCivicPanelSchema = z.object({
  id: z.string(),
  status: ManagedCivicPanelStatusSchema,
  inviteMessage: z.string(),
  consentVersion: z.string(),
  approvedAt: zDate(),
  approvedByUserId: z.number().int().nullable(),
  goalMembers: z.number().int(),
  freeTextCap: z.number().int(),
  freeTextsUsed: z.number().int(),
  readyAt: zDate().nullable(),
  pausedAt: zDate().nullable(),
  stoppedAt: zDate().nullable(),
  createdAt: zDate(),
  updatedAt: zDate(),
  progress: ManagedCivicPanelProgressSchema,
})
export type ManagedCivicPanel = z.infer<typeof ManagedCivicPanelSchema>

// Null until the office approves.
export const ManagedCivicPanelResponseSchema = z.object({
  panel: ManagedCivicPanelSchema.nullable(),
})
export type ManagedCivicPanelResponse = z.infer<
  typeof ManagedCivicPanelResponseSchema
>

// The words the official agrees to when approving the invite ("By
// continuing, you agree to GoodParty texting this invite to <place> residents
// in your name."). Stored on the enrollment, so change it whenever those
// words change: each approval then records which words it agreed to.
export const MANAGED_CIVIC_PANEL_CONSENT_VERSION =
  'managed-panel-invite-2026-10-30'

// The hidden turn the Serve home sends when the official presses Build my
// civic panel (the home card or the intro's next step): the Chief of Staff
// explains how GoodParty builds the panel and offers the invite. A fixed
// string: the chat hides it on reload by its exact words, and gp-api titles
// the conversation off it.
export const START_MANAGED_CIVIC_PANEL_MARKER = '[Set up civic panel]'
export const START_MANAGED_CIVIC_PANEL_MESSAGE = `${START_MANAGED_CIVIC_PANEL_MARKER} Build my civic panel for me.`

// What the official sends when they ask to see the invite. Visible: they
// picked it, as an answer. The same words as the invite card's button.
export const SHOW_MANAGED_CIVIC_PANEL_INVITE = 'Review the invite'

// The hidden turns the chat sends when the invite review closes, so the
// Chief of Staff hears whether the official set the panel up or backed out.
// Real English rather than sentinels: they persist as user turns. The chat
// hides them by their exact words.
export const MANAGED_CIVIC_PANEL_SET_UP_MESSAGE =
  'I approved the invite and set up my civic panel.'
export const MANAGED_CIVIC_PANEL_BACKED_OUT_MESSAGE =
  'I closed the invite without setting up my civic panel.'

// The hidden turn the Serve home sends from the card shown once every
// resident a text can reach has been invited and the panel is short of its
// goal: the Chief of Staff says texting reached everyone it can and offers
// the short groups at the door or on a call.
export const MANAGED_CIVIC_PANEL_EXHAUSTED_MARKER = '[Civic panel invites done]'
export const MANAGED_CIVIC_PANEL_EXHAUSTED_MESSAGE = `${MANAGED_CIVIC_PANEL_EXHAUSTED_MARKER} Help me fill the rest of my civic panel.`

// The official's edit of an approved invite, on the panel's outreach row
// (PATCH /v1/outreach/serve/:id/civic-panel-invite). Recorded on the panel,
// not a fresh approval.
export const EditManagedCivicPanelInviteRequestSchema = z.object({
  message: z.string().trim().min(1).max(SMS_COMPOSED_MAX_LENGTH),
})
export type EditManagedCivicPanelInviteRequest = z.infer<
  typeof EditManagedCivicPanelInviteRequestSchema
>
