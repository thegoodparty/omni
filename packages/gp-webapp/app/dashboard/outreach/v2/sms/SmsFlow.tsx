'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  addDays,
  differenceInCalendarDays,
  format,
  isWeekend,
  nextMonday,
  parseISO,
  startOfDay,
  startOfWeek,
} from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import type {
  OutreachDetail,
  OutreachEventDetails,
  OutreachReceipt,
  ProposalEvent,
  RecommendedList,
  RecommendedListVariant,
  ServeSmsDraftRequest,
  SmsDraftRequest,
  SmsPurpose,
  SmsStandardsRule,
  SocialTone,
  ProposalLink,
} from '@goodparty_org/contracts'
import type { TcrCompliance } from 'helpers/types'
import {
  BUILD_CITIZENS_PANEL_PURPOSE,
  checkSmsStandards,
  CIVIC_PANEL_JOIN_REFUSED_MESSAGE,
  findSmsRestrictedWords,
  findSmsUrlIssues,
  findSmsLinks,
  deriveSmsProtectedParts,
  findCivicPanelJoinLine,
  MANAGED_CIVIC_PANEL_CONSENT_VERSION,
  mergeTagToken,
  PRICE_PER_TEXT,
  REPORT_BACK_PURPOSE,
  ServeSmsPurposeSchema,
  SMS_COMPOSED_MAX_LENGTH,
  type ServeSmsCreateResponse,
} from '@goodparty_org/contracts'
import { Alert, AlertDescription, Button, Card, toast } from '@styleguide'
import {
  CircleCheckIcon,
  DownloadIcon,
  MessagesSquareIcon,
} from '@styleguide/components/ui/icons'
import { clientRequest } from 'gpApi/typed-request'
import { FetchError } from 'ofetch'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  outreachEventProps,
  type OutreachFlowSource,
  type OutreachLaunchSource,
  type OutreachTrackerOrigin,
} from '../../util/outreachAnalytics'
import { CAMPAIGN_QUERY_KEY } from '@shared/hooks/CampaignProvider'
import { useCampaign } from '@shared/hooks/useCampaign'
import {
  creditLines,
  useCreditUsedCents,
  useOutreachCredit,
} from 'app/dashboard/outreach/util/outreachCredit'
import {
  formatOutreachCost,
  outreachCostCents,
} from 'app/dashboard/outreach/util/outreachPricing'
import { useUser } from '@shared/hooks/useUser'
import { fetchOutreachDetail } from '../useOutreachDetail'
import { LongPoll } from '@shared/utils/LongPoll'
import {
  createP2pPhoneList,
  getP2pPhoneListBuildStatus,
  type PhoneListBuildStatusResult,
  type PhoneListResponse,
  type PhoneListResult,
  type PhoneListStatusResponse,
} from 'helpers/createP2pPhoneList'
import { createOutreach } from 'helpers/createOutreach'
import {
  createOutreachDraft,
  updateOutreachDraft,
} from 'helpers/createOutreachDraft'
import { useWinSmsAutoApproveFlag } from 'app/shared/experiments/winSmsAutoApproveFlag'
import { useWinSmsAutoReviewFlag } from 'app/shared/experiments/winSmsAutoReviewFlag'
import { useWinSmsHoldFlag } from 'app/shared/experiments/winSmsHoldFlag'
import { useWinSmsPreviewEditFlag } from 'app/shared/experiments/winSmsPreviewEditFlag'
import { CheckoutSessionProvider } from 'app/dashboard/purchase/components/CheckoutSessionProvider'
import {
  OUTREACH_TYPES,
  FREE_TEXTS_OFFER,
} from 'app/dashboard/outreach/constants'
import { PURCHASE_TYPES } from 'helpers/purchaseTypes'
import { hasAnyVoterFileSelection } from 'app/dashboard/contacts/crm/shared/voterFileFilterTransform.util'
import { ChannelBadge } from '../channelMeta'
import { OutreachFlowShell, type FlowShellCta } from '../OutreachFlowShell'
import {
  combineScheduledAt,
  resolveCampaignTimeZone,
} from '../robocall/scheduleTimeZone'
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
import type { CountedReach } from '../audience/RecommendedListCard'
import { outreachLandingStep } from '../landingStep'
import { REVIEW_GATE_CTA, planReviewGateCta } from '../gate/gateCopy'
import { useLockedAtOpen } from '../gate/useLockedAtOpen'
import { GateBanner } from '../gate/GateBanner'
import { GateExplainerModal } from '../gate/GateExplainerModal'
import { OutreachGate, type GateChrome } from '../gate/OutreachGate'
import { ProGatePitch } from '../gate/ProGatePitch'
import { useOutreachGate } from '../gate/useOutreachGate'
import { useDraftGate } from '../gate/useDraftGate'
import { DRAFT_AUTOSAVE_COPY, useDraftAutosave } from '../gate/useDraftAutosave'
import { useContextualPlanPitch } from 'app/dashboard/shared/plan/usePlanPitch'
import {
  SMS_CUTOFF_COPY,
  formatSmsCutoffDate,
} from 'app/dashboard/campaign-verification/verificationCopy'
import { SmsCutoffNotice } from 'app/dashboard/shared/smsCutoff/SmsCutoffNotice'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'
import {
  SERVE_SMS_PURPOSES,
  serveSmsPurposeNameSuggestion,
} from '../serveSmsPurposes'
import { EventDetailsStep } from '../EventDetailsStep'
import {
  EVENT_DETAILS_TITLE,
  isEventInvite,
  useEventDetails,
} from '../eventDetails'
import { SMS_PURPOSE_INTRO_BODY, SmsPurposeStep } from './SmsPurposeStep'
import {
  NAME_ONLY_COPY,
  SmsScheduleStep,
  TIME_OPTIONS,
} from './SmsScheduleStep'
import { seedSendDate, smsLeadTimeHours } from './smsSendDate.util'
import {
  ServeSmsScheduleStep,
  serveSmsScheduledAt,
} from './ServeSmsScheduleStep'
import { SmsCropStep } from './SmsCropStep'
import type { CropBox } from './smsCrop.util'
import { SmsPreviewStep } from './SmsPreviewStep'
import { SmsTestSendForm } from './SmsTestSendForm'
import { SmsComposeStep, type SmsRequiredPart } from './SmsComposeStep'
import {
  TEXT_OPT_OUTS_QUERY_KEY,
  TextOptOutList,
} from 'app/dashboard/shared/textOptOutList/TextOptOutList'
import { TEXT_OPT_OUT_LIST_COPY } from 'app/dashboard/shared/textOptOutList/textOptOutListCopy'
import { SmsReviewStep } from './SmsReviewStep'
import { duplicateName } from '../duplicateOutreach'
import { PHONE_LIST_BUILD_POLL_LIMIT } from './smsPhoneListPollLimit'
import {
  MANAGED_PANEL_COPY,
  monthDay,
} from 'app/dashboard/contacts/citizens-panel/managedPanelCopy'
import {
  addGreetingBack,
  addIdentificationBack,
  addOptOutBack,
  addPaidForByBack,
  composeManagedInvite,
  composeScript,
  MANAGED_INVITE_LOCKED_LINES,
  managedInviteBody,
  composeServeScript,
  paidForByLine,
  withOptOutUnderLastLine,
  ensureSmsIdentification,
  identificationIntro,
  provisionalCommitteeName,
  restoreSmsSystemRegions,
  openWithSmsIdentification,
  SMS_PURPOSES,
  type SmsFlowPurpose,
  unfilledBrackets,
  upgradeScriptFooter,
  profilePhotoFile,
  withSampleFirstName,
} from './smsCompose.util'
import {
  createServeSms,
  useServeSmsIdentification,
  useServeSmsSend,
  type ServeSmsCreateFn,
} from './useServeSmsSend'
import { useSmsComposeReview } from './useSmsComposeReview'

// The managed civic panel's earliest start day: tomorrow, or the Monday
// after when tomorrow is a weekend day.
const earliestKickoff = (): Date => {
  const tomorrow = addDays(startOfDay(new Date()), 1)
  return serveSmsScheduledAt(
    isWeekend(tomorrow) ? nextMonday(tomorrow) : tomorrow,
  )
}

const kickoffStillOpen = (day: Date): boolean =>
  startOfDay(day) > startOfDay(new Date())

type StepId =
  | 'purpose'
  | 'details'
  | 'audience'
  | 'schedule'
  | 'compose'
  | 'preview'
  | 'review'
// The message before the date, on every entry.
export const STEP_ORDER: StepId[] = [
  'purpose',
  'audience',
  'compose',
  'schedule',
  'review',
]

// Build mode (the candidate cannot send yet) has no date to pick, so the
// schedule step only names the campaign (design: the locked "when" step) and
// the draft is written off it. A free tier hands straight to the Pro gate
// from there; a Pro candidate who still has to verify continues to the
// "Review and verify" summary (design: flowReview's preClear branch).
export const PRO_BUILD_STEP_ORDER: StepId[] = [
  'purpose',
  'audience',
  'compose',
  'schedule',
]
export const VERIFY_BUILD_STEP_ORDER: StepId[] = [
  ...PRO_BUILD_STEP_ORDER,
  'review',
]

export const withPreviewStep = (order: StepId[], enabled: boolean): StepId[] =>
  enabled
    ? order.flatMap((id) => (id === 'compose' ? ['compose', 'preview'] : [id]))
    : order

const STEP_TITLES: Record<StepId, string> = {
  purpose: 'What do you want to do?',
  details: EVENT_DETAILS_TITLE,
  audience: 'Who do you want to reach?',
  schedule: 'When do you want to send?',
  compose: 'What do you want to say?',
  preview: 'Does this look right?',
  review: 'Review & pay',
}

const PRICE_PER_MESSAGE = PRICE_PER_TEXT
// Mirrors gp-api MAX_AUDIENCE_RECIPIENTS: a larger list is refused at the
// checkout quote and by the phone-list build.
const SMS_MAX_RECIPIENTS = 200_000

// SMS texts cell phones, so both counts use the cell dimension:
// reachability.sms for a saved list, and a { hasCellPhone: true } overlay on
// the in-flow builder count. Count-only — the saved list stays general (see
// useOutreachAudience).
const SMS_COUNT_OVERLAY = { hasCellPhone: true }

const WIN_SMS_AUDIENCE_COPY: OutreachAudienceCopy = {
  pickerTitle: 'Who do you want to reach?',
  pickerBody:
    'Select a list or create a new one. Lists include all voters with a mobile number.',
  filtersTitle: 'Build a voter list',
  filtersBody: 'Pick filters to define who this list reaches.',
  nameTitle: 'Name your list',
  nameBody: 'You can rename it any time.',
  reachVerb: 'Message',
  reachNoun: 'voters',
  unitCostLabel: 'Each message costs',
}

// Serve's constituent-framed variant, the same spread-over-the-Win-object
// shape SERVE_PHONE_BANKING_AUDIENCE_COPY uses. Only the four voter- and
// candidacy-framed strings are overridden: pickerTitle, nameTitle, nameBody
// and the reach verb/unit-cost lines are channel framing, true on both
// surfaces, so they are shared as-is.
const SERVE_SMS_AUDIENCE_COPY: OutreachAudienceCopy = {
  ...WIN_SMS_AUDIENCE_COPY,
  pickerBody:
    'Select a list or create a new one. Lists include all constituents with a mobile number.',
  filtersTitle: 'Build a constituent list',
  filtersBody: 'Pick filters to define who this list reaches.',
  reachNoun: 'constituents',
}

// The fallback name part when no list is picked yet. Purpose-independent on
// Win — the auto-name is list-and-date driven there, and no Win SMS purpose
// carries a name suggestion.
const WIN_SMS_NAME_FALLBACK = 'Text message'

// Win picks a date AND an hourly slot inside a lead-time floor and a 9am-8pm
// window, because Peerly enforces exactly that. Serve picks a date only and
// sends at a fixed 11am local: a human works a CSV, so an hour is a promise
// the product cannot keep. See docs/features/serve-sms.md, "Send timing".
type SmsFlowScheduleMode = 'winHourlySlots' | 'serveFixedMorning'

interface SmsFlowDraftInput {
  purpose: SmsFlowPurpose
  tone: SocialTone
  currentDraft?: string
  event?: OutreachEventDetails
  // Win only: the list the text goes to, so the draft is written for it.
  listId?: number
  // Win only: the template to keep, so a tone change keeps the shape.
  template?: string
}

// A caller-supplied surface parametrizes the purpose cards and their intro,
// the no-list name fallback, the audience-step copy, how the schedule step
// asks for a send time, what the system appends to the composed message, and
// which network the draft mutation hits. Everything else -- the steps, the
// shell, tone/Improve, the audience picker's reachabilityKey/countOverlay --
// is shared. Mirrors SocialFlowSurface and PhoneBankingFlowSurface.
export interface SmsFlowSurface {
  // Which product this surface belongs to. Read only for copy the
  // per-surface records below don't reach -- the shared steps' own strings.
  isServe: boolean
  purposes: { id: SmsFlowPurpose; label: string }[]
  purposeIntroBody: string
  nameSuggestion: (purpose: string) => string
  audienceCopy: OutreachAudienceCopy
  scheduleMode: SmsFlowScheduleMode
  // The system-owned regions around the typed body. Win appends paid-for-by
  // plus the opt-out line; Serve appends the opt-out line alone, because an
  // elected official has no candidate committee to disclose.
  composeMessage: (body: string, committeeName: string | null) => string
  // Standards rules that do not apply on this surface. checkSmsStandards is
  // the shared contract the server-side verdict also runs, and its
  // paid_for_by rule demands the phrase unconditionally -- correct for Win,
  // where a campaign cannot schedule an SMS without a registered committee.
  // A Serve org has no committee, so the rule could only ever fail and would
  // block Continue forever. Dropped here rather than loosened in contracts,
  // so Win's verdict keeps demanding it on both client and server.
  ignoredStandardsRules: readonly SmsStandardsRule[]
  endpoints: {
    // `template` is which template a fresh Win draft used.
    draft: (
      input: SmsFlowDraftInput,
    ) => Promise<{ draft: string; template?: string }>
    // Serve only. Win's create is `createOutreach` inside the flow's own
    // review-step effect and is not routed through the surface -- the two
    // send paths diverge completely below compose, so there is nothing for
    // a shared signature to buy. See useServeSmsSend.ts.
    create?: ServeSmsCreateFn
  }
}

// The default surface -- Win's campaign-scoped endpoint, unchanged from the
// flow's pre-parametrization behavior. The cast on the draft call is safe
// because this surface's `purposes` only ever contains SmsPurpose members,
// and the flow only ever drafts with a purpose drawn from them.
const WIN_SMS_SURFACE: SmsFlowSurface = {
  isServe: false,
  purposes: SMS_PURPOSES,
  purposeIntroBody: SMS_PURPOSE_INTRO_BODY,
  nameSuggestion: () => WIN_SMS_NAME_FALLBACK,
  audienceCopy: WIN_SMS_AUDIENCE_COPY,
  scheduleMode: 'winHourlySlots',
  composeMessage: composeScript,
  ignoredStandardsRules: [],
  endpoints: {
    draft: async (input) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/sms/draft',
        input as SmsDraftRequest,
      )
      return data
    },
  },
}

// Serve's org-scoped surface. Not yet mounted by any page -- the hub wiring
// ticket passes this as SmsFlow's `surface` prop on the Serve SMS card, and
// owns the rest of the Serve send path (there is no Peerly phone list, and
// create-and-pay needs its own purchase type).
export const SERVE_SMS_SURFACE: SmsFlowSurface = {
  isServe: true,
  purposes: SERVE_SMS_PURPOSES,
  purposeIntroBody:
    'This helps us draft the right message for your constituents.',
  nameSuggestion: serveSmsPurposeNameSuggestion,
  audienceCopy: SERVE_SMS_AUDIENCE_COPY,
  scheduleMode: 'serveFixedMorning',
  composeMessage: (body) => composeServeScript(body),
  ignoredStandardsRules: ['paid_for_by'],
  endpoints: {
    draft: async (input) => {
      const { purpose, tone, currentDraft, event } = input
      const { data } = await clientRequest(
        'POST /v1/outreach/serve/sms/draft',
        { purpose, tone, currentDraft, event } as ServeSmsDraftRequest,
      )
      return { draft: data.draft }
    },
    create: createServeSms,
  },
}

interface SmsFlowProps {
  open: boolean
  tcrCompliance?: TcrCompliance
  onClose: () => void
  surface?: SmsFlowSurface
  // Fired after payment (or free redemption) completes server-side; the hub
  // refetches the outreach list there.
  onScheduled: () => Promise<void>
  // Seeds carried in by the hub's `?compose=text` deep link (campaign
  // tracker / manager task CTAs, Know Your Opponent's suggested message).
  // A tracker task's due date, persisted on the outreach row and forwarded
  // into the CAS Slack notification — the flow never derives it.
  campaignPlanDueDate?: string
  // The tracker task this flow was launched from (the hub's `?compose=` deep
  // link), carried onto the completion event so a completed task and the
  // outreach it produced are one funnel.
  tracker?: OutreachTrackerOrigin
  // Where the flow was opened from, for its stage events and the Pro gate.
  source: OutreachFlowSource
  // The agent surface that launched this send, for the Outreach events.
  launchSource?: OutreachLaunchSource
  // A message the candidate is meant to send as written (Know Your
  // Opponent). It opens the flow on `custom`, the one purpose that never
  // AI-drafts, so the seeded words are what they edit rather than something
  // a draft immediately overwrites.
  initialScript?: string
  // Opens past the purpose picker on this purpose, as a card that already
  // answered it (the Chief of Staff's civic panel card).
  initialPurpose?: SmsFlowPurpose
  // What an agent's proposal knows about the event it invites people to; the
  // details step opens on it.
  initialEvent?: ProposalEvent
  preselectedListId?: number
  // A chat card's "Join Pro to send" (win_per_campaign_pricing): the flow
  // goes to the review step with the card's draft and, once there, does what
  // the review button does: saves the draft and puts the Pro gate over it. A
  // prerequisite the card could not supply (the headshot) is collected on its
  // own step first, and the gate waits for review.
  openProGate?: boolean
  // The day a chat card suggested ("YYYY-MM-DD"). The schedule step opens on
  // it when the picker would allow it; a past, invalid or too-soon day is
  // dropped and the official picks.
  initialSendDate?: string
  // An audience a chat card counted but did not save: the audience step
  // opens on the list builder already filled in, and saves it when the
  // official confirms and names it.
  proposedAudience?: ProposedAudience
  // The chat card proposal this flow was opened from. Rides on the create
  // (Serve's whole link, Win's key), so the draft holds the card's key (a
  // paid one reads as sent and cannot be paid twice) and, on a priority, the
  // paid send puts its check out.
  proposalLink?: ProposalLink
  // The caller saved and picked the list (preselectedListId), as a chat card
  // does, so with a seeded message the flow lands on the message.
  audienceSettled?: boolean
  // Serve: the earlier text a report back card answers. Rides on the create,
  // which marks the send as a report back rather than a new ask.
  reportBackForOutreachId?: number
  // Serve: a priority's round 2, the number of texts its card proposed.
  // Rides on the create, which draws who gets them before the send date.
  roundTwoSize?: number
  // Win's create from a card was refused, which is how a card sent from
  // another tab or an earlier session answers (409). The card's surface
  // decides whether that means it already went out.
  onProposalCreateFailed?: () => void
  // `?recommended=` off the voter data page: a recommendation not saved yet,
  // which the audience step saves on arrival (see useOutreachAudience).
  preselectedRecommendedVariant?: RecommendedListVariant
  // A saved draft the candidate is picking back up (milestone 2). The flow
  // opens on it instead of asking the questions it already answered.
  resumeDraft?: OutreachDetail | null
  // An outreach the candidate is copying: its list, name and message seed a
  // new text. Unlike a resume it never writes to the original row, and its
  // send date is not carried over.
  duplicateOf?: OutreachDetail | null
  // Fired once a draft is written or discarded, so the hub's history reflects
  // it; the same refetch a completed send does.
  onDraftSaved?: () => Promise<void>
  // The drawer's "Upgrade to Pro" already made the pitch, so that resume
  // opens the wizard on its first step; a tile or deep-link resume shows the
  // pause screen first.
  resumeStartsOnWizard?: boolean
  // The label of the button that resumed the draft, for the Pro gate.
  resumeCta?: string
  // Serve: the civic panel invite GoodParty sends in the official's name
  // (the managed panel), with `initialScript` as its body. Only the message
  // step: no audience, date, checkout or payment, and no Outreach row. Its
  // button approves the invite (POST /v1/contacts/civic-panel/managed) and
  // then calls `onSetUp`. With `edit`, the panel is already set up: the one
  // step saves the words onto its outreach row, with no date or approval.
  managedInvite?: {
    place: string | null
    onSetUp: () => void
    edit?: { outreachId: number; onSaved: () => void }
  }
}

const successDate = (d: Date) =>
  d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })

const successTime = (d: Date) =>
  d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

// A Win send is an instant in the campaign's zone, so it is read back in
// that zone; Serve's fixed-hour stamp is browser-local and takes no zone.
const sendDateLabel = (d: Date, timeZone?: string) =>
  timeZone ? formatInTimeZone(d, timeZone, 'EEE, MMM d, yyyy') : successDate(d)
const sendTimeLabel = (d: Date, timeZone?: string) =>
  timeZone ? formatInTimeZone(d, timeZone, 'h:mm a') : successTime(d)

// "visa" → "Visa" — Stripe reports card brands lowercase.
const cardBrandLabel = (brand: string) =>
  brand.charAt(0).toUpperCase() + brand.slice(1)

const money = (dollars: number): string =>
  dollars.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

// Exported for its component test — the paid branch is unreachable through
// the flow in jsdom (CheckoutPayment mounts real Stripe elements).
export const SuccessScreen = ({
  contactCount,
  sendAt,
  timeZone,
  outreachId,
  paid,
  held = false,
  creditBeforeCents = null,
  showTestSend = false,
  onDone,
}: {
  contactCount: number
  sendAt: Date | null
  timeZone?: string
  outreachId: number | null
  // Free-texts sends skip the receipt entirely — there is no charge, and
  // the endpoint 404s rows without a checkout session.
  paid: boolean
  // A hold-billing send: Stripe's amount is the undiscounted authorization,
  // captured less the credit when it sends, so nothing was charged today.
  held?: boolean
  // The balance as the review last showed it, so the receipt can say what is
  // left after this send. Null when the send did not run on credit.
  creditBeforeCents?: number | null
  showTestSend?: boolean
  onDone: () => void
}) => {
  const jobQuery = useQuery({
    queryKey: ['outreach-test-ready', outreachId],
    queryFn: () => fetchOutreachDetail(outreachId as number),
    enabled: showTestSend && outreachId !== null,
    refetchInterval: (query) => (query.state.data?.projectId ? false : 5000),
  })
  const receiptQuery = useQuery({
    queryKey: ['outreach-receipt', outreachId],
    queryFn: async (): Promise<OutreachReceipt> => {
      const { data } = await clientRequest('GET /v1/outreach/:id/receipt', {
        id: String(outreachId),
      })
      return data
    },
    enabled: paid && outreachId !== null,
    retry: false,
  })
  const receipt = paid ? receiptQuery.data : undefined
  const creditUsedCents = useCreditUsedCents(
    outreachId,
    creditBeforeCents !== null,
  )
  const showCredit = creditBeforeCents !== null && creditUsedCents > 0
  // A credit-priced send (per-campaign pricing on): the Nov 23 board's copy
  // and layout. Everything else keeps the original screen.
  const priced = creditBeforeCents !== null
  // The Stripe charge is only the card's share; the line item is the full
  // price, so the credit that covered the rest goes back on top of it. A
  // hold already authorized the full price, credit and all.
  const lineItemDollars = receipt
    ? (Math.round(receipt.amount * 100) +
        (showCredit && !held ? creditUsedCents : 0)) /
      100
    : 0
  const creditLabel = priced
    ? `Outreach credit used (${formatOutreachCost(
        Math.max((creditBeforeCents ?? 0) - creditUsedCents, 0),
      )} left after)`
    : 'Outreach credit used'

  const creditRow = showCredit && (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{creditLabel}</dt>
      <dd className="text-foreground">
        {`\u2212${formatOutreachCost(creditUsedCents)}`}
      </dd>
    </div>
  )

  const downloadButton = receipt?.receiptUrl && (
    <Button
      type="button"
      variant="outline"
      size={priced ? 'small' : undefined}
      className={priced ? 'w-full lg:w-auto' : 'w-full'}
      onClick={() => {
        window.open(receipt.receiptUrl ?? '', '_blank', 'noopener')
      }}
    >
      <DownloadIcon className="size-4" />
      Download receipt
    </Button>
  )

  return (
    <div className="space-y-6 py-8 text-center">
      <div className="flex justify-center">
        <span className="flex size-16 items-center justify-center rounded-full bg-primary-light">
          <CircleCheckIcon className="size-8 text-primary" />
        </span>
      </div>
      <div className="space-y-2">
        <h2 className="text-2xl font-semibold text-foreground">
          {paid
            ? priced
              ? 'Payment successful'
              : 'Payment successful!'
            : 'Scheduled!'}
        </h2>
        <p className="text-muted-foreground">
          Your text will reach {contactCount.toLocaleString()} recipients
          {sendAt
            ? ` starting ${sendDateLabel(sendAt, timeZone)} at ${sendTimeLabel(sendAt, timeZone)}.`
            : ' soon.'}
        </p>
      </div>
      {receipt && (
        <Card className="gap-0 p-0 text-left">
          <div className="flex items-center justify-between px-4 py-4">
            <p className="font-medium text-foreground">Receipt</p>
            <p className="text-sm text-muted-foreground">
              {new Date().toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </p>
          </div>
          <div className="border-t border-border px-4 py-4">
            <dl className="space-y-1.5 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">
                  Text message, {contactCount.toLocaleString()} recipients
                </dt>
                <dd className="text-foreground">${money(lineItemDollars)}</dd>
              </div>
              {!priced && creditRow}
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Cost per outreach</dt>
                <dd className="text-foreground">
                  ${PRICE_PER_MESSAGE.toFixed(3)}
                </dd>
              </div>
              {priced && creditRow}
              {receipt.cardBrand && receipt.cardLast4 && (
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Card</dt>
                  <dd className="text-foreground">
                    {cardBrandLabel(receipt.cardBrand)} •••• {receipt.cardLast4}
                  </dd>
                </div>
              )}
            </dl>
          </div>
          {held && (
            <div className="flex items-center justify-between border-t border-border px-4 py-4">
              <span className="font-medium text-foreground">Authorized</span>
              <span className="font-semibold text-foreground">
                ${money(receipt.amount)}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between border-t border-border px-4 py-4">
            <span className="font-semibold text-foreground">Charged today</span>
            <span className="font-semibold text-foreground">
              ${money(held ? 0 : receipt.amount)}
            </span>
          </div>
          {priced && downloadButton && (
            <div className="flex border-t border-border px-4 py-4 lg:justify-end">
              {downloadButton}
            </div>
          )}
        </Card>
      )}
      {showCredit && !receipt && (
        <Card className="gap-0 p-0 text-left">
          <dl className="space-y-1.5 px-4 py-4 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">
                Outreach credit used when it sends
              </dt>
              <dd className="text-foreground">
                {formatOutreachCost(creditUsedCents)}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">
                Outreach credit left after
              </dt>
              <dd className="text-foreground">
                {formatOutreachCost(
                  Math.max((creditBeforeCents ?? 0) - creditUsedCents, 0),
                )}
              </dd>
            </div>
          </dl>
          <div className="flex items-center justify-between border-t border-border px-4 py-4">
            <span className="font-semibold text-foreground">Charged today</span>
            <span className="font-semibold text-foreground">$0.00</span>
          </div>
        </Card>
      )}
      {!priced && downloadButton}
      {showTestSend && outreachId !== null && (
        <SmsTestSendForm
          outreachId={outreachId}
          surface="confirmation"
          ready={Boolean(jobQuery.data?.projectId)}
        />
      )}
      {!priced && (
        <Button size="large" className="w-full" onClick={onDone}>
          Done
        </Button>
      )}
    </div>
  )
}

// Flow state is flat client state owned here (phase 1 shell convention):
// nothing persists until the pay step's draft-first create, and reopening
// starts fresh.
export const SmsFlow = ({
  open,
  onClose,
  onScheduled,
  tcrCompliance,
  surface = WIN_SMS_SURFACE,
  campaignPlanDueDate,
  tracker,
  initialEvent,
  source,
  launchSource,
  initialScript,
  initialPurpose,
  initialSendDate,
  proposedAudience,
  proposalLink,
  audienceSettled = false,
  reportBackForOutreachId,
  roundTwoSize,
  onProposalCreateFailed,
  preselectedListId,
  openProGate = false,
  preselectedRecommendedVariant,
  resumeDraft = null,
  duplicateOf = null,
  onDraftSaved,
  resumeStartsOnWizard = false,
  resumeCta,
  managedInvite,
}: SmsFlowProps) => {
  const managed = managedInvite !== undefined && surface.isServe
  const [managedError, setManagedError] = useState(false)
  const managedEdit = managed ? managedInvite?.edit : undefined
  const [managedEditError, setManagedEditError] = useState<
    'locked' | 'failed' | null
  >(null)
  const managedEditSave = useMutation({
    mutationFn: async (message: string) => {
      const { data } = await clientRequest(
        'PATCH /v1/outreach/serve/:id/civic-panel-invite',
        { id: String(managedEdit?.outreachId ?? ''), message },
      )
      return data
    },
  })
  const managedApprove = useMutation({
    mutationFn: async ({
      inviteMessage,
      firstSendDate,
    }: {
      inviteMessage: string
      firstSendDate: string
    }) => {
      const { data } = await clientRequest(
        'POST /v1/contacts/civic-panel/managed',
        {
          inviteMessage,
          consentVersion: MANAGED_CIVIC_PANEL_CONSENT_VERSION,
          firstSendDate,
        },
      )
      return data
    },
  })
  // What the official used on the managed invite, for its Submitted event.
  const managedUsedAiRef = useRef(false)
  const managedUsedDictationRef = useRef(false)
  // The day the first invites go out. Opens on the earliest the calendar
  // allows, so starting now is one tap.
  const [kickoffDate, setKickoffDate] = useState<Date | undefined>(undefined)
  const [campaign] = useCampaign()
  const [user] = useUser()
  const gate = useOutreachGate('sms')
  // Flag on, a free candidate reaches the review step and the Pro gate opens
  // over it as a dialog; flag off, the name step writes the draft and the
  // gate takes the step's place.
  const planPitch = useContextualPlanPitch()
  const { smsCutoffDate } = useSmsCompliance()
  const lockedAtOpen = useLockedAtOpen(open, gate)
  // gp-api reads the picked wall-clock window in the campaign state's zone
  // (Peerly `requested_timezone`), so the step captions that zone rather
  // than the browser's.
  const timeZone = resolveCampaignTimeZone(campaign?.details?.state)

  const [stepId, setStepId] = useState<StepId>('purpose')
  const [purpose, setPurpose] = useState<SmsFlowPurpose | null>(null)
  const eventDetails = useEventDetails({
    enabled: open && isEventInvite(purpose),
    isServe: surface.isServe,
    proposed: initialEvent,
  })
  const { reset: resetEventDetails } = eventDetails
  // The details the current body was written from: changing them on the way
  // back through the details step makes that body stale.
  const confirmedEventRef = useRef<string | null>(null)
  const [tone, setTone] = useState<SocialTone>('warm')
  // The whole message as sent. The greeting, disclaimer and opt-out line
  // live in it as editable text rather than around it as separate regions.
  const [message, setMessage] = useState('')
  // A Serve text from a priority card ends on the residents' calls to
  // action together: the reply instruction the assistant wrote, then the
  // opt-out directly under it. Only the managed invite asks people to join
  // the civic panel, and it composes its own lines.
  const optOutUnderLastLine =
    surface.isServe && !managed && proposalLink?.priorityId !== undefined
  // A report back's audience is one earlier send, which only its card can
  // name, so the picker never offers it.
  // The panel invite only goes out in the managed panel's waves.
  const purposes = surface.purposes.filter(
    ({ id }) =>
      id !== REPORT_BACK_PURPOSE && id !== BUILD_CITIZENS_PANEL_PURPOSE,
  )
  // Whether the words are the candidate's (typed, seeded or polished) rather
  // than an untouched fresh draft. Picks the one AI action: Regenerate, or
  // Improve with AI.
  const [ownWords, setOwnWords] = useState(false)
  // What the AI last wrote into the field, and what a carried-in message
  // opened it with. The send is compared against them, and the AI's draft is
  // stored beside it, so we can learn how people edit what the AI writes.
  const [aiDraft, setAiDraft] = useState<string | null>(null)
  // Which template the AI draft on screen used. A tone change keeps it, and
  // the send event reports it.
  const [aiDraftTemplate, setAiDraftTemplate] = useState<string | null>(null)
  const [seededMessage, setSeededMessage] = useState<string | null>(null)
  const usedImproveRef = useRef(false)
  // The AI draft from before the change Undo takes back, so an undone
  // Improve does not leave its rejected words as the draft.
  const undoAiDraftRef = useRef<string | null>(null)
  const undoTemplateRef = useRef<string | null>(null)
  // The candidate's words from just before the last AI change replaced
  // them. Typing clears it: going back would throw the typing away.
  const [undoText, setUndoText] = useState<string | null>(null)
  const [toneDrafts, setToneDrafts] = useState<
    Partial<Record<SocialTone, string>>
  >({})
  // The template each remembered tone draft used, restored with it.
  const toneTemplatesRef = useRef<Partial<Record<SocialTone, string | null>>>(
    {},
  )

  const [phoneListToken, setPhoneListToken] = useState<string | null>(null)
  // The build-status poll's handle — set from the same POST response as
  // `phoneListToken`, but the poll keys off this rather than the token
  // (gp-api resolves it before Peerly necessarily has anything to report).
  const [phoneListBuildId, setPhoneListBuildIdState] = useState<string | null>(
    null,
  )
  const [phoneListCreating, setPhoneListCreating] = useState(false)
  // Every reset bumps the generation, so a build or poll result that lands
  // after it (an opt-out added mid-build) is dropped rather than restoring a
  // list built without that person.
  const phoneListGenerationRef = useRef(0)
  const liveBuildIdRef = useRef<string | null>(null)
  const setPhoneListBuildId = (buildId: string | null) => {
    liveBuildIdRef.current = buildId
    if (buildId === null) {
      phoneListGenerationRef.current += 1
      setPhoneListCreating(false)
    }
    setPhoneListBuildIdState(buildId)
  }
  const [phoneListError, setPhoneListError] = useState(false)
  const [stopPolling, setStopPolling] = useState(false)
  // A priority text's follow-up, as the create settled it.
  const [followUp, setFollowUp] = useState<
    ServeSmsCreateResponse['followUp'] | null
  >(null)
  const [phoneList, setPhoneList] = useState<PhoneListStatusResponse | null>(
    null,
  )
  // A build the poll resolved to `failed` — a review-step-level state,
  // distinct from `phoneListError` (which blocks Continue a step earlier,
  // before a build even starts polling). Carries its own retry rather than
  // sharing `phoneListError`'s because by review time there's a phone list
  // build to re-request, not a list create to re-run.
  const [phoneListBuildFailed, setPhoneListBuildFailed] = useState(false)

  const [name, setName] = useState('')
  // What the auto-name last wrote, and the date it ended with. Cleared with
  // the name and date on open, so a reopened or resumed flow never rewrites
  // a name off a date picked in an earlier session.
  const lastAutoName = useRef('')
  const lastDatePart = useRef('')
  // The auto-name effect runs in the same commit as the open reset, on the
  // name from before it, and would write the default over a saved name.
  const nameSeededRef = useRef(false)
  const [nameEdited, setNameEdited] = useState(false)
  const [date, setDate] = useState<Date | undefined>(undefined)
  const [timeSlot, setTimeSlot] = useState('10')
  const [customTime, setCustomTime] = useState('10:00')

  const [image, setImage] = useState<File | null>(null)
  const [uploadedImage, setUploadedImage] = useState<File | null>(null)
  const [croppedImage, setCroppedImage] = useState<File | null>(null)
  const [cropBox, setCropBox] = useState<CropBox | null>(null)
  // Bumped by the open reset, which clears the image, so the profile photo
  // prefill below runs again for each fresh open.
  const [imageResetCount, setImageResetCount] = useState(0)
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null)
  const [imageError, setImageError] = useState<string | null>(null)
  // Presses of the message step's Continue while something was missing. The
  // step shows what is missing only after the first, and moves to it on each.
  const [composeContinueAttempts, setComposeContinueAttempts] = useState(0)

  const [draftOutreachId, setDraftOutreachId] = useState<number | null>(null)
  const [draftCreateError, setDraftCreateError] = useState(false)
  // The server's own reason when it refused the draft, so the review step can
  // say why instead of only "try again" (ENG-11413).
  const [draftCreateErrorMessage, setDraftCreateErrorMessage] = useState<
    string | null
  >(null)
  const isDraftCreatingRef = useRef(false)
  // Bumped whenever the current draft is discarded (Back off review): an
  // in-flight create started before the bump must not resurrect its id —
  // checkout would then charge for the pre-edit message and date.
  const draftGenerationRef = useRef(0)
  const [scheduled, setScheduled] = useState(false)
  const queryClient = useQueryClient()
  const outreachCredit = useOutreachCredit()
  // The balance as it stood before the send, kept so the success screen can
  // say what is left once the campaign refetch has already taken it down.
  const creditBeforeRef = useRef(outreachCredit.balanceCents)
  if (!scheduled) creditBeforeRef.current = outreachCredit.balanceCents
  const [paidSend, setPaidSend] = useState(false)
  const [heldSend, setHeldSend] = useState(false)

  const draftRequestRef = useRef(0)
  // The body of a seed carried in from outside the flow, held until it has
  // been checked for the sender's identification. Cleared by the check, or
  // by the first keystroke, so hand-typed text is never rewritten.
  const seedUncheckedRef = useRef<string | null>(null)

  // Every saved-draft and gate concern — the row, the resume switch, the
  // gate/explainer visibility, and the origin that says what finishing the
  // gate means — lives in the shared hook RobocallFlow uses too. Only the
  // payload and the step ids below are this channel's.
  const draftGate = useDraftGate({
    channel: 'sms',
    gate,
    open,
    resumeDraft,
    resumeCta,
    pitchAsDialog: planPitch.enabled,
    // Reopening a saved draft puts the pitch over its review summary.
    pitchOnResume: true,
    resumeStartsOnWizard,
    // A card's draft updates in place when it is saved again.
    savesInPlace: proposalLink !== undefined,
    createDraft: () => createDraftRow(),
    goToResumeStep: () => setStepId('schedule'),
    onDraftSaved: () => handleDraftSaved(),
    // A gated candidate's campaign is created by the draft save, not by the
    // pending_payment row the review step writes — which they never reach.
    onCampaignCreated: (draft) =>
      trackEvent(
        EVENTS.Dashboard.VoterContact.CampaignCreated,
        outreachEventProps({
          channel: 'text',
          isServe: surface.isServe,
          campaignName: name.trim(),
          recipientCount: audience.reachableCount ?? 0,
          outreachCampaignId: draft.id,
          ...(audience.selectedListId !== null
            ? { listId: audience.selectedListId }
            : {}),
          audienceSource: audience.audienceSource,
          sentToCivicPanel: audience.sentToCivicPanel,
          ...(tracker ? { tracker } : {}),
          ...(launchSource ? { launchSource } : {}),
          ...(purpose ? { purpose } : {}),
        }),
      ),
    onClose,
  })
  const { savedDraft, resumed, gateOpen, explainerOpen } = draftGate
  // While a gate screen is up the sheet header is the gate's (design:
  // renderSgModal's "Upgrade to Pro" overline and its own stepper), not the
  // flow's channel badge and step count.
  const [gateChrome, setGateChrome] = useState<GateChrome | null>(null)
  const showGateChrome = gateOpen && gateChrome !== null

  // Everything new here hangs off one of these two: with no requirement and
  // no resumed row the flow is byte-identical to the pre-gate one.
  //
  // A saved draft that still needs Pro is read the same way: the review
  // summary with the gate over it, since its schedule step is for a send the
  // candidate cannot make yet.
  const awaitingPro = resumed && planPitch.enabled && gate.requirement === 'pro'
  const buildMode = gate.requirement !== null && (!resumed || awaitingPro)
  useEffect(() => {
    if (open && awaitingPro && stepId === 'schedule') setStepId('review')
  }, [open, awaitingPro, stepId])

  // A Win candidate who can send, and every elected official, keeps their
  // text as they build it, the way an email draft is kept: saved on each step
  // from the message on and on Exit, so leaving loses nothing. A chat card's
  // text saves under the card's key, so the card opens it again. Build mode
  // saves through the gate instead, and the managed invite and a report back
  // are written from their card.
  const lastSavedImageRef = useRef<File | null>(null)
  // A reopened draft whose image never loaded is converted in place when
  // review opens: from then on the row is the send, and a PUT to it 409s.
  const [convertedInPlace, setConvertedInPlace] = useState(false)
  const autosavesDraft =
    !managed &&
    reportBackForOutreachId === undefined &&
    !buildMode &&
    !scheduled &&
    !convertedInPlace
  // The managed invite saves as it is written too, under its own slot: an
  // office has one, so the chat card and the hub open the same words. Once
  // set up, the panel holds the invite and gp-api clears the draft.
  const managedSaves = managed && !managedEdit && !managedApprove.isSuccess
  const autosave = useDraftAutosave({
    enabled: autosavesDraft || managedSaves,
    open,
    initialDraft: resumeDraft,
    create: () => createDraftRow(),
    update: (id) => updateDraftRow(id),
    // The invite is no outreach of the official's, so it reports none.
    onCreated: (draft) =>
      !managed &&
      trackEvent(
        EVENTS.Outreach.Draft.Saved,
        outreachEventProps({
          channel: 'text',
          isServe: surface.isServe,
          campaignName: draft.name ?? name.trim(),
          recipientCount: audience.reachableCount ?? 0,
          outreachCampaignId: draft.id,
          ...(audience.selectedListId !== null
            ? { listId: audience.selectedListId }
            : {}),
          audienceSource: audience.audienceSource,
          sentToCivicPanel: audience.sentToCivicPanel,
          ...(tracker ? { tracker } : {}),
          ...(launchSource ? { launchSource } : {}),
          ...(purpose ? { purpose } : {}),
        }),
      ),
  })
  useEffect(() => {
    if (!open) return
    lastSavedImageRef.current = null
    setConvertedInPlace(false)
  }, [open])
  // A reopened draft's image lives on the server. Loading it as a file lets
  // the candidate step back and edit the message, and lets the send be its
  // own row like any other; it is the saved image, so saves skip it.
  const resumeImageUrl = resumed ? (savedDraft?.imageUrl ?? null) : null
  const [resumeImage, setResumeImage] = useState<File | null>(null)
  // Review waits for the load: deciding before it lands would convert the
  // draft in place, which hides it if the candidate leaves checkout.
  const [resumeImageLoading, setResumeImageLoading] = useState(false)
  useEffect(() => {
    if (!open || !resumeImageUrl) return
    let cancelled = false
    setResumeImageLoading(true)
    void profilePhotoFile(resumeImageUrl).then((file) => {
      if (cancelled) return
      setResumeImageLoading(false)
      if (!file) return
      lastSavedImageRef.current = file
      setResumeImage(file)
      setImage((current) => current ?? file)
    })
    return () => {
      cancelled = true
      setResumeImageLoading(false)
    }
  }, [open, resumeImageUrl])
  // A copy carries its original's image as a new upload: the original keeps
  // its own, and the copy's draft saves this one like any picked image.
  const duplicateImageUrl = duplicateOf?.imageUrl ?? null
  useEffect(() => {
    if (!open || !duplicateImageUrl) return
    let cancelled = false
    void profilePhotoFile(duplicateImageUrl).then((file) => {
      if (cancelled || !file) return
      setImage((current) => current ?? file)
      setUploadedImage((current) => current ?? file)
    })
    return () => {
      cancelled = true
    }
  }, [open, duplicateImageUrl])
  // Leaving compose (or its preview) saves the message again.
  // Null between opens, so a reopened draft's landing step is never read as
  // a step the candidate just left.
  const previousStepRef = useRef<StepId | null>(null)
  // The send day goes on the draft only once the schedule step has been
  // seen: the calendar's default is not a day anyone picked, and a draft with
  // no day reopens on the step before it.
  const scheduleReachedRef = useRef(false)
  const { save: saveAutosave } = autosave
  useEffect(() => {
    if (!open) {
      previousStepRef.current = null
      scheduleReachedRef.current = false
      return
    }
    const previous = previousStepRef.current
    previousStepRef.current = stepId
    if (previous === null) {
      scheduleReachedRef.current = Boolean(resumeDraft?.plannedSendAt)
    }
    if (stepId === 'schedule' || stepId === 'review') {
      scheduleReachedRef.current = true
    }
    if (previous === null || previous === stepId) return
    if (managedSaves) {
      if (previous === 'compose') void saveAutosave()
      return
    }
    if (!autosavesDraft) return
    const leftMessage =
      (previous === 'compose' || previous === 'preview') &&
      (stepId === 'preview' || stepId === 'schedule')
    if (leftMessage) void saveAutosave()
  }, [open, stepId, autosavesDraft, managedSaves, saveAutosave, resumeDraft])

  const { enabled: previewFlagOn } = useWinSmsPreviewEditFlag(
    surface === WIN_SMS_SURFACE,
  )
  const { enabled: autoApproveOn } = useWinSmsAutoApproveFlag(
    surface === WIN_SMS_SURFACE,
  )
  const { enabled: autoReviewOn } = useWinSmsAutoReviewFlag(
    surface === WIN_SMS_SURFACE,
  )
  // Auto-approval only happens to a text that was reviewed.
  const leadTimeHours = smsLeadTimeHours(
    surface === WIN_SMS_SURFACE && autoApproveOn && autoReviewOn,
  )
  // Read by the open-time reset, which must not rerun when the flag resolves
  // and wipe what the candidate has typed.
  const leadTimeHoursRef = useRef(leadTimeHours)
  leadTimeHoursRef.current = leadTimeHours
  const showPreviewStep =
    surface === WIN_SMS_SURFACE && previewFlagOn && !managed
  const cropSource = uploadedImage ?? image
  // A reopened draft's image was cropped when it was saved; cropping it again
  // would cut it down on every edit.
  const showCropper =
    showPreviewStep &&
    cropSource !== null &&
    cropSource !== resumeImage &&
    cropSource.type !== 'image/gif'
  const baseStepOrder = withPreviewStep(
    !buildMode
      ? STEP_ORDER
      : gate.requirement === 'pro' && !planPitch.enabled
        ? PRO_BUILD_STEP_ORDER
        : VERIFY_BUILD_STEP_ORDER,
    showPreviewStep,
  )
  // A seeded message opens past the purpose picker on `custom`: the words
  // are already chosen, so asking what the candidate wants to do and then
  // drafting over them would throw the seed away. A carried-in
  // recommendation opens past it too, on the purpose its intent maps onto:
  // the candidate answered that question by picking the card.
  const carriedPurpose =
    initialPurpose ??
    (preselectedRecommendedVariant
      ? purposeForRecommendedVariant(preselectedRecommendedVariant)
      : null)
  const landing = outreachLandingStep({
    purposeSettled: carriedPurpose !== null,
    audienceSettled: audienceSettled && preselectedListId !== undefined,
    messageSettled: Boolean(initialScript),
  })
  const opensOnMessage = landing === 'message' && !resumeDraft
  const stepOrder: StepId[] = managed
    ? managedEdit
      ? ['compose']
      : ['compose', 'schedule']
    : isEventInvite(purpose)
      ? baseStepOrder.flatMap((id) =>
          id === 'purpose' ? ['purpose', 'details'] : [id],
        )
      : baseStepOrder

  // Reference equality against the Win singleton, not a purpose check:
  // recommended lists are Win-only (the endpoint 400s an eo- org outright),
  // and Serve's purpose vocabulary reuses three of the same slugs
  // (introduce_myself, event_invite, custom) for an unrelated, non-electoral
  // meaning, so the purpose string alone can't tell the two apart. Same
  // guard as PhoneBankingFlow.
  const isWinSms = surface === WIN_SMS_SURFACE
  const recommendedListIntent =
    isWinSms && purpose ? intentForOutreachPurpose(purpose as SmsPurpose) : null

  // A resumed row already names its audience; the picker selects it the same
  // way a deep link's does, which is also what gives the resume its reach
  // count and its Peerly phone list.
  const resumedListId = resumed
    ? (savedDraft?.voterFileFilterId ?? undefined)
    : (duplicateOf?.voterFileFilterId ?? undefined)

  const audience = useOutreachAudience({
    open,
    active: stepId === 'audience',
    reachabilityKey: 'sms',
    countOverlay: SMS_COUNT_OVERLAY,
    recommendedListIntent,
    preselectedListId: resumedListId ?? preselectedListId,
    preselectedRecommendedVariant,
    ...(proposedAudience && !resumeDraft && { proposedAudience }),
  })
  const { reset: resetAudience } = audience
  const selectedList = audience.selectedList
  // A Pro candidate's text shows who it will actually reach: one per cell
  // number, opt-outs scrubbed, the way the phone list is built. Opened from
  // here, the opt-out list sits over this step.
  const optOutListOffered = isWinSms && !managed && Boolean(campaign?.isPro)
  const [optOutListOpen, setOptOutListOpen] = useState(false)
  const optOutListRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (optOutListOpen) optOutListRef.current?.focus()
  }, [optOutListOpen])
  const textAudienceCounted =
    optOutListOffered &&
    audience.selectedListId !== null &&
    !audience.selectedRecommendation
  // The universe list has no criteria, so it is counted as the whole
  // district under one key, before and after its list is saved.
  const textAudienceCountOptions = (listId: number | null) => {
    const universe = listId === null || listId === audience.universeListId
    return {
      queryKey: [
        TEXT_OPT_OUTS_QUERY_KEY,
        'audience-count',
        universe ? 'universe' : listId,
      ],
      queryFn: () =>
        clientRequest(
          'POST /v1/p2p/phone-list/count',
          universe || listId === null ? {} : { voterFileFilterId: listId },
        ).then((res) => res.data.count),
    }
  }
  const textAudienceCountQuery = useQuery({
    ...textAudienceCountOptions(audience.selectedListId),
    enabled: textAudienceCounted,
  })
  // Every option on the step is counted up front, not only the selected
  // one, so an option shows the same number before and after it is picked.
  // A card not saved as a list yet has nothing to count and keeps its own.
  const textAudienceOptionIds: (number | null)[] =
    optOutListOffered && audience.mode === 'picker'
      ? [
          ...(audience.universeName !== null ? [audience.universeListId] : []),
          ...[
            ...audience.recommendations,
            ...(audience.preselectedRecommendation
              ? [audience.preselectedRecommendation]
              : []),
          ].flatMap((recommendation) =>
            recommendation.existingFilterId === null
              ? []
              : [recommendation.existingFilterId],
          ),
        ]
      : []
  const textAudienceOptionCounts = useQueries({
    queries: textAudienceOptionIds.map(textAudienceCountOptions),
  })
  const countedReach = (listId: number | null): CountedReach | undefined => {
    const index = textAudienceOptionIds.indexOf(listId)
    const query = index === -1 ? undefined : textAudienceOptionCounts[index]
    if (!query) return undefined
    if (query.isError) return { state: 'failed' }
    if (query.data === undefined) return { state: 'counting' }
    return { state: 'counted', count: query.data }
  }
  // A failed count never falls back to the per-person reach, nor to a count
  // from before the failure: either can disagree with what the send reaches.
  const textAudienceCountFailed =
    textAudienceCounted && textAudienceCountQuery.isError
  // The error adds a line, which pushes the opt-out list button under the
  // footer on a short window.
  const optOutListActionsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (textAudienceCountFailed) {
      optOutListActionsRef.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [textAudienceCountFailed])
  const reachableCount = textAudienceCounted
    ? textAudienceCountQuery.isError
      ? null
      : (textAudienceCountQuery.data ?? null)
    : audience.reachableCount
  // A draft save is a full replace, so a count still loading (or failed)
  // must not wipe the number the row already holds for the same list.
  const lastCountedRef = useRef<{ listId: number; count: number } | null>(null)
  useEffect(() => {
    if (!open) {
      lastCountedRef.current = null
      return
    }
    if (reachableCount !== null && audience.selectedListId !== null) {
      lastCountedRef.current = {
        listId: audience.selectedListId,
        count: reachableCount,
      }
    }
  }, [open, reachableCount, audience.selectedListId])
  const plannedRecipientCount = (listId: number): number | null => {
    if (reachableCount !== null) return reachableCount
    if (lastCountedRef.current?.listId === listId) {
      return lastCountedRef.current.count
    }
    return resumeDraft?.voterFileFilterId === listId
      ? (resumeDraft.plannedRecipientCount ?? null)
      : null
  }
  const reachableLoading =
    audience.reachableLoading ||
    (textAudienceCounted && textAudienceCountQuery.isLoading)
  const reachableOverCap =
    reachableCount !== null && reachableCount > SMS_MAX_RECIPIENTS
  const builderOverCap =
    audience.mode === 'filters' &&
    audience.builderCount !== undefined &&
    audience.builderCount > SMS_MAX_RECIPIENTS
  const composeMessage = (body: string, committee: string | null) =>
    surface.composeMessage(body, committee)

  // Win p2p SMS hold billing: the pay step can render on the pre-pay estimate
  // before the phone-list build is ready (gp-api runs the matching rollout
  // behind the managed Amplitude flag `win_sms_hold_billing`, evaluated
  // per-user at entry). Read with exposure tracking only on the Win surface —
  // SmsFlow is shared with Serve, which is not in this experiment.
  const { enabled: winSmsHoldEnabled } = useWinSmsHoldFlag(isWinSms)
  const holdBillingActive = isWinSms && winSmsHoldEnabled
  // Mirrors the review step's isFree: a send the free-texts offer fully covers
  // reads/takes the free path. Pay-before-ready is a paid flow only — a free
  // pre-build send places no hold and gp-api refuses it (it must wait for the
  // list), so a free send keeps the unchanged spinner-until-ready sequence.
  const isFreeSend =
    Boolean(campaign?.hasFreeTextsOffer) &&
    (phoneList?.leadsLoaded ?? reachableCount ?? 0) <= FREE_TEXTS_OFFER.COUNT
  // Per-campaign pricing's review: one title whether or not the send is free,
  // and the primary button in the shell footer next to Back. The review step
  // reports that button up, since only it knows free from paid. Serve, a
  // campaign on the free-texts offer and the build-mode summary keep theirs.
  const reviewInFooter =
    planPitch.enabled &&
    !surface.isServe &&
    !campaign?.hasFreeTextsOffer &&
    !buildMode
  const [reviewCta, setReviewCta] = useState<FlowShellCta | null>(null)
  // A list create succeeded enough to proceed. The sync path returns a token;
  // an async build (gp-api behind the `win_sms_hold_billing` flag) returns a
  // null token with only the buildId, which is NOT a failure — the checkout
  // then bills/links the hold off the buildId instead. Trust the SERVER's own
  // response here, never this client's `holdBillingActive` belief: gp-api and
  // the browser evaluate the SAME managed flag independently (one via
  // FeaturesService per-request, the other via the Amplitude JS SDK on its own
  // async schedule), so a null token can legitimately arrive before this
  // client's own flag read has resolved. A null token is self-describing proof
  // the server ran the async path regardless of why; gating acceptance on a
  // local flag belief that can lag or disagree would reject a perfectly good
  // response as a false "could not prepare this audience" error.
  const phoneListResultUsable = (
    result: PhoneListResult,
  ): result is { ok: true } & PhoneListResponse => result.ok && !!result.buildId

  // A build-ready list always has its numeric phoneListId; before that, only a
  // paid hold-billing send may pay (on the estimate), and only once the list
  // create returned its build handle and the build has not failed. buildId is
  // set from the same response as the token (both paths return it), so it
  // covers the sync token case and the async token-null case alike.
  const payBeforeReady =
    holdBillingActive &&
    !isFreeSend &&
    !phoneList?.phoneListId &&
    !!phoneListBuildId &&
    !phoneListBuildFailed

  const draftMutation = useMutation({
    mutationFn: (input: SmsFlowDraftInput) => surface.endpoints.draft(input),
  })
  const { reset: resetDraftMutation } = draftMutation

  useEffect(() => {
    if (!open) return
    draftRequestRef.current += 1
    // A resumed draft answered purpose, audience and compose when it was
    // built, so it opens on the one thing still missing.
    // An event invite still asks its details first, even with the audience
    // settled: the draft is written from them.
    setManagedError(false)
    if (managed) {
      draftRequestRef.current += 1
      setStepId('compose')
      // A saved invite reopens on its own words and the start day picked,
      // while that day can still be the first.
      // Saved as noon UTC on the picked day, so it reads back as that day in
      // any time zone.
      const plannedKickoff = resumeDraft?.plannedSendAt
        ? parseISO(
            formatInTimeZone(resumeDraft.plannedSendAt, 'UTC', 'yyyy-MM-dd'),
          )
        : null
      setKickoffDate(
        plannedKickoff && kickoffStillOpen(plannedKickoff)
          ? plannedKickoff
          : undefined,
      )
      setPurpose(BUILD_CITIZENS_PANEL_PURPOSE)
      setTone('warm')
      setMessage(resumeDraft?.script ?? initialScript ?? '')
      seedUncheckedRef.current = null
      setOwnWords(true)
      setUndoText(null)
      setToneDrafts({})
      toneTemplatesRef.current = {}
      setComposeContinueAttempts(0)
      resetDraftMutation()
      return
    }
    setStepId(
      resumeDraft
        ? resumeDraft.plannedSendAt || !showPreviewStep
          ? 'schedule'
          : 'preview'
        : duplicateOf
          ? 'audience'
          : landing === 'purpose'
            ? 'purpose'
            : !initialScript && isEventInvite(carriedPurpose)
              ? 'details'
              : landing === 'message'
                ? 'compose'
                : 'audience',
    )
    // A card that names its purpose as well as its words (a report back)
    // keeps that purpose, so the flow treats the send as the purpose's own.
    setPurpose(
      initialPurpose ??
        (initialScript || duplicateOf ? 'custom' : carriedPurpose),
    )
    resetEventDetails()
    confirmedEventRef.current = null
    setTone('warm')
    // A reopened draft's message is what the editor opens on, so stepping
    // back to it edits the saved words.
    // A card reopened on its saved draft also passes the card's words: the
    // saved script is what the official left, so it wins.
    const savedScript = resumeDraft?.script
    const cardSeed = initialScript
      ? surface.composeMessage(initialScript, null)
      : null
    const seededShown = loadMessage(
      savedScript
        ? savedScript.replace(/\r\n/g, '\n')
        : (cardSeed ?? (duplicateOf?.script ?? '').replace(/\r\n/g, '\n')),
    )
    setSeededMessage(savedScript ? cardSeed : cardSeed && seededShown)
    setAiDraft(null)
    setAiDraftTemplate(null)
    usedImproveRef.current = false
    seedUncheckedRef.current = savedScript ? null : initialScript || null
    setOwnWords(Boolean(initialScript || (resumeDraft ?? duplicateOf)?.script))
    setUndoText(null)
    setToneDrafts({})
    toneTemplatesRef.current = {}
    resetAudience()
    setPhoneListToken(null)
    setPhoneListBuildId(null)
    setPhoneListCreating(false)
    setPhoneListError(false)
    setStopPolling(false)
    setPhoneList(null)
    setPhoneListBuildFailed(false)
    const copiedName = duplicateOf ? duplicateName(duplicateOf.name) : null
    const seededName = resumeDraft?.name ?? copiedName ?? ''
    setName(seededName)
    setNameEdited(Boolean(seededName))
    nameSeededRef.current = Boolean(seededName)
    lastAutoName.current = ''
    lastDatePart.current = ''
    // A paid draft reopens on the day and time it was planned for.
    const planned = resumeDraft?.plannedSendAt ?? null
    const plannedTime = planned
      ? formatInTimeZone(planned, timeZone, 'HH:mm')
      : null
    const plannedSlot = TIME_OPTIONS.find((t) => t.time === plannedTime)
    setDate(
      seedSendDate(
        planned
          ? formatInTimeZone(planned, timeZone, 'yyyy-MM-dd')
          : initialSendDate,
        Date.now(),
        leadTimeHoursRef.current,
      ),
    )
    setTimeSlot(plannedTime ? (plannedSlot?.id ?? 'custom') : '10')
    setCustomTime(plannedTime ?? '10:00')
    setImage(null)
    setUploadedImage(null)
    setCroppedImage(null)
    setCropBox(null)
    setImageResetCount((count) => count + 1)
    setImageError(null)
    setComposeContinueAttempts(0)
    setDraftOutreachId(null)
    setFollowUp(null)
    setDraftCreateError(false)
    setScheduled(false)
    setPaidSend(false)
    setHeldSend(false)
    resetDraftMutation()
  }, [
    open,
    resetDraftMutation,
    resetAudience,
    resetEventDetails,
    initialScript,
    initialPurpose,
    initialSendDate,
    preselectedRecommendedVariant,
    resumeDraft,
    duplicateOf,
    surface,
    landing,
    carriedPurpose,
    managed,
    timeZone,
  ])

  // A fresh text starts with the sender's profile photo attached. Win reads
  // the campaign owner's, since a Campaign Manager composing is not the
  // candidate; Serve's sender is the session user. A resume keeps its saved
  // image, and a photo the candidate removed or replaced is never put back.
  const profilePhotoUrl = surface.isServe
    ? (user?.avatar ?? null)
    : (campaign?.ownerAvatar ?? null)
  const profilePhotoAppliedRef = useRef<number | null>(null)
  useEffect(() => {
    if (
      !open ||
      resumeDraft ||
      duplicateOf ||
      !profilePhotoUrl ||
      profilePhotoAppliedRef.current === imageResetCount
    ) {
      return
    }
    profilePhotoAppliedRef.current = imageResetCount
    let settled = false
    void profilePhotoFile(profilePhotoUrl).then((file) => {
      if (settled) return
      settled = true
      if (file) {
        setImage((current) => current ?? file)
        setUploadedImage((current) => current ?? file)
      }
    })
    return () => {
      if (!settled) profilePhotoAppliedRef.current = null
      settled = true
    }
  }, [open, resumeDraft, duplicateOf, profilePhotoUrl, imageResetCount])

  // Object URL lifecycle for the image preview.
  useEffect(() => {
    if (!image) {
      setImagePreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(image)
    setImagePreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [image])

  // The message identifies the CANDIDATE — the campaign owner, not whoever
  // is composing (a Campaign Manager's own name would fail the server-side
  // standards check at scheduling). Fall back to the session user only while
  // the campaign hasn't resolved; a loaded campaign whose owner has no name
  // (ownerName null) stays '', matching what the server grounds drafts in.
  const candidateFullName =
    campaign?.ownerName ??
    (campaign == null
      ? `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim()
      : '')
  // Serve's office comes from the org's position name, not from a campaign
  // row it does not have; the hook owns that derivation.
  const serveIntroFor = useServeSmsIdentification(candidateFullName)
  // Win's office prefers positionName (the org's elections-DB position,
  // already on campaigns/mine) over details.normalizedOffice, which is empty
  // for org-era onboardings and read "candidate for local office" — the same
  // chain gp-api's own draft grounding resolves (resolveOffice). `||`, not
  // `??`: resolvePositionContext can pass an empty customPositionName
  // through, and it must not mask a populated normalizedOffice.
  const introFor = (t: SocialTone) =>
    surface.isServe
      ? serveIntroFor(t)
      : identificationIntro(
          t,
          candidateFullName,
          campaign?.positionName || campaign?.details?.normalizedOffice || '',
        )
  const identificationNames = [
    candidateFullName,
    tcrCompliance?.candidateName,
  ].filter((name): name is string => !!name)
  // Every body the flow sets that the official did not type goes through
  // this, so the compose step never opens on a candidate_name failure.
  const identificationFor = (t: SocialTone) => ({
    intro: introFor(t),
    senderName: candidateFullName,
    candidateNames: identificationNames,
  })
  const withIdentification = (text: string, t: SocialTone): string =>
    ensureSmsIdentification(text, identificationFor(t))
  // The seed lands in the open effect, before the sender's name may be
  // known: Win waits on the campaign (a Campaign Manager's own session name
  // is not the candidate's), Serve on the user, and both on a name to check
  // against, since an empty list would wave the seed through unchecked.
  const identificationReady =
    (surface.isServe ? Boolean(user) : campaign != null) &&
    identificationNames.length > 0
  useEffect(() => {
    const seed = seedUncheckedRef.current
    if (!open || seed === null || !identificationReady) return
    seedUncheckedRef.current = null
    // Repaired as a body, then composed: the identification follows the
    // greeting. Composed without a committee; the footer effect below adds
    // the line the message should name.
    const repaired = surface.composeMessage(
      withIdentification(seed, 'warm'),
      null,
    )
    setSeededMessage(loadMessage(repaired))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per seed, when the name resolves
  }, [open, initialScript, identificationReady])
  // Paid-for-by is a campaign-finance disclaimer naming a candidate
  // committee, which a Serve org does not have. Nulled at the source rather
  // than only inside composeMessage so the submitted script, the preview
  // bubble and checkSmsStandards cannot disagree about whether there is a
  // committee.
  const committeeName = surface.isServe
    ? null
    : (tcrCompliance?.committeeName ?? null)
  // Until verification records the committee, the message names a
  // provisional one, so the "Paid for by" line is always there to see. It is
  // swapped for the real committee the moment one exists.
  const provisionalCommittee = surface.isServe
    ? null
    : provisionalCommitteeName(candidateFullName)
  const footerCommittee = committeeName ?? provisionalCommittee
  const upgradeFooter = (script: string) =>
    upgradeScriptFooter(script, footerCommittee)
  // A resumed row carries the script exactly as it was saved (intro, body and
  // system footer already joined), so it must not be composed a second time.
  // Only the system footer is upgraded: a draft saved before verification has
  // no paid-for-by line, and scheduling's server-side compliance check will
  // demand it against the committee that exists by resume time.
  const composedMessage = managed ? composeManagedInvite(message) : message
  const composedLength = composedMessage.length
  // Analytics only, so a draft over the limit is dropped rather than sent:
  // the create refuses one, and that would fail the send itself.
  const aiDraftToStore =
    !resumed && aiDraft !== null && aiDraft.length <= SMS_COMPOSED_MAX_LENGTH
      ? aiDraft
      : null
  // Every message the flow writes (a draft, a seed, an undo) names the
  // committee it should. A message the candidate edits is left as they wrote
  // it: a disclaimer they deleted is theirs to add back, not ours to restore
  // under them.
  const loadMessage = (next: string) => {
    const upgraded = upgradeFooter(next)
    const shown = optOutUnderLastLine
      ? withOptOutUnderLastLine(upgraded)
      : upgraded
    setMessage(shown)
    return shown
  }
  // The committee resolves after the flow opens, so a message composed
  // before it has the opt-out line alone. Same upgrade a resumed draft gets.
  useEffect(() => {
    setMessage((current) => upgradeFooter(current))
    setAiDraft((current) => (current === null ? null : upgradeFooter(current)))
    setSeededMessage((current) =>
      current === null ? null : upgradeFooter(current),
    )
    // upgradeFooter is rebuilt each render from footerCommittee.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [footerCommittee])
  // The message with nothing written between its required parts.
  const emptyMessage = composeMessage('', footerCommittee)
  const hasWrittenBody = managed
    ? message.trim() !== ''
    : message.replace(/\s+/g, '') !== '' &&
      message.replace(/\s+/g, '') !== emptyMessage.replace(/\s+/g, '')
  // The draft is first saved as soon as compose has a message and an image
  // (gp-api refuses a texting draft without one), so a candidate who leaves
  // from compose still has it. Once per open: a failed save is retried on
  // leaving compose.
  const composeSaveTriedRef = useRef(false)
  useEffect(() => {
    if (!open) {
      composeSaveTriedRef.current = false
      return
    }
    if (
      stepId !== 'compose' ||
      !autosavesDraft ||
      composeSaveTriedRef.current ||
      autosave.draftId !== null ||
      autosave.saving ||
      draftMutation.isPending ||
      !hasWrittenBody ||
      image === null ||
      !audience.selectedListId
    ) {
      return
    }
    composeSaveTriedRef.current = true
    void saveAutosave()
  }, [
    open,
    stepId,
    autosavesDraft,
    autosave.draftId,
    autosave.saving,
    draftMutation.isPending,
    hasWrittenBody,
    image,
    audience.selectedListId,
    saveAutosave,
  ])
  const rawStandards = checkSmsStandards(composedMessage, {
    candidateNames: identificationNames,
    committeeName,
  })
  // Win ignores nothing once a committee exists, so this is the raw verdict
  // there. Without one (build mode -- the campaign is not verified yet) the
  // line names a provisional committee the server would not accept, so the
  // rule is dropped here; the footer upgrade above swaps in the real
  // committee once verification records it, before anything can be sent.
  const ignoredStandardsRules: readonly SmsStandardsRule[] =
    !surface.isServe && committeeName === null
      ? [...surface.ignoredStandardsRules, 'paid_for_by']
      : surface.ignoredStandardsRules
  const standardsFailures = rawStandards.failures.filter(
    (rule) => !ignoredStandardsRules.includes(rule),
  )
  const standards = {
    passed: standardsFailures.length === 0,
    failures: standardsFailures,
  }
  // Win only: SmsFlow is shared with Serve, which has no automated review.
  const { enabled: autoReviewFlagOn } = useWinSmsAutoApproveFlag(isWinSms)
  const composeReview = useSmsComposeReview(
    isWinSms && !managed && autoReviewFlagOn,
    composedMessage,
  )
  const bracketsToFill = unfilledBrackets(message)
  // gp-api refuses a JOIN line on any Serve text but the managed invite, so
  // a pasted one is caught here, in the same words, before the create.
  const pastedJoinLine =
    surface.isServe && !managed && findCivicPanelJoinLine(message) !== null

  // Only fully verified campaigns can reach this flow (the 2026-08-28 full
  // gate), so the send floor is the hard lead-time window: 24 hours once
  // automated review approves texts, 48 while staff do.
  const earliestSend = useMemo(
    () => Date.now() + leadTimeHours * 60 * 60 * 1000,

    // each open, like the fresh-state reset
    [open, leadTimeHours],
  )

  // Serve has no slot to resolve: its step stamps the fixed 11am send hour
  // onto the day it hands back, so the picked date IS the scheduled moment.
  const fixedMorningSchedule = surface.scheduleMode === 'serveFixedMorning'

  // The picked wall-clock time is read in the campaign's zone, not the
  // browser's: gp-api hands Peerly that same zone, so a candidate scheduling
  // from another timezone still gets the hour they picked where their voters
  // are. Serve stamps its fixed hour onto the day itself (browser-local).
  const scheduledAt = useMemo(() => {
    if (!date) return null
    // A reopened draft's day comes back at midnight; Serve always sends at
    // its fixed hour.
    if (fixedMorningSchedule) return serveSmsScheduledAt(date)
    const slot = TIME_OPTIONS.find((t) => t.id === timeSlot)
    const timeStr = timeSlot === 'custom' ? customTime : slot?.time
    if (!timeStr || !/^\d{2}:\d{2}$/.test(timeStr)) return null
    return combineScheduledAt(date, timeStr, timeZone)
  }, [date, timeSlot, customTime, fixedMorningSchedule, timeZone])

  // Both windows are Peerly's, so both are Win-only. Serve's calendar
  // disables every date it will not accept (2 business days out, 30-day
  // ceiling, weekends), which leaves no invalid selection to explain.
  const violatesLeadTime =
    !fixedMorningSchedule && scheduledAt
      ? scheduledAt.getTime() < earliestSend
      : false
  // 8 PM cap, not the 9 PM compliance cutoff: the chosen time opens Peerly's
  // send window and the window always closes at 9 PM, so a later start
  // would leave a zero-width window (server clamps too).
  const scheduledHour =
    scheduledAt && Number(formatInTimeZone(scheduledAt, timeZone, 'HH'))
  const scheduledMinute =
    scheduledAt && Number(formatInTimeZone(scheduledAt, timeZone, 'mm'))
  const outsideWindow =
    !fixedMorningSchedule && scheduledHour !== null && scheduledMinute !== null
      ? scheduledHour < 9 ||
        scheduledHour > 20 ||
        (scheduledHour === 20 && scheduledMinute > 0)
      : false

  // Serve's entire send sequence: no Peerly phone list, one org-scoped
  // create, SERVE_TEXT at checkout. Mounted unconditionally (rules of
  // hooks) and inert on Win -- every callback below is reached only through
  // an `if (surface.isServe)` guard, and its create effect returns at its
  // own first line. See useServeSmsSend.ts for why the Win lines under each
  // guard are left exactly where they are.
  const serveSend = useServeSmsSend({
    isServe: surface.isServe,
    open,
    stepId,
    scheduled,
    name,
    composedMessage,
    aiDraft: aiDraftToStore,
    scheduledAt,
    image,
    draftOutreachId,
    audience,
    tracker,
    purpose,
    ...(proposalLink && { proposalLink }),
    ...(reportBackForOutreachId !== undefined &&
      !resumeDraft && { reportBackForOutreachId }),
    ...(roundTwoSize !== undefined && { roundTwoSize }),
    launchSource,
    sourceDraftOutreachId: autosave.draftId,
    holdForDraft: autosave.saving || resumeImageLoading,
    create: surface.endpoints.create,
    setStepId,
    setDraftOutreachId,
    setDraftCreateError,
    setRecipientCounts: setPhoneList,
    setFollowUp,
    isDraftCreatingRef,
    draftGenerationRef,
  })

  // Auto-name from list + date until the user edits the name. An edited
  // name that still ends with the date we added keeps following the picker,
  // so the name never names a different day than the one picked.
  useEffect(() => {
    // Purpose-independent on Win (the surface ignores the argument and
    // returns the same fallback), purpose-keyed on Serve.
    const listPart = selectedList?.name ?? surface.nameSuggestion(purpose ?? '')
    const datePart = date
      ? `, ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
      : ''
    if (nameSeededRef.current) {
      nameSeededRef.current = false
      lastDatePart.current = datePart
      return
    }
    const previousDatePart = lastDatePart.current
    lastDatePart.current = datePart
    if (nameEdited) {
      if (
        datePart !== previousDatePart &&
        previousDatePart !== '' &&
        name.endsWith(previousDatePart)
      ) {
        setName(`${name.slice(0, -previousDatePart.length)}${datePart}`)
      }
      return
    }
    const auto = `${listPart}${datePart}`
    if (name === '' || name === lastAutoName.current) {
      setName(auto)
      lastAutoName.current = auto
    }
  }, [selectedList, date, name, nameEdited, surface, purpose])

  // An Improve reply keeps the greeting and footer exactly as the system
  // wrote them, because gp-api masks them. One that does not (a gp-api from
  // before masking, mid-deploy) has them composed back around its body, so a
  // polish can never send without the disclaimer or opt-out.
  // Any civic panel line in the reply is dropped: no text the flow sends
  // carries one.
  const keepSystemRegions = (reply: string): string => {
    const [greeting = '', footer = ''] = surface
      .composeMessage('', footerCommittee)
      .split('\n\n')
    return restoreSmsSystemRegions(reply, {
      greeting,
      footer,
      token: mergeTagToken('first_name', surface.isServe ? 'serve' : 'peerly'),
    })
  }

  const requestDraft = (
    nextPurpose: SmsFlowPurpose | null,
    nextTone: SocialTone,
    priorMessage: string,
    priorOwnWords: boolean,
    currentDraft?: string,
    keepTemplate?: string,
  ) => {
    if (!nextPurpose) return
    if (nextPurpose === 'custom' && currentDraft === undefined) return
    // The polish endpoint takes a message within the limit. Every path to it
    // (the AI button, a tone pill, Try again) stops here when it is over, and
    // the over-limit note already says to shorten it.
    if (
      currentDraft !== undefined &&
      currentDraft.length > SMS_COMPOSED_MAX_LENGTH
    ) {
      return
    }
    const requestId = ++draftRequestRef.current
    const event = isEventInvite(nextPurpose) ? eventDetails.event : null
    draftMutation.mutate(
      {
        purpose: nextPurpose,
        tone: nextTone,
        ...(currentDraft === undefined ? {} : { currentDraft }),
        ...(event ? { event } : {}),
        ...(!surface.isServe && audience.selectedListId !== null
          ? { listId: audience.selectedListId }
          : {}),
        ...(keepTemplate ? { template: keepTemplate } : {}),
      },
      {
        onSuccess: ({ draft: generated, template }) => {
          if (requestId !== draftRequestRef.current) return
          setUndoText(priorOwnWords ? priorMessage : null)
          undoAiDraftRef.current = aiDraft
          undoTemplateRef.current = aiDraftTemplate
          // The model writes the body only, so a fresh draft is composed
          // around it here: greeting, the identification (the body's
          // editable first sentence, replacing any the model wrote),
          // disclaimer and opt-out. Improve sends the whole message and gets
          // the whole message back as is: gp-api locks the name, so a reply
          // cannot drop it, and repairing the identification here would put
          // an intro in front of the greeting.
          const full = managed
            ? managedInviteBody(generated)
            : currentDraft === undefined
              ? composeMessage(
                  openWithSmsIdentification(
                    generated,
                    identificationFor(nextTone),
                  ),
                  footerCommittee,
                )
              : keepSystemRegions(generated)
          setAiDraft(loadMessage(full))
          if (currentDraft === undefined) setAiDraftTemplate(template ?? null)
          if (currentDraft !== undefined) usedImproveRef.current = true
          setOwnWords(currentDraft !== undefined)
          // Only fresh drafts are remembered per tone: a polish is of the
          // candidate's words, which a tone switch must not swap away.
          if (currentDraft === undefined) {
            setToneDrafts((prev) => ({ ...prev, [nextTone]: full }))
            toneTemplatesRef.current[nextTone] = template ?? null
          }
        },
        // A first draft that fails leaves nothing to write into, so the
        // field gets the message's required parts and the candidate writes
        // between them, as on the custom purpose.
        onError: () => {
          if (requestId !== draftRequestRef.current) return
          if (priorMessage.trim().length > 0) return
          loadMessage(composeMessage('', footerCommittee))
        },
      },
    )
  }

  const handleSelectPurpose = (selected: SmsFlowPurpose) => {
    // Picking the purpose already chosen keeps the message: a duplicate or a
    // resumed draft opens on `custom` with its words, and Back then that
    // same card must not wipe them. Robocall's handler does the same.
    if (selected === purpose && message.trim()) {
      setStepId(isEventInvite(selected) ? 'details' : 'audience')
      return
    }
    setPurpose(selected)
    setTone('warm')
    setUndoText(null)
    // A custom message starts as its required parts, written between.
    const start =
      selected === 'custom' ? composeMessage('', footerCommittee) : ''
    loadMessage(start)
    setAiDraft(null)
    setAiDraftTemplate(null)
    setSeededMessage(null)
    usedImproveRef.current = false
    setOwnWords(selected === 'custom')
    setToneDrafts({})
    toneTemplatesRef.current = {}
    resetDraftMutation()
    confirmedEventRef.current = null
    setStepId(isEventInvite(selected) ? 'details' : 'audience')
  }

  const handleEventDetailsContinue = () => {
    const confirmed = JSON.stringify(eventDetails.event)
    if (confirmedEventRef.current !== confirmed) {
      confirmedEventRef.current = confirmed
      draftRequestRef.current += 1
      setMessage('')
      setAiDraft(null)
      setAiDraftTemplate(null)
      usedImproveRef.current = false
      setOwnWords(false)
      setToneDrafts({})
      toneTemplatesRef.current = {}
      setUndoText(null)
      resetDraftMutation()
    }
    setStepId('audience')
  }

  const handleToneChange = (nextTone: SocialTone) => {
    if (nextTone === tone) return
    // The candidate's own words are polished in the new tone, never
    // replaced by a fresh draft in it.
    if (ownWords) {
      setTone(nextTone)
      if (hasWrittenBody) {
        requestDraft(purpose, nextTone, message, ownWords, message)
      }
      return
    }
    if (!purpose || purpose === 'custom') {
      setTone(nextTone)
      return
    }
    // A blank message (first generation still in flight) must neither be
    // cached for the outgoing tone nor treated as a memory hit for the
    // incoming one — restoring '' would blank the editor and skip the fetch.
    const remembered = toneDrafts[nextTone]
    if (message.trim().length > 0) {
      setToneDrafts((prev) => ({ ...prev, [tone]: message }))
    }
    setTone(nextTone)
    if (remembered !== undefined && remembered.trim().length > 0) {
      draftRequestRef.current += 1
      resetDraftMutation()
      // Not re-checked: a generated entry was identified when it arrived,
      // and any other entry is the candidate's own typing.
      setAiDraft(loadMessage(remembered))
      setAiDraftTemplate(toneTemplatesRef.current[nextTone] ?? null)
      // Undo belonged to the words just swapped out, not to this draft.
      setUndoText(null)
      return
    }
    requestDraft(
      purpose,
      nextTone,
      message,
      ownWords,
      undefined,
      aiDraftTemplate ?? undefined,
    )
  }

  const handleMessageChange = (value: string) => {
    seedUncheckedRef.current = null
    setMessage(value)
    setOwnWords(true)
    setUndoText(null)
    // An edit wins over a reply still in flight, which would otherwise land
    // on top of it. Dropping the call also clears a failed one's error.
    draftRequestRef.current += 1
    if (draftMutation.isPending || draftMutation.isError) resetDraftMutation()
  }

  const aiAction = ownWords ? 'improve' : 'regenerate'
  const handleAiAction = () => {
    if (managed) managedUsedAiRef.current = true
    if (aiAction === 'regenerate') {
      requestDraft(purpose, tone, message, ownWords)
      return
    }
    if (!hasWrittenBody) return
    // The invite's locked lines go along, so the rewrite reads them, and
    // come off again with the reply.
    requestDraft(
      purpose,
      tone,
      message,
      ownWords,
      managed ? composedMessage : message,
    )
  }

  const handleManagedContinue = () => {
    const ready =
      hasWrittenBody &&
      standards.passed &&
      bracketsToFill.length === 0 &&
      composedLength <= SMS_COMPOSED_MAX_LENGTH
    if (!ready) {
      setComposeContinueAttempts((n) => n + 1)
      return
    }
    if (!kickoffDate || !kickoffStillOpen(kickoffDate)) {
      setKickoffDate(earliestKickoff())
    }
    setStepId('schedule')
  }

  const handleManagedEditSave = () => {
    const ready =
      hasWrittenBody &&
      standards.passed &&
      bracketsToFill.length === 0 &&
      composedLength <= SMS_COMPOSED_MAX_LENGTH
    if (!ready) {
      setComposeContinueAttempts((n) => n + 1)
      return
    }
    setManagedEditError(null)
    managedEditSave.mutate(composedMessage, {
      onSuccess: () => managedEdit?.onSaved(),
      onError: (error) =>
        setManagedEditError(
          error instanceof FetchError && error.status === 409
            ? 'locked'
            : 'failed',
        ),
    })
  }

  const handleManagedSetUp = () => {
    if (!kickoffDate) return
    // A flow left open past midnight can hold a day that is now today, which
    // gp-api refuses: move it to the earliest day rather than send it.
    if (!kickoffStillOpen(kickoffDate)) {
      setKickoffDate(earliestKickoff())
      return
    }
    setManagedError(false)
    trackEvent(EVENTS.Contacts.CivicPanelInviteSubmitted, {
      edited: message !== (initialScript ?? ''),
      usedImproveWithAi: managedUsedAiRef.current,
      usedDictation: managedUsedDictationRef.current,
      inviteSegments: Math.max(1, Math.ceil(composedLength / 160)),
      firstSendDate: format(kickoffDate, 'yyyy-MM-dd'),
      startDaysOut: differenceInCalendarDays(kickoffDate, new Date()),
    })
    managedApprove.mutate(
      {
        inviteMessage: composedMessage,
        firstSendDate: format(kickoffDate, 'yyyy-MM-dd'),
      },
      {
        onSuccess: () => managedInvite?.onSetUp(),
        onError: () => setManagedError(true),
      },
    )
  }

  // A required line the official deleted, put back where the flow writes it.
  const handleAddRequiredBack = (rule: SmsRequiredPart) => {
    const [greeting = ''] = surface.composeMessage('', null).split('\n\n')
    const next =
      rule === 'opt_out_line'
        ? optOutUnderLastLine
          ? withOptOutUnderLastLine(addOptOutBack(message))
          : addOptOutBack(message)
        : rule === 'first_name_token'
          ? addGreetingBack(message, greeting)
          : rule === 'candidate_name'
            ? addIdentificationBack(message, {
                greeting,
                intro: introFor(tone),
              })
            : rule === 'paid_for_by' && footerCommittee
              ? addPaidForByBack(message, footerCommittee)
              : message
    if (next === message) return
    handleMessageChange(next)
  }

  const handleUndo = () => {
    if (undoText === null) return
    draftRequestRef.current += 1
    resetDraftMutation()
    loadMessage(undoText)
    setAiDraft(undoAiDraftRef.current)
    setAiDraftTemplate(undoTemplateRef.current)
    setUndoText(null)
    setOwnWords(true)
  }

  // Name-step continue: create the list through the shared audience hook
  // (same endpoint the CRM wizard uses; the hook selects it and refreshes
  // both list caches), derive its phone list, and land on the compose step —
  // the prototype's build-and-keep-going path.
  const handleCreateListContinue = async () => {
    if (surface.isServe) return serveSend.createListContinue()
    if (audience.builderName.trim().length === 0 || audience.createListPending)
      return
    setPhoneListError(false)
    try {
      const created = await audience.createList()
      if (buildMode) {
        setStepId('compose')
        return
      }
      setPhoneListToken(null)
      setPhoneListBuildId(null)
      setPhoneList(null)
      setStopPolling(false)
      setPhoneListBuildFailed(false)
      setPhoneListCreating(true)
      const generation = ++phoneListGenerationRef.current
      const result = await createP2pPhoneList(created, created.id)
      if (generation !== phoneListGenerationRef.current) return
      setPhoneListCreating(false)
      if (!phoneListResultUsable(result)) {
        setPhoneListError(true)
        return
      }
      setPhoneListToken(result.token)
      setPhoneListBuildId(result.buildId)
      setStepId('compose')
    } catch {
      setPhoneListCreating(false)
      // audience.createListError renders the inline message below.
    }
  }

  // Recommendation flow: create the saved filter, derive its phone list,
  // and advance to compose in one atomic gesture. Reached from the naming
  // drawer (a tapped card, the candidate's own name) and from the shell's
  // Continue over a selected card (the recommendation's own title). Only
  // the create may throw. Past it the list exists under that name and is
  // selected, so a phone-list failure is the audience step's error (same as
  // handleAudienceContinue) — thrown further it read as "couldn't save this
  // list" and every retry POSTed a duplicate.
  const continueWithRecommendation = async (
    recommendation: RecommendedList,
    name: string,
  ) => {
    if (surface.isServe)
      return serveSend.continueWithRecommendation(recommendation, name)
    const created = await audience.createRecommendedList(recommendation, name)
    if (buildMode) {
      setStepId('compose')
      return
    }
    // Same reset as onSelect: a token left over from a previously picked
    // list would let a retry skip straight to compose with the wrong
    // audience.
    setPhoneListToken(null)
    setPhoneListBuildId(null)
    setPhoneList(null)
    setStopPolling(false)
    setPhoneListError(false)
    setPhoneListBuildFailed(false)
    setPhoneListCreating(true)
    const generation = ++phoneListGenerationRef.current
    const result = await createP2pPhoneList(created, created.id)
    if (generation !== phoneListGenerationRef.current) return
    setPhoneListCreating(false)
    if (!phoneListResultUsable(result)) {
      setPhoneListError(true)
      return
    }
    setPhoneListToken(result.token)
    setPhoneListBuildId(result.buildId)
    setStepId('compose')
  }

  const handleSelectedRecommendationContinue = async () => {
    if (!audience.selectedRecommendation) return
    try {
      await continueWithRecommendation(
        audience.selectedRecommendation,
        audience.selectedRecommendation.copy.title,
      )
    } catch {
      // audience.createRecommendedListError renders under the cards.
    }
  }

  // Audience advance: derive the Peerly phone list from the saved filter.
  // The status poll runs across the later steps; the pay step waits on it.
  const handleAudienceContinue = async () => {
    if (surface.isServe) return serveSend.audienceContinue()
    if (!selectedList) return
    // A draft is never submitted to Peerly, so build mode skips the phone
    // list entirely; the resume creates it once the send is real.
    if (buildMode) {
      setStepId('compose')
      return
    }
    if (phoneListToken) {
      setStepId('compose')
      return
    }
    setPhoneList(null)
    setStopPolling(false)
    setPhoneListCreating(true)
    setPhoneListError(false)
    setPhoneListBuildFailed(false)
    const generation = ++phoneListGenerationRef.current
    const result = await createP2pPhoneList(selectedList, selectedList.id)
    if (generation !== phoneListGenerationRef.current) return
    setPhoneListCreating(false)
    if (!phoneListResultUsable(result)) {
      setPhoneListError(true)
      return
    }
    setPhoneListToken(result.token)
    setPhoneListBuildId(result.buildId)
    setStepId('compose')
  }

  // A flow that lands on the message opens past the audience step, so on Win
  // it derives the phone list there the way that step's Continue would have,
  // once per open. A failure goes back to the audience step, where the error
  // and its retry live.
  const cardPhoneListStartedRef = useRef(false)
  useEffect(() => {
    if (!open) {
      cardPhoneListStartedRef.current = false
      return
    }
    if (!opensOnMessage || surface.isServe || buildMode) return
    if (cardPhoneListStartedRef.current || !selectedList) return
    if (selectedList.id !== preselectedListId) return
    cardPhoneListStartedRef.current = true
    void (async () => {
      setPhoneListCreating(true)
      setPhoneListError(false)
      setPhoneListBuildFailed(false)
      const generation = ++phoneListGenerationRef.current
      const result = await createP2pPhoneList(selectedList, selectedList.id)
      if (generation !== phoneListGenerationRef.current) return
      setPhoneListCreating(false)
      if (!phoneListResultUsable(result)) {
        setPhoneListError(true)
        setStepId('audience')
        return
      }
      setPhoneListToken(result.token)
      setPhoneListBuildId(result.buildId)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open, when the card's list resolves
  }, [open, opensOnMessage, buildMode, selectedList, preselectedListId])

  // A resumed row's image lives on the server, so there is no local File to
  // build an object URL from.
  const previewUrl =
    imagePreviewUrl ?? (resumed ? (savedDraft?.imageUrl ?? null) : null)

  const handleDraftSaved = async () => {
    await (onDraftSaved ?? onScheduled)()
  }

  // Build mode's one write, assembled here because only this flow knows the
  // multipart payload and what has to be in hand before there is anything to
  // save. The 201/409 branching is the shared hook's.
  const createDraftRow = async () => {
    if (managed) {
      if (!hasWrittenBody) return null
      return createOutreachDraft(managedInviteDraftFields())
    }
    if (!audience.selectedListId || !image) return null
    return createOutreachDraft(
      {
        ...draftFields(audience.selectedListId),
        // A chat card's draft has its own slot under the card's key, so it
        // never meets the draft the hub saved (a 409 that resumed it, and
        // the card's draft with it), and saving again updates it. An
        // official's keeps the card's priority, follow-up and purpose too,
        // so it reopens as the card's text from the history.
        ...(proposalLink ? { proposalKey: proposalLink.proposalKey } : {}),
        ...(proposalLink && surface.isServe
          ? {
              draftState: {
                channel: 'text' as const,
                ...(proposalLink.priorityId !== undefined && {
                  priorityId: proposalLink.priorityId,
                }),
                ...(proposalLink.stepId !== undefined && {
                  stepId: proposalLink.stepId,
                }),
                ...(proposalLink.side !== undefined && {
                  side: proposalLink.side,
                }),
                ...(roundTwoSize !== undefined && { roundTwoSize }),
                ...(ServeSmsPurposeSchema.safeParse(initialPurpose).success && {
                  purpose: ServeSmsPurposeSchema.parse(initialPurpose),
                }),
              },
            }
          : {}),
      },
      image,
    ).then((result) => {
      if (result.draft) lastSavedImageRef.current = image
      return result
    })
  }

  // What every save of this text writes, a full replace on an update. The
  // name falls back to the list's until the schedule step names the send.
  // The planned count is the number the audience step showed, so the draft
  // in the history never shows a second number for the same audience.
  const draftFields = (voterFileFilterId: number) => {
    const plannedCount = plannedRecipientCount(voterFileFilterId)
    return {
      outreachType: surface.isServe ? ('text' as const) : ('p2p' as const),
      name: name.trim() || selectedList?.name || 'Text campaign',
      voterFileFilterId,
      script: composedMessage,
      ...(plannedCount !== null ? { plannedRecipientCount: plannedCount } : {}),
      ...(tracker && !surface.isServe
        ? { trackerTaskId: tracker.trackerTaskId }
        : {}),
      ...(scheduledAt && scheduleReachedRef.current
        ? { plannedSendAt: scheduledAt }
        : {}),
    }
  }

  // The invite's words are the body the official edits; the locked lines are
  // added again when it opens. No list, count or image: GoodParty picks who
  // gets it.
  const managedInviteDraftFields = () => ({
    outreachType: 'text' as const,
    name: MANAGED_PANEL_COPY.flow.header,
    script: message,
    ...(kickoffDate
      ? {
          plannedSendAt: new Date(
            `${format(kickoffDate, 'yyyy-MM-dd')}T12:00:00Z`,
          ),
        }
      : {}),
    draftState: { channel: 'managed_invite' as const },
  })

  // A paid candidate's saves after the first. The image goes only when it
  // changed since the last save; without one the draft keeps its own.
  const updateDraftRow = async (id: number) => {
    if (managed) {
      if (!hasWrittenBody) return null
      return (
        (await updateOutreachDraft(id, managedInviteDraftFields())) !== null
      )
    }
    if (!audience.selectedListId) return null
    const changedImage =
      image !== null && image !== lastSavedImageRef.current ? image : null
    const saved = await updateOutreachDraft(
      id,
      draftFields(audience.selectedListId),
      changedImage,
    )
    if (saved && changedImage) lastSavedImageRef.current = changedImage
    return saved !== null
  }

  // Resume's schedule advance: the audience and the message were settled
  // when the draft was built, so this is where the Peerly phone list the
  // purchase needs finally gets derived.
  const handleResumeScheduleContinue = async () => {
    // The CTA is disabled without a date, but review is a checkout step:
    // nothing reaches it on a resumed row until the date exists.
    if (scheduledAt === null) return
    if (phoneListToken) {
      setStepId('review')
      return
    }
    if (!selectedList || phoneListCreating) return
    setPhoneList(null)
    setStopPolling(false)
    setPhoneListCreating(true)
    setPhoneListError(false)
    setPhoneListBuildFailed(false)
    const generation = ++phoneListGenerationRef.current
    const result = await createP2pPhoneList(selectedList, selectedList.id)
    if (generation !== phoneListGenerationRef.current) return
    setPhoneListCreating(false)
    if (!phoneListResultUsable(result)) {
      setPhoneListError(true)
      return
    }
    setPhoneListToken(result.token)
    setPhoneListBuildId(result.buildId)
    setStepId('review')
  }

  // Review-step retry: a build the poll resolved to `failed` has nothing
  // left to poll (the row stays `failed`), so this re-requests a fresh one
  // from the same selected list rather than re-polling the dead buildId.
  const handleRetryPhoneListBuild = async () => {
    if (!selectedList || phoneListCreating) return
    setPhoneListBuildFailed(false)
    setPhoneListToken(null)
    setPhoneListBuildId(null)
    setPhoneList(null)
    setStopPolling(false)
    setPhoneListCreating(true)
    const generation = ++phoneListGenerationRef.current
    const result = await createP2pPhoneList(selectedList, selectedList.id)
    if (generation !== phoneListGenerationRef.current) return
    setPhoneListCreating(false)
    if (!phoneListResultUsable(result)) {
      setPhoneListBuildFailed(true)
      return
    }
    setPhoneListToken(result.token)
    setPhoneListBuildId(result.buildId)
  }

  // First compose entry generates the initial draft (custom writes its own).
  useEffect(() => {
    if (stepId !== 'compose' || !open) return
    if (purpose === 'custom' || message.trim() || draftMutation.isPending)
      return
    requestDraft(purpose, tone, '', false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepId, open])

  // Draft-first purchase: entering review persists the campaign as a
  // pending_payment draft once the phone list is ready — the draft id gates
  // the checkout session (legacy TaskFlow sequence, relocated).
  useEffect(() => {
    if (surface.isServe) return
    if (stepId !== 'review' || !open || scheduled) return
    // Build mode has nothing to charge for yet — the summary's own CTA
    // writes the draft instead.
    if (buildMode) return
    if (draftOutreachId || isDraftCreatingRef.current) return
    // The draft's last save lands before the send is written from it.
    if (autosave.saving || resumeImageLoading) return
    // A dateless resumed row must never reach the create: `scheduledAt`
    // covers it, and is load-bearing rather than defensive.
    if (!campaign?.id || !scheduledAt) return
    // The list must be built before the draft — UNLESS a paid hold-billing send
    // is paying before the build is ready (payBeforeReady), where the draft is
    // created with no numeric phoneListId and gp-api's build-ready finalize edge
    // stamps it and submits the send once the list exists.
    if (!phoneList?.phoneListId && !payBeforeReady) return
    isDraftCreatingRef.current = true
    setDraftCreateError(false)
    setDraftCreateErrorMessage(null)
    const generation = draftGenerationRef.current
    // Pre-build (pay-before-ready): the count is the pre-pay estimate, a ceiling
    // gp-api's capture bills down to the actual leads_loaded. Once ready it is
    // the real leads_loaded (unchanged).
    const count = phoneList?.leadsLoaded ?? reachableCount ?? 0
    const discount = campaign?.hasFreeTextsOffer
      ? Math.min(count, FREE_TEXTS_OFFER.COUNT)
      : 0
    // A draft reopened from history is converted in place, so its saved
    // image stands. A paid candidate's draft saved as they went is not: the
    // send is its own row naming the draft, which gp-api deletes once the
    // send is paid for, so leaving at checkout loses nothing.
    // Only a saved image that could not load falls back to converting in
    // place; a removed or replaced one sends as a row of its own.
    const convertsDraftId =
      resumed &&
      savedDraft &&
      !(
        autosavesDraft &&
        (image !== null || resumeImage !== null || !resumeImageUrl)
      )
        ? savedDraft.id
        : null
    const sourceDraftId = convertsDraftId === null ? autosave.draftId : null
    // Never beside draftOutreachId: the server takes a card's key on a fresh
    // draft only, since a saved one was built without it. A card's saved
    // draft holds the key itself and hands it to this send once it is paid.
    const sendsProposalKey =
      proposalLink !== undefined &&
      !(resumed && savedDraft) &&
      sourceDraftId === null
    ;(async () => {
      try {
        const outreach = await createOutreach(
          {
            campaignId: campaign.id,
            outreachType: OUTREACH_TYPES.p2p,
            name: name.trim(),
            message: composedMessage,
            script: composedMessage,
            ...(aiDraftToStore ? { aiDraft: aiDraftToStore } : {}),
            title: 'Text message',
            // Offset-annotated time in the campaign's zone, not
            // toISOString(): the server slices the first 10 chars as the
            // send DAY for Peerly, and the UTC rendering puts evening sends
            // on the next day.
            date: formatInTimeZone(
              scheduledAt,
              timeZone,
              "yyyy-MM-dd'T'HH:mm:ssXXX",
            ),
            // The wall-clock time as picked — approve opens Peerly's send
            // window at it, read in the same campaign zone.
            scheduledLocalTime: formatInTimeZone(
              scheduledAt,
              timeZone,
              'HH:mm',
            ),
            ...(audience.selectedListId
              ? { voterFileFilterId: audience.selectedListId }
              : {}),
            // Omitted on the pay-before-ready path (null until the build
            // finishes); gp-api accepts a null phoneListId under the flag and
            // stamps it at the build-ready finalize edge.
            ...(phoneList?.phoneListId
              ? { phoneListId: phoneList.phoneListId }
              : {}),
            textCount: count,
            billableTextCount: count - discount,
            ...(campaignPlanDueDate ? { campaignPlanDueDate } : {}),
            ...(tracker ? { trackerTaskId: tracker.trackerTaskId } : {}),
            // Resume: the server converts this row in place, so no second
            // row is written and the saved image and script stand.
            ...(convertsDraftId !== null
              ? { draftOutreachId: convertsDraftId }
              : {}),
            ...(sourceDraftId !== null
              ? { sourceDraftOutreachId: sourceDraftId }
              : {}),
            ...(sendsProposalKey
              ? { proposalKey: proposalLink.proposalKey }
              : {}),
            draft: true,
          },
          convertsDraftId !== null ? null : image,
          (message) => {
            if (generation === draftGenerationRef.current)
              setDraftCreateErrorMessage(message)
          },
        )
        if (generation !== draftGenerationRef.current) return
        if (outreach?.id) {
          setDraftOutreachId(outreach.id)
          if (convertsDraftId !== null) setConvertedInPlace(true)
          // The draft row IS the campaign: it exists, it is scheduled, and it
          // has an audience — everything except the payment that completes it.
          // Fired per draft, so going Back to change the audience and coming
          // forward again reports the second campaign it really creates.
          //
          // NOT on a resume: this create converts a saved `draft` row in
          // place, and that row already reported itself created when the
          // gate saved it.
          if (!resumed)
            trackEvent(
              EVENTS.Dashboard.VoterContact.CampaignCreated,
              outreachEventProps({
                channel: 'text',
                isServe: surface.isServe,
                campaignName: name.trim(),
                recipientCount: count,
                sendDate: scheduledAt,
                outreachCampaignId: outreach.id,
                ...(audience.selectedListId !== null
                  ? { listId: audience.selectedListId }
                  : {}),
                audienceSource: audience.audienceSource,
                sentToCivicPanel: audience.sentToCivicPanel,
                ...(tracker ? { tracker } : {}),
                ...(launchSource ? { launchSource } : {}),
                ...(purpose ? { purpose } : {}),
              }),
            )
        } else {
          setDraftCreateError(true)
          if (proposalLink) onProposalCreateFailed?.()
        }
      } finally {
        if (generation === draftGenerationRef.current) {
          isDraftCreatingRef.current = false
        }
      }
    })()
  }, [
    stepId,
    open,
    scheduled,
    buildMode,
    resumed,
    savedDraft,
    draftOutreachId,
    autosave.saving,
    resumeImageLoading,
    autosave.draftId,
    autosavesDraft,
    campaign,
    phoneList,
    payBeforeReady,
    reachableCount,
    scheduledAt,
    composedMessage,
    name,
    audience.selectedListId,
    image,
    proposalLink,
    onProposalCreateFailed,
  ])

  const handleScheduled = async (paid: boolean, held = false) => {
    setPaidSend(paid)
    setHeldSend(held)
    setScheduled(true)
    void queryClient.invalidateQueries({ queryKey: CAMPAIGN_QUERY_KEY })
    // A text campaign completes when it is bought and scheduled, not when
    // Peerly sends it — the send is hours or days later and nothing on the
    // client is alive to see it. `sendDate` carries that gap: it is the
    // scheduled day, never the event's own timestamp.
    // Pay-before-ready: the list is still building at completion, so fall back
    // to the estimate the send was priced on — never report 0 recipients / $0
    // for a paid pre-build send.
    const completedCount = phoneList?.leadsLoaded ?? reachableCount ?? 0
    const discount = campaign?.hasFreeTextsOffer
      ? Math.min(completedCount, FREE_TEXTS_OFFER.COUNT)
      : 0
    const billable = Math.max(completedCount - discount, 0)
    const creditDollars =
      outreachCredit.active && !surface.isServe
        ? creditLines(
            outreachCostCents(completedCount, PRICE_PER_MESSAGE),
            creditBeforeRef.current,
          ).creditCents / 100
        : 0
    trackEvent(EVENTS.Dashboard.VoterContact.CampaignCompleted, {
      ...outreachEventProps({
        channel: 'text',
        isServe: surface.isServe,
        campaignName: name.trim(),
        recipientCount: completedCount,
        sendDate: scheduledAt,
        // Always present on a paid channel, 0 included: a send fully covered
        // by the free-texts offer is a zero-cost text campaign, not a channel
        // without a price.
        price: paid
          ? Math.max(billable * PRICE_PER_MESSAGE - creditDollars, 0)
          : 0,
        ...(draftOutreachId !== null
          ? { outreachCampaignId: draftOutreachId }
          : {}),
        ...(audience.selectedListId !== null
          ? { listId: audience.selectedListId }
          : {}),
        audienceSource: audience.audienceSource,
        sentToCivicPanel: audience.sentToCivicPanel,
        ...(tracker ? { tracker } : {}),
        ...(launchSource ? { launchSource } : {}),
        ...(purpose ? { purpose } : {}),
        ...(proposalLink?.priorityId
          ? { priorityId: proposalLink.priorityId }
          : {}),
        ...(surface.isServe
          ? {
              asksToJoinCivicPanel:
                findCivicPanelJoinLine(composedMessage) !== null,
            }
          : {}),
      }),
      messageSource: messageSource(),
      usedImproveWithAi: usedImproveRef.current,
      // The template the AI draft used. Whether it was edited is
      // messageSource; the draft and the sent text are on the outreach row.
      ...(!resumed && aiDraft !== null && aiDraftTemplate
        ? { draftTemplate: aiDraftTemplate }
        : {}),
    })
    await onScheduled()
  }

  const messageSource = ():
    | 'ai'
    | 'ai_edited'
    | 'seeded'
    | 'seeded_edited'
    | 'resumed'
    | 'own' => {
    if (resumed) return 'resumed'
    const sent = composedMessage.trim()
    if (aiDraft !== null) return sent === aiDraft.trim() ? 'ai' : 'ai_edited'
    if (seededMessage !== null) {
      return sent === seededMessage.trim() ? 'seeded' : 'seeded_edited'
    }
    return 'own'
  }

  const stepIndex = stepOrder.indexOf(stepId)

  const handleBack = () => {
    if (stepId === 'audience' && audience.mode === 'name') {
      // Drop any failed-create error so it can't re-flash on re-entry; keep
      // the built filters.
      audience.clearCreateError()
      audience.setMode('filters')
      return
    }
    if (stepId === 'audience' && audience.mode === 'filters') {
      audience.resetBuilder()
      return
    }
    // Resume converts the saved row rather than creating a throwaway one, so
    // discarding its id would strand the row: the re-entry POST would meet a
    // draft that is already pending_payment and 409.
    if (stepId === 'review' && !convertedInPlace) {
      // Back off the pay step discards the draft (stale drafts stay hidden
      // server-side); re-entry creates a fresh one.
      draftGenerationRef.current += 1
      isDraftCreatingRef.current = false
      setDraftOutreachId(null)
      setFollowUp(null)
      setDraftCreateError(false)
      // A build the poll resolved to `failed` is dead state, not a snapshot
      // worth keeping — left alone, re-entering review would show the exact
      // same failure card from before the edit instead of giving the edited
      // campaign its own shot. Re-request it the same way the review step's
      // own retry does, rather than only clearing the flags: nothing else
      // triggers a build between the audience step and review, so clearing without
      // rebuilding would strand review on a permanent "preparing" spinner. A
      // build still in flight or one that already succeeded is untouched —
      // the audience didn't change, so a completed phoneList survives
      // Back/forward without a needless rebuild.
      if (phoneListBuildFailed) {
        void handleRetryPhoneListBuild()
      }
    }
    const previous = stepOrder[stepIndex - 1]
    if (previous) setStepId(previous)
  }

  // Closing the managed invite without setting it up sends nothing.
  // Closing it keeps the words as a draft; a save that fails keeps the flow
  // open, saying so above the buttons.
  const closeFlow = managed
    ? async () => {
        if (managedSaves && hasWrittenBody) {
          if (!(await autosave.save())) return
          toast(DRAFT_AUTOSAVE_COPY.saved)
          await onDraftSaved?.().catch(() => undefined)
        }
        if (!managedEdit && !managedApprove.isSuccess) {
          trackEvent(EVENTS.Contacts.CivicPanelInviteReviewDismissed, {
            edited: message !== (initialScript ?? ''),
          })
        }
        onClose()
      }
    : autosavesDraft && (autosave.draftId !== null || autosave.saving)
      ? // Exit keeps the draft, waiting on a first save still in flight: it saves what is on screen, then closes. A
        // save that fails keeps the flow open, saying so above the buttons.
        async () => {
          if (!(await autosave.save())) return
          toast(DRAFT_AUTOSAVE_COPY.saved)
          await handleDraftSaved().catch(() => undefined)
          onClose()
        }
      : onClose

  // A saved draft is the opposite of unsaved work: closing loses nothing.
  const dirty = managed
    ? false
    : !scheduled &&
      purpose !== null &&
      savedDraft === null &&
      autosave.draftId === null &&
      !autosave.saving

  // Both surfaces send MMS: the image lifts the text past single-SMS segment
  // limits, and Peerly rejects an imageless Win text/p2p send.
  const composeReady =
    hasWrittenBody &&
    standards.passed &&
    bracketsToFill.length === 0 &&
    !pastedJoinLine &&
    composedLength <= SMS_COMPOSED_MAX_LENGTH &&
    image !== null

  const reviewGateCta =
    gate.requirement === null
      ? undefined
      : gate.requirement === 'pro' && planPitch.enabled
        ? planReviewGateCta(planPitch)
        : REVIEW_GATE_CTA[gate.requirement]
  const baseCta: FlowShellCta | null = scheduled
    ? null
    : // The gate screens carry their own buttons.
      gateOpen
      ? null
      : stepId === 'audience' && audience.mode === 'filters'
        ? {
            label: audience.builderCounting
              ? 'Continue'
              : `Continue (${(audience.builderCount ?? 0).toLocaleString()})`,
            onClick: () => audience.setMode('name'),
            disabled:
              !hasAnyVoterFileSelection(
                audience.builderFilters,
                audience.builderSupportStatus,
                audience.builderPrecincts,
                [],
                [],
                audience.builderContactUploadIds,
              ) ||
              audience.builderCounting ||
              audience.builderZeroMatch ||
              audience.builderCapError ||
              builderOverCap,
            loading:
              hasAnyVoterFileSelection(
                audience.builderFilters,
                audience.builderSupportStatus,
                audience.builderPrecincts,
                [],
                [],
                audience.builderContactUploadIds,
              ) && audience.builderCounting,
          }
        : stepId === 'audience' && audience.mode === 'name'
          ? {
              label: 'Continue',
              onClick: () => {
                void handleCreateListContinue()
              },
              disabled: audience.builderName.trim().length === 0,
              loading: audience.createListPending || phoneListCreating,
            }
          : stepId === 'audience'
            ? {
                // A Win text names its count once, on the list it reaches.
                label:
                  phoneListError || textAudienceCountFailed
                    ? 'Try again'
                    : surface.isServe && reachableCount !== null
                      ? `Continue (${reachableCount.toLocaleString()})`
                      : 'Continue',
                onClick: () => {
                  if (textAudienceCountFailed) {
                    void textAudienceCountQuery.refetch()
                    return
                  }
                  if (audience.selectedRecommendation) {
                    void handleSelectedRecommendationContinue()
                    return
                  }
                  void handleAudienceContinue()
                },
                disabled:
                  !textAudienceCountFailed &&
                  ((!selectedList && !audience.selectedRecommendation) ||
                    reachableLoading ||
                    reachableCount === null ||
                    reachableCount === 0 ||
                    reachableOverCap),
                // A list the naming drawer just created lands here with its
                // reachability fetch still in flight, so "Try again" would sit
                // disabled with no explanation until the count resolves.
                loading:
                  audience.createRecommendedListPending ||
                  phoneListCreating ||
                  (phoneListError && reachableLoading),
              }
            : // Build mode's name step is where the draft is written: a
              // free tier goes to the Pro gate from here, and a Pro candidate
              // who still has to verify reads the summary first.
              stepId === 'schedule' && buildMode
              ? {
                  label: 'Continue',
                  onClick: () => {
                    if (gate.requirement === 'pro' && !planPitch.enabled) {
                      void draftGate.saveDraft('Continue')
                      return
                    }
                    setStepId('review')
                  },
                  disabled:
                    name.trim().length === 0 ||
                    !audience.selectedListId ||
                    image === null,
                  loading: draftGate.savingDraft,
                }
              : stepId === 'schedule'
                ? {
                    label: 'Continue',
                    onClick: async () => {
                      // The draft carries its planned day before review
                      // turns it into the send.
                      if (!(await autosave.save())) return
                      // Serve has no phone list to derive: its create
                      // resolves the audience at review.
                      if (resumed && !surface.isServe) {
                        void handleResumeScheduleContinue()
                        return
                      }
                      setStepId('review')
                    },
                    disabled:
                      name.trim().length === 0 ||
                      scheduledAt === null ||
                      violatesLeadTime ||
                      outsideWindow ||
                      // The resume sends to this list: nothing to press until
                      // it resolves, and nothing at all if it has been deleted
                      // since the draft was saved.
                      (resumed && !selectedList),
                    loading: autosave.saving || (resumed && phoneListCreating),
                  }
                : stepId === 'compose'
                  ? {
                      label: 'Continue',
                      // Stays pressable while something is missing: a press
                      // shows what (design rule 4) instead of a dead button.
                      onClick: async () => {
                        if (!composeReady) {
                          setComposeContinueAttempts((n) => n + 1)
                          return
                        }
                        if (showCropper && !croppedImage) return
                        if (!(await composeReview.check())) return
                        if (showCropper && croppedImage) setImage(croppedImage)
                        setStepId(showPreviewStep ? 'preview' : 'schedule')
                      },
                      loading: composeReview.pending,
                      disabled:
                        draftMutation.isPending ||
                        composeReview.pending ||
                        (showCropper && croppedImage === null),
                    }
                  : stepId === 'preview'
                    ? {
                        label: 'Continue',
                        onClick: () => setStepId('schedule'),
                      }
                    : // Build mode's review has nothing to pay for: the CTA saves
                      // the draft and hands the flow to the gate, named for
                      // whatever still stands in the way.
                      stepId === 'review' &&
                        buildMode &&
                        gate.requirement !== null
                      ? {
                          label: reviewGateCta ?? '',
                          onClick: () => {
                            void draftGate.saveDraft(reviewGateCta)
                          },
                          disabled:
                            !audience.selectedListId ||
                            (image === null && !awaitingPro),
                          loading: draftGate.savingDraft,
                        }
                      : // The review step owns its button (Schedule outreach or
                        // Complete purchase) and reports it up under the
                        // per-campaign pricing flag.
                        stepId === 'review' && reviewInFooter
                        ? reviewCta
                        : null

  // A chat card's "Join Pro to send" is the review button pressed for the
  // candidate: from the card's message it goes to review when nothing is
  // missing, and on review it saves the draft and opens the gate over it. A
  // missing headshot keeps the flow on the steps that collect it, and the
  // gate waits for the review it leads to. Once per open: Back from review
  // is the candidate's own.
  const cardProGateRef = useRef<'pending' | 'skipped' | 'opened'>('pending')
  const { saveDraft } = draftGate
  useEffect(() => {
    if (!open) {
      cardProGateRef.current = 'pending'
      return
    }
    if (
      !openProGate ||
      !buildMode ||
      !planPitch.enabled ||
      gate.requirement !== 'pro' ||
      cardProGateRef.current === 'opened'
    ) {
      return
    }
    if (stepId === 'compose') {
      // Only the card's own headshot counts as in hand: an upload the
      // candidate makes here goes through the steps like any other build.
      if (
        cardProGateRef.current !== 'pending' ||
        !profilePhotoUrl ||
        !composeReady ||
        (showCropper && !croppedImage)
      ) {
        return
      }
      cardProGateRef.current = 'skipped'
      if (showCropper && croppedImage) setImage(croppedImage)
      setStepId('review')
      return
    }
    if (stepId !== 'review' || !audience.selectedListId || !image) return
    if (name.trim() === '') return
    cardProGateRef.current = 'opened'
    void saveDraft(reviewGateCta)
  }, [
    open,
    openProGate,
    buildMode,
    planPitch.enabled,
    gate.requirement,
    stepId,
    profilePhotoUrl,
    composeReady,
    showCropper,
    croppedImage,
    audience.selectedListId,
    image,
    name,
    saveDraft,
    reviewGateCta,
  ])

  const cta: FlowShellCta | null = managed
    ? managedEdit
      ? {
          label: MANAGED_PANEL_COPY.flow.save,
          onClick: handleManagedEditSave,
          disabled: managedEditError === 'locked',
          loading: managedEditSave.isPending,
        }
      : stepId === 'compose'
        ? {
            label: MANAGED_PANEL_COPY.flow.next,
            onClick: handleManagedContinue,
            disabled: draftMutation.isPending,
          }
        : {
            label: MANAGED_PANEL_COPY.flow.submit,
            onClick: handleManagedSetUp,
            disabled: !kickoffDate,
            loading: managedApprove.isPending,
          }
    : stepId === 'details' && !scheduled && !gateOpen
      ? {
          label: 'Continue',
          onClick: handleEventDetailsContinue,
          disabled: eventDetails.event === null,
        }
      : baseCta

  // gp-api has closed texting for this race, so nothing built here could
  // send: the notice stands in for the whole flow, before build mode, a
  // resumed draft or the gate. A send that already settled keeps its
  // success screen.
  if (gate.requirement === 'closed' && !scheduled) {
    return (
      <OutreachFlowShell
        open={open}
        onClose={onClose}
        title={SMS_CUTOFF_COPY.closedReason(
          smsCutoffDate ? formatSmsCutoffDate(smsCutoffDate) : null,
        )}
        currentStep={0}
        totalSteps={0}
        cta={null}
        dirty={false}
      >
        <SmsCutoffNotice
          variant="screen"
          surface="sms_flow"
          onBack={onClose}
          onPick={onClose}
        />
      </OutreachFlowShell>
    )
  }

  return (
    <OutreachFlowShell
      open={open}
      onClose={closeFlow}
      // The drawer hears Escape first, so the opt-out list closes from here.
      onEscapeKeyDown={
        optOutListOpen
          ? (e) => {
              e.preventDefault()
              setOptOutListOpen(false)
            }
          : undefined
      }
      title={
        managed
          ? stepId === 'schedule'
            ? MANAGED_PANEL_COPY.flow.schedule.title
            : MANAGED_PANEL_COPY.flow.title
          : scheduled
            ? 'Done'
            : showGateChrome
              ? gateChrome.overline
              : stepId === 'schedule' && buildMode
                ? NAME_ONLY_COPY.title
                : stepId === 'review' && buildMode
                  ? 'Review and verify'
                  : stepId === 'review' && reviewInFooter
                    ? 'Review and pay'
                    : stepId === 'review' && isFreeSend
                      ? 'Review and send'
                      : STEP_TITLES[stepId]
      }
      headerBadge={
        managed ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <MessagesSquareIcon className="size-4" aria-hidden />
            {MANAGED_PANEL_COPY.flow.header}
          </span>
        ) : showGateChrome ? (
          gateChrome.overline
        ) : (
          <ChannelBadge
            type={OUTREACH_TYPES.text}
            locked={
              !planPitch.enabled &&
              gate.requirement !== null &&
              !scheduled &&
              !gateOpen
            }
          />
        )
      }
      channel="sms"
      source={source}
      locked={lockedAtOpen}
      trackedStep={scheduled || showGateChrome ? null : stepId}
      trackedMode={stepId === 'preview' ? 'create' : undefined}
      settled={scheduled}
      currentStep={showGateChrome ? gateChrome.currentStep : stepIndex + 1}
      totalSteps={
        scheduled
          ? 0
          : showGateChrome
            ? gateChrome.totalSteps
            : stepOrder.length
      }
      backExits={managed && stepId === 'compose'}
      onBack={
        managed
          ? stepId === 'schedule'
            ? () => setStepId('compose')
            : closeFlow
          : // A resume has no reachable step behind it at all: purpose, audience
            // and compose were settled when the draft was saved, and compose
            // could never advance again (its Continue needs a local image file
            // the saved row cannot supply).
            !scheduled &&
              !gateOpen &&
              // A paid candidate's reopened draft can be edited: its image
              // is loaded and every step saves back to it.
              (!resumed || autosavesDraft) &&
              stepIndex > 0 &&
              // Closing the pitch keeps the saved row; stepping back to edit
              // would leave it behind what the review shows.
              (autosavesDraft ||
                !(savedDraft !== null && proposalLink === undefined))
            ? handleBack
            : undefined
      }
      cta={
        // The credit-priced confirmation keeps Done in the shell footer (the
        // Nov 23 board); SuccessScreen renders none of its own then.
        scheduled && outreachCredit.active && !surface.isServe
          ? { label: 'Done', onClick: onClose }
          : cta
      }
      // A React element is truthy even when it renders null, so the caller
      // gates the JSX (see GateBanner).
      banner={
        // The managed invite's agreement sits right above the button, so
        // pressing it is the consent.
        managed ? (
          managedEditError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {managedEditError === 'locked'
                  ? MANAGED_PANEL_COPY.flow.locked
                  : MANAGED_PANEL_COPY.flow.saveError}
              </AlertDescription>
            </Alert>
          ) : autosave.failed || stepId === 'schedule' ? (
            <>
              {autosave.failed ? (
                <Alert variant="destructive">
                  <AlertDescription>
                    {DRAFT_AUTOSAVE_COPY.failed}
                  </AlertDescription>
                </Alert>
              ) : null}
              {stepId === 'schedule' ? (
                <p className="text-sm text-muted-foreground">
                  {MANAGED_PANEL_COPY.flow.agreement(
                    managedInvite?.place ?? null,
                  )}
                </p>
              ) : null}
            </>
          ) : undefined
        ) : autosave.failed && !scheduled ? (
          <Alert variant="destructive">
            <AlertDescription>{DRAFT_AUTOSAVE_COPY.failed}</AlertDescription>
          </Alert>
        ) : gate.requirement !== null &&
          // Flag on, a free candidate's review button opens the gate itself.
          !(planPitch.enabled && gate.requirement === 'pro') &&
          !scheduled &&
          !gateOpen ? (
          <GateBanner
            channel="sms"
            state={gate}
            onOpenExplainer={() => draftGate.setExplainerOpen(true)}
          />
        ) : undefined
      }
      dirty={dirty}
    >
      {phoneListBuildId && !phoneList && (
        // Keyed on the buildId so a retry (a fresh buildId) remounts this
        // rather than resuming a poll loop that already ran out its
        // setTimeout chain after the previous build's terminal state.
        // `limit`: gp-api's status route maps every non-2xx -- including a
        // permanent 404 for a build row that is genuinely gone -- to "keep
        // polling" (see getP2pPhoneListBuildStatus), so this loop is the only
        // thing standing between a stuck/missing build and a silent,
        // permanent spinner. PHONE_LIST_BUILD_POLL_LIMIT is sized generously
        // (minutes, not the expected build duration) so it never cuts off a
        // legitimately long async build.
        <LongPoll<PhoneListBuildStatusResult>
          key={phoneListBuildId}
          pollingMethod={async () =>
            getP2pPhoneListBuildStatus(phoneListBuildId)
          }
          onSuccess={(result) => {
            // A poll that resolves after its build was reset stops here.
            if (liveBuildIdRef.current !== phoneListBuildId) return true
            // `getP2pPhoneListBuildStatus` always resolves to a value — this
            // guard is only here because LongPoll's signature allows `void`.
            if (!result) return false
            if (result.buildStatus === 'ready') {
              const {
                phoneListId,
                leadsLoaded,
                excludedOptedOutCount,
                excludedDuplicatePhoneCount,
              } = result
              setPhoneList({
                phoneListId,
                leadsLoaded,
                excludedOptedOutCount,
                excludedDuplicatePhoneCount,
              })
              setStopPolling(true)
              // Terminal this tick -- told synchronously so a `ready` on the
              // last allowed attempt doesn't also trip `onLimitReached`.
              return true
            }
            if (result.buildStatus === 'failed') {
              setPhoneListBuildFailed(true)
              setStopPolling(true)
              return true
            }
            // 'building': keep polling, nothing changes yet.
            return false
          }}
          limit={PHONE_LIST_BUILD_POLL_LIMIT}
          onLimitReached={() => {
            if (liveBuildIdRef.current !== phoneListBuildId) return
            setPhoneListBuildFailed(true)
            setStopPolling(true)
          }}
          stopPolling={stopPolling}
        />
      )}
      <GateExplainerModal
        channel="sms"
        state={gate}
        open={explainerOpen}
        onOpenChange={draftGate.setExplainerOpen}
        onUpgrade={draftGate.openGateFromExplainer}
        onVerify={draftGate.openGateFromExplainer}
        onPin={draftGate.openGateFromExplainer}
      />
      {draftGate.pitchOpen && (
        <ProGatePitch
          channel="sms"
          onJoin={draftGate.joinPitch}
          onDismiss={draftGate.handleGateExit}
        />
      )}
      {scheduled ? (
        <SuccessScreen
          contactCount={phoneList?.leadsLoaded ?? reachableCount ?? 0}
          sendAt={scheduledAt}
          timeZone={fixedMorningSchedule ? undefined : timeZone}
          outreachId={draftOutreachId}
          paid={paidSend}
          held={heldSend}
          creditBeforeCents={
            outreachCredit.active && !surface.isServe
              ? creditBeforeRef.current
              : null
          }
          showTestSend={isWinSms && previewFlagOn}
          onDone={onClose}
        />
      ) : gateOpen ? (
        <OutreachGate
          channel="sms"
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
        <SmsPurposeStep
          selected={purpose}
          onSelect={handleSelectPurpose}
          purposes={purposes}
          introBody={surface.purposeIntroBody}
        />
      ) : stepId === 'details' ? (
        <EventDetailsStep
          details={eventDetails.details}
          onChange={eventDetails.setDetails}
          destination="message"
          prefillNote={eventDetails.prefillNote}
        />
      ) : stepId === 'audience' ? (
        <>
          <OutreachAudienceStep
            channel="text"
            copy={surface.audienceCopy}
            mode={audience.mode}
            lists={audience.lists}
            listsLoading={audience.listsLoading}
            selectedId={audience.selectedListId}
            onSelect={(id) => {
              audience.onSelect(id)
              // A different audience needs a fresh phone list, and a stale
              // "couldn't prepare" error from the last attempt is moot.
              setPhoneListToken(null)
              setPhoneListBuildId(null)
              setPhoneList(null)
              setStopPolling(false)
              setPhoneListError(false)
              setPhoneListBuildFailed(false)
            }}
            universeName={audience.universeName}
            universeListId={audience.universeListId}
            universeCount={audience.universeCount}
            universeNewContactsCount={audience.universeNewContactsCount}
            universeLoading={audience.universeLoading}
            onSelectUniverse={audience.selectUniverse}
            universePending={audience.universePending}
            universeError={audience.universeError}
            onPickerOpenChange={audience.onPickerOpenChange}
            onStartBuilder={() => {
              setPhoneListError(false)
              audience.startBuilder()
            }}
            recommendations={audience.recommendations}
            recommendationsLoading={audience.recommendationsLoading}
            recommendationsError={audience.recommendationsError}
            recommendedListsChannel={audience.recommendedListsChannel}
            onCreateRecommendedList={continueWithRecommendation}
            onRecommendationReused={audience.trackRecommendationReused}
            selectedRecommendation={audience.selectedRecommendation}
            onSelectRecommendation={(recommendation) => {
              audience.selectRecommendation(recommendation)
              setPhoneListToken(null)
              setPhoneListBuildId(null)
              setPhoneList(null)
              setStopPolling(false)
              setPhoneListError(false)
              setPhoneListBuildFailed(false)
            }}
            createRecommendedListError={audience.createRecommendedListError}
            preselectedRecommendation={audience.preselectedRecommendation}
            preselectedRecommendationApplied={
              audience.preselectedRecommendationApplied
            }
            onPreselectedRecommendationApplied={
              audience.markPreselectedRecommendationApplied
            }
            reachableCount={reachableCount}
            reachableNewContactsCount={audience.reachableNewContactsCount}
            reachableLoading={reachableLoading}
            pricePerContact={PRICE_PER_MESSAGE}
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
            countedReach={optOutListOffered ? countedReach : undefined}
            belowPrice={
              optOutListOffered && audience.mode === 'picker' ? (
                <div
                  ref={optOutListActionsRef}
                  className="flex flex-col items-start gap-3"
                >
                  {/* Under the price rather than at the step's foot, where
                      the sticky footer covers it on a short window. */}
                  {textAudienceCountFailed && (
                    <p className="text-sm text-destructive">
                      We couldn&apos;t count who this text reaches. Try again.
                    </p>
                  )}
                  <Button
                    variant="outline"
                    size="small"
                    onClick={() => setOptOutListOpen(true)}
                  >
                    {TEXT_OPT_OUT_LIST_COPY.title}
                  </Button>
                </div>
              ) : undefined
            }
          />
          {optOutListOpen && (
            // Over the flow rather than a new route, so Back lands on this
            // step with every choice as it was.
            <div
              ref={optOutListRef}
              tabIndex={-1}
              className="fixed inset-0 z-50 overflow-y-auto bg-muted outline-none"
            >
              <TextOptOutList
                surface="sms_audience"
                backLabel={TEXT_OPT_OUT_LIST_COPY.backToText}
                onBack={() => setOptOutListOpen(false)}
                onAdded={() => {
                  // The phone list and its count were built without them.
                  setPhoneListToken(null)
                  setPhoneListBuildId(null)
                  setPhoneList(null)
                  setStopPolling(false)
                  setPhoneListError(false)
                  setPhoneListBuildFailed(false)
                }}
              />
            </div>
          )}
          {(reachableOverCap || builderOverCap) && (
            <p className="mt-4 text-sm text-destructive" role="alert">
              {`This list reaches over ${SMS_MAX_RECIPIENTS.toLocaleString()} people, which is more than one text can send to. Narrow your filters and try again.`}
            </p>
          )}
          {audience.createListError && (
            <p className="mt-4 text-sm text-destructive">
              We couldn&apos;t save this list. Try again.
            </p>
          )}
          {phoneListError && (
            <p className="mt-4 text-sm text-destructive">
              We couldn&apos;t prepare this audience. Try again.
            </p>
          )}
        </>
      ) : stepId === 'schedule' && managed ? (
        <>
          <ServeSmsScheduleStep
            date={kickoffDate}
            onDateChange={setKickoffDate}
            variant={{
              title: MANAGED_PANEL_COPY.flow.schedule.title,
              body: MANAGED_PANEL_COPY.flow.schedule.body,
              dateLabel: MANAGED_PANEL_COPY.flow.schedule.dateLabel,
              dateHint: (day) =>
                day
                  ? MANAGED_PANEL_COPY.flow.schedule.readyHint(
                      monthDay(
                        startOfWeek(addDays(day, 14), { weekStartsOn: 1 }),
                      ),
                    )
                  : null,
            }}
          />
          {managedError ? (
            <p className="mt-4 text-sm text-destructive" role="alert">
              {MANAGED_PANEL_COPY.flow.error}
            </p>
          ) : null}
        </>
      ) : stepId === 'schedule' ? (
        fixedMorningSchedule ? (
          <ServeSmsScheduleStep
            name={name}
            onNameChange={(value) => {
              setName(value)
              setNameEdited(value !== lastAutoName.current)
            }}
            date={date}
            onDateChange={setDate}
          />
        ) : (
          <>
            <SmsScheduleStep
              name={name}
              onNameChange={(value) => {
                setName(value)
                setNameEdited(value !== lastAutoName.current)
              }}
              nameOnly={buildMode}
              date={date}
              onDateChange={setDate}
              timeSlot={timeSlot}
              onTimeSlotChange={setTimeSlot}
              customTime={customTime}
              onCustomTimeChange={setCustomTime}
              timeZone={timeZone}
              earliestSend={earliestSend}
              calendarFloor={earliestSend}
              violatesLeadTime={violatesLeadTime}
              leadTimeHours={leadTimeHours}
              outsideWindow={outsideWindow}
            />
            {/* Resume derives the phone list here, so its failure reads here
              too — the audience step is behind the candidate. */}
            {resumed && !audience.listsLoading && !selectedList && (
              <p className="mt-4 text-sm text-destructive">
                The voter list for this text is no longer available.
              </p>
            )}
            {resumed && phoneListError && (
              <p className="mt-4 text-sm text-destructive">
                We couldn&apos;t prepare this audience. Try again.
              </p>
            )}
            {buildMode && draftGate.draftSaveError && (
              <p className="mt-4 text-sm text-destructive">
                We couldn&apos;t save this draft. Try again.
              </p>
            )}
          </>
        )
      ) : stepId === 'compose' ? (
        <>
          <SmsComposeStep
            isServe={surface.isServe}
            tone={tone}
            onToneChange={handleToneChange}
            standardsFailures={standards.failures}
            restrictedWords={findSmsRestrictedWords(composedMessage)}
            urlIssues={findSmsUrlIssues(composedMessage)}
            {...(!surface.isServe &&
              !managed && {
                formatting: {
                  lockedRanges: [
                    ...deriveSmsProtectedParts(message, {
                      candidateNames: identificationNames,
                      committeeName: footerCommittee,
                    }).flatMap((part) =>
                      part.kind === 'phrase'
                        ? [
                            {
                              start: part.start,
                              end: part.start + part.text.length,
                            },
                          ]
                        : [],
                    ),
                    ...findSmsLinks(message),
                  ],
                },
              })}
            unfilledBrackets={bracketsToFill}
            {...(pastedJoinLine && {
              joinLineError: CIVIC_PANEL_JOIN_REFUSED_MESSAGE,
            })}
            identificationExample={introFor(tone)}
            paidForByText={
              footerCommittee ? paidForByLine(footerCommittee) : null
            }
            onAddRequiredBack={handleAddRequiredBack}
            message={message}
            onMessageChange={handleMessageChange}
            mergeTagChannel={surface.isServe ? 'serve' : 'peerly'}
            hasWrittenBody={hasWrittenBody}
            composedLength={composedLength}
            aiAction={aiAction}
            onAiAction={handleAiAction}
            isDrafting={draftMutation.isPending}
            isDraftError={draftMutation.isError}
            canUndo={undoText !== null}
            onUndo={handleUndo}
            imagePreviewUrl={imagePreviewUrl}
            {...(showCropper &&
              cropSource && {
                imageEditor: (
                  <SmsCropStep
                    key={`${cropSource.name}-${cropSource.lastModified}-${cropSource.size}`}
                    file={cropSource}
                    initialCrop={cropBox}
                    onCropChange={setCropBox}
                    onCropReady={setCroppedImage}
                    onRemove={() => {
                      setImage(null)
                      setUploadedImage(null)
                      setCroppedImage(null)
                      setCropBox(null)
                    }}
                  />
                ),
              })}
            onImageChange={(file) => {
              setImage(file)
              setUploadedImage(file)
              setCroppedImage(null)
              setCropBox(null)
            }}
            imageError={imageError}
            onImageError={setImageError}
            continueAttempts={composeContinueAttempts}
            review={composeReview.notice}
            {...(managed && {
              onDictated: () => {
                managedUsedDictationRef.current = true
              },
              managedInvite: {
                title: MANAGED_PANEL_COPY.flow.title,
                caption: MANAGED_PANEL_COPY.flow.caption(
                  managedInvite?.place ?? null,
                ),
                lockedLines: MANAGED_INVITE_LOCKED_LINES,
              },
            })}
          />
        </>
      ) : stepId === 'preview' ? (
        <SmsPreviewStep
          mode="create"
          script={withSampleFirstName(composedMessage)}
          imageUrl={previewUrl}
          senderName={footerCommittee ?? candidateFullName}
        />
      ) : (
        <CheckoutSessionProvider
          key={draftOutreachId ?? 'pending'}
          type={
            surface.isServe ? PURCHASE_TYPES.SERVE_TEXT : PURCHASE_TYPES.TEXT
          }
          purchaseMetaData={{
            // Pay-before-ready: the estimate stands in for leads_loaded. gp-api
            // re-derives the billed amount from the draft's phone list, so
            // this is only a hint.
            contactCount:
              phoneList?.leadsLoaded ??
              (payBeforeReady ? (reachableCount ?? 0) : 0),
            outreachType: surface.isServe
              ? OUTREACH_TYPES.text
              : OUTREACH_TYPES.p2p,
            campaignId: campaign?.id,
            outreachId: draftOutreachId ?? undefined,
            // gp-api prices the draft's own list; the build id is read only
            // for a draft paid before its build finished.
            phoneListBuildId: phoneListBuildId ?? undefined,
          }}
        >
          <SmsReviewStep
            isServe={surface.isServe}
            name={name}
            audienceName={selectedList?.name ?? 'Saved list'}
            sendAt={scheduledAt ?? new Date()}
            timeZone={fixedMorningSchedule ? undefined : timeZone}
            composedMessage={composedMessage}
            imagePreviewUrl={previewUrl}
            {...(showPreviewStep && {
              phonePreview: {
                senderName: footerCommittee ?? candidateFullName,
              },
            })}
            contactCount={
              buildMode
                ? reachableCount
                : (phoneList?.leadsLoaded ??
                  (payBeforeReady ? reachableCount : 0))
            }
            pricePerContact={PRICE_PER_MESSAGE}
            {...(followUp && {
              followUp: {
                count: followUp.recipientCount,
                sendAt: parseISO(followUp.scheduledLocalDate),
              },
            })}
            outreachId={draftOutreachId}
            phoneListBuildId={phoneListBuildId}
            excludedOptedOutCount={phoneList?.excludedOptedOutCount ?? null}
            excludedDuplicatePhoneCount={
              phoneList?.excludedDuplicatePhoneCount ?? null
            }
            // Pay-before-ready: the amount is the estimate ceiling the capture
            // bills down to the actual reachable list — the pay card says so.
            priceIsCeiling={payBeforeReady}
            preparing={
              !buildMode &&
              !phoneListBuildFailed &&
              (payBeforeReady
                ? !draftOutreachId && !draftCreateError
                : !phoneList || (!draftOutreachId && !draftCreateError))
            }
            prepareError={draftCreateError}
            prepareErrorMessage={draftCreateErrorMessage}
            buildFailed={phoneListBuildFailed}
            retryingBuild={phoneListCreating}
            onRetryBuild={handleRetryPhoneListBuild}
            readOnlySummary={buildMode}
            onComplete={handleScheduled}
            {...(reviewInFooter && { onFooterCtaChange: setReviewCta })}
          />
          {draftGate.draftSaveError && (
            <p className="mt-4 text-sm text-destructive">
              We couldn&apos;t save this draft. Try again.
            </p>
          )}
        </CheckoutSessionProvider>
      )}
    </OutreachFlowShell>
  )
}
