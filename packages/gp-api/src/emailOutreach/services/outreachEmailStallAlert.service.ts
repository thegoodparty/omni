import { Injectable } from '@nestjs/common'
import { max as latestOf, subHours, subMinutes } from 'date-fns'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import {
  IS_PROD_DEPLOY,
  VENDOR_CRONS_ENABLED,
} from '@/shared/util/appEnvironment.util'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { SlackChannel } from '@/vendors/slack/slackService.types'
import {
  OutreachEmailRecipientStatus,
  OutreachStatus,
} from '../../generated/prisma'
import { emailSendsAdminUrl } from './outreachEmailPauseAlert.service'

// A send still not started this long after its send time is overdue.
export const STALL_OVERDUE_MINUTES = 30
// A running, unpaused send with people still queued that has sent nothing
// for this long has stopped moving. The send sweep runs every minute, so a
// healthy send never goes this long without a batch.
export const STALL_NO_PROGRESS_MINUTES = 15
// A paused send is reported once by the pause alert; this reminds again
// once it has sat paused this long.
export const STALL_PAUSED_MINUTES = 30
// Prepare writes a large audience in deliveries of about 2.5 minutes each, so
// a send still preparing gets longer before it counts as stuck.
export const STALL_PREPARE_MINUTES = 60
// One post per send per day, so a send nobody acts on resurfaces daily.
export const STALL_REALERT_HOURS = 24

export type EmailStall =
  | 'not_started'
  | 'paused'
  | 'no_progress'
  | 'not_prepared'

const STALL_TEXT: Record<EmailStall, string> = {
  not_started: 'has not started, and its send time has passed',
  paused: 'is still paused',
  no_progress: 'has stopped sending, with people still waiting for it',
  not_prepared: 'started but never finished preparing its audience',
}

// The stall rules, as a pure function so they are tested without a database.
// `lastSentAt` is the newest recipient sentAt, null if nothing went out.
export const classifyStall = (
  send: {
    status: OutreachStatus | null
    date: Date | null
    pausedAt: Date | null
    resumedAt: Date | null
    stoppingAt: Date | null
    preparedAt: Date | null
    lastSentAt: Date | null
    queued: number
  },
  now: Date,
): EmailStall | null => {
  if (!send.date || send.stoppingAt) return null
  if (send.status === OutreachStatus.pending) {
    return send.date < subMinutes(now, STALL_OVERDUE_MINUTES)
      ? 'not_started'
      : null
  }
  if (send.status !== OutreachStatus.in_progress) return null
  if (send.pausedAt) {
    return send.pausedAt < subMinutes(now, STALL_PAUSED_MINUTES)
      ? 'paused'
      : null
  }
  if (!send.preparedAt) {
    return send.date < subMinutes(now, STALL_PREPARE_MINUTES)
      ? 'not_prepared'
      : null
  }
  if (send.queued === 0) return null
  // The latest sign of life: the send time, the end of prepare, a resume, or
  // the last email out.
  const lastActivity = latestOf(
    [send.date, send.preparedAt, send.resumedAt, send.lastSentAt].filter(
      (d): d is Date => d !== null,
    ),
  )
  return lastActivity < subMinutes(now, STALL_NO_PROGRESS_MINUTES)
    ? 'no_progress'
    : null
}

// The emailStallSweep schedule: posts to staff about a send that has
// stalled at any stage, so a stuck send can't sit unnoticed for days as
// ENG-11894's did. Detection only; it never changes a send.
@Injectable()
export class OutreachEmailStallAlertService extends createPrismaBase(
  MODELS.OutreachEmail,
) {
  constructor(private readonly slack: SlackService) {
    super()
  }

  async sweep(now: Date = new Date()): Promise<void> {
    if (!VENDOR_CRONS_ENABLED) return
    const rows = await this.model.findMany({
      where: {
        stoppingAt: null,
        OR: [
          { stallAlertedAt: null },
          { stallAlertedAt: { lt: subHours(now, STALL_REALERT_HOURS) } },
        ],
        outreach: {
          status: { in: [OutreachStatus.pending, OutreachStatus.in_progress] },
          date: { lt: subMinutes(now, STALL_NO_PROGRESS_MINUTES) },
        },
      },
      select: {
        id: true,
        subject: true,
        stallAlertedAt: true,
        pausedAt: true,
        resumedAt: true,
        stoppingAt: true,
        preparedAt: true,
        outreach: {
          select: {
            id: true,
            status: true,
            date: true,
            organizationSlug: true,
          },
        },
        sender: { select: { organizationSlug: true, displayName: true } },
      },
    })
    if (rows.length === 0) return

    const ids = rows.map((row) => row.id)
    const [lastSent, queued] = await Promise.all([
      this.client.outreachEmailRecipient.groupBy({
        by: ['outreachEmailId'],
        where: { outreachEmailId: { in: ids }, sentAt: { not: null } },
        _max: { sentAt: true },
      }),
      this.client.outreachEmailRecipient.groupBy({
        by: ['outreachEmailId'],
        where: {
          outreachEmailId: { in: ids },
          status: {
            in: [
              OutreachEmailRecipientStatus.queued,
              OutreachEmailRecipientStatus.sending,
            ],
          },
        },
        _count: { _all: true },
      }),
    ])
    const lastSentById = new Map(
      lastSent.map((g) => [g.outreachEmailId, g._max.sentAt]),
    )
    const queuedById = new Map(
      queued.map((g) => [g.outreachEmailId, g._count._all]),
    )

    for (const row of rows) {
      const stall = classifyStall(
        {
          status: row.outreach.status,
          date: row.outreach.date,
          pausedAt: row.pausedAt,
          resumedAt: row.resumedAt,
          stoppingAt: row.stoppingAt,
          preparedAt: row.preparedAt,
          lastSentAt: lastSentById.get(row.id) ?? null,
          queued: queuedById.get(row.id) ?? 0,
        },
        now,
      )
      if (!stall) continue
      // One bad row must not stop the alerts for the rest.
      try {
        await this.alert(row, stall, now)
      } catch (err) {
        this.logger.warn(
          { err, outreachEmailId: row.id },
          'Email stall alert failed',
        )
      }
    }
  }

  private async alert(
    row: {
      id: number
      subject: string
      stallAlertedAt: Date | null
      outreach: { id: number; organizationSlug: string | null }
      sender: { organizationSlug: string; displayName: string }
    },
    stall: EmailStall,
    now: Date,
  ): Promise<void> {
    // Claim before posting, so two runs never post the same stall twice.
    const claimed = await this.model.updateMany({
      where: {
        id: row.id,
        OR: [
          { stallAlertedAt: null },
          { stallAlertedAt: { lt: subHours(now, STALL_REALERT_HOURS) } },
        ],
      },
      data: { stallAlertedAt: now },
    })
    if (claimed.count === 0) return
    const organization =
      row.outreach.organizationSlug ?? row.sender.organizationSlug
    this.logger.warn(
      { outreachEmailId: row.id, outreachId: row.outreach.id, stall },
      'Email send stalled',
    )
    const posted = await this.post(
      `An email send from ${row.sender.displayName} (${organization}) ${STALL_TEXT[stall]}. Outreach ${row.outreach.id}, subject: "${row.subject}". Review it here: ${emailSendsAdminUrl()}`,
      row.id,
    )
    if (posted) return
    // SlackService resolves undefined on every failure rather than throwing,
    // so callers can undo a claim. Put the previous value back, only if this
    // run still holds the claim, and the next run (5 minutes) retries.
    await this.model.updateMany({
      where: { id: row.id, stallAlertedAt: now },
      data: { stallAlertedAt: row.stallAlertedAt },
    })
  }

  // True when Slack took the message.
  private async post(text: string, outreachEmailId: number): Promise<boolean> {
    try {
      const result = await this.slack.message(
        { text },
        IS_PROD_DEPLOY ? SlackChannel.botPolitics : SlackChannel.botDev,
      )
      if (result) return true
    } catch (err) {
      this.logger.warn(
        { err, outreachEmailId },
        'Posting an email stall alert failed',
      )
      return false
    }
    this.logger.warn(
      { outreachEmailId },
      'Posting an email stall alert failed; it is retried on the next run',
    )
    return false
  }
}
