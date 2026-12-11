'use client'

import { useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import {
  Badge,
  Box,
  Button,
  Flex,
  IconButton,
  Table,
  Tabs,
  Text,
  TextField,
  Tooltip,
} from '@radix-ui/themes'
import { HiOutlineInformationCircle } from 'react-icons/hi'
import type {
  AdminSmsQueueReview,
  SmsApprovalQueueItem,
  SmsApprovalStatus,
} from '@goodparty_org/contracts'
import { formatDateTime, formatLocalSendTime } from '@/lib/utils/date'
import {
  REVIEW_VERDICT_COLORS,
  REVIEW_VERDICT_LABELS,
  STATUS_COLORS,
  STATUS_LABELS,
  TAB_STATUSES,
  type QueueTab,
} from '../types'

interface SmsQueueProps {
  items: SmsApprovalQueueItem[]
  viewerName: string | null
}

const MINE_PARAM = 'mine'

// Clerk full name vs HubSpot owner name — no shared id exists, so the
// match is name equality after trim/case normalization. A mismatch just
// means the filter shows nothing.
const normalizeName = (name: string) => name.trim().toLowerCase()

type SortKey = 'candidate' | 'sendDate' | 'assigned'
type SortDir = 'asc' | 'desc'

const TAB_LABELS: Record<QueueTab, string> = {
  awaiting: 'Awaiting review',
  booked: 'Booked',
  sent: 'Sent',
  denied: 'Denied',
  canceled: 'Canceled',
}

const tabLabel = (tab: QueueTab, count: number) =>
  `${TAB_LABELS[tab]} (${count})`

// Pre-approval, a paused vendor job is the normal resting state; once the
// send is booked, anything but active means it will not go out.
const isBooked = (status: SmsApprovalStatus) =>
  status === 'canvass_requested' || status === 'peerly_approved'

const isFlagged = (review: AdminSmsQueueReview) =>
  review !== null && review.verdict !== 'pass'

const compareItems = (
  a: SmsApprovalQueueItem,
  b: SmsApprovalQueueItem,
  key: SortKey
): number => {
  if (key === 'candidate') {
    return (a.candidateName ?? '').localeCompare(b.candidateName ?? '')
  }
  if (key === 'assigned') {
    // Unassigned rows sort last so assigned work groups together.
    if (!a.assignedPa || !b.assignedPa) {
      return (a.assignedPa ? 0 : 1) - (b.assignedPa ? 0 : 1)
    }
    return a.assignedPa.localeCompare(b.assignedPa)
  }
  // Rows without a send date sort last regardless of direction.
  const aTime = a.sendAt ? new Date(a.sendAt).getTime() : Infinity
  const bTime = b.sendAt ? new Date(b.sendAt).getTime() : Infinity
  return aTime - bTime
}

export function SmsQueue({ items, viewerName }: SmsQueueProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [tab, setTab] = useState<QueueTab>('awaiting')
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('sendDate')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [flaggedOnly, setFlaggedOnly] = useState(false)

  const viewer = viewerName?.trim() ? normalizeName(viewerName) : null
  const mineOnly = viewer !== null && searchParams.get(MINE_PARAM) === '1'

  // The mine filter lives in the URL so it survives the router.refresh()
  // after approve/deny and a full page reload.
  const toggleMine = () => {
    const params = new URLSearchParams(searchParams.toString())
    if (mineOnly) {
      params.delete(MINE_PARAM)
    } else {
      params.set(MINE_PARAM, '1')
    }
    const queryString = params.toString()
    router.replace(
      `/dashboard/sms-outreach${queryString ? `?${queryString}` : ''}`,
      { scroll: false }
    )
  }

  const scoped = useMemo(
    () =>
      mineOnly
        ? items.filter(
            (item) =>
              item.assignedPa !== null &&
              normalizeName(item.assignedPa) === viewer
          )
        : items,
    [items, mineOnly, viewer]
  )

  const byTab = (key: QueueTab) =>
    scoped.filter((item) => TAB_STATUSES[key].includes(item.approvalStatus))

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase()
    const filtered = scoped.filter(
      (item) =>
        TAB_STATUSES[tab].includes(item.approvalStatus) &&
        (!flaggedOnly || isFlagged(item.review)) &&
        (query.length === 0 ||
          [item.candidateName, item.name, item.campaignSlug].some((field) =>
            (field ?? '').toLowerCase().includes(query)
          ))
    )
    const sorted = [...filtered].sort((a, b) => compareItems(a, b, sortKey))
    return sortDir === 'asc' ? sorted : sorted.reverse()
  }, [scoped, tab, search, sortKey, sortDir, flaggedOnly])

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc')
    } else {
      setSortKey(key)
      setSortDir('asc')
    }
  }

  const sortIndicator = (key: SortKey) =>
    sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''

  return (
    <Box mt="4">
      <Flex
        gap="3"
        align="center"
        justify="between"
        wrap="wrap"
        direction={{ initial: 'column', sm: 'row' }}
      >
        <Tabs.Root
          value={tab}
          onValueChange={(value) => setTab(value as QueueTab)}
        >
          <Tabs.List>
            {(
              ['awaiting', 'booked', 'sent', 'denied', 'canceled'] as const
            ).map((key) => (
              <Tabs.Trigger key={key} value={key}>
                {tabLabel(key, byTab(key).length)}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </Tabs.Root>
        <Flex gap="3" align="center">
          {viewer !== null && (
            <Button
              variant={mineOnly ? 'solid' : 'outline'}
              aria-pressed={mineOnly}
              onClick={toggleMine}
            >
              My approvals
            </Button>
          )}
          <Button
            variant={flaggedOnly ? 'solid' : 'outline'}
            aria-pressed={flaggedOnly}
            onClick={() => setFlaggedOnly(!flaggedOnly)}
          >
            Flagged
          </Button>
          <TextField.Root
            placeholder="Search candidate, campaign, or slug…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search campaigns"
            style={{ minWidth: 220 }}
          />
        </Flex>
      </Flex>

      {visible.length === 0 ? (
        <Text color="gray" size="3" mt="4" as="p">
          {search.trim().length > 0
            ? 'No campaigns match your search.'
            : mineOnly
              ? 'No approvals assigned to you here.'
              : 'Nothing here right now.'}
        </Text>
      ) : (
        <Table.Root mt="4">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell
                aria-sort={
                  sortKey === 'candidate'
                    ? sortDir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : undefined
                }
              >
                <Button
                  variant="ghost"
                  color="gray"
                  onClick={() => toggleSort('candidate')}
                >
                  Candidate{sortIndicator('candidate')}
                </Button>
              </Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Campaign</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell
                aria-sort={
                  sortKey === 'assigned'
                    ? sortDir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : undefined
                }
              >
                <Button
                  variant="ghost"
                  color="gray"
                  onClick={() => toggleSort('assigned')}
                >
                  Assigned to{sortIndicator('assigned')}
                </Button>
              </Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell
                aria-sort={
                  sortKey === 'sendDate'
                    ? sortDir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : undefined
                }
              >
                <Flex align="center" gap="1">
                  <Button
                    variant="ghost"
                    color="gray"
                    onClick={() => toggleSort('sendDate')}
                  >
                    Send time{sortIndicator('sendDate')}
                  </Button>
                  <Tooltip content="Shown in each contact's local time, the same as Peerly.">
                    <IconButton
                      variant="ghost"
                      color="gray"
                      size="1"
                      aria-label="About send times"
                    >
                      <HiOutlineInformationCircle />
                    </IconButton>
                  </Tooltip>
                </Flex>
              </Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Audience</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Standards</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Review</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Readiness</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {visible.map((item) => (
              <Table.Row
                key={item.id}
                className="cursor-pointer hover:bg-[var(--gray-a2)]"
                onClick={(event) => {
                  // Leave modified clicks alone — the campaign link is the
                  // open-in-new-tab affordance; the row must not hijack.
                  if (event.metaKey || event.ctrlKey || event.shiftKey) return
                  router.push(`/dashboard/sms-outreach/${item.id}`)
                }}
              >
                <Table.Cell>
                  <Flex direction="column">
                    <Text size="2">{item.candidateName ?? '—'}</Text>
                    <Text size="1" color="gray">
                      {item.campaignSlug}
                    </Text>
                  </Flex>
                </Table.Cell>
                <Table.Cell>
                  <Link
                    href={`/dashboard/sms-outreach/${item.id}`}
                    className="text-[var(--accent-11)] hover:underline"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {item.name ?? `Campaign ${item.id}`}
                  </Link>
                </Table.Cell>
                <Table.Cell>
                  {item.assignedPa ?? (
                    <Text size="2" color="gray">
                      Unassigned
                    </Text>
                  )}
                </Table.Cell>
                <Table.Cell>
                  {formatLocalSendTime(
                    item.scheduledLocalDate,
                    item.scheduledLocalTime
                  ) ?? formatDateTime(item.sendAt)}
                </Table.Cell>
                <Table.Cell>
                  {(
                    item.textCount ?? item.billableTextCount
                  )?.toLocaleString() ?? '—'}
                  {item.paid ? '' : ' (free)'}
                </Table.Cell>
                <Table.Cell>
                  {item.standards === null ? (
                    <Badge color="gray">No message</Badge>
                  ) : item.standards.passed ? (
                    <Badge color="green">Pass</Badge>
                  ) : (
                    <Badge color="red">
                      {item.standards.failures.length} issue
                      {item.standards.failures.length === 1 ? '' : 's'}
                    </Badge>
                  )}
                </Table.Cell>
                <Table.Cell>
                  {item.review && (
                    <Flex gap="1" align="center">
                      <Badge color={REVIEW_VERDICT_COLORS[item.review.verdict]}>
                        {REVIEW_VERDICT_LABELS[item.review.verdict]}
                      </Badge>
                      {item.review.shadow && (
                        <Badge color="gray" variant="soft">
                          shadow
                        </Badge>
                      )}
                    </Flex>
                  )}
                </Table.Cell>
                <Table.Cell>
                  {item.approvalStatus === 'canceled' ||
                  item.approvalStatus === 'sent' ? (
                    <Text size="2" color="gray">
                      —
                    </Text>
                  ) : item.job === null ? (
                    <Badge color="gray">Vendor read failed</Badge>
                  ) : item.job.deliverabilityCheckError ? (
                    <Badge color="red">Deliverability error</Badge>
                  ) : isBooked(item.approvalStatus) &&
                    item.job.status !== 'active' ? (
                    // A booked job that is not active will sit idle on send
                    // day — the one state CAS must act on from here.
                    <Badge color="amber">Needs activation</Badge>
                  ) : isBooked(item.approvalStatus) ? (
                    <Badge color="green">Active</Badge>
                  ) : (
                    <Badge color="green">Ready</Badge>
                  )}
                </Table.Cell>
                <Table.Cell>
                  <Flex direction="column" gap="1" align="start">
                    <Badge color={STATUS_COLORS[item.approvalStatus]}>
                      {STATUS_LABELS[item.approvalStatus]}
                    </Badge>
                    {item.candidateEditedAt && (
                      <Badge color="blue">Edited by candidate</Badge>
                    )}
                  </Flex>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      )}
    </Box>
  )
}
