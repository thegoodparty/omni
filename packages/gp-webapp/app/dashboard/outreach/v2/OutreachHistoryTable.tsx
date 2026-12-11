'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Badge,
  Button,
  Card,
  CheckboxLabel,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EllipsisVerticalIcon,
  IconButton,
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@styleguide'
import {
  ArchiveIcon,
  ArrowRightIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  CopyIcon,
  PencilIcon,
  PhoneIcon,
  Trash2Icon,
  SlidersHorizontalIcon,
} from '@styleguide/components/ui/icons'
import { parseISO } from 'date-fns'
import {
  outreachRowDate,
  shortOutreachDateTexts,
} from './outreachDate.util'
import ViewerLocalDate, { type DateTexts } from '@shared/ui/ViewerLocalDate'
import { OUTREACH_TYPES } from 'app/dashboard/outreach/constants'
import { ChannelBadge, HistoryStatusText } from './channelMeta'
import {
  getHistoryStatusLabel,
  isEmailRow,
  type HistoryRow,
} from './historyStatus.util'
import {
  SMS_CUTOFF_COPY,
  formatSmsCutoffDate,
} from 'app/dashboard/campaign-verification/verificationCopy'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'
import type { MembershipState } from 'app/dashboard/shared/membership/deriveMembershipState'
import {
  fetchOutreachDetail,
  useOutreachDetail,
  type OutreachDetailFetcher,
} from './useOutreachDetail'
import { useSmsResults } from './useOutreachResults'
import { getOutreachHistoryCopy } from './outreachHistoryCopy'
import { OUTREACH_RESULTS_COPY } from './outreachResultsCopy'
import { campaignResultsQueryOptions } from 'app/dashboard/door-knocking/native/turfQueries'
import { useWinPerCampaignPricingFlag } from '@shared/experiments/winPerCampaignPricingFlag'
import { useEmailSend } from './email/emailApi'
import type { RowFooterAction } from './listDetails/rowFooterActions'

const PAGE_SIZE = 10

interface OutreachHistoryTableProps {
  rows: HistoryRow[]
  // Optional: a caller with no row-click destination omits it, and rows
  // render as plain, non-interactive content instead of faking a clickable
  // row that does nothing.
  onRowClick?: (row: HistoryRow) => void
  // Per-row gate on top of `onRowClick`, for a caller whose drawer only
  // covers some row types (constituent-outreach: social rows only, since no
  // other Serve channel exists yet). Defaults to every row being clickable,
  // matching every existing caller's byte-identical behavior.
  rowClickable?: (row: HistoryRow) => boolean
  // Detail fetch used by the social/phone-banking metric cells above.
  // Defaults to Win's campaign-scoped read; the Serve caller threads its
  // org-scoped sibling the same bound-function way SocialFlow's `surface`
  // does, so this table never forks per surface.
  detailFetcher?: OutreachDetailFetcher
  // The candidate's membership state, read once by the hub — threaded down
  // only so a draft row's status can name the next step (draftLabelFor).
  // Omitted callers (constituent-outreach, whose drafts have nothing to
  // clear) get the same null default getHistoryStatusLabel already carries.
  membership?: MembershipState | null
  // Serve names this "outreach", never "campaign" or "supporters": the
  // strings live in `outreachHistoryCopy.ts`, keyed by this flag.
  isServe?: boolean
  // The row's More actions menu. A caller with none passed gets no menu
  // column, and a row with no action it can take gets no menu button.
  rowActions?: OutreachRowActions
}

export interface OutreachRowActions {
  // The row's drawer footer actions, offered here too (rowFooterActions.ts).
  footerActions: (row: HistoryRow) => RowFooterAction[]
  onFooterAction: (row: HistoryRow, action: RowFooterAction) => void
  canDuplicate: (row: HistoryRow) => boolean
  onDuplicate: (row: HistoryRow) => void
  canArchive: (row: HistoryRow) => boolean
  onArchive: (row: HistoryRow) => void
}

const FOOTER_ACTION_ICONS: Record<RowFooterAction['kind'], ReactNode> = {
  resume: <ArrowRightIcon />,
  continueCalling: <PhoneIcon />,
  editMessage: <PencilIcon />,
  editInvite: <PencilIcon />,
  cancelSend: <CircleSlashIcon />,
  markDone: <CircleCheckIcon />,
  deleteDraft: <Trash2Icon />,
  deleteList: <Trash2Icon />,
}

// The same More actions menu the voter list cards ship (ListCard.tsx). The
// row itself opens the drawer, so presses here stop at the menu.
const RowActionsMenu = ({
  row,
  actions,
}: {
  row: HistoryRow
  actions: OutreachRowActions
}) => {
  const duplicate = actions.canDuplicate(row)
  const archive = actions.canArchive(row)
  const footer = actions.footerActions(row)
  if (!duplicate && !archive && footer.length === 0) return null
  // The row's way forward leads, as it does in the drawer's footer, and a
  // destructive act comes last.
  const footerItem = (action: RowFooterAction) => (
    <DropdownMenuItem
      key={action.kind}
      variant={
        'destructive' in action && action.destructive
          ? 'destructive'
          : undefined
      }
      onClick={() => actions.onFooterAction(row, action)}
    >
      {FOOTER_ACTION_ICONS[action.kind]}
      {action.label}
    </DropdownMenuItem>
  )
  const isDestructive = (action: RowFooterAction) =>
    'destructive' in action && Boolean(action.destructive)
  return (
    <span
      className="inline-flex"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <IconButton
                variant="ghost"
                size="small"
                aria-label={`More actions for ${row.name || row.title || 'this outreach'}`}
              >
                <EllipsisVerticalIcon className="size-4" />
              </IconButton>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>More actions</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end">
          {footer.filter((a) => !isDestructive(a)).map(footerItem)}
          {duplicate && (
            <DropdownMenuItem onClick={() => actions.onDuplicate(row)}>
              <CopyIcon />
              Duplicate
            </DropdownMenuItem>
          )}
          {archive && (
            <DropdownMenuItem onClick={() => actions.onArchive(row)}>
              <ArchiveIcon />
              {row.archivedAt ? 'Restore from archive' : 'Move to archive'}
            </DropdownMenuItem>
          )}
          {footer.filter(isDestructive).map(footerItem)}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}

// Social rows carry no send counts on the list payload — the platform count
// lives on the detail (assets.length). One cached detail fetch per social
// row, shared with the drawer via the query key.
const SocialPlatformsMetric = ({
  id,
  detailFetcher,
}: {
  id: number
  detailFetcher: OutreachDetailFetcher
}) => {
  const { data } = useOutreachDetail(id, true, detailFetcher)
  const count = data?.social?.assets.length
  if (count === undefined) {
    return <span className="text-muted-foreground">—</span>
  }
  return (
    <>
      {count} platform{count === 1 ? '' : 's'}
    </>
  )
}

// An empty value reads as an em dash with per-campaign pricing on, the table
// exception to the no-em-dash rule, and as "n/a" otherwise.
const useEmptyValue = (): string => {
  const { enabled } = useWinPerCampaignPricingFlag(false)
  return enabled ? '—' : 'n/a'
}

// Prototype unit: "people called" for the phone channels, "people" elsewhere.
// "called" is a past tense: a call campaign that is still scheduled reaches
// people, the same way a scheduled text does, and only reads as called once
// it has run. Texting never changes tense (its count is people, not sends).
const peopleUnit = (
  type: HistoryRow['outreachType'],
  status: HistoryRow['status'],
): string =>
  (type === OUTREACH_TYPES.robocall || type === OUTREACH_TYPES.phoneBanking) &&
  status === 'completed'
    ? 'people called'
    : 'people'

// nativePhoneBanking carries no send counts on the list payload either — the
// live-called count lives on the detail's phoneBanking block, same pattern
// as SocialPlatformsMetric.
const PhoneBankingCalledMetric = ({
  id,
  detailFetcher,
}: {
  id: number
  detailFetcher: OutreachDetailFetcher
}) => {
  const { data } = useOutreachDetail(id, true, detailFetcher)
  const count = data?.phoneBanking?.peopleCalled
  if (count === undefined) {
    return <span className="text-muted-foreground">—</span>
  }
  return <>{count.toLocaleString()} people called</>
}

const PhoneBankingResultsMetric = ({
  id,
  detailFetcher,
  isServe,
}: {
  id: number
  detailFetcher: OutreachDetailFetcher
  isServe: boolean
}) => {
  const { data } = useOutreachDetail(id, true, detailFetcher)
  const count = isServe
    ? data?.phoneBanking?.byFollowUp.yes
    : data?.phoneBanking?.supporters
  if (count === undefined) {
    return <span className="text-muted-foreground">—</span>
  }
  return <>{getOutreachHistoryCopy(isServe).callResults(count)}</>
}

// A door-knocking envelope carries no send counts either, and unlike a text
// blast its figures do not stop moving when the campaign is created: doors get
// logged for as long as the walk runs. So both cells read the SAME live
// aggregate the rail and the details drawer read, rather than a snapshot taken
// at knock time that would disagree with them by the end of the first evening.
const DoorKnockingPeopleMetric = ({
  id,
  compact,
  detailFetcher,
}: {
  id: number
  compact?: boolean
  detailFetcher: OutreachDetailFetcher
}) => {
  const { data } = useOutreachDetail(id, true, detailFetcher)
  const count = data?.doorKnocking?.peopleCount
  if (count === undefined) {
    return <span className="text-muted-foreground">—</span>
  }
  if (compact) {
    return <>{count.toLocaleString()} people</>
  }
  return (
    <>
      <span className="text-sm">{count.toLocaleString()}</span>{' '}
      <span className="text-xs">people</span>
    </>
  )
}

// An email's counts live on its own send, so like door knocking they come
// off a per-row fetch. Nothing has been clicked before the send starts.
const EmailClickedMetric = ({
  id,
  isServe,
}: {
  id: number
  isServe: boolean
}) => {
  const { data } = useEmailSend(isServe, id)
  const counts = data?.deliveryCounts
  if (!counts) {
    return <span className="text-muted-foreground">—</span>
  }
  return <>{OUTREACH_RESULTS_COPY.clickedCount(counts.clicked, counts.sent)}</>
}

// Doors answered across every turf in the campaign, off the same results the
// drawer's Statistics card reads, so a multi-turf row has a number too.
const DoorKnockingAnsweredMetric = ({ anchorId }: { anchorId: number }) => {
  const { data } = useQuery(campaignResultsQueryOptions(anchorId))
  if (!data) {
    return <span className="text-muted-foreground">—</span>
  }
  return <>{OUTREACH_RESULTS_COPY.answeredCount(data.byOutcome.answered)}</>
}

// A robocall's count lives on its satellite, not the spine's text counts,
// so like phone banking it comes off the detail fetch. A draft has not been
// priced, so RowMetric reads its saved list count instead.
const RobocallPeopleMetric = ({
  row,
  compact,
  detailFetcher,
}: {
  row: HistoryRow
  compact?: boolean
  detailFetcher: OutreachDetailFetcher
}) => {
  const { data } = useOutreachDetail(row.id, true, detailFetcher)
  const emptyValue = useEmptyValue()
  const count = data?.robocall?.billableCount
  if (count === undefined) {
    return <span className="text-muted-foreground">—</span>
  }
  if (count === null) {
    return <span className="text-muted-foreground">{emptyValue}</span>
  }
  const unit = peopleUnit(row.outreachType, row.status)
  if (compact) {
    return (
      <>
        {count.toLocaleString()} {unit}
      </>
    )
  }
  return (
    <>
      <span className="text-sm">{count.toLocaleString()}</span>{' '}
      <span className="text-xs">{unit}</span>
    </>
  )
}

// Every door-knocking row carries one, a single turf included. The count is
// what the row's name is hiding: a campaign is many turfs collapsed onto
// their anchor, so without it "Elm St walk" reads as one list whatever it
// holds. Shown at one turf too, because a badge that appears only sometimes
// makes its absence look like missing data rather than a count of one.
//
// Door knocking only. `turfCount` is attached by
// `collapseDoorKnockingCampaigns` and no other channel has one, so gating on
// the type rather than on the number is what stops an SMS row reading
// "1 turf".
const TurfBadge = ({ row }: { row: HistoryRow }) => {
  if (row.outreachType !== OUTREACH_TYPES.nativeDoorKnocking) return null
  // A saved draft's turfs are not bought yet, so it counts none.
  if (row.status === 'draft') return null
  const count = row.turfCount ?? 1
  return (
    <Badge shape="pill" variant="soft" className="shrink-0">
      {count} {count === 1 ? 'turf' : 'turfs'}
    </Badge>
  )
}

// compact = the mobile card's flat text-xs line; the table cell splits the
// number (text-sm) from the unit (text-xs) per the prototype.
const RowMetric = ({
  row,
  compact,
  detailFetcher,
}: {
  row: HistoryRow
  compact?: boolean
  detailFetcher: OutreachDetailFetcher
}) => {
  const emptyValue = useEmptyValue()
  // A saved post has no platforms yet, a saved call list has called no one
  // and a saved door knocking campaign has no turfs, so none reads its
  // detail for a figure it cannot have.
  const flowDraft =
    row.status === 'draft' &&
    (row.outreachType === OUTREACH_TYPES.socialMedia ||
      row.outreachType === OUTREACH_TYPES.nativePhoneBanking ||
      row.outreachType === OUTREACH_TYPES.nativeDoorKnocking)
  if (flowDraft) {
    return <span className="text-muted-foreground">—</span>
  }
  if (row.outreachType === OUTREACH_TYPES.socialMedia) {
    return <SocialPlatformsMetric id={row.id} detailFetcher={detailFetcher} />
  }
  if (row.outreachType === OUTREACH_TYPES.nativePhoneBanking) {
    return (
      <PhoneBankingCalledMetric id={row.id} detailFetcher={detailFetcher} />
    )
  }
  if (row.outreachType === OUTREACH_TYPES.nativeDoorKnocking) {
    // Solo campaigns only. `OutreachDetail.doorKnocking` carries the ANCHOR
    // turf's figures, not an aggregate across siblings, so a collapsed
    // multi-turf row would print one turf's people under the whole
    // campaign's name. Same guard and same reason as the drawer's Overview
    // cells and progress bar; per-turf figures live on the sibling list.
    if ((row.turfCount ?? 1) > 1) {
      return <span className="text-muted-foreground">—</span>
    }
    return (
      <DoorKnockingPeopleMetric
        id={row.id}
        compact={compact}
        detailFetcher={detailFetcher}
      />
    )
  }
  if (row.outreachType === OUTREACH_TYPES.robocall && row.status !== 'draft') {
    return (
      <RobocallPeopleMetric
        row={row}
        compact={compact}
        detailFetcher={detailFetcher}
      />
    )
  }
  // A draft has no send counts yet; it shows how many people its list reached
  // when it was saved.
  const sent =
    row.status === 'draft'
      ? row.plannedRecipientCount
      : (row.textCount ?? row.billableTextCount)
  if (typeof sent === 'number') {
    if (compact) {
      return (
        <>
          {sent.toLocaleString()} {peopleUnit(row.outreachType, row.status)}
        </>
      )
    }
    return (
      <>
        <span className="text-sm">{sent.toLocaleString()}</span>{' '}
        <span className="text-xs">
          {peopleUnit(row.outreachType, row.status)}
        </span>
      </>
    )
  }
  return <span className="text-muted-foreground">{emptyValue}</span>
}

// Result metrics (responses, answers, supporters) arrive with the per-channel
// result sweeps in phases 2-4; until then every row shows the prototype's
// missing-results placeholder. Social keeps it permanently (engagements are
// cut from v1 by the social channel spec). nativePhoneBanking's results
// (supporter count) are already computed on the detail, so it fills the slot.
// A completed SMS row fills it on both surfaces — see below.

// A completed SMS row: "{responded} responded", off the same numbers the
// Statistics card reads, from each surface's own results read.
const SmsRespondedMetric = ({
  id,
  isServe,
}: {
  id: number
  isServe: boolean
}) => {
  const { data } = useSmsResults(id, true, isServe ? 'serve' : 'win')
  if (!data) {
    return <span className="text-muted-foreground">—</span>
  }
  return <>{OUTREACH_RESULTS_COPY.respondedCount(data.responded)}</>
}

// Which result metric a row shows, by channel and by surface.
const RowResults = ({
  row,
  detailFetcher,
  isServe,
}: {
  row: HistoryRow
  detailFetcher: OutreachDetailFetcher
  isServe?: boolean
}) => {
  if (
    row.status === 'completed' &&
    (row.outreachType === OUTREACH_TYPES.text ||
      row.outreachType === OUTREACH_TYPES.p2p)
  ) {
    return <SmsRespondedMetric id={row.id} isServe={Boolean(isServe)} />
  }
  if (
    row.outreachType === OUTREACH_TYPES.nativePhoneBanking &&
    row.status !== 'draft'
  ) {
    return (
      <PhoneBankingResultsMetric
        id={row.id}
        detailFetcher={detailFetcher}
        isServe={Boolean(isServe)}
      />
    )
  }
  if (
    row.outreachType === OUTREACH_TYPES.nativeDoorKnocking &&
    row.status !== 'draft'
  ) {
    return (
      <DoorKnockingAnsweredMetric anchorId={row.campaignOutreachId ?? row.id} />
    )
  }
  if (isEmailRow(row) && row.status !== 'draft') {
    return <EmailClickedMetric id={row.id} isServe={Boolean(isServe)} />
  }
  return <span className="text-muted-foreground">—</span>
}

// Filter vocabulary: one entry per channel pill (text and p2p are both "SMS").
const CHANNEL_FILTERS = [
  { key: 'social', label: 'Social media', types: [OUTREACH_TYPES.socialMedia] },
  {
    key: 'sms',
    label: 'SMS',
    types: [OUTREACH_TYPES.text, OUTREACH_TYPES.p2p],
  },
  { key: 'robocall', label: 'Robocall', types: [OUTREACH_TYPES.robocall] },
  {
    key: 'phone-bank',
    label: 'Phone banking',
    types: [OUTREACH_TYPES.phoneBanking, OUTREACH_TYPES.nativePhoneBanking],
  },
  {
    key: 'door',
    label: 'Door knocking',
    types: [OUTREACH_TYPES.doorKnocking, OUTREACH_TYPES.nativeDoorKnocking],
  },
  // Email rows carry a type the hand-rolled OUTREACH_TYPES doesn't list.
  { key: 'email', label: 'Email', types: ['email'] },
] as const

type ChannelFilterKey = (typeof CHANNEL_FILTERS)[number]['key']

const channelFilterKey = (
  type: HistoryRow['outreachType'],
): ChannelFilterKey | null =>
  CHANNEL_FILTERS.find((c) =>
    (c.types as readonly string[]).includes(type ?? ''),
  )?.key ?? null

// The unified label vocabulary across both legacy status maps.
const BASE_STATUS_FILTERS = [
  'Draft',
  'In review',
  'Denied',
  'Scheduled',
  'Sending',
  'In progress',
  'Done',
  'Pending payment',
  'Canceled',
] as const

// The names a saved draft's status takes while something is still in the way
// (historyStatus.util.ts's DRAFT_LABELS); one with nothing left reads Draft,
// already above. They are offered only when the caller passes a membership,
// since the label names the next step membership says is still open.
const DRAFT_STATUS_FILTERS = [
  'Pro needed',
  'Verification needed',
  'Verification in review',
  'PIN needed',
  'Texting closed',
] as const

type StatusFilterKey =
  | (typeof BASE_STATUS_FILTERS)[number]
  | (typeof DRAFT_STATUS_FILTERS)[number]

// Representative timestamp for newest-first sorting: the row's own date,
// falling back to createdAt (social rows never set the spine date).
const rowTime = (row: HistoryRow): number => {
  const shown = outreachRowDate(row)
  if (!shown) return 0
  // A day is a local calendar day, as it is shown, never UTC midnight.
  const time = (
    shown.dayOnly && typeof shown.raw === 'string'
      ? parseISO(shown.raw)
      : new Date(shown.raw)
  ).getTime()
  return Number.isNaN(time) ? 0 : time
}

// A paid draft shows the day it is planned for; its status says it is a draft.
// The texts pair keeps the server render and the browser's first pass identical.
const rowDisplayDate = (row: HistoryRow): DateTexts | null => {
  const shown = outreachRowDate(row)
  return shown
    ? shortOutreachDateTexts(shown.raw, {
        instant: !shown.dayOnly && isEmailRow(row),
      })
    : null
}

export const OutreachHistoryTable = ({
  rows,
  onRowClick,
  rowClickable = () => true,
  detailFetcher = fetchOutreachDetail,
  membership = null,
  isServe = false,
  rowActions,
}: OutreachHistoryTableProps) => {
  const { smsCutoffDate } = useSmsCompliance()
  const emptyValue = useEmptyValue()
  const textingClosedReason = SMS_CUTOFF_COPY.closedReason(
    smsCutoffDate ? formatSmsCutoffDate(smsCutoffDate) : null,
  )
  const [page, setPage] = useState(1)
  const [showArchive, setShowArchive] = useState(false)
  const [channelFilter, setChannelFilter] = useState<Set<ChannelFilterKey>>(
    () => new Set(CHANNEL_FILTERS.map((c) => c.key)),
  )
  // Keyed on WHETHER there is a membership, never on the object: the hub
  // re-renders often (rows refetch, window focus, a sheet opening) and a
  // membership identity in the dependency list re-seeded the filter set on
  // every one of them, restoring every box the candidate had unchecked.
  const hasMembership = membership !== null
  const statusFilters: readonly StatusFilterKey[] = useMemo(
    () =>
      hasMembership
        ? [...BASE_STATUS_FILTERS, ...DRAFT_STATUS_FILTERS]
        : BASE_STATUS_FILTERS,
    [hasMembership],
  )
  const [statusFilter, setStatusFilter] = useState<Set<StatusFilterKey>>(
    () => new Set(statusFilters),
  )
  // Membership arrives after the first render, so the five draft names
  // can join the set mid-mount; they start checked like every other filter.
  // Once only — a second widening would undo the candidate's own unchecking.
  const draftFiltersWidenedRef = useRef(hasMembership)
  useEffect(() => {
    if (!hasMembership || draftFiltersWidenedRef.current) return
    draftFiltersWidenedRef.current = true
    setStatusFilter((prev) => new Set([...prev, ...DRAFT_STATUS_FILTERS]))
  }, [hasMembership])

  const displayStatusLabel = (row: HistoryRow): string | null => {
    // An archived row reads "Archived" no matter what state it was shelved
    // in (prototype: effStatus) — the underlying status is a detail the
    // archive view doesn't relitigate.
    if (row.archivedAt) {
      return 'Archived'
    }
    return getHistoryStatusLabel(row, membership, isServe)
  }

  const visible = useMemo(
    () =>
      [...rows]
        .filter((row) => {
          if (Boolean(row.archivedAt) !== showArchive) return false
          // Rows outside both vocabularies (odd legacy types, null statuses)
          // always show — filters only subtract what they can name.
          const channel = channelFilterKey(row.outreachType)
          if (channel !== null && !channelFilter.has(channel)) return false
          const status = displayStatusLabel(row)
          return (
            status === null ||
            !(statusFilters as readonly string[]).includes(status) ||
            statusFilter.has(status as StatusFilterKey)
          )
        })
        .sort((a, b) => rowTime(b) - rowTime(a)),
    [rows, showArchive, channelFilter, statusFilter, statusFilters],
  )

  const activeFilterCount =
    CHANNEL_FILTERS.length -
    channelFilter.size +
    (statusFilters.length - statusFilter.size)

  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const paged = useMemo(
    () => visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [visible, currentPage],
  )

  // A new save prepends a row; snap back so it's visible.
  useEffect(() => {
    setPage(1)
  }, [rows.length])

  useEffect(() => {
    setPage(1)
  }, [showArchive, channelFilter, statusFilter])

  // Restoring the last archived row empties the archive, so the view goes
  // back to the active rows rather than leaving an empty archive up. Opening
  // an archive that was already empty stays put.
  const archivedRowCount = rows.filter((row) => row.archivedAt).length
  const prevArchivedRowCount = useRef(archivedRowCount)
  useEffect(() => {
    if (
      showArchive &&
      archivedRowCount === 0 &&
      prevArchivedRowCount.current > 0
    ) {
      setShowArchive(false)
    }
    prevArchivedRowCount.current = archivedRowCount
  }, [archivedRowCount, showArchive])

  const toggleChannel = (key: ChannelFilterKey, on: boolean) =>
    setChannelFilter((prev) => {
      const next = new Set(prev)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })

  const toggleStatus = (key: StatusFilterKey, on: boolean) =>
    setStatusFilter((prev) => {
      const next = new Set(prev)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })

  const clearFilters = () => {
    setChannelFilter(new Set(CHANNEL_FILTERS.map((c) => c.key)))
    setStatusFilter(new Set(statusFilters))
  }

  const activeRowCount = rows.filter((row) => !row.archivedAt).length

  const copy = getOutreachHistoryCopy(isServe)
  const emptyMessage =
    visible.length === 0 && activeFilterCount > 0
      ? copy.emptyFiltered
      : showArchive
        ? copy.emptyArchived
        : activeRowCount === 0 && rows.length > 0
          ? copy.emptyAllArchived
          : activeRowCount === 0
            ? copy.emptyNone
            : copy.emptyFiltered

  return (
    <section className="space-y-3 mt-10 mb-32">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-foreground">
            {showArchive ? copy.archivedTitle : copy.activeTitle}
          </h2>
          <p className="text-sm text-muted-foreground">
            {showArchive ? copy.archivedCaption : copy.activeCaption}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="small">
                <SlidersHorizontalIcon className="size-4" />
                Filters
                {activeFilterCount > 0 && (
                  <Badge shape="pill" className="ml-1">
                    {activeFilterCount}
                  </Badge>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-56 space-y-4">
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  Channel
                </p>
                {CHANNEL_FILTERS.filter(
                  // Email is behind a flag, so it is offered only once an
                  // email shows in the history.
                  (c) => c.key !== 'email' || rows.some(isEmailRow),
                ).map((c) => (
                  <CheckboxLabel
                    key={c.key}
                    id={`channel-${c.key}`}
                    label={c.label}
                    checked={channelFilter.has(c.key)}
                    onCheckedChange={(on) => toggleChannel(c.key, on === true)}
                  />
                ))}
              </div>
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  Status
                </p>
                {statusFilters.map((s) => (
                  <CheckboxLabel
                    key={s}
                    id={`status-${s}`}
                    label={s}
                    checked={statusFilter.has(s)}
                    onCheckedChange={(on) => toggleStatus(s, on === true)}
                  />
                ))}
              </div>
              {activeFilterCount > 0 && (
                <Button
                  variant="ghostPrimary"
                  size="small"
                  onClick={clearFilters}
                >
                  Clear filters
                </Button>
              )}
            </PopoverContent>
          </Popover>
          <Button
            variant="outline"
            size="small"
            onClick={() => setShowArchive((v) => !v)}
            aria-pressed={showArchive}
          >
            <ArchiveIcon className="size-4" />
            {showArchive ? 'Back to active' : 'Archive'}
          </Button>
        </div>
      </div>

      {/* Desktop table */}
      <Card className="hidden overflow-hidden p-0 lg:block">
        {/* Prototype table metrics: muted header labels, 44px data rows
            (vs the styleguide's 56px default), 16px first/last padding. */}
        <Table density="compact">
          <TableHeader>
            <TableRow>
              {/* w-14 reserves the widest "MMM d" so the mounted swap to the
                  viewer's day cannot resize the column under the row. */}
              <TableHead className="w-14 whitespace-nowrap">Date</TableHead>
              <TableHead className="whitespace-nowrap">Channel</TableHead>
              <TableHead className="w-full">{copy.nameColumn}</TableHead>
              <TableHead className="whitespace-nowrap">People</TableHead>
              <TableHead className="whitespace-nowrap">Results</TableHead>
              <TableHead className="text-right whitespace-nowrap">
                Status
              </TableHead>
              {rowActions && (
                <TableHead className="w-0">
                  <span className="sr-only">Actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={rowActions ? 7 : 6}
                  className="!h-24 text-center text-sm text-muted-foreground"
                >
                  {emptyMessage}
                </TableCell>
              </TableRow>
            ) : (
              paged.map((row) => {
                const clickable = Boolean(onRowClick) && rowClickable(row)
                const displayDate = rowDisplayDate(row)
                return (
                  <TableRow
                    key={row.id}
                    id={`outreach-row-${row.id}`}
                    role={clickable ? 'button' : undefined}
                    tabIndex={clickable ? 0 : undefined}
                    className={clickable ? 'cursor-pointer' : undefined}
                    onClick={clickable ? () => onRowClick?.(row) : undefined}
                    onKeyDown={
                      clickable
                        ? (e: React.KeyboardEvent<HTMLTableRowElement>) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              onRowClick?.(row)
                            }
                          }
                        : undefined
                    }
                  >
                    <TableCell
                      tone="muted"
                      className="whitespace-nowrap tabular-nums"
                    >
                      {displayDate ? (
                        <ViewerLocalDate {...displayDate} />
                      ) : (
                        <span className="text-muted-foreground">
                          {emptyValue}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <ChannelBadge type={row.outreachType} />
                    </TableCell>
                    <TableCell className="max-w-0">
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 truncate">
                          {row.name || row.title || copy.untitled}
                        </span>
                        <TurfBadge row={row} />
                      </span>
                    </TableCell>
                    <TableCell tone="muted" className="whitespace-nowrap">
                      <RowMetric row={row} detailFetcher={detailFetcher} />
                    </TableCell>
                    <TableCell tone="muted" className="whitespace-nowrap">
                      <RowResults
                        row={row}
                        detailFetcher={detailFetcher}
                        isServe={isServe}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <HistoryStatusText
                        label={displayStatusLabel(row)}
                        textingClosedReason={textingClosedReason}
                      />
                    </TableCell>
                    {rowActions && (
                      <TableCell className="!pl-0 text-right">
                        <RowActionsMenu row={row} actions={rowActions} />
                      </TableCell>
                    )}
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </Card>

      {/* Mobile cards */}
      <div className="space-y-2 lg:hidden">
        {visible.length === 0 ? (
          <Card className="p-6 text-center">
            <p className="text-sm text-muted-foreground">{emptyMessage}</p>
          </Card>
        ) : (
          paged.map((row) => {
            const clickable = Boolean(onRowClick) && rowClickable(row)
            const displayDate = rowDisplayDate(row)
            return (
              <Card
                key={row.id}
                role={clickable ? 'button' : undefined}
                tabIndex={clickable ? 0 : undefined}
                onClick={clickable ? () => onRowClick?.(row) : undefined}
                onKeyDown={
                  clickable
                    ? (e: React.KeyboardEvent<HTMLDivElement>) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onRowClick?.(row)
                        }
                      }
                    : undefined
                }
                className={cn('gap-1.5 p-4', clickable && 'cursor-pointer')}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="inline-block w-14 tabular-nums">
                      {displayDate ? (
                        <ViewerLocalDate {...displayDate} />
                      ) : (
                        emptyValue
                      )}
                    </span>
                    <ChannelBadge type={row.outreachType} />
                  </div>
                  <div className="flex items-center gap-1">
                    <HistoryStatusText
                      label={displayStatusLabel(row)}
                      textingClosedReason={textingClosedReason}
                    />
                    {rowActions && (
                      <RowActionsMenu row={row} actions={rowActions} />
                    )}
                  </div>
                </div>
                <span className="flex items-center gap-2 text-base text-foreground">
                  <span className="min-w-0 truncate">
                    {row.name || row.title || copy.untitled}
                  </span>
                  <TurfBadge row={row} />
                </span>
                <span className="text-xs text-muted-foreground">
                  <RowMetric row={row} compact detailFetcher={detailFetcher} />{' '}
                  ·{' '}
                  <RowResults
                    row={row}
                    detailFetcher={detailFetcher}
                    isServe={isServe}
                  />
                </span>
              </Card>
            )
          })
        )}
      </div>

      {pageCount > 1 && (
        <Pagination>
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious
                href="#"
                className={cn(
                  currentPage === 1 && 'pointer-events-none opacity-50',
                )}
                onClick={(e) => {
                  e.preventDefault()
                  if (currentPage > 1) setPage(currentPage - 1)
                }}
              />
            </PaginationItem>
            {Array.from({ length: pageCount }, (_, i) => i + 1).map((p) => (
              <PaginationItem key={p}>
                <PaginationLink
                  href="#"
                  isActive={p === currentPage}
                  onClick={(e) => {
                    e.preventDefault()
                    setPage(p)
                  }}
                >
                  {p}
                </PaginationLink>
              </PaginationItem>
            ))}
            <PaginationItem>
              <PaginationNext
                href="#"
                className={cn(
                  currentPage === pageCount && 'pointer-events-none opacity-50',
                )}
                onClick={(e) => {
                  e.preventDefault()
                  if (currentPage < pageCount) setPage(currentPage + 1)
                }}
              />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      )}
    </section>
  )
}
