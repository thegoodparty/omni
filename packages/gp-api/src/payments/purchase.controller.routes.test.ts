import { randomUUID } from 'crypto'
import { useTestService } from '@/test-service'
import { StripeService } from '@/vendors/stripe/services/stripe.service'
import { addDays, format, subDays } from 'date-fns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FeaturesService } from '@/features/services/features.service'
import { PLAN_PRICING, PlanReceiptSchema } from '@goodparty_org/contracts'
import {
  CampaignPlanLevel,
  CampaignPlanPurchaseKind,
  PlanPricingModel,
} from '../generated/prisma'
import { OrganizationRole, Prisma, User } from '../generated/prisma'
import { PurchaseService } from './services/purchase.service'
import { PurchaseType } from './purchase.types'
import { UsersService } from '@/users/services/users.service'

const service = useTestService()

const CHECKOUT_SESSION_ROUTE = '/v1/payments/purchase/checkout-session'
const DATE_FORMAT = 'yyyy-MM-dd'

const futureElectionDate = () => format(addDays(new Date(), 30), DATE_FORMAT)
const pastElectionDate = () => format(subDays(new Date(), 30), DATE_FORMAT)

let campaignSeq = 0
const seedCampaign = async (
  overrides: Partial<Prisma.CampaignUncheckedCreateInput> = {},
) => {
  campaignSeq += 1
  const slug = `checkout-guard-${campaignSeq}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: slug,
      userId: service.user.id,
      details: { electionDate: futureElectionDate() },
      ...overrides,
    },
  })
}

const spyOnStripeCheckout = () => {
  const stripe = service.app.get(StripeService)
  return {
    redirect: vi.spyOn(stripe, 'createCheckoutSession'),
    embedded: vi.spyOn(stripe, 'createEmbeddedProSubscriptionCheckoutSession'),
  }
}

const setPlansFlag = (on: boolean) =>
  vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockResolvedValue(on)

describe('POST /v1/payments/purchase/checkout-session', () => {
  beforeEach(() => {
    setPlansFlag(false)
  })

  it('returns 410 without reading the campaign when per-campaign pricing is on', async () => {
    setPlansFlag(true)
    await seedCampaign()
    const stripe = spyOnStripeCheckout()

    const res = await service.client.post(CHECKOUT_SESSION_ROUTE, {})

    expect(res.status).toBe(410)
    expect(res.data.errorCode).toBe('SUBSCRIPTION_CHECKOUT_CLOSED')
    expect(stripe.redirect).not.toHaveBeenCalled()
    expect(stripe.embedded).not.toHaveBeenCalled()
  })

  it('returns 400 NO_ACTIVE_CAMPAIGN when the user has no campaign', async () => {
    const stripe = spyOnStripeCheckout()

    const res = await service.client.post(CHECKOUT_SESSION_ROUTE, {})

    expect(res.status).toBe(400)
    expect(res.data.errorCode).toBe('NO_ACTIVE_CAMPAIGN')
    expect(stripe.redirect).not.toHaveBeenCalled()
    expect(stripe.embedded).not.toHaveBeenCalled()
  })

  it('returns 400 for the embedded variant when the user has no campaign', async () => {
    const stripe = spyOnStripeCheckout()

    const res = await service.client.post(CHECKOUT_SESSION_ROUTE, {
      embedded: true,
      returnUrl: 'https://app.test/dashboard/pro-upgrade',
    })

    expect(res.status).toBe(400)
    expect(res.data.errorCode).toBe('NO_ACTIVE_CAMPAIGN')
    expect(stripe.redirect).not.toHaveBeenCalled()
    expect(stripe.embedded).not.toHaveBeenCalled()
  })

  it('returns 400 when the election date has passed', async () => {
    await seedCampaign({ details: { electionDate: pastElectionDate() } })
    const stripe = spyOnStripeCheckout()

    const res = await service.client.post(CHECKOUT_SESSION_ROUTE, {})

    expect(res.status).toBe(400)
    expect(res.data.errorCode).toBe('NO_ACTIVE_CAMPAIGN')
    expect(stripe.redirect).not.toHaveBeenCalled()
  })

  it('returns 400 when the campaign lost its primary', async () => {
    await seedCampaign({ primaryResult: 'lost' })
    const stripe = spyOnStripeCheckout()

    const res = await service.client.post(CHECKOUT_SESSION_ROUTE, {})

    expect(res.status).toBe(400)
    expect(res.data.errorCode).toBe('NO_ACTIVE_CAMPAIGN')
    expect(stripe.redirect).not.toHaveBeenCalled()
  })

  it('creates the redirect session for an active campaign', async () => {
    await seedCampaign()
    const stripe = spyOnStripeCheckout()
    stripe.redirect.mockResolvedValue({
      redirectUrl: 'https://stripe.test/checkout',
      checkoutSessionId: 'cs_test_active',
    })

    const res = await service.client.post(CHECKOUT_SESSION_ROUTE, {})

    expect(res.status).toBe(201)
    expect(res.data).toEqual({ redirectUrl: 'https://stripe.test/checkout' })
    const user = await service.prisma.user.findUniqueOrThrow({
      where: { id: service.user.id },
    })
    expect(user.metaData).toMatchObject({
      checkoutSessionId: 'cs_test_active',
    })
  })

  it('creates the embedded session for an active campaign', async () => {
    await seedCampaign()
    const stripe = spyOnStripeCheckout()
    stripe.embedded.mockResolvedValue({
      clientSecret: 'cs_test_secret',
      checkoutSessionId: 'cs_test_embedded',
    })

    const res = await service.client.post(CHECKOUT_SESSION_ROUTE, {
      embedded: true,
      returnUrl: 'https://app.test/dashboard/pro-upgrade',
    })

    expect(res.status).toBe(201)
    expect(res.data).toEqual({ clientSecret: 'cs_test_secret' })
    const user = await service.prisma.user.findUniqueOrThrow({
      where: { id: service.user.id },
    })
    expect(user.metaData).toMatchObject({
      checkoutSessionId: 'cs_test_embedded',
    })
  })

  // ENG-10819: subscription billing is personally scoped by construction —
  // it resolves via the caller's own userId/metaData, never the org header.
  // A campaignAdmin membership on someone else's org (now that
  // OrganizationRoleGuard is in the request pipeline) must not change that.
  it('ignores a campaignAdmin membership on another org', async () => {
    const owner = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'checkout-owner-regression@goodparty.org',
      },
    })
    const org = await service.prisma.organization.create({
      data: { slug: 'checkout-owner-regression-org', ownerId: owner.id },
    })
    await service.prisma.campaign.create({
      data: {
        slug: 'checkout-owner-regression-campaign',
        organizationSlug: org.slug,
        userId: owner.id,
        details: { electionDate: futureElectionDate() },
      },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: org.slug,
        userId: service.user.id,
        role: OrganizationRole.campaignAdmin,
      },
    })
    const stripe = spyOnStripeCheckout()

    const res = await service.client.post(
      CHECKOUT_SESSION_ROUTE,
      {},
      { headers: { 'x-organization-slug': org.slug } },
    )

    expect(res.status).toBe(400)
    expect(res.data.errorCode).toBe('NO_ACTIVE_CAMPAIGN')
    expect(stripe.redirect).not.toHaveBeenCalled()
  })

  // A metadata write that read the user before the swap commits after it, as
  // two requests on two replicas can. Its whole-object write must not put
  // back the session id the checkout just replaced: that leaves the new
  // session payable and tracked by nothing.
  it('keeps the new session id when a metadata write read the user before the swap', async () => {
    await seedCampaign()
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { metaData: { checkoutSessionId: 'cs_test_previous' } },
    })
    const stripe = spyOnStripeCheckout()
    stripe.redirect.mockResolvedValue({
      redirectUrl: 'https://stripe.test/checkout',
      checkoutSessionId: 'cs_test_next',
    })
    vi.spyOn(
      service.app.get(StripeService),
      'expireCheckoutSession',
    ).mockResolvedValue('expired')

    const users = service.app.get(UsersService)
    const lockedUpdate = users.optimisticLockingUpdate.bind(users)
    let checkout: Promise<{ status: number }> | undefined
    vi.spyOn(users, 'optimisticLockingUpdate').mockImplementationOnce(
      (params, modification) =>
        lockedUpdate(params, async (existing: User) => {
          const patch = await modification(existing)
          checkout ??= service.client.post(CHECKOUT_SESSION_ROUTE, {})
          await checkout
          return patch
        }),
    )

    const res = await service.client.put('/v1/users/me/metadata', {
      meta: { websiteSunsetModalDismissed: true },
    })

    expect(res.status).toBe(200)
    expect((await checkout)?.status).toBe(201)
    const user = await service.prisma.user.findUniqueOrThrow({
      where: { id: service.user.id },
    })
    expect(user.metaData).toMatchObject({
      checkoutSessionId: 'cs_test_next',
      websiteSunsetModalDismissed: true,
    })
  })
})

// A campaign someone else owns, where the test user holds `role`.
const seedMemberCampaign = async (role: OrganizationRole, slug: string) => {
  const owner = await service.prisma.user.create({
    data: {
      clerkId: `user_${randomUUID()}`,
      email: `${slug}-owner@goodparty.org`,
    },
  })
  const org = await service.prisma.organization.create({
    data: { slug, ownerId: owner.id },
  })
  const campaign = await service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: org.slug,
      userId: owner.id,
      isPro: true,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
      details: {
        electionDate: futureElectionDate(),
        subscriptionId: `sub_${slug}`,
      },
    },
  })
  await service.prisma.organizationMembership.create({
    data: { organizationSlug: org.slug, userId: service.user.id, role },
  })
  await service.prisma.campaignPlanPurchase.create({
    data: {
      campaignId: campaign.id,
      buyerUserId: owner.id,
      kind: CampaignPlanPurchaseKind.plan,
      plan: CampaignPlanLevel.pro,
      amountCents: 29900,
      stripeCheckoutSessionId: `cs_${slug}`,
    },
  })
  return org
}

describe('GET /v1/payments/purchase/plan-receipt', () => {
  const PLAN_RECEIPT_ROUTE = '/v1/payments/purchase/plan-receipt'

  const seedPurchase = (campaignId: number, sessionId: string) =>
    service.prisma.campaignPlanPurchase.create({
      data: {
        campaignId,
        buyerUserId: service.user.id,
        kind: CampaignPlanPurchaseKind.plan,
        plan: CampaignPlanLevel.pro,
        amountCents: 29900,
        stripeCheckoutSessionId: sessionId,
      },
    })

  it('returns 404 when the campaign has no paid plan purchase', async () => {
    const campaign = await seedCampaign()
    const read = vi.spyOn(
      service.app.get(StripeService),
      'retrieveCheckoutSessionWithCharge',
    )

    const res = await service.client.get(PLAN_RECEIPT_ROUTE, {
      headers: { 'x-organization-slug': campaign.organizationSlug },
    })

    expect(res.status).toBe(404)
    expect(read).not.toHaveBeenCalled()
  })

  it('returns the latest paid purchase with the card, receipt link and end date', async () => {
    const campaign = await seedCampaign({
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.one_time,
    })
    const purchase = await seedPurchase(campaign.id, 'cs_receipt_ok')
    const read = vi
      .spyOn(
        service.app.get(StripeService),
        'retrieveCheckoutSessionWithCharge',
      )
      .mockResolvedValue({
        payment_intent: {
          latest_charge: {
            receipt_url: 'https://stripe.test/receipt',
            payment_method_details: { card: { brand: 'visa', last4: '4242' } },
          },
        },
      } as unknown as Awaited<
        ReturnType<StripeService['retrieveCheckoutSessionWithCharge']>
      >)

    const res = await service.client.get(PLAN_RECEIPT_ROUTE, {
      headers: { 'x-organization-slug': campaign.organizationSlug },
    })

    expect(res.status).toBe(200)
    expect(read).toHaveBeenCalledWith('cs_receipt_ok')
    expect(PlanReceiptSchema.parse(res.data)).toEqual({
      amountCents: 29900,
      paidAt: purchase.createdAt.toISOString(),
      cardBrand: 'visa',
      cardLast4: '4242',
      paymentMethod: 'card',
      receiptUrl: 'https://stripe.test/receipt',
      planEndsAt: new Date(
        Date.parse(`${campaign.details?.electionDate}T00:00:00Z`) +
          PLAN_PRICING.accessDaysAfterElection * 86_400_000,
      ).toISOString(),
    })
  })

  it('has null card fields when a promo code covered the plan in full', async () => {
    const campaign = await seedCampaign()
    await seedPurchase(campaign.id, 'cs_receipt_free')
    vi.spyOn(
      service.app.get(StripeService),
      'retrieveCheckoutSessionWithCharge',
    ).mockResolvedValue({
      payment_intent: null,
    } as unknown as Awaited<
      ReturnType<StripeService['retrieveCheckoutSessionWithCharge']>
    >)

    const res = await service.client.get(PLAN_RECEIPT_ROUTE, {
      headers: { 'x-organization-slug': campaign.organizationSlug },
    })

    expect(res.status).toBe(200)
    expect(res.data).toMatchObject({
      cardBrand: null,
      cardLast4: null,
      paymentMethod: null,
      receiptUrl: null,
    })
  })

  it.each([
    {
      name: 'Afterpay, which has no card',
      details: { type: 'afterpay_clearpay', afterpay_clearpay: {} },
      expected: { paymentMethod: 'afterpay', cardBrand: null, cardLast4: null },
    },
    {
      name: 'Apple Pay, with the card under it',
      details: {
        type: 'card',
        card: { brand: 'visa', last4: '4242', wallet: { type: 'apple_pay' } },
      },
      expected: {
        paymentMethod: 'apple_pay',
        cardBrand: 'visa',
        cardLast4: '4242',
      },
    },
  ])('names the payment method for $name', async ({ details, expected }) => {
    const campaign = await seedCampaign()
    await seedPurchase(campaign.id, 'cs_receipt_method')
    vi.spyOn(
      service.app.get(StripeService),
      'retrieveCheckoutSessionWithCharge',
    ).mockResolvedValue({
      payment_intent: {
        latest_charge: {
          receipt_url: 'https://stripe.test/receipt',
          payment_method_details: details,
        },
      },
    } as unknown as Awaited<
      ReturnType<StripeService['retrieveCheckoutSessionWithCharge']>
    >)

    const res = await service.client.get(PLAN_RECEIPT_ROUTE, {
      headers: { 'x-organization-slug': campaign.organizationSlug },
    })

    expect(res.status).toBe(200)
    expect(PlanReceiptSchema.parse(res.data)).toMatchObject(expected)
  })
})

describe('POST /v1/payments/purchase/portal-session', () => {
  // Same personal-scoping regression as checkout-session, for the portal.
  it('ignores a campaignAdmin membership on another org', async () => {
    const owner = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'portal-owner-regression@goodparty.org',
      },
    })
    const org = await service.prisma.organization.create({
      data: { slug: 'portal-owner-regression-org', ownerId: owner.id },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: org.slug,
        userId: service.user.id,
        role: OrganizationRole.campaignAdmin,
      },
    })

    const res = await service.client.post(
      '/v1/payments/purchase/portal-session',
      {},
      { headers: { 'x-organization-slug': org.slug } },
    )

    expect(res.status).toBe(400)
    expect(res.data.errorCode).toBe('BILLING_CUSTOMER_ID_MISSING')
  })
})

describe('POST /v1/payments/purchase/create-checkout-session', () => {
  // Managers-can-pay decision (Tomer, 2026-07-28): one-time purchases stay
  // manager-allowed, unlike the owner-only subscription routes above. This
  // pins OrganizationRoleGuard's default (owner | campaignAdmin) admitting a
  // campaignAdmin member through the route's @UseOrganization/@UseCampaign
  // chain. PurchaseService is mocked so this proves the guard admitted the
  // request, not that a purchase completed.
  it('admits a campaignAdmin member of the org', async () => {
    const owner = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'create-checkout-owner@goodparty.org',
      },
    })
    const org = await service.prisma.organization.create({
      data: { slug: 'create-checkout-org', ownerId: owner.id },
    })
    const campaign = await service.prisma.campaign.create({
      data: {
        slug: 'create-checkout-campaign',
        organizationSlug: org.slug,
        userId: owner.id,
      },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: org.slug,
        userId: service.user.id,
        role: OrganizationRole.campaignAdmin,
      },
    })
    const purchaseService = service.app.get(PurchaseService)
    vi.spyOn(purchaseService, 'createCheckoutSession').mockResolvedValue({
      id: 'cs_test',
      clientSecret: 'secret_test',
      amount: 500,
      isHold: false,
    })

    const res = await service.client.post(
      '/v1/payments/purchase/create-checkout-session',
      { type: PurchaseType.TEXT, metadata: {} },
      { headers: { 'x-organization-slug': org.slug } },
    )

    expect(res.status).not.toBe(403)
    expect(res.data).toEqual({
      id: 'cs_test',
      clientSecret: 'secret_test',
      amount: 500,
      isHold: false,
    })
    expect(purchaseService.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({ id: service.user.id }),
        metadata: { campaignId: campaign.id, organizationSlug: org.slug },
      }),
    )
  })
})

describe.each([
  ['plan-receipt', '/v1/payments/purchase/plan-receipt'],
  ['pro-receipt', '/v1/payments/purchase/pro-receipt'],
])('%s is owner-only', (name, route) => {
  it.each([OrganizationRole.campaignAdmin, OrganizationRole.volunteer])(
    'returns 403 to a %s without reading Stripe',
    async (role) => {
      const org = await seedMemberCampaign(role, `${name}-${role}`)
      const stripe = service.app.get(StripeService)
      const planRead = vi.spyOn(stripe, 'retrieveCheckoutSessionWithCharge')
      const proRead = vi.spyOn(stripe, 'retrieveLatestPaidInvoice')

      const res = await service.client.get(route, {
        headers: { 'x-organization-slug': org.slug },
      })

      expect(res.status).toBe(403)
      expect(planRead).not.toHaveBeenCalled()
      expect(proRead).not.toHaveBeenCalled()
    },
  )
})

describe('GET /v1/payments/purchase/pro-receipt', () => {
  const PRO_RECEIPT_ROUTE = '/v1/payments/purchase/pro-receipt'

  it('returns 404 when the campaign has no subscription on record', async () => {
    const campaign = await seedCampaign()
    const stripe = service.app.get(StripeService)
    const read = vi.spyOn(stripe, 'retrieveLatestPaidInvoice')

    const res = await service.client.get(PRO_RECEIPT_ROUTE, {
      headers: { 'x-organization-slug': campaign.organizationSlug },
    })

    expect(res.status).toBe(404)
    expect(read).not.toHaveBeenCalled()
  })

  it('returns 404 for a lapsed subscription without reading Stripe', async () => {
    const campaign = await seedCampaign({
      isPro: false,
      details: {
        electionDate: futureElectionDate(),
        subscriptionId: 'sub_receipt_lapsed',
      },
    })
    const stripe = service.app.get(StripeService)
    const read = vi.spyOn(stripe, 'retrieveLatestPaidInvoice')

    const res = await service.client.get(PRO_RECEIPT_ROUTE, {
      headers: { 'x-organization-slug': campaign.organizationSlug },
    })

    expect(res.status).toBe(404)
    expect(read).not.toHaveBeenCalled()
  })

  it('returns the latest paid invoice as a receipt', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      details: {
        electionDate: futureElectionDate(),
        subscriptionId: 'sub_receipt_test',
      },
    })
    const stripe = service.app.get(StripeService)
    const read = vi
      .spyOn(stripe, 'retrieveLatestPaidInvoice')
      .mockResolvedValue({
        invoice: {
          amount_paid: 1000,
          created: 1_700_000_000,
          status_transitions: { paid_at: 1_700_000_100 },
          invoice_pdf: 'https://stripe.test/invoice.pdf',
        },
        charge: {
          receipt_url: 'https://stripe.test/receipt',
          payment_method_details: {
            card: { brand: 'visa', last4: '4242' },
          },
        },
      } as unknown as Awaited<
        ReturnType<StripeService['retrieveLatestPaidInvoice']>
      >)

    const res = await service.client.get(PRO_RECEIPT_ROUTE, {
      headers: { 'x-organization-slug': campaign.organizationSlug },
    })

    expect(res.status).toBe(200)
    expect(read).toHaveBeenCalledWith('sub_receipt_test')
    expect(res.data).toEqual({
      amount: 10,
      cardBrand: 'visa',
      cardLast4: '4242',
      receiptUrl: 'https://stripe.test/invoice.pdf',
      paidAt: new Date(1_700_000_100 * 1000).toISOString(),
    })
  })

  it('returns 502 when Stripe cannot be read', async () => {
    const campaign = await seedCampaign({
      isPro: true,
      details: {
        electionDate: futureElectionDate(),
        subscriptionId: 'sub_receipt_test',
      },
    })
    const stripe = service.app.get(StripeService)
    vi.spyOn(stripe, 'retrieveLatestPaidInvoice').mockRejectedValue(
      new Error('stripe down'),
    )

    const res = await service.client.get(PRO_RECEIPT_ROUTE, {
      headers: { 'x-organization-slug': campaign.organizationSlug },
    })

    expect(res.status).toBe(502)
  })
})
