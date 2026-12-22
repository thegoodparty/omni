'use client'

import { shortOutreachDate } from 'app/dashboard/outreach/v2/outreachDate.util'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FetchError } from 'ofetch'
import { Alert, AlertDescription, Input, Label, toast } from '@styleguide'
import { clientRequest } from 'gpApi/typed-request'
import { extractApiErrorInfo } from 'helpers/extractApiErrorInfo'
import { VOTER_READ_FAILURE_ERROR_CODES } from 'app/dashboard/contacts/crm/shared/constants'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { trackListCreated } from 'app/dashboard/contacts/crm/shared/trackListCreated.util'
import {
  outreachEventProps,
  outreachProduct,
  rememberLaunchSource,
  type OutreachFlowSource,
  type OutreachLaunchSource,
} from 'app/dashboard/outreach/util/outreachAnalytics'
import { ChannelBadge } from 'app/dashboard/outreach/v2/channelMeta'
import { GateBanner } from 'app/dashboard/outreach/v2/gate/GateBanner'
import { GateExplainerModal } from 'app/dashboard/outreach/v2/gate/GateExplainerModal'
import { useContextualPlanPitch } from 'app/dashboard/shared/plan/usePlanPitch'
import {
  EXPLAINER_COPY,
  planListGateCta,
} from 'app/dashboard/outreach/v2/gate/gateCopy'
import { ProGatePitch } from 'app/dashboard/outreach/v2/gate/ProGatePitch'
import { OutreachGate } from 'app/dashboard/outreach/v2/gate/OutreachGate'
import { useOutreachGate } from 'app/dashboard/outreach/v2/gate/useOutreachGate'
import { useLockedAtOpen } from 'app/dashboard/outreach/v2/gate/useLockedAtOpen'
import { useTeamOptions } from '../useTeamOptions'
import { OutreachFlowShell } from 'app/dashboard/outreach/v2/OutreachFlowShell'
import { PurposeStep } from 'app/dashboard/outreach/v2/PurposeStep'
import { outreachLandingStep } from 'app/dashboard/outreach/v2/landingStep'
import type {
  DoorKnockingDraftState,
  OutreachDetail,
  OutreachEventDetails,
} from '@goodparty_org/contracts'
import { createFlowDraft, updateFlowDraft } from 'helpers/createOutreachDraft'
import {
  DRAFT_AUTOSAVE_COPY,
  useDraftAutosave,
} from 'app/dashboard/outreach/v2/gate/useDraftAutosave'
import { BUILD_CITIZENS_PANEL_PURPOSE } from '@goodparty_org/contracts'
import { EventDetailsStep } from 'app/dashboard/outreach/v2/EventDetailsStep'
import {
  EVENT_DETAILS_TITLE,
  isEventInvite,
  useEventDetails,
} from 'app/dashboard/outreach/v2/eventDetails'
import { purposeForRecommendedVariant } from 'app/dashboard/outreach/v2/audience/recommendedListMapping.util'
import { CommunityInputQuestionStep } from 'app/dashboard/outreach/v2/CommunityInputQuestionStep'
import { Intro } from 'app/dashboard/outreach/v2/social/Intro'
import {
  builderFiltersFromRecommendation,
  intentForOutreachPurpose,
} from 'app/dashboard/outreach/v2/audience/recommendedListMapping.util'
import {
  transformVoterFileFiltersForBackend,
  type VoterFileFilters,
} from 'app/dashboard/contacts/crm/shared/voterFileFilterTransform.util'
import type { SupportStatusRollup } from 'app/dashboard/contacts/crm/shared/contacts-types'
import type { VotedStatus } from '@goodparty_org/contracts'
import { audienceEmptyMessage } from './emptiableCriteria'
import { withoutUnshadeableCriteria } from '../savedListFilters'
import { isDrawnTurf, type TurfDraft } from '../turfDrafts'
import { CAMPAIGN_TURFS_QUERY_KEY, TURFS_QUERY_KEY } from '../turfQueries'
import type { PrecinctOptionsResult } from 'app/dashboard/contacts/crm/wizard/usePrecinctOptions'
import { districtUnavailableMessage, packErrorMessage } from '../useVoterPack'
import { useDoorKnockingServeMode } from '../doorKnockingSurface'
import { TalkingPointsStep } from './TalkingPointsStep'
import {
  flowStage,
  MAX_CAMPAIGN_NAME_LENGTH,
  previousStage,
  purposeAsksQuestion,
  stageStep,
  stepperPosition,
  type CreateFlowStage,
  type CreateFlowStep,
  type ExtraPreDrawStage,
  type PreDrawStage,
} from './createFlowSteps'
import {
  DOOR_KNOCKING_PURPOSES,
  doorKnockingPurposeNameSuggestion,
  type DoorKnockingPurpose,
} from './doorKnockingPurposes'
import {
  SERVE_DOOR_KNOCKING_PURPOSES,
  serveDoorKnockingPurposeNameSuggestion,
  type ServeDoorKnockingPurpose,
} from './serveDoorKnockingPurposes'
import { WhoStep } from './WhoStep'
import { DrawStep } from './DrawStep'
import { CreateCampaignSuccess } from './CreateCampaignSuccess'
import type { SavedListOption } from './savedListOptions'
import type {
  DoorKnockingAddressPreviewResponse,
  DoorKnockingTurf,
  ProposalLink,
  RecommendedList,
  RecommendedListFilter,
  RecommendedListIntent,
  RecommendedListVariant,
} from '@goodparty_org/contracts'
import type { PolygonRing } from '../VoterMapCanvas'
import type { PolygonStats } from '../filterEngine'

import { overStopCap } from './stopCap'

export type { CreateFlowStep } from './createFlowSteps'

// The canvas emits an OPEN ring — the vertices as placed, first corner not
// repeated at the end — and `GeoJsonPolygonSchema` requires a closed one.
// Closing happens here, at the wire, rather than in the drawing session,
// because a closed ring on the canvas would draw its first vertex twice and
// give Undo a phantom corner to drop.
const closeRing = (ring: PolygonRing): PolygonRing => {
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (!first || !last) return ring
  return first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first]
}

// One turf the batch below actually bought, paired with the draft that asked
// for it. The pairing is what the assignment writes and the draft cleanup
// both read: a response carries no `clientId`, and the draft carries no
// envelope id, so neither half can find the other on its own.
interface CreatedTurf {
  draft: TurfDraft
  turf: DoorKnockingTurf
}
const CREATE_ERROR_FALLBACK =
  'Building the route failed — nothing was saved. Try again in a moment.'

// Every 4xx from the create endpoint is something the candidate can act on —
// an empty turf, one over the 150-stop cap, a spent daily routing budget — and
// each arrives with its own instruction, none of which is "try again in a
// moment". A 5xx is usually us or the vendor, where waiting really is the
// advice, and its message is usually meant for a log: "Route optimization
// returned an unidentifiable stop" tells a candidate nothing.
//
// The exception is a failed voter READ, which is a 5xx that explains itself.
// Building a route runs a people-db scan with a 60-second ceiling, and a
// district big enough to hit it gets a 504 whose message is "The voter query
// took too long to run. Narrow the audience and try again." — advice the
// candidate can act on, and the opposite of waiting. Flattening that into the
// fallback below is how a warehouse timeout came to look like a generic
// failure, so those two codes pass their message through on any status.
const toCreateErrorMessage = (error: unknown): string => {
  if (!(error instanceof FetchError)) return CREATE_ERROR_FALLBACK
  const { message, errorCode } = extractApiErrorInfo(error.data)
  if (!message) return CREATE_ERROR_FALLBACK
  if (errorCode && VOTER_READ_FAILURE_ERROR_CODES.includes(errorCode)) {
    return message
  }
  return (
    (error.status !== undefined && error.status < 500 && message) ||
    CREATE_ERROR_FALLBACK
  )
}

export type JoinSaveState = { pending: boolean; error: string | null }

interface CreateListFlowProps {
  step: CreateFlowStep
  filters: VoterFileFilters
  onFiltersChange: (filters: VoterFileFilters) => void
  // The hand-cut precinct selection. Beside `filters` rather than inside it
  // because precinct values are enumerated per district, so the boolean pill
  // draft has no key to hold them — the draft carries only the `precincts`
  // MARK, for the map's unshadeable disclosure. Owned by the page for the
  // same reason `filters` is: the address preview is assembled up there.
  precincts: string[]
  onPrecinctsChange: (value: string[]) => void
  // "Voted in election" (Win only), beside `filters` for the same reason as
  // precincts. Unlike them it is seeded from a picked list or an accepted
  // recommendation, because the who step shows it as pills: what is ticked is
  // what the preview and the create apply.
  votedStatus: VotedStatus[]
  onVotedStatusChange: (value: VotedStatus[]) => void
  precinctOptions: PrecinctOptionsResult
  onStepChange: (step: CreateFlowStep) => void
  onClose: () => void
  // Where the flow was opened from, for its stage events and the Pro gate.
  source: OutreachFlowSource
  // The pack's bounding box, framed by the draw step's static-map preview
  // card. Null while the pack decodes; the preview omits the image in that
  // window rather than rendering against no rect.
  districtBounds: [[number, number], [number, number]] | null
  // District-wide households matching the filter draft. Honest only before a
  // polygon exists — once one is drawn, everything the draw step reports comes
  // off turfStats instead.
  districtHouseholds: number
  // Whether the count above has an answer yet. It is arithmetic over the pack,
  // not a server call, so it reads 0 for as long as the district takes to
  // download — and this sheet is drawn over the map region that would otherwise
  // have said so.
  districtHouseholdsPending: boolean
  districtHouseholdsFailed: boolean
  // Distinct from failed: there is no request to wait on and no retry to
  // offer, so the step says what is actually wrong instead of asking for a
  // refresh that changes nothing.
  districtUnavailable: boolean
  // The audience resolves to nobody before any shape is drawn, proven against
  // Postgres rather than estimated from the pack (`audienceCheckQueryOptions`).
  //
  // This is the one count on the step the pack genuinely cannot produce. The
  // three criteria that can empty a list — support status, previous outreach,
  // contacts made — are exactly the ones the pack has no plane for, so a list
  // cut by them shades as the whole district and `districtHouseholds` reports
  // the district. The old failure followed from that: Continue was enabled by a
  // number that had ignored the filters, the boundary was drawn and named, and
  // the create refused at the end with a message about the boundary.
  //
  // False while the check is pending or failed, deliberately — see the surface.
  audienceEmpty: boolean
  // The who step's list picker, with the parenthesised district counts the
  // canvas puts beside each row. Empty until the saved lists resolve; the step
  // still offers All Contacts, which is the default anyway.
  savedLists: SavedListOption[]
  allContactsHouseholds: number | null
  ring: PolygonRing | null
  // In-polygon counts for the drawn shape, computed by the page from the pack.
  // The estimate: instant on every ring change, and a superset, since the pack
  // carries no addresses and cannot shade by every filter a list applies.

  // gp-api's answer for the shape the candidate asked about — the addresses
  // themselves, and the exact counts that come with them. Non-null only while
  // it describes the ring currently on screen, and when it is non-null it is
  // what this step reports: the estimate above becomes the loading
  // state for it rather than a second figure beside it.
  addressPreview: DoorKnockingAddressPreviewResponse | null
  previewPending: boolean
  previewFailed: boolean
  // Asked for, answered, and then a vertex moved. The answer describes a
  // boundary that is no longer on screen, so it is not shown and not counted.
  previewStale: boolean
  // Ask / stop asking / ask again. The page owns the request for the same
  // reason it owns Undo, and because a shut panel must never pay for a scan of
  // people-db.
  onShowAddresses: () => void
  onHideAddresses: () => void
  onRetryAddresses: () => void
  // Boundary points placed so far. `ring` only exists from three points, so
  // this is the only thing that knows there is a one- or two-point shape to
  // undo — and it counts adds, not drags, which never change the total.
  drawPointCount: number
  // Drop the most recently placed vertex. Threaded through to the drawing
  // surface's Undo button, which only renders when there is a point to drop
  // (see DrawFullScreen).

  // Whether the map is uncovered and being drawn on. It lives on the page
  // beside the draw tokens, not here, because it decides what the CANVAS is
  // doing: the shielded preview window on this step and the live drawing
  // surface are the same map in two states, and the map outlives this panel.
  drawFullScreen: boolean
  // `origin` is the rectangle the press came from, when there was one —
  // the draw step's preview card. The page animates the map out of it.
  onDrawFullScreenChange: (full: boolean, origin?: DOMRect) => void
  // What covers the bottom of the map, so the drawing surface's hint and
  // count pill clear it by the same number the zoom cluster does. The page
  // owns it because the turf panel reports it there.

  // Throw the drawn boundary away and open a fresh drawing session on the same
  // map. What "Discard this turf?" means: the canvas keeps the session live
  // behind the draw step's shield, so a discard that merely cleared would leave
  // a map nothing can be drawn on next time the surface opens.
  onRestartDrawing: () => void
  // The whole chain committed: turf, route and outreach envelope all exist.
  // Carries the created row because the page opens the walk on it directly.
  // One turf's Start knocking, from the success screen. This is the press
  // that will buy the route once the walk-or-drive prompt exists.
  // The anchor rides along so the page can send the walk's exit to this
  // campaign's details drawer rather than back to a success screen that is
  // a one-time confirmation.
  onStartKnocking: (
    turf: DoorKnockingTurf,
    anchorOutreachId: number | null,
  ) => void
  // Hides the Win-only filters, same contract as the CRM wizard's
  // VoterFileStep. A prop rather than a context read so this stays a plain
  // presentational flow and its tests don't need an organization provider.
  isServeOrg: boolean
  // Selected filter option keys the map preview can't narrow by, so the drawn
  // The organization the recommendations are asked for, purely as a cache-key
  // segment. A prop rather than a `useOrganization()` read for the same
  // reason as `isServeOrg` above.
  orgSlug: string | undefined
  // A saved list the candidate arrived on `?listId=` with, from the outreach
  // hub's door-knocking tile. Undefined is the ordinary flow.
  preselectedListId?: number
  // Reported once the arrival has actually been applied, so the page above can
  // spend it. This flow is unmounted every time the create surface closes, so
  // it cannot remember on its own that the id has already been used.
  onPreselectApplied?: () => void
  // A recommendation the candidate arrived on `?recommended=` with, from a
  // voter data page card that is not a saved list yet. Asked for on this
  // channel (so it carries its precinct cut) and applied exactly as tapping
  // its card would; reported the same way the list above is.
  preselectedRecommendedVariant?: RecommendedListVariant
  onRecommendedPreselectApplied?: () => void
  // The purpose a link carried. With its list
  // (`preselectedListId`) the flow lands on the talking points, drafted for
  // it, the way a text from a chat card lands on its message.
  initialPurpose?: ServeDoorKnockingPurpose
  // The question a priority card carried for the community input purpose,
  // so that purpose arrives answered rather than asking it again.
  initialQuestion?: string
  // The civic panel invite's talking points, for a short group's walk.
  initialTalkingPoints?: string
  // A campaign copied from its history row: its name and talking points.
  // Its list rides `preselectedListId`; its turfs are never copied.
  duplicateOf?: { name: string; talkingPoints: string }
  // Which saved list the who step is currently attached to. The draft is
  // booleans, and a list's support-status, activity and precinct clauses are
  // not, so the surface above cannot assemble the address-preview request from
  // `filters` alone. The id travels rather than the clauses because the
  // surface already holds the picker's rows, and resolving a list in two
  // places is two chances to disagree about what it carries.
  //
  // An ACCEPTED recommendation has no such row to resolve — it is a list that
  // does not exist yet — so its own two non-boolean clauses travel by value
  // beside the id. Without them the preview asks about the whole district
  // inside the ring while the list being built is supporters-only in a
  // handful of precincts, and the draw step prints that district figure as
  // the count the paid route is built from.
  onSelectedListChange?: (
    listId: number | null,
    recommendedCriteria: RecommendedCriteria,
  ) => void
  // The turfs already in this campaign, or undefined for a solo (self-
  // anchored) create. Two things read it: the confirm step's name default
  // (`Turf N` where N is `siblingTurfs.length + 1`), and the color picker's
  // recorded colours (siblings already carrying a hue mean the picker's
  // default lands on a different slot). Empty array means "campaign known,
  // no siblings" and reads as N=1, same as undefined; the distinction is
  // whether we're joining a campaign vs. anchoring a fresh one, and the
  // create body carries the id below to say so.
  siblingTurfs?: DoorKnockingTurf[]
  // The anchor Outreach id this new turf should join, threaded straight
  // onto the create body. Omitted for a solo turf (the row becomes its own
  // campaign anchor, matching how a solo campaign already looks). Arrives
  // from `?campaignOutreachId=` on the URL — the drawer's "Add another
  // turf" affordance is what sets it.
  campaignOutreachId?: number
  // The campaign-plan task the walk was started from. Rides on a new
  // campaign's anchor turf only, so the task is marked done once.
  trackerTaskId?: string
  // Joining a campaign only: bumped by the page when the drawing panel's
  // Save is pressed with turfs on it, and the write's state reported back
  // so the panel can say it is saving or why it failed.
  joinSaveRequest?: number
  onJoinSaveStateChange?: (state: JoinSaveState) => void
  // A chat card's link (`?proposalKey=` and friends). Rides on the create of
  // a new campaign's anchor turf only: whole on Serve, so the walk puts that
  // card's check out, and the key alone on Win.
  proposalLink?: ProposalLink
  // The agent surface that opened the flow, for the Outreach events.
  launchSource?: OutreachLaunchSource
  // The turfs cut in this sitting, in the order they were cut. One campaign
  // holds all of them, and the route step's press buys a route for each.
  //
  // Nothing here commits one — a turf becomes a draft the moment its ring is
  // valid, which only the page can see. See `CreateListSurfaceProps`.
  turfDrafts: TurfDraft[]
  // The pack's stops/doors/people per draft, keyed by `clientId`. Absent
  // means the pack has not answered for that boundary yet.
  draftStats: Map<string, PolygonStats>
  // Reopening the drawing surface on one turf, from its card. Naming,
  // colouring and assigning a turf all happen in the surface's own panel
  // now, which the page mounts — so this seam carries only the two things
  // the STEP can do to a turf: open it, or drop it.
  onSelectDraft: (clientId: string) => void
  onRemoveDraft: (clientId: string) => void
  // A paid campaign (Win Pro or Team, every Serve office): the flow saves as
  // a draft on each step and on Exit, and Create outreach deletes it.
  savesDrafts?: boolean
  // The saved draft this flow reopens. The page has already put its
  // audience pills and turfs back; the rest of its answers land here.
  resumeDraft?: OutreachDetail | null
}

// The clauses an accepted recommendation carries that the who step's boolean
// pill draft has no plane for. Same three-way split as
// `savedListUnshadeableCriteria`, minus activity conditions, which no
// recommendation produces.
export interface RecommendedCriteria {
  precincts: string[]
  supportStatus: SupportStatusRollup[]
}

// The design's stage copy, verbatim (Door knocking 3.0, `renderDkFlow`'s
// `header`). Rendered in the BODY as the shared `intro()` block — channel
// badge, then the title, then the caption — which is where every other
// outreach channel puts it and where the design puts it: the sheet header
// carries only the back button and the stepper.
//
// `success` is absent: it draws no header at all, so it has no title or
// caption to store.
const STAGE_META: Record<
  Exclude<CreateFlowStage, 'success'>,
  { title: string; caption: string }
> = {
  purpose: {
    title: 'What do you want to do?',
    caption: 'Pick a goal so we can shape the right door knocking list.',
  },
  details: {
    title: EVENT_DETAILS_TITLE,
    caption: "We'll put these in your talking points.",
  },
  // Reached only from the community_input purpose, which both products carry
  // (Win's "Hear from voters", Serve's community input), so the copy names
  // neither voters nor constituents.
  question: {
    title: 'What do you want to learn?',
    caption: 'One clear question, in the words you would say out loud.',
  },
  who: {
    title: 'Who do you want to reach?',
    caption: 'Select a list or create a new list.',
  },
  draw: {
    title: 'Where do you want to knock?',
    caption: 'Draw one or more turfs on the map to build your knocking routes.',
  },
  name: {
    title: 'What do you want to call this outreach?',
    caption: "You'll find it by this name in your outreach history.",
  },
  points: {
    title: 'What will you say?',
    // The framing the whole feature rests on, and the reason there is no tone
    // control: these are notes a canvasser glances at and puts in their own
    // words, not lines to recite. The step renders no heading of its own —
    // this block is every stage's, and two stacked title/caption pairs is
    // what the points step briefly had.
    caption:
      'Notes for this list to say in your own words, not a script to read out.',
  },
}

// A civic panel invite arrives with its points written, so the step asks for
// a review rather than a draft.
const LIST_COUNT_ERROR_MESSAGE =
  'We couldn’t get this list’s size. Pick another list or try again.'

const CIVIC_PANEL_POINTS_META = {
  title: 'Do these talking points sound right?',
  caption:
    'Notes to say at each door, in your own words. Edit anything you like.',
}

// The purpose union across both rails this one route serves — same
// convention as PhoneBankingFlow's PhoneBankingFlowPurpose.
type CreateFlowPurpose = DoorKnockingPurpose | ServeDoorKnockingPurpose

// What a draft is called before the candidate names it, when its purpose
// suggests no name ("Something else").
const DRAFT_FALLBACK_NAME = 'Door knocking'

export default function CreateListFlow({
  step,
  filters,
  onFiltersChange,
  precincts,
  onPrecinctsChange,
  votedStatus,
  onVotedStatusChange,
  precinctOptions,
  onStepChange,
  onClose,
  source,
  districtBounds,
  districtHouseholds,
  districtHouseholdsPending,
  districtHouseholdsFailed,
  districtUnavailable,
  audienceEmpty,
  savedLists,
  allContactsHouseholds,
  ring,
  drawPointCount,
  drawFullScreen,
  onDrawFullScreenChange,
  onStartKnocking,
  isServeOrg,
  orgSlug,
  preselectedListId,
  onPreselectApplied,
  preselectedRecommendedVariant,
  onRecommendedPreselectApplied,
  initialPurpose,
  initialQuestion,
  initialTalkingPoints,
  duplicateOf,
  onSelectedListChange,
  siblingTurfs,
  campaignOutreachId,
  trackerTaskId: trackerTaskIdProp,
  joinSaveRequest = 0,
  onJoinSaveStateChange,
  proposalLink,
  launchSource,
  turfDrafts,
  draftStats,
  onSelectDraft,
  onRemoveDraft,
  savesDrafts = false,
  resumeDraft = null,
}: CreateListFlowProps) {
  const queryClient = useQueryClient()
  const serveMode = useDoorKnockingServeMode()
  // A civic panel short group's walk (useReachList): the goal and the list
  // are known, so the flow is the talking points and the map. The campaign
  // takes the list's name. Latched: the page spends the carried list and
  // purpose once the list is applied, before the points are reviewed.
  const invitedNow =
    serveMode &&
    initialPurpose === BUILD_CITIZENS_PANEL_PURPOSE &&
    preselectedListId !== undefined
  const [civicPanelInvite, setCivicPanelInvite] = useState(invitedNow)
  if (invitedNow && !civicPanelInvite) setCivicPanelInvite(true)
  // The roster the cards name an assignee from. Shares a cache key with the
  // drawing surface's own read, so the two cost one request between them.
  const teamOptions = useTeamOptions(orgSlug)
  // Draft id -> the canvasser's name, for the cards on the step behind the
  // drawing surface. An assignee whose membership has gone (removed from the
  // org between the pick and the save) drops out of the map rather than
  // printing a bare id, and the save still posts the assignment — gp-api is
  // the authority on whether that user may hold one.
  // The turfs with a boundary, which is not the same set as the turfs.
  // Undoing a committed turf back below three corners keeps the draft — its
  // colour and canvasser are the candidate's work — but leaves it with no
  // shape, and nothing here may treat one of those as buyable: the create
  // body's `geoPoly` needs a closed ring of at least four positions, so a
  // boundary-less turf would be a guaranteed 400 on a paid press.
  const drawnDrafts = useMemo(
    () => turfDrafts.filter(isDrawnTurf),
    [turfDrafts],
  )
  // Drawing more turfs into a campaign that already exists, from its drawer.
  // The flow opens on the drawing surface and never shows the questions
  // before it: the new turfs take the campaign's audience, purpose and card
  // server-side, so this flow has no answers of its own to send.
  const joining = campaignOutreachId !== undefined
  // Re-asked HERE rather than trusted from the drawing surface, which is
  // where the candidate was last told. Stepping back to the who step and
  // widening the audience rewrites every committed turf's stop count, so a
  // shape that was under the cap when it was cut is not necessarily under
  // it now — and this is the press that pays for the route.
  const overCapDrafts = useMemo(
    () =>
      drawnDrafts.filter(
        (draft) => overStopCap(draftStats.get(draft.clientId)) !== null,
      ),
    [drawnDrafts, draftStats],
  )

  const resumed =
    resumeDraft?.draftState?.channel === 'doorKnocking'
      ? resumeDraft.draftState
      : null
  // "Finish outreach" links carry no task, so a reopened draft keeps its own.
  const trackerTaskId =
    trackerTaskIdProp ?? resumeDraft?.trackerTaskId ?? undefined
  const [name, setName] = useState(resumed?.name ?? duplicateOf?.name ?? '')
  // The two pre-draw stages the orchestrator cannot see: its `filters` step is
  // this flow's purpose → who phase, and which of the two is on screen is
  // nobody else's business. Survives Back from the draw step because this
  // component stays mounted for the whole flow.
  // A carried-in recommendation opens on the who stage with the goal its
  // intent maps onto: the candidate answered that question by picking the
  // card. Initial state, not an effect — this component mounts fresh on
  // every open, and Serve never carries one (the endpoint refuses it).
  const carriedPurpose = duplicateOf
    ? 'custom'
    : initialPurpose && serveMode
      ? initialPurpose
      : preselectedRecommendedVariant !== undefined && !serveMode
        ? purposeForRecommendedVariant(preselectedRecommendedVariant)
        : null
  // A carried purpose that asks a question opens on it unless the question
  // came with it: a blank one would 400 at the create.
  const carriedQuestion =
    carriedPurpose && purposeAsksQuestion(carriedPurpose)
      ? (initialQuestion?.trim() ?? '')
      : ''
  const [preDrawStage, setPreDrawStage] = useState<PreDrawStage>(
    resumed
      ? resumed.stage === 'details' || resumed.stage === 'question'
        ? resumed.stage
        : 'who'
      : carriedPurpose
        ? isEventInvite(carriedPurpose)
          ? 'details'
          : purposeAsksQuestion(carriedPurpose) && carriedQuestion === ''
            ? 'question'
            : 'who'
        : 'purpose',
  )
  const [question, setQuestion] = useState(
    resumed?.communityInputQuestion ?? carriedQuestion,
  )
  const [purpose, setPurpose] = useState<CreateFlowPurpose | null>(
    resumed ? (resumed.purpose as CreateFlowPurpose) : carriedPurpose,
  )
  const eventDetails = useEventDetails({
    enabled: isEventInvite(purpose),
    isServe: serveMode,
    ...(resumed?.event && { proposed: resumed.event }),
  })
  const withDetails = isEventInvite(purpose)
  // The goal cards and the name they suggest are the surface's answer: Serve
  // carries its own vocabulary (no election mechanics), and door knocking has
  // ONE route for both rails, so this is the only place the two can differ.
  // The civic panel invite only goes out in the managed panel's texts.
  const purposes = (
    serveMode ? SERVE_DOOR_KNOCKING_PURPOSES : DOOR_KNOCKING_PURPOSES
  ).filter(({ id }) => id !== BUILD_CITIZENS_PANEL_PURPOSE)
  const purposeNameSuggestion = serveMode
    ? serveDoorKnockingPurposeNameSuggestion
    : doorKnockingPurposeNameSuggestion
  // The recommended-lists intent this purpose maps onto
  // (docs/features/recommended-lists.md) — null for `custom`, which gets no
  // recommendation, and null for the whole Serve surface.
  //
  // `!serveMode` is not belt-and-braces: recommended lists are Win-only (the
  // endpoint 400s an eo- org outright) and door knocking is ONE route serving
  // both rails, so the purpose slug alone cannot tell them apart — an elected
  // official picking "Introduce myself" reads as `introduce` exactly as a
  // candidate's does. Without this a Serve session fires a call the endpoint
  // refuses. `PhoneBankingFlow` gates the same map on the same reasoning,
  // from its own Win/Serve discriminator; this is the third surface to need
  // it.
  //
  // The cast rides on that same gate: `!serveMode` is what makes this purpose
  // a member of the Win vocabulary, which is the only one an intent exists
  // for.
  const recommendedListIntent =
    !serveMode && purpose
      ? intentForOutreachPurpose(purpose as DoorKnockingPurpose)
      : null
  // Null means the whole contact universe.
  const [savedListId, setSavedListId] = useState<number | null>(
    resumed?.savedListId ?? null,
  )
  // Whether the candidate has actively picked an audience yet. Distinct
  // from `savedListId === null`, which is ambiguous — that could mean
  // "nothing picked" or "picked All contacts". The who-step trigger and
  // the Continue button both need to differentiate, so this is flipped
  // true by every writer of `savedListId` (the picker's own click, the
  // recommendation accept, the `?listId=` preselect below) through
  // `selectList`.
  const [hasPickedAudience, setHasPickedAudience] = useState(
    resumed?.audiencePicked ?? false,
  )
  // The who step's two faces and its panel. Held here rather than in the step
  // so that a step back from `draw` returns to the face the candidate left —
  // someone who cut a custom audience and pressed Back means to edit those
  // pills, not to be shown the list picker again.
  const [buildingList, setBuildingList] = useState(
    resumed?.buildingList ?? false,
  )
  const [listOpen, setListOpen] = useState(false)
  // The turfs the create actually wrote, held for the success screen, which
  // lists them with their own counts and a knock control each.
  //
  // ACCUMULATED across presses, because a partial batch leaves the flow on
  // the draw step with the turfs that failed still in the list: the retry's
  // own success would otherwise name only what the second press bought, and
  // the campaign would look like it had lost the turfs it started with.
  const [createdTurfs, setCreatedTurfs] = useState<DoorKnockingTurf[] | null>(
    null,
  )

  // The talking points the canvassers will read: free text, which a fresh
  // draft fills with bullets and the candidate may reshape however they like.
  const [talkingPoints, setTalkingPoints] = useState(
    resumed
      ? resumed.talkingPoints
      : duplicateOf
        ? duplicateOf.talkingPoints
        : civicPanelInvite
          ? (initialTalkingPoints ?? '')
          : '',
  )
  // Whether the field holds unmodified AI output or text the candidate typed.
  // It decides whether a regenerate is allowed to send the current text as
  // `previousDraft`. Once they have edited, their own words are not something
  // the model should be told to diverge from — an explicit Regenerate still
  // sends it, since that is the candidate asking to discard what is on
  // screen.
  // The civic panel invite's points are handed over written, so they are
  // never drafted over.
  const [pointsManuallyEdited, setPointsManuallyEdited] = useState(
    resumed
      ? resumed.pointsEdited
      : duplicateOf
        ? Boolean(duplicateOf.talkingPoints)
        : civicPanelInvite && Boolean(initialTalkingPoints),
  )
  const [instructions, setInstructions] = useState(resumed?.instructions ?? '')
  // A reopened draft's points are the ones it saved, never re-drafted on
  // arrival at the step.
  const keepResumedPointsRef = useRef(
    Boolean(resumed?.talkingPoints || duplicateOf?.talkingPoints),
  )
  // Discards a response that arrives after a newer request was fired, so a
  // slow first draft cannot overwrite a fast regenerate.
  const draftRequestRef = useRef(0)
  // Whether the last draft call was an Improve, so Try again repeats the
  // kind of call that failed (a Regenerate or an Improve) with what is on
  // screen now, such as instructions edited since.
  const lastDraftWasImproveRef = useRef(false)

  // A recommendation accepted as a brand-new list carries clauses the who
  // step's boolean pill draft has no plane for — precincts and support
  // status, the same two the picker's saved lists already ride outside
  // `filters` (`savedListUnshadeableCriteria`). Door knocking is the one
  // channel whose recommendation carries a precinct filter
  // (docs/features/recommended-lists.md), so these are spent at create time
  // in the `save` mutation below rather than expressed as pills. Cleared
  // whenever the draft stops being that recommendation: a real saved list is
  // picked, or a pill is hand-edited.
  const [recommendedPrecincts, setRecommendedPrecincts] = useState<string[]>(
    resumed?.recommendedPrecincts ?? [],
  )
  const [recommendedSupportStatus, setRecommendedSupportStatus] = useState<
    SupportStatusRollup[]
  >(resumed?.recommendedSupportStatus ?? [])
  const [recommendedMeta, setRecommendedMeta] = useState<{
    variant: RecommendedListVariant
    intent: RecommendedListIntent
    filter: RecommendedListFilter
    // Reported on the accept event rather than re-derived: these are the
    // figures the candidate actually saw on the card.
    count: number
    voteGoalShare?: number
  } | null>(null)
  const clearRecommendedDraft = useCallback(() => {
    setRecommendedPrecincts([])
    setRecommendedSupportStatus([])
    setRecommendedMeta(null)
  }, [])

  // Choosing a list is two writes that have to happen together: the id here,
  // and the list's own filters lifted into the page's draft so the pills and
  // the map say what the list says. Named once because there are now two ways
  // to choose one — the who step's select, and the `?listId=` preselect below
  // — and a second copy of the pair is a second chance for them to diverge.
  const selectList = useCallback(
    (listId: number | null) => {
      setHasPickedAudience(true)
      setSavedListId(listId)
      clearRecommendedDraft()
      // A picked list brings its own precinct clause through
      // `savedListUnshadeableCriteria`, so a hand-cut selection left standing
      // would narrow the preview by precincts the list never names.
      onPrecinctsChange([])
      const list =
        listId === null
          ? undefined
          : savedLists.find((row) => row.id === listId)
      onVotedStatusChange(list?.votedStatus ?? [])
      onFiltersChange(list?.filters ?? {})
    },
    [
      onFiltersChange,
      onPrecinctsChange,
      onVotedStatusChange,
      savedLists,
      clearRecommendedDraft,
    ],
  )

  // A recommendation that already exists as a saved list selects that list
  // instead of creating a duplicate (reusing `selectList`'s own side
  // effects), matching the pattern the other outreach channels' audience
  // step already applies. A brand-new one prefills the pill draft plus the
  // precinct/support-status carry, and stays on this step — the candidate
  // still presses Continue, exactly as picking a saved list does.
  const applyRecommendation = useCallback(
    (recommendation: RecommendedList) => {
      // Matched against the picker's own rows before it is trusted, exactly
      // as the `?listId=` preselect below is: `existingFilterId` is resolved
      // server-side against this org's saved filters, but a row deleted in
      // the CRM between the recommendations query and the tap would leave
      // `selectList` pointing the picker at a list that is not there — and
      // `selectList` reads that row for the draft's own filters, so a miss
      // silently seeds an EMPTY audience. Falling through builds the list
      // instead, which is what the recommendation described anyway.
      const existingRow =
        recommendation.existingFilterId === null
          ? undefined
          : savedLists.find(
              (list) => list.id === recommendation.existingFilterId,
            )
      if (recommendation.existingFilterId !== null && existingRow) {
        // This branch never reaches the create below, so without its own
        // event an accept of a recommendation the candidate has taken
        // before is invisible. `modified` is false by construction —
        // nothing was submitted, so gp-api has nothing to diff.
        trackEvent(EVENTS.Outreach.RecommendedList.Accepted, {
          variant: recommendation.variant,
          channel: 'doorKnocking',
          medium: 'doorKnocking',
          intent: recommendation.intent,
          count: recommendation.count,
          voteGoalShare: recommendation.voteGoalShare,
          modified: false,
          reusedExistingList: true,
        })
        selectList(existingRow.id)
        return
      }
      const precincts = recommendation.filter.precincts ?? []
      const supportStatus = recommendation.filter.supportStatus ?? []
      setHasPickedAudience(true)
      setSavedListId(null)
      // Its own precinct clause rides in `recommendedPrecincts` below, so
      // the hand-cut one goes with the draft it belonged to.
      onPrecinctsChange([])
      // The boolean MARKS beside the pill draft, exactly as
      // `savedListFilterKeys` leaves them for a picked list: they narrow
      // nothing (`transformVoterFileFiltersForBackend` only emits option
      // keys, so they never reach a create body) and exist so the page's
      // `unpreviewableFilterKeys` can name them in the disclosure. Without
      // them a precinct-restricted recommendation previews as the whole
      // district with nothing on screen saying why.
      onFiltersChange({
        ...builderFiltersFromRecommendation(recommendation.filter),
        ...(precincts.length ? { precincts: true } : {}),
        ...(supportStatus.length ? { supportStatus: true } : {}),
      })
      setRecommendedPrecincts(precincts)
      setRecommendedSupportStatus(supportStatus)
      // Its "not yet voted" screen shows as the who step's own pills.
      onVotedStatusChange(recommendation.filter.votedStatus ?? [])
      setRecommendedMeta({
        variant: recommendation.variant,
        // The variant's own intent, not this flow's purpose: a recommendation
        // carried in from the voter data page belongs to whichever intent the
        // registry says, whatever goal the candidate picked here.
        intent: recommendation.intent,
        filter: recommendation.filter,
        count: recommendation.count,
        voteGoalShare: recommendation.voteGoalShare,
      })
    },
    [
      onFiltersChange,
      onPrecinctsChange,
      onVotedStatusChange,
      selectList,
      savedLists,
    ],
  )

  // A list carried in from the outreach hub's door-knocking tile, so "start a
  // walk from this list" arrives with it already picked instead of asking for
  // it again.
  //
  // It waits for the picker's own rows rather than trusting the param, which
  // is what makes every bad id degrade to the ordinary flow rather than to a
  // picker pointing at a row that isn't there: an id that is malformed,
  // deleted, archived or another org's simply never matches, because these
  // rows come from this org's `GET /v1/voters/voter-file/filters`. The ref
  // makes it a seed and not a binding — pick something else and the arrival
  // is spent, not re-applied when the lists refetch.
  //
  // The ref only covers this mount, and closing the flow unmounts it while
  // `?listId=` stays in the address bar, so the page above is told the moment
  // the id is used. Without that, dismissing and pressing Create list again
  // would keep snapping back to the carried list, and a candidate who arrived
  // from the hub could never start a clean flow without leaving the page.
  const preselectApplied = useRef(false)
  useEffect(() => {
    if (preselectApplied.current || preselectedListId === undefined) return
    if (!savedLists.some((list) => list.id === preselectedListId)) return
    preselectApplied.current = true
    selectList(preselectedListId)
    onPreselectApplied?.()
    // With the purpose answered too, the talking points are next. A purpose
    // that asks something first (an event's details, a question) still asks,
    // unless the question came with it.
    const landing = outreachLandingStep({
      purposeSettled:
        initialPurpose !== undefined &&
        serveMode &&
        !isEventInvite(initialPurpose) &&
        (!purposeAsksQuestion(initialPurpose) ||
          Boolean(initialQuestion?.trim())),
      audienceSettled: true,
      messageSettled: false,
    })
    if (landing === 'message') onStepChange('points')
  }, [
    preselectedListId,
    savedLists,
    selectList,
    onPreselectApplied,
    initialPurpose,
    initialQuestion,
    serveMode,
    onStepChange,
  ])

  // Reported from the state rather than from each of the three places that
  // writes it — the picker, the preselect, and the two ways of leaving a list
  // behind. A fourth writer is easy to add and easy to forget to announce,
  // and the surface above pays for a missed one by previewing an audience the
  // list would not knock.
  // Memoised so the report below fires only when one of the two actually
  // changes: the surface stores what it is handed, and a fresh object every
  // render would set state every render.
  const recommendedCriteria = useMemo(
    () => ({
      precincts: recommendedPrecincts,
      supportStatus: recommendedSupportStatus,
    }),
    [recommendedPrecincts, recommendedSupportStatus],
  )
  useEffect(() => {
    onSelectedListChange?.(savedListId, recommendedCriteria)
  }, [savedListId, recommendedCriteria, onSelectedListChange])

  const stage = flowStage(step, preDrawStage)
  // The community-input purpose asks one extra thing, which inserts a stage
  // and makes the path six long.
  const asksQuestion = purposeAsksQuestion(purpose)

  // Which of the two optional pre-draw stages this purpose asks for. One
  // value rather than two flags because the path has one slot: an event
  // invite and a community-input effort are different purposes, so they can
  // never both be in play, and `previousStage` needs to know WHICH one to
  // step back through rather than merely that there is one.
  const extraStage: ExtraPreDrawStage | null = withDetails
    ? 'details'
    : asksQuestion
      ? 'question'
      : null

  // Recommendations render in the who step's list-picker face only — the
  // same "picker mode, above the saved lists" placement Task 8 used for the
  // other channels' shared audience step.
  // Milestone 2's in-flow gate. A free campaign saves no draft (a paid one
  // does, as it goes), so the gate stands in front of a press rather than
  // behind a saved row. The page admits a free campaign, because
  // the four map reads it needs are open to one.
  //
  // **It now guards a press that spends nothing, and that is deliberate for
  // this round.** The Geoapify spend moved to the first knock, which is a
  // dialog — and a dialog is not a surface the gate's own full-sheet
  // screens can mount in. Create outreach is the last press before the
  // money and the only one with a sheet around it, so a free candidate
  // meets Pro exactly where they always did rather than building a campaign
  // that dead-ends at the door. gp-api refuses the buy without Pro either
  // way (`assertProAccess` on `POST turfs/:id/route`), so this is about
  // where the candidate is told, not about what is enforced. Moving it onto
  // the knock press is the follow-up.
  const gate = useOutreachGate('door')
  const planPitch = useContextualPlanPitch()
  const lockedAtOpen = useLockedAtOpen(true, gate)
  const [gateOpen, setGateOpen] = useState(false)
  // WHICH gesture opened the gate. The banner rides every step but the draw,
  // so its explainer can open the gate from any of them, with Build route
  // still several steps away — finishing there must not buy a route the
  // candidate never pressed for.
  const [gateOrigin, setGateOrigin] = useState<'build' | 'explainer' | null>(
    null,
  )
  // The label of the button that opened the gate, for Flow Started.
  const [gateCta, setGateCta] = useState<string | undefined>(undefined)
  const [explainerOpen, setExplainerOpen] = useState(false)
  // Flag on, a free candidate's Create outreach opens the Pro pitch as a
  // dialog over the draw step, and only its Join opens the wizard.
  const [pitchOpen, setPitchOpen] = useState(false)
  const proPitchGate = planPitch.enabled && gate.requirement === 'pro'

  const exitGate = (): void => {
    setGateOpen(false)
    setPitchOpen(false)
    setGateOrigin(null)
  }

  const openGateFromExplainer = (): void => {
    setGateOrigin('explainer')
    setGateCta(EXPLAINER_COPY.ctaJoin)
    setGateOpen(true)
  }

  const recommendationsVisible = stage === 'who' && !buildingList
  const recommendationsQuery = useQuery({
    // Keyed on the org even though this flow is unmounted on every org switch
    // (it opens from the current org's outreach hub, per
    // `door-knocking/CLAUDE.md`): the react-query cache is global and
    // outlives the unmount by `gcTime`, so an org-less key would hand the
    // next org the previous one's cards for the render before the refetch
    // lands. Matches useOutreachAudience's key.
    queryKey: ['door-knocking-recommendations', orgSlug, recommendedListIntent],
    queryFn: async () => {
      const { data } = await clientRequest(
        'GET /v1/campaigns/mine/recommended-lists',
        {
          channel: 'doorKnocking',
          // Guarded by `enabled` below.
          intent: recommendedListIntent ?? undefined,
        },
      )
      return data
    },
    enabled: recommendationsVisible && recommendedListIntent !== null,
    staleTime: 0,
  })

  // The carried-in recommendation, asked for on this channel so it arrives
  // with door knocking's precinct cut rather than the global universe the
  // voter data page showed. Fetched from mount rather than from the who step
  // — the candidate already saw it, and waiting on a warehouse aggregate here
  // would be waiting twice. Serve never asks: the endpoint refuses an eo- org.
  const preselectedRecommendationQuery = useQuery({
    queryKey: [
      'door-knocking-preselected-recommendation',
      orgSlug,
      preselectedRecommendedVariant,
    ],
    queryFn: async () => {
      const { data } = await clientRequest(
        'GET /v1/campaigns/mine/recommended-lists',
        {
          channel: 'doorKnocking',
          // Guarded by `enabled` below.
          variant: preselectedRecommendedVariant,
        },
      )
      return data[0] ?? null
    },
    enabled: !serveMode && preselectedRecommendedVariant !== undefined,
    refetchOnWindowFocus: false,
    // Always refetch on mount: whether the list exists yet can change
    // between opens, and the carried copy below waits for the fresh one.
    staleTime: 0,
  })
  // Only a fresh copy: the cache outlives this flow, and a copy fetched
  // before the list was saved still says existingFilterId null — applied
  // during the refetch, it built the same list a second time.
  const preselectedRecommendation = preselectedRecommendationQuery.isFetching
    ? null
    : (preselectedRecommendationQuery.data ?? null)
  // Held here the moment it arrives, so the card is on screen whatever else
  // happens: applying it spends the page's param, which drops the prop and
  // with it the query above.
  const [carriedRecommendation, setCarriedRecommendation] =
    useState<RecommendedList | null>(null)
  useEffect(() => {
    if (carriedRecommendation || !preselectedRecommendation) return
    setCarriedRecommendation(preselectedRecommendation)
  }, [carriedRecommendation, preselectedRecommendation])
  // Applied once per mount, as `preselectApplied` is for the list above; the
  // page spends it across mounts through onRecommendedPreselectApplied. One
  // that names a saved list waits for the picker's own rows the way the
  // `?listId=` arrival does — `applyRecommendation` reads that row for the
  // draft's filters, and applying before it arrives would build the list a
  // second time instead of selecting the one the candidate already has.
  const recommendedPreselectApplied = useRef(false)
  useEffect(() => {
    if (recommendedPreselectApplied.current || !carriedRecommendation) return
    const { existingFilterId } = carriedRecommendation
    if (
      existingFilterId !== null &&
      !savedLists.some((list) => list.id === existingFilterId)
    ) {
      return
    }
    recommendedPreselectApplied.current = true
    applyRecommendation(carriedRecommendation)
    onRecommendedPreselectApplied?.()
  }, [
    carriedRecommendation,
    savedLists,
    applyRecommendation,
    onRecommendedPreselectApplied,
  ])

  // Listed whatever this goal's own recommendations are, so the candidate
  // sees the card they arrived with — once, if the goal already offers it.
  const goalRecommendations = recommendationsQuery.data ?? []
  const recommendations =
    carriedRecommendation &&
    !goalRecommendations.some(
      (recommendation) =>
        recommendation.variant === carriedRecommendation.variant,
    )
      ? [carriedRecommendation, ...goalRecommendations]
      : goalRecommendations

  // How narrow the audience was cut.
  const activeFilterCount = Object.values(filters).filter((value) =>
    Array.isArray(value) ? value.length > 0 : Boolean(value),
  ).length

  // If the turf POST fails after the filter was created, the retry reuses the
  // existing filter instead of minting an orphan list per attempt. The ref is
  // only valid for the confirm/points/route steps it was minted in — going
  // back to the filters, or closing, may change the audience, so it resets.
  const createdFilterIdRef = useRef<number | null>(null)
  // The anchor envelope this flow has already paid for, if the batch below
  // got that far. Its whole job is to survive a partial failure: a retry
  // that re-minted an anchor would leave the candidate holding two campaigns
  // of one turf each, with nothing in the product able to merge them.
  //
  // Unlike `createdFilterIdRef` there is no cleanup that undoes this — a
  // routed turf has been billed, and abandoning the flow leaves a real
  // one-turf campaign on the outreach hub rather than an orphan.
  const createdAnchorRef = useRef<number | null>(null)
  const releaseOrphanFilter = () => {
    // Best-effort; an orphaned list is a nuisance, not a correctness problem.
    const orphanId = createdFilterIdRef.current
    createdFilterIdRef.current = null
    if (orphanId === null) return
    void clientRequest('DELETE /v1/voters/voter-file/filter/:id', {
      id: String(orphanId),
    }).catch(() => undefined)
  }
  const releaseOrphanFilterRef = useRef(releaseOrphanFilter)
  releaseOrphanFilterRef.current = releaseOrphanFilter
  // The three post-name steps are one retry zone: a create that failed at
  // `route` can be walked back to `draw` to redraw the polygon or `confirm`
  // to rename, and pressing Build route again must reuse the filter it
  // already minted. Releasing it on the way back would strand that retry.
  // `points` sits before the name and so falls outside the zone — walking
  // that far back usually means changing the audience upstream, and any
  // step above points (who, purpose) invalidates the filter anyway.
  useEffect(() => {
    if (step === 'name' || step === 'draw' || step === 'success') return
    releaseOrphanFilterRef.current()
  }, [step])
  // Closing the flow from confirm or route unmounts without a step change, so
  // the effect above never sees it — only a returned cleanup runs on unmount.
  // Both paths null the ref before deleting, so they can't double-fire.
  useEffect(() => () => releaseOrphanFilterRef.current(), [])

  // One move through the flow, whichever vocabulary it is expressed in. A
  // stage inside the `filters` phase is this component's business alone; a
  // stage that IS a page step reports it, and the surface above turns a
  // return to `filters` into the address panel's reset.
  // Only a step the candidate takes counts as acting: a carried-in audience
  // moves the flow on its own as it lands, and that is not their doing.
  const [acted, setActed] = useState(false)
  const goToStage = (next: CreateFlowStage) => {
    setActed(true)
    const nextStep = stageStep(next)
    if (nextStep === 'filters') setPreDrawStage(next as PreDrawStage)
    if (nextStep !== step) onStepChange(nextStep)
  }
  const previousOf = (from: CreateFlowStage): CreateFlowStage | null =>
    civicPanelInvite
      ? from === 'draw'
        ? 'points'
        : null
      : previousStage(from, extraStage)
  const back = () => {
    const previous = previousOf(stage)
    if (previous) goToStage(previous)
  }

  // Anything the candidate typed, picked or drew. A pristine flow closes
  // without a question, which is the one thing that keeps the confirm from
  // becoming noise on the X nobody meant to press twice.
  //
  // `turfDrafts` is in here for its own sake, not because it is reachable
  // without the rest: the flow opens on `purpose` (or on `who` with one
  // already carried), and the draw stage sits behind a name step whose
  // Continue requires a non-empty name — so a candidate holding drafts has
  // always tripped `purpose` and `name` too. That is a coupling to stage
  // order rather than a property of the flag, and what it would cost to
  // rely on is silent: `closeFlow` calls `clearDrafts()`, so a dirty check
  // that missed drawn turfs would throw a neighbourhood's worth of drawn
  // boundaries away without asking.
  const dirty =
    ring !== null ||
    drawPointCount > 0 ||
    turfDrafts.length > 0 ||
    name.trim().length > 0 ||
    purpose !== null ||
    savedListId !== null ||
    activeFilterCount > 0

  // The confirm step arrives with a name already in the box, suggested from
  // the goal the candidate picked. The suggestion is its own record rather
  // than the purpose card's own copy (#1385) — a card label doubling as a
  // default title is how a copy correction renamed live campaigns.
  //
  // Two things stop it, and they are separate. **A typed box is theirs**: one
  // keystroke and no upstream change ever overwrites it again. **A suggestion
  // is spent once applied**: the box follows the purpose while it is
  // untouched, so backing out to pick a different goal brings the new
  // suggestion — but the SAME one is never re-applied.
  //
  // A picked list's own name is deliberately NOT a source. It names an
  // audience that outlives this walk, and reusing it would title every turf
  // cut from that list identically.
  const nameTouched = useRef(Boolean(resumed?.name || duplicateOf))
  const appliedSuggestion = useRef<string | null>(null)
  useEffect(() => {
    if (step !== 'name' || nameTouched.current) return
    // "Add turf" wins over the purpose suggestion: the purpose was
    // picked once when the CAMPAIGN was cut, and every subsequent turf in
    // it is a slice of that same purpose — repeating it as this turf's name
    // gives all N turfs the same title. The numeric default keeps them
    // sortable at a glance and is exactly the ordering the sidebar renders.
    const suggestion =
      siblingTurfs !== undefined
        ? `Turf ${siblingTurfs.length + 1}`
        : purpose
          ? purposeNameSuggestion(purpose)
          : ''
    if (!suggestion || suggestion === appliedSuggestion.current) return
    appliedSuggestion.current = suggestion
    setName(suggestion)
  }, [step, purpose, purposeNameSuggestion, siblingTurfs])

  // Deliberately narrower than what the address preview sends, and narrower
  // than the list being walked: the pills only.
  //
  // `describeFilterForTalkingPoints` reads one allowlist of life-circumstance
  // dimensions (age, homeownership, children, veteran, education, marital
  // status, language, income) and discards everything else — precincts,
  // support status, activity conditions, party, the free-text search. Those
  // are targeting mechanics, not things a canvasser can say at a door, and
  // the allowlist keeps them out of the prompt rather than passing them in
  // beside a rule forbidding their use. Carrying them here would only hand
  // the endpoint keys it throws away.
  //
  // A picked saved list still works: `selectList` puts that row's pills into
  // `filters`, which is the part the allowlist actually reads.
  const draftFilters = useMemo(
    () => transformVoterFileFiltersForBackend(filters),
    [filters],
  )

  const draft = useMutation({
    mutationFn: async (input: {
      purpose: CreateFlowPurpose
      currentDraft?: string
      previousDraft?: string
      instructions?: string
      communityInputQuestion?: string
      event?: OutreachEventDetails
    }) => {
      // Two endpoints for one call, chosen by the same `serveMode` context the
      // create body below uses — a Serve official's card must never be written
      // by the prompt that says "running for".
      const { data } = await (serveMode
        ? clientRequest('POST /v1/outreach/serve/door-knocking/draft', {
            purpose: input.purpose as ServeDoorKnockingPurpose,
            filters: draftFilters,
            currentDraft: input.currentDraft,
            previousDraft: input.previousDraft,
            instructions: input.instructions,
            communityInputQuestion: input.communityInputQuestion,
            event: input.event,
          })
        : clientRequest('POST /v1/outreach/door-knocking/draft', {
            purpose: input.purpose as DoorKnockingPurpose,
            filters: draftFilters,
            currentDraft: input.currentDraft,
            previousDraft: input.previousDraft,
            instructions: input.instructions,
            communityInputQuestion: input.communityInputQuestion,
            event: input.event,
          }))
      return data
    },
  })

  // Every path into the model goes through here: first draft, Regenerate,
  // Improve with AI, and the error card's Try again.
  const requestDraft = (
    nextPurpose: CreateFlowPurpose | null,
    currentDraft?: string,
    previousDraft?: string,
  ) => {
    if (!nextPurpose) return
    // Fresh generation for `custom` is refused by the endpoint with a 400, so
    // do not spend the call: a candidate who picked "Something else" is
    // writing their own, and only Improve applies.
    if (nextPurpose === 'custom' && currentDraft === undefined) return
    const requestId = ++draftRequestRef.current
    lastDraftWasImproveRef.current = currentDraft !== undefined
    const trimmed = instructions.trim()
    // Read here and passed as a variable, the way `instructions` is: the
    // question is what a community-input effort exists to ask, so the talking
    // points have to be written from it rather than from a generic prompt.
    const askedQuestion = purposeAsksQuestion(nextPurpose)
      ? question.trim()
      : ''
    const event = isEventInvite(nextPurpose) ? eventDetails.event : null
    draft.mutate(
      {
        purpose: nextPurpose,
        ...(event ? { event } : {}),
        ...(currentDraft === undefined ? {} : { currentDraft }),
        ...(previousDraft === undefined ? {} : { previousDraft }),
        ...(trimmed === '' ? {} : { instructions: trimmed }),
        ...(askedQuestion === ''
          ? {}
          : { communityInputQuestion: askedQuestion }),
      },
      {
        onSuccess: (generated) => {
          if (requestId !== draftRequestRef.current) return
          setTalkingPoints(generated.draft)
          setPointsManuallyEdited(false)
        },
      },
    )
  }

  // What the endpoint takes as `currentDraft` (polish this) or
  // `previousDraft` (do not repeat this), and what the create stores. Blank
  // is no card at all: a draft that failed and was skipped past leaves the
  // list with nothing stored, so the walk falls back to the issue stances.
  const trimmedPoints = talkingPoints.trim()
  const hasPoints = trimmedPoints.length > 0

  // Drafted on arrival at the step, not on the purpose pick four steps
  // earlier: the audience is not settled until `who`, and a draft written
  // against the wrong filters would be silently stale by the time the
  // candidate read it.
  //
  // Re-drafted if they went back and changed the purpose, because points
  // written for "Introduce myself" are wrong for a turnout walk — but never
  // once they have edited a line. At that point the card is theirs, and
  // Regenerate is how they ask for another.
  // Keyed on the event details too: points that name last week's date are as
  // wrong as points written for another goal.
  const draftKey = `${purpose}|${JSON.stringify(withDetails ? eventDetails.event : null)}`
  const draftedForRef = useRef<string | null>(null)
  useEffect(() => {
    if (step !== 'points') return
    if (draftedForRef.current === draftKey) return
    if (keepResumedPointsRef.current) {
      keepResumedPointsRef.current = false
      draftedForRef.current = draftKey
      return
    }
    // Declining to re-draft still settles the purpose, or the ref stays behind
    // on the old one while a draft is nominally owed — and every successful
    // draft clears `pointsManuallyEdited`, which re-runs this effect. The next
    // Regenerate or Improve would then land its result and immediately be
    // overwritten by a phantom fresh draft nobody asked for, which on Improve
    // means throwing away the candidate's own wording.
    if (pointsManuallyEdited) {
      draftedForRef.current = draftKey
      return
    }
    draftedForRef.current = draftKey
    requestDraft(purpose)
    // `requestDraft` is redefined every render and reading it would re-run this
    // on each one; the purpose ref is what decides when a draft is owed. Same
    // shape as the social flow's generate-on-arrival effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, purpose, draftKey, pointsManuallyEdited])

  // A paid campaign's work, saved as it goes. A chat card's walk, a civic
  // panel walk and turfs joining a campaign are not drafts, and once Create
  // outreach has written the campaign there is nothing left to keep.
  const autosavesDraft =
    savesDrafts &&
    !joining &&
    !civicPanelInvite &&
    !proposalLink?.proposalKey &&
    createdTurfs === null &&
    stage !== 'success'
  const draftState = (): DoorKnockingDraftState | null =>
    purpose
      ? {
          channel: 'doorKnocking',
          stage: stage === 'purpose' || stage === 'success' ? 'who' : stage,
          purpose: purpose as DoorKnockingDraftState['purpose'],
          ...(purposeAsksQuestion(purpose) && question.trim()
            ? { communityInputQuestion: question.trim() }
            : {}),
          ...(withDetails && eventDetails.event
            ? { event: eventDetails.event }
            : {}),
          savedListId,
          audiencePicked: hasPickedAudience,
          ...(buildingList ? { buildingList } : {}),
          filters,
          precincts,
          votedStatus,
          ...(recommendedPrecincts.length ? { recommendedPrecincts } : {}),
          ...(recommendedSupportStatus.length
            ? { recommendedSupportStatus }
            : {}),
          talkingPoints,
          pointsEdited: pointsManuallyEdited,
          instructions,
          name,
          turfs: turfDrafts.map((turf) => ({
            name: turf.name,
            color: turf.color,
            assigneeId: turf.assigneeId,
            polygon: turf.polygon,
          })),
        }
      : null
  // "Something else" names nothing, so its drafts carry the day they were
  // started to tell them apart.
  const draftDayRef = useRef<string | null>(null)
  const draftName = () => {
    // The name step fills in the bare suggestion, which is not a name the
    // candidate gave it.
    if (name.trim() && (purpose !== 'custom' || nameTouched.current)) {
      return name.trim()
    }
    const suggestion =
      (purpose ? purposeNameSuggestion(purpose) : '') || DRAFT_FALLBACK_NAME
    if (purpose !== 'custom') return suggestion
    draftDayRef.current ??= shortOutreachDate(
      resumeDraft?.createdAt ?? new Date(),
    )
    return `${suggestion}, ${draftDayRef.current}`
  }
  const draftPayload = (state: DoorKnockingDraftState) => ({
    outreachType: 'nativeDoorKnocking' as const,
    name: draftName(),
    ...(savedListId !== null && { voterFileFilterId: savedListId }),
    draftState: state,
    ...(trackerTaskId && !serveMode ? { trackerTaskId } : {}),
  })
  const autosave = useDraftAutosave({
    enabled: autosavesDraft,
    open: true,
    initialDraft: resumeDraft,
    create: () => {
      const state = draftState()
      return state
        ? createFlowDraft(serveMode, draftPayload(state))
        : Promise.resolve(null)
    },
    update: (id) => {
      const state = draftState()
      return state
        ? updateFlowDraft(serveMode, id, draftPayload(state))
        : Promise.resolve(null)
    },
    onCreated: (created) =>
      trackEvent(
        EVENTS.Outreach.Draft.Saved,
        outreachEventProps({
          channel: 'doorKnocking',
          isServe: serveMode,
          campaignName: created.name ?? draftName(),
          outreachCampaignId: created.id,
          ...(savedListId !== null ? { listId: savedListId } : {}),
          audienceSource:
            recommendedMeta !== null ? 'recommended' : 'savedList',
          launchSource,
          ...(purpose ? { purpose } : {}),
        }),
      ),
  })
  // Saved on every step it moves to, after the step's answers are in state.
  const savedAtStageRef = useRef(stage)
  useEffect(() => {
    if (savedAtStageRef.current === stage) return
    savedAtStageRef.current = stage
    if (!autosavesDraft || stage === 'purpose' || !acted) return
    void autosave.save()
    // Only the move is the event; the rest is read as it stands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage])
  // An audience carried in from Voter Data is where the flow starts, not
  // something the candidate did: until they act (a step, or any input on
  // one) Exit keeps nothing and asks nothing.
  // Read once at open: the page drops the carried id and variant the moment
  // they are applied.
  const [carriedAudience] = useState(
    preselectedListId !== undefined ||
      preselectedRecommendedVariant !== undefined,
  )
  const markActed = () => {
    if (!acted) setActed(true)
  }
  const holdsDraft =
    autosavesDraft &&
    (autosave.draftId !== null ||
      autosave.saving ||
      (acted && stage !== 'purpose' && draftState() !== null))
  // Exit keeps the draft: it saves what is on screen, then closes. A save
  // that fails keeps the flow open, saying so above the content.
  const closeFlow = holdsDraft
    ? async () => {
        if (!(await autosave.save())) return
        toast(DRAFT_AUTOSAVE_COPY.saved)
        onClose()
      }
    : onClose

  const save = useMutation({
    mutationFn: async () => {
      if (drawnDrafts.length === 0) throw new Error('no turfs')
      // A list picked on the who step ALREADY is a `voter-file/filter`, and
      // its id is the same one the turf attaches by — `TurfDetailsDrawer`
      // resolves a turf's list by matching them. So the turf reuses it rather
      // than filing a near-identical copy per shape cut from the same list.
      // It must never reach `createdFilterIdRef`, whose cleanup DELETES what
      // it holds: that ref means "a list this flow minted and may still have
      // to clean up", and the candidate's own saved list is neither.
      // Joining a campaign attaches to its audience. The server reads the
      // audience off the campaign whatever is sent, but the create body
      // still has to name one, and minting a list here would leave an
      // unnamed list behind with nothing using it.
      let filterId =
        savedListId ??
        createdFilterIdRef.current ??
        (joining ? (siblingTurfs?.[0]?.voterFileFilterId ?? null) : null)
      if (joining && filterId === null) {
        throw new Error('campaign turfs not loaded')
      }
      if (filterId === null) {
        const { data: created } = await clientRequest(
          'POST /v1/voters/voter-file/filter',
          {
            // The audience the candidate cut by hand, filed at the moment it
            // is first needed rather than at the who step: a flow abandoned
            // before this point leaves no list behind. A candidate who PICKED
            // a list arrives with `savedListId` set and never reaches here, so
            // the campaign's own name is the only name this list can take.
            name: name.trim(),
            ...transformVoterFileFiltersForBackend(filters),
            // The precinct/support-status carry from an accepted
            // recommendation (docs/features/recommended-lists.md) — empty
            // for a hand-cut audience or one picked from the saved-lists
            // rail, since those never populate this state.
            // The hand-cut precinct selection, and below it the carry from
            // an accepted recommendation. Mutually exclusive by
            // construction — picking either clears the other — so the
            // second spread can never overwrite a live selection.
            ...(precincts.length ? { precincts } : {}),
            ...(recommendedPrecincts.length
              ? { precincts: recommendedPrecincts }
              : {}),
            ...(recommendedSupportStatus.length
              ? { supportStatus: recommendedSupportStatus }
              : {}),
            // The who step's "Voted in election" pills, which an accepted
            // recommendation's "not yet voted" screen seeds.
            ...(votedStatus.length ? { votedStatus } : {}),
            // Sent alongside the submitted criteria purely so gp-api can
            // diff the two and persist recommendedModified — nothing
            // recommendation-time is otherwise saved anywhere to diff
            // against.
            ...(recommendedMeta
              ? {
                  recommendedVariant: recommendedMeta.variant,
                  recommendedChannel: 'doorKnocking',
                  recommendedIntent: recommendedMeta.intent,
                  recommendedFilter: recommendedMeta.filter,
                }
              : {}),
          },
        )
        filterId = created.id
        trackListCreated({
          isServe: serveMode,
          source: recommendedMeta ? 'recommendedList' : 'outreachBuilder',
          listId: created.id,
          channel: 'doorKnocking',
        })
        // Fired here rather than in `onSuccess`, because this is the moment
        // the recommendation was accepted: the list exists from now on even
        // if the paid route below fails, and a retry short-circuits on
        // `createdFilterIdRef` so it cannot fire twice. `recommendedModified`
        // is gp-api's own diff of the recommendation against what was
        // actually submitted, and is knowable nowhere earlier.
        if (recommendedMeta) {
          trackEvent(EVENTS.Outreach.RecommendedList.Accepted, {
            variant: recommendedMeta.variant,
            channel: 'doorKnocking',
            medium: 'doorKnocking',
            intent: recommendedMeta.intent,
            count: recommendedMeta.count,
            voteGoalShare: recommendedMeta.voteGoalShare,
            modified: created.recommendedModified ?? false,
            reusedExistingList: false,
          })
        }
      }
      // A joining turf's list is the CAMPAIGN's, not one this flow minted,
      // and the cleanup behind this ref deletes what it holds.
      if (savedListId === null && !joining) {
        createdFilterIdRef.current = filterId
      }

      // One turf's create body. Every field but the four per-turf ones is
      // the campaign's and identical across the batch: they share an
      // audience, a purpose, a talking-points card and a travel mode,
      // because all of that was settled before the map was ever drawn on.
      const bodyFor = (draft: TurfDraft, anchorId: number | undefined) => ({
        voterFileFilterId: filterId,
        // Guaranteed non-empty: an unnamed turf cannot reach this press —
        // both Save on the drawing surface and Create outreach refuse it and
        // mark the card.
        name: draft.name.trim(),
        color: draft.color,
        geoPoly: {
          type: 'Polygon' as const,
          coordinates: [closeRing(draft.polygon)],
        },
        // No `mode`/`loop`: creating a campaign does not buy a route any
        // more. They are asked at first knock, by the person who knows
        // whether they are walking it, and the contract takes them as a
        // pair or not at all.
        //
        // Why this list is being walked, and the card its canvassers read —
        // frozen with the turf for the same reason the door list is:
        // everyone works from the same plan. Both optional server-side, so a
        // flow that skipped the points step still creates a turf.
        ...(purpose ? { purpose } : {}),
        ...(hasPoints ? { talkingPoints: trimmedPoints } : {}),
        ...(asksQuestion ? { communityInputQuestion: question.trim() } : {}),
        // Absent on the very first turf of a new campaign, which is what
        // makes that row the anchor; set on every other, which is what makes
        // them its siblings. The server validates the id is a door-knocking
        // Outreach in the same Win/Serve scope before writing.
        ...(anchorId !== undefined ? { campaignOutreachId: anchorId } : {}),
        ...(anchorId === undefined && trackerTaskId ? { trackerTaskId } : {}),
        // The saved draft this campaign was finished from, deleted with the
        // anchor's create.
        ...(anchorId === undefined && autosave.draftId !== null
          ? { sourceDraftOutreachId: autosave.draftId }
          : {}),
        // What the campaign is called, as against what this turf is called.
        // Sent on every turf of a new campaign, and written on every
        // envelope. Not sent when joining: that campaign owns its own name,
        // and this flow never asked for one.
        ...(joining ? {} : { campaignName: name.trim() }),
      })

      // The paid call, once per turf. It creates the turf, buys the Geoapify
      // route and writes the outreach envelope in a single transaction, so a
      // failure leaves that turf's half of the work undone and nothing else.
      //
      // Two endpoints for one call, because creation is the only place the
      // Win/Serve scope of the envelope is chosen and it must not be
      // re-derived server-side from whatever the org happens to hold
      // (ENG-10976). The rail this campaign appears on is the one already on
      // screen — same `serveMode`, from the same context.
      const createTurf = (draft: TurfDraft, anchorId: number | undefined) => {
        const body = bodyFor(draft, anchorId)
        return serveMode
          ? clientRequest('POST /v1/door-knocking/serve/turfs', {
              ...body,
              ...(anchorId === undefined && proposalLink),
            })
          : clientRequest('POST /v1/door-knocking/turfs', {
              ...body,
              // Win's create is strict and takes the card's key alone.
              ...(anchorId === undefined &&
                proposalLink?.proposalKey !== undefined && {
                  proposalKey: proposalLink.proposalKey,
                }),
            })
      }

      // The anchor has to exist before anything can point at it, so the
      // first turf of a NEW campaign is bought on its own and the rest go
      // together behind it. Arriving through "Add turf" skips that
      // wait entirely: the anchor is already bought, so every draft is a
      // sibling and they all go at once.
      //
      // `createdAnchorRef` is what makes a retry safe. A batch that lost its
      // siblings to a vendor timeout has already paid for its anchor, and a
      // retry that re-minted one would leave the candidate with two campaigns
      // holding one turf each and no way to merge them. Same shape, and the
      // same reason, as `createdFilterIdRef` above.
      let anchorId = campaignOutreachId ?? createdAnchorRef.current ?? undefined
      const created: CreatedTurf[] = []
      const failures: unknown[] = []
      let pending = drawnDrafts
      if (anchorId === undefined) {
        const [first, ...rest] = drawnDrafts
        // Narrowing only — the length was checked at the top of the
        // mutation, so there is always a first draft here.
        if (!first) throw new Error('no turfs')
        const { data } = await createTurf(first, undefined)
        anchorId = data.outreachId
        createdAnchorRef.current = data.outreachId
        created.push({ draft: first, turf: data })
        pending = rest
      }

      // Everything left goes at once. `allSettled` rather than `all`: these
      // are independent purchases, and a vendor 502 on the third turf must
      // not throw away two routes that were bought and billed. Each result
      // is sorted into kept or retryable below.
      const anchor = anchorId
      const results = await Promise.allSettled(
        pending.map((draft) =>
          createTurf(draft, anchor).then(({ data }) => ({
            draft,
            turf: data,
          })),
        ),
      )
      for (const result of results) {
        if (result.status === 'fulfilled') created.push(result.value)
        else failures.push(result.reason)
      }

      // Assignments ride after the turfs, never inside them: an assignment is
      // a cheap, reversible row on an envelope that already exists, while a
      // turf is a billed route. Folding the two together would mean a failed
      // assign could look like a failed purchase, and the candidate would
      // retry a create that had already been paid for.
      //
      // Failures here are swallowed for the same reason the roster's are: an
      // assignee is optional, the outreach drawer can set one afterwards, and
      // a campaign that is fully routed must not report itself as failed
      // because one volunteer could not be attached to one turf.
      await Promise.allSettled(
        created
          .filter((row) => row.draft.assigneeId !== null)
          .map((row) =>
            clientRequest('POST /v1/outreach/:id/assignments', {
              id: String(row.turf.outreachId),
              assigneeUserId: row.draft.assigneeId as number,
            }),
          ),
      )

      // Only once every turf landed. A partial batch keeps the filter id,
      // because the turfs still owed will attach to that same audience on
      // the retry — clearing it here would file a second, identical list.
      if (failures.length === 0) createdFilterIdRef.current = null
      return { created, failures }
    },
    onSuccess: ({ created, failures }) => {
      // One event per turf, because one turf is one route bought in one
      // transaction — that is what the door-knocking activation metric
      // counts, and collapsing a four-turf campaign into a single event
      // would under-report it by three.
      for (const row of created) {
        const stats = draftStats.get(row.draft.clientId)
        trackEvent(EVENTS.DoorKnocking.ListCreated, {
          product: outreachProduct(serveMode),
          // This turf's own figures, not the campaign's: the event is about
          // a route, and a shared total would make every turf of a campaign
          // look the same size as the whole of it.
          stops: stats?.stops ?? 0,
          people: stats?.people ?? 0,
          // Without shipping which filters — the demographics themselves
          // stay out of the analytics payload.
          filterCount: activeFilterCount,
        })
        // The cross-channel sibling of the event above, fired per turf for
        // the same reason. Door knocking is one-to-one, so a created list has
        // reached nobody yet — completion is the turf being finished
        // (`turfLifecycle.ts`). `ListCreated` carries this turf's own stops
        // and people; this one carries only what every channel does, which is
        // what makes a created → contacted → completed funnel countable
        // across all of them.
        trackEvent(
          EVENTS.Dashboard.VoterContact.CampaignCreated,
          outreachEventProps({
            channel: 'doorKnocking',
            isServe: serveMode,
            campaignName: row.turf.name,
            recipientCount: stats?.people ?? 0,
            outreachCampaignId: row.turf.outreachId ?? undefined,
            listId: row.turf.id,
            // The other three channels read this off their audience step's
            // own state; door knocking's equivalent is whether a
            // recommendation was accepted on the who step. A saved list and a
            // list built inline are both `savedList` here, matching them —
            // an inline build persists as an ordinary saved filter.
            audienceSource:
              recommendedMeta !== null ? 'recommended' : 'savedList',
            ...(purpose ? { purpose } : {}),
            ...(proposalLink?.priorityId
              ? { priorityId: proposalLink.priorityId }
              : {}),
            launchSource,
          }),
        )
        rememberLaunchSource('doorKnocking', row.turf.id, launchSource)
      }
      // Dropped here rather than in the mutation body so a draft is only
      // ever forgotten once its route is real. What is left in the list is
      // exactly what still has to be bought, which is what makes the retry
      // on a partial failure buy each turf once.
      for (const row of created) onRemoveDraft(row.draft.clientId)

      void queryClient.invalidateQueries({ queryKey: TURFS_QUERY_KEY })
      // The campaign this press just added turfs to. Keyed per anchor, so
      // the invalidation is by prefix — and it is a separate call because
      // the key's top-level segment differs from the rail's, which prefix
      // matching on `TURFS_QUERY_KEY` does not reach. Arriving through "Add
      // another turf" with the outreach drawer still open is the case that
      // showed the stale list.
      void queryClient.invalidateQueries({
        queryKey: CAMPAIGN_TURFS_QUERY_KEY,
      })
      void queryClient.invalidateQueries({
        queryKey: ['door-knocking-saved-lists'],
      })
      // The saved list now exists, so every card describing it must learn
      // its id before it is offered again.
      void queryClient.invalidateQueries({
        queryKey: ['door-knocking-recommendations', orgSlug],
      })
      void queryClient.invalidateQueries({
        queryKey: ['door-knocking-preselected-recommendation', orgSlug],
      })
      // Recorded BEFORE the partial-batch return, and accumulated: a press
      // that saved two turfs and lost a third has still bought two, and the
      // retry's own success screen has to name the campaign's turfs rather
      // than the last press's. Dropping them here is how the screen came to
      // list one turf of a campaign holding three.
      if (created.length > 0) {
        setCreatedTurfs((earlier) => [
          ...(earlier ?? []),
          ...created.map((c) => c.turf),
        ])
      }
      // A partial batch stays on the draw step with its unsaved turfs still
      // in the list, so the same Create outreach press finishes the job.
      // Advancing here would strand the turfs that failed on a screen with
      // no way back to them.
      if (failures.length > 0) return
      if (created.length === 0) return
      // The turfs are in a campaign that was already confirmed, and its
      // drawer is where they are listed. Closing goes back there.
      if (joining) {
        onClose()
        return
      }
      // The campaign exists. The flow's last screen names it and offers the
      // two things to do next; it does NOT hand over to a walk any more,
      // because there is no route to walk until somebody buys one.
      goToStage('success')
    },
  })

  // What the route step says went wrong.
  //
  // A thrown error is the anchor failing, which bought nothing; a resolved
  // result carrying failures is a batch that bought some of its turfs and
  // not the rest. The two read differently on purpose — "nothing was saved"
  // is the wrong thing to tell someone who has just been billed for two
  // routes, and the retry they are being offered is not the same retry.
  const partialFailure =
    save.data && save.data.failures.length > 0 ? save.data.failures[0] : null
  const saveErrorMessage = save.isError
    ? toCreateErrorMessage(save.error)
    : partialFailure
      ? `${toCreateErrorMessage(partialFailure)} The turfs that were created are saved. Press Create outreach again to finish the rest.`
      : null

  // The per-list stop cap above is the only thing the drawing surface
  // enforces. A daily allowance used to be checked here too: a 500-stop
  // budget rode the address preview, so a shape could be refused for its size
  // once the addresses came back. That limit is gone, and the one that
  // replaced it counts campaigns rather than stops — which makes it knowable
  // before any drawing happens, so the page refuses to open the flow at all
  // on a spent day rather than letting a candidate draw and then taking the
  // shape away.

  // Named from the draft's own marks rather than from the response, which
  // carries one bit. The server proved the audience empty; which pills to go
  // and look at is a question the flow can already answer, and answering it
  // here keeps the sentence out of the contract.
  const audienceEmptyDisclosure = audienceEmpty
    ? audienceEmptyMessage(filters, savedListId !== null)
    : null

  // Flag on, a free campaign's button names what it does, as SMS's does.
  const createCampaignLabel = proPitchGate
    ? planListGateCta('door', planPitch)
    : 'Create outreach'

  // The press that writes the campaign, from the draw step's CTA.
  const pressSave = () => {
    if (gate.requirement !== null) {
      setGateOrigin('build')
      setGateCta(createCampaignLabel)
      if (proPitchGate) setPitchOpen(true)
      else setGateOpen(true)
      return
    }
    save.mutate()
  }

  // Joining a campaign, the drawing surface is the whole flow: the campaign
  // already exists, so nothing here may send the candidate anywhere else.
  // The panel's Save asks for the write by bumping `joinSaveRequest` and the
  // map stays up while it runs; success goes back to the campaign's drawer,
  // and a failure is reported on the panel, where Save tries again. No Pro
  // gate stands in front of it, because gp-api refuses the write without
  // Pro and that refusal is reported on the panel like any other.
  const lastJoinSaveRequest = useRef(joinSaveRequest)
  useEffect(() => {
    if (joinSaveRequest === lastJoinSaveRequest.current) return
    lastJoinSaveRequest.current = joinSaveRequest
    if (joining && !save.isPending) save.mutate()
    // Only the request is the event; the rest is read as it stands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinSaveRequest])
  const joinSaveError = save.isError
    ? toCreateErrorMessage(save.error)
    : partialFailure
      ? `${toCreateErrorMessage(partialFailure)} The turfs that were created are saved. Press Save to try the rest.`
      : null
  useEffect(() => {
    if (!joining) return
    onJoinSaveStateChange?.({ pending: save.isPending, error: joinSaveError })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joining, save.isPending, joinSaveError])
  // Leaving the surface without saving, Cancel or a Save with nothing drawn,
  // goes back to the campaign too.
  const wasFullScreen = useRef(drawFullScreen)
  useEffect(() => {
    const closed = wasFullScreen.current && !drawFullScreen
    wasFullScreen.current = drawFullScreen
    if (joining && closed) onClose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawFullScreen])

  // The drawing surface is the map with nothing over it. Every control it
  // used to float there — the hint, the instructions modal, Undo and the
  // stop count — is either deleted or in the turf panel now, and the panel
  // is mounted by the PAGE, so this branch has nothing left to draw. It
  // still has to exist: returning null is what takes the flow's own
  // full-screen sheet off the map.
  const resumedRef = useRef(false)
  if (stage === 'draw' && drawFullScreen) {
    // Coming back from the map is a RESUMPTION, not an arrival, so the
    // sheet must not slide up the whole viewport again on the way in. This
    // component stays mounted across the hand-off — only its return value
    // changes — so a ref is enough to remember that it has happened.
    resumedRef.current = true
    return null
  }
  // Joining a campaign never shows the flow's sheet, see above.
  if (joining) return null

  const pickedList = savedLists.find(({ id }) => id === savedListId)
  const pickedListName = pickedList?.name
  // A picked list's size is gp-api's resolved count, not the pack's filter
  // re-derivation — for a frozen sample or an unshadeable clause the pack's
  // number is the whole district. With no list picked the hand-cut draft
  // keeps reading the pack's district count as before.
  const audienceHouseholds = pickedList
    ? pickedList.households
    : districtHouseholds
  // The list's count arrives in the same response as the row, so a null is a
  // finished failure rather than a pending answer.
  const audienceHouseholdsPending = pickedList
    ? false
    : districtHouseholdsPending
  const audienceHouseholdsFailed = pickedList
    ? pickedList.households === null
    : districtHouseholdsFailed
  const audienceDistrictUnavailable = pickedList ? false : districtUnavailable
  const stageMeta =
    civicPanelInvite && stage === 'points'
      ? CIVIC_PANEL_POINTS_META
      : stage === 'success'
        ? null
        : STAGE_META[stage]
  const title = stageMeta?.title ?? ''
  const caption =
    stage === 'details' && eventDetails.prefillNote
      ? eventDetails.prefillNote
      : (stageMeta?.caption ?? '')
  const { currentStep, totalSteps } = civicPanelInvite
    ? stage === 'success'
      ? { currentStep: 0, totalSteps: 0 }
      : { currentStep: stage === 'draw' ? 2 : 1, totalSteps: 2 }
    : stepperPosition(stage, extraStage)
  // Null on the purpose stage, whose cards are the advance.
  const detailsCta =
    stage === 'details'
      ? {
          label: 'Continue',
          disabled: eventDetails.event === null,
          onClick: () => goToStage('who'),
        }
      : null

  return (
    <OutreachFlowShell
      instant={resumedRef.current}
      open
      onClose={closeFlow}
      title={title}
      headerBadge={
        <ChannelBadge
          type="nativeDoorKnocking"
          locked={!planPitch.enabled && gate.requirement !== null && !gateOpen}
        />
      }
      currentStep={currentStep}
      totalSteps={totalSteps}
      channel="door"
      source={source}
      locked={lockedAtOpen}
      trackedStep={gateOpen || stage === 'success' ? null : stage}
      settled={stage === 'success'}
      onBack={previousOf(stage) && !gateOpen ? back : undefined}
      // A saved draft is the opposite of unsaved work: closing loses nothing.
      dirty={dirty && !holdsDraft && (acted || !carriedAudience)}
      // A React element is truthy even when it renders null, so the caller
      // gates the JSX (see GateBanner). Not on the draw stage: the map is the
      // content there and the shape is being cut against it, so a banner over
      // the footer would cover the only thing being looked at.
      banner={
        gate.requirement !== null &&
        !proPitchGate &&
        stage !== 'draw' &&
        !gateOpen ? (
          <GateBanner
            channel="door"
            state={gate}
            onOpenExplainer={() => setExplainerOpen(true)}
          />
        ) : undefined
      }
      cta={
        // The gate screens carry their own buttons.
        gateOpen
          ? null
          : // The purpose step has no footer: choosing a card is the advance, so a
            // CTA under it would be a second way to do the same thing, disabled
            // until the first one was used.
            // `detailsCta` is null off the details stage, so this one branch
            // serves both: purpose has no footer, details has Continue.
            stage === 'purpose' || stage === 'details'
            ? detailsCta
            : stage === 'question'
              ? {
                  label: 'Continue',
                  onClick: () => goToStage('who'),
                  // Required by contract, so a blank question would 400 at
                  // the paid create with nothing on screen explaining why.
                  disabled: question.trim().length === 0,
                }
              : stage === 'who'
                ? {
                    // The design puts the filtered audience's size in this button.
                    // It is the one number on the step that moves as a pill is
                    // toggled — the picker's own `All Contacts (N)` is the
                    // UNFILTERED universe and does not — so it is also the only
                    // reading of how big the audience being cut actually is.
                    //
                    // While there is no answer the button carries the design's bare
                    // word instead, which is what phone banking's identical CTA
                    // already does on the same shell. `Continue (0)` is not a
                    // pending state: it is a real-looking number, and the reading a
                    // candidate takes from it — this district has nobody in it — is
                    // the opposite of the truth. A failed pack has no answer coming
                    // at all, so it is bare for the same reason; what went wrong is
                    // said in the body, where there is room to say it.
                    // Bare "Continue" until the candidate has actually picked
                    // an audience — otherwise the count in the button reads
                    // as a preselection ("Continue (12,000)" on a fresh who
                    // step implied a list was already chosen, when in fact
                    // nothing was picked and `districtHouseholds` was just
                    // the full district population). Once picked, the count
                    // returns as the honest size of the audience being
                    // advanced. Failed / unavailable / still-pending also
                    // suppress the count for their own reasons above.
                    label:
                      !hasPickedAudience ||
                      audienceHouseholdsPending ||
                      audienceHouseholdsFailed ||
                      audienceDistrictUnavailable
                        ? 'Continue'
                        : `Continue (${(audienceHouseholds ?? 0).toLocaleString()})`,
                    disabled:
                      !hasPickedAudience ||
                      audienceHouseholdsPending ||
                      audienceHouseholdsFailed ||
                      audienceDistrictUnavailable ||
                      audienceHouseholds === 0 ||
                      // The only one of these the pack cannot see. Every other
                      // term above is about whether a count ARRIVED; this is a
                      // count that arrived, looked healthy, and was about a
                      // different question than the one the create will ask.
                      audienceEmpty,
                    loading: audienceHouseholdsPending,
                    // Always the talking-points step. Building a new list is a
                    // way of choosing the audience, not a way of finishing early
                    // — there is no door knocking without a boundary and a
                    // route, and the pitch is what the flow settles next.
                    onClick: () => goToStage('points'),
                  }
                : stage === 'points'
                  ? {
                      // Never blocked on the draft — not on a failure, not on a
                      // slow model, not on an empty card. A candidate who would
                      // rather write their points on paper must not be held back
                      // from the route they came to buy, which is why the field
                      // is optional server-side too. Unlike phone banking, which
                      // gates this CTA on its draft because its script is
                      // required. Leaving mid-draft loses nothing: a draft that
                      // lands after the step is still in state when Build route
                      // reads it.
                      label: 'Continue',
                      onClick: () => {
                        if (!civicPanelInvite) {
                          goToStage('name')
                          return
                        }
                        if (name.trim() === '') {
                          setName(
                            (
                              pickedListName ??
                              purposeNameSuggestion(
                                BUILD_CITIZENS_PANEL_PURPOSE,
                              )
                            ).slice(0, MAX_CAMPAIGN_NAME_LENGTH),
                          )
                        }
                        goToStage('draw')
                      },
                    }
                  : stage === 'name'
                    ? {
                        // "Continue", not "Save" — nothing is written yet at
                        // this step. The only write in the flow happens on
                        // the draw step's Create outreach CTA.
                        label: 'Continue',
                        disabled: name.trim().length === 0,
                        onClick: () => goToStage('draw'),
                      }
                    : stage === 'draw'
                      ? {
                          // Drawing is the last thing the candidate does, so
                          // this is the press that writes the campaign. It
                          // names what it creates rather than what it spends:
                          // nothing is bought here any more.
                          label: save.isPending
                            ? 'Creating outreach'
                            : createCampaignLabel,
                          // A campaign with no boundary has nothing in it,
                          // and a turf over the stop cap cannot be routed —
                          // the card above says which one and why, so this
                          // is disabled rather than refusing into a second
                          // explanation of a problem already on screen.
                          disabled:
                            save.isPending ||
                            autosave.saving ||
                            drawnDrafts.length === 0 ||
                            overCapDrafts.length > 0,
                          loading: save.isPending,
                          onClick: pressSave,
                        }
                      : // `success` carries its own two buttons in the body,
                        // so the shell has no CTA to draw.
                        null
      }
    >
      <GateExplainerModal
        channel="door"
        state={gate}
        open={explainerOpen}
        onOpenChange={setExplainerOpen}
        onUpgrade={openGateFromExplainer}
        onVerify={openGateFromExplainer}
        onPin={openGateFromExplainer}
      />
      {pitchOpen && (
        <ProGatePitch
          channel="door"
          onJoin={() => {
            setPitchOpen(false)
            setGateOpen(true)
          }}
          onDismiss={exitGate}
        />
      )}
      {gateOpen ? (
        <OutreachGate
          channel="door"
          state={gate}
          open
          showInterstitial={false}
          source={source}
          cta={gateCta}
          onFirstStepBack={
            planPitch.enabled
              ? () => {
                  setGateOpen(false)
                  setPitchOpen(true)
                }
              : undefined
          }
          onExit={exitGate}
          onComplete={() => {
            setGateOpen(false)
            const origin = gateOrigin
            setGateOrigin(null)
            // Only Build route's own gate buys the route; from the banner the
            // candidate keeps building where they were.
            if (origin === 'build') save.mutate()
          }}
        />
      ) : (
        <div
          className="flex flex-col gap-6"
          onPointerDownCapture={markActed}
          onKeyDownCapture={markActed}
        >
          {autosave.failed && (
            <Alert variant="destructive">
              <AlertDescription>{DRAFT_AUTOSAVE_COPY.failed}</AlertDescription>
            </Alert>
          )}
          <Intro channel="nativeDoorKnocking" title={title} body={caption} />

          {stage === 'purpose' && (
            <PurposeStep
              purposes={purposes}
              selected={purpose}
              onSelect={(next) => {
                // A draft that failed for another purpose is not this one's
                // to retry. The same purpose keeps it, since nothing would
                // re-draft for it on arrival.
                if (next !== purpose) draft.reset()
                setPurpose(next)
                // The question step's Continue only guards emptiness, so a
                // question typed for an earlier community-input pick would
                // otherwise ride along as this campaign's.
                setQuestion('')
                goToStage(
                  isEventInvite(next)
                    ? 'details'
                    : purposeAsksQuestion(next)
                      ? 'question'
                      : 'who',
                )
              }}
            />
          )}

          {stage === 'details' && (
            <EventDetailsStep
              details={eventDetails.details}
              onChange={eventDetails.setDetails}
              destination="talking points"
              prefillNote={null}
              showIntro={false}
            />
          )}

          {stage === 'question' && (
            <CommunityInputQuestionStep
              question={question}
              onChange={setQuestion}
              isServe={serveMode}
            />
          )}

          {stage === 'who' && (
            <>
              <WhoStep
                filters={filters}
                onFiltersChange={(next) => {
                  // Editing a pill is leaving the named list — or the accepted
                  // recommendation — behind: the draft is no longer that list,
                  // so the offer to save it as a new one comes back. The list's
                  // own support-status, activity and precinct clauses leave
                  // with it — nothing can carry them onto the new list, so a
                  // draft that kept their marks would go on disclosing a filter
                  // that list will never apply.
                  setSavedListId(null)
                  clearRecommendedDraft()
                  // The hand-cut precinct selection is this draft's own, not
                  // the departing list's, so its mark is re-applied after the
                  // strip — dropping it would hide a filter that IS still
                  // being applied, which is the disclosure lying the other way.
                  onFiltersChange({
                    ...withoutUnshadeableCriteria(next),
                    ...(precincts.length ? { precincts: true } : {}),
                  })
                }}
                votedStatus={votedStatus}
                onVotedStatusChange={(next) => {
                  // Same departure as editing a pill.
                  setSavedListId(null)
                  clearRecommendedDraft()
                  onVotedStatusChange(next)
                  onFiltersChange({
                    ...withoutUnshadeableCriteria(filters),
                    ...(precincts.length ? { precincts: true } : {}),
                  })
                }}
                precincts={precincts}
                onPrecinctsChange={(next) => {
                  // Same departure as editing a pill: narrowing by precinct is
                  // cutting a new audience, not the named list.
                  setSavedListId(null)
                  clearRecommendedDraft()
                  onPrecinctsChange(next)
                  onFiltersChange({
                    ...withoutUnshadeableCriteria(filters),
                    ...(next.length ? { precincts: true } : {}),
                  })
                }}
                precinctOptions={precinctOptions}
                savedLists={savedLists}
                allContactsHouseholds={allContactsHouseholds}
                selectedListId={savedListId}
                onSelectList={selectList}
                hasPickedAudience={hasPickedAudience}
                // True while the draft came from a recommendation card
                // rather than a picker pick — the who step suppresses its
                // own selected-state visuals then, so the audience isn't
                // shown twice.
                activeRecommendationVariant={recommendedMeta?.variant ?? null}
                isServeOrg={isServeOrg}
                building={buildingList}
                onBuildingChange={(next) => {
                  // Opening the filter pills leaves the named list behind: what
                  // gets cut from here is a new audience, not that list.
                  if (next) selectList(null)
                  setBuildingList(next)
                }}
                open={listOpen}
                onOpenChange={setListOpen}
                recommendations={recommendations}
                recommendationsLoading={recommendationsQuery.isLoading}
                recommendationsError={recommendationsQuery.isError}
                onSelectRecommendation={applyRecommendation}
              />
              {/* The pack-pending sentence used to sit here ("Loading your
                voter map…") to explain a Continue that would otherwise sit
                dead for up to 34s. It was correct when the whole flow
                covered the map region that carried the same message, but
                it broke the who step from the candidate's point of view —
                a step asking "who do you want to reach" that mentioned
                voter maps read as leaking implementation. The Continue
                button's own `loading` state (spinner) is now the only
                pack-pending signal on this step, which is what phone
                banking and every other channel's audience step already
                does. */}
              {/* Failure is different: `retry: 0` means a failed pack is
                final, so without this the step is a permanently disabled
                Continue with the reason hidden behind it. */}
              {audienceHouseholdsFailed && (
                <p role="alert" className="text-sm text-destructive">
                  {pickedList?.households === null
                    ? LIST_COUNT_ERROR_MESSAGE
                    : packErrorMessage(serveMode)}
                </p>
              )}
              {/* And the case that is neither: no request was made, so there is
                nothing to wait for and nothing a refresh would fix. Left to
                the two above it, this step was a disabled Continue under a
                promise of a download that was never going to arrive. */}
              {audienceDistrictUnavailable && (
                <p role="alert" className="text-sm text-muted-foreground">
                  {districtUnavailableMessage(serveMode)}
                </p>
              )}
              {/* Proven empty, so it outranks the disclosure below it: that
                sentence explains that the count on screen is too BIG, which
                is a caveat about a list worth drawing. This one says there is
                no list. Rendered above it and suppressing it, rather than
                beside it, because two sentences about the same gap — one
                hedging the count, one saying the count is moot — read as the
                step contradicting itself. */}
              {audienceEmptyDisclosure && (
                <p role="alert" className="text-sm text-destructive">
                  {audienceEmptyDisclosure}
                </p>
              )}
            </>
          )}

          {stage === 'draw' && (
            <DrawStep
              districtBounds={districtBounds}
              drafts={turfDrafts}
              draftStats={draftStats}
              team={teamOptions}
              onOpenFullScreen={(origin) =>
                onDrawFullScreenChange(true, origin)
              }
              // Editing a turf from its card opens the drawing surface with
              // that boundary already under the cursor, which is the only
              // place its corners can be moved.
              onEditDraft={(clientId, origin) => {
                onSelectDraft(clientId)
                onDrawFullScreenChange(true, origin)
              }}
              onRemoveDraft={onRemoveDraft}
            />
          )}

          {stage === 'name' && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="turf-name">Name</Label>
              <Input
                id="turf-name"
                autoFocus
                value={name}
                maxLength={MAX_CAMPAIGN_NAME_LENGTH}
                placeholder="Name this list"
                onChange={(event) => {
                  nameTouched.current = true
                  setName(event.target.value)
                }}
              />
            </div>
          )}

          {stage === 'points' && (
            <TalkingPointsStep
              // The name they gave the list one step ago, which says more about
              // who is being walked than any summary of the pills would.
              audienceLabel={
                name.trim() ||
                (civicPanelInvite ? pickedListName : undefined) ||
                'this list'
              }
              text={talkingPoints}
              onTextChange={(value) => {
                // An edit wins over a reply still in flight, which would
                // otherwise land on top of it. Dropping the call also clears
                // a failed one's error.
                draftRequestRef.current += 1
                if (draft.isPending || draft.isError) draft.reset()
                setPointsManuallyEdited(true)
                setTalkingPoints(value)
              }}
              instructions={instructions}
              onInstructionsChange={setInstructions}
              // Regenerate discards what is on screen deliberately, so the
              // rejected text always rides along as `previousDraft` — that is
              // what stops the re-roll converging on the thing just turned down.
              onRegenerate={() =>
                requestDraft(purpose, undefined, trimmedPoints || undefined)
              }
              onImprove={() => requestDraft(purpose, trimmedPoints)}
              // Nothing to polish until something is written, and a purpose the
              // candidate is writing themselves has only this path.
              canImprove={hasPoints}
              isDrafting={draft.isPending}
              isDraftError={draft.isError}
              onRetry={() =>
                lastDraftWasImproveRef.current
                  ? requestDraft(purpose, trimmedPoints)
                  : requestDraft(purpose, undefined, trimmedPoints || undefined)
              }
              isCustomPurpose={purpose === 'custom'}
            />
          )}

          {stage === 'draw' && saveErrorMessage && (
            <p role="alert" className="text-sm text-destructive">
              {saveErrorMessage}
            </p>
          )}

          {stage === 'success' && createdTurfs && (
            <CreateCampaignSuccess
              isServe={serveMode}
              campaignName={name.trim()}
              turfs={createdTurfs}
              // The CAMPAIGN's envelope, not each turf's own. Closing a
              // walk started here reopens this campaign's details drawer,
              // and that drawer is keyed on the anchor: the first turf
              // bought. A flow joining a campaign never reaches this screen.
              // Patch the snapshot the rows render from. `completed` is what
              // `turfStage` reads, so the card goes muted and drops its
              // footer rather than offering a walk on a finished turf.
              onTurfCompleted={(turfId) =>
                setCreatedTurfs(
                  (earlier) =>
                    earlier?.map((turf) =>
                      turf.id === turfId ? { ...turf, completed: true } : turf,
                    ) ?? earlier,
                )
              }
              anchorOutreachId={
                createdAnchorRef.current ?? createdTurfs[0]?.outreachId ?? null
              }
              onStartKnocking={onStartKnocking}
              onDone={onClose}
            />
          )}
        </div>
      )}
    </OutreachFlowShell>
  )
}
