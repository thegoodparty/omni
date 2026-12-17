import { randomUUID } from 'crypto'
import { AnalyticsService } from '@/analytics/analytics.service'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { FeaturesService } from '@/features/services/features.service'
import { PaymentEventsService } from '@/payments/services/paymentEventsService'
import { PurchaseType } from '@/payments/purchase.types'
import { useTestService } from '@/test-service'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { StripeService } from '@/vendors/stripe/services/stripe.service'
import { PLAN_PRICING } from '@goodparty_org/contracts'
import { addDays, format, subDays } from 'date-fns'
import Stripe from 'stripe'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CampaignPlanLevel,
  CampaignPlanPurchaseKind,
  CampaignPlanPurchaseStatus,
  OrganizationRole,
  PlanPricingModel,
  Prisma,
} from '@/generated/prisma'
import { EVENTS } from '@/vendors/segment/segment.types'
import { firstOrThrow } from '@/shared/test-utils/arrays.util'
import { WIN_PLAN_SALES_TAX_FLAG } from '@/shared/util/planSalesTax.util'

const service = useTestService()

const CREATE_ROUTE = '/v1/payments/purchase/create-checkout-session'
const COMPLETE_ROUTE = '/v1/payments/purchase/complete-checkout-session'
const TEAM_UPGRADE_CENTS = PLAN_PRICING.teamCents - PLAN_PRICING.proCents

let seq = 0
const seedCampaign = async (
  overrides: Partial<Prisma.CampaignUncheckedCreateInput> = {},
  ownerId = service.user.id,
) => {
  seq += 1
  const slug = `plan-purchase-${seq}`
  await service.prisma.organization.create({ data: { slug, ownerId } })
  return service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: slug,
      userId: ownerId,
      details: {
        electionDate: format(addDays(new Date(), 30), 'yyyy-MM-dd'),
      },
      ...overrides,
    },
  })
}

const readCampaign = (id: number) =>
  service.prisma.campaign.findUniqueOrThrow({ where: { id } })

const readPurchases = (campaignId: number) =>
  service.prisma.campaignPlanPurchase.findMany({ where: { campaignId } })

const setPlansFlag = (on: boolean) =>
  vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockResolvedValue(on)

const createCheckout = (organizationSlug: string, plan: CampaignPlanLevel) =>
  service.client.post(
    CREATE_ROUTE,
    { type: PurchaseType.PLAN, metadata: { plan } },
    { headers: { 'x-organization-slug': organizationSlug } },
  )

const stripe = () => service.app.get(StripeService)

const spyOnSessionCreate = () =>
  vi.spyOn(stripe(), 'createCustomCheckoutSession').mockResolvedValue({
    id: 'cs_created',
    clientSecret: 'secret_created',
    amount: 0,
  })

type PaidSession = {
  sessionId: string
  campaignId: number
  plan: CampaignPlanLevel
  subtotalCents: number
  taxCents?: number
  paymentIntentId?: string
  customerId?: string
}

// Stripe is mocked at the StripeService boundary only: the session the
// complete route reads, the PaymentIntent marker it checks and stamps, and
// the expanded session the plan handler reads for its PaymentIntent and card.
const stubPaidSessions = (sessions: PaidSession[]) => {
  const bySessionId = new Map(sessions.map((s) => [s.sessionId, s]))
  const find = (sessionId: string) => {
    const session = bySessionId.get(sessionId)
    if (!session) throw new Error(`unexpected session ${sessionId}`)
    return session
  }
  vi.spyOn(stripe(), 'retrieveCheckoutSession').mockImplementation(
    async (sessionId) => {
      const s = find(sessionId)
      return {
        id: s.sessionId,
        status: 'complete',
        payment_status: 'paid',
        payment_intent: s.paymentIntentId ?? null,
        metadata: {
          purchaseType: PurchaseType.PLAN,
          campaignId: String(s.campaignId),
          plan: s.plan,
          userId: String(service.user.id),
        },
      } as unknown as Stripe.Checkout.Session
    },
  )
  vi.spyOn(stripe(), 'retrieveCheckoutSessionWithCharge').mockImplementation(
    async (sessionId) => {
      const s = find(sessionId)
      return {
        id: s.sessionId,
        amount_subtotal: s.subtotalCents,
        amount_total: s.subtotalCents + (s.taxCents ?? 0),
        total_details: { amount_tax: s.taxCents ?? 0 },
        customer: s.customerId ?? null,
        payment_intent: s.paymentIntentId
          ? {
              id: s.paymentIntentId,
              latest_charge: { payment_method_details: { type: 'card' } },
            }
          : null,
      } as unknown as Awaited<
        ReturnType<StripeService['retrieveCheckoutSessionWithCharge']>
      >
    },
  )
  // No marker, ever: models the webhook and the client both passing the
  // marker check before either stamps it, so the handler's own guard is what
  // is under test.
  vi.spyOn(stripe(), 'retrievePaymentIntent').mockResolvedValue({
    metadata: {},
  } as unknown as Stripe.Response<Stripe.PaymentIntent>)
  vi.spyOn(stripe(), 'updatePaymentIntentMetadata').mockResolvedValue(
    {} as unknown as Stripe.Response<Stripe.PaymentIntent>,
  )
  return {
    refund: vi.spyOn(stripe(), 'refundPaymentIntent').mockResolvedValue({
      id: 're_test',
    } as unknown as Stripe.Response<Stripe.Refund>),
  }
}

const complete = (checkoutSessionId: string) =>
  service.client.post(COMPLETE_ROUTE, { checkoutSessionId })

beforeEach(() => {
  setPlansFlag(true)
  vi.spyOn(
    service.app.get(CrmCampaignsService),
    'trackCampaign',
  ).mockResolvedValue(undefined)
  vi.spyOn(service.app.get(SlackService), 'message').mockResolvedValue(
    undefined,
  )
  vi.spyOn(service.app.get(AnalyticsService), 'track').mockImplementation(
    async () => undefined as never,
  )
  vi.spyOn(service.app.get(AnalyticsService), 'identify').mockResolvedValue(
    undefined,
  )
})

describe('PLAN checkout creation', () => {
  it('prices Pro from Free at the list price', async () => {
    const campaign = await seedCampaign()
    const create = spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.pro,
    )

    expect(res.status).toBe(201)
    expect(create).toHaveBeenCalledOnce()
    expect(firstOrThrow(create.mock.calls)[1]).toMatchObject({
      purchaseType: PurchaseType.PLAN,
      amount: PLAN_PRICING.proCents,
      productName: 'Pro plan',
      metadata: { campaignId: campaign.id, plan: CampaignPlanLevel.pro },
      collectSalesTax: true,
    })
    expect(res.data.collectsSalesTax).toBe(true)
  })

  it('collects no sales tax with the sales tax flag off', async () => {
    const campaign = await seedCampaign()
    vi.spyOn(
      service.app.get(FeaturesService),
      'isFeatureEnabled',
    ).mockImplementation(
      async ({ feature }) => feature !== WIN_PLAN_SALES_TAX_FLAG,
    )
    const create = spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.pro,
    )

    expect(res.status).toBe(201)
    expect(firstOrThrow(create.mock.calls)[1].collectSalesTax).toBe(false)
    expect(res.data.collectsSalesTax).toBe(false)
  })

  it('prices Team from Pro at the difference', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
    })
    const create = spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.team,
    )

    expect(res.status).toBe(201)
    expect(firstOrThrow(create.mock.calls)[1].amount).toBe(TEAM_UPGRADE_CENTS)
  })

  it('prices Team from Free at the list price', async () => {
    const campaign = await seedCampaign()
    const create = spyOnSessionCreate()

    await createCheckout(campaign.organizationSlug, CampaignPlanLevel.team)

    expect(firstOrThrow(create.mock.calls)[1].amount).toBe(
      PLAN_PRICING.teamCents,
    )
  })

  it('refuses a manager who is not the owner', async () => {
    const owner = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'plan-owner@goodparty.org',
      },
    })
    const campaign = await seedCampaign({}, owner.id)
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: campaign.organizationSlug,
        userId: service.user.id,
        role: OrganizationRole.campaignAdmin,
      },
    })
    const create = spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.pro,
    )

    expect(res.status).toBe(403)
    expect(res.data.errorCode).toBe('NOT_CAMPAIGN_OWNER')
    expect(create).not.toHaveBeenCalled()
  })

  it('refuses a campaign past its election', async () => {
    const campaign = await seedCampaign({
      details: { electionDate: format(subDays(new Date(), 1), 'yyyy-MM-dd') },
    })
    const create = spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.pro,
    )

    expect(res.status).toBe(400)
    expect(res.data.errorCode).toBe('NO_ACTIVE_CAMPAIGN')
    expect(create).not.toHaveBeenCalled()
  })

  it('refuses a grandfathered subscriber', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.subscription,
    })
    const create = spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.team,
    )

    expect(res.status).toBe(409)
    expect(res.data.errorCode).toBe('SUBSCRIPTION_PLAN')
    expect(create).not.toHaveBeenCalled()
  })

  it('refuses a legacy subscriber whose plan columns were never stamped', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      details: {
        subscriptionId: 'sub_legacy',
        electionDate: format(addDays(new Date(), 30), 'yyyy-MM-dd'),
      },
    })
    expect(campaign).toMatchObject({
      plan: CampaignPlanLevel.free,
      planPricingModel: null,
    })
    const create = spyOnSessionCreate()

    for (const plan of [CampaignPlanLevel.pro, CampaignPlanLevel.team]) {
      const res = await createCheckout(campaign.organizationSlug, plan)
      expect(res.status).toBe(409)
      expect(res.data.errorCode).toBe('SUBSCRIPTION_PLAN')
    }
    expect(create).not.toHaveBeenCalled()
  })

  it('lets a campaign whose subscription ended buy a plan', async () => {
    const campaign = await seedCampaign({
      isPro: false,
      plan: CampaignPlanLevel.free,
      planPricingModel: PlanPricingModel.subscription,
      planEndedAt: new Date(),
    })
    spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.pro,
    )

    expect(res.status).toBe(201)
  })

  it('still lets a one-time Pro holder with a stray subscription upgrade to Team', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
      details: {
        subscriptionId: 'sub_stray',
        electionDate: format(addDays(new Date(), 30), 'yyyy-MM-dd'),
      },
    })
    spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.team,
    )

    expect(res.status).toBe(201)
  })

  it('refuses Pro for a campaign already on Pro', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
    })
    const create = spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.pro,
    )

    expect(res.status).toBe(409)
    expect(res.data.errorCode).toBe('ALREADY_ON_PLAN')
    expect(create).not.toHaveBeenCalled()
  })

  it('refuses every plan checkout with the flag off', async () => {
    setPlansFlag(false)
    const campaign = await seedCampaign()
    const create = spyOnSessionCreate()

    const res = await createCheckout(
      campaign.organizationSlug,
      CampaignPlanLevel.pro,
    )

    expect(res.status).toBe(403)
    expect(res.data.errorCode).toBe('PLANS_NOT_AVAILABLE')
    expect(create).not.toHaveBeenCalled()
  })
})

describe('PLAN checkout completion', () => {
  it('stores the Stripe customer a first-time buyer got, so the billing portal opens', async () => {
    const campaign = await seedCampaign()
    stubPaidSessions([
      {
        sessionId: 'cs_customer',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_customer',
        customerId: 'cus_new_buyer',
      },
    ])
    const portal = vi.spyOn(stripe(), 'createPortalSession').mockResolvedValue({
      url: 'https://stripe.test/portal',
    } as unknown as Awaited<ReturnType<StripeService['createPortalSession']>>)

    const res = await complete('cs_customer')
    expect(res.status).toBe(201)

    const user = await service.prisma.user.findUniqueOrThrow({
      where: { id: service.user.id },
    })
    expect(user.metaData?.customerId).toBe('cus_new_buyer')

    const portalRes = await service.client.post(
      '/v1/payments/purchase/portal-session',
      {},
    )
    expect(portalRes.status).toBe(201)
    expect(portalRes.data.redirectUrl).toBe('https://stripe.test/portal')
    expect(portal).toHaveBeenCalledWith('cus_new_buyer')
  })

  it('records the sales tax Stripe added apart from the plan price', async () => {
    const campaign = await seedCampaign()
    stubPaidSessions([
      {
        sessionId: 'cs_taxed',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        taxCents: 2691,
        paymentIntentId: 'pi_taxed',
      },
    ])

    const res = await complete('cs_taxed')

    expect(res.status).toBe(201)
    const purchases = await readPurchases(campaign.id)
    expect(purchases).toHaveLength(1)
    expect(purchases[0]).toMatchObject({
      kind: CampaignPlanPurchaseKind.plan,
      amountCents: PLAN_PRICING.proCents + 2691,
      taxCents: 2691,
    })
  })

  it('fulfils Pro from Free: plan, isPro, credit and one paid row', async () => {
    const campaign = await seedCampaign()
    stubPaidSessions([
      {
        sessionId: 'cs_pro',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_pro',
      },
    ])
    const onBecamePro = vi.spyOn(
      service.app.get(PaymentEventsService),
      'onBecamePro',
    )

    const res = await complete('cs_pro')

    expect(res.status).toBe(201)
    const updated = await readCampaign(campaign.id)
    expect(updated).toMatchObject({
      plan: CampaignPlanLevel.pro,
      isPro: true,
      planPricingModel: PlanPricingModel.one_time,
      outreachCreditCents: PLAN_PRICING.includedCreditCents,
      planEndedAt: null,
    })
    expect(updated.planPaidAt).toBeInstanceOf(Date)
    const purchases = await readPurchases(campaign.id)
    expect(purchases).toHaveLength(1)
    expect(purchases[0]).toMatchObject({
      status: CampaignPlanPurchaseStatus.paid,
      kind: CampaignPlanPurchaseKind.plan,
      plan: CampaignPlanLevel.pro,
      amountCents: PLAN_PRICING.proCents,
      creditGrantedCents: PLAN_PRICING.includedCreditCents,
      stripePaymentIntentId: 'pi_pro',
      paymentMethodType: 'card',
      buyerUserId: service.user.id,
    })
    expect(onBecamePro).toHaveBeenCalledOnce()
    expect(firstOrThrow(onBecamePro.mock.calls)[0].id).toBe(campaign.id)
    expect(service.app.get(AnalyticsService).track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Account.ProUpgradeComplete,
      {
        plan: CampaignPlanLevel.pro,
        pricingModel: 'oneTime',
        paymentMethod: 'card',
        upgradeFrom: CampaignPlanLevel.free,
      },
    )
    expect(service.app.get(AnalyticsService).identify).toHaveBeenCalledWith(
      service.user.id,
      { plan: CampaignPlanLevel.pro },
    )
  })

  // The production sequence behind this fix (user 354584, campaign 333388): a
  // $10/month subscription cancelled and refunded by support, then the one-time
  // Pro plan. `customer.subscription.updated` had booked the old period end into
  // `details.subscriptionCancelAt`, and the deleted event only cleared
  // `subscriptionId` — so a paying one-time customer's account page said "Your
  // subscription will end on January 3, 2027".
  it('clears the leftover state of a cancelled subscription when a plan is bought', async () => {
    const campaign = await seedCampaign({
      isPro: false,
      plan: CampaignPlanLevel.free,
      planPricingModel: null,
      planEndedAt: new Date(),
      details: {
        electionDate: format(addDays(new Date(), 30), 'yyyy-MM-dd'),
        subscriptionId: null,
        subscriptionCancelAt: 1798989400,
        subscriptionCanceledAt: 1796420508861,
      },
    })
    stubPaidSessions([
      {
        sessionId: 'cs_after_cancel',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_after_cancel',
      },
    ])

    const res = await complete('cs_after_cancel')

    expect(res.status).toBe(201)
    const updated = await readCampaign(campaign.id)
    expect(updated.planPricingModel).toBe(PlanPricingModel.one_time)
    expect(updated.details.subscriptionCancelAt).toBeNull()
    // Still the "was ever Pro" marker for the win-to-Serve handoff.
    expect(updated.details.subscriptionCanceledAt).toBe(1796420508861)
  })

  // `details.subscriptionId` is the only link from a live Stripe subscription
  // back to a campaign, and this service lets a one-time holder carry a stray
  // live one through a Team upgrade. Clearing it here would leave Stripe
  // billing an account no webhook can find or cancel (ENG-11454).
  it('keeps a subscription pointer a one-time holder already carried into a Team upgrade', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
      details: {
        electionDate: format(addDays(new Date(), 30), 'yyyy-MM-dd'),
        subscriptionId: 'sub_stray_live',
        subscriptionCancelAt: 1798989400,
      },
    })
    stubPaidSessions([
      {
        sessionId: 'cs_stray_team',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.team,
        subtotalCents: TEAM_UPGRADE_CENTS,
        paymentIntentId: 'pi_stray_team',
      },
    ])

    const res = await complete('cs_stray_team')

    expect(res.status).toBe(201)
    const updated = await readCampaign(campaign.id)
    expect(updated.plan).toBe(CampaignPlanLevel.team)
    expect(updated.details.subscriptionId).toBe('sub_stray_live')
    expect(updated.details.subscriptionCancelAt).toBeNull()
  })

  // The expired case: `holdsOneTimePlan` is false once `planEndedAt` is set, so a
  // purchase after a plan runs out would read as a first purchase. The pointer
  // still has to survive — the subscription it names may still be billing.
  it('keeps a subscription pointer beside an expired one-time plan', async () => {
    const campaign = await seedCampaign({
      isPro: false,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
      planEndedAt: subDays(new Date(), 1),
      details: {
        electionDate: format(addDays(new Date(), 30), 'yyyy-MM-dd'),
        subscriptionId: 'sub_beside_expired',
        subscriptionCancelAt: 1798989400,
      },
    })
    stubPaidSessions([
      {
        sessionId: 'cs_after_expiry',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_after_expiry',
      },
    ])

    const res = await complete('cs_after_expiry')

    expect(res.status).toBe(201)
    const updated = await readCampaign(campaign.id)
    expect(updated.details.subscriptionCancelAt).toBeNull()
    expect(updated.details.subscriptionId).toBe('sub_beside_expired')
  })

  it('fulfils Team from Pro as an upgrade that grants no credit', async () => {
    const paidAt = new Date('2026-10-01T00:00:00Z')
    const campaign = await seedCampaign({
      isPro: true,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
      planPaidAt: paidAt,
      outreachCreditCents: 4200,
    })
    stubPaidSessions([
      {
        sessionId: 'cs_upgrade',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.team,
        subtotalCents: TEAM_UPGRADE_CENTS,
        paymentIntentId: 'pi_upgrade',
      },
    ])
    const onBecamePro = vi.spyOn(
      service.app.get(PaymentEventsService),
      'onBecamePro',
    )

    const res = await complete('cs_upgrade')

    expect(res.status).toBe(201)
    const updated = await readCampaign(campaign.id)
    expect(updated).toMatchObject({
      plan: CampaignPlanLevel.team,
      isPro: true,
      outreachCreditCents: 4200,
      planPaidAt: paidAt,
    })
    const purchases = await readPurchases(campaign.id)
    expect(purchases).toHaveLength(1)
    expect(purchases[0]).toMatchObject({
      kind: CampaignPlanPurchaseKind.team_upgrade,
      plan: CampaignPlanLevel.team,
      amountCents: TEAM_UPGRADE_CENTS,
      creditGrantedCents: 0,
    })
    expect(onBecamePro).not.toHaveBeenCalled()
  })

  it('fulfils Team from Free with the included credit', async () => {
    const campaign = await seedCampaign()
    stubPaidSessions([
      {
        sessionId: 'cs_team',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.team,
        subtotalCents: PLAN_PRICING.teamCents,
        paymentIntentId: 'pi_team',
      },
    ])

    const res = await complete('cs_team')

    expect(res.status).toBe(201)
    expect(await readCampaign(campaign.id)).toMatchObject({
      plan: CampaignPlanLevel.team,
      isPro: true,
      outreachCreditCents: PLAN_PRICING.includedCreditCents,
    })
    expect((await readPurchases(campaign.id))[0]).toMatchObject({
      kind: CampaignPlanPurchaseKind.plan,
      amountCents: PLAN_PRICING.teamCents,
    })
  })

  it('fulfils a session completed twice once, even concurrently', async () => {
    const campaign = await seedCampaign()
    stubPaidSessions([
      {
        sessionId: 'cs_twice',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_twice',
      },
    ])
    const onBecamePro = vi.spyOn(
      service.app.get(PaymentEventsService),
      'onBecamePro',
    )

    const results = await Promise.all([
      complete('cs_twice'),
      complete('cs_twice'),
    ])
    const third = await complete('cs_twice')

    expect(results.map((r) => r.status)).toEqual([201, 201])
    expect(third.status).toBe(201)
    expect(await readPurchases(campaign.id)).toHaveLength(1)
    expect((await readCampaign(campaign.id)).outreachCreditCents).toBe(
      PLAN_PRICING.includedCreditCents,
    )
    expect(onBecamePro).toHaveBeenCalledOnce()
  })

  it('flips Pro on redelivery when the paid row committed first', async () => {
    const campaign = await seedCampaign({
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
      outreachCreditCents: PLAN_PRICING.includedCreditCents,
    })
    await service.prisma.campaignPlanPurchase.create({
      data: {
        campaignId: campaign.id,
        buyerUserId: service.user.id,
        kind: CampaignPlanPurchaseKind.plan,
        plan: CampaignPlanLevel.pro,
        amountCents: PLAN_PRICING.proCents,
        creditGrantedCents: PLAN_PRICING.includedCreditCents,
        stripeCheckoutSessionId: 'cs_heal',
        stripePaymentIntentId: 'pi_heal',
      },
    })
    stubPaidSessions([
      {
        sessionId: 'cs_heal',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_heal',
      },
    ])
    const onBecamePro = vi.spyOn(
      service.app.get(PaymentEventsService),
      'onBecamePro',
    )

    const response = await complete('cs_heal')

    expect(response.status).toBe(201)
    const healed = await readCampaign(campaign.id)
    expect(healed.isPro).toBe(true)
    expect(healed.outreachCreditCents).toBe(PLAN_PRICING.includedCreditCents)
    expect(await readPurchases(campaign.id)).toHaveLength(1)
    expect(onBecamePro).toHaveBeenCalledOnce()
  })

  it('fulfils a promo-covered session with no PaymentIntent once', async () => {
    const campaign = await seedCampaign()
    stubPaidSessions([
      {
        sessionId: 'cs_free',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
      },
    ])

    await complete('cs_free')
    await complete('cs_free')

    const purchases = await readPurchases(campaign.id)
    expect(purchases).toHaveLength(1)
    expect(firstOrThrow(purchases).stripePaymentIntentId).toBeNull()
    expect((await readCampaign(campaign.id)).outreachCreditCents).toBe(
      PLAN_PRICING.includedCreditCents,
    )
  })

  it('refunds a second paid Pro session and returns 409', async () => {
    const campaign = await seedCampaign()
    const { refund } = stubPaidSessions([
      {
        sessionId: 'cs_tab_one',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_tab_one',
      },
      {
        sessionId: 'cs_tab_two',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_tab_two',
      },
    ])

    const first = await complete('cs_tab_one')
    const second = await complete('cs_tab_two')

    expect(first.status).toBe(201)
    expect(second.status).toBe(409)
    expect(refund).toHaveBeenCalledExactlyOnceWith(
      'pi_tab_two',
      'plan-dup-refund-cs_tab_two',
    )
    expect((await readCampaign(campaign.id)).outreachCreditCents).toBe(
      PLAN_PRICING.includedCreditCents,
    )
    const refunded =
      await service.prisma.campaignPlanPurchase.findUniqueOrThrow({
        where: { stripeCheckoutSessionId: 'cs_tab_two' },
      })
    expect(refunded).toMatchObject({
      status: CampaignPlanPurchaseStatus.refunded,
      creditGrantedCents: 0,
    })
    expect(refunded.refundedAt).toBeInstanceOf(Date)

    // A redelivery of the refunded session neither refunds again nor fulfils.
    const redelivery = await complete('cs_tab_two')
    expect(redelivery.status).toBe(201)
    expect(refund).toHaveBeenCalledOnce()
    expect(await readPurchases(campaign.id)).toHaveLength(2)
  })

  it('refunds a plan session paid on a legacy subscriber and leaves the plan alone', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      outreachCreditCents: 0,
      details: { subscriptionId: 'sub_legacy' },
    })
    const { refund } = stubPaidSessions([
      {
        sessionId: 'cs_on_subscriber',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_on_subscriber',
      },
    ])

    const res = await complete('cs_on_subscriber')

    expect(res.status).toBe(409)
    expect(refund).toHaveBeenCalledExactlyOnceWith(
      'pi_on_subscriber',
      'plan-dup-refund-cs_on_subscriber',
    )
    expect(await readCampaign(campaign.id)).toMatchObject({
      isPro: true,
      plan: CampaignPlanLevel.free,
      planPricingModel: null,
      planPaidAt: null,
      outreachCreditCents: 0,
    })
    expect(await readPurchases(campaign.id)).toMatchObject([
      { status: CampaignPlanPurchaseStatus.refunded, creditGrantedCents: 0 },
    ])
  })

  it('refunds an upgrade whose Pro was refunded before it was paid', async () => {
    const campaign = await seedCampaign()
    const { refund } = stubPaidSessions([
      {
        sessionId: 'cs_stale_upgrade',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.team,
        subtotalCents: TEAM_UPGRADE_CENTS,
        paymentIntentId: 'pi_stale_upgrade',
      },
    ])

    const res = await complete('cs_stale_upgrade')

    expect(res.status).toBe(409)
    expect(refund).toHaveBeenCalledExactlyOnceWith(
      'pi_stale_upgrade',
      'plan-dup-refund-cs_stale_upgrade',
    )
    expect(await readCampaign(campaign.id)).toMatchObject({
      plan: CampaignPlanLevel.free,
      isPro: false,
    })
  })

  it('leaves state unchanged when the duplicate refund fails', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
    })
    const { refund } = stubPaidSessions([
      {
        sessionId: 'cs_refund_fails',
        campaignId: campaign.id,
        plan: CampaignPlanLevel.pro,
        subtotalCents: PLAN_PRICING.proCents,
        paymentIntentId: 'pi_refund_fails',
      },
    ])
    refund.mockRejectedValue(new Error('stripe down'))

    const res = await complete('cs_refund_fails')

    expect(res.status).toBe(502)
    expect(await readPurchases(campaign.id)).toHaveLength(0)
  })
})
