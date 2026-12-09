import { createHash } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import type { SmsReviewFinding } from '@goodparty_org/contracts'
import { AnalyticsService } from '@/analytics/analytics.service'
import { FeaturesService } from '@/features/services/features.service'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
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
          reason: firstReason(review.findings, review.verdict),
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
  }
}

const firstReason = (
  findings: SmsReviewFinding[],
  verdict: SmsReviewOutput['verdict'],
) =>
  verdict === 'pass'
    ? undefined
    : findings.find(
        (finding) =>
          finding.rule !== 'engagement_prompt' && finding.verdict === verdict,
      )?.rule
