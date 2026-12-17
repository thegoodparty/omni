'use client'
import { useQueryClient } from '@tanstack/react-query'

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useRouter } from 'next/navigation'
import DashboardLayout from 'app/dashboard/shared/DashboardLayout'
import { NAV_LABELS } from 'app/dashboard/shared/navLabels'
import {
  OutreachProvider,
  useOutreach,
  type Outreach,
} from 'app/dashboard/outreach/hooks/OutreachContext'
import {
  OutreachComposeDeepLink,
  type ComposeRequest,
} from 'app/dashboard/outreach/components/OutreachComposeDeepLink'
import { clientRequest } from 'gpApi/typed-request'
import { OUTREACH_TYPES } from 'app/dashboard/outreach/constants'
import {
  doorKnockingDraftHref,
  trackDoorKnockingDraftResumed,
} from 'app/dashboard/outreach/v2/doorKnockingDraft'
import type { OutreachType } from 'gpApi/types/outreach.types'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  outreachChannel,
  outreachEventProps,
  type OutreachFlowSource,
} from 'app/dashboard/outreach/util/outreachAnalytics'
import { useSingleEffect } from '@shared/hooks/useSingleEffect'
import { useMembershipState } from 'app/dashboard/shared/membership/useMembershipState'
import { useWinEmailOutreachFlag } from 'app/shared/experiments/winEmailOutreachFlag'
import type { Campaign, TcrCompliance } from 'helpers/types'
import type {
  OutreachDetail,
  RecommendedListVariant,
} from '@goodparty_org/contracts'
import { ChannelTileGrid } from './ChannelTileGrid'
import { OutreachHistoryTable } from './OutreachHistoryTable'
import { OutreachDetailsDrawer } from './OutreachDetailsDrawer'
import { SocialFlow } from './social/SocialFlow'
import { RobocallFlow } from './robocall/RobocallFlow'
import { PhoneBankingFlow } from './phone-banking/PhoneBankingFlow'
import { SmsFlow } from './sms/SmsFlow'
import {
  fetchOutreachDetail,
  outreachDetailQueryKey,
  outreachDetailQueryPrefix,
  useSeedOutreachDetail,
} from './useOutreachDetail'
import {
  getHistoryStatusLabel,
  isEmailRow,
  type HistoryRow,
} from './historyStatus.util'
import { doorKnockingDuplicateHref, duplicateName } from './duplicateOutreach'
import {
  rowFooterActions,
  type DrawerAction,
  type RowFooterAction,
} from './listDetails/rowFooterActions'
import { useWinSmsPreviewEditFlag } from 'app/shared/experiments/winSmsPreviewEditFlag'
import { getOutreachHistoryCopy } from './outreachHistoryCopy'
import { useSnackbar } from 'helpers/useSnackbar'
import { emailDraftHref, emailDuplicateHref } from './email/emailFlow.util'
import type { AudiencePreselect } from './audiencePreselect'
import { DRAFT_FOOTER_LABELS } from './listDetails/footerMode'
import { flowSourceFromCompose } from 'app/dashboard/outreach/util/composeOutreachHref.util'

// The two channels that can hold a saved draft, and the row types that
// resume into each. A draft row is the campaign's way back into the flow
// that saved it.
type DraftChannel = 'text' | 'robocall'
const DRAFT_CHANNELS: Partial<Record<string, DraftChannel>> = {
  text: 'text',
  p2p: 'text',
  robocall: 'robocall',
}

type DuplicateChannel = DraftChannel | 'phoneBanking'

// Analytics reports the gate's channel vocabulary, so the hub's own name
// for the text channel is translated rather than reported as a third one.
const GATE_CHANNEL: Record<DraftChannel, string> = {
  text: 'sms',
  robocall: 'robocall',
}

// Where the resume was pressed: the channel tile, a draft row in the
// history, or a `?compose=` arrival.
type ResumeSource = 'tile' | 'row' | 'deep_link'

export interface OutreachHubPageProps {
  pathname: string
  campaign: Campaign
  outreaches?: Outreach[]
  tcrCompliance?: TcrCompliance
  preselectedListId?: number
  // ?recommended= off a voter data page recommended card: a recommendation
  // not saved yet, which the chosen flow's audience step saves.
  preselectedRecommendedVariant?: RecommendedListVariant
  // ?outreachId= deep link (activity feed "View outreach"): in the v2 hub it
  // opens the details drawer instead of highlighting a table row.
  initialOutreachId?: number
}

const OutreachHubContent = ({
  campaign,
  tcrCompliance,
  preselectedListId,
  preselectedRecommendedVariant,
  initialOutreachId,
}: Pick<
  OutreachHubPageProps,
  | 'campaign'
  | 'tcrCompliance'
  | 'preselectedListId'
  | 'preselectedRecommendedVariant'
  | 'initialOutreachId'
>) => {
  const router = useRouter()
  const [outreaches, setOutreaches] = useOutreach()
  // The tile is the treatment surface, so exposure is tracked. Until the flag
  // resolves the grid is the five-tile one.
  const { ready: emailReady, enabled: emailEnabled } = useWinEmailOutreachFlag()
  const { state: membership } = useMembershipState()
  const historyRows = useMemo(() => outreaches ?? [], [outreaches])
  const [detailsRow, setDetailsRow] = useState<HistoryRow | null>(null)
  // The footer action a row's menu opened the drawer on, if any.
  const [drawerAction, setDrawerAction] = useState<DrawerAction | null>(null)
  const [socialFlowOpen, setSocialFlowOpen] = useState(false)
  const [robocallFlowOpen, setRobocallFlowOpen] = useState(false)
  const [phoneBankingFlowOpen, setPhoneBankingFlowOpen] = useState(false)
  // The audience the tile click handed over (a ?listId= or ?recommended=
  // deep link the grid spent on hand-off) — set per open and cleared on
  // close, so a later open without one starts clean.
  const [tilePreselect, setTilePreselect] = useState<AudiencePreselect | null>(
    null,
  )
  const [smsFlowOpen, setSmsFlowOpen] = useState(false)
  // A saved draft the candidate is picking back up: the SMS flow opens on it
  // instead of starting a new text. Cleared on close, like tilePreselect.
  const [resumeDraft, setResumeDraft] = useState<OutreachDetail | null>(null)
  // The robocall sibling of the above — the two channels keep separate rows,
  // and a campaign can hold one draft of each.
  const [robocallResumeDraft, setRobocallResumeDraft] =
    useState<OutreachDetail | null>(null)
  // A paid campaign's saved social post or call list, reopened from its row.
  const [socialResumeDraft, setSocialResumeDraft] =
    useState<OutreachDetail | null>(null)
  const [phoneBankingResumeDraft, setPhoneBankingResumeDraft] =
    useState<OutreachDetail | null>(null)
  // Which gesture resumed the draft. The drawer's own CTA already made the
  // Pro pitch, so it opens the wizard directly; a tile or deep link lands on
  // the pause screen first.
  const [resumeSource, setResumeSource] = useState<ResumeSource | null>(null)
  // Seeds a `?compose=` deep link handed over (a tracker/manager task's due
  // date, Know Your Opponent's suggested message, a CRM list). Held per open
  // and cleared on close, so a later tile click starts clean.
  const [composeSeeds, setComposeSeeds] = useState<ComposeRequest | null>(null)
  // A sent or scheduled outreach the candidate is copying: the flow for its
  // channel opens on a new campaign seeded from it. Cleared on close.
  const [duplicateText, setDuplicateText] = useState<OutreachDetail | null>(
    null,
  )
  const [duplicateSocial, setDuplicateSocial] = useState<OutreachDetail | null>(
    null,
  )
  const [duplicateRobocall, setDuplicateRobocall] =
    useState<OutreachDetail | null>(null)
  const [duplicatePhoneBanking, setDuplicatePhoneBanking] = useState<{
    name: string
    script: string
    listId?: number
  } | null>(null)
  const { errorSnackbar } = useSnackbar()
  const seedOutreachDetail = useSeedOutreachDetail()
  const queryClient = useQueryClient()

  // Nothing on screen says a detail read is running, so a second press
  // while one is in flight would open the flow twice (or on the wrong
  // channel). Ignored until it settles.
  const openingChannelRef = useRef(false)

  // A free campaign keeps one draft per channel, so a tile reopens it. A paid
  // one can hold several, so a tile always starts a new send and each draft
  // reopens from its own row. Membership loads after the campaign, and a
  // deep link can open a flow before it lands, so until then the campaign's
  // own Pro flag (the one gp-api caps drafts by) answers.
  const keepsOneDraft = membership
    ? membership.tier === 'free'
    : !campaign.isPro
  const channelDraft = useCallback(
    (channel: DraftChannel) =>
      keepsOneDraft
        ? historyRows.find(
            (o) =>
              o.status === 'draft' &&
              DRAFT_CHANNELS[o.outreachType ?? ''] === channel,
          )
        : undefined,
    [historyRows, keepsOneDraft],
  )

  // Opening a resumable channel, with the campaign's saved draft of it if
  // there is one. The flow resumes from the DETAIL, not the row, so it opens
  // once that read lands; a failed read opens a new campaign rather than a
  // dead end, and the saved row is still there to try again from. The tile,
  // the compose deep link and a draft-row click share this, so none of them
  // owns the fetch.
  const openChannel = useCallback(
    (
      channel: DraftChannel,
      source: ResumeSource,
      // Only a saved draft: a payment-failed robocall resumes from its own
      // drawer, so the tile and deep links stay free to start a new call.
      row: HistoryRow | undefined = channelDraft(channel),
    ) => {
      if (openingChannelRef.current) return
      const openWith = (draft: OutreachDetail | null) => {
        openingChannelRef.current = false
        setResumeSource(draft ? source : null)
        if (draft) {
          // The shared outreach payload, so drafts count with the sends they
          // become; `channel` and `source` stay for the charts built on them.
          trackEvent(EVENTS.Outreach.Draft.Resumed, {
            ...outreachEventProps({
              channel: outreachChannel(draft.outreachType),
              isServe: false,
              outreachCampaignId: draft.id,
              ...(draft.name ? { campaignName: draft.name } : {}),
              ...(draft.voterFileFilterId
                ? { listId: draft.voterFileFilterId }
                : {}),
              ...(draft.plannedRecipientCount
                ? { recipientCount: draft.plannedRecipientCount }
                : {}),
            }),
            channel: GATE_CHANNEL[channel],
            source,
          })
        }
        if (channel === 'text') {
          setResumeDraft(draft)
          setSmsFlowOpen(true)
          return
        }
        setRobocallResumeDraft(draft)
        setRobocallFlowOpen(true)
      }
      if (!row) {
        openWith(null)
        return
      }
      openingChannelRef.current = true
      fetchOutreachDetail(row.id).then(
        (detail) => {
          // The drawer and the history table's own metric read the same
          // detail — seed it so neither refetches what the resume just paid
          // for.
          seedOutreachDetail(detail)
          openWith(detail)
        },
        () => openWith(null),
      )
    },
    [channelDraft, seedOutreachDetail],
  )

  // Every row opens the drawer. A draft row's drawer footer is the way back
  // into the flow that saved it (design: the `verify` footer's "Upgrade to
  // Pro" / "Start verification" / "Enter your PIN"), through the same
  // openChannel the tile and the deep link use.
  const handleRowClick = (row: HistoryRow) => {
    setDrawerAction(null)
    setDetailsRow(row)
  }
  // Social and phone banking drafts are a paid campaign's, kept several to a
  // type, so only their own row reopens them; a tile always starts anew.
  const openFlowDraft = (row: HistoryRow) => {
    if (openingChannelRef.current) return
    openingChannelRef.current = true
    fetchOutreachDetail(row.id).then(
      (detail) => {
        openingChannelRef.current = false
        seedOutreachDetail(detail)
        const social = detail.outreachType === 'socialMedia'
        trackEvent(EVENTS.Outreach.Draft.Resumed, {
          ...outreachEventProps({
            channel: outreachChannel(detail.outreachType),
            isServe: false,
            outreachCampaignId: detail.id,
            ...(detail.name ? { campaignName: detail.name } : {}),
          }),
          channel: social ? 'social' : 'phone-bank',
          source: 'row',
        })
        if (social) {
          setSocialResumeDraft(detail)
          setSocialFlowOpen(true)
          return
        }
        setPhoneBankingResumeDraft(detail)
        setPhoneBankingFlowOpen(true)
      },
      () => {
        openingChannelRef.current = false
      },
    )
  }

  const handleResumeDraft = (row: HistoryRow) => {
    // Email's flow is its own page, which loads the draft by id.
    if (isEmailRow(row)) {
      router.push(emailDraftHref(row.id))
      return
    }
    // So is door knocking's: its map page reads the draft and reopens it.
    if (row.outreachType === OUTREACH_TYPES.nativeDoorKnocking) {
      trackDoorKnockingDraftResumed(row, false)
      router.push(doorKnockingDraftHref(row.id))
      return
    }
    if (
      row.outreachType === 'socialMedia' ||
      row.outreachType === 'nativePhoneBanking'
    ) {
      openFlowDraft(row)
      return
    }
    const channel = DRAFT_CHANNELS[row.outreachType ?? '']
    if (channel) openChannel(channel, 'row', row)
  }

  // Duplicate opens the row's channel flow on a new campaign seeded from the
  // row's list, name and content. The send date is never copied. Text and
  // robocall seed from the outreach detail; phone banking's script lives on
  // its call list.
  const duplicateChannel = (row: HistoryRow): DuplicateChannel | null => {
    const type = row.outreachType ?? ''
    if (type === OUTREACH_TYPES.nativePhoneBanking) return 'phoneBanking'
    const channel = DRAFT_CHANNELS[type]
    // A free campaign holds one draft per channel, so a second text or call
    // can't be started while that draft stands.
    if (!channel || channelDraft(channel)) return null
    return channel
  }
  const canDuplicate = (row: HistoryRow) =>
    isEmailRow(row)
      ? emailReady && emailEnabled
      : ((row.outreachType === OUTREACH_TYPES.socialMedia ||
          row.outreachType === OUTREACH_TYPES.nativeDoorKnocking) &&
          row.status !== 'draft') ||
        duplicateChannel(row) !== null
  const handleDuplicate = (row: HistoryRow) => {
    // Email's flow is its own page, which reads the send to copy by id.
    if (isEmailRow(row)) {
      if (!canDuplicate(row)) return
      setDetailsRow(null)
      setDrawerAction(null)
      router.push(emailDuplicateHref(row.id))
      return
    }
    if (row.outreachType === OUTREACH_TYPES.nativeDoorKnocking) {
      if (!canDuplicate(row)) return
      setDetailsRow(null)
      setDrawerAction(null)
      router.push(doorKnockingDuplicateHref(row.id))
      return
    }
    if (row.outreachType === OUTREACH_TYPES.socialMedia) {
      if (openingChannelRef.current) return
      openingChannelRef.current = true
      setDetailsRow(null)
      setDrawerAction(null)
      fetchOutreachDetail(row.id).then(
        (detail) => {
          openingChannelRef.current = false
          seedOutreachDetail(detail)
          setDuplicateSocial(detail)
          setSocialFlowOpen(true)
        },
        () => {
          openingChannelRef.current = false
          errorSnackbar("Couldn't duplicate this outreach. Please try again.")
        },
      )
      return
    }
    const channel = duplicateChannel(row)
    if (!channel || openingChannelRef.current) return
    openingChannelRef.current = true
    setDetailsRow(null)
    setDrawerAction(null)
    const failed = () => {
      openingChannelRef.current = false
      errorSnackbar("Couldn't duplicate this outreach. Please try again.")
    }
    fetchOutreachDetail(row.id).then((detail) => {
      seedOutreachDetail(detail)
      if (channel === 'phoneBanking') {
        const listId = detail.phoneBankingListId ?? detail.phoneBanking?.listId
        // A saved draft has no call list yet; its script is on the row.
        if (!listId) {
          openingChannelRef.current = false
          setDuplicatePhoneBanking({
            name: duplicateName(detail.name),
            script: detail.script ?? '',
            listId: detail.voterFileFilterId ?? undefined,
          })
          setPhoneBankingFlowOpen(true)
          return
        }
        clientRequest('GET /v1/phone-banking/lists/:id', {
          id: String(listId),
        }).then(({ data }) => {
          openingChannelRef.current = false
          setDuplicatePhoneBanking({
            name: duplicateName(detail.name),
            script: data.script ?? '',
            listId: detail.voterFileFilterId ?? undefined,
          })
          setPhoneBankingFlowOpen(true)
        }, failed)
        return
      }
      openingChannelRef.current = false
      if (channel === 'text') {
        setDuplicateText(detail)
        setSmsFlowOpen(true)
        return
      }
      setDuplicateRobocall(detail)
      setRobocallFlowOpen(true)
    }, failed)
  }

  // A row's drawer footer actions, from its menu. One that leaves the page
  // (a draft's way forward, Continue calling) runs straight away; one with a
  // confirm or a sheet opens the drawer with it already up, so the drawer's
  // own dialog, rules and errors handle it.
  const { enabled: editMessageOn } = useWinSmsPreviewEditFlag(false)
  const footerActions = (row: HistoryRow) =>
    rowFooterActions({
      row,
      statusLabel: getHistoryStatusLabel(row, membership),
      editMessageOn,
      peopleCalled: queryClient.getQueryData<OutreachDetail>(
        outreachDetailQueryKey(row.id),
      )?.phoneBanking?.peopleCalled,
    })
  const handleFooterAction = (row: HistoryRow, action: RowFooterAction) => {
    if (action.kind === 'resume') {
      handleResumeDraft(row)
      return
    }
    // The civic panel is Serve's alone.
    if (action.kind === 'editInvite') return
    if (action.kind === 'continueCalling') {
      fetchOutreachDetail(row.id).then(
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

  // Archive and restore straight from a row. Door knocking archives a whole
  // campaign through its own routes, so it stays in the drawer.
  const copy = getOutreachHistoryCopy(false)
  const canArchive = (row: HistoryRow) => {
    if (row.outreachType === OUTREACH_TYPES.nativeDoorKnocking) return false
    if (row.archivedAt) return true
    const label = getHistoryStatusLabel(row, membership)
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

  // The deep link resolves the params and the channel gate; opening the right
  // flow is the hub's job, since it owns the one mount of each.
  // Texting and robocall go through openChannel, so an arrival on a channel
  // the campaign already holds a draft for resumes it rather than starting a
  // second campaign the server would refuse.
  const handleCompose = useCallback(
    (request: ComposeRequest) => {
      setComposeSeeds(request)
      if (request.type === OUTREACH_TYPES.text) {
        openChannel('text', 'deep_link')
        return
      }
      if (request.type === OUTREACH_TYPES.phoneBanking) {
        setPhoneBankingFlowOpen(true)
        return
      }
      if (request.type === OUTREACH_TYPES.socialMedia) {
        setSocialFlowOpen(true)
        return
      }
      openChannel('robocall', 'deep_link')
    },
    [openChannel],
  )

  // Same lookup `openChannel` runs, so the deep link's create event can say
  // the arrival is a resume rather than a new campaign.
  const resumesDraft = useCallback(
    (type: OutreachType) => {
      const channel = DRAFT_CHANNELS[type]
      return Boolean(channel && channelDraft(channel))
    },
    [channelDraft],
  )

  // Where the open flow was started from, for its stage events and its Pro
  // gate. A compose link names its own surface; otherwise it was a tile.
  const composeFlowSource: OutreachFlowSource = composeSeeds
    ? flowSourceFromCompose(composeSeeds.source)
    : 'outreach_page'
  // Texting and robocall can also open off a saved draft's row. Read only
  // for those two: `resumeSource` is not cleared on close, so another
  // channel's tile would inherit a stale row.
  const draftFlowSource: OutreachFlowSource =
    !composeSeeds && resumeSource === 'row' ? 'draft' : composeFlowSource
  // The drawer footer is the one resume with a button behind it.
  const resumeCta = resumeSource === 'row' ? DRAFT_FOOTER_LABELS.pro : undefined
  const smsFlowSource: OutreachFlowSource = duplicateText
    ? 'duplicate'
    : draftFlowSource
  const robocallFlowSource: OutreachFlowSource = duplicateRobocall
    ? 'duplicate'
    : draftFlowSource
  const phoneBankingFlowSource: OutreachFlowSource = duplicatePhoneBanking
    ? 'duplicate'
    : phoneBankingResumeDraft
      ? 'draft'
      : composeFlowSource

  // The save response is the created row: seed the detail cache (so the
  // drawer and the "N platforms" metric never refetch it) and prepend it to
  // the history without a list refetch.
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

  // The phone-banking create response is the list, not a full OutreachDetail
  // (unlike social's save) — no detail to seed, just enough to prepend a row
  // so the history table doesn't stay stale until the next full load.
  // Status is in_progress (not completed) to match what
  // phoneBankingList.service.ts actually creates — historyStatus.util.ts
  // maps that to "In progress" for the native channels.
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

  // A scheduled send only exists after a refetch (SMS finalizes server-side; a
  // robocall's pay step authorizes/defers and its spine flips to pending), so
  // the sending flows call this on their onScheduled to refresh the history
  // list without a page reload.
  const refetchOutreaches = async () => {
    const { data } = await clientRequest('GET /v1/outreach', {})
    setOutreaches(data ?? [])
    // A flow that saved over a draft changed its detail too; the drawer
    // would otherwise keep the copy it read before.
    void queryClient.invalidateQueries({ queryKey: outreachDetailQueryPrefix })
  }

  // The list is SEEDED from a server component into `useState`, so it is a
  // snapshot of whenever this route's RSC last ran — and returning here from
  // another route can be served from the client router cache without
  // re-running it. Anything written while away is then missing: a campaign
  // the door-knocking flow just created does not appear in Active campaigns,
  // and a `?outreachId=` deep link to it finds nothing to open.
  //
  // One GET on mount settles all of it, and costs the same whoever arrives.
  // Fixing it here rather than at each caller is deliberate: every path back
  // has the problem, so a `router.refresh()` per departure would be the same
  // fix written once per exit and forgotten on the next one.
  const [listSettled, setListSettled] = useState(false)
  useEffect(() => {
    let cancelled = false
    // Settled only on success. A failed GET leaves the seeded snapshot, which
    // cannot resolve a campaign made while away, so the deep link below holds
    // its param rather than spending it; a reload retries it.
    void refetchOutreaches()
      .then(() => {
        if (!cancelled) setListSettled(true)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
    // Mount only: a refetch keyed on anything else would fire under the
    // drawer while the candidate is reading it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Consume-once (ENG-10769 conventions): strip the param, open the drawer
  // if the id resolves; the ref keeps an already-consumed id from reopening
  // while still accepting a new deep link arriving while mounted.
  //
  // **Held until the list above has settled.** The id used to be marked
  // consumed BEFORE the lookup, so a link to a row the seeded snapshot did
  // not carry spent the param and could never open — which is exactly the
  // campaign a candidate has this second created. Waiting costs one round
  // trip on a deep link and nothing on an ordinary visit; giving up after
  // it is what keeps a genuinely dead id from retrying forever.
  const consumedOutreachIdRef = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (
      !listSettled ||
      initialOutreachId === undefined ||
      initialOutreachId === consumedOutreachIdRef.current
    ) {
      return
    }
    consumedOutreachIdRef.current = initialOutreachId
    router.replace('/dashboard/outreach', { scroll: false })
    const row = outreaches?.find((o) => o.id === initialOutreachId)
    if (row) {
      setDrawerAction(null)
      setDetailsRow(row)
    }
  }, [listSettled, initialOutreachId, outreaches, router])

  return (
    <div className="mx-auto w-full max-w-7xl p-4 lg:p-6">
      <ChannelTileGrid
        preselectedListId={preselectedListId}
        preselectedRecommendedVariant={preselectedRecommendedVariant}
        onCreateSocial={() => setSocialFlowOpen(true)}
        onCreateSms={(preselect) => {
          setTilePreselect(preselect ?? null)
          openChannel('text', 'tile')
        }}
        onCreateRobocall={(preselect) => {
          setTilePreselect(preselect ?? null)
          openChannel('robocall', 'tile')
        }}
        onCreatePhoneBanking={(preselect) => {
          setTilePreselect(preselect ?? null)
          setPhoneBankingFlowOpen(true)
        }}
        onCreateEmail={
          emailReady && emailEnabled
            ? () => router.push('/dashboard/outreach/email')
            : undefined
        }
      />
      <SocialFlow
        open={socialFlowOpen}
        onClose={() => {
          setSocialFlowOpen(false)
          setComposeSeeds(null)
          setSocialResumeDraft(null)
          setDuplicateSocial(null)
        }}
        onSaved={handleSocialSaved}
        savesDrafts={!keepsOneDraft}
        resumeDraft={socialResumeDraft}
        duplicateOf={duplicateSocial}
        onDraftSaved={refetchOutreaches}
        prefill={composeSeeds?.socialPrefill}
        tracker={composeSeeds?.tracker}
        source={
          duplicateSocial
            ? 'duplicate'
            : socialResumeDraft
              ? 'draft'
              : composeFlowSource
        }
      />
      <RobocallFlow
        open={robocallFlowOpen}
        onClose={() => {
          setRobocallFlowOpen(false)
          setComposeSeeds(null)
          setTilePreselect(null)
          setRobocallResumeDraft(null)
          setDuplicateRobocall(null)
        }}
        onScheduled={refetchOutreaches}
        resumeDraft={robocallResumeDraft}
        duplicateOf={duplicateRobocall}
        resumeStartsOnWizard={resumeSource === 'row'}
        resumeCta={resumeCta}
        campaignPlanDueDate={composeSeeds?.due}
        tracker={composeSeeds?.tracker}
        source={robocallFlowSource}
        preselectedListId={composeSeeds?.listId ?? tilePreselect?.listId}
        preselectedRecommendedVariant={
          composeSeeds?.recommendedVariant ?? tilePreselect?.recommendedVariant
        }
      />
      <PhoneBankingFlow
        open={phoneBankingFlowOpen}
        onClose={() => {
          setPhoneBankingFlowOpen(false)
          setComposeSeeds(null)
          setTilePreselect(null)
          setPhoneBankingResumeDraft(null)
          setDuplicatePhoneBanking(null)
        }}
        onSaved={handlePhoneBankingSaved}
        savesDrafts={!keepsOneDraft}
        resumeDraft={phoneBankingResumeDraft}
        onDraftSaved={refetchOutreaches}
        tracker={composeSeeds?.tracker}
        source={phoneBankingFlowSource}
        initialScript={duplicatePhoneBanking?.script}
        initialName={duplicatePhoneBanking?.name}
        preselectedListId={
          duplicatePhoneBanking?.listId ??
          composeSeeds?.listId ??
          tilePreselect?.listId
        }
        preselectedRecommendedVariant={
          composeSeeds?.recommendedVariant ?? tilePreselect?.recommendedVariant
        }
      />
      <SmsFlow
        open={smsFlowOpen}
        onClose={() => {
          setSmsFlowOpen(false)
          setComposeSeeds(null)
          setTilePreselect(null)
          setResumeDraft(null)
          setDuplicateText(null)
        }}
        onScheduled={refetchOutreaches}
        resumeDraft={resumeDraft}
        duplicateOf={duplicateText}
        resumeStartsOnWizard={resumeSource === 'row'}
        resumeCta={resumeCta}
        tcrCompliance={tcrCompliance}
        campaignPlanDueDate={composeSeeds?.due}
        tracker={composeSeeds?.tracker}
        source={smsFlowSource}
        initialScript={composeSeeds?.script}
        preselectedListId={composeSeeds?.listId ?? tilePreselect?.listId}
        preselectedRecommendedVariant={
          composeSeeds?.recommendedVariant ?? tilePreselect?.recommendedVariant
        }
      />
      <Suspense>
        <OutreachComposeDeepLink
          onCompose={handleCompose}
          resumesDraft={resumesDraft}
        />
      </Suspense>
      <OutreachHistoryTable
        rows={historyRows}
        onRowClick={handleRowClick}
        membership={membership}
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
          if (!open) {
            setDetailsRow(null)
            setDrawerAction(null)
          }
        }}
        initialAction={drawerAction}
        membership={membership}
        onResumeDraft={handleResumeDraft}
        onDraftDeleted={refetchOutreaches}
        onDuplicate={
          detailsRow && canDuplicate(detailsRow) ? handleDuplicate : undefined
        }
      />
    </div>
  )
}

export const OutreachHubPage = ({
  pathname,
  campaign,
  outreaches = [],
  tcrCompliance,
  preselectedListId,
  preselectedRecommendedVariant,
  initialOutreachId,
}: OutreachHubPageProps) => {
  useSingleEffect(() => {
    trackEvent(EVENTS.Outreach.ViewAccessed, { surface: 'v2' })
  }, [])

  return (
    <OutreachProvider initValue={outreaches}>
      <DashboardLayout
        pathname={pathname}
        campaign={campaign}
        navHeader={{ label: NAV_LABELS.voterOutreach }}
      >
        <OutreachHubContent
          {...{
            campaign,
            tcrCompliance,
            preselectedListId,
            preselectedRecommendedVariant,
            initialOutreachId,
          }}
        />
      </DashboardLayout>
    </OutreachProvider>
  )
}
