import { randomUUID } from 'crypto'
import { AnalyticsService } from '@/analytics/analytics.service'
import { CampaignsService } from '@/campaigns/services/campaigns.service'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { CampaignTcrComplianceService } from '@/campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { RaceOpponentService } from '@/raceOpponent/services/raceOpponent.service'
import { VoterFileDownloadAccessService } from '@/shared/services/voterFileDownloadAccess.service'
import { useTestService } from '@/test-service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { StripeService } from '@/vendors/stripe/services/stripe.service'
import { addDays, format } from 'date-fns'
import { PinoLogger } from 'nestjs-pino'
import Stripe from 'stripe'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CampaignPlanLevel, PlanPricingModel } from '../generated/prisma'
import { CheckoutSessionMode, WebhookEventType } from './payments.types'

const service = useTestService()

const WEBHOOK_ROUTE = '/v1/payments/events'

// Signing-only client. `generateTestHeaderString` is a local HMAC over the
// payload, the same computation Stripe performs before delivery and
// `StripeService.parseWebhookEvent` verifies on arrival, so no network call is
// made and no live Stripe object is touched.
const signer = new Stripe('sk_test_signing_only')

const deliverStripeEvent = (event: Record<string, unknown>) => {
  const payload = JSON.stringify(event)
  return service.client.post(WEBHOOK_ROUTE, payload, {
    headers: {
      'content-type': 'application/json',
      'stripe-signature': signer.webhooks.generateTestHeaderString({
        payload,
        secret: process.env.STRIPE_WEBSOCKET_SECRET as string,
      }),
    },
  })
}

const nowInSeconds = () => Math.floor(Date.now() / 1000)

let eventSeq = 0

const eventEnvelope = (type: string, object: Record<string, unknown>) => {
  eventSeq += 1
  return {
    id: `evt_test_pro_fulfilment_${eventSeq}`,
    object: 'event',
    api_version: '2025-03-31.basil',
    created: nowInSeconds(),
    livemode: false,
    pending_webhooks: 0,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  }
}

const checkoutCompletedEvent = ({
  subscriptionId,
  customerId,
  userId,
  campaignId,
}: {
  subscriptionId: string
  customerId: string
  userId: number
  campaignId?: number
}) =>
  eventEnvelope(WebhookEventType.CheckoutSessionCompleted, {
    id: 'cs_test_pro',
    object: 'checkout.session',
    mode: CheckoutSessionMode.SUBSCRIPTION,
    customer: customerId,
    subscription: subscriptionId,
    payment_status: 'paid',
    metadata: {
      userId: String(userId),
      ...(campaignId ? { campaignId: String(campaignId) } : {}),
    },
  })

let campaignSeq = 0

// A campaign that passes `isActiveCampaign`, i.e. one the Pro checkout would
// have sold to: an upcoming election date and no recorded result.
const seedCampaign = async (details: Record<string, unknown> = {}) => {
  campaignSeq += 1
  const slug = `pro-fulfilment-${campaignSeq}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: slug,
      userId: service.user.id,
      details: {
        electionDate: format(addDays(new Date(), 30), 'yyyy-MM-dd'),
        ...details,
      },
    },
  })
}

const readCampaign = (id: number) =>
  service.prisma.campaign.findUniqueOrThrow({ where: { id } })

// The dispatch is one of the one-time Pro-upgrade side effects, gated on the
// same `becamePro` transition as the flip. Only the arm that wins the race can
// fire it, so the arm that loses must not be the only one that knows about it.
const spyOnOpponentCollection = () =>
  vi
    .spyOn(service.app.get(RaceOpponentService), 'autoCollectOnProUpgrade')
    .mockResolvedValue(undefined)

beforeEach(() => {
  // `setIsPro` ends in a CRM sync and `checkout.session.completed` in two
  // candidate-facing notifications. Both are third-party calls incidental to
  // the rows under test, and the harness carries tokens for neither.
  vi.spyOn(
    service.app.get(CrmCampaignsService),
    'trackCampaign',
  ).mockResolvedValue(undefined)
  vi.spyOn(service.app.get(SlackService), 'message').mockResolvedValue(
    undefined,
  )
})

describe('POST /v1/payments/events — invoice.paid', () => {
  const paidInvoice = (subscriptionId: string, legacy = false) =>
    eventEnvelope(WebhookEventType.InvoicePaid, {
      id: 'in_pro_paid',
      object: 'invoice',
      status: 'paid',
      ...(legacy
        ? { subscription: subscriptionId }
        : {
            parent: { subscription_details: { subscription: subscriptionId } },
          }),
    })

  const mockSubscription = (
    id: string,
    metadata: Stripe.Metadata,
    status: Stripe.Subscription.Status = 'active',
    product = 'prod_QAR4xrqUhyHHqX',
  ) =>
    vi
      .spyOn(service.app.get(StripeService), 'retrieveSubscription')
      .mockResolvedValue({
        id,
        status,
        metadata,
        items: { data: [{ price: { product } }] },
        lastResponse: { headers: {}, requestId: 'req_test', statusCode: 200 },
      } as Stripe.Response<Stripe.Subscription>)

  it('grants Pro only on payment and only to the campaign named at checkout', async () => {
    const campaign = await seedCampaign({ electionDate: '2025-01-01' })
    const other = await seedCampaign()
    const opponentCollection = spyOnOpponentCollection()
    const subscriptionId = 'sub_invoice_paid'
    const metadata = {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    }
    mockSubscription(subscriptionId, metadata)

    const checkout = await deliverStripeEvent(
      checkoutCompletedEvent({
        subscriptionId,
        customerId: 'cus_invoice_paid',
        userId: service.user.id,
        campaignId: campaign.id,
      }),
    )
    expect(checkout.status).toBe(200)
    expect((await readCampaign(campaign.id)).isPro).toBe(false)
    expect((await readCampaign(campaign.id)).details.subscriptionId).toBeFalsy()

    const invoice = paidInvoice(subscriptionId)
    expect((await deliverStripeEvent(invoice)).status).toBe(200)
    expect((await deliverStripeEvent(invoice)).status).toBe(200)

    const updated = await readCampaign(campaign.id)
    expect(updated).toMatchObject({
      isPro: true,
      plan: CampaignPlanLevel.pro,
      planPricingModel: PlanPricingModel.subscription,
      details: { subscriptionId, electionDate: '2025-01-01' },
    })
    expect(updated.details.isProUpdatedAt).toBeDefined()
    expect((await readCampaign(other.id)).isPro).toBe(false)
    expect(opponentCollection).toHaveBeenCalledExactlyOnceWith(campaign.id)
  })

  it('clears the stored checkout session for the subscription that checkout created', async () => {
    const campaign = await seedCampaign()
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { metaData: { checkoutSessionId: 'cs_test_lost_completion' } },
    })
    vi.spyOn(
      service.app.get(StripeService),
      'retrieveCheckoutSession',
    ).mockResolvedValue({
      id: 'cs_test_lost_completion',
      subscription: 'sub_lost_completion',
    } as Stripe.Checkout.Session)

    mockSubscription('sub_lost_completion', {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    })
    const res = await deliverStripeEvent(paidInvoice('sub_lost_completion'))

    expect(res.status).toBe(200)
    const user = await service.prisma.user.findUniqueOrThrow({
      where: { id: service.user.id },
    })
    expect(user.metaData?.checkoutSessionId).toBeNull()
  })

  it('leaves a newer stored checkout session alone', async () => {
    const campaign = await seedCampaign()
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { metaData: { checkoutSessionId: 'cs_test_newer' } },
    })
    vi.spyOn(
      service.app.get(StripeService),
      'retrieveCheckoutSession',
    ).mockResolvedValue({
      id: 'cs_test_newer',
      subscription: null,
    } as Stripe.Checkout.Session)

    mockSubscription('sub_older', {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    })
    await deliverStripeEvent(paidInvoice('sub_older'))

    const user = await service.prisma.user.findUniqueOrThrow({
      where: { id: service.user.id },
    })
    expect(user.metaData?.checkoutSessionId).toBe('cs_test_newer')
  })

  it('keeps a one-time Team plan the campaign already holds', async () => {
    const seeded = await seedCampaign()
    const campaign = await service.prisma.campaign.update({
      where: { id: seeded.id },
      data: {
        isPro: true,
        plan: CampaignPlanLevel.team,
        planPricingModel: PlanPricingModel.one_time,
      },
    })

    mockSubscription('sub_over_team', {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    })
    const res = await deliverStripeEvent(paidInvoice('sub_over_team'))

    expect(res.status).toBe(200)
    expect(await readCampaign(campaign.id)).toMatchObject({
      isPro: true,
      plan: CampaignPlanLevel.team,
      planPricingModel: PlanPricingModel.one_time,
      planEndedAt: null,
    })
  })

  it('runs the Pro upgrade effects only once and uses the server ballot level', async () => {
    const campaign = await seedCampaign({ ballotLevel: 'LOCAL' })
    const subscriptionId = 'sub_invoice_effects'
    mockSubscription(subscriptionId, {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    })
    const district = { id: 'd1', state: 'CA', l2Type: 'City', l2Name: 'Acme' }
    const resolveDistrict = vi
      .spyOn(
        service.app.get(OrganizationsService),
        'getDistrictAndBallotLevelForOrgSlug',
      )
      .mockResolvedValue({ district, ballotLevel: 'FEDERAL' })
    const voterFileAlert = vi
      .spyOn(
        service.app.get(VoterFileDownloadAccessService),
        'downloadAccessAlert',
      )
      .mockResolvedValue(undefined)
    const kickoff = vi
      .spyOn(
        service.app.get(CampaignTcrComplianceService),
        'enqueueAgenticKickoffIfNeeded',
      )
      .mockImplementation(async (campaignId) => {
        expect((await readCampaign(campaignId)).isPro).toBe(true)
      })
    const track = vi.spyOn(service.app.get(AnalyticsService), 'track')

    const invoice = paidInvoice(subscriptionId)
    expect((await deliverStripeEvent(invoice)).status).toBe(200)
    expect((await deliverStripeEvent(invoice)).status).toBe(200)

    expect(kickoff).toHaveBeenCalledExactlyOnceWith(campaign.id)
    expect(resolveDistrict).toHaveBeenCalledExactlyOnceWith(campaign.slug)
    expect(voterFileAlert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: campaign.id }),
      expect.objectContaining({ id: service.user.id }),
      district,
      'FEDERAL',
    )
    expect(track).toHaveBeenCalledExactlyOnceWith(
      service.user.id,
      EVENTS.Account.ProUpgradeComplete,
      {
        pro: true,
        plan: 'pro',
        pricingModel: 'subscription',
        paymentMethod: 'card',
        upgradeFrom: 'free',
      },
    )
  })

  it('keeps Pro and acknowledges Stripe when kickoff and notifications fail', async () => {
    const campaign = await seedCampaign()
    const subscriptionId = 'sub_invoice_failed_effects'
    mockSubscription(subscriptionId, {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    })
    const log = vi.spyOn(PinoLogger.prototype, 'error')
    const kickoffError = new Error('queue unavailable')
    const slackError = new Error('slack unavailable')
    const voterFileError = new Error('voter-file alert unavailable')
    vi.spyOn(
      service.app.get(CampaignTcrComplianceService),
      'enqueueAgenticKickoffIfNeeded',
    ).mockRejectedValueOnce(kickoffError)
    vi.spyOn(service.app.get(SlackService), 'message').mockRejectedValue(
      slackError,
    )
    vi.spyOn(
      service.app.get(VoterFileDownloadAccessService),
      'downloadAccessAlert',
    ).mockRejectedValueOnce(voterFileError)

    expect((await deliverStripeEvent(paidInvoice(subscriptionId))).status).toBe(
      200,
    )
    expect(await readCampaign(campaign.id)).toMatchObject({
      isPro: true,
      details: { subscriptionId },
    })
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ error: kickoffError }),
      expect.stringContaining('agentic compliance kickoff'),
    )
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ reason: slackError }),
      expect.stringContaining('send Slack message'),
    )
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ reason: voterFileError }),
      expect.stringContaining('send voter file alert'),
    )
  })

  it('repairs a legacy subscription only if it has an existing campaign link', async () => {
    const subscriptionId = 'sub_legacy_invoice_paid'
    const campaign = await seedCampaign({ subscriptionId })
    const other = await seedCampaign()
    mockSubscription(subscriptionId, {})

    expect(
      (await deliverStripeEvent(paidInvoice(subscriptionId, true))).status,
    ).toBe(200)
    expect((await readCampaign(campaign.id)).isPro).toBe(true)
    expect((await readCampaign(other.id)).isPro).toBe(false)
  })

  it('does not fall back when the metadata names a campaign owned by someone else', async () => {
    const campaign = await seedCampaign()
    const subscriptionId = 'sub_mismatched_invoice'
    mockSubscription(subscriptionId, {
      userId: String(service.user.id + 1),
      campaignId: String(campaign.id),
    })

    expect((await deliverStripeEvent(paidInvoice(subscriptionId))).status).toBe(
      200,
    )
    const updated = await readCampaign(campaign.id)
    expect(updated.isPro).toBe(false)
    expect(updated.details.subscriptionId).toBeFalsy()
  })

  it('honors a paid zero-dollar trial invoice in invoice-only mode', async () => {
    const campaign = await seedCampaign()
    const subscriptionId = 'sub_trial_invoice'
    mockSubscription(
      subscriptionId,
      { userId: String(service.user.id), campaignId: String(campaign.id) },
      'trialing',
    )

    const res = await deliverStripeEvent(
      eventEnvelope(WebhookEventType.InvoicePaid, {
        id: 'in_trial_invoice',
        status: 'paid',
        amount_paid: 0,
        subscription: subscriptionId,
      }),
    )
    expect(res.status).toBe(200)
    expect(await readCampaign(campaign.id)).toMatchObject({
      isPro: true,
      details: { subscriptionId },
    })
  })

  it('does not grant Pro for a different Stripe product', async () => {
    const campaign = await seedCampaign()
    const subscriptionId = 'sub_other_product'
    mockSubscription(
      subscriptionId,
      { userId: String(service.user.id), campaignId: String(campaign.id) },
      'active',
      'prod_other',
    )

    expect((await deliverStripeEvent(paidInvoice(subscriptionId))).status).toBe(
      200,
    )
    expect((await readCampaign(campaign.id)).isPro).toBe(false)
    expect((await readCampaign(campaign.id)).details.subscriptionId).toBeFalsy()
  })

  it('does not restore access from an invoice older than the plan end', async () => {
    const campaign = await seedCampaign()
    const subscriptionId = 'sub_invoice_before_end'
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { planEndedAt: new Date('2026-01-01') },
    })
    mockSubscription(subscriptionId, {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    })

    const invoice = { ...paidInvoice(subscriptionId), created: 1 }
    expect((await deliverStripeEvent(invoice)).status).toBe(200)
    expect((await readCampaign(campaign.id)).isPro).toBe(false)
    expect((await readCampaign(campaign.id)).details.subscriptionId).toBeFalsy()
  })

  it('does not select a campaign when two legacy campaigns have the same link', async () => {
    const subscriptionId = 'sub_legacy_multiple_links'
    const first = await seedCampaign({ subscriptionId })
    const second = await seedCampaign({ subscriptionId })
    mockSubscription(subscriptionId, {})

    expect((await deliverStripeEvent(paidInvoice(subscriptionId))).status).toBe(
      200,
    )
    expect((await readCampaign(first.id)).isPro).toBe(false)
    expect((await readCampaign(second.id)).isPro).toBe(false)
  })

  it('acknowledges a second subscription without replacing the existing link', async () => {
    const campaign = await seedCampaign({ subscriptionId: 'sub_existing' })
    const subscriptionId = 'sub_duplicate_checkout'
    mockSubscription(subscriptionId, {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    })

    expect((await deliverStripeEvent(paidInvoice(subscriptionId))).status).toBe(
      200,
    )
    expect(await readCampaign(campaign.id)).toMatchObject({
      isPro: false,
      details: { subscriptionId: 'sub_existing' },
    })
  })

  it('does not grant Pro when the campaign owner changes before the write', async () => {
    const campaign = await seedCampaign()
    const subscriptionId = 'sub_owner_changed'
    mockSubscription(subscriptionId, {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    })
    const newOwner = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'new-campaign-owner@example.com',
      },
    })
    const campaigns = service.app.get(CampaignsService)
    const setIsPro = campaigns.setIsPro.bind(campaigns)
    vi.spyOn(campaigns, 'setIsPro').mockImplementationOnce(async (...args) => {
      await service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { userId: newOwner.id },
      })
      return setIsPro(...args)
    })

    expect((await deliverStripeEvent(paidInvoice(subscriptionId))).status).toBe(
      200,
    )
    expect((await readCampaign(campaign.id)).isPro).toBe(false)
    expect((await readCampaign(campaign.id)).details.subscriptionId).toBeFalsy()
  })

  it('does not grant Pro to a deleted user', async () => {
    const campaign = await seedCampaign()
    const subscriptionId = 'sub_deleted_user'
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { metaData: { isDeleted: true } },
    })
    mockSubscription(subscriptionId, {
      userId: String(service.user.id),
      campaignId: String(campaign.id),
    })

    expect((await deliverStripeEvent(paidInvoice(subscriptionId))).status).toBe(
      200,
    )
    expect((await readCampaign(campaign.id)).isPro).toBe(false)
    expect((await readCampaign(campaign.id)).details.subscriptionId).toBeFalsy()
  })

  it('does not reactivate a canceled subscription on an old paid invoice', async () => {
    const campaign = await seedCampaign()
    const subscriptionId = 'sub_canceled_invoice'
    mockSubscription(
      subscriptionId,
      {
        userId: String(service.user.id),
        campaignId: String(campaign.id),
      },
      'canceled',
    )

    expect((await deliverStripeEvent(paidInvoice(subscriptionId))).status).toBe(
      200,
    )
    const updated = await readCampaign(campaign.id)
    expect(updated.isPro).toBe(false)
    expect(updated.details.subscriptionId).toBeFalsy()
  })
})
