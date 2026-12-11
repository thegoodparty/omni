import { WebhookRedeliveryRequestedException } from '@/exceptions/webhookRedelivery.exception'
import { useTestService } from '@/test-service'
import Stripe from 'stripe'
import { describe, expect, it, vi } from 'vitest'
import { CheckoutSessionMode, WebhookEventType } from './payments.types'
import { PurchaseType } from './purchase.types'
import { PurchaseService } from './services/purchase.service'

const service = useTestService()

const WEBHOOK_ROUTE = '/v1/payments/events'

// Signing-only client. `generateTestHeaderString` is a local HMAC over the
// payload, the same computation Stripe performs before delivery and
// `StripeService.parseWebhookEvent` verifies on arrival, so no network call is
// made and no live Stripe object is touched.
const signer = new Stripe('sk_test_signing_only')

const nowInSeconds = () => Math.floor(Date.now() / 1000)
let eventSeq = 0

const holdCheckoutCompletedEvent = () => {
  eventSeq += 1
  const payload = {
    id: `evt_test_hold_${eventSeq}`,
    object: 'event',
    api_version: '2025-03-31.basil',
    created: nowInSeconds(),
    livemode: false,
    pending_webhooks: 0,
    request: { id: null, idempotency_key: null },
    type: WebhookEventType.CheckoutSessionCompleted,
    data: {
      object: {
        id: `cs_test_hold_${eventSeq}`,
        object: 'checkout.session',
        mode: CheckoutSessionMode.PAYMENT,
        payment_status: 'unpaid',
        metadata: {
          userId: String(service.user.id),
          purchaseType: PurchaseType.TEXT,
        },
      },
    },
  }
  return payload
}

const deliver = (event: Record<string, unknown>) => {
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

// The whole fix depends on `Retry-After` surviving the real Fastify reply and
// `BaseExceptionFilter`, which is what the completion line the route rules read
// is built from. A mocked reply cannot show that (packages/gp-api/CLAUDE.md
// § Testing: code a route reaches gets a route test), so these drive the real
// route with the real filter installed.
describe('POST /v1/payments/events — hold guard retry hint', () => {
  const mockFulfillment = (thrown: Error) =>
    vi
      .spyOn(service.app.get(PurchaseService), 'completeCheckoutSession')
      .mockRejectedValueOnce(thrown)

  it('answers a requested webhook redelivery with 500 and Retry-After', async () => {
    mockFulfillment(
      new WebhookRedeliveryRequestedException(
        'Win SMS hold not yet authorized for checkout session cs_test_hold_1; forcing webhook redelivery',
      ),
    )

    const res = await deliver(holdCheckoutCompletedEvent())

    // Still a server error: Stripe has to redeliver, and a 2xx would ack work
    // that was never done.
    expect(res.status).toBe(500)
    expect(res.headers['retry-after']).toBe('60')
  })

  it('keeps a plain failure on the same seam paging: 500 with no retry hint', async () => {
    mockFulfillment(new Error('database is on fire'))

    const res = await deliver(holdCheckoutCompletedEvent())

    expect(res.status).toBe(500)
    expect(res.headers['retry-after']).toBeUndefined()
  })
})
