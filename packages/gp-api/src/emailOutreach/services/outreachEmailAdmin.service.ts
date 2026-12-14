import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import type {
  EmailAdminSend,
  EmailDeliveryCounts,
  EmailPausedSend,
  EmailSendStage,
} from '@goodparty_org/contracts'
import { max as latestOf, startOfMinute, subDays } from 'date-fns'
import { PaymentHoldsService } from '@/paymentHolds/services/paymentHolds.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import {
  OutreachEmailPauseReason,
  OutreachEmailRecipientStatus,
  OutreachHoldState,
  OutreachStatus,
} from '../../generated/prisma'
import { NO_DELIVERIES, OutreachEmailService } from './outreachEmail.service'
import { SesService } from './ses.service'

const ADMIN_SENDS_DAYS = 30
const ADMIN_SENDS_LIMIT = 200
const ACTIVE_STATUSES: (OutreachStatus | null)[] = [
  OutreachStatus.pending,
  OutreachStatus.in_progress,
]
const ADMIN_SEND_STATUSES = [
  OutreachStatus.pending,
  OutreachStatus.in_progress,
  OutreachStatus.completed,
  OutreachStatus.canceled,
  OutreachStatus.failed,
]

// Where a send is, finer than Outreach.status: in_progress splits into
// preparing, sending, paused and stopping.
export const sendStage = (
  status: OutreachStatus | null,
  row: {
    preparedAt: Date | null
    pausedAt: Date | null
    stoppingAt: Date | null
  },
): EmailSendStage => {
  switch (status) {
    case OutreachStatus.completed:
      return 'completed'
    case OutreachStatus.canceled:
      return 'canceled'
    case OutreachStatus.failed:
      return 'failed'
    case OutreachStatus.in_progress:
      if (row.stoppingAt) return 'stopping'
      if (row.pausedAt) return 'paused'
      return row.preparedAt ? 'sending' : 'preparing'
    default:
      return 'scheduled'
  }
}

// Staff controls for paused sends. Everything is keyed on the Outreach id,
// like the Win and Serve routes.
@Injectable()
export class OutreachEmailAdminService extends createPrismaBase(
  MODELS.OutreachEmail,
) {
  constructor(
    private readonly ses: SesService,
    private readonly holds: PaymentHoldsService,
    private readonly emails: OutreachEmailService,
  ) {
    super()
  }

  async listPaused(): Promise<{ items: EmailPausedSend[] }> {
    const rows = await this.model.findMany({
      where: {
        pausedAt: { not: null },
        stoppingAt: null,
        outreach: { status: OutreachStatus.in_progress },
      },
      include: {
        sender: true,
        outreach: { select: { id: true, organizationSlug: true } },
      },
      orderBy: { pausedAt: 'asc' },
    })
    const counts = await this.emails.deliveryCounts(rows.map((row) => row.id))
    const items: EmailPausedSend[] = []
    for (const row of rows) {
      if (!row.pausedAt || !row.pauseReason) continue
      items.push({
        outreachId: row.outreach.id,
        organizationSlug:
          row.outreach.organizationSlug ?? row.sender.organizationSlug,
        senderName: row.sender.displayName,
        subject: row.subject,
        pauseReason: row.pauseReason,
        pausedAt: row.pausedAt.toISOString(),
        resumedAt: row.resumedAt?.toISOString() ?? null,
        sentCount: row.sentCount,
        recipientCap: row.recipientCap,
        metrics: await this.metricsSinceResume(row.id, row.resumedAt),
        deliveryCounts: counts.get(row.id) ?? NO_DELIVERIES,
      })
    }
    return { items }
  }

  // The same window auto-pause reads: from the later of the first email and
  // the last staff resume. Null when CloudWatch can't be read, so the page
  // still lists the send.
  private async metricsSinceResume(
    outreachEmailId: number,
    resumedAt: Date | null,
  ): Promise<EmailPausedSend['metrics']> {
    const first = await this.client.outreachEmailRecipient.aggregate({
      where: { outreachEmailId, sentAt: { not: null } },
      _min: { sentAt: true },
    })
    if (!first._min.sentAt) return null
    const start = startOfMinute(
      resumedAt ? latestOf([first._min.sentAt, resumedAt]) : first._min.sentAt,
    )
    try {
      const m = await this.ses.getSendMetrics(
        outreachEmailId,
        start,
        new Date(),
      )
      return {
        send: m.send,
        bounce: m.bounce,
        complaint: m.complaint,
        bounceRate: m.send > 0 ? m.bounce / m.send : 0,
        complaintRate: m.send > 0 ? m.complaint / m.send : 0,
      }
    } catch (err) {
      this.logger.warn(
        { err, outreachEmailId },
        'Reading SES metrics for a paused send failed',
      )
      return null
    }
  }

  // Every send of the last ADMIN_SENDS_DAYS days that left draft, newest send
  // time first, with its stage and progress, for support (ENG-11894).
  async listSends(
    now: Date = new Date(),
  ): Promise<{ items: EmailAdminSend[] }> {
    const rows = await this.model.findMany({
      where: {
        outreach: {
          status: { in: ADMIN_SEND_STATUSES },
          date: { gte: subDays(now, ADMIN_SENDS_DAYS) },
        },
      },
      include: {
        sender: { select: { displayName: true, organizationSlug: true } },
        outreach: {
          select: {
            id: true,
            organizationSlug: true,
            status: true,
            date: true,
            error: true,
          },
        },
      },
      orderBy: { outreach: { date: 'desc' } },
      take: ADMIN_SENDS_LIMIT,
    })
    // Only an unfinished send's progress is read from its recipients: a
    // finished one's numbers no longer move, and its rows can run to the
    // hundreds of thousands, so scanning them on every refresh would load the
    // database the send sweep claims recipients from.
    const active = rows
      .filter((row) => ACTIVE_STATUSES.includes(row.outreach.status))
      .map((row) => row.id)
    const [counts, queued, lastSent] =
      active.length === 0
        ? [new Map<number, EmailDeliveryCounts>(), [], []]
        : await Promise.all([
            this.emails.deliveryCounts(active),
            this.client.outreachEmailRecipient.groupBy({
              by: ['outreachEmailId'],
              where: {
                outreachEmailId: { in: active },
                status: {
                  in: [
                    OutreachEmailRecipientStatus.queued,
                    OutreachEmailRecipientStatus.sending,
                  ],
                },
              },
              _count: { _all: true },
            }),
            this.client.outreachEmailRecipient.groupBy({
              by: ['outreachEmailId'],
              where: { outreachEmailId: { in: active }, sentAt: { not: null } },
              _max: { sentAt: true },
            }),
          ])
    const queuedById = new Map(
      queued.map((g) => [g.outreachEmailId, g._count._all]),
    )
    const lastSentById = new Map(
      lastSent.map((g) => [g.outreachEmailId, g._max.sentAt]),
    )
    const activeIds = new Set(active)
    return {
      items: rows.map((row) => ({
        outreachId: row.outreach.id,
        organizationSlug:
          row.outreach.organizationSlug ?? row.sender.organizationSlug,
        senderName: row.sender.displayName,
        subject: row.subject,
        stage: sendStage(row.outreach.status, row),
        sendAt: row.outreach.date?.toISOString() ?? null,
        pauseReason: row.pauseReason,
        recipientCap: row.recipientCap,
        sentCount: row.sentCount,
        stallAlertedAt: row.stallAlertedAt?.toISOString() ?? null,
        error: row.outreach.error,
        progress: activeIds.has(row.id)
          ? {
              queuedCount: queuedById.get(row.id) ?? 0,
              lastSentAt: lastSentById.get(row.id)?.toISOString() ?? null,
              deliveryCounts: counts.get(row.id) ?? NO_DELIVERIES,
            }
          : null,
      })),
    }
  }

  // A tenant pause is SES's own, handled with AWS; clearing ours wouldn't
  // let anything send.
  async resume(outreachId: number): Promise<void> {
    const row = await this.findByOutreachOrThrow(outreachId)
    if (row.pauseReason === OutreachEmailPauseReason.ses_tenant) {
      throw new ConflictException(
        'Amazon SES paused this sender. It has to be resolved with AWS.',
      )
    }
    const resumed = await this.model.updateMany({
      where: {
        id: row.id,
        pausedAt: { not: null },
        stoppingAt: null,
        pauseReason: { not: OutreachEmailPauseReason.ses_tenant },
        outreach: { status: OutreachStatus.in_progress },
      },
      data: { resumedAt: new Date(), pausedAt: null, pauseReason: null },
    })
    if (resumed.count === 0) {
      throw new ConflictException('This send is not paused')
    }
    this.logger.info({ outreachId }, 'Email send resumed by staff')
  }

  // Settle stops the send, drains what is in flight and captures what sent;
  // the settle sweep then closes it out as canceled.
  async cancel(outreachId: number): Promise<void> {
    const row = await this.findByOutreachOrThrow(outreachId)
    const hold = await this.client.outreachPaymentHold.findUnique({
      where: { outreachId },
      select: { state: true },
    })
    if (row.outreach.status !== OutreachStatus.in_progress) {
      throw new ConflictException('This send is not running')
    }
    // A send credit covers in full has no hold; the settle sweep drains it and
    // settles the credit once stoppingAt is set.
    const coveredByCredit = !hold && row.outreach.creditReservedCents > 0
    if (!hold && !coveredByCredit) {
      throw new NotFoundException('No payment hold for this send')
    }
    if (hold && hold.state !== OutreachHoldState.held) {
      throw new ConflictException(
        `This send's payment hold is ${hold.state}; it can't be canceled here`,
      )
    }
    // Set before settle, so the settlement adapter can tell a cancel from
    // the hold's capture deadline, which finishes the send as sent.
    await this.model.updateMany({
      where: { id: row.id, stoppingAt: null },
      data: { stoppingAt: new Date() },
    })
    if (hold) await this.holds.settle({ outreachId })
    this.logger.info({ outreachId }, 'Email send canceled by staff')
  }

  private async findByOutreachOrThrow(outreachId: number) {
    const row = await this.model.findUnique({
      where: { outreachId },
      include: {
        outreach: { select: { status: true, creditReservedCents: true } },
      },
    })
    if (!row) throw new NotFoundException('Email send not found')
    return row
  }
}
