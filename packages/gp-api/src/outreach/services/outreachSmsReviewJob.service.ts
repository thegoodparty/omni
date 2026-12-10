import { createHash } from 'node:crypto'
import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common'
import {
  SmsReviewFindingSchema,
  type SmsReviewFinding,
} from '@goodparty_org/contracts'
import { z } from 'zod'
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
import {
  AUTOMATED_REVIEW_APPROVER,
  SmsPaymentNotSettledException,
  SmsReviewModelUnavailableError,
  SmsSendWindowClosedException,
} from '../util/smsApproveRefusal.util'
import { OutreachNotificationService } from './outreachNotification.service'
import { OutreachReviewService } from './outreachReview.service'
import type { OutreachSmsAdminService } from './outreachSmsAdmin.service'
import { OutreachSmsReviewService } from './outreachSmsReview.service'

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

  // approve is passed in because OutreachSmsAdminService injects this service.
  async run(
    job: JobRun<OutreachSmsReviewJobData>,
    approve: OutreachSmsAdminService['approve'],
  ): Promise<void> {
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
    const autoApproveEnabled = await this.features.isFeatureEnabled({
      user: row.campaign.userId,
      feature: WIN_SMS_AUTO_APPROVE_FLAG,
    })
    if (latest?.messageHash === messageHash) {
      // A retry after a failed approval: the verdict was saved live, but the
      // booking did not land. A shadow or non-pass verdict is final.
      if (latest.shadow || latest.autoApproved || latest.verdict !== 'pass') {
        return
      }
      await this.handleVerdict(row.campaign.userId, latest, job, approve)
      return
    }

    let review: Awaited<ReturnType<OutreachSmsReviewService['review']>>
    try {
      review = await this.smsReview.review({
        message,
        script: row.script ?? message,
        campaign: row.campaign,
        outreach: row,
        mode: 'job',
        userId: String(row.campaign.userId),
      })
    } catch (err) {
      if (!(err instanceof SmsReviewModelUnavailableError)) throw err
      if (job.retryCount < job.retryLimit) throw err
      // No row: an unsure one would email the candidate and let the deadline
      // sweep cancel a text that only waited on our outage.
      this.logger.warn(
        { err, outreachId },
        'SMS review model unavailable after retries; the text waits for staff',
      )
      return
    }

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

    await this.handleVerdict(row.campaign.userId, saved, job, approve)
  }

  private async handleVerdict(
    userId: number,
    saved: OutreachReview,
    job: JobRun<OutreachSmsReviewJobData>,
    approve: OutreachSmsAdminService['approve'],
  ): Promise<void> {
    const autoApproveEnabled =
      saved.verdict === 'pass' &&
      (await this.features.isFeatureEnabled({
        user: userId,
        feature: WIN_SMS_AUTO_APPROVE_FLAG,
      }))
    const final = autoApproveEnabled
      ? await this.autoApprove(saved, job, approve)
      : saved
    try {
      await this.analytics.track(
        userId,
        EVENTS.Outreach.CampaignReviewCompleted,
        {
          channel: 'sms',
          stage: 'submitted',
          verdict: final.verdict,
          reason: firstReason(parseFindings(final.findings)),
          shadow: final.shadow,
        },
        undefined,
        `outreach_review:${final.id}`,
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId: final.outreachId, reviewId: final.id },
        'SMS review completed event failed',
      )
    }
    if (!final.shadow && final.verdict !== 'pass') {
      await this.notifyFlagged(final)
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
  private async notifyFlagged(saved: OutreachReview): Promise<void> {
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
    const findings = parseFindings(saved.findings)

    await this.notifications.notifyFlagged({
      user,
      campaign,
      outreach,
      review: { verdict: saved.verdict, findings },
    })

    try {
      const message = reviewFlaggedEmailBody(
        user,
        formatScheduledSend({
          date: outreach.date,
          scheduledLocalDate: outreach.scheduledLocalDate,
          scheduledLocalTime: outreach.scheduledLocalTime,
          timeZone: resolveSendWindowTimeZone(
            outreach.didState ?? campaign.details?.state,
          ),
        }),
        findings,
      )
      await this.emailService.sendEmail({
        to: user.email,
        subject: 'Your text needs a few changes',
        message,
        html: message.replace(/\n/g, '<br />'),
      })
    } catch (err) {
      this.logger.error(
        { err, outreachId: outreach.id, reviewId: saved.id },
        'Flagged text candidate email failed',
      )
    }
  }

  /**
   * Approves a passing review through the staff approve(): its claim only
   * wins for a row nobody has approved or denied, so staff and the bot can
   * never both book it. The hash is re-read here because the review can be
   * minutes old on a retry, and the checked text is passed to approve() so its
   * claim fails if an edit lands between this read and the claim.
   */
  private async autoApprove(
    saved: OutreachReview,
    job: JobRun<OutreachSmsReviewJobData>,
    approve: OutreachSmsAdminService['approve'],
  ): Promise<OutreachReview> {
    const { outreachId } = saved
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
      !isReviewable(current?.status) ||
      hashSmsMessage(currentMessage) !== saved.messageHash
    ) {
      return saved
    }
    try {
      await approve(
        outreachId,
        { approvedBy: AUTOMATED_REVIEW_APPROVER },
        currentMessage,
      )
    } catch (err) {
      if (err instanceof ConflictException) {
        this.logger.info(
          { outreachId, reviewId: saved.id },
          'SMS auto-approve lost the claim; the text was decided elsewhere',
        )
        return saved
      }
      if (err instanceof SmsSendWindowClosedException) {
        return this.flagClosedWindow(saved)
      }
      if (err instanceof SmsPaymentNotSettledException) {
        if (job.retryCount < job.retryLimit) throw err
        this.logger.warn(
          { outreachId, reviewId: saved.id },
          'SMS auto-approve gave up waiting for the payment; staff approve it',
        )
        return saved
      }
      if (err instanceof BadRequestException) {
        this.logger.warn(
          { err, outreachId, reviewId: saved.id },
          'SMS auto-approve refused; the text waits for staff',
        )
        return saved
      }
      throw err
    }
    return this.client.outreachReview.update({
      where: { id: saved.id },
      data: { autoApproved: true, shadow: false },
    })
  }

  private flagClosedWindow(saved: OutreachReview): Promise<OutreachReview> {
    const finding: SmsReviewFinding = {
      rule: 'send_window',
      source: 'code',
      verdict: 'unsure',
    }
    return this.client.outreachReview.update({
      where: { id: saved.id },
      data: {
        verdict: 'unsure',
        findings: [...parseFindings(saved.findings), finding],
      },
    })
  }
}

const parseFindings = (
  findings: OutreachReview['findings'],
): SmsReviewFinding[] => z.array(SmsReviewFindingSchema).parse(findings)

const firstReason = (findings: SmsReviewFinding[]) =>
  findings.find(
    (finding) =>
      finding.verdict !== 'pass' && finding.rule !== 'engagement_prompt',
  )?.rule ?? null
