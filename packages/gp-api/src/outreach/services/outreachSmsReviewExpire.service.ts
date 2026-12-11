import { Injectable } from '@nestjs/common'
import { addDays } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { EmailService } from '@/email/email.service'
import type { JobRun, ScheduleData } from '@/jobs/jobs.registry'
import { JobsService } from '@/jobs/jobs.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { resolveSendWindowTimeZone } from '@/shared/util/sendWindowTimeZone.util'
import {
  OutreachStatus,
  OutreachType,
  P2pSmsSettleState,
  Prisma,
} from '../../generated/prisma'
import { PeerlyP2pJobService } from '@/vendors/peerly/services/peerlyP2pJob.service'
import { hasPeerlyCanvassersBooked } from '../util/peerlyCanvassersBooked.util'
import { reviewExpiredEmailBody } from '../util/reviewExpiredEmail.util'
import { REVIEWABLE_STATUSES } from '../util/reviewableStatuses.util'
import { formatScheduledSend } from '../util/scheduledSendLabel.util'
import { sendWindowClose } from '../util/sendWindowClose.util'
import { AUTOMATED_REVIEW_APPROVER } from '../util/smsApproveRefusal.util'
import { OutreachReviewService } from './outreachReview.service'
import { OutreachSmsAdminService } from './outreachSmsAdmin.service'

const DAY_FMT = 'yyyy-MM-dd'

type ExpiredRow = Prisma.OutreachGetPayload<{
  include: {
    campaign: { include: { user: true } }
    p2pSms: { select: { settleState: true } }
  }
}>

const RELEASED_STATES: P2pSmsSettleState[] = [
  P2pSmsSettleState.voided,
  P2pSmsSettleState.refunded,
]

@Injectable()
export class OutreachSmsReviewExpireService extends createPrismaBase(
  MODELS.Outreach,
) {
  constructor(
    private readonly jobs: JobsService,
    private readonly admin: OutreachSmsAdminService,
    private readonly reviews: OutreachReviewService,
    private readonly emailService: EmailService,
    private readonly peerlyP2pJobService: PeerlyP2pJobService,
  ) {
    super()
  }

  private candidateWhere(now: Date): Prisma.OutreachWhereInput {
    // Windows close at 21:00 local on the send day, so any day up to tomorrow
    // UTC may have closed somewhere; the exact check is per row.
    const latestDay = formatInTimeZone(addDays(now, 1), 'UTC', DAY_FMT)
    return {
      outreachType: OutreachType.p2p,
      approvedAt: null,
      deniedAt: null,
      canvassRequestedAt: null,
      scheduledLocalDate: { not: null, lte: latestDay },
      OR: [
        { status: { in: REVIEWABLE_STATUSES } },
        {
          status: OutreachStatus.canceled,
          canceledBy: AUTOMATED_REVIEW_APPROVER,
          reviews: { none: { expiredAt: { not: null } } },
        },
      ],
      reviews: {
        some: { shadow: false, verdict: { in: ['unsure', 'fail'] } },
      },
    }
  }

  /**
   * The outreachSmsReviewExpire schedule's worker: one outreachSmsReviewExpireRow
   * job per candidate, so a row that keeps failing retries and alerts on its
   * own instead of failing the sweep for every other text.
   */
  async fanOut(job: JobRun<ScheduleData>): Promise<void> {
    const rows = await this.model.findMany({
      where: this.candidateWhere(new Date()),
      select: { id: true },
    })
    await this.jobs.sendMany(
      'outreachSmsReviewExpireRow',
      rows.map(({ id }) => ({
        data: { outreachId: id },
        key: `${id}:${job.id}`,
      })),
    )
  }

  /**
   * Cancels one flagged text whose send window has closed, through the staff
   * cancel (vendor delete, hold release or refund, promo restore), then
   * emails the candidate once. Everything is read again here: staff may have
   * moved the date, approved or denied it, or a newer review may have landed
   * since the schedule found it. Safe to run twice: cancel is idempotent and
   * the email is claimed on the review row. A bot-canceled row whose email
   * was never claimed is still picked up, so a run that died between the two
   * steps finishes on the next sweep.
   */
  async expireRow(job: JobRun<{ outreachId: number }>): Promise<void> {
    const { outreachId } = job.data
    const now = new Date()
    const row = await this.model.findFirst({
      where: { id: outreachId, ...this.candidateWhere(now) },
      include: {
        campaign: { include: { user: true } },
        p2pSms: { select: { settleState: true } },
      },
    })
    if (!row?.scheduledLocalDate || !row.campaignId || !row.campaign?.user) {
      return
    }
    const latest = await this.reviews.latestFor(outreachId)
    if (!latest || latest.shadow || latest.verdict === 'pass') return
    const { closesAt } = sendWindowClose(row.scheduledLocalDate, row.didState)
    if (now < closesAt) return

    if (row.status !== OutreachStatus.canceled) {
      if (await this.isBookedInPeerly(row.projectId)) {
        this.logger.warn(
          { outreachId },
          'Flagged text is booked in Peerly by hand; left for staff',
        )
        return
      }
      await this.admin.cancel(outreachId, {
        canceledBy: AUTOMATED_REVIEW_APPROVER,
      })
    } else if (
      row.p2pSms &&
      !RELEASED_STATES.includes(row.p2pSms.settleState)
    ) {
      this.logger.error(
        { outreachId },
        'Flagged text is canceled but its hold was not released; no email sent',
      )
      return
    }
    const claimed = await this.client.outreachReview.updateMany({
      where: { id: latest.id, expiredAt: null },
      data: { expiredAt: new Date() },
    })
    if (claimed.count === 1) {
      await this.notifyCandidate(row)
    }
  }

  // Staff can book canvassers by hand in Peerly, which stamps nothing on our
  // row, and the staff cancel skips the vendor read the candidate's cancel
  // makes. A booked job past its window may have sent, so it is never
  // deleted or refunded here. A job Peerly no longer has is not booked; a failed read throws and the
  // job retries.
  private async isBookedInPeerly(projectId: string | null): Promise<boolean> {
    if (!projectId) return false
    const job = await this.peerlyP2pJobService.findJob(projectId)
    return job !== null && hasPeerlyCanvassersBooked(job)
  }

  // Best-effort: the cancel and refund are done and the email is claimed, so
  // a mail failure is logged and never undoes either.
  private async notifyCandidate(row: ExpiredRow): Promise<void> {
    const { campaign } = row
    if (!campaign?.user) return
    try {
      const message = reviewExpiredEmailBody(
        campaign.user,
        Boolean(row.stripeCheckoutSessionId || row.p2pSms),
        formatScheduledSend({
          date: row.date,
          scheduledLocalDate: row.scheduledLocalDate,
          scheduledLocalTime: row.scheduledLocalTime,
          timeZone: resolveSendWindowTimeZone(
            row.didState ?? campaign.details?.state,
          ),
        }),
      )
      await this.emailService.sendEmail({
        to: campaign.user.email,
        subject: 'Your text did not send',
        message,
        html: message.replace(/\n/g, '<br />'),
      })
    } catch (err) {
      this.logger.error(
        { err, outreachId: row.id },
        'Flagged text deadline email failed',
      )
    }
  }
}
