import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  Query,
  UseGuards,
  UsePipes,
} from '@nestjs/common'
import { DomainsService } from '../services/domains.service'
import { PaymentStatus } from 'src/payments/payments.types'
import { ZodValidationPipe } from 'nestjs-zod'
import { SearchDomainSchema } from '../schemas/SearchDomain.schema'
import { DomainAuthCodeSchema } from '../schemas/DomainAuthCode.schema'
import {
  SearchDomainsBodySchema,
  SearchDomainsResponseSchema,
} from '../schemas/SearchDomains.schema'
import {
  PurchaseDomainBodySchema,
  PurchaseDomainResponseSchema,
} from '../schemas/PurchaseDomain.schema'
import { UseCampaign } from 'src/campaigns/decorators/UseCampaign.decorator'
import { ReqCampaign } from 'src/campaigns/decorators/ReqCampaign.decorator'
import {
  Campaign,
  DomainSource,
  DomainStatus,
  User,
} from '../../generated/prisma'
import { M2MOnly } from '@/authentication/guards/M2MOnly.guard'
import { WebsitesService } from '../services/websites.service'
import {
  AuthCodeRequester,
  DomainOperationStatus,
  DomainOperationType,
  DomainStatusResponse,
  PatternedDomainSearchResult,
} from '../domains.types'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'

const NO_WEBSITE_FOUND_MESSAGE = 'No website found for this campaign'

@Controller('domains')
@UsePipes(ZodValidationPipe)
export class DomainsController {
  constructor(
    private readonly domains: DomainsService,
    private readonly websites: WebsitesService,
  ) {}

  // Lets support staff service a candidate's "transfer my domain out" request
  // without needing personal Owner access to the GoodParty Vercel team.
  //
  // M2M only: gp-admin is the one caller, and it authenticates with a machine
  // token. Same guard the impersonation and sign-in-link routes use — those
  // mint a session as an arbitrary user, which is strictly more powerful than a
  // transfer code for a domain we can already prove we own.
  @Get('auth-code')
  @UseGuards(M2MOnly)
  async domainAuthCode(
    @Query() { domain, actorEmail }: DomainAuthCodeSchema,
  ): Promise<{ authCode: string }> {
    return {
      authCode: await this.domains.getDomainTransferAuthCode(
        domain,
        this.resolveAuthCodeRequester(actorEmail),
      ),
    }
  }

  // Control of the domain leaves GoodParty when this code is issued, so it has
  // to be attributable to a person no matter which way the caller authenticated.
  private resolveAuthCodeRequester(actorEmail?: string): AuthCodeRequester {
    // M2M only: gp-admin is the one caller. gp-api cannot derive who is signed
    // in from a machine token, so the caller has to say. Unverified by
    // construction — it records which admin gp-admin says is acting, and
    // gp-admin's own permission check is what gates the call.
    //
    // It used to accept a cookie session too, on the actor's roles. A
    // session caller would therefore not send `actorEmail` at all.
    if (!actorEmail) {
      throw new BadRequestException(
        'actorEmail is required when requesting a domain transfer auth code ' +
          'with a machine token',
      )
    }

    return { authSource: 'm2m', email: actorEmail }
  }

  @Get('search')
  async searchDomain(@Query() { domain }: SearchDomainSchema) {
    return this.domains.searchForDomain(domain)
  }

  @Post('search')
  @UseCampaign({ include: { user: true } })
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(SearchDomainsResponseSchema)
  async searchDomains(
    @ReqCampaign() campaign: Campaign & { user: User },
    @Body() { patterns, maxPrice }: SearchDomainsBodySchema,
  ): Promise<PatternedDomainSearchResult> {
    return this.domains.searchDomainsForCampaign(campaign, patterns, maxPrice)
  }

  @Post('purchase')
  @UseCampaign({ include: { user: true } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseSchema(PurchaseDomainResponseSchema)
  async purchaseDomain(
    @ReqCampaign() campaign: Campaign & { user: User },
    @Body() { domain, maxPrice }: PurchaseDomainBodySchema,
  ) {
    const result = await this.domains.purchaseDomainForCampaign(
      campaign,
      domain,
      maxPrice,
      DomainSource.manual,
    )
    return {
      domain: result.domain,
      alreadyExisted: result.alreadyExisted,
      message: result.message,
    }
  }

  @Get('status')
  @UseCampaign()
  async checkRegistrationStatus(
    @ReqCampaign() { id: campaignId }: Campaign,
  ): Promise<DomainStatusResponse> {
    const website = await this.websites.findUnique({
      where: { campaignId },
      select: { id: true },
    })

    if (!website) {
      throw new NotFoundException(NO_WEBSITE_FOUND_MESSAGE)
    }

    const domain = await this.domains.getDomainWithPayment(website.id)

    if (!domain) {
      return {
        message: DomainOperationStatus.NO_DOMAIN,
        paymentStatus: null,
      }
    }

    let paymentStatus: PaymentStatus | null = null
    if (domain.paymentId) {
      paymentStatus = await this.domains.getPaymentStatus(domain.paymentId)
    }

    let message: DomainOperationStatus
    switch (domain.status) {
      case DomainStatus.pending:
        message = DomainOperationStatus.IN_PROGRESS
        break
      case DomainStatus.submitted:
        message = DomainOperationStatus.SUBMITTED
        break
      case DomainStatus.registered:
        message = DomainOperationStatus.SUCCESSFUL
        break
      case DomainStatus.active:
        message = DomainOperationStatus.SUCCESSFUL
        break
      case DomainStatus.inactive:
        message = DomainOperationStatus.INACTIVE
        break
      default:
        message = DomainOperationStatus.ERROR
    }

    return {
      message,
      paymentStatus,
      operationDetail: {
        operationId: domain.operationId,
        status: message,
        type: DomainOperationType.REGISTER_DOMAIN,
        submittedDate: new Date(), // Could use domain creation date if needed
      },
    }
  }

  // After domain is successfully registered, disable auto renew and configure DNS
  // TODO: should be handled by a queued job instead of a controller https://goodparty.atlassian.net/browse/WEB-4233
  @Post('configure')
  @UseCampaign()
  @HttpCode(HttpStatus.OK)
  async configureDomain(@ReqCampaign() { id: campaignId }: Campaign) {
    // Resolve the caller's own website first. configureDomain looks up a Domain
    // by websiteId; passing campaignId straight through conflates two
    // independent autoincrement id spaces and lets the caller operate on
    // another tenant's domain (the one whose websiteId equals this campaignId).
    // Mirror deleteDomain, which resolves website.id from campaignId.
    const website = await this.websites.findUnique({
      where: { campaignId },
      select: { id: true },
    })

    if (!website) {
      throw new NotFoundException(NO_WEBSITE_FOUND_MESSAGE)
    }

    return this.domains.configureDomain(website.id)
  }

  @Delete()
  @UseCampaign()
  @HttpCode(HttpStatus.OK)
  async deleteDomain(@ReqCampaign() { id: campaignId }: Campaign) {
    const website = await this.websites.findUnique({
      where: { campaignId },
      select: {
        id: true,
        domain: { select: { status: true } },
      },
    })

    if (!website) {
      throw new NotFoundException(NO_WEBSITE_FOUND_MESSAGE)
    }

    if (!website.domain) {
      throw new NotFoundException('No domain found for this campaign')
    }

    // Only allow deletion if domain is pending or inactive
    if (
      website.domain.status !== DomainStatus.pending &&
      website.domain.status !== DomainStatus.inactive
    ) {
      throw new BadRequestException(
        `Cannot delete domain with status: ${website.domain.status}. Only pending or inactive domains can be deleted.`,
      )
    }

    return this.domains.deleteDomain(website.id)
  }
}
