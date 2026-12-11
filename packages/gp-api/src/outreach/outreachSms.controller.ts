import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseInterceptors,
} from '@nestjs/common'
import {
  SmsDraftRequest,
  SmsDraftRequestSchema,
  SmsDraftResponse,
  SmsDraftResponseSchema,
  SmsReviewRequest,
  SmsReviewRequestSchema,
  SmsReviewResult,
  SmsReviewResultSchema,
} from '@goodparty_org/contracts'
import { ZodValidationPipe } from 'nestjs-zod'
import { PinoLogger } from 'nestjs-pino'
import { ReqUser } from '@/authentication/decorators/ReqUser.decorator'
import { ReqCampaign } from '@/campaigns/decorators/ReqCampaign.decorator'
import { UseCampaign } from '@/campaigns/decorators/UseCampaign.decorator'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { User } from '../generated/prisma'
import { CampaignWith } from '@/campaigns/campaigns.types'
import {
  OutreachSmsGenerationService,
  type SmsImproveProtection,
} from './services/outreachSmsGeneration.service'
import { OutreachComposeContextService } from './services/outreachComposeContext.service'
import { ownerCandidateName } from '@/campaigns/util/ownerCandidateName.util'
import { OutreachSmsReviewService } from './services/outreachSmsReview.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { CampaignTcrComplianceService } from 'src/campaigns/tcrCompliance/services/campaignTcrCompliance.service'

@Controller('outreach')
@UseCampaign({ include: { user: true } })
@UseInterceptors(ZodResponseInterceptor)
export class OutreachSmsController {
  constructor(
    private readonly generationService: OutreachSmsGenerationService,
    private readonly composeContext: OutreachComposeContextService,
    private readonly organizations: OrganizationsService,
    private readonly tcrCompliance: CampaignTcrComplianceService,
    private readonly reviewService: OutreachSmsReviewService,
    private readonly analytics: AnalyticsService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OutreachSmsController.name)
  }

  @Post('sms/draft')
  @ResponseSchema(SmsDraftResponseSchema)
  async draft(
    @ReqUser() user: User,
    @ReqCampaign() campaign: CampaignWith<'user'>,
    @Body(new ZodValidationPipe(SmsDraftRequestSchema))
    input: SmsDraftRequest,
  ): Promise<SmsDraftResponse> {
    // Same office-resolution posture as the social draft: the position
    // name lives on the org's election-api position; a failure there
    // degrades to the details fallback instead of failing the draft.
    let positionName: string | null = null
    if (campaign.organizationSlug) {
      try {
        positionName =
          await this.organizations.resolvePositionNameByOrganizationSlug(
            campaign.organizationSlug,
          )
      } catch (err) {
        this.logger.warn({ err }, 'position resolution failed for draft')
      }
    }
    // Improve gets the message's locked parts from the same names and
    // committee the scheduling compliance check reads, so what the model is
    // kept away from is exactly what scheduling will enforce.
    const protection = input.currentDraft
      ? await this.improveProtection(campaign)
      : undefined
    return this.generationService.generateDraft(
      input,
      ownerCandidateName(campaign),
      positionName ?? campaign.details.normalizedOffice ?? '',
      String(user.id),
      [
        ...(campaign.details.website
          ? [`The campaign's website: ${campaign.details.website}`]
          : []),
        ...(await this.composeContext.buildCampaignContext(campaign)),
        // A polish keeps the author's words, so only a fresh draft is
        // written for the audience.
        ...(input.listId && !input.currentDraft
          ? await this.composeContext.buildAudienceContext(
              campaign,
              input.listId,
            )
          : []),
      ],
      protection,
    )
  }

  @Post('sms/review')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(SmsReviewResultSchema)
  async review(
    @ReqUser() user: User,
    @ReqCampaign() campaign: CampaignWith<'user'>,
    @Body(new ZodValidationPipe(SmsReviewRequestSchema))
    input: SmsReviewRequest,
  ): Promise<SmsReviewResult> {
    // Create sends the CRLF-normalized script, so that is what is reviewed.
    const message = input.script.replace(/\r\n/g, '\n')
    const { verdict, findings } = await this.reviewService.review({
      message,
      script: message,
      campaign,
      mode: 'compose',
      userId: String(user.id),
    })

    void this.analytics
      .track(user.id, EVENTS.Outreach.CampaignReviewCompleted, {
        channel: 'sms',
        stage: 'compose',
        verdict,
        reason:
          findings.find(
            (finding) =>
              finding.verdict !== 'pass' &&
              finding.rule !== 'engagement_prompt',
          )?.rule ?? null,
        shadow: false,
      })
      .catch(() => undefined)

    return { verdict, findings }
  }

  private async improveProtection(
    campaign: CampaignWith<'user'>,
  ): Promise<SmsImproveProtection> {
    const tcr = await this.tcrCompliance.findFirst({
      where: { campaignId: campaign.id },
    })
    return {
      candidateNames: [ownerCandidateName(campaign), tcr?.candidateName].filter(
        (name): name is string => !!name,
      ),
      committeeName: tcr?.committeeName ?? null,
      channel: 'peerly',
      ignoredRules: [],
    }
  }
}
