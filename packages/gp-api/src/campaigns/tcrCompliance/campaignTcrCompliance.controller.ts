import {
  BadGatewayException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UseGuards,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common'
import { M2MOnly } from '@/authentication/guards/M2MOnly.guard'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import {
  CampaignTcrComplianceService,
  smsComplianceCutoffException,
} from './services/campaignTcrCompliance.service'
import { ComplianceStateService } from './services/complianceState.service'
import { CreateTcrComplianceDto } from './schemas/createTcrComplianceDto.schema'
import { CreateAgenticTcrComplianceDto } from './schemas/createAgenticTcrComplianceDto.schema'
import { UseCampaign } from '../decorators/UseCampaign.decorator'
import { ReqCampaign } from '../decorators/ReqCampaign.decorator'
import { Campaign, TcrComplianceStatus, User } from '../../generated/prisma'
import { UsersService } from '../../users/services/users.service'
import { ZodValidationPipe } from 'nestjs-zod'
import { CampaignsService } from '../services/campaigns.service'
import { SubmitCampaignVerifyPinDto } from './schemas/submitCampaignVerifyPinDto.schema'
import { ReqUser } from '../../authentication/decorators/ReqUser.decorator'
import { AnalyticsService } from 'src/analytics/analytics.service'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { PinoLogger } from 'nestjs-pino'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import {
  ComplianceStateOutputSchema,
  ResubmitComplianceOutputSchema,
  SubmitToPeerlyOutputSchema,
  TenDlcStatusSnapshotSchema,
  UpdateCommitteeNameOutputSchema,
  UpdateFilingUrlOutputSchema,
} from '@goodparty_org/contracts'
import { UpdateCommitteeNameDto } from './schemas/updateCommitteeNameDto.schema'
import { UpdateFilingUrlDto } from './schemas/updateFilingUrlDto.schema'
import { Nightly10DlcReportService } from './services/nightly10DlcReport.service'

@Controller('campaigns/tcr-compliance')
@UsePipes(ZodValidationPipe)
export class CampaignTcrComplianceController {
  constructor(
    private readonly userService: UsersService,
    private readonly tcrComplianceService: CampaignTcrComplianceService,
    private readonly complianceStateService: ComplianceStateService,
    private readonly campaignsService: CampaignsService,
    private readonly analytics: AnalyticsService,
    private readonly logger: PinoLogger,
    private readonly nightly10DlcReport: Nightly10DlcReportService,
  ) {
    this.logger.setContext(CampaignTcrComplianceController.name)
  }

  @Get('mine')
  @UseCampaign()
  async getMyTcrCompliance(@ReqCampaign() campaign: Campaign) {
    return this.tcrComplianceService.fetchByCampaignId(campaign.id)
  }

  @Get('mine/compliance-state')
  @UseCampaign()
  @UseInterceptors(ZodResponseInterceptor)
  @ResponseSchema(ComplianceStateOutputSchema)
  async getMyComplianceState(@ReqCampaign() campaign: Campaign) {
    return this.complianceStateService.findStateForCampaign(campaign.id)
  }

  // Admin (gp-admin via M2M) view of any campaign's compliance state — same
  // payload as `mine/compliance-state`, without the session-campaign scoping.
  @Get('admin/:campaignId/compliance-state')
  @UseGuards(M2MOnly)
  @UseInterceptors(ZodResponseInterceptor)
  @ResponseSchema(ComplianceStateOutputSchema)
  async getComplianceStateForCampaign(
    @Param('campaignId', ParseIntPipe) campaignId: number,
  ) {
    return this.complianceStateService.findStateForCampaign(campaignId)
  }

  // Backs the gp-admin 10DLC status page: every stuck-registration bucket the
  // nightly Slack report renders, computed live by the same code. Includes
  // the registry-hold DNS sweep, so a large domain fleet can take seconds.
  @Get('admin/status-snapshot')
  @UseGuards(M2MOnly)
  @UseInterceptors(ZodResponseInterceptor)
  @ResponseSchema(TenDlcStatusSnapshotSchema)
  async getTenDlcStatusSnapshot() {
    return this.nightly10DlcReport.getAdminStatusSnapshot()
  }

  @Post('admin/:campaignId/resend-cv-pin')
  @UseGuards(M2MOnly)
  @HttpCode(HttpStatus.NO_CONTENT)
  async resendCampaignVerifyPinForCampaign(
    @Param('campaignId', ParseIntPipe) campaignId: number,
  ) {
    const campaign = await this.campaignsService.findUniqueOrThrow({
      where: { id: campaignId },
    })
    await this.tcrComplianceService.resendCampaignVerifyPin(campaign)
  }

  // Admin "treat as 10DLC approved (internal testing)" checkbox. Creates an
  // approved TcrCompliance row with no Peerly identity for an internal
  // (@goodparty.org / @test.goodparty.org) account, so UI gates pass while
  // real P2P sends stay blocked. Refuses (409) when real compliance exists.
  @Post('admin/:campaignId/internal-testing-approval')
  @UseGuards(M2MOnly)
  @HttpCode(HttpStatus.NO_CONTENT)
  async grantInternalTestingApproval(
    @Param('campaignId', ParseIntPipe) campaignId: number,
  ) {
    const campaign = await this.campaignsService.findUniqueOrThrow({
      where: { id: campaignId },
    })
    const user = await this.userService.findByCampaign(campaign)
    if (!user) {
      throw new NotFoundException('User not found for this campaign')
    }
    await this.tcrComplianceService.grantInternalTestingApproval(user, campaign)
  }

  @Delete('admin/:campaignId/internal-testing-approval')
  @UseGuards(M2MOnly)
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeInternalTestingApproval(
    @Param('campaignId', ParseIntPipe) campaignId: number,
  ) {
    await this.campaignsService.findUniqueOrThrow({
      where: { id: campaignId },
    })
    await this.tcrComplianceService.revokeInternalTestingApproval(campaignId)
  }

  // Admin override for a held pre-submission validation failure (ENG-10965):
  // lets submission proceed to Peerly despite an unresolved failed verdict.
  // Scoped to the current filing data — createAgentic clears the override
  // the next time filingUrl/candidateName actually changes, forcing a fresh
  // validation on the new data rather than letting the old bypass carry over.
  @Post('admin/:campaignId/override-cv-validation')
  @UseGuards(M2MOnly)
  @HttpCode(HttpStatus.NO_CONTENT)
  async overrideCvValidationForCampaign(
    @Param('campaignId', ParseIntPipe) campaignId: number,
  ) {
    await this.campaignsService.findUniqueOrThrow({
      where: { id: campaignId },
    })
    await this.tcrComplianceService.overrideCvValidation(campaignId)
  }

  @Post('admin/:campaignId/resubmit-agentic')
  @UseGuards(M2MOnly)
  @UseInterceptors(ZodResponseInterceptor)
  @ResponseSchema(ResubmitComplianceOutputSchema)
  async resubmitAgenticComplianceForCampaign(
    @Param('campaignId', ParseIntPipe) campaignId: number,
  ) {
    await this.campaignsService.findUniqueOrThrow({
      where: { id: campaignId },
    })
    return this.tcrComplianceService.resubmitAgenticCompliance(campaignId)
  }

  @Post('admin/:campaignId/agent-runs/:runId/retry')
  @UseGuards(M2MOnly)
  @UseInterceptors(ZodResponseInterceptor)
  @ResponseSchema(ResubmitComplianceOutputSchema)
  async retryComplianceRun(
    @Param('campaignId', ParseIntPipe) campaignId: number,
    @Param('runId') runId: string,
  ) {
    return this.tcrComplianceService.resubmitAgenticCompliance(campaignId, {
      runId,
    })
  }

  // Staff committee rename (ENG-11169): updates both persisted copies of the
  // name together (TcrCompliance.committeeName + details.campaignCommittee).
  // Texts already composed keep the old footer (editable in the CAS SMS
  // console) and the Peerly brand is untouched — see the service method.
  @Patch('admin/:campaignId/committee-name')
  @UseGuards(M2MOnly)
  @UseInterceptors(ZodResponseInterceptor)
  @ResponseSchema(UpdateCommitteeNameOutputSchema)
  async updateCommitteeNameForCampaign(
    @Param('campaignId', ParseIntPipe) campaignId: number,
    @Body() { committeeName }: UpdateCommitteeNameDto,
  ) {
    const record = await this.tcrComplianceService.updateCommitteeName(
      campaignId,
      committeeName,
    )
    return { committeeName: record.committeeName }
  }

  // Staff filing-link correction from gp-admin's hold widget. A changed URL
  // also clears the CV validation hold/override columns (see the service
  // method); 409 once a Peerly identity exists, since the URL was already
  // consumed by CampaignVerify.
  @Patch('admin/:campaignId/filing-url')
  @UseGuards(M2MOnly)
  @UseInterceptors(ZodResponseInterceptor)
  @ResponseSchema(UpdateFilingUrlOutputSchema)
  async updateFilingUrlForCampaign(
    @Param('campaignId', ParseIntPipe) campaignId: number,
    @Body() { filingUrl }: UpdateFilingUrlDto,
  ) {
    const record = await this.tcrComplianceService.updateFilingUrl(
      campaignId,
      filingUrl,
    )
    return { filingUrl: record.filingUrl }
  }

  @Post('submit-to-peerly')
  @UseCampaign()
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(ZodResponseInterceptor)
  @ResponseSchema(SubmitToPeerlyOutputSchema)
  async submitToPeerly(@ReqCampaign() campaign: Campaign) {
    const user = await this.userService.findByCampaign(campaign)
    if (!user) {
      throw new NotFoundException('User not found for this campaign')
    }

    return this.tcrComplianceService.submitToPeerlyForAgent(user, campaign)
  }

  @Post('agentic')
  @UseCampaign()
  @HttpCode(HttpStatus.ACCEPTED)
  async createAgenticTcrCompliance(
    @ReqCampaign() campaign: Campaign,
    @Body()
    tcrComplianceDto: CreateAgenticTcrComplianceDto,
  ) {
    const user = await this.userService.findByCampaign(campaign)
    if (!user) {
      throw new NotFoundException('User not found for this campaign')
    }

    const { record, created } = await this.tcrComplianceService.createAgentic(
      user,
      campaign,
      tcrComplianceDto,
    )

    if (created) {
      try {
        await this.analytics.track(
          user.id,
          EVENTS.Outreach.ComplianceFormSubmitted,
          { source: 'agentic_compliance_flow' },
        )
      } catch (e) {
        this.logger.error(
          { e },
          `Failed to track agentic compliance form submitted event for user ${user.id}`,
        )
      }
    }

    return record
  }

  @Post()
  @UseCampaign()
  async createTcrCompliance(
    @ReqCampaign() campaign: Campaign,
    @Body()
    tcrComplianceDto: CreateTcrComplianceDto,
  ) {
    const existing = await this.tcrComplianceService.fetchByCampaignId(
      campaign.id,
    )
    if (
      await this.tcrComplianceService.isPastSmsCutoff({
        userId: campaign.userId,
        campaign,
        tcrCompliance: existing,
        path: 'legacy',
      })
    ) {
      throw smsComplianceCutoffException()
    }
    if (existing) {
      throw new ConflictException(
        'TCR compliance already exists for this campaign',
      )
    }

    const { placeId, formattedAddress, ...tcrComplianceCreatePayload } =
      tcrComplianceDto
    const { ein, committeeName } = tcrComplianceCreatePayload
    const user = await this.userService.findByCampaign(campaign)

    if (!user) {
      throw new NotFoundException('User not found for this campaign')
    }

    const updatedCampaign = await this.campaignsService.updateJsonFields(
      campaign.id,
      {
        details: {
          einNumber: ein,
          campaignCommittee: committeeName,
        },
        placeId,
        formattedAddress,
      },
    )

    if (!updatedCampaign) {
      throw new InternalServerErrorException(
        'Failed to update campaign details',
      )
    }

    const result = await this.tcrComplianceService.create(
      user,
      updatedCampaign,
      tcrComplianceCreatePayload,
    )

    try {
      await this.analytics.track(
        user.id,
        EVENTS.Outreach.ComplianceFormSubmitted,
        { source: 'compliance_flow' },
      )
    } catch (e) {
      this.logger.error(
        { e },
        `Failed to track compliance form submitted event for user ${user.id}`,
      )
    }

    return result
  }

  private readonly retrieveTcrCompliance = async (
    tcrComplianceId: string,
    campaign: Campaign,
  ) => {
    const tcrCompliance = await this.tcrComplianceService.fetchByCampaignId(
      campaign.id,
    )
    if (!tcrCompliance) {
      throw new NotFoundException(
        'TCR compliance does not exist for this campaign',
      )
    }
    if (tcrCompliance.id !== tcrComplianceId) {
      throw new ForbiddenException(
        'TCR compliance ID does not match the campaign ID',
      )
    }
    return tcrCompliance
  }

  @Post(':id/submit-cv-pin')
  @UseCampaign()
  @HttpCode(HttpStatus.OK)
  async submitCampaignVerifyPIN(
    @Param('id') tcrComplianceId: string,
    @Body() { pin }: SubmitCampaignVerifyPinDto,
    @ReqUser() user: User,
    @ReqCampaign() campaign: Campaign,
  ) {
    const tcrCompliance = await this.retrieveTcrCompliance(
      tcrComplianceId,
      campaign,
    )

    const campaignVerifyToken =
      await this.tcrComplianceService.retrieveCampaignVerifyToken(
        pin,
        tcrCompliance,
      )

    if (!campaignVerifyToken) {
      throw new BadGatewayException(
        'Campaign verify token could not be retrieved',
      )
    }

    const campaignVerifyBrand =
      await this.tcrComplianceService.submitCampaignVerifyToken(
        tcrCompliance,
        campaignVerifyToken,
      )

    // Only a row still awaiting its PIN moves to review. The PIN form is
    // only shown at that stage, and an internal-testing row approved by the
    // admin checkbox must never be downgraded by a stray submit.
    if (tcrCompliance.status === TcrComplianceStatus.submitted) {
      await this.tcrComplianceService.model.update({
        where: { id: tcrCompliance.id },
        data: {
          status: TcrComplianceStatus.pending,
        },
      })
    }

    if (!tcrCompliance.internalTestingAt) {
      try {
        await this.analytics.track(
          user.id,
          EVENTS.Outreach.CompliancePinSubmitted,
          { source: 'compliance_flow' },
        )
      } catch (e) {
        // TODO: Alert on this.
        this.logger.error(
          { e },
          `Failed to track compliance PIN submitted event for user ${user.id}`,
        )
      }
    }

    return campaignVerifyBrand
  }

  @Get(':id/status')
  @UseCampaign()
  async getTcrComplianceStatus(
    @Param('id') tcrComplianceId: string,
    @ReqCampaign() campaign: Campaign,
  ) {
    const { peerlyIdentityId } = await this.retrieveTcrCompliance(
      tcrComplianceId,
      campaign,
    )
    return {
      status: !peerlyIdentityId
        ? false
        : await this.tcrComplianceService.checkTcrRegistrationStatus(
            peerlyIdentityId!,
          ),
    }
  }

  @Delete(':id')
  @UseCampaign()
  async deleteTcrCompliance(
    @Param('id') tcrComplianceId: string,
    @ReqCampaign() campaign: Campaign,
  ) {
    const tcrCompliance = await this.retrieveTcrCompliance(
      tcrComplianceId,
      campaign,
    )
    return this.tcrComplianceService.delete(tcrCompliance.id)
  }
}
