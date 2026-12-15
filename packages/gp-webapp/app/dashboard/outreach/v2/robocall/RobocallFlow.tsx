'use client'

import { useEffect, useRef, useState } from 'react'
import { addDays, format, parseISO } from 'date-fns'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  deriveRobocallProtectedParts,
  type OutreachDetail,
  type RecommendedListVariant,
  ROBOCALL_FREE_OFFER_SEND_DATE,
  ROBOCALL_FREE_OFFER_VARIANT,
  robocallDisclosureLine,
  type RobocallAuthorizeResponse,
  type RobocallComplianceRequest,
  type RobocallScriptDraftRequest,
  type SocialTone,
} from '@goodparty_org/contracts'
import { formatInTimeZone } from 'date-fns-tz'
import { Alert, AlertDescription, toast } from '@styleguide'
import { clientRequest } from 'gpApi/typed-request'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  outreachEventProps,
  type OutreachFlowSource,
  type OutreachTrackerOrigin,
} from '../../util/outreachAnalytics'
import {
  createRobocallDraft,
  updateOutreachDraft,
} from 'helpers/createOutreachDraft'
import { DRAFT_AUTOSAVE_COPY, useDraftAutosave } from '../gate/useDraftAutosave'
import { ChannelBadge } from '../channelMeta'
import { duplicateName } from '../duplicateOutreach'
import { OutreachFlowShell, type FlowShellCta } from '../OutreachFlowShell'
import {
  OUTREACH_OPTIONS,
  OUTREACH_TYPES,
} from 'app/dashboard/outreach/constants'
import { hasAnyVoterFileSelection } from 'app/dashboard/contacts/crm/shared/voterFileFilterTransform.util'
import { type RobocallPurpose } from '../robocallPurposes'
import {
  OutreachAudienceStep,
  type OutreachAudienceCopy,
} from '../audience/OutreachAudienceStep'
import {
  intentForOutreachPurpose,
  useOutreachAudience,
} from '../audience/useOutreachAudience'
import { purposeForRecommendedVariant } from '../audience/recommendedListMapping.util'
import { GateBanner } from '../gate/GateBanner'
import { GateExplainerModal } from '../gate/GateExplainerModal'
import { OutreachGate, type GateChrome } from '../gate/OutreachGate'
import { useOutreachGate } from '../gate/useOutreachGate'
import { useDraftGate } from '../gate/useDraftGate'
import { planReviewGateCta } from '../gate/gateCopy'
import { ProGatePitch } from '../gate/ProGatePitch'
import { useContextualPlanPitch } from 'app/dashboard/shared/plan/usePlanPitch'
import { useLockedAtOpen } from '../gate/useLockedAtOpen'
import { CAMPAIGN_QUERY_KEY } from '@shared/hooks/CampaignProvider'
import { useOutreachCredit } from 'app/dashboard/outreach/util/outreachCredit'
import { useCampaign } from '@shared/hooks/useCampaign'
import { useUser } from '@shared/hooks/useUser'
import { useRobocallFreeOffer } from 'app/dashboard/shared/robocallFreeOffer/useRobocallFreeOffer'
import {
  freeOfferAudienceNote,
  savedRecommendedListName,
} from 'app/dashboard/shared/robocallFreeOffer/freeOfferCopy'
import { provisionalCommitteeName } from '../sms/smsCompose.util'
import { RobocallPurposeStep } from './RobocallPurposeStep'
import { RobocallScheduleStep } from './RobocallScheduleStep'
import { RobocallComposeStep } from './RobocallComposeStep'
import { RobocallReviewStep } from './RobocallReviewStep'
import { RobocallPayStep } from './RobocallPayStep'
import { useRobocallRecorder } from './useRobocallRecorder'
import { useRobocallAudioUpload } from './useRobocallAudioUpload'
import {
  combineScheduledAt,
  resolveCampaignTimeZone,
  ROBOCALL_MAX_SCHEDULE_DAYS,
} from './scheduleTimeZone'

// The full flow: pick a purpose, pick/build the audience, choose when it goes
// out, record/compose the message, review the pre-send summary, then pay
// (create the draft, vault the card, authorize the hold).
type StepId = 'purpose' | 'audience' | 'schedule' | 'compose' | 'review' | 'pay'
const STEP_ORDER: StepId[] = [
  'purpose',
  'audience',
  'schedule',
  'compose',
  'review',
  'pay',
]

// Build mode (the candidate is not Pro yet): there is nothing to schedule or
// pay for, so the draft is written off the saved recording and the flow hands
// to the Pro gate from compose (design: flowContinue opens the gate on the
// robocall "what" step).
const BUILD_STEP_ORDER: StepId[] = ['purpose', 'audience', 'compose']

// Where Back goes on a resumed row. It reaches the audience step, so a
// candidate can send to a different list, and stops there: compose could
// never advance again (its Continue needs a local recording the saved row
// cannot supply), purpose would rewrite the approved script, and leaving pay
// would re-post a row the pay step already converted.
const RESUME_BACK: Partial<Record<StepId, StepId>> = {
  pay: 'review',
  review: 'schedule',
  schedule: 'audience',
}

const STEP_TITLES: Record<StepId, string> = {
  purpose: 'What do you want to do?',
  audience: 'Who do you want to reach?',
  schedule: 'When should it go out?',
  compose: 'What do you want to say?',
  review: 'Ready to send your robocall?',
  pay: 'Payment',
}

// The recorded message caps at 60 seconds (one connected 60s CallHub billing
// unit); enforced in the recorder and on upload.
const MAX_RECORDING_SECONDS = 60

// Robocall dials landlines, so the reachable count and the in-flow builder
// count both use the landline dimension: reachability.robocall for a saved
// list, and a { hasLandline: true } overlay on the builder count. The overlay
// is count-only — the saved list itself stays general (see useOutreachAudience).
const ROBOCALL_AUDIENCE_COPY: OutreachAudienceCopy = {
  pickerTitle: 'Who do you want to reach?',
  pickerBody:
    'Select a list or create a new one. Lists include all voters with a landline.',
  filtersTitle: 'Build a voter list',
  filtersBody: 'Pick filters to define who this list reaches.',
  nameTitle: 'Name your list',
  nameBody: 'You can rename it any time.',
  reachVerb: 'Reach',
  reachNoun: 'supporters with landlines',
  unitCostLabel: 'Each call costs',
}

const PRICE_PER_CONTACT =
  OUTREACH_OPTIONS.find((o) => o.type === OUTREACH_TYPES.robocall)?.cost ??
  0.045

// Stable identity: the landline overlay for the builder count (see
// useOutreachAudience — count-only, never written into the saved list).
const ROBOCALL_COUNT_OVERLAY = { hasLandline: true }

interface RobocallFlowProps {
  open: boolean
  onClose: () => void
  // Called once payment settles (authorized/deferred/noop) so the hub can
  // refetch the history list — the draft row now exists and is visible, and it
  // should appear without a page reload.
  onScheduled?: () => void
  // Seeds carried in by the hub's `?compose=robocall` deep link (campaign
  // tracker / manager task CTAs). The due date is persisted on the draft the
  // pay step creates, matching what the p2p create has always done.
  campaignPlanDueDate?: string
  // The tracker task this flow was launched from, carried onto the completion
  // event so a completed task and the robocall it produced are one funnel.
  tracker?: OutreachTrackerOrigin
  // Where the flow was opened from, for its stage events and the Pro gate.
  source: OutreachFlowSource
  preselectedListId?: number
  // `?recommended=` off the voter data page: a recommendation not saved yet,
  // which the audience step saves on arrival (see useOutreachAudience).
  preselectedRecommendedVariant?: RecommendedListVariant
  // A saved draft the candidate is picking back up (milestone 2). The flow
  // opens on it instead of asking the questions it already answered.
  resumeDraft?: OutreachDetail | null
  // An outreach the candidate is copying: its list, name, script and callback
  // number seed a new call. It never writes to the original row, and the
  // send date and the recording are not carried over.
  duplicateOf?: OutreachDetail | null
  // Fired once a draft is written or discarded, so the hub's history reflects
  // it; the same refetch a settled payment does.
  onDraftSaved?: () => Promise<void>
  // The drawer's "Upgrade to Pro" already made the pitch, so that resume
  // opens the wizard on its first step; a tile or deep-link resume shows the
  // pause screen first.
  resumeStartsOnWizard?: boolean
  // The label of the button that resumed the draft, for the Pro gate.
  resumeCta?: string
}

// Flow state is flat client state owned here (phase 1 TDD pattern): reopening
// starts fresh. The one exception is a gated robocall (milestone 2), which
// saves a real `draft` row the candidate comes back to.
export const RobocallFlow = ({
  open,
  onClose,
  onScheduled,
  campaignPlanDueDate,
  tracker,
  source,
  preselectedListId,
  preselectedRecommendedVariant,
  resumeDraft = null,
  duplicateOf = null,
  onDraftSaved,
  resumeStartsOnWizard = false,
  resumeCta,
}: RobocallFlowProps) => {
  const gate = useOutreachGate('robocall')
  // Flag on, the draft save opens the Pro gate as a dialog over the step.
  const planPitch = useContextualPlanPitch()
  const lockedAtOpen = useLockedAtOpen(open, gate)
  const [stepId, setStepId] = useState<StepId>('purpose')
  const [purpose, setPurpose] = useState<RobocallPurpose | null>(null)
  const [campaignName, setCampaignName] = useState('')
  const [scheduledDay, setScheduledDay] = useState<Date | undefined>(undefined)
  const [time, setTime] = useState('')
  // Re-pinned on entry to the schedule step (see goToSchedule) so the earliest
  // send instant is measured from when the user reaches it, then held stable
  // while they fill the step in rather than drifting on every re-render.
  const [now, setNow] = useState<Date>(() => new Date())
  // The last name we auto-filled; lets us refresh it when the list changes
  // without clobbering a name the user typed themselves.
  const lastAutoName = useRef('')

  const [campaign] = useCampaign()
  const timeZone = resolveCampaignTimeZone(campaign?.details?.state)
  const [user] = useUser()
  // Who the disclosure says paid for the call: the recorded committee, or,
  // until verification records one, the candidate's name, as on SMS.
  // The candidate's name is the campaign owner's, then the compliance
  // record's, then the signed-in user's, so the line always has a sponsor:
  // a script with no disclosure cannot pass the recording check, and "the
  // campaign" is never a sponsor (docs/features/message-composer.md).
  const ownerName = campaign?.ownerName ?? ''
  const sponsorName =
    ownerName ||
    gate.tcrCompliance?.candidateName ||
    `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim()
  const sponsor =
    gate.tcrCompliance?.committeeName ?? provisionalCommitteeName(sponsorName)

  // Every saved-draft and gate concern — the row, the resume switch, the
  // gate/explainer visibility, and the origin that says what finishing the
  // gate means — lives in the shared hook SmsFlow uses too. Only the payload
  // and the step ids below are this channel's.
  const draftGate = useDraftGate({
    channel: 'robocall',
    gate,
    open,
    resumeDraft,
    resumeCta,
    pitchAsDialog: planPitch.enabled,
    // Reopening a saved draft puts the pitch over its schedule step.
    pitchOnResume: true,
    resumeStartsOnWizard,
    createDraft: () => createDraftRow(),
    goToResumeStep: () => setStepId('schedule'),
    onDraftSaved: () => handleDraftSaved(),
    // A gated candidate's campaign is created by the draft save, not by the
    // pending_payment row the pay step writes — which they never reach.
    onCampaignCreated: (draft) =>
      trackEvent(EVENTS.Dashboard.VoterContact.CampaignCreated, {
        ...outreachEventProps({
          channel: 'robocall',
          isServe: false,
          campaignName: campaignName.trim(),
          recipientCount: audience.reachableCount ?? 0,
          outreachCampaignId: draft.id,
          ...(audience.selectedListId !== null
            ? { listId: audience.selectedListId }
            : {}),
          audienceSource: audience.audienceSource,
          sentToCivicPanel: audience.sentToCivicPanel,
          ...(tracker ? { tracker } : {}),
          ...(purpose ? { purpose } : {}),
        }),
      }),
    onClose,
  })
  const { savedDraft, resumed, gateOpen, explainerOpen } = draftGate
  // A resume opens on `custom` only because the row does not persist the
  // purpose that wrote it, so a resumed send reports no purpose, never that
  // one.
  const trackedPurpose = resumed ? null : purpose
  // While a gate screen is up the sheet header is the gate's (design:
  // renderSgModal's "Upgrade to Pro" overline and its own stepper), not the
  // flow's channel badge and step count.
  const [gateChrome, setGateChrome] = useState<GateChrome | null>(null)
  const showGateChrome = gateOpen && gateChrome !== null

  // Everything new here hangs off one of these two: with no requirement and
  // no resumed row the flow is byte-identical to the pre-gate one.
  const buildMode = gate.requirement !== null && !resumed
  // Closing the pitch keeps the saved row, and pressing the button again
  // reopens the pitch for it without a write. What the row holds is what the
  // candidate pays for, so nothing before it can be edited from here.
  const draftKept = savedDraft !== null && !resumed
  // A saved draft that still needs Pro keeps the step it resumes on behind
  // the pitch, and its button reopens the pitch instead of going on to pay.
  const awaitingPro = resumed && planPitch.enabled && gate.requirement === 'pro'
  const stepOrder = buildMode ? BUILD_STEP_ORDER : STEP_ORDER

  const recommendedListIntent = purpose
    ? intentForOutreachPurpose(purpose)
    : null

  // A resumed row already names its audience; the picker selects it the same
  // way a deep link's does, which is also what gives the resume its reach
  // count and the landline pricing the pay step re-derives.
  const resumedListId = resumed
    ? (savedDraft?.voterFileFilterId ?? undefined)
    : (duplicateOf?.voterFileFilterId ?? undefined)

  const { offer: freeOffer } = useRobocallFreeOffer()
  const queryClient = useQueryClient()
  // Whether this open already skipped past the audience step for a
  // carried-in free offer list (see the effect below handleSelected...).
  const offerAutoAdvanced = useRef(false)

  const audience = useOutreachAudience({
    open,
    active: stepId === 'audience',
    reachabilityKey: 'robocall',
    countOverlay: ROBOCALL_COUNT_OVERLAY,
    recommendedListIntent,
    preselectedListId: resumedListId ?? preselectedListId,
    // A resumed row already names its list, and Back can now reach the
    // audience step: a carried-in recommendation (a free-offer link landing on
    // a saved draft) must not be applied over it there.
    preselectedRecommendedVariant: resumed
      ? undefined
      : preselectedRecommendedVariant,
    freeOfferEnabled: freeOffer !== null,
  })
  const { reset: resetAudience } = audience

  const [tone, setTone] = useState<SocialTone>('warm')
  // The whole script the candidate reads, the closing disclosure included.
  const [script, setScript] = useState('')
  // The script as the system last wrote it (a draft, a polish, a resume).
  // Locks are found in this, not in what is being typed, as on SMS.
  const [lockSource, setLockSource] = useState('')
  // Whether the words are the candidate's (typed, custom or polished) rather
  // than an untouched fresh draft: picks Regenerate or Improve with AI.
  const [ownWords, setOwnWords] = useState(false)
  const loadScript = (next: string) => {
    setScript(next)
    setLockSource(next)
  }
  // Stale-response guard: a tone switch / regenerate bumps this, and a draft
  // response is discarded unless it's still the latest request.
  const draftRequestRef = useRef(0)
  // Latest purpose, read inside the rent onSuccess (which closes over the
  // render that started the rent) so a purpose change while renting doesn't
  // draft the old purpose — the fresh goToCompose drafts the new one instead.
  const purposeRef = useRef(purpose)
  purposeRef.current = purpose
  const recorder = useRobocallRecorder(MAX_RECORDING_SECONDS)
  // The script as it stood when the candidate recorded. The check listens
  // to the recording, not the script, so a later edit or polish keeps the
  // recording and only says the two no longer match.
  const [recordedScript, setRecordedScript] = useState<string | null>(null)
  const scriptRef = useRef(script)
  scriptRef.current = script
  const { reset: resetRecorder } = recorder
  const audioUpload = useRobocallAudioUpload()
  const { reset: resetAudioUpload } = audioUpload
  const isCustomPurpose = purpose === 'custom'

  // The fail-closed compliance gate: once a recording is uploaded, transcribe
  // it and verify the spoken disclosures. Continue is blocked until it passes.
  const complianceMutation = useMutation({
    mutationFn: async (input: RobocallComplianceRequest) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/robocall/compliance',
        input,
      )
      return data
    },
  })
  const { mutate: runCompliance, reset: resetCompliance } = complianceMutation

  // Save commits the recording: upload it to S3 first, and only mark it saved
  // once the upload succeeds; the compliance check then runs off that saved
  // status (see the effect below).
  const handleSaveRecording = async () => {
    const rec = recorder.recording
    if (!rec) return
    const uploaded = await audioUpload.uploadAudio(rec.blob)
    if (uploaded) recorder.save()
  }

  // Re-recording (status back to idle) drops any prior upload + verdict.
  useEffect(() => {
    if (recorder.status === 'idle') {
      resetAudioUpload()
      resetCompliance()
      setRecordedScript(null)
    }
    // Taken when reading starts, or when an uploaded file arrives, so a
    // redraft before Save still counts as a change.
    if (recorder.status === 'recording' || recorder.status === 'preview') {
      setRecordedScript((noted) => noted ?? scriptRef.current)
    }
  }, [recorder.status, resetAudioUpload, resetCompliance])

  const draftMutation = useMutation({
    mutationFn: async (input: RobocallScriptDraftRequest) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/robocall/draft',
        input,
      )
      return data.draft
    },
  })
  const { mutate: runDraft } = draftMutation

  // The rented CallHub caller-ID number the candidate reads aloud. Rented once
  // on entering compose so the draft can carry the required "paid for by" +
  // callback-number disclosure; held in flow state and reused across redrafts.
  const [callbackNumber, setCallbackNumber] = useState<string | null>(null)
  // The spoken disclosure, the script's closing line. Written here, never by
  // the model, and locked in the field.
  const disclosure =
    sponsor && callbackNumber
      ? robocallDisclosureLine(sponsor, callbackNumber)
      : null
  // Read when a draft lands, not when it was asked for: the first draft is
  // requested in the same tick the number is rented and can land before a
  // render has seen it, so the rent writes the number here directly.
  const disclosureInputs = useRef({ sponsor, callbackNumber })
  disclosureInputs.current.sponsor = sponsor
  if (callbackNumber) disclosureInputs.current.callbackNumber = callbackNumber
  const latestDisclosure = (): string | null => {
    const latest = disclosureInputs.current
    return latest.sponsor && latest.callbackNumber
      ? robocallDisclosureLine(latest.sponsor, latest.callbackNumber)
      : null
  }
  const withDisclosure = (body: string): string => {
    const line = latestDisclosure()
    return line ? `${body.trim()}\n\n${line}` : body
  }
  // An Improve reply keeps the disclosure line exactly, because gp-api masks
  // it. One that does not (a gp-api from before masking, mid-deploy) has any
  // paid-for-by close it wrote dropped and the real line put back, so a polish
  // can never leave the script without it.
  // Judged by structure: the disclosure counts as there only as the closing
  // line (a quote of it mid-script is not the close), and only a separate
  // closing paragraph that reads as a disclosure is replaced, so a body
  // sentence that mentions "paid for by" is never clipped.
  const keepDisclosure = (reply: string): string => {
    const line = latestDisclosure()
    if (!line) return reply
    const text = reply.trimEnd()
    if (text.split('\n').pop()?.trim() === line) return reply
    const body = text.replace(/\n\n\s*Paid for by [^\n]*$/i, '').trimEnd()
    return `${body}\n\n${line}`
  }
  // Whether there is anything to read besides the disclosure.
  const hasWrittenBody =
    (disclosure ? script.replace(disclosure, '') : script).trim().length > 0
  const protectedParts = deriveRobocallProtectedParts(lockSource, {
    candidateNames: [ownerName, gate.tcrCompliance?.candidateName].filter(
      (name): name is string => !!name,
    ),
  })
  // The disclosure follows the committee and number it names: when either
  // changes (the committee is recorded, a number is rented), the script's
  // closing paid-for-by line is rewritten to match. Only a closing line is,
  // so a script whose last line is the candidate's own is left alone.
  useEffect(() => {
    if (!disclosure || !script || script.endsWith(disclosure)) return
    const closing = /\n\nPaid for by [^\n]*$/.exec(script)
    if (!closing) return
    loadScript(script.slice(0, closing.index) + `\n\n${disclosure}`)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadScript is two setters
  }, [disclosure, script])
  // A script with nothing written yet (custom, or a first draft that failed)
  // starts as its disclosure line, with room above it to write.
  const disclosureOnly = disclosure ? `\n\n${disclosure}` : ''
  // The custom script is set up on entering compose, which can come before
  // the number is rented: fill it in once the number exists.
  useEffect(() => {
    if (stepId !== 'compose' || !isCustomPurpose || script.trim()) return
    if (disclosureOnly) loadScript(disclosureOnly)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadScript is two setters
  }, [stepId, isCustomPurpose, disclosureOnly])
  // The authorize outcome, held here (not in the pay step) so it survives Back
  // out of and back into the pay step — a settled outcome makes re-entry show
  // the result rather than re-opening the Authorize form.
  const [payOutcome, setPayOutcome] =
    useState<RobocallAuthorizeResponse | null>(null)
  const [payOutreachId, setPayOutreachId] = useState<number | null>(null)
  const outreachCredit = useOutreachCredit()
  // The balance as it stood before the send, kept so the success screen can
  // say what is left once the campaign refetch has already taken it down.
  const creditBeforeRef = useRef(outreachCredit.balanceCents)
  if (payOutcome === null) creditBeforeRef.current = outreachCredit.balanceCents
  // A Pro candidate keeps their call as they build it, the way an email
  // draft is kept: saved once the recording is in and on Exit, so leaving
  // loses nothing. Build mode saves through the gate instead.
  // The pay step turns the draft into the send as it opens, so from then on
  // there is no draft to save, even after Back to review.
  const [draftConverted, setDraftConverted] = useState(false)
  const convertedIdRef = useRef<number | null>(null)
  useEffect(() => {
    if (!open) return
    setDraftConverted(false)
    convertedIdRef.current = null
  }, [open])
  // Leaving the pay step unpaid hands the call back as a saved draft, so it
  // stays in history. gp-api refuses once a card or hold is on it.
  const returnToDraft = async (): Promise<boolean> => {
    const id = convertedIdRef.current
    if (id === null) return false
    const returned = await clientRequest(
      'POST /v1/outreach/robocall/:outreachId/return-to-draft',
      { outreachId: String(id) },
    )
      .then(({ data }) => data.returned)
      .catch(() => false)
    if (returned) {
      convertedIdRef.current = null
      setDraftConverted(false)
    }
    return returned
  }
  const autosave = useDraftAutosave({
    // A payment-failed call reopened to resend is a send, not a draft.
    enabled:
      gate.requirement === null &&
      payOutcome === null &&
      !draftConverted &&
      (resumeDraft === null || resumeDraft.status === 'draft'),
    open,
    initialDraft: resumeDraft,
    create: () => createDraftRow(),
    update: (id) => updateDraftRow(id),
    onCreated: (draft) =>
      trackEvent(
        EVENTS.Outreach.Draft.Saved,
        outreachEventProps({
          channel: 'robocall',
          isServe: false,
          campaignName: draft.name ?? campaignName.trim(),
          recipientCount: audience.reachableCount ?? 0,
          outreachCampaignId: draft.id,
          ...(audience.selectedListId !== null
            ? { listId: audience.selectedListId }
            : {}),
          audienceSource: audience.audienceSource,
          sentToCivicPanel: audience.sentToCivicPanel,
          ...(tracker ? { tracker } : {}),
          ...(purpose ? { purpose } : {}),
        }),
      ),
  })

  // Wrap setPayOutcome so a settled outcome (authorized/deferred/noop, never
  // hold_failed) also refreshes the hub's history list — the draft row now
  // exists and its spine is visible, so it should appear without a reload.
  // The pending_payment draft exists: scheduled, with an audience and a
  // recording, and only the hold left to place. That is the campaign being
  // created, and it is reported from here rather than from the pay step
  // because the audience and the tracker origin live in flow state.
  const handleDraftCreated = (outreachId: number) => {
    setDraftConverted(true)
    convertedIdRef.current = outreachId
    // NOT on a resume: the pay step converts a saved `draft` row in place,
    // and that row already reported itself created when the gate saved it.
    if (resumed) return
    trackEvent(EVENTS.Dashboard.VoterContact.CampaignCreated, {
      ...outreachEventProps({
        channel: 'robocall',
        isServe: false,
        campaignName: campaignName.trim(),
        recipientCount: audience.reachableCount ?? 0,
        sendDate: scheduledAt,
        outreachCampaignId: outreachId,
        ...(audience.selectedListId !== null
          ? { listId: audience.selectedListId }
          : {}),
        audienceSource: audience.audienceSource,
        sentToCivicPanel: audience.sentToCivicPanel,
        ...(tracker ? { tracker } : {}),
        ...(trackedPurpose ? { purpose: trackedPurpose } : {}),
      }),
    })
  }

  const handlePayOutcome = (
    outcome: RobocallAuthorizeResponse | null,
    outreachId?: number,
  ) => {
    setPayOutcome(outcome)
    if (outreachId !== undefined) setPayOutreachId(outreachId)
    if (outcome && outcome.status !== 'hold_failed') {
      void queryClient.invalidateQueries({ queryKey: CAMPAIGN_QUERY_KEY })
      // A robocall completes when the hold settles and the send is booked —
      // the calls themselves are placed by CallHub days later, with nothing on
      // the client alive to see it. `price` is the authorized estimate in
      // dollars, the only cost figure that exists at this point; the final
      // capture can be lower and is reported by the backend's receipt event.
      trackEvent(EVENTS.Dashboard.VoterContact.CampaignCompleted, {
        ...outreachEventProps({
          channel: 'robocall',
          isServe: false,
          campaignName: campaignName.trim(),
          recipientCount: audience.reachableCount ?? 0,
          sendDate: scheduledAt,
          price: (outcome.authorizedAmountInCents ?? 0) / 100,
          ...(outreachId !== undefined
            ? { outreachCampaignId: outreachId }
            : {}),
          ...(audience.selectedListId !== null
            ? { listId: audience.selectedListId }
            : {}),
          audienceSource: audience.audienceSource,
          sentToCivicPanel: audience.sentToCivicPanel,
          ...(tracker ? { tracker } : {}),
          ...(trackedPurpose ? { purpose: trackedPurpose } : {}),
        }),
      })
      void queryClient.invalidateQueries({
        queryKey: ['recommended-lists'],
      })
      onScheduled?.()
    }
  }
  const rentMutation = useMutation({
    mutationFn: async () => {
      const { data } = await clientRequest(
        'POST /v1/outreach/robocall/number',
        {},
      )
      return data.phoneNumber
    },
  })
  const { mutate: runRent, reset: resetRent } = rentMutation

  // Fire an AI script draft; a superseded response is discarded. A fresh
  // draft is the body only, and the disclosure line is put after it here:
  // the app writes who paid for the call and the number, never the model.
  // Improve sends the whole script and gets it back with its locked parts
  // restored by gp-api. Custom purpose writes its own script, so it only
  // ever improves.
  const requestDraft = (
    p: RobocallPurpose,
    t: SocialTone,
    currentDraft?: string,
  ) => {
    if (p === 'custom' && currentDraft === undefined) return
    const requestId = draftRequestRef.current + 1
    draftRequestRef.current = requestId
    runDraft(
      {
        purpose: p,
        tone: t,
        ...(currentDraft === undefined ? {} : { currentDraft }),
        ...(scheduledDay === undefined
          ? {}
          : { scheduledLocalDate: format(scheduledDay, 'yyyy-MM-dd') }),
      },
      {
        onSuccess: (draft) => {
          if (requestId !== draftRequestRef.current) return
          loadScript(
            currentDraft === undefined
              ? withDisclosure(draft)
              : keepDisclosure(draft),
          )
          setOwnWords(currentDraft !== undefined)
        },
        onError: () => {
          // Defensive: TanStack detaches the superseded observer on re-mutate,
          // so a stale request's error shouldn't reach isError today — but if
          // that ever changes, drop a superseded error so it can't show the
          // error card over a newer good draft.
          if (requestId !== draftRequestRef.current) {
            draftMutation.reset()
            return
          }
          if (currentDraft === undefined && !script.trim()) {
            const line = latestDisclosure()
            loadScript(line ? `\n\n${line}` : '')
          }
        },
      },
    )
  }

  // Fresh flow every open — a cancelled-then-reopened flow must not resume.
  // The flow host stays mounted (open just toggles), so closing must actively
  // release the recorder: otherwise a mid-recording close leaves the mic live
  // until the 60s cap. Reset on close AND on open.
  useEffect(() => {
    if (!open) {
      resetRecorder()
      resetAudioUpload()
      return
    }
    // A carried-in recommendation opens past the purpose picker, on the
    // purpose its intent maps onto: the candidate answered that question by
    // picking the card.
    const carriedPurpose = preselectedRecommendedVariant
      ? purposeForRecommendedVariant(preselectedRecommendedVariant)
      : null
    // A resumed draft answered purpose, audience and compose when it was
    // built, so it opens on the one thing still missing.
    setStepId(
      resumeDraft
        ? 'schedule'
        : duplicateOf || carriedPurpose
          ? 'audience'
          : 'purpose',
    )
    // `custom` is the purpose that never AI-drafts, so the saved script is
    // what stands rather than something a draft immediately overwrites — a
    // robocall row does not persist which purpose wrote it.
    setPurpose(resumeDraft || duplicateOf ? 'custom' : carriedPurpose)
    setCampaignName(
      resumeDraft?.name ?? (duplicateOf ? duplicateName(duplicateOf.name) : ''),
    )
    lastAutoName.current = ''
    offerAutoAdvanced.current = false
    // A paid draft reopens on the day and time it was planned for.
    const planned = resumeDraft?.plannedSendAt ?? null
    setScheduledDay(
      planned
        ? parseISO(formatInTimeZone(planned, timeZone, 'yyyy-MM-dd'))
        : undefined,
    )
    setTime(planned ? formatInTimeZone(planned, timeZone, 'HH:mm') : '')
    setNow(new Date())
    setTone('warm')
    const seed = resumeDraft ?? duplicateOf
    setScript(seed?.script ?? '')
    setLockSource(seed?.script ?? '')
    setOwnWords(Boolean(seed?.script))
    setCallbackNumber(seed?.robocall?.callbackNumber ?? null)
    disclosureInputs.current.callbackNumber =
      seed?.robocall?.callbackNumber ?? null
    setPayOutcome(null)
    resetRent()
    resetCompliance()
    draftRequestRef.current = 0
    resetRecorder()
    resetAudioUpload()
    resetAudience()
  }, [
    open,
    resetAudience,
    resetRecorder,
    resetAudioUpload,
    resetRent,
    resetCompliance,
    preselectedRecommendedVariant,
    resumeDraft,
    duplicateOf,
    timeZone,
  ])

  // Run the compliance check once a recording is saved (uploaded). Keyed on the
  // saved object key, so a fresh re-record re-checks and nothing else re-fires.
  // The check is an audio-content gate (name/org/callback derived or verified
  // server-side), so it needs only the recording — never the rented number.
  useEffect(() => {
    if (
      recorder.status === 'saved' &&
      audioUpload.key &&
      audioUpload.contentType
    ) {
      runCompliance({
        audioKey: audioUpload.key,
        contentType: audioUpload.contentType,
      })
    }
  }, [recorder.status, audioUpload.key, audioUpload.contentType, runCompliance])

  // Validate against the combined UTC instant so it's tz-correct: the send only
  // has to be in the future (no lead-time buffer) and no more than
  // ROBOCALL_MAX_SCHEDULE_DAYS out. `earliest` (now) drives the "earliest send"
  // hint and the past-time alert, mirroring the design's flowWhen.
  // `maxScheduledAt` bounds the calendar and the too-far-out alert. The
  // 9am-7pm slot list is the only remaining timing constraint.
  const scheduledAt = combineScheduledAt(scheduledDay, time, timeZone)
  const earliest = now
  const maxScheduledAt = addDays(now, ROBOCALL_MAX_SCHEDULE_DAYS)
  const isInPast =
    scheduledAt !== null && scheduledAt.getTime() < earliest.getTime()
  const isTooFarOut =
    scheduledAt !== null && scheduledAt.getTime() > maxScheduledAt.getTime()
  const isScheduleValid = scheduledAt !== null && !isInPast && !isTooFarOut

  const stepIndex = stepOrder.indexOf(stepId)

  // A resumed row's recording lives on the server, so there is no local
  // upload to read the key from.
  const audioKey = resumed
    ? (savedDraft?.robocall?.audioKey ?? null)
    : audioUpload.key

  const handleDraftSaved = async () => {
    if (onDraftSaved) {
      await onDraftSaved()
      return
    }
    onScheduled?.()
  }

  // Build mode's one write, assembled here because only this flow knows the
  // typed JSON payload and what has to be in hand before there is anything
  // to save. The 201/409 branching is the shared hook's.
  const createDraftRow = async () => {
    if (!audience.selectedListId || !audioUpload.key || !callbackNumber) {
      return null
    }
    const audioKey = audioUpload.key
    return createRobocallDraft(
      draftFields(audience.selectedListId, audioKey, callbackNumber),
    ).then((result) => {
      if (result.draft) savedAudioKeyRef.current = audioKey
      return result
    })
  }

  // The recording the saved draft holds. Going Back to re-record drops the
  // new upload, so a save before the next recording keeps this one.
  const savedAudioKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (open) savedAudioKeyRef.current = null
  }, [open])

  // What every save of this call writes, a full replace on an update.
  const draftFields = (
    voterFileFilterId: number,
    audioKey: string,
    callback: string,
  ) => ({
    outreachType: 'robocall' as const,
    name: campaignName.trim() || 'Robocall',
    voterFileFilterId,
    audioKey,
    callbackNumber: callback,
    ...(audience.reachableCount !== null
      ? { plannedRecipientCount: audience.reachableCount }
      : {}),
    ...(script.trim() ? { script } : {}),
    ...(tracker ? { trackerTaskId: tracker.trackerTaskId } : {}),
    ...(scheduledAt ? { plannedSendAt: scheduledAt } : {}),
  })

  // A paid candidate's saves after the first. A reopened draft that was not
  // re-recorded keeps the recording it was saved with.
  const updateDraftRow = async (id: number) => {
    const audioKey =
      audioUpload.key ??
      savedAudioKeyRef.current ??
      savedDraft?.robocall?.audioKey
    if (!audience.selectedListId || !audioKey || !callbackNumber) return null
    const saved = await updateOutreachDraft(
      id,
      draftFields(audience.selectedListId, audioKey, callbackNumber),
    )
    if (saved) savedAudioKeyRef.current = audioKey
    return saved !== null
  }

  // A new purpose, or backing out of compose, drops the recording: it was
  // made for a different call, so a stale saved clip must not satisfy the
  // Continue gate.
  const invalidateRecording = () => {
    resetRecorder()
    resetAudioUpload()
    resetCompliance()
  }

  // Re-run the check after a transient (transcription/LLM) failure, reusing the
  // already-uploaded recording.
  const retryCompliance = () => {
    if (audioUpload.key && audioUpload.contentType) {
      runCompliance({
        audioKey: audioUpload.key,
        contentType: audioUpload.contentType,
      })
    }
  }

  const handleSelectPurpose = (selected: RobocallPurpose) => {
    // Switching purpose invalidates the drafted script and any recording tied
    // to the old one — otherwise a custom script could show read-only under a
    // guided purpose (or vice-versa), and a stale saved clip would satisfy the
    // Continue gate.
    if (selected !== purpose) {
      loadScript('')
      setOwnWords(selected === 'custom')
      invalidateRecording()
      // Clear any prior draft error/success so it can't linger across the
      // switch — e.g. a failed guided draft leaving a stuck error card above
      // the custom textarea (custom never re-drafts to clear it).
      draftMutation.reset()
    }
    setPurpose(selected)
    setStepId('audience')
  }

  const handleBack = () => {
    // Within the builder, Back walks the sub-modes: name -> filters (keeps the
    // built filters), filters -> picker (resetBuilder clears them).
    if (stepId === 'audience' && audience.mode === 'name') {
      // Drop any failed-create error so it can't re-flash when the user
      // returns to the name step; keep the built filters.
      audience.clearCreateError()
      audience.setMode('filters')
      return
    }
    if (stepId === 'audience' && audience.mode === 'filters') {
      audience.resetBuilder()
      return
    }
    const previous = resumed ? RESUME_BACK[stepId] : stepOrder[stepIndex - 1]
    if (!previous) return
    // Backing OFF the audience step discards the picked list so a re-entry
    // starts from an empty picker instead of resuming a selection the user
    // just backed out of (which would leave Continue enabled on a stale list).
    // Backing INTO audience from a later step keeps the selection.
    if (stepId === 'audience') resetAudience()
    // Backing OFF compose drops the recording+upload for the same reason: a
    // saved clip must not silently keep Continue enabled after the user backs
    // out and re-advances (they re-record deliberately on return).
    if (stepId === 'compose') invalidateRecording()
    if (stepId === 'pay' && draftConverted && payOutcome === null) {
      void returnToDraft().then(() => setStepId(previous))
      return
    }
    setStepId(previous)
  }

  // Auto-fill the campaign name from the chosen list (the design auto-fills
  // it). Refresh it when the list changes as long as the user hasn't edited
  // it (tracked via lastAutoName), so the name can't silently mismatch the
  // selected list; a hand-typed name is never clobbered.
  const applyAutoName = () => {
    const listName = audience.selectedList?.name
    // Clamp to the name field's own maxLength (60): setCampaignName bypasses the
    // input's limit, so a long list name would otherwise auto-fill over-length.
    const auto = (listName ? `${listName} robocall` : 'Robocall').slice(0, 60)
    if (campaignName.trim() === '' || campaignName === lastAutoName.current) {
      setCampaignName(auto)
      lastAutoName.current = auto
    }
  }

  const goToSchedule = () => {
    applyAutoName()
    // Build mode has no schedule step at all — the draft carries no date — so
    // the audience advance lands on compose, and the name the draft is saved
    // under is the auto-filled one.
    if (buildMode) {
      goToCompose()
      return
    }
    // Re-pin `now` on entry so the earliest-send instant is measured from when
    // the user actually reaches this step, not from flow-open (they may have
    // spent a while on earlier steps).
    setNow(new Date())
    setStepId('schedule')
  }

  const goToPay = () => {
    // With no lead-time buffer a near-term slot can elapse while the user is on
    // compose/review. Re-pin `now` and, if the send time has already passed,
    // bounce back to schedule (which then shows the past-time alert) rather than
    // advancing to a pay step whose createDraft would 400 on the stale time.
    // A null date bounces the same way: a resumed row starts without one, so
    // this is the guard that keeps review from reaching pay with no send time.
    const freshNow = new Date()
    setNow(freshNow)
    if (scheduledAt === null || scheduledAt.getTime() <= freshNow.getTime()) {
      setStepId('schedule')
      return
    }
    setStepId('pay')
  }

  const handleCreateListContinue = async () => {
    try {
      await audience.createList()
      goToSchedule()
    } catch {
      // createListError renders the inline message below the step.
    }
  }

  // The shell's Continue over a selected recommendation card: saved under
  // the recommendation's own title (the free offer's names it as free), then
  // on to schedule.
  const handleSelectedRecommendationContinue = async () => {
    if (!audience.selectedRecommendation) return
    try {
      await audience.createRecommendedList(
        audience.selectedRecommendation,
        savedRecommendedListName(audience.selectedRecommendation),
      )
      goToSchedule()
    } catch {
      // createRecommendedListError renders under the cards.
    }
  }

  // Arriving on the free offer's list (its card, its saved list, Home, the
  // plan task) has already answered "who": the list is set for the
  // candidate. Once the audience step has applied it, go straight on to
  // schedule, saving the list first if it isn't saved yet. Once per open, so
  // Back from schedule stays on the audience step. Only while gp-api says the
  // offer is live: a link to an ended offer is just a list to pick.
  useEffect(() => {
    const preselected = audience.preselectedRecommendation
    if (
      !open ||
      stepId !== 'audience' ||
      !freeOffer ||
      preselected?.variant !== ROBOCALL_FREE_OFFER_VARIANT ||
      offerAutoAdvanced.current ||
      !audience.preselectedRecommendationApplied
    ) {
      return
    }
    // The free offer is an election-eve call, so its list lands the schedule
    // on Nov 2. Prefilled, not locked: the candidate can move it.
    const prefillOfferDay = () =>
      setScheduledDay((day) => day ?? parseISO(ROBOCALL_FREE_OFFER_SEND_DATE))
    if (
      audience.selectedListId !== null &&
      audience.selectedListId === preselected.existingFilterId
    ) {
      offerAutoAdvanced.current = true
      prefillOfferDay()
      goToSchedule()
    } else if (
      audience.selectedRecommendation?.variant === ROBOCALL_FREE_OFFER_VARIANT
    ) {
      offerAutoAdvanced.current = true
      prefillOfferDay()
      void handleSelectedRecommendationContinue()
    }
  })

  // First AI draft on entry (non-custom, and only if we don't already have one
  // from a prior visit). Custom writes its own words, so it never drafts — but
  // it still needs the rented number to read aloud, shown in the compose step.
  const draftIfNeeded = () => {
    if (purpose && purpose !== 'custom' && !script.trim()) {
      requestDraft(purpose, tone)
    }
  }

  const rentCallbackNumber = () => {
    // Don't fire a second billable rent while one is in flight (Back to
    // schedule then Continue again before the first resolves).
    if (rentMutation.isPending) return
    const rentedForPurpose = purpose
    runRent(undefined, {
      onSuccess: (number) => {
        disclosureInputs.current.callbackNumber = number
        setCallbackNumber(number)
        // A purpose change while renting must not draft the old purpose.
        if (purposeRef.current === rentedForPurpose) draftIfNeeded()
      },
    })
  }

  const goToCompose = () => {
    setStepId('compose')
    // Rent the caller-ID number once, then draft with it so the script carries
    // the disclosure. A revisit reuses the number already in hand.
    if (callbackNumber) {
      draftIfNeeded()
      return
    }
    rentCallbackNumber()
  }

  // The candidate's own words are polished in the new tone, never replaced
  // by a fresh draft in it, as on SMS.
  const handleToneChange = (t: SocialTone) => {
    setTone(t)
    if (!purpose) return
    if (ownWords) {
      if (!hasWrittenBody) return
      requestDraft(purpose, t, script)
    } else {
      requestDraft(purpose, t)
    }
  }

  const aiAction = ownWords ? 'improve' : 'regenerate'
  const handleAiAction = () => {
    if (!purpose) return
    if (aiAction === 'improve') {
      if (!hasWrittenBody) return
      requestDraft(purpose, tone, script)
    } else {
      requestDraft(purpose, tone)
    }
  }

  const handleScriptChange = (next: string) => {
    setScript(next)
    setOwnWords(true)
    // An edit wins over a reply still in flight, which would otherwise land
    // on top of it. Dropping the call also clears a failed one's error.
    draftRequestRef.current += 1
    if (draftMutation.isPending || draftMutation.isError) draftMutation.reset()
  }

  const hasBuilderSelection = hasAnyVoterFileSelection(
    audience.builderFilters,
    audience.builderSupportStatus,
    audience.builderPrecincts,
    [],
    [],
    audience.builderContactUploadIds,
  )

  // A saved draft is the opposite of unsaved work: closing loses nothing.
  const dirty =
    purpose !== null &&
    savedDraft === null &&
    autosave.draftId === null &&
    !autosave.saving

  // Exit keeps a saved draft: it saves what is on screen, then closes. A save
  // that fails keeps the flow open, saying so above the buttons.
  const closeFlow =
    payOutcome === null && draftConverted
      ? async () => {
          if (await returnToDraft()) {
            toast(DRAFT_AUTOSAVE_COPY.saved)
            await handleDraftSaved().catch(() => undefined)
          }
          onClose()
        }
      : (autosave.draftId !== null || autosave.saving) &&
          payOutcome === null &&
          !draftConverted
        ? async () => {
            if (!(await autosave.save())) return
            toast(DRAFT_AUTOSAVE_COPY.saved)
            await handleDraftSaved().catch(() => undefined)
            onClose()
          }
        : onClose

  // Payment has landed (authorized/deferred/noop): the pay step shows its own
  // success screen, so nothing gated belongs on top of it.
  const settled = payOutcome !== null && payOutcome.status !== 'hold_failed'

  const audienceCta: FlowShellCta =
    audience.mode === 'filters'
      ? {
          label: audience.builderCounting
            ? 'Continue'
            : `Continue (${(audience.builderCount ?? 0).toLocaleString()})`,
          onClick: () => audience.setMode('name'),
          disabled:
            !hasBuilderSelection ||
            audience.builderCounting ||
            audience.builderZeroMatch ||
            audience.builderCapError,
          loading: hasBuilderSelection && audience.builderCounting,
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
              goToSchedule()
            },
            disabled:
              (!audience.selectedList && !audience.selectedRecommendation) ||
              audience.reachableLoading ||
              audience.reachableCount === null ||
              audience.reachableCount === 0,
            loading: audience.createRecommendedListPending,
          }

  // Flag on, a free campaign's button names what it does: it saves the draft
  // and opens the Pro gate over the message step (the SMS review button's
  // equivalent; robocall has no review step before the gate).
  const proPitchGate = planPitch.enabled && gate.requirement === 'pro'
  const composeCtaLabel =
    buildMode && proPitchGate ? planReviewGateCta(planPitch) : 'Continue'

  const cta: FlowShellCta | null = gateOpen
    ? // The gate screens carry their own buttons.
      null
    : stepId === 'audience'
      ? audienceCta
      : stepId === 'schedule'
        ? awaitingPro
          ? {
              label: planReviewGateCta(planPitch),
              onClick: () => {
                void draftGate.saveDraft(planReviewGateCta(planPitch))
              },
            }
          : {
              label: 'Continue',
              onClick: () => {
                // A resume never re-enters compose: the recording and the
                // script were settled when the draft was saved.
                if (resumed) {
                  setStepId('review')
                  return
                }
                goToCompose()
              },
              disabled:
                campaignName.trim().length === 0 ||
                !isScheduleValid ||
                // The resume prices and dials off this list: nothing to press
                // until it resolves, and nothing at all if it has been deleted
                // since the draft was saved.
                (resumed && !audience.selectedList),
            }
        : stepId === 'compose'
          ? {
              label: composeCtaLabel,
              // Build mode has nothing to schedule or pay for, so this is
              // where the draft is written and the flow hands to the gate.
              onClick: () => {
                if (buildMode) {
                  void draftGate.saveDraft(composeCtaLabel)
                  return
                }
                // The draft is first written once the recording is in.
                void autosave.save().then((saved) => {
                  if (saved) setStepId('review')
                })
              },
              // Advancing requires a saved recording that also passed the
              // compliance check — the audio is the deliverable, and it must
              // carry the spoken disclosures.
              disabled:
                recorder.status !== 'saved' ||
                complianceMutation.data?.passed !== true ||
                (buildMode &&
                  (!audience.selectedListId ||
                    !audioUpload.key ||
                    !callbackNumber)),
              loading: buildMode ? draftGate.savingDraft : autosave.saving,
            }
          : stepId === 'review'
            ? {
                label: 'Continue to payment',
                onClick: goToPay,
              }
            : settled
              ? // Settled (authorized/deferred/noop): the success screen is
                // shown, so the shell offers Done to close the flow.
                { label: 'Done', onClick: onClose }
              : // Before settling, the pay step owns its own submit button
                // (the Stripe confirm must run inside the Elements
                // context), so the shell shows no CTA.
                null

  return (
    <OutreachFlowShell
      open={open}
      onClose={closeFlow}
      title={showGateChrome ? gateChrome.overline : STEP_TITLES[stepId]}
      headerBadge={
        showGateChrome ? (
          gateChrome.overline
        ) : (
          <ChannelBadge
            type={OUTREACH_TYPES.robocall}
            locked={
              !planPitch.enabled &&
              gate.requirement !== null &&
              !settled &&
              !gateOpen
            }
          />
        )
      }
      channel="robocall"
      source={source}
      locked={lockedAtOpen}
      trackedStep={showGateChrome ? null : stepId}
      settled={settled}
      currentStep={showGateChrome ? gateChrome.currentStep : stepIndex + 1}
      totalSteps={showGateChrome ? gateChrome.totalSteps : stepOrder.length}
      onBack={
        // A resume walks back only as far as RESUME_BACK allows, plus the
        // audience builder's own sub-modes once it is there.
        !gateOpen &&
        !awaitingPro &&
        (resumed
          ? RESUME_BACK[stepId] !== undefined ||
            (stepId === 'audience' && audience.mode !== 'picker')
          : stepIndex > 0 && !draftKept)
          ? handleBack
          : undefined
      }
      cta={cta}
      // A React element is truthy even when it renders null, so the caller
      // gates the JSX (see GateBanner).
      banner={
        autosave.failed && !settled ? (
          <Alert variant="destructive">
            <AlertDescription>{DRAFT_AUTOSAVE_COPY.failed}</AlertDescription>
          </Alert>
        ) : gate.requirement !== null &&
          !proPitchGate &&
          !settled &&
          !gateOpen ? (
          <GateBanner
            channel="robocall"
            state={gate}
            onOpenExplainer={() => draftGate.setExplainerOpen(true)}
          />
        ) : undefined
      }
      dirty={dirty}
    >
      <GateExplainerModal
        channel="robocall"
        state={gate}
        open={explainerOpen}
        onOpenChange={draftGate.setExplainerOpen}
        onUpgrade={draftGate.openGateFromExplainer}
        onVerify={draftGate.openGateFromExplainer}
        onPin={draftGate.openGateFromExplainer}
      />
      {draftGate.pitchOpen && (
        <ProGatePitch
          channel="robocall"
          onJoin={draftGate.joinPitch}
          onDismiss={draftGate.handleGateExit}
        />
      )}
      {gateOpen ? (
        <OutreachGate
          channel="robocall"
          state={gate}
          open
          showInterstitial={
            (draftGate.gateOrigin === 'save' && !planPitch.enabled) ||
            (draftGate.gateOrigin === 'resume' &&
              !resumeStartsOnWizard &&
              !planPitch.enabled)
          }
          onExit={draftGate.handleGateExit}
          onComplete={draftGate.handleGateComplete}
          onChromeChange={setGateChrome}
          onFirstStepBack={draftGate.wizardBack}
          source={source}
          cta={draftGate.gateCta}
          tracker={tracker}
        />
      ) : stepId === 'purpose' ? (
        <RobocallPurposeStep
          selected={purpose}
          onSelect={handleSelectPurpose}
          freeOfferPurpose={freeOffer ? 'election_day_turnout' : null}
        />
      ) : stepId === 'audience' ? (
        <>
          <OutreachAudienceStep
            channel="robocall"
            copy={ROBOCALL_AUDIENCE_COPY}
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
              // filter and advance to schedule in one atomic gesture.
              // Throws propagate to the drawer as the inline error the
              // candidate can retry from.
              await audience.createRecommendedList(recommendation, name)
              goToSchedule()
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
            freeOffer={
              // Only under the election-day purpose, the one the offer's
              // badge sits on (a carried-in offer list lands on it too).
              audience.freeOfferRecommendation &&
              freeOffer &&
              purpose === 'election_day_turnout'
                ? {
                    recommendation: audience.freeOfferRecommendation,
                    note: freeOfferAudienceNote(
                      freeOffer.count,
                      freeOffer.coveredCalls,
                    ),
                    // Picking the offer's list lands the schedule on its
                    // election-eve day, as arriving on it does.
                    onPicked: () =>
                      setScheduledDay(parseISO(ROBOCALL_FREE_OFFER_SEND_DATE)),
                  }
                : null
            }
            reachableCount={audience.reachableCount}
            reachableNewContactsCount={audience.reachableNewContactsCount}
            reachableLoading={audience.reachableLoading}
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
      ) : stepId === 'schedule' ? (
        <>
          <RobocallScheduleStep
            campaignName={campaignName}
            onCampaignNameChange={setCampaignName}
            scheduledDay={scheduledDay}
            onScheduledDayChange={setScheduledDay}
            time={time}
            onTimeChange={setTime}
            timeZone={timeZone}
            earliest={earliest}
            maxScheduledDay={maxScheduledAt}
            violates={isInPast || isTooFarOut}
            isTooFarOut={isTooFarOut}
          />
          {/* The resume prices off this list, so its loss reads here — the
              audience step is behind the candidate. */}
          {resumed && !audience.listsLoading && !audience.selectedList && (
            <p className="mt-4 text-sm text-destructive">
              The voter list for this call is no longer available.
            </p>
          )}
        </>
      ) : stepId === 'compose' ? (
        <>
          <fieldset disabled={draftKept} className="contents">
            <RobocallComposeStep
              scriptLocked={draftKept}
              tone={tone}
              onToneChange={handleToneChange}
              script={script}
              onScriptChange={handleScriptChange}
              protectedParts={protectedParts}
              hasWrittenBody={hasWrittenBody}
              aiAction={aiAction}
              onAiAction={handleAiAction}
              isDrafting={draftMutation.isPending}
              isDraftError={draftMutation.isError}
              callbackNumber={callbackNumber}
              isRentingNumber={rentMutation.isPending}
              rentError={rentMutation.isError}
              onRetryNumber={rentCallbackNumber}
              recorder={recorder}
              maxSeconds={MAX_RECORDING_SECONDS}
              onSaveRecording={handleSaveRecording}
              scriptChangedSinceRecording={
                (recorder.status === 'preview' ||
                  recorder.status === 'saved') &&
                recordedScript !== null &&
                script !== recordedScript
              }
              isUploading={audioUpload.isUploading}
              uploadError={audioUpload.error}
              complianceChecking={complianceMutation.isPending}
              complianceVerdict={complianceMutation.data ?? null}
              complianceError={complianceMutation.isError}
              onRetryCompliance={retryCompliance}
            />
          </fieldset>
          {buildMode && draftGate.draftSaveError && (
            <p className="mt-4 text-sm text-destructive">
              We couldn&apos;t save this draft. Try again.
            </p>
          )}
        </>
      ) : stepId === 'review' ? (
        <RobocallReviewStep
          campaignName={campaignName}
          audienceName={audience.selectedList?.name ?? 'your list'}
          reachCount={audience.reachableCount ?? 0}
          pricePerContact={PRICE_PER_CONTACT}
          scheduledAt={scheduledAt}
          timeZone={timeZone}
          callbackNumber={callbackNumber}
          recording={recorder.recording}
          script={script}
          transcript={complianceMutation.data?.transcript ?? null}
          onFreeOfferList={
            freeOffer !== null &&
            (audience.selectedRecommendation?.variant ===
              ROBOCALL_FREE_OFFER_VARIANT ||
              (audience.freeOfferRecommendation?.existingFilterId != null &&
                audience.freeOfferRecommendation.existingFilterId ===
                  audience.selectedListId))
          }
        />
      ) : (
        <RobocallPayStep
          voterFileFilterId={audience.selectedListId}
          audioKey={audioKey}
          // The pay step turns the saved draft into the send, a reopened one
          // or the one this flow saved as the candidate went.
          draftOutreachId={
            // A payment-failed resend always converts again (gp-api accepts
            // it). A draft that could not go back after Back from pay is
            // found by its recording instead.
            resumed && savedDraft?.status !== 'draft'
              ? savedDraft?.id
              : draftConverted
                ? undefined
                : resumed
                  ? savedDraft?.id
                  : (autosave.draftId ?? undefined)
          }
          callbackNumber={callbackNumber}
          scheduledAt={scheduledAt}
          timeZone={timeZone}
          script={script}
          campaignName={campaignName}
          campaignPlanDueDate={campaignPlanDueDate}
          trackerTaskId={tracker?.trackerTaskId}
          audienceName={audience.selectedList?.name ?? 'your list'}
          reachCount={audience.reachableCount ?? 0}
          outcome={payOutcome}
          settledOutreachId={payOutreachId}
          creditBeforeCents={creditBeforeRef.current}
          onOutcome={handlePayOutcome}
          onDraftCreated={handleDraftCreated}
        />
      )}
    </OutreachFlowShell>
  )
}
