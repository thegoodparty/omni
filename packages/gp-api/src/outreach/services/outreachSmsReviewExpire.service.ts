import { Injectable } from '@nestjs/common'
import { addDays } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { EmailService } from '@/email/email.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { resolveSendWindowTimeZone } from '@/shared/util/sendWindowTimeZone.util'
import { OutreachStatus, OutreachType, Prisma } from '../../generated/prisma'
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
  include: { campaign: { include: { user: true } } }
}>

@Injectable()
export class OutreachSmsReviewExpireService extends createPrismaBase(
  MODELS.Outreach,
) {
  constructor(
    private readonly admin: OutreachSmsAdminService,
    private readonly reviews: OutreachReviewService,
    private readonly emailService: EmailService,
    private readonly peerlyP2pJobService: PeerlyP2pJobService,
  ) {
    super()
  }

  /**
   * The outreachSmsReviewExpire schedule's worker. Cancels each unapproved
   * text a live review flagged once its send window has closed, through the
   * staff cancel (vendor delete, hold release or refund, promo restore), then
   * emails the candidate once. Safe to run twice: cancel is idempotent, and
   * the email is claimed on the review row. A bot-canceled row whose email
   * was never claimed stays in scope, so a run that died between the two
   * steps finishes on the next one.
   */
  async expireFlagged(): Promise<void> {
    const now = new Date()
    // Windows close at 21:00 local on the send day, so any day up to tomorrow
    // UTC may have closed somewhere; the exact check is per row below.
    const latestDay = formatInTimeZone(addDays(now, 1), 'UTC', DAY_FMT)
    const rows = await this.model.findMany({
      where: {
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
      },
      include: { campaign: { include: { user: true } } },
    })
    if (!rows.length) return

    const latestByOutreach = new Map(
      (await this.reviews.latestForMany(rows.map((row) => row.id))).map(
        (review) => [review.outreachId, review],
      ),
    )

    let failed = 0
    for (const row of rows) {
      const latest = latestByOutreach.get(row.id)
      if (
        !latest ||
        latest.shadow ||
        latest.verdict === 'pass' ||
        !row.scheduledLocalDate ||
        !row.campaignId ||
        !row.campaign?.user
      ) {
        continue
      }
      const { closesAt } = sendWindowClose(row.scheduledLocalDate, row.didState)
      if (now < closesAt) continue

      try {
        if (row.status !== OutreachStatus.canceled) {
          if (await this.isBookedInPeerly(row.projectId)) {
            this.logger.warn(
              { outreachId: row.id },
              'Flagged text is booked in Peerly by hand; left for staff',
            )
            continue
          }
          await this.admin.cancel(row.id, {
            canceledBy: AUTOMATED_REVIEW_APPROVER,
          })
        }
        const claimed = await this.client.outreachReview.updateMany({
          where: { id: latest.id, expiredAt: null },
          data: { expiredAt: new Date() },
        })
        if (claimed.count === 1) {
          await this.notifyCandidate(row)
        }
      } catch (err) {
        failed += 1
        this.logger.error(
          { err, outreachId: row.id },
          'Flagged text deadline cancel failed; the next run retries it',
        )
      }
    }
    if (failed > 0) {
      throw new Error(
        `Flagged text deadline sweep failed for ${failed} text(s)`,
      )
    }
  }

  // Staff can book canvassers by hand in Peerly, which stamps nothing on our
  // row, and the staff cancel skips the vendor read the candidate's cancel
  // makes. A booked job past its window may have sent, so it is never
  // deleted or refunded here. A failed read throws and the next run retries.
  private async isBookedInPeerly(projectId: string | null): Promise<boolean> {
    if (!projectId) return false
    return hasPeerlyCanvassersBooked(
      await this.peerlyP2pJobService.getJob(projectId),
    )
  }

  // Best-effort: the cancel and refund are done and the email is claimed, so
  // a mail failure is logged and never undoes either.
  private async notifyCandidate(row: ExpiredRow): Promise<void> {
    const { campaign } = row
    if (!campaign?.user) return
    try {
      const message = reviewExpiredEmailBody(
        campaign.user,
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
