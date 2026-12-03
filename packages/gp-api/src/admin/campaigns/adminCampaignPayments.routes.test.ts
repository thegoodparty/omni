import { HttpStatus } from '@nestjs/common'
import { randomUUID } from 'crypto'
import { getUnixTime } from 'date-fns'
import Stripe from 'stripe'
import { beforeEach, describe, expect, it, MockInstance, vi } from 'vitest'
import { useTestService } from '@/test-service'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { StripeService } from '@/vendors/stripe/services/stripe.service'

const service = useTestService()

const MACHINE_HEADERS = { Authorization: 'Bearer mt_test' }

let search: MockInstance<StripeService['searchPaymentIntentsByCampaign']>

const seedCampaign = async () => {
  const slug = `admin-payments-${randomUUID()}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: slug,
      userId: service.user.id,
      details: {},
    },
  })
}

const intent = (
  overrides: Partial<Stripe.PaymentIntent>,
): Stripe.PaymentIntent =>
  ({
    id: 'pi_test',
    object: 'payment_intent',
    created: getUnixTime(new Date('2026-11-01T12:00:00Z')),
    description: null,
    amount: 5000,
    amount_received: 5000,
    currency: 'usd',
    status: 'succeeded',
    customer: 'cus_payer',
    livemode: false,
    metadata: {},
    ...overrides,
  }) as Stripe.PaymentIntent

const paymentsPath = (id: number) => `/v1/admin/campaigns/${id}/payments`

beforeEach(() => {
  vi.spyOn<AuthProvider, 'verifyM2MToken'>(
    service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
    'verifyM2MToken',
  ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
  search = vi.spyOn(
    service.app.get(StripeService),
    'searchPaymentIntentsByCampaign',
  )
})

describe('GET /v1/admin/campaigns/:id/payments', () => {
  it('lists the campaign payments newest first', async () => {
    const campaign = await seedCampaign()
    search.mockResolvedValue({
      intents: [
        intent({
          id: 'pi_older',
          created: getUnixTime(new Date('2026-10-01T12:00:00Z')),
          metadata: {
            userId: String(service.user.id),
            campaignId: String(campaign.id),
            purchaseType: 'TEXT',
          },
        }),
        intent({
          id: 'pi_hold',
          amount: 8000,
          amount_received: 0,
          status: 'requires_capture',
          metadata: {
            outreachId: '9',
            campaignId: String(campaign.id),
            channel: 'email',
          },
        }),
      ],
      hasMore: false,
    })

    const res = await service.client.get(paymentsPath(campaign.id), {
      headers: MACHINE_HEADERS,
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(search).toHaveBeenCalledWith(campaign.id, 3)
    expect(res.data).toEqual({
      payments: [
        {
          id: 'pi_hold',
          createdAt: '2026-11-01T12:00:00.000Z',
          description: 'email',
          amountCents: 8000,
          amountReceivedCents: 0,
          currency: 'usd',
          status: 'requires_capture',
          payerUserId: null,
          customerId: 'cus_payer',
          livemode: false,
        },
        {
          id: 'pi_older',
          createdAt: '2026-10-01T12:00:00.000Z',
          description: 'TEXT',
          amountCents: 5000,
          amountReceivedCents: 5000,
          currency: 'usd',
          status: 'succeeded',
          payerUserId: service.user.id,
          customerId: 'cus_payer',
          livemode: false,
        },
      ],
      hasMore: false,
    })
  })

  it('says when there are more payments than one read holds', async () => {
    const campaign = await seedCampaign()
    search.mockResolvedValue({ intents: [], hasMore: true })

    const res = await service.client.get(paymentsPath(campaign.id), {
      headers: MACHINE_HEADERS,
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({ payments: [], hasMore: true })
  })

  it('answers 502 when Stripe fails', async () => {
    const campaign = await seedCampaign()
    search.mockRejectedValue(new Error('stripe down'))

    const res = await service.client.get(paymentsPath(campaign.id), {
      headers: MACHINE_HEADERS,
    })

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
  })

  it('answers 404 for a campaign that does not exist', async () => {
    const res = await service.client.get(paymentsPath(999_999), {
      headers: MACHINE_HEADERS,
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(search).not.toHaveBeenCalled()
  })

  it('rejects a session user', async () => {
    const campaign = await seedCampaign()

    const res = await service.client.get(paymentsPath(campaign.id))

    expect(res.status).toBe(HttpStatus.FORBIDDEN)
    expect(search).not.toHaveBeenCalled()
  })
})
