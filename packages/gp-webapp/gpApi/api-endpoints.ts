import type {
  AcceptSuggestedMatchesResponse,
  ListTextOptOutsQuery,
  ListTextOptOutsResponse,
  TextAudienceCountRequest,
  TextAudienceCountResponse,
  RaceFieldResponse,
  ContactSourcesResponse,
  ContactUpload,
  ContactUploadUndoPreview,
  PresignContactUploadFile,
  PresignContactUploadFileResponse,
  ListContactUploadRowsQuery,
  ListContactUploadRowsResponse,
  ListContactUploadsResponse,
  SetContactUploadRowMatch,
  EmailConfirmRequest,
  EmailConfirmResponse,
  EmailDraft,
  EmailDraftSave,
  EmailForwardConfirmState,
  EmailSend,
  EmailTokenRequest,
  EmailUnsubscribeState,
  EmailAiDraftRequest,
  EmailAiDraftResponse,
  EmailImagePresignRequest,
  EmailPreviewRequest,
  EmailPreviewResponse,
  EmailImagePresignResponse,
  EmailTestSendResponse,
  EmailSender,
  EmailSenderUpdate,
  EmailAudienceCountsRequest,
  EmailAudienceCountsResponse,
  CreateDoorKnockingTurf,
  CreateServeDoorKnockingTurf,
  DoorKnockingAddressPreviewResponse,
  BuildDoorKnockingRoute,
  DoorKnockingArchiveRequest,
  DoorKnockingAudienceCheckResponse,
  DoorKnockingRoutePayload,
  DoorKnockingTalkingPointsDraftResponse,
  DoorKnockingTalkingPointsPurpose,
  OutreachEventDetails,
  DoorKnockingCampaignResults,
  DoorKnockingTurf,
  GeoJsonPolygon,
  GeoJsonShape,
  GeoShapeLabels,
  ServeDoorKnockingTalkingPointsPurpose,
  AudioUploadUrlRequest,
  AudioUploadUrlResponse,
  ConfirmConstituentFeedback,
  ConstituentFeedbackListResponse,
  ConstituentFeedbackRecord,
  FeedbackReportResponse,
  FeedbackThemeDetail,
  IssueTag,
  IssueTagListResponse,
  IssueTagStatus,
  RecordConstituentFeedback,
  RecordConstituentFeedbackResponse,
  SynthesisRun,
  UpdateIssueTag,
  RecordDoorKnockInteraction,
  RecordDoorKnockInteractionResponse,
  SetDoNotKnock,
  SetDoNotKnockResponse,
  SetNotAVoter,
  SetNotAVoterResponse,
  PhoneBankingList,
  UpdateDoorKnockingTurf,
  CreateOrdinanceRequest,
  ExperimentVariantsResponse,
  Ordinance,
  OrdinanceListResponse,
  OrdinanceQualityIterationsResponse,
  OrdinanceQualityRun,
  SaveOrdinanceClarifyAnswerRequest,
  UpdateOrdinanceRequest,
  Priority,
  CreatePriorityInput,
  OnboardingFocus,
  OnboardingPriorityOptions,
  ResidentVoicesResponse,
  ResidentJoinLookupResponse,
  ResidentJoinRequest,
  ResidentJoinResponse,
  ResidentProfileLookupResponse,
  ResidentMatchRequest,
  ResidentMatchResponse,
  ResidentProfileUpsertResponse,
  ResidentProfileWriteRequest,
  SetOnboardingFocusInput,
  SetOnboardingFocusResult,
  StatedFirstMeeting,
  SetOnboardingPrioritiesInput,
  UpdatePriorityInput,
  PriorityStatus,
  ChatAnchor,
  RaceOpponentSourceType,
  RaceOpponentCollectionStatus,
  RaceOpponentResearchStatus,
  RaceOpponentFindingKind,
  SummarySource,
  CancelOutreachResponse,
  CandidateEditSmsScriptRequest,
  CandidateSmsTestRequest,
  CandidateSmsTestResponse,
  CreateOutreachDraftRequest,
  UpdateOutreachDraftRequest,
  ManagedInviteDraftResponse,
  OutreachArchiveRequest,
  OutreachArchiveResponse,
  OutreachDetail,
  OutreachReceipt,
  PlanReceipt,
  ProReceipt,
  SmsOutreachReplies,
  SmsOutreachResults,
  SocialDraftRequest,
  SocialDraftResponse,
  SocialGenerateRequest,
  SocialGenerateResponse,
  SocialSaveRequest,
  ServePollCreate,
  ServePollExpansionCreate,
  ServePollExpansionCreateResponse,
  PollResults,
  ReplyFlag,
  ReplyFlagUpdate,
  SmsOutreachRepliesFilter,
  ServePollCreateResponse,
  ServePollDraftRequest,
  ServePollDraftResponse,
  ServeSmsCreateRequest,
  ServeSmsCreateResponse,
  ServeSmsDraftRequest,
  ServeSmsDraftResponse,
  ServeSocialDraftRequest,
  ServeSocialGenerateRequest,
  ServeSocialSaveRequest,
  RecordPhoneBankingCall,
  RecordPhoneBankingCallResponse,
  PhoneBankingScriptDraftRequest,
  PhoneBankingScriptDraftResponse,
  ServePhoneBankingScriptDraftRequest,
  ServePhoneBankingCreate,
  RobocallScriptDraftRequest,
  RobocallScriptDraftResponse,
  RobocallAudioPresignRequest,
  RobocallAudioPresignResponse,
  RobocallNumberResponse,
  RobocallComplianceRequest,
  RobocallComplianceVerdict,
  RobocallDraftCreateRequest,
  RobocallDraftCreateResponse,
  RobocallSaveCardIntentResponse,
  PaymentHoldCardIntentResponse,
  PaymentHoldCardRequest,
  PaymentHoldCardResponse,
  RobocallAuthorizeRequest,
  RobocallAuthorizeResponse,
  RobocallPromoApplyRequest,
  RobocallPromoStateResponse,
  RobocallReturnToDraftResponse,
  PhoneBankingCreate,
  PhoneBankingCreateResponse,
  PeoplePrecinctsResponse,
  SmsDraftRequest,
  SmsDraftResponse,
  SmsReviewRequest,
  SmsReviewResult,
  AcceptInviteResponse,
  MyPendingInviteResponse,
  RecommendedListChannel,
  RecommendedListIntent,
  RecommendedListsResponse,
  RecommendedListVariant,
  RobocallFreeOfferResponse,
  MyAssignmentsResponse,
  TrackerTaskSkipReason,
  TestModeState,
  TestModeAccess,
  CreateTestOrganizationRequest,
  ApplyTestModeRequest,
  PriorityResults,
  PriorityThemeComments,
  PriorityReadStatus,
  CivicPanelSummary,
  CIVIC_PANEL_SEGMENT,
  ApproveManagedCivicPanelInput,
  ManagedCivicPanelPlanResponse,
  ManagedCivicPanelResponse,
  SaveManagedCivicPanelPlanInput,
  UpdateManagedCivicPanelInput,
  CivicPanelReachList,
  CivicPanelReachOptions,
  CreateCivicPanelReachListInput,
} from '@goodparty_org/contracts'
import type { Race } from 'app/onboarding/[slug]/[step]/components/ballotOffices/types'
import type {
  GetMinePersonProfileResponse,
  PersonProfile,
  SetProfileIssuesRequest,
  UpsertPersonProfileRequest,
} from 'app/dashboard/public-profile/shared/types'
import type {
  SynthesizeSpeechRequest,
  SynthesizeSpeechResponse,
  TranscribeSessionRequest,
  TranscribeSessionResponse,
} from 'app/dashboard/briefings/shared/speech-types'
import type { Poll } from 'app/dashboard/polls/shared/poll-types'
import {
  Campaign,
  CampaignDetails,
  CampaignVersions,
  User,
} from 'helpers/types'
import type {
  CampaignStory,
  CampaignStoryRewrite,
  CampaignVoterContacts,
  RaceOpponentThreatTier,
  OrganizationRole,
  SetChatMessageFeedbackRequest,
  InviteBlockReason,
} from '@goodparty_org/contracts'
import type { ContactsStats } from 'app/dashboard/polls/shared/queries'
import type { GetPollIssuesResponse } from 'app/dashboard/polls/shared/serverApiCalls'
import type {
  SegmentResponse,
  Person,
  ListContactsResponse,
  ListDetailContactsResponse,
  GetConstituentIssuesResponse,
  GetIndividualActivitiesResponse,
  GetPersonPriorityAnswersResponse,
  ContactNote,
  ContactNoteInput,
  ContactNoteListResponse,
  ContactStatuses,
  FollowUpStatusResponse,
  CivicPanelStatusResponse,
  LogContactInteractionInput,
  LogContactInteractionResponse,
  SupportStatusRollup,
  UpdateContactStatusInput,
  UpdateFollowUpInput,
  UpdateCivicPanelInput,
} from 'app/dashboard/contacts/crm/shared/contacts-types'
import type { ActivityConditionInput } from 'app/dashboard/contacts/crm/shared/activityConditionOptions'
import type { AnnotationAnchor } from 'app/shared/briefings/types'
import type { Outreach } from 'app/dashboard/outreach/hooks/OutreachContext'
import type {
  ChatConversationListResponse,
  ChatConversationMessagesResponse,
  ChatScope,
  DashboardCardBucket,
  DashboardCardListResponse,
  OnboardingCardsResponse,
  SupportEstimate,
} from 'app/dashboard/chief-of-staff/data/contracts'
import { MeetingBriefingOutput } from './generated/agent-job-contracts'

export interface MeetingsListItemDto {
  meetingDate: string
  meetingTime: string
  meetingTimezone: string
  durationMinutes: number
  meetingName: string
  location: string
  hasBriefing: boolean
  /**
   * Where the row's date and time came from: the office's meeting schedule,
   * or the official, who stated their first meeting in the warm welcome.
   */
  source?: 'schedule' | 'official'
  /**
   * Status of an in-progress "user-uploaded agenda" briefing run for this
   * meeting. `null` when the user has never submitted an agenda. Mirrors
   * gp-api's MeetingsListItemDto.userAgendaStatus.
   */
  userAgendaStatus?: UserAgendaStatus | null
  /**
   * Why gp-api declined to publish the user's agenda run, when
   * userAgendaStatus is 'rejected'. Machine string; null otherwise.
   */
  userAgendaReason?: string | null
}

export type UserAgendaStatus =
  | 'processing'
  | 'failed'
  | 'rejected'
  | 'completed'
  | 'unknown'

// A row of campaign_position with its relations included. `description` is the
// candidate's own wording; `position.name` is the catalog stance it was chosen
// from, and reads as a usable sentence on its own when the candidate wrote
// nothing. `position` is a required relation in the schema and `topIssue` is
// not, but both are typed nullable: this is a wire shape, and a script that
// renders nothing beats one that throws at the door.
export type CampaignIssuePosition = {
  id: number
  description: string | null
  order: number | null
  topIssue: { id: number; name: string } | null
  position: { id: number; name: string } | null
}

/**
 * A Campaign Tracker task row (campaign_tracker_tasks). Mirrors the gp-api
 * CampaignTrackerTask model returned by the /campaigns/tracker-tasks endpoints.
 */
export type CampaignTrackerTask = {
  id: string
  title: string
  description: string
  cta: string | null
  link: string | null
  flowType: string | null
  week: number
  date: string
  completed: boolean
  phase: string | null
  proRequired: boolean | null
  // true for the static launch/pre-launch rows materialized at bootstrap;
  // false for the dynamic tasks + events the CAP run produces. Lets the client
  // tell "still generating" (only static present) from "done".
  isDefaultTask: boolean
  // Set when the candidate put the task off ('later', until snoozedUntil) or
  // set it aside ('notForMe'). Optional only so older fixtures still build;
  // gp-api always sends them.
  skipReason?: TrackerTaskSkipReason | null
  snoozedUntil?: string | null
  // Set when the candidate picked the task's date (reschedule).
  rescheduledAt?: string | null
}

/** Request/response shapes for the user-agenda-upload flow. */
export type UserAgendaSubmitRequest =
  | { source: 'URL'; sourceUrl: string }
  | { source: 'UPLOAD'; uploadId: string }

export interface UserAgendaSubmitResponse {
  runId: string
  status: 'processing'
}

export interface UserAgendaPresignRequest {
  contentType: 'application/pdf'
  byteSize: number
}

export interface UserAgendaPresignResponse {
  uploadId: string
  uploadKey: string
  uploadUrl: string
  expiresAt: string
}

export interface MeetingsListResponseDto {
  scheduleKnown: boolean
  meetings: MeetingsListItemDto[]
}

/**
 * gp-api emits this shape (not part of the agent artifact) when no
 * MeetingBriefing row exists for the requested date. Distinguished from a
 * `MeetingBriefingPlaceholder` artifact by the top-level `status` field.
 */
export interface MeetingBriefingAwaitingDto {
  status: 'awaiting_agenda'
  meetingDate: string
  meetingName: string
  meetingTime: string
  meetingTimezone: string
  location: string
  durationMinutes: number
}

// Mirrors `OpponentSchema` in gp-api
// (`src/campaignStrategy/schemas/strategicLandscape.schema.ts`). Who is
// running: name, party, incumbency. No narrative profiling.
export interface StrategicLandscapeOpponent {
  fullName: string
  partyAffiliation: string
  incumbent: boolean | null
}

export interface StrategicLandscapeData {
  opportunities: string[]
  challenges: string[]
  opponents: StrategicLandscapeOpponent[]
}

// Discriminated union matching the polling response on gp-api.
export type StrategicLandscapeResponse =
  | { status: 'ready'; data: StrategicLandscapeData }
  | { status: 'generating' }

// Mirrors `CommunityEventSchema` in
// `gp-api/src/campaignStrategy/schemas/communityEvents.schema.ts`.
// `address` is the venue's physical street address and `url` is the
// direct event-page URL. Either can be null when the search data
// didn't surface it.
export interface CommunityEvent {
  title: string
  description: string
  date: string
  address: string | null
  url: string | null
}

export interface CommunityEventsData {
  events: CommunityEvent[]
}

export type CommunityEventsResponse =
  | { status: 'ready'; data: CommunityEventsData }
  | { status: 'generating' }

export type APIEndpoints = {
  'GET /v1/users/me': {
    Request: {}
    Response: User
  }

  // Partial profile update. /sign-up/phone uses it to land the Google
  // signup's phone on the user row before the registration form below
  // submits, so HubSpot's contact carries it from the start.
  'PUT /v1/users/me': {
    Request: Partial<Pick<User, 'firstName' | 'lastName' | 'phone' | 'zip'>>
    Response: User
  }

  // Copies the user's verified Clerk primary email onto the user row. The
  // body is empty on purpose: email only changes through Clerk.
  'POST /v1/users/me/sync-email': {
    Request: {}
    Response: User
  }

  // Submits the HubSpot registration form with the visitor's hubspotutk so
  // the contact gets web/paid original-source attribution instead of the
  // "offline sources" Segment's server-side destination would assign.
  'POST /v1/users/me/crm-registration': {
    Request: { hutk?: string }
    Response: {}
  }

  // Used to refresh the outreach list after payment finalizes a draft
  // (draft-first purchase flow). Server hides pending_payment rows.
  'GET /v1/outreach': {
    Request: {}
    Response: Outreach[]
  }

  // Row detail for the v2 history drawer: the spine row plus `social`
  // (purpose, draft, per-platform assets) when the row is a social campaign.
  // 404 when the row doesn't belong to the requester's campaign.
  'GET /v1/outreach/:id': {
    Request: {}
    Response: OutreachDetail
  }

  // Save an outreach as a DRAFT (milestone 2). JSON, which is what a
  // robocall draft posts — a texting draft carries its image, so it goes
  // multipart through gpApi/outreachDraft.api.ts instead. 409 carries
  // `{ existingId }`: the campaign already holds a draft of that type.
  'POST /v1/outreach/drafts': {
    Request: CreateOutreachDraftRequest
    Response: OutreachDetail
  }

  // Save an existing DRAFT again (a paid flow saves on every step and on
  // Exit): a full replace, guarded on the row still being a draft, so 409
  // once it has become a send and 404 for another campaign's row. A texting
  // draft sends multipart (a new image rides along, or none to keep its own)
  // through gpApi/outreachDraft.api.ts; a robocall draft sends JSON.
  'PUT /v1/outreach/drafts/:id': {
    Request: UpdateOutreachDraftRequest
    Response: OutreachDetail
  }

  // Discard a saved DRAFT (milestone 2): 404 when the row isn't this
  // campaign's, 409 once it is no longer a draft. Never reaches a scheduled
  // or sent campaign — those cancel or archive instead.
  'DELETE /v1/outreach/:id': {
    Request: {}
    Response: undefined
  }

  // Archive/restore for the v2 history drawer footer. Org-scoped (not
  // campaign-scoped) — 404 when the row doesn't belong to the requester's
  // organization. Response reads from the persisted row.
  'PATCH /v1/outreach/:id/archive': {
    Request: OutreachArchiveRequest
    Response: OutreachArchiveResponse
  }

  // Cancel-before-send (SMS): permanent — deletes the Peerly job and issues
  // the automatic Stripe refund (refunded=false on free-texts campaigns).
  // Campaign-scoped; only `pending` (scheduled) rows are cancelable.
  'POST /v1/outreach/:id/cancel': {
    Request: {}
    Response: CancelOutreachResponse
  }

  // The candidate's own edit of a text staff have not approved yet. 404 when
  // the rollout flag is off, 409 once the text is approved, booked or being
  // edited elsewhere.
  'PATCH /v1/outreach/:id/sms/script': {
    Request: CandidateEditSmsScriptRequest
    Response: OutreachDetail
  }

  // Win candidate's test text to up to five numbers. 409 until the vendor
  // job exists; 404 when the flag is off.
  'POST /v1/outreach/:id/sms/test': {
    Request: CandidateSmsTestRequest
    Response: CandidateSmsTestResponse
  }

  // Live Stripe receipt for a paid SMS campaign (success screen + details
  // drawer's "View receipt"). Amount is in DOLLARS. 404 on free-texts rows
  // (no checkout session recorded); 502 when Stripe is unreachable.
  'GET /v1/outreach/:id/receipt': {
    Request: {}
    Response: OutreachReceipt
  }

  // Candidate-facing text results for the details sheet's Statistics card:
  // counts only, reply content never leaves the CRM.
  'GET /v1/outreach/:id/results': {
    Request: {}
    Response: SmsOutreachResults
  }

  // Win sibling of Serve's replies list: the reply text of a sent text, read
  // from the same rows. 404 while `win-sms-preview-edit-results` is off.
  'GET /v1/outreach/:id/replies': {
    Request: {
      limit?: number
      offset?: number
    }
    Response: SmsOutreachReplies
  }

  // Team-accounts assignments (ENG-11048/ENG-11056), org-scoped, manager+ by
  // default (the volunteer-only `assignments/mine` sibling isn't consumed
  // here — see app/volunteer/). The outreach drawer's Assignees section reads
  // and writes these.
  'GET /v1/outreach/:id/assignments': {
    Request: {}
    Response: OutreachAssigneesResponse
  }

  'POST /v1/outreach/:id/assignments': {
    Request: {
      assigneeUserId: number
    }
    Response: OutreachAssignee
  }

  'DELETE /v1/outreach/:id/assignments/:userId': {
    Request: {}
    Response: undefined
  }

  // Synchronous, stateless: one structured LLM call writes the compose-step
  // draft from purpose + tone (candidate name/office come from the session).
  // With currentDraft it polishes that text in place instead (Improve with
  // AI) — the only generated path allowed for the custom purpose.
  // 502 on model failure — the UI shows a retry, never a canned fallback.
  'POST /v1/outreach/social/draft': {
    Request: SocialDraftRequest
    Response: SocialDraftResponse
  }

  // Synchronous, stateless: one structured LLM call adapts the confirmed
  // draft into per-platform assets. Nothing persists until save. 502 when
  // the model returns an incomplete set — retry, never render partial.
  'POST /v1/outreach/social/generate': {
    Request: SocialGenerateRequest
    Response: SocialGenerateResponse
  }

  // SMS sibling of the social draft endpoint: writes/polishes only the
  // message BODY — the flow wraps it in the system-owned identification
  // intro and opt-out footer client-side before submission.
  'POST /v1/outreach/sms/draft': {
    Request: SmsDraftRequest
    Response: SmsDraftResponse
  }

  'POST /v1/outreach/sms/review': {
    Request: SmsReviewRequest
    Response: SmsReviewResult
  }

  // Serve sibling of the SMS draft endpoint above: same shape with the
  // purpose field swapped to the serve vocabulary, org-scoped rather than
  // campaign-scoped, and grounded in a serve voice config. Not yet mounted
  // by any flow — the wiring ticket points SmsFlow's serve surface at this.
  'POST /v1/outreach/serve/sms/draft': {
    Request: ServeSmsDraftRequest
    Response: ServeSmsDraftResponse
  }

  // Draft-first create for a Serve SMS send. Org-scoped: there is no
  // campaign and no Peerly phone list, so the audience is resolved
  // server-side from `voterFileFilterId` and the response carries the
  // recipient count the pay step quotes. The controller is registered by the
  // module-wiring ticket; until then this key types a route that 404s.
  'POST /v1/outreach/serve/sms': {
    Request: ServeSmsCreateRequest
    Response: ServeSmsCreateResponse
  }

  // Win email. The draft save is a full replace: omitted optional fields are
  // cleared.
  'GET /v1/outreach/email/sender': {
    Request: {}
    Response: EmailSender
  }

  'PATCH /v1/outreach/email/sender': {
    Request: EmailSenderUpdate
    Response: EmailSender
  }

  'POST /v1/outreach/email/audience-counts': {
    Request: EmailAudienceCountsRequest
    Response: EmailAudienceCountsResponse
  }

  'POST /v1/outreach/email': {
    Request: EmailDraftSave
    Response: EmailDraft
  }

  'GET /v1/outreach/email/:id': {
    Request: {}
    Response: EmailSend
  }

  'POST /v1/outreach/email/:id/confirm': {
    Request: EmailConfirmRequest
    Response: EmailConfirmResponse
  }

  'POST /v1/outreach/email/:id/cancel': {
    Request: {}
    Response: EmailSend
  }

  'POST /v1/outreach/email/draft': {
    Request: EmailAiDraftRequest
    Response: EmailAiDraftResponse
  }

  'POST /v1/outreach/email/preview': {
    Request: EmailPreviewRequest
    Response: EmailPreviewResponse
  }

  'POST /v1/outreach/email/images/presign': {
    Request: EmailImagePresignRequest
    Response: EmailImagePresignResponse
  }

  'POST /v1/outreach/email/:id/test': {
    Request: {}
    Response: EmailTestSendResponse
  }

  // Public pages behind the links in outreach email (no login). The
  // unsubscribe token rides in the query because it is too long for a path.
  'GET /v1/email/unsubscribe': {
    Request: { t: string }
    Response: EmailUnsubscribeState
  }

  'POST /v1/email/unsubscribe': {
    Request: EmailTokenRequest
    Response: EmailUnsubscribeState
  }

  'POST /v1/email/unsubscribe/undo': {
    Request: EmailTokenRequest
    Response: EmailUnsubscribeState
  }

  'GET /v1/email/forward-confirm/:token': {
    Request: {}
    Response: EmailForwardConfirmState
  }

  'POST /v1/email/forward-confirm': {
    Request: EmailTokenRequest
    Response: EmailForwardConfirmState
  }

  // Serve email: the same routes, scoped to the elected office.
  'POST /v1/outreach/serve/email/audience-counts': {
    Request: EmailAudienceCountsRequest
    Response: EmailAudienceCountsResponse
  }

  'GET /v1/outreach/serve/email/sender': {
    Request: {}
    Response: EmailSender
  }

  'PATCH /v1/outreach/serve/email/sender': {
    Request: EmailSenderUpdate
    Response: EmailSender
  }

  'POST /v1/outreach/serve/email': {
    Request: EmailDraftSave
    Response: EmailDraft
  }

  'GET /v1/outreach/serve/email/:id': {
    Request: {}
    Response: EmailSend
  }

  // An office has no campaign, so its email drafts can't go through
  // DELETE /v1/outreach/:id. Same 404 and 409 rules.
  'DELETE /v1/outreach/serve/email/:id': {
    Request: {}
    Response: undefined
  }

  'POST /v1/outreach/serve/email/:id/confirm': {
    Request: EmailConfirmRequest
    Response: EmailConfirmResponse
  }

  'POST /v1/outreach/serve/email/:id/cancel': {
    Request: {}
    Response: EmailSend
  }

  'POST /v1/outreach/serve/email/draft': {
    Request: EmailAiDraftRequest
    Response: EmailAiDraftResponse
  }

  'POST /v1/outreach/serve/email/preview': {
    Request: EmailPreviewRequest
    Response: EmailPreviewResponse
  }

  'POST /v1/outreach/serve/email/images/presign': {
    Request: EmailImagePresignRequest
    Response: EmailImagePresignResponse
  }

  'POST /v1/outreach/serve/email/:id/test': {
    Request: {}
    Response: EmailTestSendResponse
  }

  // Serve self-serve polls, behind `serve-self-serve-polls`. The draft
  // returns only the question: the greeting and opt-out line are composed by
  // the create. The create writes the pending_payment row the SERVE_TEXT
  // checkout then bills.
  'POST /v1/outreach/serve/poll/draft': {
    Request: ServePollDraftRequest
    Response: ServePollDraftResponse
  }

  'POST /v1/outreach/serve/poll': {
    Request: ServePollCreate
    Response: ServePollCreateResponse
  }

  // Persists the social campaign atomically (spine row + satellite +
  // assets). Response is the created row so the hub updates without a
  // refetch.
  'POST /v1/outreach/social': {
    Request: SocialSaveRequest
    Response: OutreachDetail
  }

  // Serve siblings of the three social endpoints above (ENG-10970): same
  // shapes with the purpose field swapped to ServeSocialPurpose, org-scoped
  // rather than campaign-scoped. Not yet mounted by any flow config — the
  // wiring ticket points SocialFlow's serve surface at these.
  'POST /v1/outreach/serve/social/draft': {
    Request: ServeSocialDraftRequest
    Response: SocialDraftResponse
  }

  'POST /v1/outreach/serve/social/generate': {
    Request: ServeSocialGenerateRequest
    Response: SocialGenerateResponse
  }

  'POST /v1/outreach/serve/social': {
    Request: ServeSocialSaveRequest
    Response: OutreachDetail
  }

  // An official's saved social and phone banking drafts: org-scoped with no
  // campaign, never capped. 404 for a row that isn't this org's Serve draft.
  'POST /v1/outreach/serve/drafts': {
    Request: CreateOutreachDraftRequest
    Response: OutreachDetail
  }

  'PUT /v1/outreach/serve/drafts/:id': {
    Request: UpdateOutreachDraftRequest
    Response: OutreachDetail
  }

  'DELETE /v1/outreach/serve/drafts/:id': {
    Request: {}
    Response: undefined
  }

  // The office's saved civic panel invite, null before one is saved.
  'GET /v1/outreach/serve/drafts/managed-invite': {
    Request: {}
    Response: ManagedInviteDraftResponse
  }

  // Serve's org-scoped list/detail reads (ENG-10970): siblings of
  // `GET /v1/outreach` / `GET /v1/outreach/:id`, scoped by organizationSlug
  // rather than campaignId. Empty array is a valid response (a fresh org has
  // no history) — unlike the campaign-scoped list, this never 404s.
  'GET /v1/outreach/serve': {
    Request: {}
    Response: Outreach[]
  }

  'GET /v1/outreach/serve/:id': {
    Request: {}
    Response: OutreachDetail
  }

  // Serve's org-scoped results reads. Siblings of
  // `GET /v1/outreach/:id/results`, scoped by organizationSlug with
  // campaignId pinned null so an org that holds both a Campaign and an
  // ElectedOffice cannot read its Win results here.
  'GET /v1/outreach/serve/:id/results': {
    Request: {}
    Response: SmsOutreachResults
  }

  // The read-only reply list: first name, content, and the CRM facts the
  // expandable panel shows. Serve-only — reply CONTENT is stored only for
  // sends that came back through the shared ingest, which is the Serve
  // fulfilment path; Win's Peerly sweep records timestamps and never bodies.
  // `total` is every reply on the send, so "Show all {n} responses" can name
  // a number it has not fetched.
  'GET /v1/outreach/serve/:id/replies': {
    Request: {
      limit?: number
      offset?: number
      // Poll results: narrow to one theme, or to the replies no theme took.
      themeId?: string
      nonClustered?: boolean
      filter?: SmsOutreachRepliesFilter
    }
    Response: SmsOutreachReplies
  }

  // Serve poll results (ENG-11288): counts, confidence, themes and the
  // expansions the official has paid for. Confidence is the server's call.
  'GET /v1/outreach/serve/:id/poll-results': {
    Request: {}
    Response: PollResults
  }

  // The session user's own favourite and read marks on one reply.
  'PUT /v1/outreach/serve/:id/replies/:replyId/flags': {
    Request: ReplyFlagUpdate
    Response: ReplyFlag
  }

  // Gather more feedback (ENG-11287): writes a pending_payment expansion the
  // checkout then pays for by `expansionId`.
  'POST /v1/outreach/serve/poll/:id/expansions': {
    Request: ServePollExpansionCreate
    Response: ServePollExpansionCreateResponse
  }

  // Team-accounts (ENG-11048/ENG-11053): the caller's own assignment rows
  // across every org they're assigned in (org-scoped via the header), each
  // hydrated with the phoneBanking/doorKnocking channel-pointer + progress
  // block for the two native channels only — every other outreachType
  // carries neither. Manager+ callers can hit this too, not volunteer-only.
  'GET /v1/outreach/assignments/mine': {
    Request: {}
    Response: MyAssignmentsResponse
  }

  // Stateless script draft/improve for the phone-banking create flow —
  // mirrors the social draft endpoint (purpose + tone; currentDraft polishes
  // in place instead of writing fresh). 502 on model failure.
  'POST /v1/outreach/phone-banking/draft': {
    Request: PhoneBankingScriptDraftRequest
    Response: PhoneBankingScriptDraftResponse
  }

  // Serve sibling of the phone-banking draft endpoint above (ENG-10970): same
  // shape with the purpose field swapped to ServePhoneBankingPurpose. Not yet
  // mounted by any flow config — the wiring ticket points PhoneBankingFlow's
  // serve surface at this.
  'POST /v1/outreach/serve/phone-banking/draft': {
    Request: ServePhoneBankingScriptDraftRequest
    Response: PhoneBankingScriptDraftResponse
  }

  // Stateless talking-points draft/improve for the door-knocking create flow.
  // Two things differ from the phone-banking pair above. There is no `tone`:
  // the output is notes a canvasser paraphrases, not prose with a voice to
  // pick. And the audience travels inline as `filters` rather than by id,
  // because the wizard files its VoterFileFilter row inside the create
  // mutation — at draft time a hand-cut audience has no id yet. That half is
  // typed the way `POST /v1/door-knocking/address-preview` types the same
  // unsaved-draft grammar, since the schema lives in gp-api; the response is
  // a contracts schema. 502 on model failure.
  //
  // `communityInputQuestion` rides both this and the Serve sibling below, for
  // the one purpose that asks a question (Win's "Hear from voters", Serve's
  // community input). The question is what the effort exists to ask, so the
  // talking points are written to put it to the resident rather than a
  // generic what-matters-to-you question. Sent rather than read server-side because
  // the turf does not exist at draft time; refused on any other purpose.
  'POST /v1/outreach/door-knocking/draft': {
    Request: {
      purpose: DoorKnockingTalkingPointsPurpose
      filters: Record<string, unknown>
      currentDraft?: string
      previousDraft?: string
      instructions?: string
      communityInputQuestion?: string
      event?: OutreachEventDetails
    }
    Response: DoorKnockingTalkingPointsDraftResponse
  }

  'POST /v1/outreach/serve/door-knocking/draft': {
    Request: {
      purpose: ServeDoorKnockingTalkingPointsPurpose
      filters: Record<string, unknown>
      currentDraft?: string
      previousDraft?: string
      instructions?: string
      communityInputQuestion?: string
      event?: OutreachEventDetails
    }
    Response: DoorKnockingTalkingPointsDraftResponse
  }

  // Robocall AI script draft — stateless, same shape as social/phone-banking
  // (purpose + tone; currentDraft polishes in place). Pro-gated. 502 on model
  // failure.
  'POST /v1/outreach/robocall/draft': {
    Request: RobocallScriptDraftRequest
    Response: RobocallScriptDraftResponse
  }

  // Presigned S3 POST for the recorded robocall audio. The browser submits the
  // returned form fields + file to `url`, then holds `key` for the send.
  'POST /v1/outreach/robocall/audio/presign': {
    Request: RobocallAudioPresignRequest
    Response: RobocallAudioPresignResponse
  }

  // Rents a fresh CallHub caller-ID number for this robocall. The candidate
  // reads the returned number aloud as the callback number, so it's rented
  // before the disclosure draft. Pro-gated. Empty request body.
  'POST /v1/outreach/robocall/number': {
    Request: Record<string, never>
    Response: RobocallNumberResponse
  }

  // Fail-closed compliance gate for the recorded audio: transcribes the clip
  // and verifies the candidate self-ID, organization, and callback number are
  // spoken. Returns the verdict (passed + per-check + issues). Pro-gated; 502
  // on a transcription/LLM failure.
  'POST /v1/outreach/robocall/compliance': {
    Request: RobocallComplianceRequest
    Response: RobocallComplianceVerdict
  }

  // Draft-first create: persists the pending_payment robocall draft and returns
  // its outreachId plus the server-derived estimate (billable landline count +
  // amount) the pay step displays. Idempotent on audioKey. Pro-gated.
  'POST /v1/outreach/robocall': {
    Request: RobocallDraftCreateRequest
    Response: RobocallDraftCreateResponse
  }

  'POST /v1/outreach/holds/card-intent': {
    Request: Record<string, never>
    Response: PaymentHoldCardIntentResponse
  }

  'POST /v1/outreach/holds/:outreachId/card': {
    Request: PaymentHoldCardRequest
    Response: PaymentHoldCardResponse
  }

  'POST /v1/outreach/serve/holds/card-intent': {
    Request: Record<string, never>
    Response: PaymentHoldCardIntentResponse
  }

  'POST /v1/outreach/serve/holds/:outreachId/card': {
    Request: PaymentHoldCardRequest
    Response: PaymentHoldCardResponse
  }

  // Vaults the card off-session: returns a Stripe SetupIntent clientSecret the
  // pay step mounts a Payment Element against, plus the Stripe customerId.
  // Pro-gated. Empty request body.
  'POST /v1/outreach/robocall/save-card-intent': {
    Request: Record<string, never>
    Response: RobocallSaveCardIntentResponse
  }

  // Places the manual-capture authorization hold on the vaulted card for the
  // server-re-derived estimate. Returns authorized | deferred | hold_failed |
  // noop with the settle state and (when authorized) the frozen amount.
  'POST /v1/outreach/robocall/:outreachId/authorize': {
    Request: RobocallAuthorizeRequest
    Response: RobocallAuthorizeResponse
  }

  // Remembers a reward promotion code on the pending robocall draft and returns
  // the server-priced discount + what is left to authorize. The code is only
  // consumed when the hold places (authorize), never here.
  'POST /v1/outreach/robocall/:outreachId/promo': {
    Request: RobocallPromoApplyRequest
    Response: RobocallPromoStateResponse
  }

  'POST /v1/outreach/robocall/:outreachId/return-to-draft': {
    Request: {}
    Response: RobocallReturnToDraftResponse
  }

  'DELETE /v1/outreach/robocall/:outreachId/promo': {
    Request: {}
    Response: RobocallPromoStateResponse
  }

  // Freezes the chosen script, sheet count, and audience (exactly one of
  // voterFileFilterId or filters+filterName) into a phone-banking list.
  // Pro-gated; 400 when the resolved audience is empty.
  'POST /v1/phone-banking/lists': {
    Request: PhoneBankingCreate
    Response: PhoneBankingCreateResponse
  }

  // Serve sibling of the phone-banking create endpoint above (ENG-10970):
  // same shape with the purpose field swapped to ServePhoneBankingPurpose,
  // org-scoped rather than campaign-scoped. Not yet mounted by any flow
  // config — the wiring ticket points PhoneBankingFlow's serve surface at
  // this.
  'POST /v1/phone-banking/serve/lists': {
    Request: ServePhoneBankingCreate
    Response: PhoneBankingCreateResponse
  }

  // Server-side flag resolution: gp-api evaluates Amplitude Experiment for the
  // current user and returns the full variant map, so the browser never has to
  // reach Amplitude (which ad blockers / some networks block) to render gated
  // surfaces. Consumed in PageWrapper to seed FeatureFlagsProvider.
  'GET /v1/experiment/variants': {
    Request: {}
    Response: ExperimentVariantsResponse
  }

  'GET /v1/organizations': {
    Request: {}
    Response: {
      organizations: Organization[]
    }
  }

  // The public resident sign-up lookup. `office` is null for any office that
  // is not open to sign-up, which the page renders as its not-found state.
  'GET /v1/resident-join': {
    Request: ResidentJoinRequest
    Response: ResidentJoinLookupResponse
  }

  // Idempotent and additive: a caller who is already an owner, manager or
  // volunteer gets that role back and no row is touched; only a caller with no
  // membership gets a new `resident` one.
  'POST /v1/resident-join': {
    Request: ResidentJoinRequest
    Response: ResidentJoinResponse
  }

  // The resident's own onboarding answers, on the office they hold a `resident`
  // row for. `profile` is null until the address step is saved at all; a null
  // consent inside it means THIS office has no agreement yet, which is what
  // tells the webapp that step is still owed.
  'GET /v1/resident-join/profile': {
    Request: ResidentJoinRequest
    Response: ResidentProfileLookupResponse
  }

  // Upsert of the one profile row: a revisit (a corrected address) replaces it
  // rather than adding a second. The consent is stamped on this office's
  // membership, and `consentAcceptedAt` is set by gp-api, so it is not part of
  // the request.
  'PUT /v1/resident-join/profile': {
    Request: ResidentProfileWriteRequest
    Response: ResidentProfileUpsertResponse
  }

  // The match step behind the address. No `decision` runs the match;
  // `confirm`/`reject` answer the candidate shown. Nothing is written today:
  // the confirm that would record an identity is disabled until a second
  // channel can corroborate it. `unavailable` is the retryable answer when the
  // voter file could not be read.
  'POST /v1/resident-join/match': {
    Request: ResidentMatchRequest
    Response: ResidentMatchResponse
  }

  'GET /v1/organizations/:slug': {
    Request: {}
    Response: Organization
  }

  // Idempotent: a double-accept (revisit, double-click) reads back the
  // membership the first accept created rather than erroring. gp-api reads
  // the invite payload from the signed-in user's own Clerk publicMetadata —
  // no body — and 404s when there's no pending invite left to accept.
  'POST /v1/organizations/team/invites/accept': {
    Request: {}
    Response: AcceptInviteResponse
  }

  // The signed-in user's own pending invite, resolved server-side: the Clerk
  // publicMetadata copy first, then gp-api's pending-invitation fallback by
  // verified email (ENG-11027) — so it finds the invite even for an invitee
  // who signed up organically instead of through the ticket. Ungated and
  // session-only, like accept.
  'GET /v1/organizations/team/invites/mine': {
    Request: {}
    Response: MyPendingInviteResponse
  }

  'PATCH /v1/organizations/:slug': {
    Request: {
      ballotReadyPositionId?: string | null | undefined
      overrideDistrictId?: string | null | undefined
      customPositionName?: string | null | undefined
    }
    Response: Organization
  }

  // Team accounts. Mirrors gp-api's TeamController
  // (packages/gp-api/src/organizations/team.controller.ts) and the
  // @goodparty_org/contracts Team schemas, but createdAt is typed as string
  // (see TeamMember/PendingInvite below) — same ISO-over-JSON convention as
  // SelfResearchRecord.
  'GET /v1/organizations/team': {
    Request: {}
    Response: TeamResponse
  }

  // Per-current-member outreach counts (ENG-11076/ENG-11080), joined to
  // GET /v1/organizations/team client-side by userId. Same ISO-over-JSON
  // convention as TeamResponse above — lastActivityAt is typed as string,
  // not Date (see TeamStatsResponse below).
  'GET /v1/organizations/team/stats': {
    Request: {}
    Response: TeamStatsResponse
  }

  // The only route that can create a membership row. outreachId is
  // optional: the outreach drawer's list-scoped volunteer invite
  // (ENG-11049) still sends one, but a general volunteer invite from the
  // team page's drawer (ENG-11058) legally omits it; a campaignAdmin invite
  // must never carry one — gp-api's Zod refine enforces that direction.
  // phone (ENG-11058) is optional on either role and only ever backfills a
  // blank profile field.
  'POST /v1/organizations/team/invites': {
    Request: {
      email: string
      name: string
      role: 'campaignAdmin' | 'volunteer'
      outreachId?: number
      phone?: string
    }
    Response: InviteMemberResponse
  }

  'DELETE /v1/organizations/team/invites/:id': {
    Request: {}
    Response: undefined
  }

  // Owner-only server-side (OwnerOnly guard); a manager's call 403s. Moves an
  // existing member between Campaign Manager and Volunteer (ENG-11049) — a
  // role change never creates or touches an OutreachAssignment.
  'PATCH /v1/organizations/team/members/:userId': {
    Request: {
      role: 'campaignAdmin' | 'volunteer'
    }
    Response: TeamMember
  }

  // Owner-only server-side. Also rejects (400) when userId is the owner —
  // ownership transfer isn't a thing this route does.
  'DELETE /v1/organizations/team/members/:userId': {
    Request: {}
    Response: undefined
  }

  // Self-removal (ENG-11137): any member — volunteer included — can leave
  // the active org; the owner is rejected (400, ownership transfer is the
  // only way an owner leaves). Same cascade as the owner-driven delete:
  // membership and outreach assignments go together.
  'DELETE /v1/organizations/team/members/me': {
    Request: {}
    Response: undefined
  }

  // Mirrors gp-api's GET /v1/eligibility (EligibilitySchema in
  // @goodparty_org/contracts). Drives the org switcher's "run for" actions.
  'GET /v1/eligibility': {
    Request: {}
    Response: Eligibility
  }

  'GET /v1/campaigns/mine': {
    Request: {}
    Response: Campaign
  }

  // The write path behind the switcher's "run for" actions; gp-api re-checks
  // eligibility server-side. Mirrors createFollowOnCampaignBodySchema and the
  // persisted-campaign response in gp-api's campaigns.controller.
  'POST /v1/campaigns/follow-on': {
    Request: {
      intent: 'same-office' | 'new-office'
      fromOrganizationSlug?: string | null | undefined
      details?: CampaignDetails
      data?: Record<string, unknown>
      ballotReadyPositionId?: string | null | undefined
      customPositionName?: string | null | undefined
    }
    Response: Campaign
  }

  'GET /v1/campaigns/mine/status': {
    Request: {}
    Response: {
      status: string | false
      slug?: string
      step?: number
    }
  }

  'GET /v1/campaigns/mine/plan-version': {
    Request: {}
    Response: CampaignVersions
  }

  'GET /v1/campaigns/mine/voter-contacts': {
    Request: {}
    Response: CampaignVoterContacts
  }

  'GET /v1/campaigns/mine/story': {
    Request: {}
    Response: CampaignStory
  }

  // Partial upsert of the story. Only `background` lives on the story now (the
  // `why` and issues moved to the website, shared with Pro-upgrade); the
  // server's Zod schema rejects an empty body with 400, so `background` is
  // required here.
  'PUT /v1/campaigns/mine/story': {
    Request: { background: string }
    Response: CampaignStory
  }

  // AI-suggested rewrite of a Campaign Story prompt or a website issue's "Policy
  // focus". The server pairs the submitted text with the candidate's name and a
  // section-specific prompt; `text` must be non-empty (the Zod schema rejects
  // blank input with 400).
  'POST /v1/campaigns/mine/story/rewrite': {
    // `why` (now the website bio) and `background` are the story prompts;
    // `issue` rewrites a Policy focus (website issue description). `why` is no
    // longer a CampaignStory key, so the set is listed explicitly. The server's
    // Zod enum is the runtime mirror.
    Request: {
      field: 'why' | 'background' | 'issue'
      text: string
      // Optional context for an `issue` rewrite: the policy title.
      title?: string
    }
    Response: CampaignStoryRewrite
  }

  // The pro-upgrade filing-instructions screen reads this fresh so it renders
  // the same content the "email this to me" body composes (one server source —
  // page and email can't drift). `filingWindow` is preformatted server-side.
  'GET /v1/campaigns/mine/filing-instructions': {
    Request: {}
    Response: {
      filingWindow: string
      filingFee: number | null
      filingRequirementsText: string | null
      filingOfficeAddress: string | null
      filingPhoneNumber: string | null
      paperworkInstructions: string | null
    }
  }

  // Emails the caller their own race's filing instructions (window, fee,
  // requirements, office contact). No body: gp-api scopes the send to the
  // authenticated user's campaign + email via @UseCampaign()/@ReqUser().
  'POST /v1/campaigns/mine/filing-instructions/email': {
    Request: {}
    Response: {
      success: boolean
    }
  }

  // The EIN step's "Email me these steps": the six IRS how-to steps, sent
  // to the authenticated user's own email. No body, same scoping as above.
  'POST /v1/campaigns/mine/ein-instructions/email': {
    Request: {}
    Response: {
      success: boolean
    }
  }

  // Accepts a multipart PDF upload and stores it as a public share link.
  // The file part is sent as FormData — pass `{}` as the typed payload and
  // supply `{ body: formData }` via the overrides argument of clientRequest.
  'POST /v1/campaigns/mine/plan-pdf-share': {
    Request: {}
    Response: { url: string }
  }

  'POST /v1/campaigns/tcr-compliance/:tcrComplianceId/submit-cv-pin': {
    Request: {
      pin: string
    }
    Response: void
  }

  // Polling endpoint. 200 → ready, 202 → still generating (poll again ~3s).
  // First-time generation runs three Gemini pipelines in parallel; on cache
  // hit subsequent calls return 200 immediately. Mirrors
  // `StrategicLandscapeResponseSchema` on gp-api.
  'POST /v1/campaignStrategy/mine/strategic-landscape': {
    Request: {}
    Response: StrategicLandscapeResponse
  }

  // Section 7 community events (legacy / story-off plan only). Polling
  // endpoint — same shape as strategic-landscape. 200 → ready (events array up
  // to length 3), 202 → generating (poll again ~3s). Mirrors
  // `CommunityEventsResponseSchema` in
  // `gp-api/src/campaignStrategy/schemas/communityEvents.schema.ts`. Story-on
  // campaigns get events from the campaign tracker (CAP) instead.
  'POST /v1/campaignStrategy/mine/community-events': {
    Request: {}
    Response: CommunityEventsResponse
  }

  // Cheap existence probe used to gate the dashboard's Campaign Plan tab.
  // Mirrors `StrategyExistsResponseSchema` in
  // `gp-api/src/campaignStrategy/schemas/strategyExists.schema.ts`.
  'GET /v1/campaignStrategy/mine/exists': {
    Request: {}
    Response: { exists: boolean }
  }

  // The candidate's own issue stances (campaign_position), ordered by `order`
  // with topIssue and position included — CampaignPositionsController's @Get(),
  // behind CampaignOwnerOrAdminGuard. The legacy issues editor reaches this
  // through clientFetch; typed here for the door script.
  'GET /v1/campaigns/:id/positions': {
    Request: { id: string }
    Response: CampaignIssuePosition[]
  }

  // Campaign Tracker tasks (campaign_tracker_tasks). The new tracker reads and
  // completes these; mirrors /campaigns/tracker-tasks in gp-api.
  'GET /v1/campaigns/tracker-tasks': {
    Request: {}
    Response: CampaignTrackerTask[]
  }

  'PUT /v1/campaigns/tracker-tasks/complete/:id': {
    Request: { id: string; type?: string; quantity?: number }
    Response: CampaignTrackerTask
  }

  'DELETE /v1/campaigns/tracker-tasks/complete/:id': {
    Request: { id: string }
    Response: CampaignTrackerTask
  }

  'PUT /v1/campaigns/tracker-tasks/skip/:id': {
    Request: { id: string; reason: TrackerTaskSkipReason }
    Response: CampaignTrackerTask
  }

  'DELETE /v1/campaigns/tracker-tasks/skip/:id': {
    Request: { id: string }
    Response: CampaignTrackerTask
  }

  // Moves a task to a day the candidate picks (YYYY-MM-DD). gp-api refuses
  // tasks dated by the election, done tasks, past days, sends under 48 hours
  // out and days after Election Day.
  'PUT /v1/campaigns/tracker-tasks/reschedule/:id': {
    Request: {
      id: string
      date: string
      source?: 'campaign_plan' | 'campaign_manager'
    }
    Response: CampaignTrackerTask
  }

  // Manual generation override, non-prod only (gp-api 404s it in prod). Fire to
  // dispatch a tracker run for the current campaign on demand.
  'POST /v1/campaigns/tracker-tasks/generate': {
    Request: {}
    Response: void
  }

  'GET /v1/elected-office/current': {
    Request: {}
    Response: ElectedOffice
  }

  'GET /v1/elected-office/mine': {
    Request: {}
    Response: MyElectedOffice[]
  }

  'POST /v1/elected-office': {
    Request: ElectedOfficeInput
    Response: ElectedOffice
  }

  'PUT /v1/elected-office/:id': {
    Request: ElectedOfficeInput
    Response: ElectedOffice
  }

  'POST /v1/meetings/briefings/dispatch': {
    Request: {
      electedOfficeId: string
      kind: 'schedule' | 'briefing'
    }
    Response: { dispatched: true; kind: 'schedule' | 'briefing' }
  }

  'GET /v1/elected-office/support-estimate': {
    Request: {}
    // Null until the data team's ETL populates the office's support row.
    Response: SupportEstimate | null
  }

  'GET /v1/dashboard/cards': {
    Request: { bucket: DashboardCardBucket }
    Response: DashboardCardListResponse
  }

  'PUT /v1/dashboard/cards/:id/dismiss': {
    Request: {}
    Response: void
  }

  'PUT /v1/dashboard/cards/:id/complete': {
    Request: {}
    Response: void
  }

  'PUT /v1/dashboard/cards/:id/snooze': {
    Request: {}
    Response: void
  }

  'PUT /v1/dashboard/cards/:id/restore': {
    Request: {}
    Response: void
  }

  'GET /v1/dashboard/onboarding-cards': {
    Request: {}
    Response: OnboardingCardsResponse
  }

  'PUT /v1/dashboard/onboarding-cards/:key/skip': {
    Request: {}
    Response: void
  }

  'PUT /v1/dashboard/onboarding-cards/:key/complete': {
    Request: {}
    Response: void
  }

  'POST /v1/chats': {
    Request: { scope: ChatScope; anchor?: ChatAnchor }
    Response: { conversationId: string; created: boolean }
  }

  'GET /v1/chats': {
    Request: { scope: ChatScope }
    Response: ChatConversationListResponse
  }

  'GET /v1/chats/:id': {
    Request: { scope: ChatScope }
    Response: ChatConversationMessagesResponse
  }

  'DELETE /v1/chats/:id': {
    Request: { scope: ChatScope }
    Response: void
  }

  // `scope` rides in the query string, not this body — see the override in
  // agent-chat/chatClient.ts. The response is spelled out structurally rather
  // than importing the contract's `ChatMessageFeedback`: that type is a
  // zCoerceDate-bearing z.infer, and adding it here pushed APIEndpoints past a
  // TS inference ceiling, silently degrading narrowing in every api.mock()
  // handler in the app. Dates are strings on the wire regardless.
  'PUT /v1/chats/:id/messages/:messageId/feedback': {
    Request: SetChatMessageFeedbackRequest
    Response: {
      id: string
      conversationId: string
      messageId: string
      feedback: 'positive' | 'negative'
      comment: string | null
      createdAt: string
      updatedAt: string
    }
  }

  'DELETE /v1/chats/:id/messages/:messageId/feedback': {
    Request: { scope: ChatScope }
    Response: void
  }

  'POST /v1/chats/:conversationId/attachments/presign': {
    Request: {
      conversationId: string
      fileName: string
      mimeType: string
      sizeBytes: number
    }
    Response: {
      attachmentId: string
      uploadUrl: string
      uploadFields: Record<string, string>
      storageKey: string
    }
  }

  'POST /v1/chats/:conversationId/attachments': {
    Request: { conversationId: string; storageKey: string }
    Response: {
      id: string
      source: 'upload' | 'link'
      sourceUrl: string | null
      fileName: string
      mimeType: string
      sizeBytes: number
      pageCount: number | null
      status: 'pending' | 'processing' | 'ready' | 'failed'
      failureReason: string | null
      createdAt: string
    }
  }

  'POST /v1/chats/:conversationId/attachments/link': {
    Request: { conversationId: string; url: string }
    Response:
      | {
          ok: true
          attachment: {
            id: string
            source: 'upload' | 'link'
            sourceUrl: string | null
            fileName: string
            mimeType: string
            sizeBytes: number
            pageCount: number | null
            status: 'pending' | 'processing' | 'ready' | 'failed'
            failureReason: string | null
            createdAt: string
          }
        }
      | {
          ok: false
          error:
            | 'unreachable'
            | 'blocked_url'
            | 'unsupported_content_type'
            | 'too_large'
            | 'timeout'
            | 'attachment_limit_reached'
        }
  }

  'GET /v1/chats/:conversationId/attachments': {
    Request: { conversationId: string }
    Response: {
      attachments: Array<{
        id: string
        source: 'upload' | 'link'
        sourceUrl: string | null
        fileName: string
        mimeType: string
        sizeBytes: number
        pageCount: number | null
        status: 'pending' | 'processing' | 'ready' | 'failed'
        failureReason: string | null
        createdAt: string
      }>
    }
  }

  'DELETE /v1/chats/:conversationId/attachments/:attachmentId': {
    Request: { conversationId: string; attachmentId: string }
    Response: void
  }

  'GET /v1/chats/:conversationId/attachments/:attachmentId/download': {
    Request: { conversationId: string; attachmentId: string }
    Response: { url: string; expiresAt: string }
  }

  'GET /v1/ordinances': {
    Request: {}
    Response: OrdinanceListResponse
  }

  'POST /v1/ordinances': {
    Request: CreateOrdinanceRequest
    Response: Ordinance
  }

  'GET /v1/priorities': {
    Request: {}
    Response: Priority[]
  }

  'POST /v1/priorities': {
    Request: CreatePriorityInput
    Response: Priority
  }

  'GET /v1/priorities/onboarding': {
    Request: {}
    Response: OnboardingPriorityOptions
  }

  'PUT /v1/priorities/onboarding': {
    Request: SetOnboardingPrioritiesInput
    Response: void
  }

  // The warm welcome's Priorities step: the cards to pick one focus from,
  // and the pick.
  'GET /v1/priorities/onboarding/focus': {
    Request: {}
    Response: OnboardingFocus
  }

  'PUT /v1/priorities/onboarding/focus': {
    Request: SetOnboardingFocusInput
    Response: SetOnboardingFocusResult
  }

  // Resident comments for the warm welcome's map: at most six, empty when
  // the district has none.
  'GET /v1/resident-voices': {
    Request: {}
    Response: ResidentVoicesResponse
  }

  'GET /v1/priorities/:id': {
    Request: {}
    Response: Priority
  }

  'PUT /v1/priorities/:id': {
    Request: UpdatePriorityInput
    Response: Priority
  }

  'DELETE /v1/priorities/:id': {
    Request: {}
    Response: void
  }

  'GET /v1/priorities/:id/status': {
    Request: {}
    Response: {
      status: PriorityStatus
      currentStep: string | null
      nextAction: string | null
    }
  }

  'GET /v1/priorities/:id/results': {
    Request: {}
    Response: PriorityResults
  }

  // Words only, no person details. 404 with serve-citizen-panels off.
  'GET /v1/priorities/:id/results/themes/:themeId/comments': {
    Request: {}
    Response: PriorityThemeComments
  }

  // 404 with serve-citizen-panels off.
  'GET /v1/priorities/:id/read-status': {
    Request: {}
    Response: PriorityReadStatus
  }

  // A proposal key names the outreach a chat card WOULD create. A 404 is the
  // normal "not sent yet" answer.
  'GET /v1/outreach/by-proposal-key/:proposalKey': {
    Request: {}
    Response: OutreachDetail
  }

  // The text a chat card saved and has not paid for yet. A 404 is the normal
  // "nothing saved" answer.
  'GET /v1/outreach/by-proposal-key/:proposalKey/draft': {
    Request: {}
    Response: OutreachDetail
  }

  'GET /v1/ordinances/:slug': {
    Request: {}
    Response: Ordinance
  }

  // Ordinance draft annotations. Only bug_report is supported here (the draft's
  // "Flag a bug" affordance); the passage rides in payload.excerpt because the
  // draft body is editable and a positional anchor would go stale.
  'GET /v1/ordinances/:slug/annotations': {
    Request: { slug: string }
    Response: { annotations: ApiAnnotation[] }
  }
  'POST /v1/ordinances/:slug/annotations': {
    Request: ApiCreateAnnotationInput & { slug: string }
    Response: ApiAnnotation
  }

  'PATCH /v1/ordinances/:slug': {
    Request: UpdateOrdinanceRequest
    Response: Ordinance
  }

  'DELETE /v1/ordinances/:slug': {
    Request: {}
    Response: void
  }

  'POST /v1/ordinances/:slug/clarify-answers': {
    Request: SaveOrdinanceClarifyAnswerRequest
    Response: Ordinance
  }

  'POST /v1/ordinances/:slug/quality-report': {
    Request: {}
    Response: OrdinanceQualityRun
  }

  'GET /v1/ordinances/:slug/quality-report': {
    Request: {}
    Response: OrdinanceQualityRun
  }

  'POST /v1/ordinances/:slug/quality-loop': {
    Request: {}
    Response: Ordinance
  }

  'DELETE /v1/ordinances/:slug/quality-loop': {
    Request: {}
    Response: Ordinance
  }

  'GET /v1/ordinances/:slug/quality-iterations': {
    Request: {}
    Response: OrdinanceQualityIterationsResponse
  }

  'GET /v1/contacts/stats': {
    Request: {}
    Response: ContactsStats
  }

  'GET /v1/onboarding/contacts/stats': {
    Request: {
      ballotReadyPositionId?: string
      districtId?: string
    }
    Response: ContactsStats
  }

  'GET /v1/onboarding/local-news': {
    Request: {
      city?: string
      state: string
      office: string
    }
    Response:
      | { status: 'pending' }
      | {
          status: 'ready'
          outlets: Array<{
            name: string
            type: 'TV' | 'print' | 'radio'
            description: string
            email?: string | null
            phone?: string | null
            address?: string | null
          }>
        }
  }

  'GET /v1/onboarding/voter-issues': {
    Request: {}
    Response: {
      issues: Array<{
        label: string
        score: number
        priority: 'high' | 'medium' | 'low'
      }>
    }
  }

  'POST /v1/polls/initial-poll': {
    Request: {
      message: string
      swornInDate: string
      imageUrl: string | null | undefined
      scheduledDate: string | null | undefined
    }
    Response: Poll
  }

  'GET /v1/polls/:pollId': {
    Request: {}
    Response: Poll
  }

  'GET /v1/polls': {
    Request: {}
    Response: {
      results: Poll[]
      pagination: { nextCursor: string | undefined }
    }
  }

  'GET /v1/polls/:pollId/top-issues': {
    Request: {}
    Response: GetPollIssuesResponse
  }

  'GET /v1/organizations/admin/list': {
    Request: { slug?: string; email?: string }
    Response: { organizations: AdminOrganization[] }
  }

  'GET /v1/admin/users/search': {
    Request: { email: string }
    Response: { id: number; email: string; name: string | null }[]
  }

  'POST /v1/admin/users/impersonate/:userId': {
    Request: { actorEmail?: string }
    Response: { token: string }
  }

  // `geoPoly` narrows the saved list by a drawn boundary. Null clears one; on
  // the PUT, omitting it keeps whatever the row already holds, like every
  // other key of this partial update. `geoPolyLabels` names and colours each
  // part, aligned by index, and is only read beside `geoPoly`.
  // `unreachedAreaOfPriorityId` has gp-api draw the boundary instead: the
  // parts of the district that priority's answers have barely reached.
  'POST /v1/voters/voter-file/filter': {
    Request: {
      name?: string
      activityConditions?: ActivityConditionInput[]
      supportStatus?: SupportStatusRollup[]
      contactUploadIds?: string[]
      geoPoly?: GeoJsonShape | null
      geoPolyLabels?: GeoShapeLabels | null
      unreachedAreaOfPriorityId?: string
    } & Record<string, unknown>
    Response: SegmentResponse
  }
  'PUT /v1/voters/voter-file/filter/:id': {
    Request: {
      name?: string
      activityConditions?: ActivityConditionInput[]
      supportStatus?: SupportStatusRollup[]
      contactUploadIds?: string[]
      geoPoly?: GeoJsonShape | null
      geoPolyLabels?: GeoShapeLabels | null
    } & Record<string, unknown>
    Response: SegmentResponse
  }
  // The list a chat card created, by the key the card derives. 404 means
  // the card has not been pressed yet.
  'GET /v1/voters/voter-file/filter/by-proposal-key/:proposalKey': {
    Request: { proposalKey: string }
    Response: SegmentResponse
  }
  'GET /v1/voters/voter-file/filters': {
    Request: {}
    Response: SegmentResponse[]
  }
  'GET /v1/campaigns/mine/recommended-lists': {
    // No channel = the global universes the voter data page lists (every
    // intent, no contactability cut). A variant asks for that one universe
    // regardless of intent, for a flow entered from that page.
    Request: {
      channel?: RecommendedListChannel
      intent?: RecommendedListIntent
      variant?: RecommendedListVariant
    }
    Response: RecommendedListsResponse
  }
  // Whether the campaign gets the free election-eve robocall right now, and
  // the size of its offer list. The first call for an eligible campaign
  // assigns its precincts.
  'GET /v1/campaigns/mine/robocall-offer': {
    Request: {}
    Response: RobocallFreeOfferResponse
  }
  'DELETE /v1/voters/voter-file/filter/:id': {
    Request: {}
    Response: {}
  }

  'GET /v1/contacts': {
    Request: {
      page?: number
      resultsPerPage?: number
      segment?: string
      search?: string
    }
    Response: ListContactsResponse
  }
  'PATCH /v1/contacts/:personId/status': {
    Request: UpdateContactStatusInput
    Response: ContactStatuses
  }
  'PATCH /v1/contacts/:personId/follow-up': {
    Request: UpdateFollowUpInput
    Response: FollowUpStatusResponse
  }
  'PATCH /v1/contacts/:personId/civic-panel': {
    Request: UpdateCivicPanelInput
    Response: CivicPanelStatusResponse
  }
  // Serve's civic panel as a whole. 404s with serve-citizen-panels off and
  // 400s for a Win org.
  'GET /v1/contacts/civic-panel': {
    Request: {}
    Response: CivicPanelSummary
  }
  // The panel GoodParty builds for the office. GET is { panel: null } before
  // the official approves; POST approves the invite in their name.
  'GET /v1/contacts/civic-panel/managed': {
    Request: {}
    Response: ManagedCivicPanelResponse
  }
  'POST /v1/contacts/civic-panel/managed': {
    Request: ApproveManagedCivicPanelInput
    Response: ManagedCivicPanelResponse
  }
  // The first-invite day an official chose that is further out than invites
  // can be scheduled ("After I'm sworn in"), kept until it is within reach.
  'GET /v1/contacts/civic-panel/managed/plan': {
    Request: {}
    Response: ManagedCivicPanelPlanResponse
  }
  'PUT /v1/contacts/civic-panel/managed/plan': {
    Request: SaveManagedCivicPanelPlanInput
    Response: ManagedCivicPanelPlanResponse
  }
  'PATCH /v1/contacts/civic-panel/managed': {
    Request: UpdateManagedCivicPanelInput
    Response: ManagedCivicPanelResponse
  }
  // A list of a group still short of its civic panel seats that a text
  // cannot reach, for door knocking or phone banking. 422 when nobody is
  // left to reach that way.
  // The short groups the Chief of Staff offers once a managed civic panel
  // is exhausted, each with the one way that reaches the most of it.
  'GET /v1/contacts/civic-panel/reach-options': {
    Request: {}
    Response: CivicPanelReachOptions
  }
  'POST /v1/contacts/civic-panel/reach-lists': {
    Request: CreateCivicPanelReachListInput
    Response: CivicPanelReachList
  }
  'GET /v1/contacts/:id': {
    Request: {}
    Response: Person
  }
  'POST /v1/contacts/count': {
    Request: {
      activityConditions?: ActivityConditionInput[]
      supportStatus?: SupportStatusRollup[]
      contactUploadIds?: string[]
    } & Record<string, unknown>
    Response: { count: number }
  }
  'POST /v1/contacts/overlap-count': {
    Request: {
      activityConditions?: ActivityConditionInput[]
      supportStatus?: SupportStatusRollup[]
    } & Record<string, unknown>
    Response: { count: number }
  }
  // How many of an in-progress list fall inside a boundary being drawn. The
  // filter half is the same unsaved-draft grammar `POST /v1/contacts/count`
  // takes — there is no saved filter row yet — but nested under `filters`
  // rather than spread, because the shape rides beside it.
  // `audienceEmpty` separates "your filters match nobody" from "this shape
  // holds none of your audience": the same zero on the wire, and two
  // different things to go and fix.
  'POST /v1/contacts/polygon-preview': {
    Request: {
      geoPoly: GeoJsonShape
      filters: {
        activityConditions?: ActivityConditionInput[]
        supportStatus?: SupportStatusRollup[]
      } & Record<string, unknown>
    }
    Response: { count: number; audienceEmpty: boolean }
  }
  // The dots the draw step draws on: everyone the in-progress filters match,
  // across the whole district, as bare coordinates.
  //
  // Sibling of polygon-preview and takes the same draft payload minus the
  // shape, because the map has to show the list before there is a shape to
  // narrow it with. Names and addresses are deliberately not in the
  // response — the step has no person overlay behind its dots.
  //
  // `truncated` rather than a refusal: past the cap this returns the first
  // page of dots and says so, the way every other map in the CRM does. A map
  // that declines to draw teaches the holder less than a partial one.
  'POST /v1/contacts/points': {
    Request: {
      filters: {
        activityConditions?: ActivityConditionInput[]
        supportStatus?: SupportStatusRollup[]
      } & Record<string, unknown>
    }
    Response: {
      points: { id: string; lat: number; lng: number }[]
      truncated: boolean
    }
  }
  'GET /v1/contacts/download': {
    Request: { segment?: string }
    Response: Blob
  }
  // Binary SoA pack for the door-knocking exploration map — fetched via raw
  // fetch(...arrayBuffer()), not clientRequest (which is JSON-only).
  'GET /v1/door-knocking/pack': {
    Request: undefined
    Response: ArrayBuffer
  }
  // The rail. Scoped by SURFACE as well as by org: it returns the lists whose
  // outreach envelope carries this caller's campaign, so a dual-role org's Win
  // and Serve rails cannot see each other's turfs (ENG-10976). Every other
  // turf route is reached by id and needs only the org scope.
  'GET /v1/door-knocking/turfs': {
    Request: {}
    Response: DoorKnockingTurf[]
  }
  // Serve sibling of the above. A separate route rather than a parameter
  // because the whole point is that the scope is NOT derived from what the org
  // happens to hold — choosing this endpoint is how a Serve caller says so.
  'GET /v1/door-knocking/serve/turfs': {
    Request: {}
    Response: DoorKnockingTurf[]
  }
  // Creating a list buys its Geoapify route in the same transaction, so this
  // is the only paid call the feature makes and the request carries the walk
  // settings (`mode`, `loop`) the route is optimized for. It can fail on
  // vendor timeout or the daily campaign limit, which is why the flow keeps
  // its state
  // mounted rather than clearing on submit — nothing is persisted unless the
  // whole chain commits.
  'POST /v1/door-knocking/turfs': {
    Request: CreateDoorKnockingTurf
    Response: DoorKnockingTurf
  }
  // Serve sibling of the above, for an elected official. Same body, plus a
  // chat card's proposal link; the envelope it writes is scoped by
  // organization with no campaign.
  'POST /v1/door-knocking/serve/turfs': {
    Request: CreateServeDoorKnockingTurf
    Response: DoorKnockingTurf
  }
  // Every turf in a door-knocking campaign — the anchor Outreach plus every
  // row pointing at it via `campaignOutreachId`. The drawer reads this to
  // paint the sibling map + list; it is a second read on top of the
  // outreach-detail fetch so a rename or archive can invalidate the sibling
  // list without churning the drawer's OutreachDetail cache. Org-scoped
  // only, like the by-id route below.
  'GET /v1/door-knocking/campaigns/:anchorId': {
    Request: {}
    Response: DoorKnockingTurf[]
  }
  // The campaign's outcomes across every turf, counted by door.
  'GET /v1/door-knocking/campaigns/:anchorId/results': {
    Request: {}
    Response: DoorKnockingCampaignResults
  }
  // One turf, org-scoped and NOT surface-scoped — which is what the two print
  // surfaces need it for. They hold an id they already fetched a route with,
  // so the rail's surface filter would only be able to hide a list they are
  // demonstrably entitled to, and did: a Serve turf is absent from the Win
  // rail, so both paper formats titled every elected official's sheet with
  // their fallback.
  'GET /v1/door-knocking/turfs/:id': {
    Request: {}
    Response: DoorKnockingTurf
  }
  // Name and colour only. The polygon is what the frozen route was computed
  // from, so it is not editable at all.
  'PUT /v1/door-knocking/turfs/:id': {
    Request: UpdateDoorKnockingTurf
    Response: DoorKnockingTurf
  }
  'DELETE /v1/door-knocking/turfs/:id': {
    Request: {}
    Response: undefined
  }
  // The list lifecycle, which is written on the list's outreach envelope and
  // read back on the whole row. Both are idempotent server-side in the
  // direction that stamps a timestamp, so a retry cannot walk the date a card
  // renders forward.
  'POST /v1/door-knocking/turfs/:id/complete': {
    Request: {}
    Response: DoorKnockingTurf
  }
  // Buys the turf's Geoapify route — the walk ORDER for doors that were
  // already frozen when the turf was drawn. The only paid call the feature
  // makes from the client now that creating a campaign does not.
  //
  // Idempotent: a turf that already has a route gets that route back and
  // nothing is bought. The client's own guard is the button being disabled
  // while this is in flight.
  'POST /v1/door-knocking/turfs/:id/route': {
    Request: BuildDoorKnockingRoute
    Response: DoorKnockingTurf
  }
  // A body rather than an archive/unarchive pair, matching the route: restore
  // is the same call with `archived: false`.
  'POST /v1/door-knocking/turfs/:id/archive': {
    Request: DoorKnockingArchiveRequest
    Response: DoorKnockingTurf
  }
  // The campaign lifecycle: one request, every turf under the anchor, one
  // server-side transaction. A route of its own rather than a scope parameter
  // on the two above, so those stay per-turf — the walk's own
  // `Move to archive` and its `finishAndArchive` press them, and a fan-out
  // there would shelve a whole campaign when a canvasser finished one turf of
  // it. Manager-only; a volunteer reaches neither. Both answer with the
  // campaign's whole turf list, in the same order as the campaign read above,
  // so a caller repaints from the response it already has.
  'POST /v1/door-knocking/campaigns/:anchorId/complete': {
    Request: {}
    Response: DoorKnockingTurf[]
  }
  // Same body as the turf route. Every sibling it shelves gets ONE shared
  // timestamp, and a sibling already shelved keeps its own date.
  'POST /v1/door-knocking/campaigns/:anchorId/archive': {
    Request: DoorKnockingArchiveRequest
    Response: DoorKnockingTurf[]
  }
  'GET /v1/door-knocking/turfs/:id/route': {
    Request: {}
    Response: DoorKnockingRoutePayload
  }
  // Draw-time address preview. The exact in-ring audience for a shape being
  // drawn, addresses included — the knock's own evaluation without the
  // billed vendor call. The filter half of the request is the same
  // unsaved-draft grammar `POST /v1/voters/voter-file/filter` takes (no
  // filter row exists yet at draw time), so it is typed here the way that
  // endpoint is rather than restated as a contract; the response is a
  // contracts schema.
  'POST /v1/door-knocking/address-preview': {
    Request: {
      geoPoly: GeoJsonPolygon
      filters: Record<string, unknown>
      voterFileFilterId?: number
    }
    Response: DoorKnockingAddressPreviewResponse
  }
  // The who step's audience gate: the same filter grammar as the preview
  // above, minus the shape, because emptiness does not depend on one. Cheap
  // where the preview is not — it resolves person-id sets out of Postgres and
  // reads no voter data — which is why this one may fire on a list pick.
  'POST /v1/door-knocking/audience-check': {
    Request: { filters: Record<string, unknown> }
    Response: DoorKnockingAudienceCheckResponse
  }
  'POST /v1/door-knocking/interactions': {
    Request: RecordDoorKnockInteraction
    Response: RecordDoorKnockInteractionResponse
  }
  // Do-not-knock. Separate from the interaction write because a do-not-knock is
  // recordable with no outcome to log, and reversible on its own.
  'POST /v1/door-knocking/do-not-knock': {
    Request: SetDoNotKnock
    Response: SetDoNotKnockResponse
  }
  // Not-a-voter. The reason behind a `not_a_voter` outcome, asked as a
  // follow-up and written separately: the interaction row is replay-idempotent
  // on clientKey, so a correction made on a later visit could never reach it.
  'POST /v1/door-knocking/not-a-voter': {
    Request: SetNotAVoter
    Response: SetNotAVoterResponse
  }
  // Serve issue capture. Separate from the interaction write because the
  // knock has to save first — the memo resolves its knock by the clientKey
  // that write persisted — and because a dead-zone failure here must never
  // cost the canvasser the knock they already logged.
  'POST /v1/constituent-feedback': {
    Request: RecordConstituentFeedback
    Response: RecordConstituentFeedbackResponse
  }
  'PATCH /v1/constituent-feedback/:id/confirm': {
    Request: ConfirmConstituentFeedback
    Response: ConstituentFeedbackRecord
  }
  'GET /v1/constituent-feedback': {
    Request: { personId: string }
    Response: ConstituentFeedbackListResponse
  }
  // Offline memos. Where the phone puts a recording it held with no signal;
  // the memo then posts the key to POST /v1/constituent-feedback in place of
  // a transcript.
  'POST /v1/constituent-feedback/audio-upload-url': {
    Request: AudioUploadUrlRequest
    Response: AudioUploadUrlResponse
  }
  // The effort's report: what the "What we heard" page renders, and what
  // the turf and phone entry rows read their two counts from.
  'GET /v1/constituent-feedback/efforts/:outreachId/report': {
    Request: {}
    Response: FeedbackReportResponse
  }
  // 422 `{ confirmed, required }` under the floor, 429 inside the cooldown,
  // 409 while a run is in flight.
  'POST /v1/constituent-feedback/efforts/:outreachId/synthesize': {
    Request: {}
    Response: SynthesisRun
  }
  'GET /v1/constituent-feedback/themes/:id': {
    Request: {}
    Response: FeedbackThemeDetail
  }
  // Owner and manager only: a volunteer gets 403.
  'GET /v1/constituent-feedback/tags': {
    Request: { status?: IssueTagStatus }
    Response: IssueTagListResponse
  }
  'PATCH /v1/constituent-feedback/tags/:id': {
    Request: UpdateIssueTag
    Response: IssueTag
  }
  'GET /v1/contacts/list-detail': {
    // Omitted segment = the universe row's detail (ENG-10778): the whole
    // unfiltered district. 'civicPanel' = Serve's built-in panel list.
    Request: { segment?: number | typeof CIVIC_PANEL_SEGMENT }
    Response: ListDetailContactsResponse
  }
  // The same payload for a filter that has not been saved (a recommended
  // list's detail sheet); the body is the count endpoint's inline filter.
  'POST /v1/contacts/list-detail': {
    Request: {
      activityConditions?: ActivityConditionInput[]
      supportStatus?: SupportStatusRollup[]
    } & Record<string, unknown>
    Response: ListDetailContactsResponse
  }

  'GET /v1/contacts/precincts': {
    Request: {}
    Response: PeoplePrecinctsResponse
  }

  'GET /v1/contacts/:personId/notes': {
    Request: {}
    Response: ContactNoteListResponse
  }
  'POST /v1/contacts/:personId/notes': {
    Request: ContactNoteInput
    Response: ContactNote
  }
  'PATCH /v1/contacts/notes/:noteId': {
    Request: ContactNoteInput
    Response: ContactNote
  }
  'DELETE /v1/contacts/notes/:noteId': {
    Request: {}
    Response: {}
  }

  'POST /v1/contacts/:personId/interactions': {
    Request: LogContactInteractionInput
    Response: LogContactInteractionResponse
  }

  'GET /v1/contacts/opt-outs': {
    Request: ListTextOptOutsQuery
    Response: ListTextOptOutsResponse
  }

  'POST /v1/p2p/phone-list/count': {
    Request: TextAudienceCountRequest
    Response: TextAudienceCountResponse
  }

  'GET /v1/contact-engagement/:id/issues': {
    Request: { take?: number; after?: string }
    Response: GetConstituentIssuesResponse
  }
  'GET /v1/contact-engagement/:id/activities': {
    Request: { take?: number; after?: string; lalVoterId?: string }
    Response: GetIndividualActivitiesResponse
  }
  'GET /v1/contact-engagement/:id/priority-answers': {
    Request: {}
    Response: GetPersonPriorityAnswersResponse
  }

  // Import contacts (Serve, behind serve-import-contacts). The file never goes
  // through /api: presign creates the upload, the browser PUTs the file to the
  // returned URL, then confirms it landed.
  'POST /v1/contact-uploads/presign': {
    Request: PresignContactUploadFile
    Response: PresignContactUploadFileResponse
  }
  'POST /v1/contact-uploads/:id/uploaded': {
    Request: {}
    Response: ContactUpload
  }
  'GET /v1/contact-uploads': {
    Request: {}
    Response: ListContactUploadsResponse
  }
  'GET /v1/contact-uploads/:id': {
    Request: {}
    Response: ContactUpload
  }
  'GET /v1/contact-uploads/:id/rows': {
    Request: ListContactUploadRowsQuery
    Response: ListContactUploadRowsResponse
  }
  'PUT /v1/contact-uploads/:id/rows/:rowId/match': {
    Request: SetContactUploadRowMatch
    Response: ContactUpload
  }
  'POST /v1/contact-uploads/:id/accept-suggested': {
    Request: {}
    Response: AcceptSuggestedMatchesResponse
  }
  'POST /v1/contact-uploads/:id/retry': {
    Request: {}
    Response: ContactUpload
  }
  'GET /v1/contact-uploads/:id/undo-preview': {
    Request: {}
    Response: ContactUploadUndoPreview
  }
  'DELETE /v1/contact-uploads/:id': {
    Request: {}
    Response: void
  }
  'GET /v1/contacts/:personId/sources': {
    Request: {}
    Response: ContactSourcesResponse
  }

  'GET /v1/meetings': {
    Request: {}
    Response: MeetingsListResponseDto
  }

  // The first meeting as the official states it, when the schedule's is
  // wrong. DELETE goes back to the schedule.
  'PUT /v1/meetings/first-meeting': {
    Request: StatedFirstMeeting
    Response: StatedFirstMeeting
  }

  'DELETE /v1/meetings/first-meeting': {
    Request: {}
    Response: void
  }

  // Self-serve landing catch-up: called client-side after landing on the
  // dashboard. Resolves the office from the authenticated user and dispatches
  // a briefing if the cron's gates would allow it, skipping only the 90-day
  // activity gate (landing already proves activity). `inFlight` covers both
  // a fresh dispatch from this call and a run already in progress from an
  // earlier one — either way the caller should show the loading banner.
  'POST /v1/meetings/dispatch-if-needed': {
    Request: {}
    Response: {
      dispatched: boolean
      inFlight: boolean
      meetingDate: string | null
    }
  }

  'GET /v1/meetings/:date/briefing': {
    Request: { date: string }
    Response: MeetingBriefingOutput | MeetingBriefingAwaitingDto
  }

  // User-uploaded agenda flow. Either submit a URL directly, or first call
  // `/presign` to get a signed S3 PUT URL, upload bytes, then submit the
  // returned uploadId/uploadKey. gp-api enqueues an experiment run and
  // surfaces status via MeetingsListItemDto.userAgendaStatus.
  'POST /v1/meetings/:date/briefing/agenda/presign': {
    Request: { date: string } & UserAgendaPresignRequest
    Response: UserAgendaPresignResponse
  }
  'POST /v1/meetings/:date/briefing/agenda': {
    Request: { date: string } & UserAgendaSubmitRequest
    Response: UserAgendaSubmitResponse
  }

  'POST /v1/speech/synthesize': {
    Request: SynthesizeSpeechRequest
    Response: SynthesizeSpeechResponse
  }

  'POST /v1/speech/transcribe/session': {
    Request: TranscribeSessionRequest
    Response: TranscribeSessionResponse
  }

  // Briefing annotations. Backend ships responses in snake_case. The
  // frontend AnnotationsApi client translates these to the camelCase
  // Annotation shape consumed by components. Briefings are addressed
  // by meeting date (YYYY-MM-DD), matching `GET /v1/meetings/:date/briefing`.
  'GET /v1/meetings/:date/briefing/annotations': {
    Request: { date: string; kinds?: string }
    Response: { annotations: ApiAnnotation[] }
  }
  'POST /v1/meetings/:date/briefing/annotations': {
    Request: ApiCreateAnnotationInput & { date: string }
    Response: ApiAnnotation
  }
  'PUT /v1/annotations/:annotationId/note': {
    Request: { body: string }
    Response: ApiAnnotation
  }
  'PUT /v1/annotations/:annotationId/review': {
    Request: { body: string }
    Response: ApiAnnotation
  }
  'DELETE /v1/annotations/:annotationId': {
    Request: {}
    Response: void
  }
  'POST /v1/annotations/:annotationId/note/attachments/presign': {
    Request: { annotationId: string } & ApiAttachmentPresignRequest
    Response: ApiAttachmentPresignResponse
  }
  'POST /v1/annotations/:annotationId/note/attachments/:attachmentId/complete': {
    Request: { annotationId: string; attachmentId: string }
    Response: void
  }
  'DELETE /v1/annotations/:annotationId/note/attachments/:attachmentId': {
    Request: { annotationId: string; attachmentId: string }
    Response: void
  }
  'GET /v1/annotations/:annotationId/note/attachments/:attachmentId/download-url': {
    Request: { annotationId: string; attachmentId: string }
    Response: ApiAttachmentDownloadUrlResponse
  }

  'GET /v1/meetings/:date/briefing/review-verdict': {
    Request: { date: string }
    Response: { review: ApiBriefingReviewVerdict | null }
  }
  'PUT /v1/meetings/:date/briefing/review-verdict': {
    Request: { date: string; verdict: 'passed' | 'failed'; failReason?: string }
    Response: ApiBriefingReviewVerdict
  }

  'GET /v1/meetings/:date/briefing/feedback': {
    Request: { date: string }
    Response: { feedback: ApiArtifactFeedback[] }
  }
  'PUT /v1/meetings/:date/briefing/items/:itemId/feedback': {
    Request: {
      date: string
      itemId: string
      feedback: ApiArtifactFeedbackKind
      // Optional free-text. Omit to leave the existing comment untouched;
      // pass `null` to clear it; pass a string to set / replace it.
      comment?: string | null
    }
    Response: ApiArtifactFeedback
  }
  'DELETE /v1/meetings/:date/briefing/items/:itemId/feedback': {
    Request: { date: string; itemId: string }
    Response: void
  }

  'GET /v1/elections/race-by-position': {
    Request: {
      brPositionId: string
      zip: string
      electionDate: string
    }
    Response: Race
  }

  // The annotation-keyed half of briefing chat. Turns and history are
  // conversation-keyed and go through the shared `/v1/chats/:id` routes (see
  // app/dashboard/shared/agent-chat/chatClient.ts); SSE streaming is not
  // modeled here because clientRequest can't consume an SSE body.
  'POST /v1/briefing-chats': {
    Request: {
      meetingDate: string
      anchor: AnnotationAnchor
    }
    Response: {
      annotationId: string
      conversationId: string
    }
  }
  'DELETE /v1/briefing-chats/:annotationId': {
    Request: {}
    Response: void
  }

  // Pro $10/mo subscription checkout (gp-api createProCheckoutSession).
  // `embedded: true` returns a Stripe Custom Checkout `clientSecret` to mount
  // in-app; omitting it returns a hosted `redirectUrl` (legacy off-cohort
  // path). `returnUrl` is where Stripe sends the candidate when a confirm
  // requires a redirect (e.g. 3DS); gp-api defaults it when omitted.
  'POST /v1/payments/purchase/checkout-session': {
    Request: {
      embedded?: boolean
      returnUrl?: string
    }
    Response: {
      clientSecret?: string
      redirectUrl?: string
    }
  }

  // The purchase-only success screen's "Your receipt": the Pro subscription's
  // latest paid invoice, read live from Stripe. Amount is in DOLLARS. 404
  // until the completion webhook has stored the subscription on the campaign;
  // 502 when Stripe is unreachable.
  'GET /v1/payments/purchase/pro-receipt': {
    Request: {}
    Response: ProReceipt
  }

  // The plan success screen's "Your receipt", amounts in CENTS. 404 when the
  // campaign has no paid plan purchase. Card fields and receiptUrl are null
  // when a promo code covered the plan in full.
  'GET /v1/payments/purchase/plan-receipt': {
    Request: {}
    Response: PlanReceipt
  }

  'GET /v1/community-issues': {
    Request: { list: 'top_community' | 'trending' }
    Response: {
      issues: CommunityIssueCard[]
      refresh: {
        status: 'running' | 'completed' | 'failed'
        lastCompletedAt: string | null
      }
    }
  }

  'GET /v1/community-issues/:id': {
    Request: { id: string }
    Response: CommunityIssueDetail
  }

  'POST /v1/community-issues/:id/prioritize': {
    Request: { id: string }
    Response: Priority
  }

  'POST /v1/community-issues/:id/dismiss': {
    Request: { id: string }
    Response: void
  }

  // --- Person public-profile overlay (in-product editing; Serve + Win) -------
  // Owner-scoped by req.user in gp-api; there is no way to address another
  // user's profile. `canCreate` is false until the data team has minted the
  // caller's canonical personId (publish is unavailable until then).
  'GET /v1/person-profiles/mine': {
    Request: {}
    Response: GetMinePersonProfileResponse
  }
  'POST /v1/person-profiles': {
    Request: UpsertPersonProfileRequest
    Response: PersonProfile
  }
  'PUT /v1/person-profiles/mine': {
    Request: UpsertPersonProfileRequest
    Response: PersonProfile
  }
  'POST /v1/person-profiles/mine/publish': {
    Request: {}
    Response: PersonProfile
  }
  'POST /v1/person-profiles/mine/unpublish': {
    Request: {}
    Response: PersonProfile
  }
  'DELETE /v1/person-profiles/mine': {
    Request: {}
    Response: PersonProfile
  }
  'PUT /v1/person-profiles/mine/issues': {
    Request: SetProfileIssuesRequest
    Response: PersonProfile
  }
  // Multipart image upload — call with `{}` payload and `{ body: formData,
  // query: { target: 'avatar' | 'cover' } }` overrides.
  'POST /v1/person-profiles/mine/upload-image': {
    Request: {}
    Response: PersonProfile
  }

  'POST /v1/community-issues/self-dispatch': {
    Request: { type: 'top_community_issues' | 'trending_issues' }
    Response: { dispatched: number; skipped: number }
  }

  // Preview/dev-only deterministic test seeding (gp-api disables it on qa/prod).
  // Used by the Community Issues e2e suite; not called from product code.
  'POST /v1/community-issues/seed': {
    Request: {
      issues: Array<{
        list: 'top_community' | 'trending'
        category: string
        priority: 'low' | 'medium' | 'high'
        title: string
        summary: string
        rank: number
        detail: CommunityIssueContent
        relatedBriefing?: {
          meetingDate: string
          briefingItemId: string
          content: string
        }
      }>
    }
    Response: {
      issues: Array<{
        id: string
        list: string
        rank: number | null
        title: string
      }>
    }
  }

  'POST /v1/community-issues/onboarding': {
    Request: {}
    Response: { queued: boolean }
  }

  // Self-serve landing catch-up: called client-side after landing on the
  // community issues dashboard. Dispatches both experiment types if eligible
  // and not already in flight, skipping only the 90-day activity gate.
  // Distinct from self-dispatch above (staff-only, single-type, manual
  // refresh button).
  'POST /v1/community-issues/dispatch-if-needed': {
    Request: {}
    Response: { dispatched: number; skipped: number }
  }

  'GET /v1/campaigns/mine/race-opponent': {
    Request: {}
    Response: RaceOpponentResponse
  }

  'GET /v1/campaigns/mine/race-opponent/field': {
    Request: {}
    Response: RaceFieldResponse
  }

  'POST /v1/campaigns/mine/race-opponent/collect': {
    Request: {}
    Response: { runId: string | null; status: RaceOpponentCollectionStatus }
  }

  // Manual opponent entry: when discovery finds nobody, the candidate names
  // opponents by hand and runs collection on them. Mirrors gp-api's
  // ManualOpponentsRequestSchema (name required; ballotpediaUrl/website are
  // optional https URLs; 1-10 opponents) and returns the same collect shape.
  'POST /v1/campaigns/mine/race-opponent/opponents/manual': {
    Request: {
      opponents: Array<{
        name: string
        ballotpediaUrl?: string
        website?: string
      }>
    }
    Response: { runId: string | null; status: RaceOpponentCollectionStatus }
  }

  // Self-research: the candidate's own footprint pass. start/status/report all
  // derive their inputs from the campaign server-side, so none take a body.
  'POST /v1/campaigns/mine/race-opponent/self-research': {
    Request: {}
    Response: StartSelfResearchResponse
  }

  'GET /v1/campaigns/mine/race-opponent/self-research/status': {
    Request: {}
    Response: SelfResearchStatusResponse
  }

  'GET /v1/campaigns/mine/race-opponent/self-research/report': {
    Request: {}
    Response: SelfResearchReportResponse
  }

  // Contrasts: the candidate review/edit/route surface (ENG-10575). generate
  // drafts contrasts from opponent findings; list returns only candidate-
  // visible (cleared/approved/used) contrasts; PATCH edits a contrast's text;
  // route writes a DRAFT into Campaign Story or a texting Outreach (no send).
  'POST /v1/campaigns/mine/race-opponent/contrasts/generate': {
    Request: {}
    Response: GenerateContrastsResponse
  }

  'GET /v1/campaigns/mine/race-opponent/contrasts': {
    Request: {}
    Response: ListContrastsResponse
  }

  // `id` is the path param (PathParamsOf types it as string and the runtime
  // substitutes it into the URL), so it is NOT redeclared in Request —
  // redeclaring it as a number would intersect with the string path param to
  // `never`.
  // Only candidate-authored fields are editable. opponentFact/sourceUrl/
  // issueTag/routing are sourced from the opponent finding and immutable, so
  // they are not part of the edit request (mirrors EditContrastRequestSchema).
  'PATCH /v1/campaigns/mine/race-opponent/contrasts/:id': {
    Request: {
      candidateFact?: string
      contrastSentence?: string
    }
    Response: ContrastResponse
  }

  'POST /v1/campaigns/mine/race-opponent/contrasts/:id/route': {
    Request: { target: ContrastRouteTarget }
    Response: RouteContrastResponse
  }

  // Opponent identify/research/profile/activity. All hard-gated server-side on a
  // completed self-research pass — they 403 until self-research is done. identify
  // defaults the opponent set from the election-api roster; research requires a
  // candidate-confirmed opponentName in the body (never auto-run on a namesake).
  'POST /v1/campaigns/mine/race-opponent/opponents/identify': {
    Request: {}
    Response: IdentifyOpponentsResponse
  }

  'POST /v1/campaigns/mine/race-opponent/opponents/research': {
    Request: StartOpponentResearchRequest
    Response: StartOpponentResearchResponse
  }

  'GET /v1/campaigns/mine/race-opponent/opponents/profile': {
    Request: { opponentName: string }
    Response: OpponentProfileResponse
  }

  // Viewing the activity stream advances lastViewedAt server-side, so a fresh GET
  // re-flags only findings that landed after this read.
  'GET /v1/campaigns/mine/race-opponent/opponents/activity': {
    Request: {}
    Response: RaceOpponentActivityResponse
  }

  // The frozen phone-banking list plus its live per-person enrichment and
  // logged interactions (PhoneBankingController.get). 404 when the list
  // doesn't belong to the requester's organization.
  'GET /v1/phone-banking/lists/:id': {
    Request: {}
    Response: PhoneBankingList
  }

  // Logs one call outcome. An answered call carries the active tab's
  // personId (optionally markHouseholdDone); a number-level outcome
  // (no_answer/voicemail/wrong_number/refused) carries no personId and
  // fans out to every person on the entry server-side. The response reads
  // from the persisted rows, so the caller can patch every affected
  // person's cache entry from `results` without a refetch.
  'POST /v1/phone-banking/lists/:id/calls': {
    Request: RecordPhoneBankingCall
    Response: RecordPhoneBankingCallResponse
  }

  // Deletes the list (and its entries/persons/interactions via cascade).
  'DELETE /v1/phone-banking/lists/:id': {
    Request: {}
    Response: void
  }

  // Races by zip — election-api via gp-api proxy. Filters to general-election
  // races; callers that want only future races pass timeframe: 'future'.
  'GET /v1/elections/races-by-year': {
    Request: {
      zipcode: string
      timeframe: 'future' | 'past' | 'all'
    }
    Response: Race[]
  }

  // Test mode — staff-only endpoints gated by TestModeGuard on gp-api.
  // /access is the exception: any session may ask, and it answers with the
  // guard's own check.
  'GET /v1/test-mode/access': {
    Request: {}
    Response: TestModeAccess
  }

  'GET /v1/test-mode': {
    Request: {}
    Response: TestModeState
  }

  'POST /v1/test-mode/organizations': {
    Request: CreateTestOrganizationRequest
    Response: TestModeState
  }

  'POST /v1/test-mode/apply': {
    Request: ApplyTestModeRequest
    Response: TestModeState
  }

  'DELETE /v1/test-mode/organizations/:slug': {
    Request: {}
    Response: TestModeState
  }
}

// Wire shapes for the self-research routes. Mirror the contract schemas in
// @goodparty_org/contracts (RaceOpponentResearchSchema / RaceOpponentFinding-
// Schema), but dates arrive over JSON as ISO strings (the contract coerces them
// to Date), so the date leaves are typed as string here.
export type SelfResearchRecord = {
  id: number
  kind: RaceOpponentFindingKind
  opponentName: string | null
  electionCandidacyId: string | null
  status: RaceOpponentResearchStatus
  runId: string | null
  attempts: number
  completedAt: string | null
  lastViewedAt: string | null
  createdAt: string
  updatedAt: string
}

// Every finding is sourced-or-silent at the type level: sourceUrl and
// sourceExtract are always non-empty. draftedResponse is self-research only.
export type SelfResearchFinding = {
  id: number
  researchId: number
  claim: string
  sourceUrl: string
  sourceExtract: string
  sourceTitle: string | null
  sourceReachableAt: string | null
  category: string
  occurredAt: string | null
  draftedResponse: string | null
  createdAt: string
}

export type StartSelfResearchResponse = {
  research: SelfResearchRecord
}

export type SelfResearchStatusResponse = {
  status: RaceOpponentResearchStatus
  research: SelfResearchRecord | null
}

export type SelfResearchReportResponse = {
  research: SelfResearchRecord & { findings: SelfResearchFinding[] }
}

// Opponent identify returns roster-defaulted candidate names; the candidate
// confirms a match before research is dispatched. Mirrors
// IdentifyOpponentsResponseSchema in @goodparty_org/contracts.
export type IdentifyOpponentsResponse = {
  opponentNames: string[]
}

// Mirrors StartOpponentResearchRequestSchema. opponentName is the confirmed
// match (required); electionCandidacyId is an optional roster reference.
export type StartOpponentResearchRequest = {
  opponentName: string
  electionCandidacyId?: string | null
}

export type StartOpponentResearchResponse = {
  research: SelfResearchRecord
}

// The opponent Handbook: the research row plus its sourced findings. Same wire
// shape as the self-research report (dates as ISO strings over JSON); reuses
// SelfResearchFinding for the finding leaves.
export type OpponentProfileResponse = {
  research: SelfResearchRecord & { findings: SelfResearchFinding[] }
}

// One "what's new" item: an opponent finding flagged with whether it landed
// after the candidate last viewed the stream.
export type RaceOpponentActivityItem = SelfResearchFinding & {
  newSinceLastVisit: boolean
}

// Mirrors RaceOpponentActivityResponseSchema. `researchStatus` is the
// authoritative opponent-research lifecycle from the persisted row (not_started
// when none exists); the UI drives its initial view off it. The `refresh`
// envelope matches the community-issues feed shape exactly so the activity feed
// renders from the same pattern.
export type RaceOpponentActivityResponse = {
  findings: RaceOpponentActivityItem[]
  researchStatus: RaceOpponentResearchStatus
  refresh: {
    status: 'running' | 'completed' | 'failed'
    lastCompletedAt: string | null
  }
}

// Wire shape of GET /v1/campaigns/mine/race-opponent. Mirrors
// RaceOpponentResponseSchema in @goodparty_org/contracts, but dates arrive over
// JSON as ISO strings (the contract type coerces them to Date), so they're
// typed as string here.
export type RaceOpponentItem = {
  id: number
  opponentName: string
  sourceType: RaceOpponentSourceType
  sourceUrl: string | null
  content: unknown
  collectedAt: string
}

// Display-ready summary structured by the race_opponent_summary step. Mirrors
// RaceOpponentSummarySchema in @goodparty_org/contracts, but generatedAt arrives
// over JSON as an ISO string (the contract coerces it to Date).
//
// v2 (ENG-10630/ENG-10634): mirrors NormalizedSummarySource in contracts — the
// rich fields (url/title/publisher) are always present (the contract backfills
// them from the hostname for legacy-normalized rows), while sourceType/
// sourceUrl are the legacy passthrough gp-api still sends during the rollout.
// RaceOpponentList/IssueContrastCard/the PDF still key off sourceType/sourceUrl
// until ENG-10635 migrates them onto the rich fields, so those stay optional
// (not removed) rather than required.
export type RaceOpponentSummarySourceRef = {
  url: string
  title: string
  publisher: string
  description?: string
  sourceType?: RaceOpponentSourceType
  sourceUrl?: string
}

export type RaceOpponentSummarySection = {
  text: string
  sources: RaceOpponentSummarySourceRef[]
}

export type RaceOpponentSummaryKeyPosition = {
  label: string
  detail: string
  sources: RaceOpponentSummarySourceRef[]
}

export type RaceOpponentSummary = {
  opponentName: string
  overview: RaceOpponentSummarySection | null
  background: RaceOpponentSummarySection | null
  keyPositions: RaceOpponentSummaryKeyPosition[]
  generatedAt: string | null
  threatTier?: RaceOpponentThreatTier
  // v2 (ENG-10630/ENG-10635): interpretive, no required sources.
  whyTheyreRunning?: { text: string } | null
  // v2 (ENG-10630/ENG-10635): sourced-or-silent, like overview/background.
  issuesThatMatter?: {
    items: string[]
    sources: RaceOpponentSummarySourceRef[]
  } | null
  // Phase 3 analytical fields, all optional (the analysis may be absent).
  whyTheyMatter?: string
  whatYouNeedToKnow?: Array<{
    text: string
    sources?: RaceOpponentSummarySourceRef[]
  }>
  // Relaxed sourcing: an item cites a source where one is direct, else omits it.
  whereSoft?: Array<{ text: string; sources?: RaceOpponentSummarySourceRef[] }>
  issueContrasts?: RaceOpponentIssueContrast[]
}

export type IssueSalience = 'high' | 'medium' | 'low'

export type RaceOpponentIssueContrast = {
  issue: string
  salience: IssueSalience
  whyItMatters: string
  opponentStance: string
  opponentSources?: RaceOpponentSummarySourceRef[]
  candidateStance: string
}

// Campaign-level SWOT (ENG-10630/ENG-10636). Mirrors
// RaceOpponentFieldAnalysisSchema in @goodparty_org/contracts, but
// generatedAt arrives over JSON as an ISO string (the contract coerces it to
// Date). Interpretive section: sources may be empty, unlike the
// sourced-or-silent summary sections above.
export type RaceOpponentFieldAnalysis = {
  strengths: string[]
  weaknesses: string[]
  opportunities: string[]
  threats: string[]
  sources: SummarySource[]
  generatedAt: string | null
}

// Stand-out action cards (ENG-10644/ENG-10650). Mirrors
// RaceOpponentStandoutActionSchema in @goodparty_org/contracts.
export type RaceOpponentStandoutAction = {
  title: string
  body: string
  smsMessage: string
  // Nullish: DB nulls round-trip, and older payloads may omit it.
  opponentName?: string | null
  issue: string
}

export type RaceOpponentResponse = {
  opponents: Array<{
    opponentName: string
    // Enriched from the campaign-strategy opponent roster by name match; null
    // when the collected name doesn't match a roster row (don't guess).
    party: string | null
    isIncumbent: boolean | null
    // Phase 3: surfaced on the opponent object (in addition to summary) so the
    // roster can tier and order without opening the detail. Optional until an
    // opponent has analysis.
    threatTier?: RaceOpponentThreatTier
    // Sent only as the no-summary fallback; gp-api omits it once a structured
    // summary exists (ENG-10622).
    items?: RaceOpponentItem[]
    // Optional + nullable: ENG-10588 wires the producer to populate this from
    // the race_opponent_summary step; until then gp-api omits the field.
    summary?: RaceOpponentSummary | null
    // v2 (ENG-10630/ENG-10635): populated from the opponent's roster/collected
    // data; nullish so older gp-api payloads that predate this field still parse.
    websiteUrl?: string | null
  }>
  lastCollectedAt: string | null
  collectionStatus: RaceOpponentCollectionStatus
  // v2 (ENG-10630/ENG-10636): campaign-level SWOT, null until candidate_platform
  // data is available; nullish so older gp-api payloads still parse.
  fieldAnalysis?: RaceOpponentFieldAnalysis | null
  // Phase 6 (ENG-10644/ENG-10650): the contract defaults this to [] so current
  // gp-api always sends an array (never null); optional here so older payloads
  // that predate the field still parse.
  standoutActions?: RaceOpponentStandoutAction[]
}

// Where a contrast is routed. Mirrors RaceOpponentContrastRoutingSchema in
// @goodparty_org/contracts (the read shape, which includes 'mail') vs the
// narrower route target (story | texting only).
export type ContrastRouting = 'story' | 'texting' | 'mail'
export type ContrastRouteTarget = 'story' | 'texting'
export type ContrastStatus =
  | 'draft'
  | 'pending_review'
  | 'cleared'
  | 'blocked'
  | 'approved'
  | 'used'
  | 'discarded'

// Wire shape of a contrast. Mirrors RaceOpponentContrastSchema in
// @goodparty_org/contracts, but date leaves arrive over JSON as ISO strings
// (the contract coerces them to Date). All six content fields are non-empty;
// the UI additionally guards that every field is present before rendering.
export type ContrastRecord = {
  id: number
  opponentFact: string
  sourceUrl: string
  candidateFact: string
  contrastSentence: string
  issueTag: string
  routing: ContrastRouting
  status: ContrastStatus
  editCount: number
  findingId: number | null
  routedWebsiteId: number | null
  routedOutreachId: number | null
  createdAt: string
  updatedAt: string
}

export type ListContrastsResponse = {
  contrasts: ContrastRecord[]
}

export type GenerateContrastsResponse = {
  contrasts: ContrastRecord[]
  routedToReviewCount: number
}

export type ContrastResponse = {
  contrast: ContrastRecord
}

// The route endpoint returns one of two channel-specific shapes: a story route
// carries routedWebsiteId, a texting route carries routedOutreachId.
export type RouteContrastResponse =
  | { contrast: ContrastRecord; routedWebsiteId: number }
  | { contrast: ContrastRecord; routedOutreachId: number }

export type CommunityIssueCard = {
  id: string
  list: string
  category: string
  priority: string
  title: string
  summary: string
  rank: number | null
  prioritized: boolean
  dismissed: boolean
}

export type CommunityIssueSource = {
  id: string
  name: string
  source_type:
    | 'news'
    | 'government_website'
    | 'research'
    | 'poll'
    | 'advocacy_org'
  url?: string | null
  publisher?: string | null
  article_type?: string | null
  article_date?: string | null
}

export type CommunityIssueSubsection = {
  summary: string
  source_ids: string[]
}

export type CommunityIssueQuoteItem = {
  text: string
  attribution?: string
  source_id: string
}

export type CommunityIssueContent = {
  sources: CommunityIssueSource[]
  overview: CommunityIssueSubsection
  history?: CommunityIssueSubsection
  quotes?: { items: CommunityIssueQuoteItem[] }
  research?: CommunityIssueSubsection
  legislation?: CommunityIssueSubsection
}

export type CommunityIssueDetail = CommunityIssueCard & {
  archived: boolean
  detail: CommunityIssueContent | null
  relatedBriefings: Array<{
    meetingBriefingId: string
    briefingItemId: string
    meetingDate: string
  }>
  priorityId: string | null
}

// Backend (snake_case) annotation types. Mirrors @goodparty_org/contracts
// in gp-api. The AnnotationsApi client maps to/from the camelCase shape
// the rest of the frontend uses.
export type ApiAnnotationKind = 'note' | 'chat' | 'bug_report' | 'review'
export type ApiAnnotationResourceType = 'briefing' | 'ordinance'

export interface ApiAnnotationAnchorInput {
  json_path: string | null
  start: number | null
  end: number | null
}

export type ApiOcrStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'skipped'

export interface ApiAnnotationNoteAttachment {
  id: string
  file_name: string
  mime_type: string
  size_bytes: number
  ocr_status: ApiOcrStatus
  ocr_text: string | null
  ocr_error: string | null
  ocr_completed_at: string | null
  created_at: string
}

export interface ApiAnnotationNote {
  id: string
  /** Optional once attachment-only notes ship (Phase 2). */
  body: string | null
  attachments: ApiAnnotationNoteAttachment[]
  created_at: string
  updated_at: string
}

export interface ApiAttachmentPresignRequest {
  file_name: string
  mime_type: string
  size_bytes: number
}

export interface ApiAttachmentPresignResponse {
  attachment_id: string
  upload_url: string
  storage_key: string
}

export interface ApiAttachmentDownloadUrlResponse {
  download_url: string
  expires_at: string
}

export interface ApiAnnotationBugReport {
  id: string
  description: string
  /** The flagged passage; null for briefings (re-derived from the anchor). */
  excerpt: string | null
  submitted_at: string
}

export interface ApiAnnotationChat {
  id: string
  created_at: string
}

export interface ApiAnnotationReview {
  id: string
  body: string
  reviewer_email: string | null
  created_at: string
  updated_at: string
}

export interface ApiBriefingReviewVerdict {
  verdict: 'passed' | 'failed'
  failReason: string | null
  reviewerEmail: string | null
  reviewedAt: string
}

export interface ApiAnnotation {
  id: string
  kind: ApiAnnotationKind
  resource_type: ApiAnnotationResourceType
  resource_id: string
  author_user_id: number
  json_path: string | null
  start: number | null
  end: number | null
  created_at: string
  updated_at: string
  note?: ApiAnnotationNote
  bug_report?: ApiAnnotationBugReport
  chat?: ApiAnnotationChat
  review?: ApiAnnotationReview
}

export type ApiCreateAnnotationInput =
  | {
      kind: 'note'
      anchor: ApiAnnotationAnchorInput
      /** body is optional for attachment-only notes (Phase 2). */
      payload: { body?: string }
    }
  | {
      kind: 'bug_report'
      anchor: ApiAnnotationAnchorInput
      payload: { description: string; excerpt?: string }
    }
  | {
      kind: 'review'
      anchor: ApiAnnotationAnchorInput
      payload: { body: string }
    }

export type ApiArtifactResourceType = 'agenda_item'
export type ApiArtifactFeedbackKind = 'positive' | 'negative'

export interface ApiArtifactFeedback {
  id: string
  organization_slug: string
  submitter_user_id: number
  artifact_type: ApiArtifactResourceType
  artifact_id: string
  feedback: ApiArtifactFeedbackKind
  comment: string | null
  created_at: string
  updated_at: string
}

export type Organization = {
  slug: string
  name: string | null
  positionName: string | null
  // Optional: existing Organization literals across the app predate this
  // field. gp-api always sends it now; treat an absent value as null.
  customPositionName?: string | null
  position: null | {
    id: string
    name?: string
    brPositionId: string
    state: string
  }
  district: null | { id: string; l2Type: string; l2Name: string }
  electedOfficeId: string | null
  campaignId: number | null
  // Derived on read by gp-api (never persisted); present on every org response.
  status: 'active' | 'past'
  // The viewer's own role in this org (owner via ownerId match, else their
  // membership row's role). Only GET /v1/organizations (the list) sends this
  // — the singular GET/PATCH /v1/organizations/:slug responses don't, since
  // it's a per-viewer fact rather than a property of the org (mirrors gp-api's
  // APIOrganizationWithRoleSchema, which is list-only for the same reason).
  role?: OrganizationRole
  // The org owner's display name, for the org picker's secondary line
  // (ENG-11041). List-only, same reasoning as role above.
  ownerName?: string | null
}

// Wire shapes for team accounts (ENG-10816). Mirror
// Team.schema.ts in @goodparty_org/contracts, but createdAt arrives over JSON
// as an ISO string (the contract coerces it to Date) — same convention as
// SelfResearchRecord above.
export type TeamMember = {
  userId: number
  name: string | null
  email: string
  role: OrganizationRole
  createdAt: string
}

export type PendingInvite = {
  id: string
  email: string
  name: string
  role: 'campaignAdmin' | 'volunteer'
  createdAt: string
  // Set only for a list-scoped volunteer invite (ENG-11049); null for a
  // campaignAdmin invite. The outreach drawer's Assignees section filters
  // this list by outreachId to show its own pending volunteer invites.
  outreachId: number | null
}

export type TeamResponse = {
  members: TeamMember[]
  pendingInvites: PendingInvite[]
  invites?: { allowed: boolean; reason: InviteBlockReason | null }
}

export type InviteMemberResponse =
  | { status: 'added'; member: TeamMember }
  | { status: 'pending'; invite: PendingInvite }

// Mirrors TeamMemberStatsSchema / TeamStatsResponseSchema in
// @goodparty_org/contracts, but lastActivityAt arrives over JSON as an ISO
// string or null — same convention as TeamMember above.
export type TeamMemberStats = {
  userId: number
  doorsKnocked: number
  callsMade: number
  totalLogged: number
  lastActivityAt: string | null
}

export type TeamStatsResponse = {
  stats: TeamMemberStats[]
}

// Wire shapes for outreach assignments (ENG-11048).
// Mirrors OutreachAssignment.schema.ts in @goodparty_org/contracts, but
// createdAt arrives over JSON as an ISO string — same convention as
// TeamMember above.
export type OutreachAssignee = {
  userId: number
  name: string | null
  role: OrganizationRole
  createdAt: string
  assignedByUserId: number | null
  assignedByName: string | null
  // Per-assignee logged-interaction count on this outreach: a real count for
  // the two native channels (nativePhoneBanking/nativeDoorKnocking), null for
  // every other outreachType.
  loggedCount: number | null
}

export type OutreachAssigneesResponse = {
  assignees: OutreachAssignee[]
}

// Mirrors EligibilitySchema in @goodparty_org/contracts. Derived on read by
// gp-api's EligibilityService; the webapp has no contracts dependency, so the
// shape is mirrored here in lockstep with the source.
export type Eligibility = {
  hasActiveCampaign: boolean
  holdsOffice: boolean
  canStartCampaign: boolean
  canGainOffice: boolean
  reelectionOfficeSlug: string | null
}

export type AdminOrganization = Organization & {
  extra: {
    positionName: string | null
    hasDistrictOverride: boolean
    owner: {
      id: string
      email: string
      firstName: string | null | undefined
      lastName: string | null | undefined
      phone: string | null | undefined
    }
    campaign: {
      id: number
      slug: string
      details: CampaignDetails | null
    } | null
  }
}

export type ElectedOffice = {
  id: string
  swornInDate: string | null
  electedDate: string | null
  termStartDate: string | null
  termEndDate: string | null
  termLengthDays: number | null
  isActive: boolean
  party: string | null
  pledgedAt: string | null
  onboardingCompletedAt: string | null
  // True when the holder self-reported their office/term via the net-new serve
  // onboarding flow (vs a sales/BallotReady prefill). Drives deterministic
  // resume branch classification.
  selfReported: boolean
  // Resume checkpoint: the furthest serve-onboarding step the holder reached,
  // written on every "Continue". Null when no checkpoint has been recorded.
  onboardingStep: string | null
  // The campaign this office was created from, when the holder reached office by
  // winning a GoodParty.org campaign (the "I won" flow). Null for a net-new serve
  // lead (sales/magic-link/BallotReady) who was never a candidate. Sign-in
  // routing never sends a win-origin office into serve onboarding; the
  // dashboard does for a Pro campaign, while its onboardingCompletedAt is
  // still null.
  campaignId: number | null
  // The winner's own vote count, when the result that recorded the win
  // carried one.
  votesReceived?: number | null
  // When they asked for a text once their first Meeting Briefing is ready.
  briefingTextReminderAt?: string | null
  // When they confirmed their term dates themselves. A BallotReady prefill
  // is not confirmed until they do.
  termConfirmedAt?: string | null
}

// `GET /v1/elected-office/mine` adds whether the office's linked Win campaign
// gave it issues they ran on, which the Serve onboarding priorities step shows,
// whether that campaign was ever Pro, which DashboardLayout needs to send an
// unfinished winner back to Serve onboarding, and whether the office is only
// prepared ahead of a result, which Serve onboarding sends to report instead.
export type MyElectedOffice = ElectedOffice & {
  hasWinIssues: boolean
  campaignWasEverPro: boolean
  prepared: boolean
}

export type ElectedOfficeInput = {
  swornInDate?: string | null
  electedDate?: string | null
  termStartDate?: string | null
  termEndDate?: string | null
  party?: string | null
  pledgedAt?: string | null
  onboardingCompletedAt?: string | null
  selfReported?: boolean
  onboardingStep?: string | null
  ballotReadyPositionId?: string | null
  customPositionName?: string | null
  // True asks for a text when the first Meeting Briefing is ready.
  briefingTextReminder?: boolean
  // The holder saying the term dates are right. Needs both dates.
  termConfirmed?: true
}
