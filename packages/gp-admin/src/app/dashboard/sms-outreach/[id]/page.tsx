import { Metadata } from 'next'
import Link from 'next/link'
import { auth } from '@clerk/nextjs/server'
import { notFound, redirect } from 'next/navigation'
import {
  Badge,
  Box,
  Card,
  Container,
  DataList,
  Flex,
  Heading,
  Text,
} from '@radix-ui/themes'
import { SMS_REVIEW_RULE_COPY } from '@goodparty_org/contracts'
import { PERMISSIONS } from '@/lib/permissions'
import {
  formatDate,
  formatDateTime,
  formatLocalSendTime,
  formatLocalTimeString,
} from '@/lib/utils/date'
import { getSmsDetail } from '../actions'
import {
  REVIEW_VERDICT_COLORS,
  REVIEW_VERDICT_LABELS,
  STANDARDS_RULE_LABELS,
  STATUS_COLORS,
  STATUS_LABELS,
} from '../types'
import { ApproveDenyActions } from '../components/ApproveDenyActions'
import { CancelAction } from '../components/CancelAction'
import { EditDateAction } from '../components/EditDateAction'
import { EditMessageAction } from '../components/EditMessageAction'
import { SmsMessagePreview } from '../components/SmsMessagePreview'
import { ReplaceJobAction } from '../components/ReplaceJobAction'
import { SendTestAction } from '../components/SendTestAction'

export const metadata: Metadata = {
  title: 'SMS Campaign Review | GP Admin',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
}

export default async function Page({ params }: PageProps) {
  const { has, orgId } = await auth()
  if (!has?.({ permission: PERMISSIONS.READ_CAMPAIGNS }) || !orgId) {
    redirect('/dashboard/users')
  }
  const canDecide = has({ role: 'org:admin' })

  const { id: idParam } = await params
  const id = Number(idParam)
  if (!Number.isInteger(id) || id < 1) notFound()

  let detail
  try {
    detail = await getSmsDetail(id)
  } catch {
    notFound()
  }
  const { item, stats } = detail
  // Nothing is left to change once the send is over or ended.
  const isClosed =
    item.approvalStatus === 'canceled' || item.approvalStatus === 'sent'
  const canvassersBooked =
    item.approvalStatus === 'canvass_requested' ||
    item.approvalStatus === 'peerly_approved' ||
    item.job?.hasCanvassersScheduled === true ||
    item.job?.peerlyApproved === true
  // gp-api decides what each mode allows (a sent or sending job can only be
  // linked, never canceled); the page only hides it where nothing is left.
  const canReplaceJob =
    canDecide && item.approvalStatus !== 'canceled' && item.jobId !== null

  return (
    <Container size="3">
      <Link
        href="/dashboard/sms-outreach"
        className="text-[var(--accent-11)] hover:underline"
      >
        ← SMS outreach queue
      </Link>

      <Flex align="center" gap="3" mt="3" mb="1">
        <Heading size="6">{item.name ?? `Campaign ${item.id}`}</Heading>
        <Badge color={STATUS_COLORS[item.approvalStatus]} size="2">
          {STATUS_LABELS[item.approvalStatus]}
        </Badge>
      </Flex>
      <Text color="gray" size="2">
        {item.candidateName ?? 'Unknown candidate'} · {item.campaignSlug}
      </Text>

      <Flex gap="4" mt="4" direction={{ initial: 'column', md: 'row' }}>
        <Box flexGrow="1" style={{ minWidth: 0 }}>
          <Card>
            <Heading size="3" mb="2">
              {item.approvalStatus === 'sent'
                ? 'Message as it sent'
                : 'Message as it will send'}
            </Heading>
            <SmsMessagePreview
              imageUrl={item.imageUrl}
              script={item.script}
              senderName={item.candidateName}
            />
            {canDecide && !isClosed && (
              <Box mt="3">
                <Flex gap="3">
                  {item.script && (
                    <EditMessageAction id={item.id} script={item.script} />
                  )}
                  <EditDateAction
                    id={item.id}
                    sendAt={
                      item.sendAt ? new Date(item.sendAt).toISOString() : null
                    }
                    scheduledLocalDate={item.scheduledLocalDate}
                    scheduledLocalTime={item.scheduledLocalTime}
                  />
                </Flex>
              </Box>
            )}
            {canDecide && !isClosed && (
              <Box mt="3">
                <SendTestAction id={item.id} />
              </Box>
            )}
            {item.adminEditedAt && (
              <Text size="1" color="gray" mt="2" as="p">
                Edited by {item.adminEditedBy} on{' '}
                {formatDate(item.adminEditedAt)}
              </Text>
            )}
          </Card>

          <Card mt="4">
            <Heading size="3" mb="2">
              Standards check
            </Heading>
            {item.standards === null ? (
              <Text size="2" color="gray">
                No message recorded.
              </Text>
            ) : item.standards.passed ? (
              <Badge color="green">All checks pass</Badge>
            ) : (
              <Flex direction="column" gap="1">
                {item.standards.failures.map((rule) => (
                  <Text key={rule} size="2" color="red">
                    • {STANDARDS_RULE_LABELS[rule]}
                  </Text>
                ))}
                <Text size="1" color="gray" mt="1">
                  Advisory — approval is still yours to make.
                </Text>
              </Flex>
            )}
          </Card>

          {item.review && (
            <Card mt="4">
              <Flex align="center" gap="2" mb="2">
                <Heading size="3">Automated review</Heading>
                <Badge color={REVIEW_VERDICT_COLORS[item.review.verdict]}>
                  {REVIEW_VERDICT_LABELS[item.review.verdict]}
                </Badge>
                {item.review.shadow && (
                  <Badge color="gray" variant="soft">
                    shadow
                  </Badge>
                )}
              </Flex>
              {item.review.findings.filter(
                (finding) => finding.verdict !== 'pass' || finding.note
              ).length === 0 ? (
                <Text size="2" color="gray">
                  No findings.
                </Text>
              ) : (
                <Flex direction="column" gap="2">
                  {item.review.findings
                    .filter(
                      (finding) => finding.verdict !== 'pass' || finding.note
                    )
                    .map((finding) => (
                      <Flex key={finding.rule} direction="column">
                        <Text
                          size="2"
                          color={REVIEW_VERDICT_COLORS[finding.verdict]}
                        >
                          • {SMS_REVIEW_RULE_COPY[finding.rule].staff}
                        </Text>
                        {finding.note && (
                          <Text size="1" color="gray" ml="3">
                            {finding.note}
                          </Text>
                        )}
                      </Flex>
                    ))}
                </Flex>
              )}
              <Text size="1" color="gray" mt="2" as="p">
                Reviewed {formatDateTime(item.review.createdAt)}. Advisory;
                approval is still yours to make.
              </Text>
            </Card>
          )}
        </Box>

        <Box width={{ initial: '100%', md: '320px' }} flexShrink="0">
          <Card>
            <Heading size="3" mb="2">
              Send details
            </Heading>
            <DataList.Root size="2">
              <DataList.Item>
                <DataList.Label>Assigned to</DataList.Label>
                <DataList.Value>
                  {item.assignedPa ?? 'Unassigned'}
                </DataList.Value>
              </DataList.Item>
              <DataList.Item>
                <DataList.Label>Send time</DataList.Label>
                <DataList.Value>
                  <Flex direction="column">
                    <Text size="2">
                      {formatLocalSendTime(
                        item.scheduledLocalDate,
                        item.scheduledLocalTime
                      ) ?? formatDateTime(item.sendAt)}
                    </Text>
                    <Text size="1" color="gray">
                      Each contact&apos;s local time, the same as Peerly. Texts
                      go out between{' '}
                      {formatLocalTimeString(item.scheduledLocalTime) ?? '9am'}{' '}
                      and 9pm, not at an exact minute.
                    </Text>
                  </Flex>
                </DataList.Value>
              </DataList.Item>
              <DataList.Item>
                <DataList.Label>Audience</DataList.Label>
                <DataList.Value>
                  {(
                    item.textCount ?? item.billableTextCount
                  )?.toLocaleString() ?? '—'}{' '}
                  {item.paid ? '(paid)' : '(free texts)'}
                </DataList.Value>
              </DataList.Item>
              <DataList.Item>
                <DataList.Label>Vendor job</DataList.Label>
                <DataList.Value>
                  {item.approvalStatus === 'canceled' ? (
                    'Deleted with the cancel'
                  ) : item.job === null ? (
                    'Live read failed'
                  ) : item.job.deliverabilityCheckError ? (
                    <Text color="red">{item.job.deliverabilityCheckError}</Text>
                  ) : (item.approvalStatus === 'canvass_requested' ||
                      item.approvalStatus === 'peerly_approved') &&
                    item.job.status !== 'active' ? (
                    <Text color="amber">
                      {item.job.status}
                      {item.job.peerlyApproved ? ' · vendor approved' : ''} —
                      needs activation in Peerly or it will not send
                    </Text>
                  ) : (
                    `${item.job.status}${
                      item.job.peerlyApproved ? ' · vendor approved' : ''
                    }`
                  )}
                </DataList.Value>
              </DataList.Item>
              {item.approvedAt && (
                <DataList.Item>
                  <DataList.Label>Approved</DataList.Label>
                  <DataList.Value>
                    {formatDate(item.approvedAt)} · {item.approvedBy}
                  </DataList.Value>
                </DataList.Item>
              )}
              {item.deniedAt && (
                <DataList.Item>
                  <DataList.Label>Denied</DataList.Label>
                  <DataList.Value>
                    {formatDate(item.deniedAt)} · {item.deniedBy}
                    {item.deniedReason ? ` — ${item.deniedReason}` : ''}
                  </DataList.Value>
                </DataList.Item>
              )}
              {item.jobReplacedAt && (
                <DataList.Item>
                  <DataList.Label>Job replaced</DataList.Label>
                  <DataList.Value>
                    <Flex direction="column">
                      <Text size="2">
                        {formatDate(item.jobReplacedAt)} · {item.jobReplacedBy}
                      </Text>
                      {item.jobReplaceReason && (
                        <Text size="1" color="gray">
                          {item.jobReplaceReason}
                        </Text>
                      )}
                      {item.previousJobId && (
                        <Text size="1" color="gray">
                          Old Peerly job {item.previousJobId}
                        </Text>
                      )}
                    </Flex>
                  </DataList.Value>
                </DataList.Item>
              )}
              {item.canceledAt && (
                <DataList.Item>
                  <DataList.Label>Canceled</DataList.Label>
                  <DataList.Value>
                    {formatDate(item.canceledAt)} ·{' '}
                    {item.canceledByAdmin
                      ? `${item.canceledBy ?? 'staff'} (staff)`
                      : item.canceledBy
                        ? `${item.canceledBy} (candidate)`
                        : 'candidate'}
                  </DataList.Value>
                </DataList.Item>
              )}
            </DataList.Root>
          </Card>

          {stats && (
            <Card mt="4">
              <Heading size="3" mb="2">
                Delivery
              </Heading>
              <DataList.Root size="2">
                <DataList.Item>
                  <DataList.Label>Sent</DataList.Label>
                  <DataList.Value>
                    {stats.sentTotal.toLocaleString()}
                  </DataList.Value>
                </DataList.Item>
                <DataList.Item>
                  <DataList.Label>Delivered</DataList.Label>
                  <DataList.Value>
                    {stats.delivered.toLocaleString()}
                  </DataList.Value>
                </DataList.Item>
                <DataList.Item>
                  <DataList.Label>Failed</DataList.Label>
                  <DataList.Value>
                    {stats.deliveryFailed.toLocaleString()}
                  </DataList.Value>
                </DataList.Item>
                <DataList.Item>
                  <DataList.Label>Replies</DataList.Label>
                  <DataList.Value>
                    {stats.receivedTotal.toLocaleString()}
                  </DataList.Value>
                </DataList.Item>
                <DataList.Item>
                  <DataList.Label>Vendor cost</DataList.Label>
                  <DataList.Value>${stats.totalCost.toFixed(2)}</DataList.Value>
                </DataList.Item>
              </DataList.Root>
            </Card>
          )}

          {canReplaceJob && (
            <Box mt="4">
              <ReplaceJobAction
                id={item.id}
                jobId={item.jobId ?? ''}
                sendAt={
                  item.sendAt ? new Date(item.sendAt).toISOString() : null
                }
                scheduledLocalTime={item.scheduledLocalTime}
                alreadySent={item.approvalStatus === 'sent'}
                canvassersBooked={canvassersBooked}
              />
            </Box>
          )}
          {canDecide && item.approvalStatus === 'awaiting_review' && (
            <Box mt="4">
              <ApproveDenyActions
                id={item.id}
                scheduledLocalDate={item.scheduledLocalDate}
                sendAt={
                  item.sendAt ? new Date(item.sendAt).toISOString() : null
                }
              />
            </Box>
          )}
          {canDecide && !isClosed && (
            <Box mt="4">
              <CancelAction
                id={item.id}
                paid={item.paid}
                canvassersBooked={canvassersBooked}
              />
            </Box>
          )}
        </Box>
      </Flex>
    </Container>
  )
}
