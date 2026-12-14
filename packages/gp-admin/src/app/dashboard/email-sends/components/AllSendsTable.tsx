import { Badge, Table, Text } from '@radix-ui/themes'
import type { EmailAdminSend } from '@goodparty_org/contracts'
import { PAUSE_REASON_LABELS, STAGE_LABELS } from '../types'

interface AllSendsTableProps {
  items: EmailAdminSend[]
}

const when = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString() : '—'

// Every recent send at any stage, for support to answer "where is my email?"
// (ENG-11894). Sent comes from the send itself and is current; Delivered comes
// from SES's events, read every 2 minutes, so it lags a little. Waiting, last email
// out and Delivered are read only for a send still scheduled or running
// (`progress`); a finished send shows a dash.
export function AllSendsTable({ items }: AllSendsTableProps) {
  if (items.length === 0) {
    return <Text color="gray">No email sends in the last 30 days.</Text>
  }
  return (
    <Table.Root variant="surface">
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Send</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Send time</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Sent</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Waiting</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Last email out</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Delivered</Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {items.map((item) => {
          const stage = STAGE_LABELS[item.stage]
          return (
            <Table.Row key={item.outreachId} data-testid="send-row">
              <Table.Cell>
                <Text weight="medium" as="div">
                  {item.subject}
                </Text>
                <Text color="gray" size="1">
                  {item.organizationSlug} · {item.senderName} · outreach{' '}
                  {item.outreachId}
                </Text>
              </Table.Cell>
              <Table.Cell>
                <Badge color={stage.color}>{stage.label}</Badge>
                {item.pauseReason && (
                  <Text color="gray" size="1" as="div">
                    {PAUSE_REASON_LABELS[item.pauseReason]}
                  </Text>
                )}
                {item.stallAlertedAt && (
                  <Text color="red" size="1" as="div">
                    Stalled (alerted {when(item.stallAlertedAt)})
                  </Text>
                )}
                {item.stage === 'failed' && item.error && (
                  <Text color="gray" size="1" as="div">
                    {item.error}
                  </Text>
                )}
              </Table.Cell>
              <Table.Cell>{when(item.sendAt)}</Table.Cell>
              <Table.Cell>
                {item.sentCount}
                {item.recipientCap !== null && ` of ${item.recipientCap}`}
              </Table.Cell>
              <Table.Cell>{item.progress?.queuedCount ?? '—'}</Table.Cell>
              <Table.Cell>{when(item.progress?.lastSentAt ?? null)}</Table.Cell>
              <Table.Cell>
                {item.progress?.deliveryCounts.delivered ?? '—'}
              </Table.Cell>
            </Table.Row>
          )
        })}
      </Table.Body>
    </Table.Root>
  )
}
