'use client'

import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  ComposeHandoffPayloadSchema,
  type EmailDraft,
  type OutreachDetail,
} from '@goodparty_org/contracts'
import { useSnackbar } from 'helpers/useSnackbar'
import DashboardLayout from '../shared/DashboardLayout'
import { NAV_LABELS } from '../shared/navLabels'
import ServeChannelCards from './ServeChannelCards'
import { OUTREACH_TYPES } from 'app/dashboard/outreach/constants'
import {
  doorKnockingDraftHref,
  trackDoorKnockingDraftResumed,
} from 'app/dashboard/outreach/v2/doorKnockingDraft'
import {
  OutreachProvider,
  useOutreach,
} from 'app/dashboard/outreach/hooks/OutreachContext'
import { OutreachHistoryTable } from 'app/dashboard/outreach/v2/OutreachHistoryTable'
import { OutreachDetailsDrawer } from 'app/dashboard/outreach/v2/OutreachDetailsDrawer'
import {
  SocialFlow,
  SERVE_SOCIAL_SURFACE,
  type SocialFlowPrefill,
} from 'app/dashboard/outreach/v2/social/SocialFlow'
import {
  PhoneBankingFlow,
  SERVE_PHONE_BANKING_SURFACE,
} from 'app/dashboard/outreach/v2/phone-banking/PhoneBankingFlow'
import {
  SERVE_SMS_SURFACE,
  SmsFlow,
} from 'app/dashboard/outreach/v2/sms/SmsFlow'
import {
  fetchServeOutreachDetail,
  outreachDetailQueryKey,
  outreachDetailQueryPrefix,
  useSeedOutreachDetail,
} from 'app/dashboard/outreach/v2/useOutreachDetail'
import {
  getHistoryStatusLabel,
  isEmailRow,
  isManagedInviteRow,
  type HistoryRow,
} from 'app/dashboard/outreach/v2/historyStatus.util'
import {
  doorKnockingDuplicateHref,
  duplicateName,
} from 'app/dashboard/outreach/v2/duplicateOutreach'
import {
  rowFooterActions,
  type DrawerAction,
  type RowFooterAction,
} from 'app/dashboard/outreach/v2/listDetails/rowFooterActions'
import { getOutreachHistoryCopy } from 'app/dashboard/outreach/v2/outreachHistoryCopy'
import { useServeSmsFlag } from '@shared/experiments/serveSmsFlag'
import { useServeSelfServePollsFlag } from '@shared/experiments/serveSelfServePollsFlag'
import { useServeEmailOutreachFlag } from '@shared/experiments/serveEmailOutreachFlag'
import { useEmailPhotoLetterEditorFlag } from '@shared/experiments/emailPhotoLetterEditorFlag'
import { EmailFlow } from 'app/dashboard/outreach/v2/email/EmailFlow'
import { editsInFlow } from 'app/dashboard/outreach/v2/email/emailFlow.util'
import { SERVE_EMAIL_SURFACE } from 'app/dashboard/outreach/v2/email/emailSurface'
import { PollFlow } from 'app/dashboard/outreach/v2/poll/PollFlow'
import { ManagedPanelInviteFlow } from 'app/dashboard/chief-of-staff/components/chat/managedPanelWidgets'
import { clientRequest } from 'gpApi/typed-request'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  outreachChannel,
  outreachEventProps,
} from 'app/dashboard/outreach/util/outreachAnalytics'

// A text saved from a chat card reopens as the card's text: linked to the
// card's priority and check, with its follow-up, so the send it becomes is
// the one the card proposed.
const smsCardContext = (draft: OutreachDetail | null) => {
  const card = draft?.draftState?.channel === 'text' ? draft.draftState : null
  if (!draft?.proposalKey || !card) return {}
  return {
    proposalLink: {
      proposalKey: draft.proposalKey,
      ...(card.priorityId !== undefined && { priorityId: card.priorityId }),
      ...(card.stepId !== undefined && { stepId: card.stepId }),
      ...(card.side !== undefined && { side: card.side }),
    },
    ...(card.roundTwoSize !== undefined && { roundTwoSize: card.roundTwoSize }),
    ...(card.purpose !== undefined && { initialPurpose: card.purpose }),
  }
}

interface ConstituentOutreachPageProps {
  pathname?: string
  outreaches?: HistoryRow[]
}

// The wired channels. Door knocking joined them in 3.0: a Serve turf
// now gets an outreach envelope like every other channel's, so it has a row
// here at all, and `GET /v1/outreach/serve/:id` fills its `doorKnocking`
// detail block — which is what makes the row worth opening. Anything left
// off this list renders as plain content rather than a dead clickable.
//
// `text` is a Serve SMS send (the spine type the serve create writes; there
// is no Peerly `p2p` row on this surface). Deliberately NOT gated on
// `serve-sms-outreach`: only an org that has already sent has a text row at
// all, and an org whose flag is later turned off would otherwise lose the
// results for a send it paid for. The flag gates the way IN, not the record
// of what already went out. Email rows follow the same rule: a sent one
// shows its results and the email, a draft reopens in the flow.
const isDrawerRow = (row: HistoryRow): boolean =>
  row.outreachType === OUTREACH_TYPES.socialMedia ||
  row.outreachType === OUTREACH_TYPES.nativePhoneBanking ||
  row.outreachType === OUTREACH_TYPES.nativeDoorKnocking ||
  row.outreachType === OUTREACH_TYPES.text ||
  row.outreachType === 'poll' ||
  isEmailRow(row)

const ConstituentOutreachContent = () => {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [outreaches, setOutreaches] = useOutreach()
  const [detailsRow, setDetailsRow] = useState<HistoryRow | null>(null)
  // The footer action a row's menu opened the drawer on. Any other way into
  // or out of the drawer clears it, so a dismissed confirm never comes back
  // on the next row opened.
  const [drawerAction, setDrawerAction] = useState<DrawerAction | null>(null)
  const showDetails = (row: HistoryRow | null) => {
    setDrawerAction(null)
    setDetailsRow(row)
  }
  const [socialFlowOpen, setSocialFlowOpen] = useState(false)
  const [socialPrefill, setSocialPrefill] = useState<SocialFlowPrefill | null>(
    null,
  )
  const handoffConsumedRef = useRef(false)
  const handoffParam = searchParams?.get('handoff')
  const composeParam = searchParams?.get('compose')

  // Consume a COS compose handoff: strip the params, load+delete the
  // sessionStorage nonce, validate the payload, and open the social flow
  // with the draft pre-filled. The consumedRef guards the async window
  // between router.replace() and the params actually clearing, mirroring
  // OutreachComposeDeepLink's pattern.
  useEffect(() => {
    if (!handoffParam || composeParam !== 'social') {
      handoffConsumedRef.current = false
      return
    }
    if (handoffConsumedRef.current) return
    handoffConsumedRef.current = true
    router.replace('/dashboard/constituent-outreach', { scroll: false })
    try {
      const stored = sessionStorage.getItem(`cos-handoff-${handoffParam}`)
      if (!stored) return
      sessionStorage.removeItem(`cos-handoff-${handoffParam}`)
      const result = ComposeHandoffPayloadSchema.safeParse(JSON.parse(stored))
      if (!result.success || result.data.channel !== 'serve_social') return
      setSocialPrefill({
        draftText: result.data.draftText,
        purpose: result.data.purpose ?? null,
      })
      setSocialFlowOpen(true)
    } catch {
      // sessionStorage unavailable or malformed payload: open without prefill
    }
  }, [composeParam, handoffParam, router])
  const [phoneBankingFlowOpen, setPhoneBankingFlowOpen] = useState(false)
  const [smsFlowOpen, setSmsFlowOpen] = useState(false)
  // This card IS the treatment surface, so the exposure is tracked here (the
  // hook's default) rather than suppressed. `ready` is read as well as
  // `enabled`: a variant is `undefined` while it resolves, so gating on
  // `enabled` alone renders the three-card grid and then pops a fourth card
  // in — the flash the feature-flags doc names as the top anti-pattern.
  // Until it resolves this surface is the pre-SMS one, unchanged.
  const { ready: smsFlagReady, enabled: smsFlagEnabled } = useServeSmsFlag()
  const smsMounted = smsFlagReady && smsFlagEnabled
  const [emailFlowOpen, setEmailFlowOpen] = useState(false)
  const { ready: emailFlagReady, enabled: emailFlagEnabled } =
    useServeEmailOutreachFlag()
  const emailMounted = emailFlagReady && emailFlagEnabled
  // A letter draft reopens only where the letter editor is on.
  const emailLetterFlag = useEmailPhotoLetterEditorFlag(true, false)
  // A saved email draft reopens in its own EmailFlow, keyed by id, since the
  // flow reads its draft once on mount.
  const [emailDraft, setEmailDraft] = useState<EmailDraft | null>(null)
  // A send copied into a new draft, read once by its own EmailFlow.
  const [emailCopy, setEmailCopy] = useState<EmailDraft | null>(null)
  const { errorSnackbar } = useSnackbar()
  // A draft read before the letter flag resolves waits for it: deciding on
  // `enabled` alone would refuse a letter draft the editor can open.
  const [pendingEmailDraft, setPendingEmailDraft] = useState<EmailDraft | null>(
    null,
  )
  useEffect(() => {
    if (!pendingEmailDraft || !emailLetterFlag.ready) return
    setPendingEmailDraft(null)
    if (editsInFlow(pendingEmailDraft, emailLetterFlag.enabled)) {
      setEmailDraft(pendingEmailDraft)
      return
    }
    errorSnackbar("This draft can't be opened here yet.")
  }, [
    pendingEmailDraft,
    emailLetterFlag.ready,
    emailLetterFlag.enabled,
    errorSnackbar,
  ])
  // An email draft reopens in its own flow. A row that stopped being a
  // draft since the list loaded just refreshes the list. Not gated on the
  // flag: a draft only exists if the office was let in, and its Schedule
  // email button must not do nothing.
  // Text, social, phone banking and poll drafts reopen in their flows, which
  // save them again as the official goes.
  const [smsResumeDraft, setSmsResumeDraft] = useState<OutreachDetail | null>(
    null,
  )
  const [socialResumeDraft, setSocialResumeDraft] =
    useState<OutreachDetail | null>(null)
  const [phoneBankingResumeDraft, setPhoneBankingResumeDraft] =
    useState<OutreachDetail | null>(null)
  const [pollResumeDraft, setPollResumeDraft] = useState<OutreachDetail | null>(
    null,
  )
  // The civic panel invite reopens in its own review, never the text flow.
  const [inviteDraft, setInviteDraft] = useState<OutreachDetail | null>(null)
  // The civic panel's own row, opened to change its invite.
  const [inviteEdit, setInviteEdit] = useState<HistoryRow | null>(null)
  const resumeFlowDraft = async (row: HistoryRow) => {
    try {
      const detail = await fetchServeOutreachDetail(row.id)
      if (detail.status !== 'draft') {
        void refetchOutreaches()
        return
      }
      seedOutreachDetail(detail)
      if (detail.draftState?.channel === 'managed_invite') {
        setInviteDraft(detail)
        return
      }
      const text = detail.outreachType === 'text'
      const social = detail.outreachType === 'socialMedia'
      const poll = detail.outreachType === 'poll'
      trackEvent(EVENTS.Outreach.Draft.Resumed, {
        ...outreachEventProps({
          channel: outreachChannel(detail.outreachType),
          isServe: true,
          outreachCampaignId: detail.id,
          ...(detail.name ? { campaignName: detail.name } : {}),
        }),
        channel: text
          ? 'sms'
          : social
            ? 'social'
            : poll
              ? 'poll'
              : 'phone-bank',
        source: 'row',
      })
      if (text) {
        setSmsResumeDraft(detail)
        setSmsFlowOpen(true)
        return
      }
      if (social) {
        setSocialResumeDraft(detail)
        setSocialFlowOpen(true)
        return
      }
      if (poll) {
        setPollResumeDraft(detail)
        setPollFlowOpen(true)
        return
      }
      setPhoneBankingResumeDraft(detail)
      setPhoneBankingFlowOpen(true)
    } catch {
      errorSnackbar("Couldn't open this draft. Please try again.")
    }
  }
  const resumeDraftRow = async (row: HistoryRow) => {
    if (
      row.outreachType === OUTREACH_TYPES.socialMedia ||
      row.outreachType === OUTREACH_TYPES.nativePhoneBanking
    ) {
      await resumeFlowDraft(row)
      return
    }
    // A text draft only exists if the office was let into texting. The
    // civic panel invite rides the civic panel's rollout instead.
    if (row.outreachType === 'text') {
      if (smsMounted || isManagedInviteRow(row)) await resumeFlowDraft(row)
      return
    }
    // Likewise a poll draft and the polls flag.
    if (row.outreachType === 'poll') {
      if (pollsMounted) await resumeFlowDraft(row)
      return
    }
    // Door knocking's map page reads the draft and reopens it.
    if (row.outreachType === OUTREACH_TYPES.nativeDoorKnocking) {
      trackDoorKnockingDraftResumed(row, true)
      router.push(doorKnockingDraftHref(row.id))
      return
    }
    if (!isEmailRow(row)) return
    try {
      const { data } = await clientRequest('GET /v1/outreach/serve/email/:id', {
        id: String(row.id),
      })
      if (data.status === 'draft') {
        setPendingEmailDraft(data)
        return
      }
      void refetchOutreaches()
    } catch {
      errorSnackbar("Couldn't open this draft. Please try again.")
    }
  }
  const [pollFlowOpen, setPollFlowOpen] = useState(false)
  // Same shape as SMS: the tile is the treatment surface, and the flow is
  // mounted only on `ready && enabled`.
  const { ready: pollsFlagReady, enabled: pollsFlagEnabled } =
    useServeSelfServePollsFlag()
  const pollsMounted = pollsFlagReady && pollsFlagEnabled
  // A community issue's "Run a poll on this issue" links here as
  // `?compose=poll` once the polls flag is on for the office.
  const pollDeepLinkRef = useRef(false)
  useEffect(() => {
    if (composeParam !== 'poll') {
      pollDeepLinkRef.current = false
      return
    }
    if (pollDeepLinkRef.current || !pollsFlagReady) return
    pollDeepLinkRef.current = true
    router.replace('/dashboard/constituent-outreach', { scroll: false })
    if (pollsMounted) setPollFlowOpen(true)
  }, [composeParam, pollsFlagReady, pollsMounted, router])
  const smsDeepLinkRef = useRef(false)
  useEffect(() => {
    if (composeParam !== 'text') {
      smsDeepLinkRef.current = false
      return
    }
    if (smsDeepLinkRef.current || !smsFlagReady) return
    smsDeepLinkRef.current = true
    router.replace('/dashboard/constituent-outreach', { scroll: false })
    if (smsMounted) setSmsFlowOpen(true)
  }, [composeParam, smsFlagReady, smsMounted, router])
  // The follow-up list the results drawer just saved, handed to the flow as
  // its audience so "Call them back" lands on the who step already answered.
  const [followUpListId, setFollowUpListId] = useState<number | undefined>()
  const seedOutreachDetail = useSeedOutreachDetail()

  // Mirrors OutreachHubPage's cache seeding: the save response is the
  // created row, so the drawer and the "N platforms" metric never refetch
  // it, and the row prepends to history without a list refetch.
  const handleSocialSaved = (
    detail: OutreachDetail,
    replacedDraftId: number | null,
  ) => {
    seedOutreachDetail(detail)
    setOutreaches([
      { ...detail, outreachType: 'socialMedia' },
      ...(outreaches ?? []).filter((o) => o.id !== replacedDraftId),
    ])
  }

  // Mirrors OutreachHubPage's handlePhoneBankingSaved: the create response is
  // the list, not a full OutreachDetail (unlike social's save), so there is
  // no detail to seed — just enough to prepend a row so the history table
  // doesn't stay stale until the next full load. Status is in_progress (not
  // completed) to match what phoneBankingList.service.ts actually creates —
  // historyStatus.util.ts maps that to "In progress" for the native channels.
  const handlePhoneBankingSaved = (
    outreachId: number,
    name: string,
    replacedDraftId: number | null,
  ) => {
    setOutreaches([
      {
        id: outreachId,
        name,
        outreachType: 'nativePhoneBanking',
        status: 'in_progress',
        // OutreachHistoryTable sorts newest-first off date ?? createdAt
        // (rowTime falls back to 0 with neither); the create response
        // carries no timestamp, so without this the row sorts to the
        // bottom despite being prepended.
        createdAt: new Date().toISOString(),
      },
      ...(outreaches ?? []).filter((o) => o.id !== replacedDraftId),
    ])
  }

  // Mirrors OutreachHubPage's refetchOutreaches, org-scoped. A paid SMS send
  // only exists after the server finalizes it, so there is no create response
  // to seed a row from the way social and phone banking have — the list is
  // re-read instead.
  //
  // Best-effort, deliberately, and on two levels. `ignoreResponseError`
  // mirrors `page.tsx` on this same route: `ofetch.raw` throws on any non-2xx
  // and the `ElectedOffice` can go away between the access check and the
  // read, so without it a 4xx becomes an exception rather than `ok: false`.
  // The try/catch then covers the network level, which no flag reaches.
  //
  // Both matter because of where this runs. It is awaited by `SmsFlow`'s
  // `handleScheduled`, which is awaited by `SmsReviewStep`'s completion
  // handler, whose rejection path is the checkout form's `onError` — an
  // error snackbar and a payment-failure state. The money has already moved
  // by then. A stale history list is strictly better than telling someone
  // their successful payment failed.
  const refetchOutreaches = async () => {
    try {
      const { ok, data } = await clientRequest(
        'GET /v1/outreach/serve',
        {},
        { ignoreResponseError: true },
      )
      if (ok) {
        setOutreaches(data ?? [])
      }
    } catch {
      // Intentionally empty: a failed refresh leaves the previously loaded
      // rows in place, and the next page load reads the list again. Nothing
      // here is worth failing a completed send over. See above.
    }
  }

  // The list is SEEDED from `page.tsx` into `useState`, so it is only as
  // fresh as the last time this route's RSC ran — and returning here from
  // another route can be served from the client router cache without
  // re-running it. Door knocking is what exposed this: it leaves to whichever
  // hub the org belongs to, so a campaign the flow just created was missing
  // from this table exactly as it was from Win's.
  //
  // One GET on mount settles it, and costs the same whoever arrives. Fixed
  // here rather than at each departure for the reason `OutreachHubPage` gives
  // beside its own copy of this: a `router.refresh()` per exit is the same
  // fix written once per exit and forgotten on the next one.
  //
  // No settle flag, unlike Win's: the `?outreachId=` effect below resolves
  // against whatever rows are loaded and simply runs again when the refetch
  // lands. And no `.catch()`: `refetchOutreaches` already swallows both
  // failure levels.
  useEffect(() => {
    void refetchOutreaches()
    // Mount only: a refetch keyed on anything else would fire under the
    // drawer while the official is reading it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A chat card's send opens here on its own row's drawer. The seeded rows
  // are tried first and the mount refetch after, so a send made since this
  // route's RSC last ran still finds its row.
  const outreachIdParam = searchParams?.get('outreachId')
  const outreachDeepLinkRef = useRef<string | null>(null)
  useEffect(() => {
    // Cleared once the param is gone, so a later link to the same send (the
    // same chip pressed again from the chat dock) opens it again.
    if (!outreachIdParam) {
      outreachDeepLinkRef.current = null
      return
    }
    if (outreachDeepLinkRef.current === outreachIdParam) return
    const row = (outreaches ?? []).find(
      (candidate) => String(candidate.id) === outreachIdParam,
    )
    if (!row) return
    outreachDeepLinkRef.current = outreachIdParam
    router.replace('/dashboard/constituent-outreach', { scroll: false })
    if (isDrawerRow(row)) {
      setDrawerAction(null)
      setDetailsRow(row)
    }
  }, [outreachIdParam, outreaches, router])

  // The row menu, as on Win's hub: Duplicate, archive and the drawer's own
  // footer actions. Robocall is not a Serve channel, and texting only offers
  // Duplicate while its flag lets the official in.
  const queryClient = useQueryClient()
  const [duplicateText, setDuplicateText] = useState<OutreachDetail | null>(
    null,
  )
  const [duplicateSocial, setDuplicateSocial] = useState<OutreachDetail | null>(
    null,
  )
  const [duplicatePoll, setDuplicatePoll] = useState<{
    message: string
    question?: string
    imageUrl?: string
    listId?: number
  } | null>(null)
  const [duplicatePhoneBanking, setDuplicatePhoneBanking] = useState<{
    name: string
    script: string
    listId?: number
  } | null>(null)
  // Nothing on screen says a detail read is running, so a second press
  // would open the flow twice.
  const openingDuplicateRef = useRef(false)
  const canDuplicate = (row: HistoryRow) =>
    (row.outreachType === OUTREACH_TYPES.socialMedia &&
      row.status !== 'draft') ||
    row.outreachType === OUTREACH_TYPES.nativePhoneBanking ||
    (row.outreachType === OUTREACH_TYPES.nativeDoorKnocking &&
      row.status !== 'draft') ||
    (smsMounted &&
      row.outreachType === OUTREACH_TYPES.text &&
      !isManagedInviteRow(row) &&
      !row.civicPanel) ||
    (pollsMounted && row.outreachType === 'poll' && row.status !== 'draft') ||
    (emailMounted && isEmailRow(row))
  const handleDuplicate = (row: HistoryRow) => {
    if (!canDuplicate(row) || openingDuplicateRef.current) return
    // The map is its own page, which reads the campaign to copy by id.
    if (row.outreachType === OUTREACH_TYPES.nativeDoorKnocking) {
      showDetails(null)
      router.push(doorKnockingDuplicateHref(row.id))
      return
    }
    openingDuplicateRef.current = true
    showDetails(null)
    const failed = () => {
      openingDuplicateRef.current = false
      errorSnackbar("Couldn't duplicate this outreach. Please try again.")
    }
    if (isEmailRow(row)) {
      clientRequest('GET /v1/outreach/serve/email/:id', {
        id: String(row.id),
      }).then(({ data }) => {
        openingDuplicateRef.current = false
        if (!editsInFlow(data, emailLetterFlag.enabled)) {
          errorSnackbar("This email can't be copied here yet.")
          return
        }
        setEmailCopy(data)
      }, failed)
      return
    }
    fetchServeOutreachDetail(row.id).then((detail) => {
      seedOutreachDetail(detail)
      if (row.outreachType === OUTREACH_TYPES.socialMedia) {
        openingDuplicateRef.current = false
        setDuplicateSocial(detail)
        setSocialFlowOpen(true)
        return
      }
      if (row.outreachType === 'poll') {
        openingDuplicateRef.current = false
        setDuplicatePoll({
          message: detail.message ?? '',
          question: detail.script ?? undefined,
          imageUrl: detail.imageUrl ?? undefined,
          listId: detail.voterFileFilterId ?? undefined,
        })
        setPollFlowOpen(true)
        return
      }
      if (row.outreachType === OUTREACH_TYPES.text) {
        openingDuplicateRef.current = false
        // A Serve text keeps its composed send on `message`; `script` is
        // Win's column and stays empty here.
        setDuplicateText({ ...detail, script: detail.message ?? detail.script })
        setSmsFlowOpen(true)
        return
      }
      const openPhoneBanking = (script: string) => {
        openingDuplicateRef.current = false
        setDuplicatePhoneBanking({
          name: duplicateName(detail.name),
          script,
          listId: detail.voterFileFilterId ?? undefined,
        })
        setPhoneBankingFlowOpen(true)
      }
      const listId = detail.phoneBankingListId ?? detail.phoneBanking?.listId
      // A saved draft has no call list yet; its script is on the row.
      if (!listId) {
        openPhoneBanking(detail.script ?? '')
        return
      }
      clientRequest('GET /v1/phone-banking/lists/:id', {
        id: String(listId),
      }).then(({ data }) => openPhoneBanking(data.script ?? ''), failed)
    }, failed)
  }

  const footerActions = (row: HistoryRow) =>
    rowFooterActions({
      row,
      statusLabel: getHistoryStatusLabel(row, null, true),
      editMessageOn: false,
      peopleCalled: queryClient.getQueryData<OutreachDetail>(
        outreachDetailQueryKey(row.id),
      )?.phoneBanking?.peopleCalled,
    })
  const handleFooterAction = (row: HistoryRow, action: RowFooterAction) => {
    if (action.kind === 'resume') {
      void resumeDraftRow(row)
      return
    }
    if (action.kind === 'editInvite') {
      setInviteEdit(row)
      return
    }
    if (action.kind === 'continueCalling') {
      fetchServeOutreachDetail(row.id).then(
        (detail) => {
          const listId = detail.phoneBanking?.listId
          if (!listId) return
          router.push(
            `/dashboard/outreach/phone-banking/${listId}?outreachId=${row.id}`,
          )
        },
        () => errorSnackbar("Couldn't open this list. Please try again."),
      )
      return
    }
    setDrawerAction(action.kind)
    setDetailsRow(row)
  }

  // Door knocking archives a whole campaign through its own routes, so it
  // stays in the drawer.
  const copy = getOutreachHistoryCopy(true)
  const canArchive = (row: HistoryRow) => {
    if (row.outreachType === OUTREACH_TYPES.nativeDoorKnocking) return false
    if (row.archivedAt) return true
    const label = getHistoryStatusLabel(row, null, true)
    return label === 'Done' || label === 'Canceled'
  }
  const handleArchive = (row: HistoryRow) => {
    const archived = !row.archivedAt
    clientRequest('PATCH /v1/outreach/:id/archive', {
      id: String(row.id),
      archived,
    }).then(
      ({ data }) => {
        setOutreaches((current) =>
          current.map((o) =>
            o.id === row.id ? { ...o, archivedAt: data.archivedAt } : o,
          ),
        )
        void queryClient.invalidateQueries({
          queryKey: outreachDetailQueryPrefix,
        })
      },
      () => errorSnackbar(archived ? copy.archiveError : copy.restoreError),
    )
  }

  return (
    <div className="mx-auto w-full max-w-7xl p-4 lg:p-6">
      <ServeChannelCards
        onSocialClick={() => setSocialFlowOpen(true)}
        onPhoneBankingClick={() => setPhoneBankingFlowOpen(true)}
        // Undefined while the flag is off or still resolving, which is what
        // keeps the card out of the grid entirely.
        onSmsClick={smsMounted ? () => setSmsFlowOpen(true) : undefined}
        onPollClick={pollsMounted ? () => setPollFlowOpen(true) : undefined}
        onEmailClick={emailMounted ? () => setEmailFlowOpen(true) : undefined}
        // A navigation, not a flow: door knocking's create wizard is drawn
        // over its own map, which is a route rather than a drawer, and the map
        // is most of what the flow is for. `?create=1` so the card still opens
        // the wizard like the other two cards open theirs, rather than landing
        // on the rail and asking for one more press.
        onDoorKnockingClick={() =>
          router.push('/dashboard/door-knocking?create=1&source=outreach_page')
        }
      />
      <SocialFlow
        open={socialFlowOpen}
        onClose={() => {
          setSocialFlowOpen(false)
          setSocialPrefill(null)
          setSocialResumeDraft(null)
          setDuplicateSocial(null)
        }}
        onSaved={handleSocialSaved}
        savesDrafts
        resumeDraft={socialResumeDraft}
        duplicateOf={duplicateSocial}
        onDraftSaved={refetchOutreaches}
        surface={SERVE_SOCIAL_SURFACE}
        prefill={socialPrefill ?? undefined}
        source={
          duplicateSocial
            ? 'duplicate'
            : socialResumeDraft
              ? 'draft'
              : 'outreach_page'
        }
      />
      <PhoneBankingFlow
        open={phoneBankingFlowOpen}
        onClose={() => {
          setPhoneBankingFlowOpen(false)
          // Spent on close, so pressing the tile afterwards opens a plain
          // flow rather than silently reusing the follow-up audience.
          setFollowUpListId(undefined)
          setPhoneBankingResumeDraft(null)
          setDuplicatePhoneBanking(null)
        }}
        onSaved={handlePhoneBankingSaved}
        savesDrafts
        resumeDraft={phoneBankingResumeDraft}
        onDraftSaved={refetchOutreaches}
        surface={SERVE_PHONE_BANKING_SURFACE}
        initialScript={duplicatePhoneBanking?.script}
        initialName={duplicatePhoneBanking?.name}
        preselectedListId={duplicatePhoneBanking?.listId ?? followUpListId}
        source={
          duplicatePhoneBanking
            ? 'duplicate'
            : phoneBankingResumeDraft
              ? 'draft'
              : 'outreach_page'
        }
      />
      {/* Mounted only behind the flag, not merely rendered closed: with the
          flag off there is no flow in the tree at all, so no Serve SMS
          request can be reached from this page by any route. No
          `tcrCompliance` — 10DLC registration is a candidate committee's
          obligation and a Serve org has none, which is why
          SERVE_SMS_SURFACE drops the paid_for_by standards rule too. */}
      {smsMounted && (
        <SmsFlow
          open={smsFlowOpen}
          onClose={() => {
            setSmsFlowOpen(false)
            setSmsResumeDraft(null)
            setDuplicateText(null)
          }}
          onScheduled={refetchOutreaches}
          resumeDraft={smsResumeDraft}
          {...smsCardContext(smsResumeDraft)}
          onDraftSaved={refetchOutreaches}
          surface={SERVE_SMS_SURFACE}
          duplicateOf={duplicateText}
          source={
            smsResumeDraft
              ? 'draft'
              : duplicateText
                ? 'duplicate'
                : 'outreach_page'
          }
        />
      )}
      {inviteDraft && (
        <ManagedPanelInviteFlow
          key={inviteDraft.id}
          savedDraft={inviteDraft}
          source="draft"
          onSetUp={() => {
            setInviteDraft(null)
            void refetchOutreaches()
          }}
          onClose={() => {
            setInviteDraft(null)
            void refetchOutreaches()
          }}
        />
      )}
      {inviteEdit && (
        <ManagedPanelInviteFlow
          key={`edit-${inviteEdit.id}`}
          savedDraft={null}
          source="outreach_page"
          edit={{
            outreachId: inviteEdit.id,
            message: inviteEdit.message ?? '',
          }}
          onSetUp={() => {
            setInviteEdit(null)
            void refetchOutreaches()
          }}
          onClose={() => setInviteEdit(null)}
        />
      )}
      {emailMounted && (
        <EmailFlow
          open={emailFlowOpen}
          onClose={() => {
            setEmailFlowOpen(false)
            void refetchOutreaches()
          }}
          surface={SERVE_EMAIL_SURFACE}
        />
      )}
      {emailCopy && (
        <EmailFlow
          key={`copy-${emailCopy.id}`}
          open
          onClose={() => {
            setEmailCopy(null)
            void refetchOutreaches()
          }}
          surface={SERVE_EMAIL_SURFACE}
          duplicateOf={emailCopy}
        />
      )}
      {emailDraft && (
        <EmailFlow
          key={emailDraft.id}
          open
          onClose={() => {
            setEmailDraft(null)
            void refetchOutreaches()
          }}
          surface={SERVE_EMAIL_SURFACE}
          draft={emailDraft}
        />
      )}
      {pollsMounted && (
        <PollFlow
          open={pollFlowOpen}
          onClose={() => {
            setPollFlowOpen(false)
            setPollResumeDraft(null)
            setDuplicatePoll(null)
          }}
          onScheduled={refetchOutreaches}
          savesDrafts
          resumeDraft={pollResumeDraft}
          duplicateOf={duplicatePoll}
          onDraftSaved={refetchOutreaches}
          source={
            pollResumeDraft
              ? 'draft'
              : duplicatePoll
                ? 'duplicate'
                : 'outreach_page'
          }
        />
      )}
      <OutreachHistoryTable
        rows={outreaches ?? []}
        onRowClick={showDetails}
        rowClickable={isDrawerRow}
        detailFetcher={fetchServeOutreachDetail}
        isServe
        rowActions={{
          footerActions,
          onFooterAction: handleFooterAction,
          canDuplicate,
          onDuplicate: handleDuplicate,
          canArchive,
          onArchive: handleArchive,
        }}
      />
      <OutreachDetailsDrawer
        row={detailsRow}
        onOpenChange={(open) => {
          if (!open) showDetails(null)
        }}
        initialAction={drawerAction}
        onDuplicate={
          detailsRow && canDuplicate(detailsRow) ? handleDuplicate : undefined
        }
        detailFetcher={fetchServeOutreachDetail}
        isServe
        onResumeDraft={(row) => void resumeDraftRow(row)}
        onEditInvite={setInviteEdit}
        onDraftDeleted={refetchOutreaches}
        onCallFollowUpList={(listId) => {
          // Close the drawer first: the flow is a full-screen sheet, and two
          // stacked sheets is the thing the CRM's own drawers avoid.
          showDetails(null)
          setFollowUpListId(listId)
          setPhoneBankingFlowOpen(true)
        }}
      />
    </div>
  )
}

const ConstituentOutreachPage = ({
  pathname,
  outreaches = [],
}: ConstituentOutreachPageProps): React.JSX.Element => {
  return (
    <OutreachProvider initValue={outreaches}>
      <DashboardLayout
        pathname={pathname}
        showAlert={false}
        wrapperClassName="!p-0"
        navHeader={{
          icon: 'megaphone',
          label: NAV_LABELS.constituentOutreach,
        }}
      >
        <ConstituentOutreachContent />
      </DashboardLayout>
    </OutreachProvider>
  )
}

export default ConstituentOutreachPage
