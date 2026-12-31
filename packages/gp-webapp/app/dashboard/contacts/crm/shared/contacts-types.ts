import type {
  CivicPanelStatus,
  CivicPanelStatusResponse,
  ContactNote,
  ContactNoteInput,
  ContactNoteListResponse,
  ContactStatuses,
  ConstituentActivity,
  ConstituentActivityEvent,
  ConstituentPriorityAnswer,
  GetPersonPriorityAnswersResponse,
  PersonPriorityAnswer,
  ConstituentActivityEventType,
  ContactStatusField,
  DoorKnockConstituentActivity,
  FollowUpStatus,
  FollowUpStatusResponse,
  GeoJsonShape,
  GeoShapeLabels,
  GetIndividualActivitiesResponse,
  ListDetailContactsResponse,
  ListDetailOutreachHistoryEntry,
  ListDetailReachability,
  LogContactInteractionInput,
  LogContactInteractionResponse,
  OutreachConstituentActivity,
  OutreachType,
  PeopleListResponse,
  Person,
  PhoneBankingConstituentActivity,
  PollConstituentActivity,
  RobocallConstituentActivity,
  StatusChangeConstituentActivity,
  SupportStatusRollup,
  TextConstituentActivity,
  UpdateContactStatusInput,
  UpdateFollowUpInput,
  UpdateCivicPanelInput,
  VoterLikelihood,
  VoterOutreachAttributionSource,
  VotedStatus,
} from '@goodparty_org/contracts'
// Keeps the activity-condition shape defined once (ENG-10708); the sibling
// pulls its contract types from @goodparty_org/contracts directly so this
// import stays one-directional (madge circular check).
import type {
  ActivityConditionInput,
  PeopleFilterSource,
} from './activityConditionOptions'

export interface SegmentResponse {
  id: number
  name?: string
  // Free-text search term persisted when a list is saved directly from a
  // contacts search result set (ENG-10518); absent for filter-only lists.
  search?: string | null
  voterCount?: number
  // ENG-10703: activity/support criteria persisted on the saved list, and the
  // atomic first-use stamp that locks it from further edits (ENG-10707 reads
  // this to swap rename/delete for "duplicate to edit").
  activityConditions?: ActivityConditionInput[]
  supportStatus?: SupportStatusRollup[]
  // "Voted in election" on the saved list (Win only).
  votedStatus?: VotedStatus[]
  // Source on the saved list (Win only): the voter file, imported new
  // contacts, or both.
  source?: PeopleFilterSource[]
  // "Imported in": the people any of these contact uploads added. An id
  // whose upload was undone stays here and matches nobody.
  contactUploadIds?: string[]
  firstUsedForOutreachAt?: string | null
  // The drawn boundary narrowing the list, Serve only. Declared here rather
  // than taken from contracts because the saved-list shape has never lived
  // there — the index signature below would otherwise type it `unknown`.
  geoPoly?: GeoJsonShape | null
  // What each part of `geoPoly` is called and drawn in, aligned by index.
  // Null on a list saved before shapes could be named.
  geoPolyLabels?: GeoShapeLabels | null
  // Recommended-lists provenance (Task 7): null on a hand-built list, or
  // when accepted, whether the candidate edited it before submitting.
  recommendedModified?: boolean | null
  // Which recommendation the list was saved from, null on a hand-built list.
  recommendedVariant?: string | null
  // Serve: a list our code saved as a civic panel invite's audience. The
  // lists index leaves it out; the built-in Civic panel row is the panel's.
  civicPanelInvite?: boolean
  // Set when the list is a frozen random sample of its criteria. The picker
  // needs this to know the pack cannot express its membership.
  sampleSize?: number | null
  // Server-resolved distinct households, present when the saved-lists request
  // asks for door-knocking counts. Null when the count could not be resolved.
  doorKnockingHouseholds?: number | null
  [key: string]: unknown
}

export type { Person, SupportStatusRollup }

// The two editable per-contact statuses (ENG-10833/ENG-10836): request/
// response shapes for PATCH /v1/contacts/:personId/status, defined once in
// @goodparty_org/contracts/people/ContactStatus.schema.
export type { ContactStatuses, UpdateContactStatusInput, VoterLikelihood }

// Serve's standing follow-up flag: request/response shapes for
// PATCH /v1/contacts/:personId/follow-up. Its own endpoint rather than a
// third `field` on the status route, because that route's response promises
// both of Win's editable statuses and a Serve write can honestly supply
// neither.
export type { FollowUpStatus, FollowUpStatusResponse, UpdateFollowUpInput }

// PATCH /v1/contacts/:personId/civic-panel, its own endpoint for the same
// reason as follow-up.
export type {
  CivicPanelStatus,
  CivicPanelStatusResponse,
  UpdateCivicPanelInput,
}

export type ListContactsResponse = PeopleListResponse

export type { ContactNote, ContactNoteInput, ContactNoteListResponse }

// Manual interaction logging (ENG-10694/ENG-10698): the request/response
// shapes for POST /v1/contacts/:personId/interactions, defined once in
// @goodparty_org/contracts/people/LogContactInteraction.schema.
export type { LogContactInteractionInput, LogContactInteractionResponse }

export type ConstituentIssue = {
  issueTitle: string
  issueSummary: string
  pollTitle: string
  pollId: string
  date: string
}

export type GetConstituentIssuesResponse = {
  nextCursor: string | null
  results: ConstituentIssue[]
}

// The unified activity-feed shape (all variants, the discriminant enums, the
// response envelope) is the cross-service contract for
// GET /v1/contact-engagement/:id/activities, defined once in
// @goodparty_org/contracts/people/ContactActivity.schema and re-exported here
// so the many existing imports across this feature don't all need to change.
export type {
  ConstituentActivity,
  ConstituentActivityEvent,
  ConstituentPriorityAnswer,
  GetPersonPriorityAnswersResponse,
  PersonPriorityAnswer,
  ConstituentActivityEventType,
  ContactStatusField,
  DoorKnockConstituentActivity,
  GetIndividualActivitiesResponse,
  OutreachConstituentActivity,
  PhoneBankingConstituentActivity,
  PollConstituentActivity,
  RobocallConstituentActivity,
  StatusChangeConstituentActivity,
  TextConstituentActivity,
}

// OutreachConstituentActivity's data fields, aliased to their historical
// local names (outreachType/attributionSource render labels key off these).
export type OutreachChannel = OutreachType
export type OutreachAttributionSource = VoterOutreachAttributionSource

// GET /v1/contacts/list-detail (ENG-10706): demographics + reachable-by-channel
// counts + outreach history for one saved list, consumed by the list-detail
// page (task 08). Defined once in
// @goodparty_org/contracts/people/ListDetailContacts.schema and re-exported
// here so this feature's imports don't all need to change.
export type {
  ListDetailContactsResponse,
  ListDetailOutreachHistoryEntry,
  ListDetailReachability,
}
