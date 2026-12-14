import type {
  EmailDeliveryCounts,
  EmailSendStage,
  EmailPausedSend,
} from '@goodparty_org/contracts'

type OutreachEmailPauseReason = EmailPausedSend['pauseReason']

export const PAUSE_REASON_LABELS: Record<OutreachEmailPauseReason, string> = {
  bounce_rate: 'Bounce rate too high',
  complaint_rate: 'Complaint rate too high',
  ses_account: 'Amazon SES paused the account',
  ses_tenant: 'Amazon SES paused this sender',
  daily_quota: 'Daily sending limit reached',
  manual: 'Paused by staff',
}

export const formatRate = (rate: number): string =>
  `${(rate * 100).toFixed(2)}%`

export const DELIVERY_COUNT_LABELS: [keyof EmailDeliveryCounts, string][] = [
  ['sent', 'Sent'],
  ['delivered', 'Delivered'],
  ['bounced', 'Bounced'],
  ['complained', 'Marked as spam'],
  ['opened', 'Opened (approximate)'],
  ['clicked', 'Clicked'],
]

export const STAGE_LABELS: Record<
  EmailSendStage,
  { label: string; color: 'gray' | 'blue' | 'amber' | 'green' | 'red' }
> = {
  scheduled: { label: 'Scheduled', color: 'gray' },
  preparing: { label: 'Preparing', color: 'blue' },
  sending: { label: 'Sending', color: 'blue' },
  paused: { label: 'Paused', color: 'amber' },
  stopping: { label: 'Stopping', color: 'amber' },
  completed: { label: 'Done', color: 'green' },
  canceled: { label: 'Canceled', color: 'gray' },
  failed: { label: 'Failed', color: 'red' },
}
