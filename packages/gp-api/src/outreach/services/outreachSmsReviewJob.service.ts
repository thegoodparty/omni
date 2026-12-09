import { createHash } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import type { SmsReviewFinding } from '@goodparty_org/contracts'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EmailService } from '@/email/email.service'
import { FeaturesService } from '@/features/services/features.service'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { resolveSendWindowTimeZone } from '@/shared/util/sendWindowTimeZone.util'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import {
  WIN_SMS_AUTO_APPROVE_FLAG,
  WIN_SMS_AUTO_REVIEW_FLAG,
} from '@/shared/util/winSmsHold.util'
import { EVENTS } from '@/vendors/segment/segment.types'
import {
  OutreachReview,
  OutreachReviewTrigger,
  OutreachStatus,
  OutreachType,
} from '../../generated/prisma'
import { REVIEWABLE_STATUSES } from '../util/reviewableStatuses.util'
import { reviewFlaggedEmailBody } from '../util/reviewFlaggedEmail.util'
import { formatScheduledSend } from '../util/scheduledSendLabel.util'
import { OutreachNotificationService } from './outreachNotification.service'
import { OutreachReviewService } from './outreachReview.service'
import {
  OutreachSmsReviewService,
  type SmsReviewOutput,
} from './outreachSmsReview.service'

// The outreachSmsReview job's payload, as its schema in jobs.registry.ts
// parses it. Spelled out here because the registry imports this service.
type OutreachSmsReviewJobData = {
  outreachId: number
  messageHash: string
  trigger: OutreachReviewTrigger
}

const isReviewable = (status: OutreachStatus | null | undefined) =>
  !!status && REVIEWABLE_STATUSES.includes(status)

export const hashSmsMessage = (message: string): string =>
  createHash('sha256').update(message).digest('hex')

@Injectable()
export class OutreachSmsReviewJobService extends createPrismaBase(
  MODELS.Outreach,
) {
  constructor(
    private readonly jobs: JobsService,
    private readonly features: FeaturesService,
    private readonly smsReview: OutreachSmsReviewService,
    private readonly reviews: OutreachReviewService,
    private readonly analytics: AnalyticsService,
    private readonly notifications: OutreachNotificationService,
    private readonly emailService: EmailService,
  ) {
    super()
  }

  /**
   * Queues a review of the row's current text when the campaign user has
   * `win-sms-auto-review`. Never throws: the callers are a paid finalize and
   * edits that already committed, and nothing depends on the shadow verdict
   * yet, so a failed enqueue must not fail them.
   */
  async enqueue(
    outreachId: number,
    trigger: OutreachReviewTrigger,
  ): Promise<void> {
    try {
      const row = await this.model.findUnique({
        where: { id: outreachId },
        select: {
          outreachType: true,
          message: true,
          script: true,
          campaign: { select: { userId: true } },
        },
      })
      const message = row?.message ?? row?.script
      if (!row || row.outreachType !== OutreachType.p2p || !message) return
      if (!row.campaign) return
      const enabled = await this.features.isFeatureEnabled({
        user: row.campaign.userId,
        feature: WIN_SMS_AUTO_REVIEW_FLAG,
      })
      if (!enabled) return
      const messageHash = hashSmsMessage(message)
      await this.jobs.send(
        'outreachSmsReview',
        { outreachId, messageHash, trigger },
        { group: `outreachSmsReview:${outreachId}` },
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId, trigger },
        'SMS review enqueue failed; this send gets no shadow review',
      )
    }
  }

  async run(job: JobRun<OutreachSmsReviewJobData>): Promise<void> {
    const { outreachId, messageHash, trigger } = job.data
    const row = await this.model.findUnique({
      where: { id: outreachId },
      include: { campaign: true },
    })
    if (
      !row?.campaign ||
      row.approvedAt ||
      row.deniedAt ||
      !isReviewable(row.status)
    ) {
      return
    }
    const message = row.message ?? row.script
    if (!message || hashSmsMessage(message) !== messageHash) return

    const latest = await this.reviews.latestFor(outreachId)
    if (latest?.messageHash === messageHash) return

    const review = await this.smsReview.review({
      message,
      script: row.script ?? message,
      campaign: row.campaign,
      outreach: row,
      mode: 'job',
      userId: String(row.campaign.userId),
    })

    // The model call takes up to 30s, long enough for another edit to land.
    const current = await this.model.findUnique({
      where: { id: outreachId },
      select: {
        message: true,
        script: true,
        status: true,
        approvedAt: true,
        deniedAt: true,
      },
    })
    const currentMessage = current?.message ?? current?.script
    if (
      !currentMessage ||
      current?.approvedAt ||
      current?.deniedAt ||
      hashSmsMessage(currentMessage) !== messageHash ||
      !isReviewable(current?.status)
    ) {
      return
    }

    const autoApproveEnabled = await this.features.isFeatureEnabled({
      user: row.campaign.userId,
      feature: WIN_SMS_AUTO_APPROVE_FLAG,
    })
    const saved = await this.client.outreachReview.create({
      data: {
        outreachId,
        trigger,
        verdict: review.verdict,
        findings: review.findings,
        messageHash,
        shadow: !autoApproveEnabled,
        autoApproved: false,
        model: review.model,
        inputTokens: review.inputTokens,
        outputTokens: review.outputTokens,
        durationMs: review.durationMs,
      },
    })

    await this.handleVerdict(row.campaign.userId, saved, review)
  }

  // Auto-approve (task 07) and the flagged notices (task 08) hook in here.
  private async handleVerdict(
    userId: number,
    saved: OutreachReview,
    review: SmsReviewOutput,
  ): Promise<void> {
    try {
      await this.analytics.track(
        userId,
        EVENTS.Outreach.CampaignReviewCompleted,
        {
          channel: 'sms',
          stage: 'submitted',
          verdict: saved.verdict,
          reason: firstReason(review.findings),
          shadow: saved.shadow,
        },
        undefined,
        `outreach_review:${saved.id}`,
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId: saved.outreachId, reviewId: saved.id },
        'SMS review completed event failed',
      )
    }
    if (!saved.shadow && saved.verdict !== 'pass') {
      await this.notifyFlagged(saved, review)
    }
  }

  private findForNotice(outreachId: number) {
    return this.model.findUnique({
      where: { id: outreachId },
      include: { voterFileFilter: true, campaign: { include: { user: true } } },
    })
  }

  // Runs once per live review row: the row is written once per text version
  // and a retry sees it and exits before reaching here. Each channel is
  // best-effort so one failing never costs the others.
  private async notifyFlagged(
    saved: OutreachReview,
    review: SmsReviewOutput,
  ): Promise<void> {
    let outreach: Awaited<ReturnType<typeof this.findForNotice>> = null
    try {
      outreach = await this.findForNotice(saved.outreachId)
    } catch (err) {
      this.logger.error(
        { err, outreachId: saved.outreachId, reviewId: saved.id },
        'Flagged text notice lookup failed; no notice sent',
      )
      return
    }
    const campaign = outreach?.campaign
    const user = campaign?.user
    if (!outreach || !campaign || !user) return
    const reviewParams = {
      verdict: review.verdict,
      findings: review.findings,
    }

    await this.notifications.notifyFlagged({
      user,
      campaign,
      outreach,
      review: reviewParams,
    })

    try {
      await this.emailService.sendEmail({
        to: user.email,
        subject: 'Your text needs a few changes',
        message: reviewFlaggedEmailBody(
          user,
          formatScheduledSend({
            date: outreach.date,
            scheduledLocalDate: outreach.scheduledLocalDate,
            scheduledLocalTime: outreach.scheduledLocalTime,
            timeZone: resolveSendWindowTimeZone(
              outreach.didState ?? campaign.details?.state,
            ),
          }),
          review.findings,
        ),
      })
    } catch (err) {
      this.logger.error(
        { err, outreachId: outreach.id, reviewId: saved.id },
        'Flagged text candidate email failed',
      )
    }
  }
}

const firstReason = (findings: SmsReviewFinding[]) =>
  findings.find(
    (finding) =>
      finding.verdict !== 'pass' && finding.rule !== 'engagement_prompt',
  )?.rule ?? null
