'use client'

import { shortOutreachDate } from '../outreachDate.util'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useMutation } from '@tanstack/react-query'
import { FetchError } from 'ofetch'
import {
  PHONE_BANKING_MAX_SHEET_COUNT,
  type OutreachDetail,
  type PhoneBankingDraftState,
  PHONE_BANKING_SHEET_SIZE,
  type PhoneBankingCreate,
  type PhoneBankingCreateResponse,
  type PhoneBankingPurpose,
  type PhoneBankingScriptDraftRequest,
  type ProposalLink,
  type RecommendedListVariant,
  type ServePhoneBankingCreate,
  type ServePhoneBankingPurpose,
  type ServePhoneBankingScriptDraftRequest,
  type SocialTone,
  BUILD_CITIZENS_PANEL_PURPOSE,
  COMMUNITY_INPUT_PURPOSE,
} from '@goodparty_org/contracts'
import { Alert, AlertDescription, toast } from '@styleguide'
import { clientRequest } from 'gpApi/typed-request'
import { createFlowDraft, updateFlowDraft } from 'helpers/createOutreachDraft'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  outreachEventProps,
  outreachProduct,
  rememberLaunchSource,
  type OutreachFlowSource,
  type OutreachLaunchSource,
  type OutreachTrackerOrigin,
} from '../../util/outreachAnalytics'
import { extractApiErrorInfo } from 'helpers/extractApiErrorInfo'
import {
  OUTREACH_OPTIONS,
  OUTREACH_TYPES,
} from 'app/dashboard/outreach/constants'
import { ChannelBadge } from '../channelMeta'
import type {
  OutreachEventDetails,
  ProposalEvent,
} from '@goodparty_org/contracts'
import { EventDetailsStep } from '../EventDetailsStep'
import {
  EVENT_DETAILS_TITLE,
  isEventInvite,
  useEventDetails,
} from '../eventDetails'
import { OutreachFlowShell, type FlowShellCta } from '../OutreachFlowShell'
import { GateBanner } from '../gate/GateBanner'
import { GateExplainerModal } from '../gate/GateExplainerModal'
import { EXPLAINER_COPY, planListGateCta } from '../gate/gateCopy'
import { ProGatePitch } from '../gate/ProGatePitch'
import { OutreachGate } from '../gate/OutreachGate'
import { useOutreachGate } from '../gate/useOutreachGate'
import { useLockedAtOpen } from '../gate/useLockedAtOpen'
import { DRAFT_AUTOSAVE_COPY, useDraftAutosave } from '../gate/useDraftAutosave'
import { useContextualPlanPitch } from 'app/dashboard/shared/plan/usePlanPitch'
import { PurposeStep } from '../PurposeStep'
// Intro is a channel-generic v2 component that currently lives under
// social/; reused read-only here (same precedent as RobocallPurposeStep).
import { Intro } from '../social/Intro'
import {
  OutreachAudienceStep,
  type OutreachAudienceCopy,
} from '../audience/OutreachAudienceStep'
import {
  intentForOutreachPurpose,
  useOutreachAudience,
  type ProposedAudience,
} from '../audience/useOutreachAudience'
import { purposeForRecommendedVariant } from '../audience/recommendedListMapping.util'
import {
  PHONE_BANKING_PURPOSES,
  phoneBankingPurposeNameSuggestion,
} from '../phoneBankingPurposes'
import {
  SERVE_PHONE_BANKING_PURPOSES,
  servePhoneBankingPurposeNameSuggestion,
} from '../servePhoneBankingPurposes'
import { ScriptStep } from './ScriptStep'
import { SheetCountStep } from './SheetCountStep'
import { DownloadStep } from './DownloadStep'
import { CommunityInputQuestionStep } from '../CommunityInputQuestionStep'
import { outreachLandingStep } from '../landingStep'

type StepId =
  | 'purpose'
  | 'details'
  | 'question'
  | 'who'
  | 'script'
  | 'sheets'
  | 'download'

// Two purposes each insert one step after `purpose`, and no purpose inserts
// both — so the order is DERIVED rather than one constant per shape. That is
// also what keeps the progress bar honest: a hardcoded length would draw five
// segments for a six-step flow. The question purpose is the same slug on both
// surfaces: Win's "Hear from voters" and Serve's community input.
//
// The question step is NOT gated on either issue-capture flag. The create
// contract requires a question whenever the purpose is community_input, so a
// flow that skipped this step would 400 on save with nothing on screen
// explaining why.
const stepOrderFor = (
  purpose: PhoneBankingFlowPurpose | null,
  civicPanelInvite: boolean,
): StepId[] =>
  civicPanelInvite
    ? ['script', 'download']
    : isEventInvite(purpose)
      ? ['purpose', 'details', 'who', 'script', 'sheets', 'download']
      : purpose === COMMUNITY_INPUT_PURPOSE
        ? ['purpose', 'question', 'who', 'script', 'sheets', 'download']
        : ['purpose', 'who', 'script', 'sheets', 'download']

const STEP_TITLES: Record<StepId, string> = {
  purpose: 'What do you want to do?',
  details: EVENT_DETAILS_TITLE,
  question: 'What do you want to learn?',
  who: 'Who do you want to reach?',
  script: 'Write your call script',
  sheets: 'How many call sheets would you like me to create?',
  // Deliberately distinct from DownloadStep's own dynamic (singular/plural)
  // "ready" title — this is only the sr-only shell title, and matching
  // either variant exactly would make it collide with the visible one for
  // that variant while staying non-unique text across the two states.
  download: 'Download your call sheets',
}

// Serve's promises the read-back an official gets; Win's says only what is
// already true of the script this flow drafts.
const QUESTION_STEP_BODY = {
  win: 'Your callers will ask this on every call.',
  serve: 'We will read this back to you with what people said.',
}

// A civic panel invite arrives with its script written, so the step asks for
// a review rather than a draft. An elected official makes the calls
// themselves, so Serve's body names no volunteers.
const CIVIC_PANEL_SCRIPT_INTRO = {
  title: 'Does this call script sound right?',
  body: {
    win: 'Your volunteers will read this on each call. Edit anything you like.',
    serve: "You'll read this on each call. Edit anything you like.",
  },
}

const CIVIC_PANEL_LIST_MISSING =
  "We couldn't find this call list. Close this and try again."

const GENERIC_CREATE_ERROR_MESSAGE =
  "We couldn't create your call sheets. Try again."

// Phone banking is free (volunteers make the calls) — 0 tells the shared
// audience step to omit the cost line entirely rather than show "for $0.00".
const PRICE_PER_CONTACT =
  OUTREACH_OPTIONS.find((o) => o.type === OUTREACH_TYPES.phoneBanking)?.cost ??
  0

// ENG-10930/ENG-10931: the audience step is the shared OutreachAudienceStep +
// useOutreachAudience (same wiring as RobocallFlow) — no hardcoded
// "Recommended list" default, and the builder exposes every CRM filter
// dimension (VoterFileStep) instead of the four PhoneBankingFiltersSchema
// used to restrict it to.
const WIN_PHONE_BANKING_AUDIENCE_COPY: OutreachAudienceCopy = {
  pickerTitle: 'Who do you want to reach?',
  pickerBody:
    'Select a list or create a new one. Lists include all voters with a phone number.',
  filtersTitle: 'Build a voter list',
  filtersBody: 'Pick filters to define who this list reaches.',
  // ENG-10948: phone banking dials whichever number a voter has (cell first,
  // see phoneBankingList.service.ts's pickDialNumber) rather than requiring
  // one — without this, the Cell phone/Landline filter groups read as a
  // reachability requirement instead of the optional narrowing they are.
  filtersHint:
    'Phone banking calls whichever number a voter has, cell first. The cell phone and landline filters are optional narrowing.',
  nameTitle: 'Name your list',
  nameBody: 'You can rename it any time.',
  reachVerb: 'Reach',
  reachNoun: 'voters by phone banking',
  // ENG-10957: a real 91k list had 27% of contacts with no phone at all —
  // the reach count is correct but reads as a bug next to the list size the
  // candidate knows, so spell the delta out.
  reachableOfTotalLine: (reachable, total) =>
    `${reachable.toLocaleString()} of this list's ${total.toLocaleString()} contacts have a phone number and will be included.`,
  unitCostLabel: '',
}

// Serve's constituent-framed variant (ENG-10970) — same structure, same
// ENG-10948/10957 intent, "voters"/"campaign" swapped for "constituents"/
// "list". reachableOfTotalLine is voter-neutral ("contacts") already and is
// shared as-is, and so is pickerTitle ("Who are you calling?" is channel
// framing — a phone call on both surfaces — not voter framing; the ticket
// pins the serve overrides to the five voter/campaign-framed strings).
const SERVE_PHONE_BANKING_AUDIENCE_COPY: OutreachAudienceCopy = {
  ...WIN_PHONE_BANKING_AUDIENCE_COPY,
  pickerBody:
    'Select a list or create a new one. Lists include all constituents with a phone number.',
  filtersTitle: 'Build a constituent list',
  filtersBody: 'Pick filters to define who this list reaches.',
  filtersHint:
    'Phone banking calls whichever number a constituent has, cell first. The cell phone and landline filters are optional narrowing.',
  reachNoun: 'constituents by phone banking',
}

// Count-only overlay on the in-flow builder count (same wiring as robocall's
// { hasLandline: true }): the freeze keeps only people with a dialable
// number (pickDialNumber), so the running total must count cell OR landline
// rather than every matching voter (ENG-10957). The saved list itself stays
// overlay-free and reusable by other channels.
const PHONE_BANKING_COUNT_OVERLAY = { hasAnyPhone: true }

// The purpose union across every surface the flow can render — same
// convention as SocialFlow's SocialFlowPurpose.
export type PhoneBankingFlowPurpose =
  | PhoneBankingPurpose
  | ServePhoneBankingPurpose

interface PhoneBankingFlowDraftInput {
  purpose: PhoneBankingFlowPurpose
  tone: SocialTone
  currentDraft?: string
  previousDraft?: string
  instructions?: string
  communityInputQuestion?: string
  event?: OutreachEventDetails
}

interface PhoneBankingFlowCreateInput extends ProposalLink {
  name: string
  script: string
  sheetCount: number
  purpose: PhoneBankingFlowPurpose
  voterFileFilterId: number
  // community_input only, where the contract requires it on both surfaces.
  communityInputQuestion?: string
  // Win only: the campaign-plan task the flow was opened from, which the
  // task list marks done once the list is built.
  trackerTaskId?: string
  // The saved draft this list was finished from, removed by the same create.
  sourceDraftOutreachId?: number
}

// A caller-supplied surface parametrizes purpose cards, the name-suggestion
// lookup, the audience-step copy, and which network the flow's two mutations
// hit — everything else (steps, shell, tone/Improve, the audience picker's
// reachabilityKey/countOverlay) is shared. Mirrors SocialFlowSurface.
export interface PhoneBankingFlowSurface {
  // Which product this surface belongs to. Read only for copy the
  // per-surface records below don't reach — the shared steps' own strings.
  isServe: boolean
  purposes: { id: PhoneBankingFlowPurpose; label: string }[]
  nameSuggestion: (purpose: PhoneBankingFlowPurpose) => string
  audienceCopy: OutreachAudienceCopy
  endpoints: {
    draft: (input: PhoneBankingFlowDraftInput) => Promise<string>
    createList: (
      input: PhoneBankingFlowCreateInput,
    ) => Promise<PhoneBankingCreateResponse>
  }
}

// The default surface — Win's campaign-scoped endpoints, unchanged from the
// flow's pre-parametrization behavior. The cast on each call is safe because
// this surface's `purposes` only ever contains PhoneBankingPurpose members,
// and the flow only ever calls these endpoints with a purpose drawn from
// them.
const WIN_PHONE_BANKING_SURFACE: PhoneBankingFlowSurface = {
  isServe: false,
  purposes: PHONE_BANKING_PURPOSES,
  nameSuggestion: phoneBankingPurposeNameSuggestion,
  audienceCopy: WIN_PHONE_BANKING_AUDIENCE_COPY,
  endpoints: {
    draft: async (input) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/phone-banking/draft',
        input as PhoneBankingScriptDraftRequest,
      )
      return data.draft
    },
    createList: async ({
      name,
      script,
      sheetCount,
      purpose,
      communityInputQuestion,
      voterFileFilterId,
      trackerTaskId,
      proposalKey,
      sourceDraftOutreachId,
    }) => {
      // Named, not rest-spread: Win's create is strict and takes a
      // Campaign Manager card's key alone, never the rest of a Serve link.
      const { data } = await clientRequest('POST /v1/phone-banking/lists', {
        name,
        script,
        sheetCount,
        purpose,
        communityInputQuestion,
        voterFileFilterId,
        trackerTaskId,
        sourceDraftOutreachId,
        ...(proposalKey !== undefined && { proposalKey }),
      } as PhoneBankingCreate)
      return data
    },
  },
}

// Serve's org-scoped endpoints (ENG-10970). Not yet mounted by any flow —
// the wiring ticket passes this as PhoneBankingFlow's `surface` prop on the
// serve phone-banking tile.
export const SERVE_PHONE_BANKING_SURFACE: PhoneBankingFlowSurface = {
  isServe: true,
  purposes: SERVE_PHONE_BANKING_PURPOSES,
  nameSuggestion: servePhoneBankingPurposeNameSuggestion,
  audienceCopy: SERVE_PHONE_BANKING_AUDIENCE_COPY,
  endpoints: {
    draft: async (input) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/serve/phone-banking/draft',
        input as ServePhoneBankingScriptDraftRequest,
      )
      return data.draft
    },
    createList: async (input) => {
      const { data } = await clientRequest(
        'POST /v1/phone-banking/serve/lists',
        input as ServePhoneBankingCreate,
      )
      return data
    },
  },
}

interface PhoneBankingFlowProps {
  open: boolean
  onClose: () => void
  // `replacedDraftId` is the saved draft the list was finished from, which
  // the create removed.
  onSaved?: (
    outreachId: number,
    name: string,
    replacedDraftId: number | null,
  ) => void
  // A paid candidate or an official: the call list saves as a draft from the
  // script step on, and Exit keeps it. Off, Exit asks to discard changes.
  savesDrafts?: boolean
  // The saved draft the flow reopens on.
  resumeDraft?: OutreachDetail | null
  // Exit saved the draft: the caller refreshes its history.
  onDraftSaved?: () => Promise<void> | void
  surface?: PhoneBankingFlowSurface
  // A ?listId= deep link's saved list, handed over by the hub tile's click —
  // applied to the who step's picker once the saved lists resolve.
  preselectedListId?: number
  // `?recommended=` off the voter data page: a recommendation not saved yet,
  // which the who step saves on arrival (see useOutreachAudience).
  preselectedRecommendedVariant?: RecommendedListVariant
  // A script already written, from a chat card's outreach proposal. Opens on
  // the who step under `custom`, the same seed SmsFlow's `initialScript` is.
  initialScript?: string
  // Opens past the purpose picker on this purpose and drafts for it, as an
  // entry that already answered it (a civic panel plan's call step).
  initialPurpose?: PhoneBankingFlowPurpose
  // The list name a chat card proposal already knows, so the script step does
  // not stop on an empty required field. Editable like any typed name.
  initialName?: string
  // An audience a chat card counted but did not save: the who step opens on
  // the list builder already filled in, and saves it when the official
  // confirms and names it.
  proposedAudience?: ProposedAudience
  // The chat card proposal this flow was opened from. Rides on the create so
  // the list is linked to its priority, and a second completion of the same
  // proposal hands back the first list rather than building another.
  proposalLink?: ProposalLink
  // The tracker task this flow was launched from, carried onto the created
  // list so every call logged against it joins back to the task.
  tracker?: OutreachTrackerOrigin
  // Where the flow was opened from, for its stage events and the Pro gate.
  source: OutreachFlowSource
  // The agent surface that launched this call list, for the Outreach events.
  launchSource?: OutreachLaunchSource
  // What an agent's proposal knows about the event it invites people to; the
  // details step opens on it.
  initialEvent?: ProposalEvent
  // A civic panel short group's call list (useReachList): the goal, the list
  // and this script are known, so the flow is the script and its create,
  // with the sheet count sized to the list.
  civicPanelInvite?: { script: string }
}

// Flow state is flat client state owned here. With `savesDrafts` it is also
// kept as a draft from the script step on, and reopens from one.
export const PhoneBankingFlow = ({
  open,
  onClose,
  onSaved,
  savesDrafts = false,
  resumeDraft = null,
  onDraftSaved,
  surface = WIN_PHONE_BANKING_SURFACE,
  preselectedListId,
  preselectedRecommendedVariant,
  initialScript,
  initialPurpose,
  initialName,
  proposedAudience,
  proposalLink,
  tracker,
  source,
  launchSource,
  initialEvent,
  civicPanelInvite,
}: PhoneBankingFlowProps) => {
  // A draft reopened from history carries its campaign-plan task, which the
  // hub does not hand back as `tracker`.
  const trackerTaskId =
    tracker?.trackerTaskId ?? resumeDraft?.trackerTaskId ?? null
  const router = useRouter()
  // Milestone 2's in-flow gate. Phone banking saves no draft — the list is
  // the deliverable and nothing exists until create — so the gate stands in
  // front of the one write instead of behind a saved row.
  const gate = useOutreachGate('phone-bank')
  const planPitch = useContextualPlanPitch()
  const lockedAtOpen = useLockedAtOpen(open, gate)
  const [gateOpen, setGateOpen] = useState(false)
  // WHICH gesture opened the gate. The banner rides every step, so its
  // explainer can open the gate long before the candidate has reached the
  // one write this flow makes — finishing there must not buy a list they
  // never asked for.
  const [gateOrigin, setGateOrigin] = useState<'create' | 'explainer' | null>(
    null,
  )
  // The label of the button that opened the gate, for Flow Started.
  const [gateCta, setGateCta] = useState<string | undefined>(undefined)
  const [explainerOpen, setExplainerOpen] = useState(false)
  // Flag on, a free candidate's gesture opens the Pro pitch as a dialog over
  // the step they pressed it on, and only its Join opens the wizard.
  const [pitchOpen, setPitchOpen] = useState(false)
  const [stepId, setStepId] = useState<StepId>('purpose')
  const [purpose, setPurpose] = useState<PhoneBankingFlowPurpose | null>(null)
  // The civic panel invite only goes out in the managed panel's texts.
  const offeredPurposes = surface.purposes.filter(
    ({ id }) => id !== BUILD_CITIZENS_PANEL_PURPOSE,
  )
  // What this effort is asking, collected on the step that follows a
  // community_input purpose. Required there by contract, so the step's
  // Continue stays disabled until it is filled in.
  const [question, setQuestion] = useState('')
  const resumedState =
    resumeDraft?.draftState?.channel === 'phoneBanking'
      ? resumeDraft.draftState
      : null
  // The step a reopened draft lands on: where the flow stood at its last
  // save. Read when the save runs, so it is a ref.
  const draftStepRef = useRef<PhoneBankingDraftState['step']>('script')
  const eventDetails = useEventDetails({
    enabled: open && isEventInvite(purpose),
    isServe: surface.isServe,
    proposed: resumedState?.event ?? initialEvent,
  })
  const { reset: resetEventDetails } = eventDetails
  // The details the current script was written from, so an unchanged
  // Continue back through the details step keeps the script.
  const draftedEventRef = useRef<string | null>(null)

  const [tone, setTone] = useState<SocialTone>('warm')
  const [script, setScript] = useState('')
  // Whether the words are the candidate's (typed, seeded or polished) rather
  // than an untouched fresh draft, as on SMS and social: a tone change
  // polishes them instead of replacing them, and a walkback never re-drafts
  // over them.
  const [ownWords, setOwnWords] = useState(false)
  const [instructions, setInstructions] = useState('')
  const [sheetCount, setSheetCount] = useState(1)
  // Whether the candidate has manually changed the sheet count — gates the
  // audience-derived default below so it never clobbers a deliberate choice.
  const [sheetCountEdited, setSheetCountEdited] = useState(false)
  const [name, setName] = useState('')
  const [nameEdited, setNameEdited] = useState(false)
  const [saved, setSaved] = useState(false)
  const [createResponse, setCreateResponse] =
    useState<PhoneBankingCreateResponse | null>(null)
  const [civicPanelListMissing, setCivicPanelListMissing] = useState(false)

  // Guards against an out-of-order draft response (or one from a closed
  // flow) clobbering a newer draft — same convention as SocialFlow.
  const draftRequestRef = useRef(0)
  // Whether the last draft call was an Improve, so Try again repeats the
  // kind of call that failed (a Regenerate or an Improve) with what is on
  // screen now, such as instructions edited since.
  const lastDraftWasImproveRef = useRef(false)

  // Reference equality against the Win singleton default, not a purpose
  // check: recommended lists are Win-only (the endpoint 400s an eo- org
  // outright), and Serve's own purpose vocabulary reuses some of the same
  // slug strings (introduce_myself, event_invite, custom) for an unrelated,
  // non-electoral meaning, so the purpose string alone can't tell the two
  // apart.
  const isWinPhoneBanking = surface === WIN_PHONE_BANKING_SURFACE
  const recommendedListIntent =
    isWinPhoneBanking && purpose
      ? intentForOutreachPurpose(purpose as PhoneBankingPurpose)
      : null

  const audience = useOutreachAudience({
    open,
    active: stepId === 'who',
    reachabilityKey: 'phoneBanking',
    countOverlay: PHONE_BANKING_COUNT_OVERLAY,
    recommendedListIntent,
    preselectedRecommendedVariant,
    ...(proposedAudience && { proposedAudience }),
  })
  const {
    reset: resetAudience,
    onSelect: selectAudienceList,
    lists: audienceLists,
    listsFetching: audienceListsFetching,
  } = audience

  const draftMutation = useMutation({
    mutationFn: (input: PhoneBankingFlowDraftInput) =>
      surface.endpoints.draft(input),
  })

  const createMutation = useMutation({
    mutationFn: () => {
      const voterFileFilterId = audience.selectedListId
      if (voterFileFilterId === null) {
        throw new Error('No audience selected')
      }
      return surface.endpoints.createList({
        name: name.trim(),
        script: script.trim(),
        sheetCount,
        purpose: purpose as PhoneBankingFlowPurpose,
        voterFileFilterId,
        ...(purpose === COMMUNITY_INPUT_PURPOSE
          ? { communityInputQuestion: question.trim() }
          : {}),
        ...(trackerTaskId && !surface.isServe ? { trackerTaskId } : {}),
        ...(autosave.draftId !== null && {
          sourceDraftOutreachId: autosave.draftId,
        }),
        ...proposalLink,
      })
    },
    onSuccess: (response) => {
      setCreateResponse(response)
      setSaved(true)
      setStepId('download')
      trackEvent(EVENTS.Outreach.PhoneBanking.ListCreated, {
        product: outreachProduct(surface.isServe),
        // Always true now: every audience is a saved VoterFileFilter (picked
        // or just built) — even an all-voters list built with no criteria
        // (ENG-10960) persists as one. Kept for analytics-schema continuity.
        filtersApplied: true,
        listSize: response.personCount,
        ...(purpose ? { purpose } : {}),
        ...(proposalLink?.priorityId
          ? { priorityId: proposalLink.priorityId }
          : {}),
        ...(launchSource ? { launchSource } : {}),
      })
      // The cross-channel sibling of the event above. Phone banking is
      // one-to-one, so creating the list is NOT reaching anyone — completion
      // is every entry being called. This event is what a created →
      // contacted → completed funnel counts, and it is uniform across
      // channels where `ListCreated`'s batch-sizing fields are not.
      trackEvent(EVENTS.Dashboard.VoterContact.CampaignCreated, {
        ...outreachEventProps({
          channel: 'phoneBanking',
          isServe: surface.isServe,
          campaignName: name.trim(),
          recipientCount: response.personCount,
          ...(response.outreachId != null
            ? { outreachCampaignId: response.outreachId }
            : {}),
          listId: response.id,
          audienceSource: audience.audienceSource,
          sentToCivicPanel: audience.sentToCivicPanel,
          ...(tracker ? { tracker } : {}),
          ...(purpose ? { purpose } : {}),
          ...(proposalLink?.priorityId
            ? { priorityId: proposalLink.priorityId }
            : {}),
          launchSource,
        }),
      })
      rememberLaunchSource('phoneBanking', response.id, launchSource)
      if (response.outreachId != null) {
        onSaved?.(response.outreachId, response.name, autosave.draftId)
      }
    },
  })

  const draftState = (): PhoneBankingDraftState | null =>
    purpose && script.trim().length > 0
      ? {
          channel: 'phoneBanking',
          step: draftStepRef.current,
          purpose,
          ...(purpose === COMMUNITY_INPUT_PURPOSE && question.trim()
            ? { communityInputQuestion: question.trim() }
            : {}),
          ...(isEventInvite(purpose) && eventDetails.event
            ? { event: eventDetails.event }
            : {}),
          tone,
          script,
          ownWords,
          instructions,
          sheetCount,
        }
      : null
  // "Write my own" names nothing, so its drafts carry the day they were
  // started to tell them apart.
  const draftDayRef = useRef<string | null>(null)
  useEffect(() => {
    if (!open) draftDayRef.current = null
  }, [open])
  const draftName = () => {
    if (name.trim()) return name.trim()
    if (!purpose) return ''
    if (purpose !== 'custom') return surface.nameSuggestion(purpose)
    draftDayRef.current ??= shortOutreachDate(
      resumeDraft?.createdAt ?? new Date(),
    )
    return `${surface.nameSuggestion(purpose)}, ${draftDayRef.current}`
  }
  const draftListId =
    audience.selectedListId ?? resumeDraft?.voterFileFilterId ?? null
  const draftRecipientCount =
    audience.selectedListId !== null
      ? audience.reachableCount
      : (resumeDraft?.plannedRecipientCount ?? null)
  const draftPayload = (state: PhoneBankingDraftState) => ({
    outreachType: 'nativePhoneBanking' as const,
    name: draftName(),
    // A reopened draft's list is picked only once the saved lists load; a
    // save before that keeps the list it had rather than clearing it.
    ...(draftListId !== null && { voterFileFilterId: draftListId }),
    ...(draftRecipientCount !== null && {
      plannedRecipientCount: draftRecipientCount,
    }),
    draftState: state,
    ...(trackerTaskId && !surface.isServe ? { trackerTaskId } : {}),
  })

  // A chat card's list carries its proposal link, and a civic panel invite
  // is one press: neither is saved as a draft.
  const autosavesDraft =
    savesDrafts && !saved && !proposalLink && !civicPanelInvite
  const autosave = useDraftAutosave({
    enabled: autosavesDraft,
    open,
    initialDraft: resumeDraft,
    create: () => {
      const state = draftState()
      return state
        ? createFlowDraft(surface.isServe, draftPayload(state))
        : Promise.resolve(null)
    },
    update: (id) => {
      const state = draftState()
      return state
        ? updateFlowDraft(surface.isServe, id, draftPayload(state))
        : Promise.resolve(null)
    },
    onCreated: (created) =>
      trackEvent(
        EVENTS.Outreach.Draft.Saved,
        outreachEventProps({
          channel: 'phoneBanking',
          isServe: surface.isServe,
          campaignName: created.name ?? draftName(),
          outreachCampaignId: created.id,
          ...(audience.reachableCount !== null
            ? { recipientCount: audience.reachableCount }
            : {}),
          ...(audience.selectedListId !== null
            ? { listId: audience.selectedListId }
            : {}),
          audienceSource: audience.audienceSource,
          sentToCivicPanel: audience.sentToCivicPanel,
          ...(tracker ? { tracker } : {}),
          launchSource,
          ...(purpose ? { purpose } : {}),
        }),
      ),
  })

  const { mutate: draftMutate, reset: resetDraftMutation } = draftMutation
  const { reset: resetCreateMutation } = createMutation

  // Fresh flow every open — a cancelled-then-reopened flow must not resume a
  // half-built list (same convention as SocialFlow).
  useEffect(() => {
    if (!open) return
    draftRequestRef.current += 1
    // A carried-in recommendation opens past the purpose picker, on the
    // purpose its intent maps onto: the candidate answered that question by
    // picking the card. It drafts for that purpose too, below, exactly as a
    // tap on the card would.
    // A seeded script wins over a carried purpose: the words are already
    // chosen, so drafting for a purpose would throw them away.
    const carriedPurpose = initialScript
      ? null
      : (initialPurpose ??
        (preselectedRecommendedVariant
          ? purposeForRecommendedVariant(preselectedRecommendedVariant)
          : null))
    // The list is not resolved yet, so this lands on the who step at most;
    // the preselection below moves on to the script once it resolves.
    setStepId(
      outreachLandingStep({
        purposeSettled: carriedPurpose !== null,
        audienceSettled: false,
        messageSettled: Boolean(initialScript),
      }) === 'purpose'
        ? 'purpose'
        : 'who',
    )
    setPurpose(initialScript ? 'custom' : carriedPurpose)
    setTone('warm')
    setScript(initialScript ?? '')
    setOwnWords(Boolean(initialScript))
    setInstructions('')
    setSheetCount(1)
    setSheetCountEdited(false)
    setName(initialName ?? '')
    setNameEdited(Boolean(initialName))
    setSaved(false)
    setCreateResponse(null)
    setCivicPanelListMissing(false)
    setGateOpen(false)
    setGateOrigin(null)
    setGateCta(undefined)
    setExplainerOpen(false)
    resetDraftMutation()
    resetCreateMutation()
    resetAudience()
    resetEventDetails()
    draftedEventRef.current = null
    draftStepRef.current = resumedState?.step ?? 'script'
    if (resumedState) {
      setPurpose(resumedState.purpose as PhoneBankingFlowPurpose)
      setQuestion(resumedState.communityInputQuestion ?? '')
      setTone(resumedState.tone)
      setScript(resumedState.script)
      setOwnWords(resumedState.ownWords)
      setInstructions(resumedState.instructions)
      setSheetCount(resumedState.sheetCount)
      setSheetCountEdited(true)
      setName(resumeDraft?.name ?? '')
      setNameEdited(Boolean(resumeDraft?.name))
      // The list lands once the saved lists resolve; a draft saved with none
      // reopens on choosing one.
      setStepId(resumeDraft?.voterFileFilterId ? resumedState.step : 'who')
      return
    }
    if (civicPanelInvite) {
      setStepId('script')
      setPurpose(BUILD_CITIZENS_PANEL_PURPOSE)
      setScript(civicPanelInvite.script)
      setOwnWords(true)
      return
    }
    // An event invite drafts once its details are in, off the details step.
    const carriedEvent =
      carriedPurpose !== null && isEventInvite(carriedPurpose)
    if (carriedEvent) setStepId('details')
    if (carriedPurpose && !carriedEvent) {
      // requestDraft's own body, inlined: it reads the instructions state,
      // which the reset above has not flushed yet, and this effect cannot
      // depend on a closure that is fresh every render.
      const requestId = ++draftRequestRef.current
      lastDraftWasImproveRef.current = false
      draftMutate(
        { purpose: carriedPurpose, tone: 'warm' },
        {
          onSuccess: (generated) => {
            if (requestId !== draftRequestRef.current) return
            setScript(generated)
            setOwnWords(false)
          },
        },
      )
    }
  }, [
    open,
    resetDraftMutation,
    resetCreateMutation,
    resetAudience,
    resetEventDetails,
    draftMutate,
    preselectedRecommendedVariant,
    initialScript,
    initialPurpose,
    initialName,
    civicPanelInvite,
    resumeDraft,
    resumedState,
  ])

  // Applies the handed-over preselected list to the who step's picker once
  // the saved lists resolve — and only when the id matches a picker row, so
  // a deleted/foreign/invented id is a missed preselection, never a broken
  // step (the same rule door knocking's CreateListFlow applies on its end of
  // the ?listId= handoff). Spent once per open, whether or not it matched:
  // backing off the who step deliberately discards the selection, and
  // re-applying it there would snap back a list the candidate just
  // dismissed. Declared after the fresh-open reset above so its selection
  // lands on top of the reset in the same commit.
  const preselectSpentRef = useRef(false)
  const resumedListId = resumedState
    ? (resumeDraft?.voterFileFilterId ?? undefined)
    : undefined
  useEffect(() => {
    if (!open) {
      preselectSpentRef.current = false
      return
    }
    const listId = resumedListId ?? preselectedListId
    if (preselectSpentRef.current || listId === undefined) return
    // isFetching, not isLoading: a re-opened flow serves stale cached lists
    // during its refetch (staleTime 0), and matching against that cache could
    // select a list deleted since the last open — spent-ref means no
    // recovery. Wait for settled fresh data.
    if (audienceListsFetching) return
    preselectSpentRef.current = true
    if (resumedListId !== undefined) {
      // A reopened draft whose list is gone asks for another.
      if (audienceLists.some((list) => list.id === resumedListId)) {
        selectAudienceList(resumedListId)
      } else {
        setStepId('who')
      }
      return
    }
    if (audienceLists.some((list) => list.id === listId)) {
      selectAudienceList(listId)
      if (civicPanelInvite) return
      // A caller that handed over the script, or a purpose to draft one for
      // (a civic panel plan's call step), as well as the list lands on the
      // script, but only once the list really resolved: a script with no
      // audience behind it would strand the official on a step whose
      // Continue cannot pass. An event invite stays on its details step.
      const landing = outreachLandingStep({
        purposeSettled:
          !initialScript &&
          initialPurpose !== undefined &&
          !isEventInvite(initialPurpose),
        audienceSettled: true,
        messageSettled: Boolean(initialScript),
      })
      if (landing === 'message') setStepId('script')
    } else if (civicPanelInvite) {
      // The flow opened on the script, with no list to create it on.
      setCivicPanelListMissing(true)
    }
  }, [
    open,
    preselectedListId,
    audienceLists,
    audienceListsFetching,
    selectAudienceList,
    initialScript,
    initialPurpose,
    civicPanelInvite,
    resumedListId,
  ])

  // Sizes the default sheet count to the audience once it resolves, instead
  // of leaving it at 1 (ENG-10941) — reachableCount counts PEOPLE while
  // entries are distinct PHONES (households collapse), so this is an
  // upper-bound heuristic, fine for a default. Skipped once the candidate has
  // touched the field themselves.
  useEffect(() => {
    if (!open) return
    if (sheetCountEdited) return
    if (audience.reachableCount === null) return
    setSheetCount(
      Math.min(
        PHONE_BANKING_MAX_SHEET_COUNT,
        Math.max(
          1,
          Math.ceil(audience.reachableCount / PHONE_BANKING_SHEET_SIZE),
        ),
      ),
    )
  }, [open, sheetCountEdited, audience.reachableCount])

  const handleSheetCountChange = (count: number) => {
    setSheetCountEdited(true)
    setSheetCount(count)
  }

  const stepOrder = stepOrderFor(purpose, civicPanelInvite !== undefined)
  const stepIndex = stepOrder.indexOf(stepId)

  const audienceLabel = audience.selectedList?.name ?? ''

  // Requests an AI script draft for the given purpose/tone; with
  // currentDraft it polishes that text in place (Improve with AI) instead
  // of writing fresh — the one generated path allowed for the custom
  // purpose, mirroring SocialFlow's requestDraft. previousDraft rides only
  // on a fresh generation (Regenerate / a tone change) — it tells the model
  // what the candidate just rejected so a re-roll actually varies
  // (ENG-10937). instructionsOverride is the candidate's own freeform
  // steering and applies on either path (ENG-10936); it defaults to the
  // current instructions state, but handleSelectPurpose must pass '' — it
  // resets instructions in the same tick, and the state update hasn't
  // flushed yet when the immediate draft request fires, so reading the
  // instructions closure here would still send the value from before the
  // reset.
  const requestDraft = (
    nextPurpose: PhoneBankingFlowPurpose | null,
    nextTone: SocialTone,
    currentDraft?: string,
    previousDraft?: string,
    instructionsOverride: string = instructions,
  ) => {
    if (!nextPurpose) return
    if (nextPurpose === 'custom' && currentDraft === undefined) return
    const requestId = ++draftRequestRef.current
    lastDraftWasImproveRef.current = currentDraft !== undefined
    const trimmedInstructions = instructionsOverride.trim()
    // Read here and passed as a variable, the way `instructions` is: the
    // question is what a community-input effort exists to ask, so the script
    // has to close on it rather than on a generic issue question.
    const askedQuestion =
      nextPurpose === COMMUNITY_INPUT_PURPOSE ? question.trim() : ''
    const event = isEventInvite(nextPurpose) ? eventDetails.event : null
    draftMutate(
      {
        purpose: nextPurpose,
        tone: nextTone,
        ...(event ? { event } : {}),
        ...(currentDraft === undefined ? {} : { currentDraft }),
        ...(previousDraft === undefined ? {} : { previousDraft }),
        ...(trimmedInstructions === ''
          ? {}
          : { instructions: trimmedInstructions }),
        ...(askedQuestion === ''
          ? {}
          : { communityInputQuestion: askedQuestion }),
      },
      {
        onSuccess: (generated) => {
          if (requestId !== draftRequestRef.current) return
          setScript(generated)
          setOwnWords(currentDraft !== undefined)
        },
      },
    )
  }

  const handleSelectPurpose = (selected: PhoneBankingFlowPurpose) => {
    // Picking the purpose already chosen keeps the script: a duplicate, or a
    // handed-over script, opens on `custom` with its words, and Back then that
    // same card must not wipe them. Robocall's handler does the same.
    if (selected === purpose && script.trim()) {
      setStepId(
        isEventInvite(selected)
          ? 'details'
          : selected === COMMUNITY_INPUT_PURPOSE
            ? 'question'
            : 'who',
      )
      return
    }
    // A draft that failed for another purpose is not this one's to retry.
    if (selected !== purpose) resetDraftMutation()
    setPurpose(selected)
    // Reset tone/script/instructions state on every pick of a new purpose
    // (including re-picks after Back), not just the first one — otherwise picking
    // 'custom' after viewing another purpose's script carries that script
    // over instead of starting blank (custom skips the draft call, so
    // nothing else clears it), the tone pill can show a stale selection that
    // doesn't match the newly requested draft's tone, and stale instructions
    // typed for the old purpose would silently ride along on the new one's
    // draft request.
    setTone('warm')
    setScript('')
    setOwnWords(false)
    setInstructions('')
    // Same staleness as the four above, and the one with teeth: the question
    // step's Continue only guards emptiness, so a question typed for an
    // earlier community-input pick would sail through as this effort's.
    setQuestion('')
    draftedEventRef.current = null
    // Two purposes are not fully specified by this pick, and both defer the
    // draft to the step that completes them: an event invite has no date or
    // place yet, and a community-input effort has not been asked what it is
    // asking. A script drafted here would be written before the one thing it
    // has to carry. Every other purpose is complete, so it drafts now.
    if (isEventInvite(selected)) {
      setStepId('details')
      return
    }
    if (selected === COMMUNITY_INPUT_PURPOSE) {
      setStepId('question')
      return
    }
    setStepId('who')
    requestDraft(selected, 'warm', undefined, undefined, '')
  }

  const handleEventDetailsContinue = () => {
    const drafted = JSON.stringify(eventDetails.event)
    if (draftedEventRef.current !== drafted) {
      draftedEventRef.current = drafted
      setTone('warm')
      setScript('')
      setOwnWords(false)
      requestDraft(purpose, 'warm')
    }
    setStepId('who')
  }

  const handleToneChange = (nextTone: SocialTone) => {
    if (nextTone === tone) return
    setTone(nextTone)
    // The candidate's own words are polished in the new tone, never
    // replaced by a fresh draft in it.
    if (ownWords) {
      if (script.trim()) requestDraft(purpose, nextTone, script.trim())
      return
    }
    if (!purpose || purpose === 'custom') return
    // An untouched draft is the model's, so the new tone is a fresh draft
    // that should not repeat it.
    requestDraft(purpose, nextTone, undefined, script.trim() || undefined)
  }

  const handleScriptChange = (value: string) => {
    setScript(value)
    setOwnWords(true)
    // An edit wins over a reply still in flight, which would otherwise land
    // on top of it. Dropping the call also clears a failed one's error.
    draftRequestRef.current += 1
    if (draftMutation.isPending || draftMutation.isError) resetDraftMutation()
  }

  // Auto-suggests the campaign name from the purpose on entering the script
  // step — only while the user hasn't typed their own (nameEdited). The
  // custom purpose gets no suggestion: the caller is writing their own script,
  // so there is nothing to infer a name from.
  useEffect(() => {
    if (stepId !== 'script') return
    if (nameEdited) return
    if (!purpose || purpose === 'custom') return
    setName(surface.nameSuggestion(purpose))
  }, [stepId, purpose, nameEdited, surface])

  const handleCreateListContinue = async () => {
    try {
      await audience.createList()
      setStepId('script')
    } catch {
      // createListError renders the inline message below the step.
    }
  }

  // The shell's Continue over a selected recommendation card: saved under
  // the recommendation's own title, then on to the script.
  const handleSelectedRecommendationContinue = async () => {
    if (!audience.selectedRecommendation) return
    try {
      await audience.createRecommendedList(
        audience.selectedRecommendation,
        audience.selectedRecommendation.copy.title,
      )
      setStepId('script')
    } catch {
      // createRecommendedListError renders under the cards.
    }
  }

  const handleBack = () => {
    // Within the builder, Back walks the sub-modes: name -> filters (keeps the
    // built filters), filters -> picker (resetBuilder clears them).
    if (stepId === 'who' && audience.mode === 'name') {
      // Drop any failed-create error so it can't re-flash when the user
      // returns to the name step; keep the built filters.
      audience.clearCreateError()
      audience.setMode('filters')
      return
    }
    if (stepId === 'who' && audience.mode === 'filters') {
      audience.resetBuilder()
      return
    }
    const previous = stepOrder[stepIndex - 1]
    if (!previous) return
    // Backing OFF the who step discards the picked list so a re-entry starts
    // from an empty picker instead of resuming a selection the user just
    // backed out of. Backing INTO who from a later step keeps the selection.
    if (stepId === 'who') resetAudience()
    setStepId(previous)
  }

  const reachedScript =
    stepId === 'script' || stepId === 'sheets' || stepId === 'download'
  const holdsDraft =
    autosavesDraft &&
    (autosave.draftId !== null ||
      autosave.saving ||
      (reachedScript && draftState() !== null))

  // Exit keeps the draft: it saves what is on screen, then closes. A save
  // that fails keeps the flow open, saying so above the buttons.
  const closeFlow = holdsDraft
    ? async () => {
        draftStepRef.current = stepId === 'sheets' ? 'sheets' : 'script'
        if (!(await autosave.save())) return
        toast(DRAFT_AUTOSAVE_COPY.saved)
        await Promise.resolve(onDraftSaved?.()).catch(() => undefined)
        onClose()
      }
    : onClose

  // A saved draft is the opposite of unsaved work: closing loses nothing.
  const dirty = !saved && purpose !== null && !holdsDraft

  const createErrorMessage = createMutation.isError
    ? (extractApiErrorInfo(
        createMutation.error instanceof FetchError
          ? createMutation.error.data
          : undefined,
      ).message ?? GENERIC_CREATE_ERROR_MESSAGE)
    : null

  const audienceCta: FlowShellCta =
    audience.mode === 'filters'
      ? {
          label: audience.builderCounting
            ? 'Continue'
            : `Continue (${(audience.builderCount ?? 0).toLocaleString()})`,
          onClick: () => audience.setMode('name'),
          // No minimum-filter gate (ENG-10960): the step recommends reaching
          // all voters, and an empty filter set builds exactly that list —
          // the backend accepts a criteria-less saved filter.
          disabled:
            audience.builderCounting ||
            audience.builderZeroMatch ||
            audience.builderCapError,
          loading: audience.builderCounting,
        }
      : audience.mode === 'name'
        ? {
            label: 'Create list',
            onClick: () => {
              void handleCreateListContinue()
            },
            disabled: audience.builderName.trim().length === 0,
            loading: audience.createListPending,
          }
        : {
            label:
              audience.reachableCount !== null
                ? `Continue (${audience.reachableCount.toLocaleString()})`
                : 'Continue',
            onClick: () => {
              if (audience.selectedRecommendation) {
                void handleSelectedRecommendationContinue()
                return
              }
              setStepId('script')
            },
            disabled:
              (!audience.selectedList && !audience.selectedRecommendation) ||
              audience.reachableLoading ||
              audience.reachableCount === null ||
              audience.reachableCount === 0,
            loading:
              audience.reachableLoading ||
              audience.createRecommendedListPending,
          }

  const proPitchGate = planPitch.enabled && gate.requirement === 'pro'

  const exitGate = (): void => {
    setGateOpen(false)
    setPitchOpen(false)
    setGateOrigin(null)
  }

  // The gesture that writes the list: the pitch dialog first for a free
  // candidate under the flag, the gate itself otherwise.
  const openCreateGate = (cta: string): void => {
    setGateOrigin('create')
    setGateCta(cta)
    if (proPitchGate) setPitchOpen(true)
    else setGateOpen(true)
  }

  const openGateFromExplainer = (): void => {
    setGateOrigin('explainer')
    setGateCta(EXPLAINER_COPY.ctaJoin)
    setGateOpen(true)
  }

  // Nothing is written until the official can have the list: a gated press
  // shows the ready screen as a preview, and the gate opens from there
  // (design: the download step's download and Continue both open it).
  const createOrPreview = () => {
    if (gate.requirement !== null) {
      setStepId('download')
      return
    }
    createMutation.mutate()
  }

  const baseCta: FlowShellCta | null = gateOpen
    ? // The gate screens carry their own buttons.
      null
    : saved
      ? {
          label: 'Go to call list',
          onClick: () => {
            if (!createResponse) return
            // The caller page is shared across surfaces by design: it is
            // auth-only (no campaign required) and fetches org-scoped, so
            // serve lists open here too (ENG-10970) — not a per-surface path.
            // The envelope rides along when there is one, so the page can
            // link to what people said on the list (the list read has none).
            router.push(
              createResponse.outreachId === null
                ? `/dashboard/outreach/phone-banking/${createResponse.id}`
                : `/dashboard/outreach/phone-banking/${createResponse.id}?outreachId=${createResponse.outreachId}`,
            )
            onClose()
          },
        }
      : stepId === 'question'
        ? {
            label: 'Continue',
            onClick: () => {
              setStepId('who')
              // The draft deferred at the purpose pick, now that there is a
              // question to write it from. Never over an edited script: a
              // walkback to change the question must not throw away wording
              // the official has already made theirs — Regenerate is how they
              // ask for a rewrite.
              if (!ownWords) {
                requestDraft(purpose, tone, undefined, undefined, instructions)
              }
            },
            // Required by contract, so a blank question would 400 on save
            // several steps later with nothing on screen explaining why.
            disabled: question.trim().length === 0,
          }
        : stepId === 'who'
          ? audienceCta
          : stepId === 'script' && civicPanelInvite
            ? {
                label: 'Create call list',
                onClick: createOrPreview,
                disabled:
                  script.trim().length === 0 ||
                  draftMutation.isPending ||
                  name.trim().length === 0 ||
                  audience.selectedListId === null ||
                  audience.reachableCount === null ||
                  createMutation.isPending,
                loading: audience.reachableLoading || createMutation.isPending,
              }
            : stepId === 'script'
              ? {
                  label: 'Continue',
                  onClick: () => {
                    setStepId('sheets')
                    draftStepRef.current = 'sheets'
                    void autosave.save()
                  },
                  disabled:
                    script.trim().length === 0 ||
                    draftMutation.isPending ||
                    name.trim().length === 0,
                }
              : stepId === 'sheets'
                ? {
                    label: 'Continue',
                    onClick: createOrPreview,
                    disabled:
                      createMutation.isPending ||
                      autosave.saving ||
                      audience.selectedListId === null,
                    loading: createMutation.isPending,
                  }
                : stepId === 'download'
                  ? (() => {
                      const label = proPitchGate
                        ? planListGateCta('phone-bank', planPitch)
                        : 'Continue'
                      return { label, onClick: () => openCreateGate(label) }
                    })()
                  : null

  const cta: FlowShellCta | null =
    stepId === 'details' && !gateOpen && !saved
      ? {
          label: 'Continue',
          onClick: handleEventDetailsContinue,
          disabled: eventDetails.event === null,
        }
      : baseCta

  return (
    <OutreachFlowShell
      open={open}
      onClose={closeFlow}
      title={
        civicPanelInvite && stepId === 'script'
          ? CIVIC_PANEL_SCRIPT_INTRO.title
          : STEP_TITLES[stepId]
      }
      headerBadge={
        <ChannelBadge
          type={OUTREACH_TYPES.nativePhoneBanking}
          locked={
            !planPitch.enabled &&
            gate.requirement !== null &&
            !saved &&
            !gateOpen
          }
        />
      }
      currentStep={stepIndex + 1}
      totalSteps={stepOrder.length}
      onBack={stepIndex > 0 && !saved && !gateOpen ? handleBack : undefined}
      cta={cta}
      // A React element is truthy even when it renders null, so the caller
      // gates the JSX (see GateBanner).
      banner={
        gate.requirement !== null && !proPitchGate && !saved && !gateOpen ? (
          <GateBanner
            channel="phone-bank"
            state={gate}
            onOpenExplainer={() => setExplainerOpen(true)}
          />
        ) : undefined
      }
      channel="phone-bank"
      source={source}
      locked={lockedAtOpen}
      trackedStep={gateOpen || saved ? null : stepId}
      settled={saved}
      dirty={dirty}
    >
      {autosave.failed && !saved && !gateOpen && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{DRAFT_AUTOSAVE_COPY.failed}</AlertDescription>
        </Alert>
      )}
      <GateExplainerModal
        channel="phone-bank"
        state={gate}
        open={explainerOpen}
        onOpenChange={setExplainerOpen}
        onUpgrade={openGateFromExplainer}
        onVerify={openGateFromExplainer}
        onPin={openGateFromExplainer}
      />
      {pitchOpen && (
        <ProGatePitch
          channel="phone-bank"
          onJoin={() => {
            setPitchOpen(false)
            setGateOpen(true)
          }}
          onDismiss={exitGate}
        />
      )}
      {gateOpen ? (
        <OutreachGate
          channel="phone-bank"
          state={gate}
          open
          showInterstitial={false}
          source={source}
          cta={gateCta}
          tracker={tracker}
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
            // Only the paid Continue's own gate buys the list; from the
            // banner the candidate keeps building where they were.
            if (origin === 'create') createMutation.mutate()
          }}
        />
      ) : stepId === 'purpose' ? (
        <div className="space-y-6">
          <Intro
            channel="phoneBanking"
            title="What do you want to do?"
            body="This helps us tailor your script and who to call."
          />
          <PurposeStep
            purposes={offeredPurposes}
            selected={purpose}
            onSelect={handleSelectPurpose}
          />
        </div>
      ) : stepId === 'details' ? (
        <EventDetailsStep
          details={eventDetails.details}
          onChange={eventDetails.setDetails}
          destination="call script"
          prefillNote={eventDetails.prefillNote}
        />
      ) : stepId === 'question' ? (
        <div className="space-y-6">
          <Intro
            channel="phoneBanking"
            title={STEP_TITLES.question}
            body={
              surface.isServe
                ? QUESTION_STEP_BODY.serve
                : QUESTION_STEP_BODY.win
            }
          />
          <CommunityInputQuestionStep
            question={question}
            onChange={setQuestion}
            isServe={surface.isServe}
          />
        </div>
      ) : stepId === 'who' ? (
        <>
          <OutreachAudienceStep
            channel="phoneBanking"
            copy={surface.audienceCopy}
            mode={audience.mode}
            lists={audience.lists}
            listsLoading={audience.listsLoading}
            selectedId={audience.selectedListId}
            onSelect={audience.onSelect}
            universeName={audience.universeName}
            universeListId={audience.universeListId}
            universeCount={audience.universeCount}
            universeNewContactsCount={audience.universeNewContactsCount}
            universeLoading={audience.universeLoading}
            onSelectUniverse={audience.selectUniverse}
            universePending={audience.universePending}
            universeError={audience.universeError}
            onPickerOpenChange={audience.onPickerOpenChange}
            onStartBuilder={audience.startBuilder}
            recommendations={audience.recommendations}
            recommendationsLoading={audience.recommendationsLoading}
            recommendationsError={audience.recommendationsError}
            recommendedListsChannel={audience.recommendedListsChannel}
            onCreateRecommendedList={async (recommendation, name) => {
              // Recommendation flow (naming drawer): create the saved
              // filter and advance to the script step in one atomic
              // gesture. Throws propagate to the drawer as the inline
              // error the candidate can retry from.
              await audience.createRecommendedList(recommendation, name)
              setStepId('script')
            }}
            onRecommendationReused={audience.trackRecommendationReused}
            selectedRecommendation={audience.selectedRecommendation}
            onSelectRecommendation={audience.selectRecommendation}
            createRecommendedListError={audience.createRecommendedListError}
            preselectedRecommendation={audience.preselectedRecommendation}
            preselectedRecommendationApplied={
              audience.preselectedRecommendationApplied
            }
            onPreselectedRecommendationApplied={
              audience.markPreselectedRecommendationApplied
            }
            reachableCount={audience.reachableCount}
            reachableNewContactsCount={audience.reachableNewContactsCount}
            reachableLoading={audience.reachableLoading}
            selectedListTotal={audience.selectedListTotal}
            pricePerContact={PRICE_PER_CONTACT}
            builderFilters={audience.builderFilters}
            onBuilderFiltersChange={audience.setBuilderFilters}
            builderSupportStatus={audience.builderSupportStatus}
            builderPrecincts={audience.builderPrecincts}
            onBuilderPrecinctsChange={audience.setBuilderPrecincts}
            precinctOptions={audience.precinctOptions}
            builderContactUploadIds={audience.builderContactUploadIds}
            onBuilderContactUploadIdsChange={
              audience.setBuilderContactUploadIds
            }
            importedIn={audience.importedIn}
            onBuilderSupportStatusChange={audience.setBuilderSupportStatus}
            builderName={audience.builderName}
            onBuilderNameChange={audience.setBuilderName}
            isElectedOfficial={audience.isElectedOfficial}
            civicPanel={audience.civicPanel}
            builderCount={audience.builderCount}
            builderCounting={audience.builderCounting}
            builderCapError={audience.builderCapError}
            builderCountErrorMessage={audience.builderCountErrorMessage}
          />
          {audience.createListError && audience.mode === 'name' && (
            <p className="mt-4 text-sm text-destructive">
              We couldn&apos;t create this list. Try again.
            </p>
          )}
        </>
      ) : stepId === 'script' ? (
        <>
          <ScriptStep
            {...(civicPanelInvite && {
              intro: {
                title: CIVIC_PANEL_SCRIPT_INTRO.title,
                body: surface.isServe
                  ? CIVIC_PANEL_SCRIPT_INTRO.body.serve
                  : CIVIC_PANEL_SCRIPT_INTRO.body.win,
              },
            })}
            isServe={surface.isServe}
            name={name}
            onNameChange={(value) => {
              setName(value)
              setNameEdited(true)
            }}
            audienceLabel={audienceLabel}
            tone={tone}
            onToneChange={handleToneChange}
            script={script}
            onScriptChange={handleScriptChange}
            instructions={instructions}
            onInstructionsChange={setInstructions}
            onRegenerate={() =>
              requestDraft(purpose, tone, undefined, script.trim() || undefined)
            }
            onImprove={() => requestDraft(purpose, tone, script.trim())}
            canImprove={script.trim().length > 0 && !draftMutation.isPending}
            isDrafting={draftMutation.isPending}
            isDraftError={draftMutation.isError}
            onRetry={() =>
              lastDraftWasImproveRef.current
                ? requestDraft(purpose, tone, script.trim())
                : requestDraft(
                    purpose,
                    tone,
                    undefined,
                    script.trim() || undefined,
                  )
            }
            isCustomPurpose={purpose === 'custom'}
          />
          {civicPanelInvite &&
            (createErrorMessage || civicPanelListMissing) && (
              <p role="alert" className="mt-4 text-sm text-destructive">
                {createErrorMessage ?? CIVIC_PANEL_LIST_MISSING}
              </p>
            )}
        </>
      ) : stepId === 'sheets' ? (
        <SheetCountStep
          isServe={surface.isServe}
          sheetCount={sheetCount}
          onSheetCountChange={handleSheetCountChange}
          createErrorMessage={createErrorMessage}
          reachableCount={audience.reachableCount}
        />
      ) : saved && createResponse ? (
        <DownloadStep
          response={createResponse}
          audienceLabel={audienceLabel}
          isServe={surface.isServe}
        />
      ) : stepId === 'download' ? (
        // The gated preview: what the list will be, priced off the picked
        // audience, with nothing written yet.
        <DownloadStep
          pending={{
            personCount: Math.min(
              audience.reachableCount ?? 0,
              sheetCount * PHONE_BANKING_SHEET_SIZE,
            ),
            sheetCount,
          }}
          audienceLabel={audienceLabel}
          isServe={surface.isServe}
          onDownloadGated={openCreateGate}
        />
      ) : null}
    </OutreachFlowShell>
  )
}
