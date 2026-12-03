import {
  BadRequestException,
  Delete,
  Body,
  Controller,
  Param,
  ParseIntPipe,
  Post,
  UseInterceptors,
} from '@nestjs/common'
import {
  RobocallAuthorizeRequest,
  RobocallAuthorizeRequestSchema,
  RobocallAuthorizeResponse,
  RobocallAuthorizeResponseSchema,
  RobocallPromoApplyRequestSchema,
  type RobocallPromoApplyRequest,
  RobocallPromoStateResponseSchema,
  type RobocallPromoStateResponse,
  RobocallReturnToDraftResponseSchema,
  type RobocallReturnToDraftResponse,
  RobocallComplianceRequest,
  RobocallComplianceRequestSchema,
  RobocallComplianceVerdict,
  RobocallComplianceVerdictSchema,
  RobocallDraftCreateRequest,
  RobocallDraftCreateRequestSchema,
  RobocallDraftCreateResponse,
  RobocallDraftCreateResponseSchema,
  RobocallNumberResponse,
  RobocallNumberResponseSchema,
  RobocallSaveCardIntentResponse,
  RobocallSaveCardIntentResponseSchema,
  RobocallScriptDraftRequest,
  RobocallScriptDraftRequestSchema,
  RobocallScriptDraftResponse,
  RobocallScriptDraftResponseSchema,
} from '@goodparty_org/contracts'
import { ZodValidationPipe } from 'nestjs-zod'
import { PinoLogger } from 'nestjs-pino'
import { ReqUser } from '@/authentication/decorators/ReqUser.decorator'
import { ReqCampaign } from '@/campaigns/decorators/ReqCampaign.decorator'
import { UseCampaign } from '@/campaigns/decorators/UseCampaign.decorator'
import { ReqOrganization } from '@/organizations/decorators/ReqOrganization.decorator'
import { UseOrganization } from '@/organizations/decorators/UseOrganization.decorator'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { ContactsService } from '@/contacts/services/contacts.service'
import { CampaignsService } from '@/campaigns/services/campaigns.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { AreaCodeFromZipService } from '@/ai/util/areaCodeFromZip.util'
import { CallhubNumbersService } from '@/vendors/callhub/services/callhubNumbers.service'
import { StripeService } from '@/vendors/stripe/services/stripe.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { RobocallFreeOfferService } from '@/robocallFreeOffer/services/robocallFreeOffer.service'
import { Campaign, Organization, User } from '../generated/prisma'
import { OutreachRobocallGenerationService } from './services/outreachRobocallGeneration.service'
import { OutreachRobocallService } from './services/outreachRobocall.service'
import { OutreachRobocallPromoService } from './services/outreachRobocallPromo.service'
import { OutreachRobocallHoldService } from './services/outreachRobocallHold.service'
import { OutreachRobocallReturnToDraftService } from './services/outreachRobocallReturnToDraft.service'
import { RobocallComplianceService } from './services/robocallCompliance.service'
import { RobocallComplianceResultService } from './services/robocallComplianceResult.service'
import { OutreachComposeContextService } from './services/outreachComposeContext.service'
import {
  areaCodeFromE164UsNumber,
  resolveRobocallAreaCode,
} from './util/robocallAreaCode.util'
import { ownerCandidateName } from '@/campaigns/util/ownerCandidateName.util'
import { CampaignWith } from '@/campaigns/campaigns.types'

// Robocall endpoints. The compose surface (script draft, number rental,
// compliance) is stateless — nothing persists there. `POST robocall` is the
// one write: it saves the pending_payment draft (spine + satellite) the
// hold/settlement slices act on.
@Controller('outreach')
@UseCampaign({ include: { user: true } })
@UseOrganization()
@UseInterceptors(ZodResponseInterceptor)
export class OutreachRobocallController {
  constructor(
    private readonly generationService: OutreachRobocallGenerationService,
    private readonly robocallService: OutreachRobocallService,
    private readonly holdService: OutreachRobocallHoldService,
    private readonly promos: OutreachRobocallPromoService,
    private readonly returnToDraft: OutreachRobocallReturnToDraftService,
    private readonly compliance: RobocallComplianceService,
    private readonly complianceResults: RobocallComplianceResultService,
    private readonly composeContext: OutreachComposeContextService,
    private readonly organizations: OrganizationsService,
    private readonly campaigns: CampaignsService,
    private readonly contacts: ContactsService,
    private readonly callhubNumbers: CallhubNumbersService,
    private readonly areaCodeFromZipService: AreaCodeFromZipService,
    private readonly stripe: StripeService,
    private readonly s3: S3Service,
    private readonly freeOffer: RobocallFreeOfferService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OutreachRobocallController.name)
    const bucket = process.env.ROBOCALL_AUDIO_BUCKET
    if (!bucket) throw new Error('ROBOCALL_AUDIO_BUCKET is not configured')
    this.audioBucket = bucket
  }

  private readonly audioBucket: string

  // Office is prompt/verification enrichment: an election-api failure degrades
  // to the campaign's normalized office rather than failing the request.
  private async resolveOffice(campaign: Campaign): Promise<string> {
    const fallback = campaign.details.normalizedOffice ?? ''
    if (!campaign.organizationSlug) return fallback
    try {
      const positionName =
        await this.organizations.resolvePositionNameByOrganizationSlug(
          campaign.organizationSlug,
        )
      return positionName ?? fallback
    } catch (err) {
      this.logger.warn({ err }, 'position resolution failed')
      return fallback
    }
  }

  // Rents a fresh CallHub caller-ID number for this robocall. The candidate
  // reads it aloud as the callback number, so it must exist before the script
  // is drafted with its disclosure. A number is rented per robocall (numbers
  // get spam-flagged); the account auto-un-rents idle ones. Requests a number
  // local to the campaign's zip so the callback number looks like a local
  // call to voters, rather than an arbitrary national area code. A missing
  // zip, a zip lookup miss, or CallHub having no inventory for that area code
  // all degrade to CallHub's plain national rental — this must never fail the
  // rental over caller-ID geography.
  @Post('robocall/number')
  @ResponseSchema(RobocallNumberResponseSchema)
  async rentNumber(
    @ReqCampaign() campaign: Campaign,
  ): Promise<RobocallNumberResponse> {
    // Not Pro-gated: a free candidate can build a
    // robocall draft, including renting the number, before upgrading. Only
    // the paid create/authorize/send routes still require Pro. A rental is a
    // recurring vendor charge, so the free path is idempotent: the campaign
    // holds one number on its details and gets it back on every rent while
    // CallHub still lists it. A second real rental needs Pro.
    const held = campaign.isPro
      ? null
      : (campaign.details.robocallCallbackNumber ?? null)
    if (held) {
      const live = (await this.callhubNumbers.listRentedNumbers()).find(
        (n) => n.phone_number === held && n.is_active !== false,
      )
      if (live) return { phoneNumber: live.phone_number, region: live.region }
    }

    const areaCodePrefix = await resolveRobocallAreaCode(campaign.details, {
      areaCodeFromZipService: this.areaCodeFromZipService,
      logger: this.logger,
    })

    const rented = await this.callhubNumbers.rentNumber({
      countryIso: 'US',
      areaCodePrefix,
    })

    // CallHub 400s for an unserved prefix, so CallhubNumbersService retries
    // without the prefix to get a national number (see callhubNumber.schema.ts).
    // Detect and log that fallback rather than asserting on it; the rental
    // itself already succeeded.
    if (
      areaCodePrefix &&
      areaCodeFromE164UsNumber(rented.phone_number) !== areaCodePrefix
    ) {
      this.logger.warn(
        { requestedAreaCodePrefix: areaCodePrefix, region: rented.region },
        'Robocall number rental: CallHub had no inventory for the requested area code, rented a national number instead',
      )
    }

    if (!campaign.isPro) {
      await this.campaigns.patchCampaignDetails(campaign.id, {
        robocallCallbackNumber: rented.phone_number,
      })
    }

    return { phoneNumber: rented.phone_number, region: rented.region }
  }

  // Vaults the candidate's card for the later off-session robocall charge:
  // ensures a Stripe customer for the user, then returns a SetupIntent client
  // secret the pay-step mounts a Payment Element against. No charge here — the
  // hold and the charge land in later slices.
  @Post('robocall/save-card-intent')
  @ResponseSchema(RobocallSaveCardIntentResponseSchema)
  async saveCardIntent(
    @ReqUser() user: User,
    @ReqOrganization() organization: Organization,
  ): Promise<RobocallSaveCardIntentResponse> {
    await this.contacts.assertProAccess(organization)
    const customerId = await this.stripe.ensureCustomer(user)
    const { clientSecret } = await this.stripe.createSetupIntent(customerId)
    return { clientSecret, customerId }
  }

  // Not Pro-gated, mirroring the sms script draft: a
  // free candidate builds the whole robocall before upgrading, and this route
  // only calls an LLM — it reads no voter data. Only the paid
  // create/authorize/send routes still require Pro.
  @Post('robocall/draft')
  @ResponseSchema(RobocallScriptDraftResponseSchema)
  async draft(
    @ReqUser() user: User,
    @ReqCampaign() campaign: CampaignWith<'user'>,
    @Body(new ZodValidationPipe(RobocallScriptDraftRequestSchema))
    input: RobocallScriptDraftRequest,
  ): Promise<RobocallScriptDraftResponse> {
    return {
      draft: await this.generationService.generateDraft(
        input,
        ownerCandidateName(campaign),
        await this.resolveOffice(campaign),
        String(user.id),
        await this.composeContext.buildCampaignContext(campaign),
        campaign.details?.electionDate,
      ),
    }
  }

  // Persists the robocall as a pending_payment draft BEFORE payment
  // (draft-first, mirrors p2p): the returned outreachId is the anchor the
  // hold/settlement slices act on. The audioKey is client-held, so confirm it
  // belongs to THIS campaign first. The billable count and amount are derived
  // server-side from voterFileFilterId — never trusting a client count — and
  // returned so the pay step shows the estimate it will authorize.
  @Post('robocall')
  @ResponseSchema(RobocallDraftCreateResponseSchema)
  async createDraft(
    @ReqCampaign() campaign: Campaign,
    @ReqOrganization() organization: Organization,
    @Body(new ZodValidationPipe(RobocallDraftCreateRequestSchema))
    input: RobocallDraftCreateRequest,
  ): Promise<RobocallDraftCreateResponse> {
    await this.contacts.assertProAccess(organization)

    if (!input.audioKey.startsWith(`robocall/${campaign.id}/`)) {
      throw new BadRequestException('Audio does not belong to this campaign')
    }

    const draft = await this.robocallService.createDraft(
      campaign,
      organization,
      input,
    )
    return this.applyFreeOfferCode(campaign, organization, input, draft)
  }

  // The free robocall offer applies its own code: a draft on the campaign's
  // offer list gets the code the pay step would otherwise ask for, so the
  // candidate sees "No card needed" without typing anything. Best-effort: a
  // failure leaves an ordinary priced draft, and re-entering the pay step
  // (which posts again and gets this draft back) retries it.
  private async applyFreeOfferCode(
    campaign: Campaign,
    organization: Organization,
    input: RobocallDraftCreateRequest,
    draft: RobocallDraftCreateResponse,
  ): Promise<RobocallDraftCreateResponse> {
    if (draft.promoCode) return draft
    try {
      const code = await this.freeOffer.codeForDraft({
        organization,
        campaign,
        outreachId: draft.outreachId,
        voterFileFilterId: input.voterFileFilterId,
      })
      if (!code) return draft
      const promo = await this.promos.apply(
        campaign,
        organization,
        draft.outreachId,
        code,
      )
      return { ...draft, ...promo }
    } catch (err) {
      this.logger.error(
        { err, campaignId: campaign.id, outreachId: draft.outreachId },
        'robocall free offer: could not apply the offer code to the draft',
      )
      return draft
    }
  }

  // Places the pay-time authorization hold (RESERVES REAL MONEY): a
  // manual-capture Stripe hold on the vaulted card for the server-re-derived
  // estimate of this scheduled draft. Pro-gated and campaign-scoped like the
  // siblings. The draft is loaded scoped to the paying campaign inside the
  // service; the hold, its idempotency, the ceiling, and the capture-window fit
  // are enforced there.
  @Post('robocall/:outreachId/authorize')
  @ResponseSchema(RobocallAuthorizeResponseSchema)
  async authorize(
    @ReqUser() user: User,
    @ReqCampaign() campaign: Campaign,
    @ReqOrganization() organization: Organization,
    @Param('outreachId', ParseIntPipe) outreachId: number,
    @Body(new ZodValidationPipe(RobocallAuthorizeRequestSchema))
    input: RobocallAuthorizeRequest,
  ): Promise<RobocallAuthorizeResponse> {
    await this.contacts.assertProAccess(organization)

    return this.holdService.authorizeHold(
      user,
      campaign,
      organization,
      outreachId,
      input.paymentMethodId,
    )
  }

  // The candidate left checkout unpaid: the robocall goes back to their
  // saved drafts. Campaign-scoped like the siblings.
  @Post('robocall/:outreachId/return-to-draft')
  @ResponseSchema(RobocallReturnToDraftResponseSchema)
  async returnToDraftAtCheckout(
    @ReqCampaign() campaign: Campaign,
    @Param('outreachId', ParseIntPipe) outreachId: number,
  ): Promise<RobocallReturnToDraftResponse> {
    return {
      returned: await this.returnToDraft.returnToDraft(campaign.id, outreachId),
    }
  }

  // Remembers a reward promotion code on the pending draft and returns the
  // server-priced discount. Nothing is consumed here: the hold service spends
  // the code when money commits, so a candidate who applies a code and leaves
  // keeps it. Pro-gated and campaign-scoped like the siblings.
  @Post('robocall/:outreachId/promo')
  @ResponseSchema(RobocallPromoStateResponseSchema)
  async applyPromo(
    @ReqCampaign() campaign: Campaign,
    @ReqOrganization() organization: Organization,
    @Param('outreachId', ParseIntPipe) outreachId: number,
    @Body(new ZodValidationPipe(RobocallPromoApplyRequestSchema))
    input: RobocallPromoApplyRequest,
  ): Promise<RobocallPromoStateResponse> {
    await this.contacts.assertProAccess(organization)
    return this.promos.apply(campaign, organization, outreachId, input.code)
  }

  @Delete('robocall/:outreachId/promo')
  @ResponseSchema(RobocallPromoStateResponseSchema)
  async removePromo(
    @ReqCampaign() campaign: Campaign,
    @ReqOrganization() organization: Organization,
    @Param('outreachId', ParseIntPipe) outreachId: number,
  ): Promise<RobocallPromoStateResponse> {
    await this.contacts.assertProAccess(organization)
    return this.promos.remove(campaign, outreachId)
  }

  // Fail-closed compliance gate for the recorded audio: transcribe and verify
  // the candidate self-ID, organization, and callback number are spoken. The
  // audio key is client-held, so confirm it belongs to THIS campaign first, so
  // a caller can't check another campaign's recording.
  @Post('robocall/compliance')
  @ResponseSchema(RobocallComplianceVerdictSchema)
  async checkCompliance(
    @ReqUser() user: User,
    @ReqCampaign() campaign: CampaignWith<'user'>,
    @Body(new ZodValidationPipe(RobocallComplianceRequestSchema))
    input: RobocallComplianceRequest,
  ): Promise<RobocallComplianceVerdict> {
    // Not Pro-gated: a free candidate can build a
    // robocall draft, including checking the recording, before upgrading.
    // Only the paid create/authorize/send routes still require Pro.
    if (!input.audioKey.startsWith(`robocall/${campaign.id}/`)) {
      throw new BadRequestException('Audio does not belong to this campaign')
    }

    const name = ownerCandidateName(campaign)
    // Without a name the self-ID check can never pass and the audio can't say
    // it either — fail fast with a fixable error, not a misleading verdict the
    // user is stuck behind.
    if (!name) {
      throw new BadRequestException(
        "Add the candidate's name to the campaign profile before recording" +
          ' a robocall.',
      )
    }
    const office = await this.resolveOffice(campaign)
    const organizationName = office ? `${name} for ${office}` : name

    // Pin the audio's ETag ACROSS the check so the verdict binds to the exact
    // bytes that were transcribed, not the key's state afterward. The check
    // (Transcribe ingest + poll) can run for minutes, and the presigned POST is
    // still valid — a candidate could re-upload non-compliant bytes mid-check,
    // leaving Transcribe's transcript from the good bytes but the object holding
    // the bad ones. Reading the ETag before AND after and requiring equality
    // fails that closed: an unequal (or missing) ETag records a null bind, which
    // the create gate rejects. The dominant window (the poll) is inside here.
    const beforeEtag = (
      await this.s3.headObject(this.audioBucket, input.audioKey)
    )?.etag

    const verdict = await this.compliance.checkRecording({
      audioKey: input.audioKey,
      contentType: input.contentType,
      candidateName: name,
      organizationName,
      userId: String(user.id),
    })

    const afterEtag = (
      await this.s3.headObject(this.audioBucket, input.audioKey)
    )?.etag
    const boundEtag = beforeEtag && beforeEtag === afterEtag ? beforeEtag : null

    // Persist the verdict keyed by audioKey so createDraft can enforce a passing
    // compliance pass server-side (a backstop under the client UI gate). A
    // re-check upserts, so the latest verdict is the one the create gate reads.
    // boundEtag is the ETag of the judged bytes (null if they moved mid-check),
    // so the create gate can bind the draft to exactly what passed.
    await this.complianceResults.recordVerdict(
      input.audioKey,
      verdict,
      boundEtag,
    )

    return verdict
  }
}
