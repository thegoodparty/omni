import { z } from 'zod'
import {
  DoorKnockingPurposeSchema,
  OutreachStatusSchema,
  OutreachTypeSchema,
  VotedStatusSchema,
  SocialAssetKindSchema,
  SocialAssetPlatformSchema,
  SupportStatusRollupSchema,
  type SocialAssetKind,
  type SocialAssetPlatform,
} from '../generated/enums'
import { zCoerceDate } from '../shared/Date.schema'
import { PollDraftStateSchema } from './ServePoll.schema'
import {
  OutreachProposalSchema,
  ProposalLinkSchema,
} from '../chats/ChatCard.schema'
import { PhoneBankingOutreachDetailSchema } from '../phoneBanking/PhoneBankingList.schema'
import {
  PHONE_BANKING_CREATE_SCRIPT_MAX_LENGTH,
  PHONE_BANKING_MAX_SHEET_COUNT,
} from '../phoneBanking/PhoneBankingCreate.schema'
import { COMMUNITY_INPUT_QUESTION_MAX_LENGTH } from './OutreachPurpose.schema'
import { ProposalEventSchema } from './OutreachEvent.schema'
import { DoorKnockingOutreachDetailSchema } from '../doorKnocking/DoorKnockingTurf.schema'
import { OutreachRobocallDetailSchema } from './RobocallPurchase.schema'
import { DOOR_KNOCKING_TALKING_POINTS_MAX_LENGTH } from './DoorKnockingTalkingPoints.schema'
import { BROADCAST_OUTREACH_PURPOSE_VALUES } from './OutreachPurpose.schema'
import { CandidateOutreachReviewSchema } from './SmsReview.schema'
import { ManagedCivicPanelStatusSchema } from '../people/ManagedCivicPanel.schema'

// Social shares the canonical outreach vocabulary (OutreachPurpose.schema.ts),
// less the purpose that asks a question, plus its own extra `issue_update`.
export const SOCIAL_PURPOSE_VALUES = [
  ...BROADCAST_OUTREACH_PURPOSE_VALUES,
  'issue_update',
] as const
export const SocialPurposeSchema = z.enum(SOCIAL_PURPOSE_VALUES)
export type SocialPurpose = z.infer<typeof SocialPurposeSchema>

// Serve's own purpose vocabulary (constituent framing, no election
// mechanics). Shared slugs (introduce_myself, event_invite, issue_update,
// custom) deliberately reuse the Win strings above — rows are disambiguated
// by scoping (campaignId vs organizationSlug), not by slug.
export const SERVE_SOCIAL_PURPOSE_VALUES = [
  'introduce_myself',
  'explain_decision',
  'event_invite',
  'community_input',
  'share_resource',
  'issue_update',
  'custom',
] as const
export const ServeSocialPurposeSchema = z.enum(SERVE_SOCIAL_PURPOSE_VALUES)
export type ServeSocialPurpose = z.infer<typeof ServeSocialPurposeSchema>

// Nextdoor purpose/surface availability matrix (ENG-10989, product/politics
// CSV 2026-09-01): Nextdoor bans telling neighbors how to vote, so a Win
// purpose that pairs persuasion or vote-timing language with Nextdoor is
// excluded outright. introduce_myself and custom stay INCLUDED with
// Nextdoor-specific handling instead (a vote-CTA-drop prompt override and a
// flag-don't-alter instruction, respectively) rather than exclusion — both
// live in outreachSocialGeneration.service.ts, not here. Serve carries no
// vote ask, so every Serve purpose is included.
export type SocialSurface = 'win' | 'serve'

export const WIN_SOCIAL_PLATFORM_EXCLUSIONS: Partial<
  Record<SocialPurpose, readonly SocialAssetPlatform[]>
> = {
  persuade_voters: ['nextdoor'],
  early_voting: ['nextdoor'],
  election_day_turnout: ['nextdoor'],
}

export const SERVE_SOCIAL_PLATFORM_EXCLUSIONS: Partial<
  Record<ServeSocialPurpose, readonly SocialAssetPlatform[]>
> = {}

export const SOCIAL_PLATFORM_EXCLUSION_REASON: Partial<
  Record<SocialAssetPlatform, string>
> = {
  nextdoor: "Nextdoor doesn't allow telling neighbors how to vote.",
}

export const excludedSocialPlatformsForPurpose = (
  surface: SocialSurface,
  purpose: SocialPurpose | ServeSocialPurpose,
): readonly SocialAssetPlatform[] =>
  (surface === 'win'
    ? WIN_SOCIAL_PLATFORM_EXCLUSIONS[purpose as SocialPurpose]
    : SERVE_SOCIAL_PLATFORM_EXCLUSIONS[purpose as ServeSocialPurpose]) ?? []

export const isSocialPlatformAllowed = (
  surface: SocialSurface,
  purpose: SocialPurpose | ServeSocialPurpose,
  platform: SocialAssetPlatform,
): boolean =>
  !excludedSocialPlatformsForPurpose(surface, purpose).includes(platform)

export const SOCIAL_TONE_VALUES = [
  'warm',
  'direct',
  'urgent',
  'friendly',
] as const
export const SocialToneSchema = z.enum(SOCIAL_TONE_VALUES)
export type SocialTone = z.infer<typeof SocialToneSchema>

export const SOCIAL_DRAFT_MESSAGE_MAX_LENGTH = 2000
export const SOCIAL_POST_COPY_MAX_LENGTH = 4000
export const SOCIAL_VIDEO_SCRIPT_MAX_LENGTH = 8000

// Kind is a function of platform, not a client choice: the server persists
// the derived kind, so validation must run against the derivation too — a
// client-supplied mismatch (e.g. post_copy platform labeled video_script to
// dodge the shorter length cap) is rejected, not silently corrected.
export const SOCIAL_VIDEO_PLATFORMS = ['tiktok', 'youtube_shorts'] as const

export const socialAssetKindForPlatform = (
  platform: SocialAssetPlatform,
): SocialAssetKind =>
  (SOCIAL_VIDEO_PLATFORMS as readonly string[]).includes(platform)
    ? 'video_script'
    : 'post_copy'

export const SocialAssetSchema = z
  .object({
    platform: SocialAssetPlatformSchema,
    kind: SocialAssetKindSchema,
    text: z.string().min(1).max(SOCIAL_VIDEO_SCRIPT_MAX_LENGTH),
    caption: z
      .string()
      .max(SOCIAL_POST_COPY_MAX_LENGTH)
      .nullish()
      .transform((val) => val ?? null),
  })
  .refine(
    (asset) => asset.kind === socialAssetKindForPlatform(asset.platform),
    {
      message: 'Asset kind does not match its platform',
      path: ['kind'],
    },
  )
  .refine(
    (asset) =>
      socialAssetKindForPlatform(asset.platform) !== 'post_copy' ||
      asset.text.length <= SOCIAL_POST_COPY_MAX_LENGTH,
    {
      message: `Post copy cannot exceed ${SOCIAL_POST_COPY_MAX_LENGTH} characters`,
      path: ['text'],
    },
  )
export type SocialAsset = z.infer<typeof SocialAssetSchema>

// currentDraft switches the endpoint from writing a fresh draft to
// polishing the given text (keep meaning/structure/claims, apply tone).
export const SocialDraftRequestSchema = z.object({
  purpose: SocialPurposeSchema,
  tone: SocialToneSchema,
  currentDraft: z
    .string()
    .min(1)
    .max(SOCIAL_DRAFT_MESSAGE_MAX_LENGTH)
    .optional(),
})
export type SocialDraftRequest = z.infer<typeof SocialDraftRequestSchema>

export const SocialDraftResponseSchema = z.object({
  draft: z.string().min(1).max(SOCIAL_DRAFT_MESSAGE_MAX_LENGTH),
})
export type SocialDraftResponse = z.infer<typeof SocialDraftResponseSchema>

export const SocialGenerateRequestSchema = z.object({
  draftMessage: z.string().min(1).max(SOCIAL_DRAFT_MESSAGE_MAX_LENGTH),
  purpose: SocialPurposeSchema,
  platforms: z.array(SocialAssetPlatformSchema).min(1).max(6),
})
export type SocialGenerateRequest = z.infer<typeof SocialGenerateRequestSchema>

export const SocialGenerateResponseSchema = z.object({
  assets: z.array(SocialAssetSchema).min(1).max(6),
})
export type SocialGenerateResponse = z.infer<
  typeof SocialGenerateResponseSchema
>

export const SocialSaveRequestSchema = z.object({
  name: z.string().min(1).max(60),
  purpose: SocialPurposeSchema,
  draftMessage: z.string().min(1).max(SOCIAL_DRAFT_MESSAGE_MAX_LENGTH),
  assets: z.array(SocialAssetSchema).min(1).max(6),
  // The campaign-plan task the flow was opened from. Stored on the outreach
  // so the task list can mark that task done.
  trackerTaskId: z.string().min(1).optional(),
  // The Campaign Manager card this post was started from, key alone.
  proposalKey: z.string().uuid().optional(),
  // The saved draft this post was finished from; deleted once it saves.
  sourceDraftOutreachId: z.number().int().positive().optional(),
})
export type SocialSaveRequest = z.infer<typeof SocialSaveRequestSchema>

// Serve request schemas mirror the Win ones above with the purpose field
// swapped to ServeSocialPurposeSchema.
export const ServeSocialDraftRequestSchema = z.object({
  purpose: ServeSocialPurposeSchema,
  tone: SocialToneSchema,
  currentDraft: z
    .string()
    .min(1)
    .max(SOCIAL_DRAFT_MESSAGE_MAX_LENGTH)
    .optional(),
})
export type ServeSocialDraftRequest = z.infer<
  typeof ServeSocialDraftRequestSchema
>

export const ServeSocialGenerateRequestSchema = z.object({
  draftMessage: z.string().min(1).max(SOCIAL_DRAFT_MESSAGE_MAX_LENGTH),
  purpose: ServeSocialPurposeSchema,
  platforms: z.array(SocialAssetPlatformSchema).min(1).max(6),
})
export type ServeSocialGenerateRequest = z.infer<
  typeof ServeSocialGenerateRequestSchema
>

export const ServeSocialSaveRequestSchema = z
  .object({
    name: z.string().min(1).max(60),
    purpose: ServeSocialPurposeSchema,
    draftMessage: z.string().min(1).max(SOCIAL_DRAFT_MESSAGE_MAX_LENGTH),
    assets: z.array(SocialAssetSchema).min(1).max(6),
    sourceDraftOutreachId: z.number().int().positive().optional(),
  })
  .extend(ProposalLinkSchema.shape)
export type ServeSocialSaveRequest = z.infer<
  typeof ServeSocialSaveRequestSchema
>

export const OutreachSocialDetailSchema = z.object({
  purpose: z.string(),
  draftMessage: z.string(),
  assets: z.array(SocialAssetSchema),
})
export type OutreachSocialDetail = z.infer<typeof OutreachSocialDetailSchema>

// Where a saved social or phone banking draft's flow stood, so reopening it
// lands where the candidate left off. Only the flow that wrote it reads it
// back; nothing queries it. The draft's name, list and tracker task live on
// the row's own columns.
export const SocialDraftStateSchema = z.object({
  channel: z.literal('social'),
  step: z.enum(['compose', 'platforms', 'share']),
  purpose: z.string().min(1).max(64),
  tone: SocialToneSchema,
  message: z.string().max(SOCIAL_DRAFT_MESSAGE_MAX_LENGTH),
  ownWords: z.boolean(),
  platforms: z.array(SocialAssetPlatformSchema).max(6),
})
export type SocialDraftState = z.infer<typeof SocialDraftStateSchema>

export const PhoneBankingDraftStateSchema = z.object({
  channel: z.literal('phoneBanking'),
  step: z.enum(['script', 'sheets']),
  purpose: z.string().min(1).max(64),
  communityInputQuestion: z
    .string()
    .max(COMMUNITY_INPUT_QUESTION_MAX_LENGTH)
    .optional(),
  event: ProposalEventSchema.optional(),
  tone: SocialToneSchema,
  script: z.string().max(PHONE_BANKING_CREATE_SCRIPT_MAX_LENGTH),
  ownWords: z.boolean(),
  instructions: z.string().max(2000),
  sheetCount: z.number().int().min(1).max(PHONE_BANKING_MAX_SHEET_COUNT),
})
export type PhoneBankingDraftState = z.infer<
  typeof PhoneBankingDraftStateSchema
>

// A door-knocking draft keeps every turf drawn so far, unbought: no turf row,
// no route, no list. The page mints the list and creates the turfs only when
// the candidate presses Create outreach.
const DoorKnockingDraftTurfSchema = z.object({
  name: z.string().max(120),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  assigneeId: z.number().int().positive().nullable(),
  // [lng, lat] corners, open (the create closes the ring). Empty is a turf
  // whose corners were undone; it keeps its name, colour and canvasser.
  polygon: z.array(z.tuple([z.number(), z.number()])).max(2000),
})

export const DoorKnockingDraftStateSchema = z.object({
  channel: z.literal('doorKnocking'),
  stage: z.enum(['who', 'details', 'question', 'points', 'name', 'draw']),
  purpose: DoorKnockingPurposeSchema,
  communityInputQuestion: z
    .string()
    .max(COMMUNITY_INPUT_QUESTION_MAX_LENGTH)
    .optional(),
  event: ProposalEventSchema.optional(),
  // A saved list, or null for every contact. `audiencePicked` tells "all
  // contacts" apart from "nothing picked yet".
  savedListId: z.number().int().positive().nullable(),
  audiencePicked: z.boolean(),
  // The who step was on its filter builder rather than the list picker.
  buildingList: z.boolean().optional(),
  // The who step's pills, and the precinct and voted clauses beside them.
  filters: z.record(z.string(), z.union([z.boolean(), z.string().max(32)])),
  precincts: z.array(z.string().max(64)).max(1000),
  votedStatus: z.array(VotedStatusSchema),
  // An accepted recommendation's own clauses, which the pills cannot hold.
  recommendedPrecincts: z.array(z.string().max(64)).max(1000).optional(),
  recommendedSupportStatus: z.array(SupportStatusRollupSchema).optional(),
  talkingPoints: z.string().max(DOOR_KNOCKING_TALKING_POINTS_MAX_LENGTH),
  pointsEdited: z.boolean(),
  instructions: z.string().max(2000),
  name: z.string().max(120),
  turfs: z.array(DoorKnockingDraftTurfSchema).max(50),
})
export type DoorKnockingDraftState = z.infer<
  typeof DoorKnockingDraftStateSchema
>

// A text saved from a chat card keeps what the card carried that the draft's
// own columns cannot: the check on its priority, its follow-up and its
// purpose, so the text reopens as the card's text from anywhere.
export const TextDraftStateSchema = z.object({
  channel: z.literal('text'),
  priorityId: ProposalLinkSchema.shape.priorityId,
  stepId: ProposalLinkSchema.shape.stepId,
  side: ProposalLinkSchema.shape.side,
  roundTwoSize: OutreachProposalSchema.shape.roundTwoSize,
  purpose: OutreachProposalSchema.shape.purpose,
})
export type TextDraftState = z.infer<typeof TextDraftStateSchema>

// The managed civic panel's invite, saved as the official writes it. An
// office holds one, so the chat card and the outreach hub open the same
// words. It has no list or image: GoodParty picks who gets it.
export const ManagedInviteDraftStateSchema = z.object({
  channel: z.literal('managed_invite'),
})
export type ManagedInviteDraftState = z.infer<
  typeof ManagedInviteDraftStateSchema
>

export const OutreachDraftStateSchema = z.discriminatedUnion('channel', [
  TextDraftStateSchema,
  ManagedInviteDraftStateSchema,
  SocialDraftStateSchema,
  PhoneBankingDraftStateSchema,
  DoorKnockingDraftStateSchema,
  PollDraftStateSchema,
])
export type OutreachDraftState = z.infer<typeof OutreachDraftStateSchema>

// The one outreach row a managed civic panel shows as: every wave is one
// campaign to the official. `editable` is true until the day before the
// first invites go out (`editableUntil`, yyyy-MM-dd), and never after.
// Lazy: the people schemas import outreach ones, so the status enum is not
// defined yet when this file loads.
export const OutreachCivicPanelBlockSchema = z.object({
  status: z.lazy(() => ManagedCivicPanelStatusSchema),
  wavesSent: z.number().int(),
  firstSendDate: z.string().nullable(),
  editable: z.boolean(),
  editableUntil: z.string().nullable(),
})
export type OutreachCivicPanelBlock = z.infer<
  typeof OutreachCivicPanelBlockSchema
>

export const OutreachDetailSchema = z.object({
  id: z.number(),
  createdAt: zCoerceDate(),
  updatedAt: zCoerceDate(),
  // Null for a Serve org-only row (no campaign) — see the Win/Serve
  // isolation boundary in gp-api's src/outreach/AGENTS.md (ENG-10976).
  campaignId: z.number().nullable(),
  outreachType: OutreachTypeSchema,
  projectId: z.string().nullable(),
  name: z.string().nullable(),
  status: OutreachStatusSchema.nullable(),
  error: z.string().nullable(),
  audienceRequest: z.string().nullable(),
  script: z.string().nullable(),
  message: z.string().nullable(),
  date: zCoerceDate().nullable(),
  // A paid draft's planned send time; null on everything else. .nullish()
  // for rows and fixtures that predate the column.
  plannedSendAt: zCoerceDate().nullish(),
  // People a draft's list reached when it was saved; null on everything else.
  plannedRecipientCount: z.number().int().nullish(),
  // A saved social or phone banking draft's flow, or the chat card a text
  // draft came from; null on everything else.
  draftState: OutreachDraftStateSchema.nullish(),
  // The chat card a text draft was saved from, and once paid, the send it
  // became. .nullish() for rows and fixtures that omit it.
  proposalKey: z.string().nullish(),
  // The campaign-plan task the outreach was started from, so a reopened
  // draft still marks it done once finished.
  trackerTaskId: z.string().nullish(),
  // The day a text is set to go out (yyyy-MM-dd). A Serve text carries its
  // day only here, with `date` null. .nullish() for fixtures that omit it.
  scheduledLocalDate: z.string().nullish(),
  // The day a Serve text really went out (yyyy-MM-dd), read ahead of
  // scheduledLocalDate and the first reply. Null until it is known.
  sentOn: z.string().nullish(),
  imageUrl: z.string().nullable(),
  voterFileFilterId: z.number().nullable(),
  doorKnockingRouteId: z.number().nullable(),
  // .nullish() (not .nullable()): existing rows/fixtures predate this column
  // and omit the key entirely, not just send it null (ENG-10543 lesson).
  phoneBankingListId: z.number().nullish(),
  phoneListId: z.number().nullable(),
  identityId: z.string().nullable(),
  didState: z.string().nullable(),
  didNpaSubset: z.array(z.string()),
  title: z.string().nullable(),
  textCount: z.number().nullable(),
  billableTextCount: z.number().nullable(),
  campaignPlanDueDate: z.string().nullable(),
  organizationSlug: z.string().nullable(),
  archivedAt: zCoerceDate().nullable(),
  // Cents of the campaign's outreach credit held against this send. Optional
  // so rows and fixtures that predate the column still parse.
  creditReservedCents: z.number().int().optional(),
  social: OutreachSocialDetailSchema.optional(),
  phoneBanking: PhoneBankingOutreachDetailSchema.optional(),
  // Present only on a nativeDoorKnocking row whose turf still resolves — a
  // tombstoned list leaves the envelope standing, and the drawer degrades to
  // the id-only rendering it had before this block existed.
  doorKnocking: DoorKnockingOutreachDetailSchema.optional(),
  // Present on a robocall row: the recording and caller-ID number a saved
  // draft has to hand back so the resume can schedule it without recording
  // again.
  robocall: OutreachRobocallDetailSchema.optional(),
  // A p2p text staff have approved or booked: the candidate can no longer
  // edit it. Absent on every other channel.
  isLockedForEdit: z.boolean().optional(),
  // A p2p text the automated review held and staff have not approved yet:
  // null once it is approved or when the review passed. Absent on every
  // other channel.
  review: CandidateOutreachReviewSchema.optional(),
  // Present only on a managed civic panel's row.
  civicPanel: OutreachCivicPanelBlockSchema.optional(),
})
export type OutreachDetail = z.infer<typeof OutreachDetailSchema>
