import { Injectable } from '@nestjs/common'
import { parseISO } from 'date-fns'
import { Campaign, OutreachType, User } from '../../generated/prisma'
import { ZodValidationException } from 'nestjs-zod'
import { PinoLogger } from 'nestjs-pino'
import { ZodError } from 'zod'
import sanitizeHtml from 'sanitize-html'
import TurndownService from 'turndown'
import { CampaignsService } from 'src/campaigns/services/campaigns.service'
import { CampaignTcrComplianceService } from 'src/campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import { CrmCampaignsService } from 'src/campaigns/services/crmCampaigns.service'
import {
  WEBAPP_API_PATH,
  WEBAPP_ROOT,
} from 'src/shared/util/appEnvironment.util'
import { SlackService } from 'src/vendors/slack/services/slack.service'
import {
  SlackChannel,
  SlackMessage,
  SlackMessageType,
} from 'src/vendors/slack/slackService.types'
import { getPeerlyJobUrl } from 'src/vendors/peerly/utils/peerlyJobUrl.util'
import { resolveSendWindowTimeZone } from '@/shared/util/sendWindowTimeZone.util'
import { formatScheduledSend } from '../util/scheduledSendLabel.util'
import {
  AudienceSlackBlock,
  buildSlackBlocks,
} from 'src/voters/util/voterOutreach.util'
import { VoterFileFilterService } from 'src/voters/services/voterFileFilter.service'
import { VOTER_FILE_ROUTE } from 'src/voters/voterFile/voterFile.constants'
import {
  SMS_REVIEW_RULE_COPY,
  type SmsReviewFinding,
  type SmsReviewVerdict,
} from '@goodparty_org/contracts'
import { blockingFindings } from '../util/reviewFlaggedEmail.util'
import { CreateOutreachSchema } from '../schemas/createOutreachSchema'
import { OutreachWithVoterFileFilter } from '../types/outreach.types'
import { OutreachStep } from '../types/outreachStepError'

const smsAdminRowUrl = (outreachId: number) =>
  `${(process.env.GP_ADMIN_BASE_URL || 'http://localhost:3500').replace(/\/+$/, '')}` +
  `/dashboard/sms-outreach/${outreachId}`

const turndownService = new TurndownService()

// IS_PROD can't be used here: the Dockerfile hardcodes NODE_ENV=production for
// every deploy (qa, dev, prod), so it's effectively always true. OTEL_SERVICE_ENVIRONMENT
// is set per-deploy in deploy/index.ts and is the reliable signal.
const TARGET_CHANNEL =
  process.env.OTEL_SERVICE_ENVIRONMENT === 'prod'
    ? SlackChannel.botPolitics
    : SlackChannel.botDev

/**
 * Outreach types that warrant a CAS notification. Door-knocking, phone-banking,
 * and social-media outreach are self-service flows where CAS has no role —
 * those keep their pre-merge silent behavior.
 */
const NOTIFIABLE_TYPES: ReadonlySet<string> = new Set<string>([
  OutreachType.p2p,
  OutreachType.text,
  OutreachType.robocall,
])

export const shouldNotifyCAS = (type?: OutreachType | string): boolean =>
  typeof type === 'string' && NOTIFIABLE_TYPES.has(type)

interface NotifySuccessParams {
  user: User
  campaign: Campaign
  outreach: OutreachWithVoterFileFilter
  audienceRequest?: string
  campaignPlanDueDate?: string
  textCount?: number
  billableTextCount?: number
  callCount?: number
}

interface NotifyFailureParams {
  user: User
  campaign?: Campaign
  createOutreachDto?: Partial<CreateOutreachSchema>
  step: OutreachStep
  error: unknown
}

type Audience = Awaited<
  ReturnType<VoterFileFilterService['voterFileFilterToAudience']>
>

@Injectable()
export class OutreachNotificationService {
  constructor(
    private readonly slack: SlackService,
    private readonly campaignsService: CampaignsService,
    private readonly tcrCompliance: CampaignTcrComplianceService,
    private readonly crmCampaigns: CrmCampaignsService,
    private readonly voterFileFilterService: VoterFileFilterService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OutreachNotificationService.name)
  }

  async notifySuccess(params: NotifySuccessParams): Promise<void> {
    const { campaign, outreach } = params
    if (!shouldNotifyCAS(outreach.outreachType)) return

    try {
      await this.slack.message(
        await this.buildCampaignBlocks(params),
        TARGET_CHANNEL,
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId: outreach.id, campaignId: campaign.id },
        'CAS success Slack message failed',
      )
    }

    await this.recordNotified(campaign)
  }

  /**
   * The console-approval notice (CAS request 2026-09-09): the same block
   * set as the schedule-request message — the fields the team's workflow
   * keys on — under its own label, posted when an admin approves a send.
   * Best-effort: a Slack failure never unwinds or fails the approval.
   */
  async notifyApproved(params: NotifySuccessParams): Promise<void> {
    const { campaign, outreach } = params
    if (!shouldNotifyCAS(outreach.outreachType)) return
    try {
      await this.slack.message(
        await this.buildCampaignBlocks(
          params,
          '✅ P2P Campaign Approved to Send',
        ),
        TARGET_CHANNEL,
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId: outreach.id, campaignId: campaign.id },
        'CAS approval Slack message failed',
      )
    }
  }

  /**
   * The candidate-edit notice: the same block set under its own header, so
   * the team sees that a text waiting for review changed under them.
   * Best-effort: a Slack failure never fails an edit Peerly already took.
   */
  async notifyEdited(params: NotifySuccessParams): Promise<void> {
    const { campaign, outreach } = params
    if (!shouldNotifyCAS(outreach.outreachType)) return
    try {
      await this.slack.message(
        await this.buildCampaignBlocks(
          params,
          '✏️ P2P Campaign Edited by Candidate',
        ),
        TARGET_CHANNEL,
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId: outreach.id, campaignId: campaign.id },
        'CAS candidate edit Slack message failed',
      )
    }
  }

  /**
   * The held-text notice: the edit-notice block set under its own header,
   * then why the automated review held it and where staff decide. Posted
   * once per live review row. Best-effort like the others.
   */
  async notifyFlagged(
    params: NotifySuccessParams & {
      review: { verdict: SmsReviewVerdict; findings: SmsReviewFinding[] }
    },
  ): Promise<void> {
    const { campaign, outreach, review } = params
    if (!shouldNotifyCAS(outreach.outreachType)) return
    try {
      const message = await this.buildCampaignBlocks(
        params,
        review.verdict === 'fail'
          ? '⛔ P2P Text Failed Review'
          : '⚠️ P2P Text Held for Review',
      )
      const reasons = blockingFindings(review.findings)
        .map((finding) => `• ${SMS_REVIEW_RULE_COPY[finding.rule].staff}`)
        .join('\n')
      await this.slack.message(
        {
          blocks: [
            ...(message.blocks ?? []),
            {
              type: SlackMessageType.SECTION,
              text: {
                type: SlackMessageType.MRKDWN,
                text:
                  `*Why it was held:*\n${reasons}\n` +
                  `<${smsAdminRowUrl(outreach.id)}|Open in the approval queue>`,
              },
            },
          ],
        },
        TARGET_CHANNEL,
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId: outreach.id, campaignId: campaign.id },
        'CAS flagged text Slack message failed',
      )
    }
  }

  /**
   * The cancel notice (CAS request 2026-09-09): the same block set under a
   * canceled header naming who ended it — a canceled submission otherwise
   * vanishes from the channel's narrative and the team chases where it
   * went. Best-effort like the others.
   */
  async notifyCanceled(
    params: NotifySuccessParams & { canceledByAdmin: boolean },
  ): Promise<void> {
    const { campaign, outreach, canceledByAdmin } = params
    if (!shouldNotifyCAS(outreach.outreachType)) return
    try {
      await this.slack.message(
        await this.buildCampaignBlocks(
          params,
          `🚫 P2P Campaign Canceled (by ${
            canceledByAdmin ? 'staff' : 'candidate'
          })`,
        ),
        TARGET_CHANNEL,
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId: outreach.id, campaignId: campaign.id },
        'CAS cancel Slack message failed',
      )
    }
  }

  /**
   * Restore the CAS "Campaign Schedule Request" block for a scheduled robocall
   * (product 2026-09-17): VO2.0 robocall is its own flow and never went through
   * the legacy notify path, so CAS stopped seeing robocall campaigns in the
   * channel. Same block set as p2p, posted from the robocall schedule step.
   * Best-effort: a Slack failure never unwinds a committed schedule.
   */
  async notifyRobocallScheduled(
    user: User,
    campaign: Campaign,
    outreach: OutreachWithVoterFileFilter,
    callCount?: number,
  ): Promise<void> {
    if (outreach.outreachType !== OutreachType.robocall) return
    try {
      await this.slack.message(
        await this.buildCampaignBlocks({
          user,
          campaign,
          outreach,
          campaignPlanDueDate: outreach.campaignPlanDueDate ?? undefined,
          callCount,
        }),
        TARGET_CHANNEL,
      )
    } catch (err) {
      this.logger.error(
        { err, outreachId: outreach.id, campaignId: campaign.id },
        'CAS robocall scheduled Slack message failed',
      )
    }
  }

  /** Short "now dialing" line for CAS when a robocall run starts. Best-effort. */
  async notifyRobocallDialing(
    campaignSlug: string,
    outreachId: number,
    billableCount: number,
  ): Promise<void> {
    await this.postRobocallLine(
      `📞 Robocall now dialing — ${campaignSlug} · ${billableCount} calls · outreach #${outreachId}`,
      outreachId,
    )
  }

  /** Short "completed" line for CAS when a robocall settles. Best-effort. */
  async notifyRobocallCompleted(
    campaignSlug: string,
    outreachId: number,
    billableCount: number,
    capturedAmountInCents: number,
  ): Promise<void> {
    const dollars = (Math.round(capturedAmountInCents) / 100).toFixed(2)
    await this.postRobocallLine(
      `✅ Robocall completed — ${campaignSlug} · ${billableCount} calls · $${dollars} captured · outreach #${outreachId}`,
      outreachId,
    )
  }

  /**
   * Alert CAS when a robocall could not send because the CallHub account is
   * out of credit. Actionable (top up the account) where the generic failure
   * log is not, and fires in the channel CAS already watches. Best-effort.
   */
  async notifyRobocallLowCredit(
    campaignSlug: string,
    outreachId?: number,
  ): Promise<void> {
    const where =
      outreachId === undefined
        ? campaignSlug
        : `${campaignSlug} · outreach #${outreachId}`
    await this.postRobocallLine(
      `⚠️ Robocall blocked — the CallHub account is out of credit. ` +
        `Top up CallHub to resume. ${where}`,
      outreachId,
    )
  }

  /**
   * Alert CAS when a robocall is past its scheduled date and still has not
   * dialed — failure-mode-agnostic, so it surfaces a silent tail (a stuck
   * staged/authorized run) no settle-state-specific sweep catches. Carries the
   * campaign/outreach id, the scheduled date, how overdue it is, and the current
   * settle state so ops can triage without a DB read. Best-effort.
   */
  async notifyRobocallOverdue(
    campaignSlug: string,
    outreachId: number,
    scheduledLabel: string,
    overdueLabel: string,
    settleState: string,
  ): Promise<void> {
    await this.postRobocallLine(
      `🚨 Robocall overdue — ${campaignSlug} · outreach #${outreachId} · ` +
        `scheduled ${scheduledLabel}, ~${overdueLabel} overdue and still not ` +
        `dialed (state: ${settleState}). Needs manual review.`,
      outreachId,
    )
  }

  /**
   * Proactively warn CAS when the serial send queue's backlog is projected to
   * push a robocall past its scheduled DAY — before it is actually late (that
   * is `notifyRobocallOverdue`). Carries the campaign/outreach id, the scheduled
   * day, and the projected dial day so ops can act (split a big list, reschedule,
   * or raise the dial rate) while there is still time. Best-effort.
   */
  async notifyRobocallBacklogDelayed(
    campaignSlug: string,
    outreachId: number,
    scheduledLabel: string,
    projectedLabel: string,
  ): Promise<void> {
    await this.postRobocallLine(
      `⏳ Robocall backlog — ${campaignSlug} · outreach #${outreachId} · ` +
        `scheduled ${scheduledLabel} but the send queue won't reach it until ` +
        `~${projectedLabel}. The backlog will push it past its day; consider ` +
        `rescheduling or splitting a large list.`,
      outreachId,
    )
  }

  /**
   * Notify CAS when a robocall is canceled before it dials (CAS request: the
   * monitoring team wants cancels surfaced the way sends and completions are).
   * Names who ended it — staff vs the candidate — so a canceled run doesn't
   * silently vanish from the channel's narrative. Best-effort.
   */
  async notifyRobocallCanceled(
    campaignSlug: string,
    outreachId: number,
    canceledByAdmin: boolean,
  ): Promise<void> {
    await this.postRobocallLine(
      `🚫 Robocall canceled (by ${canceledByAdmin ? 'staff' : 'candidate'}) — ` +
        `${campaignSlug} · outreach #${outreachId}`,
      outreachId,
    )
  }

  private async postRobocallLine(
    text: string,
    outreachId?: number,
  ): Promise<void> {
    try {
      const message: SlackMessage = {
        blocks: [
          {
            type: SlackMessageType.SECTION,
            text: { type: SlackMessageType.MRKDWN, text },
          },
        ],
      }
      await this.slack.message(message, TARGET_CHANNEL)
    } catch (err) {
      this.logger.error(
        { err, outreachId },
        'CAS robocall status Slack message failed',
      )
    }
  }

  private async buildCampaignBlocks(
    {
      user,
      campaign,
      outreach,
      audienceRequest,
      campaignPlanDueDate,
      textCount,
      billableTextCount,
      callCount,
    }: NotifySuccessParams,
    headerText?: string,
  ) {
    const audience: Partial<Audience> = outreach.voterFileFilter
      ? await this.voterFileFilterService.voterFileFilterToAudience(
          outreach.voterFileFilter,
        )
      : {}

    const script = turndownService.turndown(sanitizeHtml(outreach.script || ''))

    const voterFileUrl = this.buildVoterFileUrl({
      audience,
      type: outreach.outreachType,
      campaignSlug: campaign.slug,
    })

    const peerlyJobUrl = outreach.projectId
      ? getPeerlyJobUrl(outreach.projectId)
      : undefined

    const { hubspotId: crmCompanyId } = campaign.data ?? {}
    const assignedPa = crmCompanyId
      ? await this.crmCampaigns.getCrmCompanyOwnerName(crmCompanyId)
      : ''

    // Best-effort: a lookup failure must not suppress the Slack notification.
    let peerlyIdentityId: string | undefined
    try {
      const tcr = await this.tcrCompliance.findFirst({
        where: { campaignId: campaign.id },
      })
      peerlyIdentityId = tcr?.peerlyIdentityId ?? undefined
    } catch (err) {
      this.logger.error(
        { err, campaignId: campaign.id },
        'TCR compliance lookup for Peerly identity ID failed',
      )
    }

    // The same zone Peerly books the send in: the row's didState for a text,
    // the campaign's state otherwise (a robocall has no didState).
    const scheduledSend = formatScheduledSend({
      date: outreach.date,
      scheduledLocalDate: outreach.scheduledLocalDate,
      scheduledLocalTime: outreach.scheduledLocalTime,
      timeZone: resolveSendWindowTimeZone(
        outreach.didState ?? campaign.details?.state,
      ),
    })

    return buildSlackBlocks({
      name: `${(user.firstName || '').trim()} ${(user.lastName || '').trim()}`,
      email: user.email,
      ...(user.phone ? { phone: user.phone } : {}),
      assignedPa,
      crmCompanyId,
      voterFileUrl,
      type: outreach.outreachType,
      scheduledSend,
      script,
      ...(outreach.imageUrl ? { imageUrl: outreach.imageUrl } : {}),
      message: outreach.message ? sanitizeHtml(outreach.message) : '',
      formattedAudience: this.formatAudienceFiltersForSlack(audience),
      audienceRequest,
      peerlyJobUrl,
      peerlyJobId: outreach.projectId ?? undefined,
      peerlyIdentityId,
      campaignPlanDueDate,
      textCount,
      billableTextCount,
      callCount,
      headerText,
    })
  }

  private async recordNotified(campaign: Campaign) {
    try {
      await this.campaignsService.update({
        where: { id: campaign.id },
        data: {
          data: {
            ...campaign.data,
            textCampaignCount: (campaign.data.textCampaignCount || 0) + 1,
          },
        },
      })
    } catch (err) {
      this.logger.error(
        { err, campaignId: campaign.id },
        'textCampaignCount increment failed',
      )
    }
  }

  async notifyFailure({
    user,
    campaign,
    createOutreachDto,
    step,
    error,
  }: NotifyFailureParams): Promise<void> {
    if (!shouldNotifyCAS(createOutreachDto?.outreachType)) return

    const errorMessage =
      error instanceof Error ? error.message : String(error ?? 'Unknown error')
    // nestjs-zod's message is a bare "Validation failed"; without the issue
    // list the alert can't tell CAS which field was rejected.
    const zodError =
      error instanceof ZodValidationException ? error.getZodError() : null
    const detailedError =
      zodError instanceof ZodError
        ? `${errorMessage}: ${zodError.issues
            .map(
              (issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`,
            )
            .join('; ')}`
        : errorMessage
    const truncatedError =
      detailedError.length > 500
        ? `${detailedError.slice(0, 500)}…`
        : detailedError

    const scriptPreview =
      typeof createOutreachDto?.script === 'string' &&
      createOutreachDto.script.length > 0
        ? createOutreachDto.script.slice(0, 200)
        : 'None'

    // The failure notice renders the same local label as the request
    // notice. The DTO here may be the raw body of a rejected request, so an
    // unparseable date falls back to the string as sent.
    const dateText =
      typeof createOutreachDto?.date === 'string'
        ? (formatScheduledSend({
            date: parseISO(createOutreachDto.date),
            scheduledLocalDate: createOutreachDto.date.slice(0, 10),
            scheduledLocalTime: createOutreachDto.scheduledLocalTime,
            timeZone: resolveSendWindowTimeZone(
              createOutreachDto.didState ?? campaign?.details?.state,
            ),
          }) ?? createOutreachDto.date)
        : 'Not provided'
    const outreachTypeText = createOutreachDto?.outreachType
      ? String(createOutreachDto.outreachType)
      : 'Unknown'

    const blocks: SlackMessage = {
      blocks: [
        {
          type: SlackMessageType.HEADER,
          text: {
            type: SlackMessageType.PLAIN_TEXT,
            text: '🚨 Campaign Schedule FAILED 🚨',
            emoji: true,
          },
        },
        {
          type: SlackMessageType.SECTION,
          text: {
            type: SlackMessageType.MRKDWN,
            text:
              `*Candidate/User*\n` +
              `• Name: ${(user.firstName || '').trim()} ${(user.lastName || '').trim()}\n` +
              `• Email: ${user.email ?? 'unknown'}\n` +
              `• Phone: ${user.phone ?? 'unknown'}`,
          },
        },
        {
          type: SlackMessageType.SECTION,
          text: {
            type: SlackMessageType.MRKDWN,
            text:
              `*Attempted Campaign*\n` +
              `• Campaign: ${campaign?.slug ?? 'unknown'}\n` +
              `• Campaign Type: ${outreachTypeText}\n` +
              `• Scheduled Date: ${dateText}`,
          },
        },
        {
          type: SlackMessageType.SECTION,
          text: {
            type: SlackMessageType.MRKDWN,
            text:
              `*Failure*\n` +
              `• Step: \`${step}\`\n` +
              `• Error: ${truncatedError}`,
          },
        },
        {
          type: SlackMessageType.SECTION,
          text: {
            type: SlackMessageType.MRKDWN,
            text:
              `*Script preview*\n${scriptPreview}\n\n` +
              `_No Peerly job was created — this campaign was not scheduled._`,
          },
        },
      ],
    }

    await this.slack.message(blocks, TARGET_CHANNEL)
  }

  private formatAudienceFiltersForSlack(
    audience: Partial<Audience>,
  ): Array<AudienceSlackBlock> {
    return Object.entries(audience)
      .filter(([key]) => key !== 'audience_request')
      .map(([key, value]) => ({
        type: SlackMessageType.RICH_TEXT_SECTION,
        elements: [
          {
            type: SlackMessageType.TEXT,
            text: `${key}: `,
            style: { bold: true },
          },
          {
            type: SlackMessageType.TEXT,
            text: value ? '✅ Yes' : '❌ No',
          },
        ],
      }))
  }

  private buildVoterFileUrl({
    audience,
    type,
    campaignSlug,
  }: {
    audience: Partial<Audience>
    type: OutreachType
    campaignSlug: string
  }): string {
    const audienceFilters = Object.entries(audience).reduce<string[]>(
      (acc, [k, v]) => (v ? [...acc, k] : acc),
      [],
    )
    const params = new URLSearchParams({ type, slug: campaignSlug })
    if (audienceFilters.length > 0) {
      params.set('customFilters', JSON.stringify({ filters: audienceFilters }))
    }
    return `${WEBAPP_ROOT}${WEBAPP_API_PATH}${VOTER_FILE_ROUTE}?${params.toString()}`
  }
}
