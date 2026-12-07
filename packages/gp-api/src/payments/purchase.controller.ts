import { ReqCampaign } from '@/campaigns/decorators/ReqCampaign.decorator'
import { UseCampaign } from '@/campaigns/decorators/UseCampaign.decorator'
import { CampaignsService } from '@/campaigns/services/campaigns.service'
import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  GoneException,
  NotFoundException,
  Post,
} from '@nestjs/common'
import {
  PlanReceipt,
  PlanReceiptSchema,
  ProReceipt,
  ProReceiptSchema,
} from '@goodparty_org/contracts'
import { CampaignPlanPurchaseService } from '@/campaigns/plans/campaignPlanPurchase.service'
import { FeaturesService } from '@/features/services/features.service'
import { WIN_PER_CAMPAIGN_PRICING_FLAG } from '@/shared/util/winPerCampaignPricingFlag.util'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { Campaign, Organization, Prisma, User } from '../generated/prisma'
import { PinoLogger } from 'nestjs-pino'
import { serializeError } from 'serialize-error'
import { ReqUser } from '../authentication/decorators/ReqUser.decorator'
import { UsersService } from '../users/services/users.service'
import { StripeService } from '../vendors/stripe/services/stripe.service'
import {
  CompleteCheckoutSessionDto,
  CompleteFreePurchaseDto,
  CreateCheckoutSessionDto,
  CreateProCheckoutSessionDto,
} from './purchase.types'
import { PurchaseService } from './services/purchase.service'
import { OwnerOnly } from '@/organizations/decorators/OwnerOnly.decorator'
import { UseOrganization } from '@/organizations/decorators/UseOrganization.decorator'
import { ReqOrganization } from '@/organizations/decorators/ReqOrganization.decorator'

@Controller('payments/purchase')
export class PurchaseController {
  constructor(
    private readonly stripeService: StripeService,
    private readonly usersService: UsersService,
    private readonly purchaseService: PurchaseService,
    private readonly campaignsService: CampaignsService,
    private readonly planPurchase: CampaignPlanPurchaseService,
    private readonly features: FeaturesService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PurchaseController.name)
  }

  @Post('checkout-session')
  async createProCheckoutSession(
    @ReqUser() user: User,
    @Body() dto: CreateProCheckoutSessionDto = {},
  ) {
    // Plans are sold through create-checkout-session; a subscription session
    // opened now would charge a buyer the plan flow no longer fulfils.
    const plansEnabled = await this.features.isFeatureEnabled({
      user: user.id,
      feature: WIN_PER_CAMPAIGN_PRICING_FLAG,
    })
    if (plansEnabled) {
      throw new GoneException({
        message: 'Subscription checkout is closed; buy a plan instead',
        errorCode: 'SUBSCRIPTION_CHECKOUT_CLOSED',
      })
    }

    // The fulfillment webhooks resolve the campaign via findActiveByUserId
    // and skip with a 2xx when nothing qualifies, so a session sold to a user
    // with no active campaign charges them with no Pro and no cancel path
    // (ENG-10657 follow-up). Refuse to sell instead.
    const activeCampaign = await this.campaignsService.findActiveByUserId(
      user.id,
    )
    if (!activeCampaign) {
      throw new BadRequestException({
        message: 'User does not have an active campaign',
        errorCode: 'NO_ACTIVE_CAMPAIGN',
      })
    }

    // A second completed subscription checkout double-bills the user —
    // Stripe allows multiple subscriptions per customer, so this guard is
    // what refuses the sale.
    if (activeCampaign.isPro) {
      throw new ConflictException({
        message: 'Campaign already has an active Pro subscription',
        errorCode: 'ALREADY_PRO',
      })
    }

    // Any still-open previous session stays payable even after this user
    // becomes Pro — expiring it caps each user at one payable Pro checkout
    // at a time.
    const previousCheckoutSessionId = user.metaData?.checkoutSessionId ?? null
    if (previousCheckoutSessionId) {
      const previousSession = await this.stripeService.expireCheckoutSession(
        previousCheckoutSessionId,
      )
      // A completed previous session means a payment already went through
      // and the isPro flip is still in flight (the completion webhook clears
      // the stored id) — selling another checkout here double-subscribes.
      if (previousSession === 'complete') {
        throw new ConflictException({
          message: 'The previous checkout session was already paid',
          errorCode: 'CHECKOUT_ALREADY_COMPLETED',
        })
      }
    }

    if (dto.embedded) {
      const { clientSecret, checkoutSessionId } =
        await this.stripeService.createEmbeddedProSubscriptionCheckoutSession(
          user,
          activeCampaign.id,
          dto.returnUrl,
        )

      await this.storeCheckoutSessionId(
        user.id,
        previousCheckoutSessionId,
        checkoutSessionId,
      )

      return { clientSecret }
    }

    const { redirectUrl, checkoutSessionId } =
      await this.stripeService.createCheckoutSession(user, activeCampaign.id)

    await this.storeCheckoutSessionId(
      user.id,
      previousCheckoutSessionId,
      checkoutSessionId,
    )

    return { redirectUrl }
  }

  // Compare-and-swap so two concurrent creations can't both go payable: the
  // loser sees the winner's id already stored, withdraws its own session,
  // and rejects — leaving exactly one open Pro checkout per user.
  //
  // The re-read and retry in `claimCheckoutSessionId` are what keeps that
  // guard from refusing a request that had no rival at all (ENG-11837).
  private async storeCheckoutSessionId(
    userId: number,
    previousCheckoutSessionId: string | null,
    checkoutSessionId: string,
  ) {
    const claimed = await this.claimCheckoutSessionId(
      userId,
      previousCheckoutSessionId,
      checkoutSessionId,
    )
    if (claimed) return

    // Best-effort cleanup: the conflict verdict stands either way, and a
    // thrown 502 here would invite client retries that mint more orphaned
    // payable sessions.
    try {
      await this.stripeService.expireCheckoutSession(checkoutSessionId)
    } catch (error) {
      this.logger.error(
        { error: serializeError(error), checkoutSessionId },
        'Failed to expire loser checkout session after CAS conflict — ' +
          'session may need manual cleanup',
      )
    }
    throw new ConflictException({
      message: 'Another checkout session is already in progress',
      errorCode: 'CHECKOUT_IN_PROGRESS',
    })
  }

  // One swap, plus a single retry when nothing newer holds the slot.
  //
  // Expiring the previous session (further up) makes Stripe send
  // `checkout.session.expired`, and that webhook clears the stored id from
  // another instance — so this request's own cleanup can clear the slot
  // between the id it read at the start and the swap below. Reading "the id
  // changed" as "a rival checkout exists" refused the sale for that
  // (ENG-11837); only a stored id that is neither empty nor the predecessor
  // this request just expired is a rival, and only then is the swap not
  // retried.
  //
  // An empty slot is one of two things, though, and only the campaign says
  // which: this request's expiry cleanup, or the paid-invoice webhook, which
  // clears the slot right after it flips `isPro`. In the second case a rival
  // won the swap and was paid, so retrying would hand the buyer a second
  // subscription on a campaign that is already Pro. Hence the fresh campaign
  // read before any retry.
  private async claimCheckoutSessionId(
    userId: number,
    previousCheckoutSessionId: string | null,
    checkoutSessionId: string,
  ): Promise<boolean> {
    const swap = (expectedSessionId: string | null) =>
      this.usersService.compareAndSwapCheckoutSessionId(
        userId,
        expectedSessionId,
        checkoutSessionId,
      )

    if (await swap(previousCheckoutSessionId)) return true

    let storedSessionId: string | null
    try {
      storedSessionId = await this.usersService.getCheckoutSessionId(userId)
    } catch (error) {
      // Keep today's conflict verdict: throwing here would answer 5xx and
      // leave the session just created payable with no id tracked, which is
      // the state this guard exists to prevent.
      this.logger.error(
        { error: serializeError(error), userId, checkoutSessionId },
        'Failed to re-read checkout session id after a lost swap',
      )
      return false
    }

    if (
      storedSessionId !== null &&
      storedSessionId !== previousCheckoutSessionId
    ) {
      return false
    }

    // `isPro` is what separates a slot a rival's payment emptied from a slot
    // this request's own cleanup emptied. The paid-invoice handler commits
    // the flip before it clears the id, so a true read here always trails a
    // rival that was charged. Refusing is the caller's false path: it expires
    // the session just created, which is still payable, and answers 409.
    let campaign: Campaign | null
    try {
      campaign = await this.campaignsService.findActiveByUserId(userId)
    } catch (error) {
      // Same fail-closed reason as the id re-read above: a blind retry here
      // can sell the second subscription this guard exists to prevent.
      this.logger.error(
        { error: serializeError(error), userId, checkoutSessionId },
        'Failed to re-read campaign after a lost checkout swap',
      )
      return false
    }
    if (campaign?.isPro) return false

    return swap(storedSessionId)
  }

  // The purchase-only success screen's "Your receipt": the subscription's
  // latest paid invoice, read live from Stripe. The completion webhook is
  // what stores the subscription on the campaign, so until it lands there is
  // nothing to read and the client shows no receipt rather than a made-up
  // one. isPro is checked too: a lapsed subscription keeps its id on the
  // campaign, and a lapsed org's team should not be able to read the
  // owner's card from it. Owner-only: a campaign manager can see the card
  // brand, last 4 and invoice link otherwise, and only the owner buys.
  @Get('pro-receipt')
  @OwnerOnly()
  @UseCampaign()
  @ResponseSchema(ProReceiptSchema)
  async getProReceipt(@ReqCampaign() campaign: Campaign): Promise<ProReceipt> {
    const subscriptionId = campaign.details?.subscriptionId
    if (!campaign.isPro || !subscriptionId) {
      throw new NotFoundException('No Pro subscription on record')
    }
    let receipt: Awaited<ReturnType<StripeService['retrieveLatestPaidInvoice']>>
    try {
      receipt =
        await this.stripeService.retrieveLatestPaidInvoice(subscriptionId)
    } catch (error) {
      this.logger.error(
        { error: serializeError(error), subscriptionId },
        'Pro receipt read failed',
      )
      throw new BadGatewayException('Could not load the receipt from Stripe')
    }
    if (!receipt) {
      throw new NotFoundException('No paid invoice for this subscription')
    }
    const { invoice, charge } = receipt
    const card = charge?.payment_method_details?.card
    const paidAt = invoice.status_transitions?.paid_at ?? invoice.created
    return {
      // DOLLARS, matching the checkout-session endpoint convention.
      amount: invoice.amount_paid / 100,
      cardBrand: card?.brand ?? null,
      cardLast4: card?.last4 ?? null,
      receiptUrl: invoice.invoice_pdf ?? charge?.receipt_url ?? null,
      paidAt: new Date(paidAt * 1000).toISOString(),
    }
  }

  @Get('plan-receipt')
  @OwnerOnly()
  @UseCampaign()
  @ResponseSchema(PlanReceiptSchema)
  async getPlanReceipt(
    @ReqCampaign() campaign: Campaign,
  ): Promise<PlanReceipt> {
    return this.planPurchase.getLatestReceipt(campaign)
  }

  @Post('portal-session')
  async createPortalSession(@ReqUser() user: User) {
    const customerId =
      user.metaData?.customerId ??
      (await this.recoverCustomerIdFromSubscription(user))
    if (!customerId) {
      throw new BadRequestException({
        message: 'User does not have a customerId',
        errorCode: 'BILLING_CUSTOMER_ID_MISSING',
      })
    }
    const { url: redirectUrl } =
      await this.stripeService.createPortalSession(customerId)
    return { redirectUrl }
  }

  // A write-side bug (since fixed) left a handful of Pro users with an active
  // subscription but no customerId in meta_data, so Manage Subscription 400s
  // with BILLING_CUSTOMER_ID_MISSING. Backfill from the campaign's stored
  // subscriptionId on first click instead of failing them.
  private async recoverCustomerIdFromSubscription(
    user: User,
  ): Promise<string | null> {
    // The stranded users' elections have passed, so an active-campaign lookup
    // returns null for exactly them (Manage Subscription stays reachable
    // post-election via ActiveProSubscriptionAlert). Any campaign's
    // subscriptionId resolves the same Stripe customer, so search them all,
    // newest first.
    let campaigns: Campaign[]
    try {
      campaigns = await this.campaignsService.findMany({
        where: { userId: user.id },
        orderBy: { updatedAt: Prisma.SortOrder.desc },
      })
    } catch (error) {
      // Recovery is best-effort end to end: a transient DB error here should
      // surface as the graceful 400, not an unhandled 500.
      this.logger.error(
        { error: serializeError(error), userId: user.id },
        'Failed to load campaigns for customerId recovery',
      )
      return null
    }
    const subscriptionId = campaigns.find(
      (campaign) => campaign.details?.subscriptionId,
    )?.details?.subscriptionId
    if (!subscriptionId) return null

    const customerId = await this.fetchSubscriptionCustomerId(
      user.id,
      subscriptionId,
    )
    if (!customerId) return null

    // Best-effort backfill: the customerId is already in hand, so a failed
    // write must not turn a working portal redirect into a 500.
    try {
      await this.usersService.patchUserMetaData(user.id, { customerId })
    } catch (error) {
      this.logger.error(
        { error: serializeError(error), userId: user.id },
        'Failed to backfill customerId — portal session proceeds without it',
      )
    }
    return customerId
  }

  private async fetchSubscriptionCustomerId(
    userId: number,
    subscriptionId: string,
  ): Promise<string | null> {
    try {
      const { customer } =
        await this.stripeService.retrieveSubscription(subscriptionId)
      return typeof customer === 'string' ? customer : (customer?.id ?? null)
    } catch (error) {
      this.logger.error(
        { error: serializeError(error), userId, subscriptionId },
        'Failed to recover customerId from active subscription',
      )
      return null
    }
  }

  /**
   * Creates a Custom Checkout Session for one-time payments with promo code support.
   * This is the new preferred method for purchases that should support promo codes.
   *
   * Migration reference: https://docs.stripe.com/payments/payment-element/migration-ewcs
   */
  @Post('create-checkout-session')
  @UseCampaign({ continueIfNotFound: true })
  @UseOrganization({ continueIfNotFound: true })
  async createCheckoutSession(
    @ReqUser() user: User,
    @Body() dto: CreateCheckoutSessionDto<unknown>,
    @ReqCampaign() campaign: Campaign | undefined,
    @ReqOrganization() organization: Organization | undefined,
  ) {
    if (!campaign && !organization) {
      throw new BadRequestException({
        message: 'Campaign or organization is required',
        errorCode: 'CAMPAIGN_OR_ORGANIZATION_REQUIRED',
      })
    }

    try {
      const result = await this.purchaseService.createCheckoutSession({
        user,
        dto,
        metadata: {
          campaignId: campaign?.id,
          organizationSlug: organization?.slug,
        },
      })
      return result
    } catch (error) {
      this.logger.error({
        err: serializeError(error),
        user: user.id,
        campaign,
        dto,
        msg: 'Error creating checkout session',
      })
      throw error
    }
  }

  /**
   * Completes a purchase made via Checkout Session.
   * Called after the user completes payment and is redirected back.
   */
  @Post('complete-checkout-session')
  async completeCheckoutSession(@Body() dto: CompleteCheckoutSessionDto) {
    return this.purchaseService.completeCheckoutSession(dto)
  }

  /**
   * Completes a zero-amount (free) purchase by executing post-purchase handlers.
   * Called when the user explicitly confirms a free purchase (e.g., clicks
   * "Schedule text" after the free texts offer covers the entire cost).
   * The campaignId is server-validated via @UseCampaign().
   */
  @Post('complete-free-purchase')
  @UseCampaign()
  async completeFreePurchase(
    @ReqUser() user: User,
    @Body() dto: CompleteFreePurchaseDto,
    @ReqCampaign() campaign?: Campaign,
  ) {
    try {
      return await this.purchaseService.completeFreePurchase({
        dto,
        campaign,
        user,
      })
    } catch (error) {
      this.logger.error({
        err: serializeError(error),
        campaign: campaign?.id,
        dto,
        msg: 'Error completing free purchase',
      })
      throw error
    }
  }
}
