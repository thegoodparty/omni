import Link from 'next/link'
import { Badge, Table, Text } from '@radix-ui/themes'
import type {
  AdminCampaignPayment,
  AdminCampaignPaymentStatus,
} from '@/shared/gpApi'
import type { CampaignPaymentsResult } from '@/app/dashboard/campaigns/paymentActions'
import { formatDateTime } from '@/lib/utils/date'
import { stripeDashboardUrl } from '@/shared/util/stripeDashboard.util'
import { InfoCard } from './InfoCard'

type BadgeColor = 'green' | 'blue' | 'gray' | 'amber' | 'red'

const STATUS_BADGES: Record<
  AdminCampaignPaymentStatus,
  { label: string; color: BadgeColor }
> = {
  succeeded: { label: 'Paid', color: 'green' },
  requires_capture: { label: 'Held', color: 'blue' },
  processing: { label: 'Processing', color: 'amber' },
  requires_action: { label: 'Needs action', color: 'amber' },
  requires_confirmation: { label: 'Not confirmed', color: 'gray' },
  requires_payment_method: { label: 'Failed', color: 'red' },
  canceled: { label: 'Canceled', color: 'gray' },
}

const DESCRIPTION_LABELS: Record<string, string> = {
  TEXT: 'Text send',
  SERVE_TEXT: 'Text send',
  POLL: 'Poll',
  PLAN: 'Plan',
  DOMAIN_REGISTRATION: 'Domain',
  email: 'Email send hold',
  robocall_fresh_charge: 'Robocall charge',
}

const formatAmount = (cents: number, currency: string) =>
  (cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
  })

const paymentDescription = ({ description }: AdminCampaignPayment) =>
  description ? (DESCRIPTION_LABELS[description] ?? description) : '—'

export function CampaignPaymentsCard({
  result,
}: {
  result: CampaignPaymentsResult
}) {
  return (
    <InfoCard title="Payments">
      <Text as="p" size="2" color="gray" mb="3">
        Older payments and Pro subscription renewals are not listed here.
      </Text>
      {result.error !== null ? (
        <Text color="red" size="2">
          {result.error}
        </Text>
      ) : result.data.payments.length === 0 ? (
        <Text color="gray" size="2">
          No payments for this campaign yet.
        </Text>
      ) : (
        <>
          <Table.Root>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Description</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Amount</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Collected</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Payer</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Stripe</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {result.data.payments.map((payment) => {
                const status = STATUS_BADGES[payment.status]
                return (
                  <Table.Row key={payment.id}>
                    <Table.Cell>{formatDateTime(payment.createdAt)}</Table.Cell>
                    <Table.Cell>{paymentDescription(payment)}</Table.Cell>
                    <Table.Cell>
                      {formatAmount(payment.amountCents, payment.currency)}
                    </Table.Cell>
                    <Table.Cell>
                      {formatAmount(
                        payment.amountReceivedCents,
                        payment.currency
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <Badge color={status.color} variant="soft">
                        {status.label}
                      </Badge>
                    </Table.Cell>
                    <Table.Cell>
                      {payment.payerUserId !== null ? (
                        <Link
                          href={`/dashboard/users/${payment.payerUserId}`}
                          className="text-[var(--accent-11)] hover:underline"
                        >
                          {payment.payerUserId}
                        </Link>
                      ) : (
                        '—'
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <a
                        href={stripeDashboardUrl(
                          `payments/${payment.id}`,
                          payment.livemode
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        View
                      </a>
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table.Root>
          {result.data.hasMore && (
            <Text as="p" size="2" color="gray" mt="3">
              Showing the newest 300. Search Stripe for the rest.
            </Text>
          )}
        </>
      )}
    </InfoCard>
  )
}
