import { useEffect, type MutableRefObject } from 'react'
import { format } from 'date-fns'
import { findCivicPanelJoinLine } from '@goodparty_org/contracts'
import type {
  ProposalLink,
  RecommendedList,
  ServeSmsCreateRequest,
  ServeSmsCreateResponse,
  SocialTone,
} from '@goodparty_org/contracts'
import { clientRequest } from 'gpApi/typed-request'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  outreachEventProps,
  type OutreachLaunchSource,
  type OutreachTrackerOrigin,
} from '../../util/outreachAnalytics'
import { apiRoutes } from 'gpApi/routes'
import { uploadFileToS3 } from '@shared/utils/s3Upload'
import { usePositionName } from '@shared/hooks/usePositionName'
import { grammarizeOfficeName } from 'app/polls/onboarding/utils/grammarizeOfficeName'
import type { PhoneListStatusResponse } from 'helpers/createP2pPhoneList'
import { serveIdentificationIntro } from './smsCompose.util'

// Serve's whole send sequence — everything `SmsFlow` does BELOW the compose
// step when the surface is Serve. It lives here, in one file, rather than as
// branches inside the flow, because the Win sequence it replaces is live,
// revenue-carrying code: the flow gets a two-line early return at each of the
// three Peerly call sites and its own lines are not moved, reindented or
// extracted. Restructuring the two into one shared assembly is the cleaner
// end state and is a deliberate, recorded deferral.
//
// What differs from Win, and why:
//
//   * No Peerly phone list. An elected official has no 10DLC identity to send
//     under, so there is nothing to derive from the saved filter client-side.
//     `createP2pPhoneList` is never called on this path; the Serve create
//     endpoint resolves the audience, scrubs opt-outs and dedupes phones
//     server-side and hands back the counts.
//   * One create call instead of derive-then-create. Win's audience step
//     starts a phone-list job and the review step's effect waits on it; Serve
//     has nothing to wait for, so the audience step just advances and the
//     review step's effect does the single POST.
//   * A different purchase type at checkout (`SERVE_TEXT`), because the
//     `TEXT` handler returns early without a campaignId and finalizes the
//     send to Peerly.
//
// See docs/features/serve-sms.md.

// --- Endpoint ------------------------------------------------------------

// Bound async function rather than a route string, so `clientRequest` keeps a
// literal `APIEndpoints` key and the payload stays typed. Same shape as the
// surface's existing `endpoints.draft`.
//
// NOTE: the route is registered by the module-wiring ticket (B1). Until that
// lands this 404s at runtime; the contract is what is being coded against.
export const createServeSms = async (
  input: ServeSmsCreateRequest,
): Promise<ServeSmsCreateResponse> => {
  const { data } = await clientRequest('POST /v1/outreach/serve/sms', input)
  return data
}

export type ServeSmsCreateFn = (
  input: ServeSmsCreateRequest,
) => Promise<ServeSmsCreateResponse>

// --- Identification ------------------------------------------------------

// The office comes from the organization's position name, NOT from
// `campaign.details.normalizedOffice` — a Serve user has no campaign row, so
// that field is null and Win's intro would read "candidate for local office"
// to someone who already holds the office.
//
// `grammarizeOfficeName` is polls' own function ("City Council" -> "City
// Council Member", " - District 3" stripped). Reused, never re-derived, so
// the two Serve products cannot disagree about how an office is named.
export const useServeSmsIdentification = (
  fullName: string,
): ((tone: SocialTone) => string) => {
  const positionName = usePositionName()
  const office = grammarizeOfficeName(positionName)
  return (tone: SocialTone) => serveIdentificationIntro(tone, fullName, office)
}

// --- Send sequence -------------------------------------------------------

interface ServeSmsSendAudience {
  selectedListId: number | null
  sentToCivicPanel: boolean
  builderName: string
  createListPending: boolean
  createList: () => Promise<unknown>
  createRecommendedList: (
    recommendation: RecommendedList,
    name: string,
  ) => Promise<unknown>
}

export interface UseServeSmsSendInput {
  // False on Win, in which case every callback here is unreachable (the
  // flow's guards never route to them) and the create effect returns
  // immediately. Passed rather than assumed so the hook can be mounted
  // unconditionally, as the rules of hooks require.
  isServe: boolean
  open: boolean
  stepId: string
  scheduled: boolean
  name: string
  composedMessage: string
  aiDraft: string | null
  // Already stamped to the fixed 11am send hour by ServeSmsScheduleStep, so
  // only its calendar day reaches the payload.
  scheduledAt: Date | null
  image: File | null
  draftOutreachId: number | null
  audience: ServeSmsSendAudience
  // The tracker task this flow was launched from, when it was. Serve has no
  // tracker deep link into SMS today, so this is undefined in practice — but
  // the interface having no path for it at all is what would make the Created
  // event unjoinable to its task the moment the hub wires one up, and
  // `trackerTaskId`/`phase` travel together or not at all.
  tracker?: OutreachTrackerOrigin
  purpose: string | null
  proposalLink?: ProposalLink
  reportBackForOutreachId?: number
  // A priority text's follow-up: how many more texts the card holds for
  // later, from the same criteria. The server settles the count and date.
  roundTwoSize?: number
  launchSource?: OutreachLaunchSource
  // The saved draft this send is built from, deleted once the send is paid.
  sourceDraftOutreachId: number | null
  // The draft's last save, or a reopened draft's image, is still landing.
  // The send waits: it reads the image and the draft id.
  holdForDraft: boolean
  create: ServeSmsCreateFn | undefined
  setStepId: (step: 'compose') => void
  setDraftOutreachId: (id: number) => void
  setDraftCreateError: (value: boolean) => void
  // The flow's own recipient-count state, which every step below review
  // already reads (review's People row, the excluded-count rows, the success
  // screen). Serve fills it from the create response instead of from a
  // Peerly phone-list poll, which is what lets those lines stay untouched.
  setRecipientCounts: (counts: PhoneListStatusResponse) => void
  setFollowUp: (followUp: ServeSmsCreateResponse['followUp'] | null) => void
  isDraftCreatingRef: MutableRefObject<boolean>
  draftGenerationRef: MutableRefObject<number>
}

export interface ServeSmsSend {
  audienceContinue: () => void
  createListContinue: () => Promise<void>
  continueWithRecommendation: (
    recommendation: RecommendedList,
    name: string,
  ) => Promise<void>
}

export const useServeSmsSend = ({
  isServe,
  open,
  stepId,
  scheduled,
  name,
  composedMessage,
  aiDraft,
  scheduledAt,
  image,
  draftOutreachId,
  audience,
  tracker,
  purpose,
  proposalLink,
  reportBackForOutreachId,
  roundTwoSize,
  launchSource,
  sourceDraftOutreachId,
  holdForDraft,
  create,
  setStepId,
  setDraftOutreachId,
  setDraftCreateError,
  setRecipientCounts,
  setFollowUp,
  isDraftCreatingRef,
  draftGenerationRef,
}: UseServeSmsSendInput): ServeSmsSend => {
  const { selectedListId } = audience

  // Audience advance. Win derives a Peerly phone list here and polls it
  // across the later steps; Serve has no list to derive, so the step is
  // nothing but a step.
  const audienceContinue = () => {
    if (!selectedListId) return
    setStepId('compose')
  }

  // Name-step continue: save the built filter through the shared audience
  // hook (which selects it), then advance. Win's phone-list derivation is
  // the only other thing its version does.
  const createListContinue = async () => {
    if (audience.builderName.trim().length === 0 || audience.createListPending)
      return
    try {
      await audience.createList()
      setStepId('compose')
    } catch {
      // audience.createListError renders the inline message in the step.
    }
  }

  // Recommended lists are Win-only — the endpoint 400s an eo- org and the
  // flow passes no recommendation intent on this surface, so nothing reaches
  // this today. It exists so the Serve path is complete at all three call
  // sites the flow guards, rather than falling through to Peerly if
  // recommendations are ever opened up to Serve.
  const continueWithRecommendation = async (
    recommendation: RecommendedList,
    listName: string,
  ) => {
    await audience.createRecommendedList(recommendation, listName)
    setStepId('compose')
  }

  // Draft-first create, the Serve twin of the flow's own review-step effect:
  // entering review persists the send as a pending_payment row, and the id it
  // returns gates the checkout session. One POST does what Win needs a phone
  // list plus a create for.
  useEffect(() => {
    if (!isServe) return
    if (stepId !== 'review' || !open || scheduled) return
    if (draftOutreachId || isDraftCreatingRef.current) return
    if (!selectedListId || !scheduledAt) return
    if (holdForDraft) return
    isDraftCreatingRef.current = true
    setDraftCreateError(false)
    const generation = draftGenerationRef.current
    ;(async () => {
      try {
        if (!create) throw new Error('Serve surface has no create endpoint')
        // The compose step requires an image on both surfaces, but the Serve
        // create takes a URL rather than a multipart file, so the bytes go up
        // first. Reuses the elected-office-scoped presign polls already
        // ships; there is no outreach-scoped one to use yet.
        if (!image) throw new Error('Serve SMS requires an image')
        const imageUrl = await uploadFileToS3(
          image,
          apiRoutes.polls.imageUploadUrl,
        )
        const result = await create({
          name: name.trim(),
          message: composedMessage,
          ...(aiDraft ? { aiDraft } : {}),
          imageUrl,
          // A calendar day, not an instant: the send hour is fixed at 11am
          // local and is therefore not the client's to choose. Formatted from
          // the local date so an evening render cannot roll it forward the
          // way toISOString() would.
          scheduledLocalDate: format(scheduledAt, 'yyyy-MM-dd'),
          voterFileFilterId: selectedListId,
          // A card's saved draft holds the card's link itself, and hands
          // the key to this send once it is paid for.
          ...(sourceDraftOutreachId === null && proposalLink),
          ...(reportBackForOutreachId !== undefined && {
            reportBackForOutreachId,
          }),
          ...(roundTwoSize !== undefined && { roundTwoSize }),
          ...(sourceDraftOutreachId !== null && { sourceDraftOutreachId }),
        })
        // A create that started before the draft was discarded (Back off
        // review) must not resurrect its id — checkout would then charge for
        // the pre-edit message and date.
        if (generation !== draftGenerationRef.current) return
        setRecipientCounts({
          // Never read on this path: the only reader is the flow's Win create
          // effect, which returns at its own guard before it gets here.
          phoneListId: 0,
          // Both rounds of one purchase: what review prices and quotes.
          leadsLoaded:
            result.recipientCount + (result.followUp?.recipientCount ?? 0),
          excludedOptedOutCount: result.excludedOptedOutCount,
          excludedDuplicatePhoneCount: result.excludedDuplicateCount,
        })
        setFollowUp(result.followUp ?? null)
        setDraftOutreachId(result.outreachId)
        // Serve's own create, the sibling of the Win draft effect in
        // SmsFlow. Always the Serve name: this path is only ever reached
        // behind `surface.isServe`.
        trackEvent(EVENTS.Dashboard.VoterContact.CampaignCreated, {
          ...outreachEventProps({
            channel: 'text',
            isServe: true,
            campaignName: name.trim(),
            recipientCount: result.recipientCount,
            sendDate: scheduledAt,
            outreachCampaignId: result.outreachId,
            ...(audience.selectedListId !== null
              ? { listId: audience.selectedListId }
              : {}),
            // Always a saved list on Serve — recommended lists are Win-only
            // (gp-api 400s an `eo-` org), so there is no branch to make here.
            // Sent rather than omitted so Created and Completed can be cut
            // the same way on both products.
            audienceSource: 'savedList',
            sentToCivicPanel: audience.sentToCivicPanel,
            ...(tracker ? { tracker } : {}),
            ...(purpose ? { purpose } : {}),
            ...(proposalLink?.priorityId
              ? { priorityId: proposalLink.priorityId }
              : {}),
            asksToJoinCivicPanel:
              findCivicPanelJoinLine(composedMessage) !== null,
            ...(launchSource ? { launchSource } : {}),
          }),
        })
      } catch {
        // Surfaces as the review step's "We couldn't set up your purchase"
        // card, which is checked ahead of its preparing spinner — a failed
        // create must not leave the pay step spinning forever.
        if (generation === draftGenerationRef.current) {
          setDraftCreateError(true)
        }
      } finally {
        if (generation === draftGenerationRef.current) {
          isDraftCreatingRef.current = false
        }
      }
    })()
  }, [
    isServe,
    stepId,
    open,
    scheduled,
    draftOutreachId,
    selectedListId,
    scheduledAt,
    composedMessage,
    aiDraft,
    name,
    image,
    purpose,
    sourceDraftOutreachId,
    holdForDraft,
    create,
    setDraftOutreachId,
    setDraftCreateError,
    setRecipientCounts,
    isDraftCreatingRef,
    draftGenerationRef,
  ])

  return { audienceContinue, createListContinue, continueWithRecommendation }
}
