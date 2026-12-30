'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  OutreachReceipt,
  PhoneBankCallOutcome,
  PhoneBankingOutreachDetail,
} from '@goodparty_org/contracts'
import { PRICE_PER_TEXT, SMS_REVIEW_RULE_COPY } from '@goodparty_org/contracts'
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertTitle,
  Button,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EllipsisVerticalIcon,
  IconButton,
  Overline,
  PhoneMessagePreview,
  Progress,
  StatusText,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@styleguide'
import {
  ArchiveIcon,
  CalendarIcon,
  CheckCircleIcon,
  CircleAlertIcon,
  CircleSlashIcon,
  ClockIcon,
  CopyIcon,
  CreditCardIcon,
  DollarSignIcon,
  DoorOpenIcon,
  FileTextIcon,
  HashIcon,
  ListChecksIcon,
  Loader2Icon,
  MessageSquareOffIcon,
  PencilIcon,
  RadioIcon,
  ReceiptIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserMinusIcon,
  UsersRoundIcon,
} from '@styleguide/components/ui/icons'
import { useSnackbar } from 'helpers/useSnackbar'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  outreachChannel,
  outreachEventProps,
} from 'app/dashboard/outreach/util/outreachAnalytics'
import { useWinSmsPreviewEditFlag } from 'app/shared/experiments/winSmsPreviewEditFlag'
import { SmsTestSendForm } from './sms/SmsTestSendForm'
import { useIssueCaptureFlag } from 'app/shared/experiments/issueCaptureFlag'
import { reportQueryOptions } from 'app/dashboard/issue-capture/[outreachId]/queries'
import type { VoterFileFilters } from 'helpers/types'
import type { MembershipState } from 'app/dashboard/shared/membership/deriveMembershipState'
import { FetchError } from 'ofetch'
import { clientRequest } from 'gpApi/typed-request'
import { formatAudienceLabels } from 'app/dashboard/outreach/util/formatAudienceLabels.util'
import { OUTREACH_TYPES } from 'app/dashboard/outreach/constants'
import { useOutreach } from 'app/dashboard/outreach/hooks/OutreachContext'
import { WhatWeHeardAction } from 'app/dashboard/issue-capture/WhatWeHeardAction'
import { WhatWeHeardLink } from 'app/dashboard/issue-capture/WhatWeHeardLink'
import type { DoorKnockingTurf } from '@goodparty_org/contracts'
import { campaignTurfsQueryOptions } from 'app/dashboard/door-knocking/native/turfQueries'
import {
  unfinishedTurfs,
  useCampaignLifecycle,
} from 'app/dashboard/door-knocking/native/campaignLifecycle'
import { MarkDoneDialog } from 'app/dashboard/door-knocking/native/MarkDoneDialog'
import { ChannelBadge, HistoryStatusText, getChannelLabel } from './channelMeta'
import {
  followUpDrewNobody,
  followUpPickedAt,
  getHistoryStatusLabel,
  isEmailRow,
  type HistoryRow,
} from './historyStatus.util'
import {
  SMS_CUTOFF_COPY,
  formatSmsCutoffDate,
} from 'app/dashboard/campaign-verification/verificationCopy'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'
import { type ResumeChannel } from './gate/gateCopy'
import { outreachRowDate, shortOutreachDateTexts } from './outreachDate.util'
import ViewerLocalDate from '@shared/ui/ViewerLocalDate'
import {
  fetchOutreachDetail,
  outreachDetailQueryKey,
  useOutreachDetail,
  type OutreachDetailFetcher,
} from './useOutreachDetail'
import { useSmsResults } from './useOutreachResults'
import { OUTREACH_RESULTS_COPY } from './outreachResultsCopy'
import {
  OutreachResultsCard,
  type OutreachResultRow,
} from './listDetails/OutreachResultsCard'
import {
  EditSmsMessageSheet,
  savedCommitteeOf,
} from './sms/EditSmsMessageSheet'
import {
  SMS_GREETING_PREVIEW,
  withSampleFirstName,
} from './sms/smsCompose.util'
import { SERVE_EMAIL_SURFACE, WIN_EMAIL_SURFACE } from './email/emailSurface'
import { getContactsLabels } from 'app/dashboard/shared/contactsLabels'
import { useCampaign } from '@shared/hooks/useCampaign'
import { SmsRepliesSection } from './SmsRepliesSection'
import { OutreachAssigneesSection } from './OutreachAssigneesSection'
import { SocialAssetCard } from './SocialAssetCards'
import { EmailDrawerSections } from './email/EmailDrawerSections'
import { serveSocialPurposeLabel } from './serveSocialPurposes'
import { socialPurposeLabel } from './socialPurposes'
import {
  CONTINUE_LABELS,
  DRAFT_FOOTER_LABELS,
  continueLabel,
  draftFooterAction,
  CANCEL_COPY,
  lifecycleOf,
  listDetailsFooterMode,
} from './listDetails/footerMode'
import { FollowUpOutstandingSection } from './FollowUpOutstandingSection'
import { ListDetailsFooter } from './listDetails/ListDetailsFooter'
import {
  EDIT_MESSAGE_LABEL,
  UPDATE_CARD_LABEL,
  draftResumeCta,
  resumeChannelOf,
  type DrawerAction,
} from './listDetails/rowFooterActions'
import { MANAGED_PANEL_COPY } from 'app/dashboard/contacts/citizens-panel/managedPanelCopy'
import { ListDetailsSheetShell } from './listDetails/ListDetailsSheetShell'
import { DoorKnockingResults } from './DoorKnockingResults'
import { CampaignTurfList } from './CampaignTurfList'
import { getOutreachHistoryCopy } from './outreachHistoryCopy'
import {
  DetailsSection,
  FilterGroup,
  Metric,
  MetricGrid,
} from './listDetails/ListDetailsMetric'

// Copy verified against the phone-banking design screenshots — its own
// vocabulary rather than a reuse of the caller page's
// phoneBankingOutcome.util.ts labels, though "Refused" was aligned to the
// caller page's copy (ENG-10945; was "Refused to engage").
const PHONE_BANKING_OUTCOME_ORDER: PhoneBankCallOutcome[] = [
  'answered',
  'no_answer',
  'voicemail',
  'wrong_number',
  'disconnected',
  'refused',
  'hung_up',
]
const PHONE_BANKING_OUTCOME_LABEL: Record<PhoneBankCallOutcome, string> = {
  answered: 'Answered',
  no_answer: 'No answer',
  voicemail: 'Voicemail left',
  wrong_number: 'Wrong number',
  disconnected: 'Disconnected',
  refused: 'Refused',
  hung_up: 'Hung up',
}

const percentLabel = (count: number, total: number): string =>
  total > 0 ? `${Math.round((count / total) * 100)}%` : '0%'

// The completed-results rows for whichever question this list's callers were
// actually asked, counted by call so every share is over calls made. Both
// surfaces state every answer even at zero — "nobody needs following up" is
// an answer, and a row that disappeared when it emptied would make the
// card's own shape a fact about the list.
const answerRows = (
  phoneBanking: PhoneBankingOutreachDetail,
  isServe: boolean,
): OutreachResultRow[] =>
  isServe
    ? [
        {
          label: 'Needs follow-up: Yes',
          count: phoneBanking.callsByFollowUp.yes,
        },
        {
          label: 'Needs follow-up: No',
          count: phoneBanking.callsByFollowUp.no,
        },
      ]
    : [
        {
          label: 'Support: Yes',
          count: phoneBanking.callsBySupport.supporter,
        },
        { label: 'Support: Unsure', count: phoneBanking.callsBySupport.unsure },
        {
          label: 'Support: No',
          count: phoneBanking.callsBySupport.non_supporter,
        },
      ]

const DRAFT_DELETE_NOUN: Record<ResumeChannel, string> = {
  sms: 'text',
  robocall: 'robocall',
  email: 'email',
  door: 'outreach',
  'phone-bank': 'call list',
  social: 'post',
  poll: 'poll',
}

interface OutreachDetailsDrawerProps {
  row: HistoryRow | null
  onOpenChange: (open: boolean) => void
  // with the drawer's already-fetched detail.
  // Detail fetch for this row. Defaults to Win's campaign-scoped read; the
  // Serve caller threads its org-scoped sibling the same bound-function way
  // SocialFlow's `surface` does, so this drawer never forks per surface.
  detailFetcher?: OutreachDetailFetcher
  // Milestone 2's saved drafts (design: the drawer's `verify` footer). The
  // membership names the step still standing between the row and a send —
  // with none passed a draft row gets no footer.
  membership?: MembershipState | null
  // The footer's CTA: back into the flow that saved the row, which opens on
  // whatever the candidate still has to do. Owned by the hub, since it also
  // owns the tile and deep-link ways in.
  onResumeDraft?: (row: HistoryRow) => void
  // Opens the civic panel invite's edit, while it can still change.
  onEditInvite?: (row: HistoryRow) => void
  // History refetch once a draft is gone.
  onDraftDeleted?: () => Promise<void> | void
  // A footer action the history row's menu picked: the drawer opens with its
  // confirm or sheet already up, once it has what that action needs.
  initialAction?: DrawerAction | null
  // The header's More actions menu: copies this outreach into a new one.
  // Absent when the row's channel can't be duplicated.
  onDuplicate?: (row: HistoryRow) => void
  // Serve has no team-accounts surface: an elected official's org has no
  // campaign roles to assign a list to, so the assignees section is not
  // rendered there at all rather than relabelled.
  isServe?: boolean
  // Serve only: opens the phone-banking flow on the follow-up list the
  // results section saves. Omitted by Win, which has no such section.
  onCallFollowUpList?: (listId: number, listName: string) => void
}

interface DetailRow extends HistoryRow {
  // The list endpoint joins the whole VoterFileFilter row, so the saved list's
  // name rides along with its criteria flags.
  voterFileFilter?: VoterFileFilters & {
    name?: string | null
    sampleSize?: number | null
    sampledAt?: Date | string | null
  }
}

// Its own component so the flag read, and the exposure it tracks, happens only
// where the Win treatment shows rather than on every drawer Serve also opens.
// The export route is gated on issue capture, not on this flag, so Download
// waits for both rather than offering a link that 404s.
const WinSmsMessage = ({
  script,
  imageUrl,
  isServe,
  fallback,
}: {
  script: string
  imageUrl: string | null
  isServe: boolean
  fallback: ReactNode
}) => {
  const { enabled } = useWinSmsPreviewEditFlag(!isServe)
  const [campaign] = useCampaign()
  if (isServe || !enabled) return fallback
  return (
    <DetailsSection title="Message">
      <div className="space-y-3">
        <PhoneMessagePreview
          imageUrl={imageUrl}
          script={withSampleFirstName(script)}
          senderName={savedCommitteeOf(script) ?? campaign?.ownerName}
        />
        <p className="text-sm text-muted-foreground">
          Each person sees their own first name.
        </p>
      </div>
    </DetailsSection>
  )
}

const WinSmsReplies = ({ outreachId }: { outreachId: number }) => {
  const { enabled } = useWinSmsPreviewEditFlag()
  const issueCapture = useIssueCaptureFlag(false)
  return enabled ? (
    <SmsRepliesSection
      outreachId={outreachId}
      mode="win"
      canDownload={issueCapture.enabled}
    />
  ) : null
}

export const OutreachDetailsDrawer = ({
  row,
  onOpenChange,
  detailFetcher = fetchOutreachDetail,
  membership = null,
  onResumeDraft,
  onEditInvite,
  onDraftDeleted,
  onDuplicate,
  initialAction = null,
  isServe = false,
  onCallFollowUpList,
}: OutreachDetailsDrawerProps) => {
  const copy = getOutreachHistoryCopy(isServe)
  const { smsCutoffDate } = useSmsCompliance()
  const textingClosedReason = SMS_CUTOFF_COPY.closedReason(
    smsCutoffDate ? formatSmsCutoffDate(smsCutoffDate) : null,
  )
  const isSocial = row?.outreachType === OUTREACH_TYPES.socialMedia
  const isPhoneBanking = row?.outreachType === OUTREACH_TYPES.nativePhoneBanking
  // A walk, never a saved draft: a draft has no turfs, results or progress,
  // so every door-knocking section below stays off it.
  const isDoorKnocking =
    row?.outreachType === OUTREACH_TYPES.nativeDoorKnocking &&
    row.status !== 'draft'
  const isPoll = row?.outreachType === 'poll'
  // A robocall the send chain could not deliver — the spine reads `failed`.
  const isFailedRobocall =
    row?.outreachType === OUTREACH_TYPES.robocall && row?.status === 'failed'
  // A robocall whose pay-time hold was declined: the spine sits at
  // pending_payment and the satellite at hold_failed. The candidate updates
  // their card and resends, reusing the recording, script and audience.
  const isHoldFailedRobocall =
    row?.outreachType === OUTREACH_TYPES.robocall &&
    row?.robocall?.settleState === 'hold_failed'
  const detailQuery = useOutreachDetail(
    row?.id ?? null,
    row !== null && !isPoll,
    detailFetcher,
  )
  const social = detailQuery.data?.social
  // A social draft has no posts yet; its picked platforms are in its saved
  // flow, so the drawer still shows how many.
  const draftState = detailQuery.data?.draftState
  const platformCount = social
    ? social.assets.length
    : draftState?.channel === 'social'
      ? draftState.platforms.length
      : null
  const phoneBanking = detailQuery.data?.phoneBanking
  const doorKnocking = detailQuery.data?.doorKnocking
  const isCompleted = row?.status === 'completed'
  // A managed civic panel's row stays pending while its waves send; its
  // results and replies are every wave's so far.
  const hasSmsResults = isCompleted || (row?.civicPanel?.wavesSent ?? 0) > 0
  const isSms =
    row?.outreachType === OUTREACH_TYPES.text ||
    row?.outreachType === OUTREACH_TYPES.p2p
  // Only rows created through the paid P2P flow carry a phone list — the
  // set that has payment details (and possibly a receipt) to show.
  const isPaidFlowSms = isSms && row?.phoneListId != null

  const [outreaches, setOutreaches] = useOutreach()
  const queryClient = useQueryClient()
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [draftDeleteConfirmOpen, setDraftDeleteConfirmOpen] = useState(false)
  const { errorSnackbar, successSnackbar } = useSnackbar()
  // Ids ride as mutation variables, never read from `row` in onSuccess:
  // the confirm dialogs portal outside the vaul drawer, so their clicks
  // count as outside-interactions that null the row mid-mutation (the
  // page-refresh-to-see-updates bug).
  const deleteMutation = useMutation({
    mutationFn: ({ listId }: { listId: number; rowId: number }) =>
      clientRequest('DELETE /v1/phone-banking/lists/:id', {
        id: String(listId),
      }),
    onSuccess: (_data, { rowId }) => {
      setOutreaches(outreaches.filter((o) => o.id !== rowId))
      setDeleteConfirmOpen(false)
      onOpenChange(false)
    },
    onError: () =>
      errorSnackbar("Couldn't delete this list. Please try again."),
  })
  // A saved draft is the one row the typed outreach DELETE accepts. The
  // history refetch is a courtesy — the row is gone once the 200 lands, so
  // its failure must not read as a failed delete.
  const deleteDraftMutation = useMutation({
    mutationFn: ({
      rowId,
      channel,
    }: {
      rowId: number
      channel: ResumeChannel
      outreachType: string
      name: string | null
      listId: number | null
      recipientCount: number | null
    }) =>
      isServe && channel === 'email'
        ? clientRequest('DELETE /v1/outreach/serve/email/:id', {
            id: String(rowId),
          })
        : isServe &&
            (channel === 'sms' ||
              channel === 'social' ||
              channel === 'phone-bank' ||
              channel === 'door' ||
              channel === 'poll')
          ? clientRequest('DELETE /v1/outreach/serve/drafts/:id', {
              id: String(rowId),
            })
          : clientRequest('DELETE /v1/outreach/:id', { id: String(rowId) }),
    onSuccess: async (
      _data,
      { rowId, channel, outreachType, name, listId, recipientCount },
    ) => {
      // The shared outreach payload, so drafts count with the sends they
      // become; `channel` stays for the charts built on it.
      trackEvent(EVENTS.Outreach.Draft.Deleted, {
        ...outreachEventProps({
          channel: outreachChannel(outreachType),
          isServe,
          outreachCampaignId: rowId,
          ...(name ? { campaignName: name } : {}),
          ...(listId ? { listId } : {}),
          ...(recipientCount ? { recipientCount } : {}),
        }),
        channel,
      })
      setOutreaches(outreaches.filter((o) => o.id !== rowId))
      setDraftDeleteConfirmOpen(false)
      onOpenChange(false)
      await Promise.resolve(onDraftDeleted?.()).catch(() => undefined)
    },
    onError: () =>
      errorSnackbar("Couldn't delete this draft. Please try again."),
  })

  // Cancel-before-send: only a paid, scheduled-not-started text campaign
  // (spine status `pending`, created through the P2P flow) is cancelable —
  // the backend enforces the same set.
  const isCancelableSms = isPaidFlowSms && row?.status === 'pending'
  // A robocall is cancelable until it dials: spine `pending` is before the
  // send sweep flips it to `in_progress`. The backend enforces the precise
  // not-yet-dialed settle states.
  const isCancelableRobocall =
    row?.outreachType === OUTREACH_TYPES.robocall && row?.status === 'pending'
  const isCancelable = isCancelableSms || isCancelableRobocall
  const cancelCopy = CANCEL_COPY[isCancelableRobocall ? 'robocall' : 'text']
  // Exposure fires only where the treatment shows: a Win text still waiting
  // to go out. Serve and every other row just read the flag.
  const isEditableWinSms =
    !isServe && isCancelableSms && row?.outreachType === OUTREACH_TYPES.p2p
  const { enabled: editFlagOn } = useWinSmsPreviewEditFlag(isEditableWinSms)
  const [editOpen, setEditOpen] = useState(false)
  // The row is a snapshot the hub holds; a saved edit lands in the detail.
  const messageScript = detailQuery.data?.script ?? row?.script ?? null
  // Serve's greeting is a merge tag the official never typed, so it reads
  // as a sample name, as the review bubble shows it.
  const servePreviewScript =
    isServe && messageScript ? withSampleFirstName(messageScript) : null
  const isLockedForEdit = detailQuery.data?.isLockedForEdit === true
  const canEditMessage =
    isEditableWinSms &&
    editFlagOn &&
    detailQuery.data !== undefined &&
    !isLockedForEdit
  const showTestSend = isCancelableSms && !isServe && editFlagOn
  // The API sends a review only for an unapproved Win text its review held.
  const heldReview =
    isCancelableSms && !isServe ? detailQuery.data?.review : null
  const heldFindings = (heldReview?.findings ?? []).filter(
    (finding) =>
      finding.verdict !== 'pass' && finding.rule !== 'engagement_prompt',
  )
  // Delete is reserved for canceled campaigns — cancel already unwound the
  // vendor job and the charge, so the row is pure history. The backend
  // rejects every other status.
  const isCanceled = row?.status === 'canceled'

  // Only rows created through the paid P2P flow ever record a checkout
  // session; the endpoint 404s the rest (free-texts, legacy), which simply
  // leaves the link unrendered.
  const receiptQuery = useQuery({
    queryKey: ['outreach-receipt', row?.id ?? -1],
    queryFn: async (): Promise<OutreachReceipt> => {
      const { data } = await clientRequest('GET /v1/outreach/:id/receipt', {
        id: String(row?.id),
      })
      return data
    },
    enabled: row !== null && isPaidFlowSms,
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const receiptUrl = receiptQuery.data?.receiptUrl ?? null
  // 404 is the expected free-row signal the fallback below exists for;
  // anything else (Stripe 502, network) must not masquerade as a computed
  // amount — the section shows an error state instead.
  const receiptFailed =
    receiptQuery.isError &&
    !(
      receiptQuery.error instanceof FetchError &&
      receiptQuery.error.status === 404
    )
  // The receipt is the charge of record; rows without one (free-texts sends
  // 404 it) fall back to the billable count at the standard per-text price —
  // which lands on $0.00, i.e. "Free".
  const totalCost =
    receiptQuery.data?.amount ??
    (row?.billableTextCount ?? row?.textCount ?? 0) * PRICE_PER_TEXT
  const isFreeSms = totalCost <= 0

  // The Statistics card (design prototype): counts + share of contacts for
  // a finished text campaign. Numbers refresh with the hourly report sweep.
  //
  // The SAME card on both surfaces, from the same three numbers — the design
  // renders one three-row card for the sms and polls channels alike, which is
  // exactly SmsOutreachResultsSchema. Only the network differs, so the
  // surface names itself and the hook picks both the endpoint and the cache
  // key from that; Win's read is unchanged. The key has to carry the scope —
  // both surfaces share one QueryClient and number their rows from the same
  // table, so a scope-less key would let one answer for the other.
  const resultsQuery = useSmsResults(
    row?.id ?? null,
    isSms && hasSmsResults,
    isServe ? 'serve' : 'win',
  )
  const results = resultsQuery.data ?? null
  // With receipts, a text that never arrived is Not delivered rather than
  // No response; without them (Serve, or a send not yet swept) the card
  // keeps the three rows every text has.
  const delivered =
    results && results.notDelivered !== null
      ? results.contacts - results.notDelivered
      : null
  const statRows = results
    ? [
        ...(delivered !== null && results.notDelivered !== null
          ? [
              { label: OUTREACH_RESULTS_COPY.delivered, count: delivered },
              {
                label: OUTREACH_RESULTS_COPY.notDelivered,
                count: results.notDelivered,
              },
            ]
          : []),
        { label: OUTREACH_RESULTS_COPY.responded, count: results.responded },
        {
          label: OUTREACH_RESULTS_COPY.noResponse,
          count: Math.max(
            0,
            (delivered ?? results.contacts) -
              results.responded -
              results.optedOut,
          ),
        },
        { label: OUTREACH_RESULTS_COPY.optedOut, count: results.optedOut },
      ]
    : null
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false)
  const cancelMutation = useMutation({
    mutationFn: (rowId: number) =>
      clientRequest('POST /v1/outreach/:id/cancel', { id: String(rowId) }),
    onSuccess: ({ data }, rowId) => {
      setOutreaches(
        outreaches.map((o) =>
          o.id === rowId ? { ...o, status: data.outreach.status } : o,
        ),
      )
      queryClient.invalidateQueries({
        queryKey: outreachDetailQueryKey(rowId),
      })
      setCancelConfirmOpen(false)
      onOpenChange(false)
      successSnackbar(
        data.refunded
          ? `${cancelCopy.canceled} Your refund will arrive in 5-10 business days.`
          : cancelCopy.canceled,
      )
    },
    onError: () => errorSnackbar(cancelCopy.error),
  })

  // Both of these are the same envelope's `archivedAt` for a walk: the block
  // restates it, and the history row carries it directly. Read off the block
  // anyway, because it arrives with the detail rather than with the table —
  // a row this drawer was opened from through a deep link has no cached copy
  // to be right or wrong about.
  // The campaign this row anchors, and its turfs. Same query options
  // `CampaignTurfList` below uses, so React Query serves ONE fetch to two
  // observers — the list is not lifted into a prop, because the child is the
  // only thing that renders it and hoisting that render would cost the
  // section its own tests.
  //
  // The drawer needs the list for three answers the anchor's own block cannot
  // give: which turf "Continue knocking" should open on a campaign whose
  // anchor is already finished, how many turfs a campaign-level Done would
  // finish, and whether there is anything left to archive at all.
  const anchorOutreachId = row?.campaignOutreachId ?? row?.id ?? -1
  const campaignTurfsQuery = useQuery({
    ...campaignTurfsQueryOptions(anchorOutreachId),
    enabled: row !== null && isDoorKnocking,
  })
  const campaignTurfs = campaignTurfsQuery.data ?? []
  const unfinished = unfinishedTurfs(campaignTurfs)
  // Where "What we heard" leads. A phone list's envelope is this row. A
  // report is per turf, so a door-knocking campaign gets the drawer-level
  // link only when it IS one turf; with several, the row's id names just
  // the anchor's, and each turf card below carries its own link instead.
  // Issue capture's flag, read without exposure: the capture card is the
  // treatment. It also decides the footer's shape, so with it off the footer
  // is the one main shipped.
  const { enabled: issueCaptureOn } = useIssueCaptureFlag(false)
  const reportOutreachId = isPhoneBanking
    ? (row?.id ?? null)
    : isDoorKnocking && campaignTurfs.length === 1
      ? (campaignTurfs[0]?.outreachId ?? null)
      : null
  // What we heard waits for the first note: before one, the report has
  // nothing to say. The report's own counts, without its polling.
  const reportQuery = useQuery({
    ...reportQueryOptions(reportOutreachId ?? 0),
    enabled: issueCaptureOn && reportOutreachId !== null,
    refetchInterval: false,
  })
  const hasNotes = (reportQuery.data?.denominators.memos ?? 0) > 0
  // Archive and complete for the WHOLE campaign, one server-side transaction
  // each. This is what replaced `canArchiveFromDrawer`: the write used to
  // take a turf id, so on a campaign it shelved the anchor and left every
  // sibling on the rail, and the button was withheld rather than fanned out
  // (a fan-out on the turf endpoint would shelve a whole campaign when a
  // canvasser finished one turf of it). There is a campaign-scoped endpoint
  // now, so the guard is gone and a solo campaign takes the same path — a
  // campaign of one is still a campaign, and one code path is what keeps the
  // two from drifting.
  const campaignLifecycle = useCampaignLifecycle(anchorOutreachId, isServe)
  // The CAMPAIGN's shelf, not the anchor turf's. `collapseDoorKnockingCampaigns`
  // says a campaign is archived only once every turf is, so reading the
  // anchor's own flag here would contradict the history row two inches away:
  // shelving the first turf from its walk leaves the campaign on the active
  // list while this drawer badged it Archived and offered Restore. Computed
  // off the same predicate the server rollup uses, so the two agree by
  // construction. A campaign with no live turfs left falls back to the row.
  const campaignArchived =
    campaignTurfs.length > 0 && campaignTurfs.every((turf) => turf.archivedAt)
  const isArchived = Boolean(
    isDoorKnocking
      ? campaignTurfs.length > 0
        ? campaignArchived
        : row?.archivedAt
      : row?.archivedAt,
  )
  // Shared by both archive writers below. The detail carries the turf's own
  // `archivedAt`, so a stale cache entry would reopen the drawer on the
  // pre-archive answer.
  const applyArchivedAt = (archivedAt: Date | string | null) => {
    setOutreaches(
      outreaches.map((o) => (o.id === row?.id ? { ...o, archivedAt } : o)),
    )
    queryClient.invalidateQueries({
      queryKey: outreachDetailQueryKey(row?.id ?? -1),
    })
    onOpenChange(false)
  }
  const archiveMutation = useMutation({
    mutationFn: () => {
      const rowId = row?.id
      if (!rowId) return Promise.reject(new Error('row unavailable'))
      return clientRequest('PATCH /v1/outreach/:id/archive', {
        id: String(rowId),
        archived: !isArchived,
      })
    },
    onSuccess: ({ data }) => applyArchivedAt(data.archivedAt),
    onError: () =>
      errorSnackbar(isArchived ? copy.restoreError : copy.archiveError),
  })

  // One button, two writers. Door knocking archives the CAMPAIGN, which is
  // what keeps the turf rail and this record in step — only the door-knocking
  // routes move both, and `OutreachService.setArchived` can reach the
  // envelope alone. Every other channel archives its own envelope. The
  // door-knocking hook already invalidates the two turf caches, which is why
  // the unconditional pair that used to sit in `onSuccess` above is gone.
  const toggleArchive = () => {
    if (!isDoorKnocking) return archiveMutation.mutate()
    // Mirror the server's own rollup rather than reading the anchor's row out
    // of the response: the anchor's turf may be tombstoned and absent from it,
    // which would report the campaign un-archived right after archiving it.
    const onSuccess = (turfs: DoorKnockingTurf[]) =>
      applyArchivedAt(
        turfs.length > 0 && turfs.every((turf) => turf.archivedAt)
          ? turfs.reduce<Date | null>(
              (latest, turf) =>
                turf.archivedAt && (!latest || turf.archivedAt > latest)
                  ? turf.archivedAt
                  : latest,
              null,
            )
          : null,
      )
    return isArchived
      ? campaignLifecycle.restore({ onSuccess })
      : campaignLifecycle.moveToArchive({ onSuccess })
  }
  const archivePending =
    archiveMutation.isPending || campaignLifecycle.pendingAction !== null

  // The campaign-level Done, and the one press in this drawer with no undo.
  // It closes the drawer on success for the same reason archive does: `row`
  // is a snapshot the hub holds, so the status this write changes cannot
  // update underneath an open drawer, and the history row behind it reads
  // Done the moment it closes. The badge is NOT recomputed here from the
  // sibling list — the campaign status rollup belongs to
  // `collapseDoorKnockingCampaigns`, and no surface guards that badge.
  const [markCampaignDoneOpen, setMarkCampaignDoneOpen] = useState(false)
  // The history row's menu can open the drawer on one of its footer
  // actions. Each waits for what its own button needs here (the detail, the
  // campaign's turfs), then opens once per row; an action the row turns out
  // not to allow (a text already queued, a walk with nothing left) leaves
  // the drawer as it is.
  const initialActionRowRef = useRef<number | null>(null)
  useEffect(() => {
    if (!row) {
      initialActionRowRef.current = null
      return
    }
    if (!initialAction || initialActionRowRef.current === row.id) return
    const settle = (open: () => void, allowed: boolean) => {
      initialActionRowRef.current = row.id
      if (allowed) open()
    }
    const detailSettled = !detailQuery.isLoading
    switch (initialAction) {
      case 'cancelSend':
        return settle(() => setCancelConfirmOpen(true), isCancelable)
      case 'deleteDraft':
        return settle(
          () => setDraftDeleteConfirmOpen(true),
          row.status === 'draft',
        )
      case 'editMessage':
        if (!detailSettled) return
        return settle(() => setEditOpen(true), canEditMessage)
      case 'deleteList':
        if (!detailSettled) return
        return settle(() => setDeleteConfirmOpen(true), Boolean(phoneBanking))
      case 'markDone':
        if (campaignTurfsQuery.isLoading) return
        return settle(
          () => setMarkCampaignDoneOpen(true),
          unfinished.length > 0,
        )
    }
  }, [
    row,
    initialAction,
    detailQuery.isLoading,
    isCancelable,
    canEditMessage,
    phoneBanking,
    campaignTurfsQuery.isLoading,
    unfinished.length,
  ])
  // A sibling row's confirm and its assignee menu are the child's, but their
  // clicks land outside this drawer exactly like the two below, so the
  // drawer has to know one is up.
  //
  // A REF beside the state, read by the close guard below. The state is what
  // re-renders; the ref is what a handler firing inside the same pointer
  // event can read without depending on which of the two updates React has
  // flushed by then.
  const [turfOverlayOpen, setTurfOverlayOpen] = useState(false)
  const turfOverlayRef = useRef(false)
  const setTurfOverlay = (open: boolean) => {
    turfOverlayRef.current = open
    setTurfOverlayOpen(open)
  }
  // Duplicate in the header menu clears `row`, which unmounts that menu
  // before it reports itself closed. Left set, the guard keeps the next
  // drawer this one opens undismissable, so a drawer with no row has no
  // menu open by definition.
  if (row === null && turfOverlayOpen) setTurfOverlay(false)
  // A per-turf Done from the sibling list moves the campaign without going
  // through this drawer's own mutation, so the history row's snapshot goes
  // stale — and the footer reads that snapshot. Finishing the LAST unfinished
  // turf that way would otherwise leave the footer with nothing at all: Mark
  // campaign done is withheld once nothing is unfinished, and Archive needs
  // the row to read `done`. Handled as an event rather than derived from the
  // turf list, because `row` is the hub's snapshot and does not update when
  // the context does — a reactive version would re-fire forever.
  const handleTurfCompleted = (turfId: number) => {
    if (!row) return
    queryClient.invalidateQueries({ queryKey: outreachDetailQueryKey(row.id) })
    if (unfinished.some((turf) => turf.id !== turfId)) return
    setOutreaches(
      outreaches.map((o) =>
        o.id === row.id ? { ...o, status: 'completed' } : o,
      ),
    )
  }

  const markCampaignDone = () =>
    campaignLifecycle.markDone({
      onSuccess: () => {
        setOutreaches(
          outreaches.map((o) =>
            o.id === row?.id ? { ...o, status: 'completed' } : o,
          ),
        )
        queryClient.invalidateQueries({
          queryKey: outreachDetailQueryKey(row?.id ?? -1),
        })
        setMarkCampaignDoneOpen(false)
        onOpenChange(false)
      },
    })

  // A saved draft reads its planned day and list size, as its history row does.
  const shownDate = row ? outreachRowDate(row) : null
  const displayDate = shownDate?.raw
  const dateOptions = { instant: !shownDate?.dayOnly && isEmailRow(row) }
  const voterFileFilter = (row as DetailRow | null)?.voterFileFilter
  const audienceLabels = formatAudienceLabels(voterFileFilter || {})
  // The canvas always shows an audience pill; our rows only have one when the
  // campaign was sent to a saved list (social has no audience at all, and
  // phone banking's "all voters" source saves no filter).
  const savedListName = voterFileFilter?.name?.trim() || null
  // Email saves "everyone" as the criteria-free whole-district list, so its
  // name would read as every voter or constituent, not just those with email.
  const audienceName =
    row !== null &&
    isEmailRow(row) &&
    savedListName === getContactsLabels(!isServe).allContactsTitle &&
    audienceLabels.length === 0
      ? ((isServe ? SERVE_EMAIL_SURFACE : WIN_EMAIL_SURFACE).audience.picker
          .universeLabel ?? savedListName)
      : savedListName
  // A robocall's people figure is the landline count its purchase priced,
  // on the satellite; texting's is the spine's text counts.
  const sent =
    row?.status === 'draft' && row.plannedRecipientCount
      ? row.plannedRecipientCount
      : row?.outreachType === OUTREACH_TYPES.robocall
        ? detailQuery.data?.robocall?.billableCount
        : (row?.textCount ?? row?.billableTextCount)

  // Prototype byline verbs ("Scheduled for {date}" / "Sent {date}"); our
  // extra legacy statuses (Draft, In review, …) have no prototype verb and
  // keep the bare date.
  const statusLabel = row
    ? getHistoryStatusLabel(row, membership, isServe)
    : null
  const bylineVerb =
    statusLabel === 'Scheduled'
      ? 'Scheduled for'
      : statusLabel === 'Done'
        ? 'Sent'
        : null
  // An archived row's pill reads "Archived" (prototype: effStatus) — display
  // only, so the footer's lifecycle still resolves off the underlying status
  // and the Restore action stays reachable.
  const displayStatusLabel = isArchived ? 'Archived' : statusLabel

  // "Is there something this candidate can do about this campaign from here",
  // which is the second half of the canvas's footer decision. True for the two
  // channels we run ourselves and false for the paid ones: a scheduled legacy
  // text or robocall is sent by Peerly with nothing to drive, so `automatic`
  // is the honest footer. The paid-flow SMS rows are the exception now that
  // cancel-before-send and canceled-row delete exist for them — they carry
  // their own footer below instead of the mode machine.
  const selfServe = isPhoneBanking || isDoorKnocking
  const footerMode = listDetailsFooterMode(lifecycleOf(statusLabel), selfServe)
  // What we heard rides the sticky footer beside the campaign's own action
  // rather than heading the body: it is somewhere to go next. A live phone
  // list puts it in the CTA row beside Continue calling; everywhere else it
  // shares the second row with Mark campaign done or the archive shelf.
  // Side by side on a desktop, one under the other on a phone.
  const heardAction = (className?: string) =>
    reportOutreachId === null || !issueCaptureOn || !hasNotes ? null : (
      <WhatWeHeardAction
        outreachId={reportOutreachId}
        isServe={isServe}
        className={className}
        onNavigate={() => onOpenChange(false)}
      />
    )
  const withHeard = (secondary: ReactNode) => {
    const heard =
      footerMode === 'continue' && !isDoorKnocking
        ? null
        : heardAction('w-full')
    if (!heard) return secondary
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        {secondary}
        {heard}
      </div>
    )
  }
  // Phone banking's alone. Door knocking used to build one here too, into
  // the campaign's next unfinished turf — and picking a turf for the
  // candidate is exactly what a campaign's drawer should not do now that
  // every turf is listed above with its own Continue.
  //
  // Null until the detail lands: the list id rides the detail, so a link
  // built without it could only go to the bare rail. Holding the slot
  // disabled for a moment beats a press that silently lands somewhere else.
  //
  // It carries the row's id as `?outreachId=` because the caller page reads
  // its list, and a list does not know its envelope: that id is how the
  // page links to what people said on this list.
  const continueHref =
    isPhoneBanking && phoneBanking && row
      ? `/dashboard/outreach/phone-banking/${phoneBanking.listId}?outreachId=${row.id}`
      : null

  // The SMS lifecycle actions this branch added have no mode in the canvas's
  // footer vocabulary (its `automatic` predates cancel/delete existing for a
  // paid send), so these rows render their own footer node in the shared
  // footer's container anatomy.
  // A saved draft (milestone 2) has one destructive act and one way forward,
  // and the way forward is named for what still stands between the row and
  // a send — the same word its status pill reads (design: the drawer's
  // `verify` footer). Text, robocall, email, social, phone banking and door
  // knocking save one.
  const draftChannel: ResumeChannel = resumeChannelOf(row)
  const draftLabel = row?.status === 'draft' ? statusLabel : null
  const draftAction =
    draftLabel === null
      ? null
      : draftFooterAction(draftLabel, draftResumeCta(row))
  const draftFooter =
    row && draftAction ? (
      <div className="shrink-0 border-t border-border bg-background px-4 py-4 lg:px-6">
        <div className="mx-auto flex w-full max-w-[608px] items-center gap-3">
          <Button
            variant="ghostDestructive"
            className="shrink-0"
            onClick={() => setDraftDeleteConfirmOpen(true)}
          >
            <Trash2Icon className="size-4" />
            Delete
          </Button>
          {draftAction.label === DRAFT_FOOTER_LABELS.closed ? (
            // A disabled button gets no pointer events, so the span carries
            // the hover and focus that open the reason.
            <Tooltip openOnClick>
              <TooltipTrigger asChild>
                <span tabIndex={0} className="flex flex-1">
                  <Button size="large" className="flex-1" disabled>
                    <MessageSquareOffIcon className="size-4" />
                    {draftAction.label}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>{textingClosedReason}</TooltipContent>
            </Tooltip>
          ) : (
            <Button
              size="large"
              className="flex-1"
              disabled={draftAction.disabled}
              onClick={() => {
                onOpenChange(false)
                onResumeDraft?.(row)
              }}
            >
              {draftAction.disabled ? (
                <Loader2Icon className="size-4 animate-spin" />
              ) : draftAction.label === DRAFT_FOOTER_LABELS.verification ? (
                <ShieldCheckIcon className="size-4" />
              ) : null}
              {draftAction.label}
            </Button>
          )}
        </div>
      </div>
    ) : null

  // A poll's whole drawer is the row itself: the question rides `message`, so
  // there is no detail read and no archive shelf. Its results live on their
  // own page, reached by id.
  const pollFooter =
    row && isPoll && row.status === 'in_progress' ? (
      <div className="shrink-0 border-t border-border bg-background px-4 py-4 lg:px-6">
        <p className="mx-auto w-full max-w-[608px] text-center text-sm text-muted-foreground">
          Sent, now gathering responses. No action needed.
        </p>
      </div>
    ) : row && isPoll && row.status === 'completed' ? (
      <div className="shrink-0 border-t border-border bg-background px-4 py-4 lg:px-6">
        <div className="mx-auto flex w-full max-w-[608px]">
          <Button asChild size="large" className="flex-1">
            <Link href={`/dashboard/polls/results/${row.id}`}>
              <ListChecksIcon className="size-4" />
              View full results
            </Link>
          </Button>
        </div>
      </div>
    ) : null

  const civicPanelFooter =
    row?.civicPanel?.editable && onEditInvite ? (
      <div className="shrink-0 border-t border-border bg-background px-4 py-4 lg:px-6">
        <div className="mx-auto flex w-full max-w-[608px] flex-col gap-2">
          <Button
            size="large"
            className="flex-1"
            onClick={() => {
              onOpenChange(false)
              onEditInvite(row)
            }}
          >
            <PencilIcon className="size-4" />
            {MANAGED_PANEL_COPY.editInvite}
          </Button>
          {row.civicPanel.editableUntil && (
            <p className="text-center text-sm text-muted-foreground">
              {MANAGED_PANEL_COPY.editableUntil(row.civicPanel.editableUntil)}
            </p>
          )}
        </div>
      </div>
    ) : null

  const smsFooter = isHoldFailedRobocall ? (
    // The payment-failed robocall's one way forward: back into the flow it
    // was built in, to re-pick a date and pay with a new card (the resume
    // reuses its recording, script and audience). The same resume path a
    // saved draft's footer takes.
    <div className="shrink-0 border-t border-border bg-background px-4 py-4 lg:px-6">
      <div className="mx-auto flex w-full max-w-[608px]">
        <Button
          size="large"
          className="flex-1"
          onClick={() => {
            onOpenChange(false)
            if (row) onResumeDraft?.(row)
          }}
        >
          <CreditCardIcon className="size-4" />
          {UPDATE_CARD_LABEL}
        </Button>
      </div>
    </div>
  ) : isCancelable ? (
    <div className="shrink-0 border-t border-border bg-background px-4 py-4 lg:px-6">
      <div className="mx-auto flex w-full max-w-[608px] flex-col gap-3">
        {showTestSend && row && (
          <div className="max-h-[50vh] overflow-y-auto">
            <SmsTestSendForm
              key={row.id}
              outreachId={row.id}
              surface="drawer"
            />
          </div>
        )}
        {heldFindings.length > 0 && (
          <Alert variant="destructive" icon={<CircleAlertIcon />}>
            <AlertTitle>Fix this before it can go out</AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-4">
                {heldFindings.map((finding) => (
                  <li key={finding.rule}>
                    {SMS_REVIEW_RULE_COPY[finding.rule].candidate}
                    {finding.note ? ` ${finding.note}` : ''}
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        <div className="flex gap-3">
          {/* A candidate can edit the text until staff approve it (flag
            `win-sms-preview-edit-results`); after that the campaign success
            team fixes messages and the footer says the text is queued. */}
          {canEditMessage && (
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => setEditOpen(true)}
            >
              {EDIT_MESSAGE_LABEL}
            </Button>
          )}
          <Button
            variant="ghostDestructive"
            className="flex-1"
            disabled={cancelMutation.isPending}
            onClick={() => setCancelConfirmOpen(true)}
          >
            <CircleSlashIcon className="size-4" />
            {cancelCopy.action}
          </Button>
        </div>
      </div>
      {isEditableWinSms && editFlagOn && isLockedForEdit && (
        <p className="mx-auto mt-3 w-full max-w-[608px] text-center text-sm text-muted-foreground">
          Your text is queued for sending, so it can&apos;t be edited.
        </p>
      )}
    </div>
  ) : isCanceled ? (
    // Canceled rows keep their record (product decision: history is never
    // hard-deleted — archiving preserves results and generated content off
    // the main table). Same action pair completed rows get.
    <div className="shrink-0 border-t border-border bg-background px-4 py-4 lg:px-6">
      <div className="mx-auto flex w-full max-w-[608px]">
        <Button
          variant="outline"
          className="flex-1"
          disabled={archivePending}
          onClick={toggleArchive}
        >
          <ArchiveIcon className="size-4" />
          {isArchived ? 'Restore from archive' : 'Move to archive'}
        </Button>
      </div>
    </div>
  ) : null

  return (
    <>
      <ListDetailsSheetShell
        open={row !== null}
        onOpenChange={onOpenChange}
        // While a turf row's dropdown is open, the sheet is not dismissible
        // at all: that press belongs to the menu. Cleared a tick after the
        // menu closes, so the click that dismissed it cannot also reach the
        // sheet and the next one can.
        dismissible={!turfOverlayOpen}
        title={row?.name || row?.title || 'Outreach details'}
        // Refusing the dismissal here rather than in `onOpenChange` is
        // load-bearing: vaul starts its close animation on the outside
        // interaction itself, so an ignored `onOpenChange` leaves a sheet
        // that has visually gone while its `open` prop still says otherwise.
        // Only `preventDefault` stops it before that starts.
        //
        // The turf overlay is read from a REF, not from the state beside it.
        // A portaled dropdown dismissed by a click outside is ONE pointer
        // event — Radix closes the menu, React flushes that discrete update
        // synchronously, and this handler then runs against whatever the
        // last render left in scope. The ref is the value now.
        onInteractOutside={(event) => {
          if (
            editOpen ||
            cancelConfirmOpen ||
            deleteConfirmOpen ||
            draftDeleteConfirmOpen ||
            markCampaignDoneOpen ||
            turfOverlayOpen ||
            turfOverlayRef.current
          ) {
            event.preventDefault()
          }
        }}
        headerActions={
          row &&
          onDuplicate && (
            // Same anatomy as the voter list sheet's More actions menu
            // (ListDetailSheet.tsx). While it is open the sheet is not
            // dismissible, the same guard the turf menus use.
            <DropdownMenu
              onOpenChange={(open) => {
                if (open) setTurfOverlay(true)
                else setTimeout(() => setTurfOverlay(false), 0)
              }}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      variant="ghost"
                      size="medium"
                      aria-label="More actions"
                    >
                      <EllipsisVerticalIcon className="size-4" />
                    </IconButton>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>More actions</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onDuplicate(row)}>
                  <CopyIcon />
                  Duplicate
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )
        }
        header={
          row && (
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-[22px] font-semibold text-foreground">
                  {row.name || row.title || copy.untitled}
                </h2>
                <HistoryStatusText
                  label={displayStatusLabel}
                  textingClosedReason={textingClosedReason}
                />
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <ChannelBadge type={row.outreachType} />
                {displayDate && (
                  <span className="text-sm text-muted-foreground">
                    · {bylineVerb ? `${bylineVerb} ` : ''}
                    <ViewerLocalDate
                      {...shortOutreachDateTexts(displayDate, dateOptions)}
                    />
                  </span>
                )}
              </div>
              {isServe && followUpDrewNobody(row) && (
                <p className="mt-1 text-sm text-muted-foreground">
                  Nobody left to text, so this was canceled. We&apos;ll refund
                  it.
                </p>
              )}
              {isServe && followUpPickedAt(row) !== null && (
                <p className="mt-1 text-sm text-muted-foreground">
                  Recipients picked{' '}
                  <ViewerLocalDate
                    {...shortOutreachDateTexts(
                      followUpPickedAt(row) as string | Date,
                    )}
                  />
                  , from the groups you&apos;ve heard least from.
                </p>
              )}
            </div>
          )
        }
        footer={
          // A draft's footer is its own or nothing: until membership names
          // the step in its way there is no node to draw, and the shared
          // footer's archive shelf must not stand in for it. Delete is the
          // draft's way off the list.
          row &&
          (row.status === 'draft'
            ? draftFooter
            : isPoll
              ? pollFooter
              : (civicPanelFooter ??
                smsFooter ?? (
                  <ListDetailsFooter
                    mode={footerMode}
                    // Medium beside What we heard, the size door knocking's
                    // footer row has; main's large with the flag off.
                    primarySize={issueCaptureOn ? 'medium' : 'large'}
                    leading={
                      // Beside Continue calling, the list's one live action:
                      // what the calls so far have said.
                      footerMode === 'continue' && !isDoorKnocking
                        ? // Half the row each, as the CTA is `flex-1`, and after it:
                          // to its right on a desktop, under it on a phone, where
                          // the minimum width is what makes it wrap.
                          heardAction('order-last min-w-48 flex-1')
                        : undefined
                    }
                    destructive={
                      // Delete stays phone-banking-only: it calls the phone list's
                      // own delete endpoint, and no other channel has one.
                      footerMode === 'done' &&
                      isPhoneBanking &&
                      phoneBanking && (
                        <Button
                          variant="ghostDestructive"
                          className="shrink-0"
                          onClick={() => setDeleteConfirmOpen(true)}
                        >
                          <Trash2Icon className="size-4" />
                          Delete
                        </Button>
                      )
                    }
                    primary={
                      // Door knocking has none. "Walk this route" was written
                      // for a drawer about ONE turf; with the campaign's turfs
                      // listed above, each carrying its own Continue, a single
                      // bottom CTA has to pick one of them for the candidate.
                      // Mark campaign done stays, in the secondary slot below:
                      // it is the one act that is about the campaign.
                      footerMode !== 'continue' || isDoorKnocking
                        ? null
                        : continueHref
                          ? {
                              kind: 'link',
                              label: continueLabel(
                                'phoneBanking',
                                phoneBanking?.peopleCalled ?? 0,
                              ),
                              href: continueHref,
                              // Close the details drawer before navigating so the
                              // destination surface (door knocking's walk sheet
                              // intercept, phone banking's call list route) doesn't
                              // render beneath this vaul drawer's z-50 body portal.
                              // For door knocking specifically the walk sheet lives
                              // in a fixed z-40 container per DoorKnockingFlow.tsx —
                              // it can't win a z-fight with the details drawer, so
                              // we clear it out of the way.
                              onClick: () => onOpenChange(false),
                            }
                          : // Both channels' hrefs are ids that ride the detail —
                            // phone banking's list, door knocking's turf — so
                            // neither is known for as long as that query is in
                            // flight. Holding the slot disabled beats letting the
                            // whole footer appear a beat after the drawer: the body
                            // is already showing its own loading line, and a CTA
                            // that materializes under a thumb already moving is
                            // worse than one that was visibly not ready yet. Only
                            // while loading: once the detail has failed the body
                            // says so and offers the recovery, and a button that can
                            // never enable is not a state to render.
                            detailQuery.isLoading
                            ? {
                                kind: 'disabled',
                                label: isDoorKnocking
                                  ? CONTINUE_LABELS.doorKnocking
                                  : CONTINUE_LABELS.phoneBanking,
                              }
                            : null
                    }
                    secondary={withHeard(
                      // Archive now applies to every finished row the history's
                      // Archive toggle can hide, door knocking included. What used to
                      // block it was reach, not policy: this row is the projection of
                      // a saved list, and until the detail carried the turf's id
                      // there was no way to write the source from here. It has one
                      // now, so the button calls the turf's endpoint (see the
                      // mutation) — one writer, both rows, still. Door knocking waits
                      // for the detail: without the turf id there is nothing to
                      // archive, and a button that resolves to a rejected mutation is
                      // worse than one that arrives a beat late.
                      // One full-width secondary per state, which is what the
                      // slot is shaped for. A live campaign gets the way to finish
                      // it; a finished one gets the shelf. Marking done is not
                      // offered when nothing is unfinished, because then the
                      // campaign is already done and the row reads `done` anyway.
                      footerMode === 'continue' &&
                        isDoorKnocking &&
                        unfinished.length > 0 ? (
                        <Button
                          // Ghost beside What we heard: two outlines side by side read
                          // as two equal choices, and this is the quieter one.
                          variant="outline"
                          className="w-full"
                          disabled={campaignLifecycle.pendingAction !== null}
                          onClick={() => setMarkCampaignDoneOpen(true)}
                        >
                          {copy.markDone}
                        </Button>
                      ) : (
                        // `none` alongside `done`, which is the one state this slot
                        // had no answer for. A row whose displayed label is not one
                        // of the four `lifecycleOf` knows (Draft, In review, Denied)
                        // gets mode `none`, and the drawer used to pass nothing at
                        // all — so a legacy request submitted before VO 2.0 and
                        // never fulfilled sat in history forever with no control on
                        // any surface able to move it.
                        //
                        // This does NOT invent a fifth mode, which is what the
                        // closed set exists to prevent: `ListDetailsFooter` renders
                        // whatever secondary it is given and only returns null when
                        // there is no action and no note, so nothing in
                        // `footerMode.ts` changes. Archive is ours rather than the
                        // canvas's, which is why it can answer for a state the
                        // canvas has no position for while the primary slot still
                        // cannot.
                        //
                        // Door knocking never reaches `none` (its envelope only
                        // carries in_progress/completed), and an ARCHIVED row keeps
                        // its underlying lifecycle here, which is what already keeps
                        // Restore reachable — so neither is affected.
                        (footerMode === 'done' || footerMode === 'none') &&
                          (!isDoorKnocking || campaignTurfs.length > 0) && (
                            <Button
                              variant="outline"
                              className="w-full"
                              disabled={archivePending}
                              onClick={toggleArchive}
                            >
                              <ArchiveIcon className="size-4" />
                              {isArchived
                                ? 'Restore from archive'
                                : 'Move to archive'}
                            </Button>
                          )
                      ),
                    )}
                    note={
                      // The turf is still the object, and the rail is still where a
                      // walk is managed — so the line stays, saying where this act
                      // also shows up rather than sending the candidate away to
                      // perform it.
                      footerMode === 'done' &&
                      isDoorKnocking &&
                      campaignTurfs.length > 0 &&
                      (campaignTurfs.length === 1
                        ? 'This archives the saved list too, so Door knocking and this record stay in step.'
                        : `This archives all ${campaignTurfs.length} saved lists too, so Door knocking and this record stay in step.`)
                    }
                  />
                )))
        }
      >
        {row && (
          <>
            {/* What people said is why an official opens a finished text,
                so it leads the drawer as its main action. It says nothing
                until somebody has replied, and a send on a priority opens
                the priority's results, the same page Priorities shows. */}
            {isServe && isSms && isCompleted && (
              <WhatWeHeardLink outreachId={row.id} isServe primary />
            )}

            {(audienceName || audienceLabels.length > 0) && (
              // "Applied filters" describes what BUILT the audience, which is
              // the right title for a send composed out of voter-file
              // criteria. A walk is cut from a saved list and the list is the
              // whole answer, so door knocking names the thing rather than
              // the act — and with the section saying it, the group's own
              // "Audience" label would say it twice.
              <DetailsSection
                title={
                  isDoorKnocking ? copy.audienceSection : 'Applied filters'
                }
              >
                {audienceName && (
                  <FilterGroup
                    title={isDoorKnocking ? undefined : 'Audience'}
                    values={[audienceName]}
                  />
                )}
                {audienceLabels.length > 0 && (
                  <FilterGroup title="Filters" values={audienceLabels} />
                )}
              </DetailsSection>
            )}

            {isFailedRobocall && (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-foreground">
                This send couldn&apos;t be delivered. You weren&apos;t charged.
              </div>
            )}

            {isHoldFailedRobocall && (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-foreground">
                Your payment didn&apos;t go through, so this call hasn&apos;t
                gone out. Update your card to resend it.
              </div>
            )}

            {/* Door knocking has no Overview. Its three cells were Date,
                Name and Channel — all three already in the header two inches
                above — and the Doors/People pair beside them was the anchor
                turf's, so it was withheld on every multi-turf campaign
                anyway. The per-turf figures are on the turfs. */}
            {!isDoorKnocking && (
              <DetailsSection title="Overview">
                <MetricGrid>
                  <Metric
                    icon={<CalendarIcon />}
                    label="Date"
                    value={
                      displayDate ? (
                        <ViewerLocalDate
                          {...shortOutreachDateTexts(displayDate, dateOptions)}
                        />
                      ) : (
                        '—'
                      )
                    }
                  />
                  <Metric
                    icon={<FileTextIcon />}
                    label="Name"
                    value={row.name || row.title || copy.untitled}
                  />
                  <Metric
                    icon={<RadioIcon />}
                    label="Channel"
                    value={getChannelLabel(row.outreachType)}
                  />
                  {isSocial ? (
                    <Metric
                      icon={<FileTextIcon />}
                      label="Platforms"
                      value={
                        platformCount
                          ? `${platformCount} platform${platformCount === 1 ? '' : 's'}`
                          : '—'
                      }
                    />
                  ) : isPhoneBanking ? (
                    <Metric
                      icon={<UsersRoundIcon />}
                      label="People"
                      value={
                        phoneBanking
                          ? phoneBanking.peopleTotal.toLocaleString()
                          : '—'
                      }
                    />
                  ) : isDoorKnocking ? (
                    // Doors and people are two figures on a walk, not one: a
                    // multi-unit building is one stop and many doors, and its
                    // residents are more people again. Both are the frozen
                    // route's, from the same aggregate the door-knocking rail
                    // reads — printing a second derivation of either is the
                    // two-denominator failure this feature has a rule against.
                    //
                    // Solo-campaign only. `OutreachDetail.doorKnocking` carries
                    // the ANCHOR turf's figures — not the campaign aggregate
                    // across siblings — so on a multi-turf campaign this pair
                    // would print anchor-only numbers labelled as campaign
                    // totals, which is exactly the two-denominator failure
                    // above. For multi-turf campaigns the per-turf figures live
                    // on the sibling section above; the drawer-level aggregate
                    // will need a real backend rollup before it can come back.
                    //
                    // A walk whose list is gone renders neither cell rather than
                    // two em-dashes, which is the rule this drawer already
                    // followed when it had no block at all: the sentence below
                    // says what happened, and a cell that can only say "—" adds
                    // nothing to it.
                    (row?.turfCount ?? 1) === 1 &&
                    (doorKnocking || detailQuery.isLoading) && (
                      <>
                        <Metric
                          icon={<DoorOpenIcon />}
                          label="Doors"
                          pending={detailQuery.isLoading}
                          value={
                            doorKnocking?.doorCount.toLocaleString() ?? '—'
                          }
                        />
                        <Metric
                          icon={<UsersRoundIcon />}
                          label="People"
                          pending={detailQuery.isLoading}
                          value={
                            doorKnocking?.peopleCount.toLocaleString() ?? '—'
                          }
                        />
                      </>
                    )
                  ) : (
                    <Metric
                      icon={<UsersRoundIcon />}
                      label="People"
                      value={
                        typeof sent === 'number' ? sent.toLocaleString() : '—'
                      }
                    />
                  )}
                  {isSocial && social && (
                    <Metric
                      icon={<FileTextIcon />}
                      label="Purpose"
                      value={
                        isServe
                          ? serveSocialPurposeLabel(social.purpose)
                          : socialPurposeLabel(social.purpose)
                      }
                    />
                  )}
                  {isSms && (
                    // The same count as Statistics' Opted out, so the two
                    // cannot disagree. 0 until the send has results.
                    <Metric
                      icon={<UserMinusIcon />}
                      label={OUTREACH_RESULTS_COPY.optedOut}
                      value={(results?.optedOut ?? 0).toLocaleString()}
                    />
                  )}
                </MetricGrid>
              </DetailsSection>
            )}

            {/* The detail resolves to no block when the saved list behind
                this walk has been deleted: the envelope and its paid route
                survive a tombstone, the list does not. It outlived the
                Overview section it used to sit in, because it is the one
                thing a walk with no list still has to say. */}
            {isDoorKnocking && !doorKnocking && !detailQuery.isLoading && (
              <p className="text-sm text-muted-foreground">
                This walk&apos;s saved list is no longer available, so its doors
                and knocking progress can&apos;t be shown.
              </p>
            )}

            {/* Manager assign/unassign for a self-run list (ENG-11056).
                Volunteers never open this drawer (their whole surface is
                /volunteer's own assignments page), so there's no second gate
                for them.
                Serve is excluded outright: team accounts are a Win feature
                (the roles are campaign roles), so an elected official is
                offered no assignment rather than one labelled in Win's
                vocabulary.

                Phone banking's alone. A canvasser is handed a TURF — one
                walk down one street — and a campaign is several of them, so
                assigning at this level meant naming somebody for work the
                product cannot hand them. The turfs carry their own menu
                (`TurfAssigneeMenu`), which writes to the same assignments
                endpoint against the turf's own envelope. */}
            {/* A draft is not a list yet, so there is nothing to hand out. */}
            {isPhoneBanking && !isServe && row.status !== 'draft' && (
              <OutreachAssigneesSection
                outreachId={row.id}
                outreachName={row.name || row.title || undefined}
              />
            )}

            {isSms && hasSmsResults && results && statRows && (
              <DetailsSection title={OUTREACH_RESULTS_COPY.title}>
                <OutreachResultsCard
                  basedOn={OUTREACH_RESULTS_COPY.basedOn(
                    results.contacts,
                    'text sent',
                    'texts sent',
                  )}
                  total={results.contacts}
                  rows={statRows}
                />
              </DetailsSection>
            )}

            {/* Read-only for v1: no heart, no unread dot, no composer and no
                filters — see SmsRepliesSection's own note. */}
            {isServe && isSms && hasSmsResults && (
              <>
                <SmsRepliesSection outreachId={row.id} mode="serve" />
              </>
            )}

            {!isServe &&
              isCompleted &&
              row.outreachType === OUTREACH_TYPES.p2p && (
                <WinSmsReplies outreachId={row.id} />
              )}

            {isPaidFlowSms && (
              <DetailsSection title="Payment details">
                {receiptFailed && (
                  <p className="text-sm text-muted-foreground">
                    We couldn&apos;t load the payment details. Close and try
                    again.
                  </p>
                )}
                {!receiptFailed && (
                  <MetricGrid>
                    <Metric
                      icon={<DollarSignIcon />}
                      label="Total cost"
                      value={isFreeSms ? 'Free' : `$${totalCost.toFixed(2)}`}
                    />
                    <Metric
                      icon={<HashIcon />}
                      label="Cost per outreach"
                      value={isFreeSms ? '—' : `$${PRICE_PER_TEXT.toFixed(3)}`}
                    />
                  </MetricGrid>
                )}
                {receiptUrl && (
                  <Button
                    type="button"
                    variant="ghostPrimary"
                    size="small"
                    icon={<ReceiptIcon aria-hidden />}
                    onClick={() => {
                      window.open(receiptUrl, '_blank', 'noopener')
                    }}
                  >
                    View receipt
                  </Button>
                )}
              </DetailsSection>
            )}

            {/* A poll draft has no composed message yet, only its question. */}
            {isPoll && (row.message || row.script) && (
              <DetailsSection title="Message">
                <Card className="p-3">
                  <p className="text-sm whitespace-pre-wrap text-foreground">
                    {row.message || row.script}
                  </p>
                </Card>
              </DetailsSection>
            )}

            {isSms && messageScript && (
              <WinSmsMessage
                script={messageScript}
                imageUrl={detailQuery.data?.imageUrl ?? row.imageUrl ?? null}
                isServe={isServe}
                fallback={
                  <DetailsSection title="Message">
                    {/* The stored script is already the fully composed send
                        (greeting + body + opt-out footer) — render it
                        verbatim, line breaks included. */}
                    <div className="space-y-3">
                      <Card className="p-3">
                        <p className="text-sm whitespace-pre-wrap text-foreground">
                          {servePreviewScript ?? messageScript}
                        </p>
                      </Card>
                      {servePreviewScript !== null &&
                        servePreviewScript !== messageScript && (
                          <p className="text-sm text-muted-foreground">
                            {SMS_GREETING_PREVIEW.caption}
                          </p>
                        )}
                    </div>
                  </DetailsSection>
                }
              />
            )}

            {isSocial && detailQuery.isLoading && (
              <StatusText
                tone="muted"
                icon={<Loader2Icon />}
                spinning
                className="text-sm"
              >
                Loading your posts…
              </StatusText>
            )}
            {isSocial && detailQuery.isError && (
              <p className="text-sm text-muted-foreground">
                We couldn&apos;t load these posts. Close and try again.
              </p>
            )}
            {isEmailRow(row) && row.status !== 'draft' && (
              <EmailDrawerSections id={row.id} isServe={isServe} />
            )}
            {social && (
              <section className="space-y-3">
                <Overline>Posts · {social.assets.length}</Overline>
                <p className="text-sm text-muted-foreground">
                  The text created for each platform. Copy any post again below.
                </p>
                <div className="space-y-4">
                  {social.assets.map((asset) => (
                    <SocialAssetCard key={asset.platform} asset={asset} />
                  ))}
                </div>
              </section>
            )}

            {isPhoneBanking && detailQuery.isLoading && (
              <StatusText
                tone="muted"
                icon={<Loader2Icon />}
                spinning
                className="text-sm"
              >
                Loading call progress…
              </StatusText>
            )}
            {isPhoneBanking && detailQuery.isError && (
              <p className="text-sm text-muted-foreground">
                We couldn&apos;t load the call progress. Close and try again.
              </p>
            )}

            {isDoorKnocking && detailQuery.isLoading && (
              <StatusText
                tone="muted"
                icon={<Loader2Icon />}
                spinning
                className="text-sm"
              >
                Loading knocking progress…
              </StatusText>
            )}
            {isDoorKnocking && detailQuery.isError && (
              <p className="text-sm text-muted-foreground">
                We couldn&apos;t load this walk&apos;s knocking progress. Close
                and try again.
              </p>
            )}

            {/* Unlike phone banking's, the turfs' progress does not give way
                to the results on a finished row: a walk is routinely ended
                with doors left unlogged, so how much of the list was covered
                is still worth showing beside its Statistics. */}
            {/* The campaign's own turfs: one row per turf, plus an "Add
                another turf" affordance that lands on the create flow scoped
                to this campaign. Rendered for every door-knocking row rather
                than only for `turfCount > 1`, so the add-turf path is
                reachable from a solo campaign — otherwise a candidate with
                one turf can never grow it, chicken-and-egg.

                **This is the only place a door-knocking campaign's progress
                is drawn.** There was a drawer-level Progress card below,
                shown only on a solo campaign because its figures are the
                ANCHOR turf's and would misreport a multi-turf one. Now that
                every turf card carries its own bar, that card was the same
                numbers a second time on the one campaign shape it appeared
                for. A campaign-wide rollup would need a real total rather
                than the anchor's, and nothing computes one yet. */}
            {isDoorKnocking && row && (
              <DoorKnockingResults
                anchorOutreachId={anchorOutreachId}
                isServe={isServe}
              />
            )}

            {isDoorKnocking && row && (
              <CampaignTurfList
                isServe={isServe}
                anchorOutreachId={anchorOutreachId}
                outreachId={row.id}
                canAddTurfs={!isCompleted && !isArchived}
                onOverlayOpenChange={setTurfOverlay}
                onTurfCompleted={handleTurfCompleted}
              />
            )}

            {isPhoneBanking && phoneBanking && !isCompleted && (
              <DetailsSection title="Progress">
                <Card className="gap-3 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">
                      {phoneBanking.peopleCalled.toLocaleString()} of{' '}
                      {phoneBanking.peopleTotal.toLocaleString()} reached
                    </span>
                    <span className="text-sm font-medium text-foreground">
                      {percentLabel(
                        phoneBanking.peopleCalled,
                        phoneBanking.peopleTotal,
                      )}
                    </span>
                  </div>
                  <Progress
                    value={
                      phoneBanking.peopleTotal > 0
                        ? (phoneBanking.peopleCalled /
                            phoneBanking.peopleTotal) *
                          100
                        : 0
                    }
                  />
                  <MetricGrid>
                    <Metric
                      icon={<CheckCircleIcon />}
                      label="Completed"
                      value={phoneBanking.peopleCalled.toLocaleString()}
                    />
                    <Metric
                      icon={<ClockIcon />}
                      label="Remaining"
                      value={(
                        phoneBanking.peopleTotal - phoneBanking.peopleCalled
                      ).toLocaleString()}
                    />
                  </MetricGrid>
                </Card>
              </DetailsSection>
            )}

            {isPhoneBanking && phoneBanking && !isCompleted && (
              <DetailsSection title="Payment details">
                <MetricGrid>
                  <Metric
                    icon={<DollarSignIcon />}
                    label="Total cost"
                    value="Free"
                  />
                  <Metric
                    icon={<DollarSignIcon />}
                    label="Cost per outreach"
                    value="—"
                  />
                </MetricGrid>
              </DetailsSection>
            )}

            {isPhoneBanking && phoneBanking && isCompleted && (
              <DetailsSection title={OUTREACH_RESULTS_COPY.title}>
                <OutreachResultsCard
                  basedOn={OUTREACH_RESULTS_COPY.basedOn(
                    phoneBanking.entriesCalled,
                    'call made',
                    'calls made',
                  )}
                  total={phoneBanking.entriesCalled}
                  rows={[
                    ...PHONE_BANKING_OUTCOME_ORDER.map((outcome) => ({
                      label: PHONE_BANKING_OUTCOME_LABEL[outcome],
                      count: phoneBanking.byOutcome[outcome],
                    })),
                    ...answerRows(phoneBanking, isServe),
                  ]}
                />
              </DetailsSection>
            )}
            {/* Serve's actionable half of the results: the Needs follow-up
                row above says what was asked during the campaign, this says
                what is still owed now and turns it into people to call. */}
            {isPhoneBanking &&
              phoneBanking &&
              isCompleted &&
              isServe &&
              row && (
                <FollowUpOutstandingSection
                  outreachId={row.id}
                  outreachName={row.name}
                  onCallList={onCallFollowUpList}
                />
              )}
          </>
        )}
      </ListDetailsSheetShell>

      {editOpen && row && messageScript && (
        <EditSmsMessageSheet
          outreachId={row.id}
          script={messageScript}
          imageUrl={detailQuery.data?.imageUrl ?? row.imageUrl ?? null}
          onClose={() => setEditOpen(false)}
          onSaved={(detail) => {
            queryClient.setQueryData(outreachDetailQueryKey(row.id), detail)
            setOutreaches(
              outreaches.map((o) =>
                o.id === row.id ? { ...o, script: detail.script } : o,
              ),
            )
            setEditOpen(false)
            successSnackbar('Message updated.')
          }}
          onLocked={() => {
            queryClient.invalidateQueries({
              queryKey: outreachDetailQueryKey(row.id),
            })
            setEditOpen(false)
            errorSnackbar(
              "Your text is queued for sending, so it can't be edited.",
            )
          }}
        />
      )}

      <AlertDialog open={cancelConfirmOpen} onOpenChange={setCancelConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{cancelCopy.confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {isCancelableRobocall
                ? "Are you sure? This can't be undone. Your calls won't be placed, and you won't be charged."
                : "Are you sure? This can't be undone. Your texts won't send, and any payment is refunded automatically."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={cancelMutation.isPending}
              onClick={() => row && cancelMutation.mutate(row.id)}
            >
              {cancelCopy.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={draftDeleteConfirmOpen}
        onOpenChange={setDraftDeleteConfirmOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this draft?</AlertDialogTitle>
            <AlertDialogDescription>
              {`This deletes the saved ${DRAFT_DELETE_NOUN[draftChannel]}. This can't be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteDraftMutation.isPending}
              onClick={() =>
                row &&
                deleteDraftMutation.mutate({
                  rowId: row.id,
                  channel: draftChannel,
                  outreachType: row.outreachType ?? '',
                  name: row.name ?? null,
                  listId: row.voterFileFilterId ?? null,
                  recipientCount: row.plannedRecipientCount ?? null,
                })
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this list?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the list and every logged call. This can not be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() =>
                row &&
                phoneBanking &&
                deleteMutation.mutate({
                  listId: phoneBanking.listId,
                  rowId: row.id,
                })
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <MarkDoneDialog
        target={
          markCampaignDoneOpen
            ? { kind: 'campaign', unfinishedTurfCount: unfinished.length }
            : null
        }
        onOpenChange={setMarkCampaignDoneOpen}
        pending={campaignLifecycle.pendingAction === 'complete'}
        onConfirm={markCampaignDone}
        isServe={isServe}
      />
    </>
  )
}
