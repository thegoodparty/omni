import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { BadGatewayException } from '@nestjs/common'
import { fromUnixTime } from 'date-fns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { firstOrThrow, nthOrThrow } from 'src/shared/test-utils/arrays.util'
import { UsersService } from 'src/users/services/users.service'
import { User } from 'src/generated/prisma'
import { PaymentType } from 'src/payments/payments.types'
import { PurchaseType } from 'src/payments/purchase.types'
import { StripeService } from './stripe.service'
import { PLAN_TAX_CODE } from '@/shared/util/planSalesTax.util'

const {
  sessionsCreate,
  sessionsExpire,
  sessionsRetrieve,
  productsRetrieve,
  paymentIntentsCreate,
  paymentIntentsSearch,
  paymentIntentsList,
  customersCreate,
  customersDel,
  subscriptionsRetrieve,
  subscriptionsCancel,
  promoCodesRetrieve,
  promoCodesCreate,
  MockStripeError,
  MockStripeCardError,
} = vi.hoisted(() => ({
  sessionsCreate: vi.fn(),
  sessionsExpire: vi.fn(),
  sessionsRetrieve: vi.fn(),
  productsRetrieve: vi.fn(),
  paymentIntentsCreate: vi.fn(),
  paymentIntentsSearch: vi.fn(),
  paymentIntentsList: vi.fn(),
  customersCreate: vi.fn(),
  customersDel: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  subscriptionsCancel: vi.fn(),
  promoCodesRetrieve: vi.fn(),
  promoCodesCreate: vi.fn(),
  MockStripeError: class StripeInvalidRequestError extends Error {},
  MockStripeCardError: class StripeCardError extends Error {
    payment_intent?: { id: string }
    constructor(message: string, paymentIntentId?: string) {
      super(message)
      if (paymentIntentId) this.payment_intent = { id: paymentIntentId }
    }
  },
}))

vi.mock('stripe', () => ({
  default: class {
    static errors = {
      StripeInvalidRequestError: MockStripeError,
      StripeCardError: MockStripeCardError,
    }
    checkout = {
      sessions: {
        create: sessionsCreate,
        expire: sessionsExpire,
        retrieve: sessionsRetrieve,
      },
    }
    products = { retrieve: productsRetrieve }
    paymentIntents = {
      create: paymentIntentsCreate,
      search: paymentIntentsSearch,
      list: paymentIntentsList,
    }
    customers = { create: customersCreate, del: customersDel }
    promotionCodes = { retrieve: promoCodesRetrieve, create: promoCodesCreate }
    subscriptions = {
      retrieve: subscriptionsRetrieve,
      cancel: subscriptionsCancel,
    }
  },
}))

const userId = 7
const email = 'buyer@example.com'
const priceId = 'price_test_pro'
const storedCustomerId = 'cus_stored_123'
const campaignId = 111

const proUser = {
  id: userId,
  email,
  firstName: 'Test',
  lastName: 'Buyer',
  metaData: { customerId: storedCustomerId },
} as unknown as User

describe('StripeService Pro subscription checkout', () => {
  let service: StripeService
  let setCustomerIdIfAbsent: ReturnType<typeof vi.fn>
  let findUser: ReturnType<typeof vi.fn>

  beforeEach(() => {
    productsRetrieve.mockResolvedValue({ default_price: priceId })
    setCustomerIdIfAbsent = vi.fn()
    findUser = vi.fn()
    service = new StripeService(
      { setCustomerIdIfAbsent, findUser } as unknown as UsersService,
      createMockLogger(),
    )
  })

  describe('createEmbeddedProSubscriptionCheckoutSession', () => {
    it('builds an embedded subscription session and returns the client_secret', async () => {
      sessionsCreate.mockResolvedValue({
        id: 'cs_test_embedded',
        client_secret: 'cs_test_embedded_secret_abc',
      })

      const result = await service.createEmbeddedProSubscriptionCheckoutSession(
        proUser,
        campaignId,
        'https://app.test/dashboard/pro-upgrade?session_id={CHECKOUT_SESSION_ID}',
      )

      const args = firstOrThrow(sessionsCreate.mock.calls)[0]
      expect(args.ui_mode).toBe('custom')
      expect(args.mode).toBe('subscription')
      expect(args.payment_method_types).toEqual(['card'])
      expect(args.return_url).toBe(
        'https://app.test/dashboard/pro-upgrade?session_id={CHECKOUT_SESSION_ID}',
      )
      expect(args.success_url).toBeUndefined()
      expect(args.metadata).toEqual({ userId, campaignId })
      expect(args.subscription_data).toEqual({
        metadata: { userId, campaignId },
      })
      expect(args.line_items).toEqual([{ price: priceId, quantity: 1 }])

      expect(result).toEqual({
        clientSecret: 'cs_test_embedded_secret_abc',
        checkoutSessionId: 'cs_test_embedded',
      })
    })

    it('throws BadGatewayException when Stripe returns no client_secret', async () => {
      sessionsCreate.mockResolvedValue({
        id: 'cs_test_embedded',
        client_secret: null,
      })

      await expect(
        service.createEmbeddedProSubscriptionCheckoutSession(
          proUser,
          campaignId,
        ),
      ).rejects.toThrow(BadGatewayException)
    })

    it('carries the same metadata as the redirect subscription session', async () => {
      sessionsCreate.mockResolvedValue({
        id: 'cs_test',
        client_secret: 'cs_test_secret',
        url: 'https://stripe.test/checkout',
      })

      await service.createCheckoutSession(proUser, campaignId)
      const redirectArgs = firstOrThrow(sessionsCreate.mock.calls)[0]

      await service.createEmbeddedProSubscriptionCheckoutSession(
        proUser,
        campaignId,
      )
      const embeddedArgs = nthOrThrow(sessionsCreate.mock.calls, 1)[0]

      expect(embeddedArgs.metadata).toEqual(redirectArgs.metadata)
      expect(embeddedArgs.subscription_data.metadata).toEqual({
        userId,
        campaignId,
      })
      expect(embeddedArgs.subscription_data).toEqual(
        redirectArgs.subscription_data,
      )
      expect(embeddedArgs.mode).toBe(redirectArgs.mode)
      expect(embeddedArgs.line_items).toEqual(redirectArgs.line_items)
      expect(embeddedArgs.customer).toBe(redirectArgs.customer)
      expect(embeddedArgs.customer).toBe(storedCustomerId)
      expect(embeddedArgs.customer_email).toBeUndefined()
    })
  })

  describe('Pro session customer pinning', () => {
    it('pins the stored Stripe customer instead of customer_email', async () => {
      sessionsCreate.mockResolvedValue({
        id: 'cs_test',
        url: 'https://stripe.test/checkout',
      })

      await service.createCheckoutSession(proUser, campaignId)

      const args = firstOrThrow(sessionsCreate.mock.calls)[0]
      expect(args.customer).toBe(storedCustomerId)
      expect(args.customer_email).toBeUndefined()
      expect(customersCreate).not.toHaveBeenCalled()
    })

    it('creates and persists a customer for a user without one', async () => {
      customersCreate.mockResolvedValue({ id: 'cus_new_456' })
      setCustomerIdIfAbsent.mockResolvedValue(true)
      sessionsCreate.mockResolvedValue({
        id: 'cs_test',
        url: 'https://stripe.test/checkout',
      })

      const newUser = { ...proUser, metaData: null } as unknown as User
      await service.createCheckoutSession(newUser, campaignId)

      expect(setCustomerIdIfAbsent).toHaveBeenCalledWith(userId, 'cus_new_456')
      const args = firstOrThrow(sessionsCreate.mock.calls)[0]
      expect(args.customer).toBe('cus_new_456')
      expect(args.customer_email).toBeUndefined()
    })

    it('drops the orphan and uses the winning customerId on a lost race', async () => {
      customersCreate.mockResolvedValue({ id: 'cus_orphan' })
      setCustomerIdIfAbsent.mockResolvedValue(false)
      findUser.mockResolvedValue({
        ...proUser,
        metaData: { customerId: 'cus_winner' },
      })
      sessionsCreate.mockResolvedValue({
        id: 'cs_test',
        url: 'https://stripe.test/checkout',
      })

      const newUser = { ...proUser, metaData: null } as unknown as User
      await service.createCheckoutSession(newUser, campaignId)

      expect(customersDel).toHaveBeenCalledWith('cus_orphan')
      const args = firstOrThrow(sessionsCreate.mock.calls)[0]
      expect(args.customer).toBe('cus_winner')
    })

    it('502s when a lost race finds no stored winner customerId', async () => {
      customersCreate.mockResolvedValue({ id: 'cus_orphan' })
      setCustomerIdIfAbsent.mockResolvedValue(false)
      findUser.mockResolvedValue(null)

      const newUser = { ...proUser, metaData: null } as unknown as User
      await expect(
        service.createCheckoutSession(newUser, campaignId),
      ).rejects.toThrow(BadGatewayException)
      expect(customersDel).toHaveBeenCalledWith('cus_orphan')
      expect(sessionsCreate).not.toHaveBeenCalled()
    })
  })

  describe('expireCheckoutSession', () => {
    it('expires an open session and reports it expired', async () => {
      sessionsExpire.mockResolvedValue({ id: 'cs_open', status: 'expired' })

      await expect(service.expireCheckoutSession('cs_open')).resolves.toBe(
        'expired',
      )
      expect(sessionsExpire).toHaveBeenCalledWith('cs_open')
      expect(sessionsRetrieve).not.toHaveBeenCalled()
    })

    it('reports complete when the non-open session was already paid', async () => {
      sessionsExpire.mockRejectedValue(
        new MockStripeError('This session is already complete'),
      )
      sessionsRetrieve.mockResolvedValue({
        id: 'cs_completed',
        status: 'complete',
      })

      await expect(service.expireCheckoutSession('cs_completed')).resolves.toBe(
        'complete',
      )
    })

    it('reports expired when the non-open session had already expired', async () => {
      sessionsExpire.mockRejectedValue(
        new MockStripeError('This session is already expired'),
      )
      sessionsRetrieve.mockResolvedValue({
        id: 'cs_stale',
        status: 'expired',
      })

      await expect(service.expireCheckoutSession('cs_stale')).resolves.toBe(
        'expired',
      )
    })

    it('reports expired when the session does not exist on this Stripe key', async () => {
      sessionsExpire.mockRejectedValue(new MockStripeError('No such session'))
      sessionsRetrieve.mockRejectedValue(new MockStripeError('No such session'))

      await expect(service.expireCheckoutSession('cs_other_env')).resolves.toBe(
        'expired',
      )
    })

    it('throws BadGatewayException when expiry fails for another reason', async () => {
      sessionsExpire.mockRejectedValue(new Error('stripe unavailable'))

      await expect(service.expireCheckoutSession('cs_open')).rejects.toThrow(
        BadGatewayException,
      )
    })

    it('throws BadGatewayException when the status lookup fails for another reason', async () => {
      sessionsExpire.mockRejectedValue(new MockStripeError('not open'))
      sessionsRetrieve.mockRejectedValue(new Error('stripe unavailable'))

      await expect(service.expireCheckoutSession('cs_open')).rejects.toThrow(
        BadGatewayException,
      )
    })
  })
})

describe('StripeService.createOffSessionCharge', () => {
  let service: StripeService

  beforeEach(() => {
    service = new StripeService(
      {} as unknown as UsersService,
      createMockLogger(),
    )
  })

  const chargeArgs = {
    customerId: 'cus_1',
    paymentMethodId: 'pm_1',
    amountInCents: 450,
    robocallId: 42,
    metadata: { outreachId: '42' },
    description: '100 calls',
  }

  it('charges off-session with a stable idempotency key and returns the intent id', async () => {
    paymentIntentsCreate.mockResolvedValue({ id: 'pi_ok', status: 'succeeded' })

    const result = await service.createOffSessionCharge(chargeArgs)

    expect(result).toEqual({ paymentIntentId: 'pi_ok' })
    const [body, opts] = firstOrThrow(paymentIntentsCreate.mock.calls)
    expect(body).toMatchObject({
      amount: 450,
      customer: 'cus_1',
      payment_method: 'pm_1',
      capture_method: 'automatic',
      confirm: true,
      off_session: true,
      // The kind marker is what the recovery search matches on.
      metadata: { outreachId: '42', kind: 'robocall_fresh_charge' },
    })
    // Stable per outreach so a retry replays instead of double-charging.
    expect(opts).toEqual({ idempotencyKey: 'robocall-fresh-charge-cus_1-42' })
  })

  it('maps a card decline to StripeChargeDeclinedError carrying the PI id', async () => {
    paymentIntentsCreate.mockRejectedValue(
      new MockStripeCardError('card_declined', 'pi_declined'),
    )

    await expect(
      service.createOffSessionCharge(chargeArgs),
    ).rejects.toMatchObject({
      name: 'StripeChargeDeclinedError',
      paymentIntentId: 'pi_declined',
    })
  })

  it('treats a confirmed-but-not-succeeded PI as a decline carrying its PI id', async () => {
    paymentIntentsCreate.mockResolvedValue({
      id: 'pi_pending',
      status: 'requires_action',
    })

    // The caller records this paymentIntentId to mark the run charge-attempted,
    // so the decline must carry intent.id, not just be the right error type.
    await expect(
      service.createOffSessionCharge(chargeArgs),
    ).rejects.toMatchObject({
      name: 'StripeChargeDeclinedError',
      paymentIntentId: 'pi_pending',
    })
  })

  it('maps a non-card Stripe failure to a 502', async () => {
    paymentIntentsCreate.mockRejectedValue(new Error('stripe down'))

    await expect(
      service.createOffSessionCharge(chargeArgs),
    ).rejects.toBeInstanceOf(BadGatewayException)
  })

  it('treats a processing PI as transient (plain Error, NOT a decline)', async () => {
    paymentIntentsCreate.mockResolvedValue({
      id: 'pi_proc',
      status: 'processing',
    })

    // A plain Error routes the caller to its transient-retry path (revert with
    // no chargeIntentId), so the charge is reconciled once it settles — never
    // parked as a permanent decline. So it must NOT carry a paymentIntentId.
    const err = await service
      .createOffSessionCharge(chargeArgs)
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).name).not.toBe('StripeChargeDeclinedError')
    expect(
      (err as { paymentIntentId?: string }).paymentIntentId,
    ).toBeUndefined()
  })

  it('finds a succeeded fresh charge by kind + outreach metadata', async () => {
    paymentIntentsSearch.mockResolvedValue({
      data: [{ id: 'pi_landed', amount_received: 450 }],
    })

    const found = await service.findSucceededChargeByOutreach(42, 'cus_1')

    expect(found).toEqual({ paymentIntentId: 'pi_landed', amountReceived: 450 })
    const [{ query }] = firstOrThrow(paymentIntentsSearch.mock.calls)
    expect(query).toContain("status:'succeeded'")
    expect(query).toContain("customer:'cus_1'")
    expect(query).toContain("metadata['kind']:'robocall_fresh_charge'")
    expect(query).toContain("metadata['outreachId']:'42'")
  })

  it('returns null when no succeeded fresh charge exists', async () => {
    paymentIntentsSearch.mockResolvedValue({ data: [] })

    expect(await service.findSucceededChargeByOutreach(42, 'cus_1')).toBeNull()
  })

  it("finds live holds by outreach, scoped to the row's customer", async () => {
    paymentIntentsSearch.mockResolvedValue({ data: [{ id: 'pi_live' }] })

    expect(await service.findLiveManualHoldsByOutreach(42, 'cus_1')).toEqual([
      'pi_live',
    ])
    const [{ query }] = firstOrThrow(paymentIntentsSearch.mock.calls)
    expect(query).toContain("status:'requires_capture'")
    expect(query).toContain("customer:'cus_1'")
    expect(query).toContain("metadata['outreachId']:'42'")
  })

  it('searches live holds unscoped when the row has no customer', async () => {
    paymentIntentsSearch.mockResolvedValue({ data: [] })

    await service.findLiveManualHoldsByOutreach(42, null)

    const [{ query }] = firstOrThrow(paymentIntentsSearch.mock.calls)
    expect(query).not.toContain('customer:')
    expect(query).toContain("metadata['outreachId']:'42'")
  })
})

describe('StripeService.createManualCaptureHold', () => {
  let service: StripeService

  beforeEach(() => {
    service = new StripeService(
      {} as unknown as UsersService,
      createMockLogger(),
    )
  })

  const holdArgs = {
    customerId: 'cus_1',
    paymentMethodId: 'pm_1',
    amountInCents: 450,
    robocallId: 42,
    attempt: 0,
    metadata: { outreachId: '42' },
    description: '100 calls',
  }

  it('places a manual-capture hold and returns the capture deadline', async () => {
    const captureBeforeUnix = 1893456000
    paymentIntentsCreate.mockResolvedValue({
      id: 'pi_hold',
      status: 'requires_capture',
      capture_before: captureBeforeUnix,
    })

    const result = await service.createManualCaptureHold(holdArgs)

    expect(result).toEqual({
      paymentIntentId: 'pi_hold',
      captureBefore: fromUnixTime(captureBeforeUnix),
    })
    const [body, opts] = firstOrThrow(paymentIntentsCreate.mock.calls)
    expect(body).toMatchObject({
      amount: 450,
      customer: 'cus_1',
      payment_method: 'pm_1',
      capture_method: 'manual',
      confirm: true,
      off_session: true,
      metadata: { outreachId: '42' },
    })
    // The account is not enrolled in extended authorization, so the hold must
    // never request it — an ineligible account rejects the whole intent.
    expect(body).not.toHaveProperty('payment_method_options')
    expect(opts).toEqual({ idempotencyKey: 'robocall-hold-cus_1-42-0' })
  })

  it('falls back to now+7d when Stripe omits capture_before', async () => {
    paymentIntentsCreate.mockResolvedValue({
      id: 'pi_hold',
      status: 'requires_capture',
    })

    const before = Date.now()
    const result = await service.createManualCaptureHold(holdArgs)
    const after = Date.now()

    expect(result.paymentIntentId).toBe('pi_hold')
    const captured = result.captureBefore.getTime()
    expect(captured).toBeGreaterThanOrEqual(before + 7 * 24 * 60 * 60 * 1000)
    expect(captured).toBeLessThanOrEqual(after + 7 * 24 * 60 * 60 * 1000)
  })

  it('maps a card decline to StripeHoldDeclinedError', async () => {
    paymentIntentsCreate.mockRejectedValue(
      new MockStripeCardError('card_declined'),
    )

    await expect(
      service.createManualCaptureHold(holdArgs),
    ).rejects.toMatchObject({ name: 'StripeHoldDeclinedError' })
  })

  it('treats a confirmed PI that did not reach requires_capture as a decline', async () => {
    paymentIntentsCreate.mockResolvedValue({
      id: 'pi_pending',
      status: 'requires_action',
    })

    await expect(
      service.createManualCaptureHold(holdArgs),
    ).rejects.toMatchObject({ name: 'StripeHoldDeclinedError' })
  })

  it('maps a non-card Stripe failure to a 502', async () => {
    paymentIntentsCreate.mockRejectedValue(new Error('stripe down'))

    await expect(
      service.createManualCaptureHold(holdArgs),
    ).rejects.toBeInstanceOf(BadGatewayException)
  })
})

describe('StripeService.createOutreachManualCaptureHold', () => {
  let service: StripeService

  beforeEach(() => {
    service = new StripeService(
      {} as unknown as UsersService,
      createMockLogger(),
    )
  })

  const holdArgs = {
    customerId: 'cus_1',
    paymentMethodId: 'pm_1',
    amountInCents: 5000,
    outreachId: 42,
    holdAttempt: 2,
    offSession: false,
    metadata: { outreachId: '42', holdAttempt: '2' },
    description: '5,000 emails',
  }

  it('places an on-session hold under the outreach hold key', async () => {
    const captureBeforeUnix = 1893456000
    paymentIntentsCreate.mockResolvedValue({
      id: 'pi_hold',
      status: 'requires_capture',
      latest_charge: {
        payment_method_details: {
          card: { capture_before: captureBeforeUnix },
        },
      },
    })

    const result = await service.createOutreachManualCaptureHold(holdArgs)

    expect(result).toEqual({
      paymentIntentId: 'pi_hold',
      captureBefore: fromUnixTime(captureBeforeUnix),
    })
    const [body, opts] = firstOrThrow(paymentIntentsCreate.mock.calls)
    expect(body).toMatchObject({
      amount: 5000,
      customer: 'cus_1',
      payment_method: 'pm_1',
      capture_method: 'manual',
      confirm: true,
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
      description: '5,000 emails',
      metadata: { outreachId: '42', holdAttempt: '2' },
      expand: ['latest_charge'],
    })
    expect(body).not.toHaveProperty('off_session')
    expect(opts).toEqual({ idempotencyKey: 'outreach-hold-cus_1-42-2' })
  })

  it('sends off_session for a sweep placement', async () => {
    paymentIntentsCreate.mockResolvedValue({
      id: 'pi_hold',
      status: 'requires_capture',
    })

    await service.createOutreachManualCaptureHold({
      ...holdArgs,
      offSession: true,
    })

    const [body] = firstOrThrow(paymentIntentsCreate.mock.calls)
    expect(body).toMatchObject({ off_session: true })
  })

  it('assumes the shortest card window when the charge has no capture_before', async () => {
    paymentIntentsCreate.mockResolvedValue({
      id: 'pi_hold',
      status: 'requires_capture',
    })

    const before = Date.now()
    const result = await service.createOutreachManualCaptureHold(holdArgs)
    const after = Date.now()

    const shortest = (4 * 24 + 18) * 60 * 60 * 1000
    const captured = result.captureBefore.getTime()
    expect(captured).toBeGreaterThanOrEqual(before + shortest)
    expect(captured).toBeLessThanOrEqual(after + shortest)
  })

  it('maps a card decline to a decline carrying its code', async () => {
    const declined = new MockStripeCardError('declined')
    Object.assign(declined, { decline_code: 'insufficient_funds' })
    paymentIntentsCreate.mockRejectedValue(declined)

    await expect(
      service.createOutreachManualCaptureHold(holdArgs),
    ).rejects.toMatchObject({
      name: 'StripeOutreachHoldDeclinedError',
      declineCode: 'insufficient_funds',
    })
  })

  it('treats an intent short of requires_capture as a decline', async () => {
    paymentIntentsCreate.mockResolvedValue({
      id: 'pi_pending',
      status: 'requires_action',
    })

    await expect(
      service.createOutreachManualCaptureHold(holdArgs),
    ).rejects.toMatchObject({
      name: 'StripeOutreachHoldDeclinedError',
      declineCode: 'requires_action',
    })
  })

  it('maps a non-card Stripe failure to a 502', async () => {
    paymentIntentsCreate.mockRejectedValue(new Error('stripe down'))

    await expect(
      service.createOutreachManualCaptureHold(holdArgs),
    ).rejects.toBeInstanceOf(BadGatewayException)
  })
})

describe('StripeService.findOutreachHolds', () => {
  let service: StripeService

  beforeEach(() => {
    service = new StripeService(
      {} as unknown as UsersService,
      createMockLogger(),
    )
  })

  const args = { customerId: 'cus_1', outreachId: 42, holdAttempt: 2 }
  const listing = (data: object[]) => ({
    autoPagingToArray: vi.fn().mockResolvedValue(data),
  })

  it('lists the customer’s intents from the last 8 days', async () => {
    paymentIntentsList.mockReturnValue(listing([]))

    const before = Date.now()
    await service.findOutreachHolds(args)

    const [params] = firstOrThrow(paymentIntentsList.mock.calls)
    expect(params).toMatchObject({
      customer: 'cus_1',
      expand: ['data.latest_charge'],
    })
    const eightDays = 8 * 24 * 60 * 60
    expect(params.created.gte).toBeGreaterThanOrEqual(
      Math.floor(before / 1000) - eightDays - 1,
    )
  })

  it('keeps only this attempt, and reads each deadline from the charge', async () => {
    const created = 1893456000
    paymentIntentsList.mockReturnValue(
      listing([
        {
          id: 'pi_live',
          status: 'requires_capture',
          created,
          metadata: { outreachId: '42', holdAttempt: '2' },
          latest_charge: {
            payment_method_details: { card: { capture_before: 1893800000 } },
          },
        },
        {
          id: 'pi_declined',
          status: 'requires_payment_method',
          created,
          metadata: { outreachId: '42', holdAttempt: '2' },
          latest_charge: null,
          last_payment_error: { decline_code: 'insufficient_funds' },
        },
        {
          id: 'pi_earlier_attempt',
          status: 'canceled',
          created,
          metadata: { outreachId: '42', holdAttempt: '1' },
        },
        {
          id: 'pi_other_send',
          status: 'requires_capture',
          created,
          metadata: { outreachId: '7', holdAttempt: '2' },
        },
      ]),
    )

    const result = await service.findOutreachHolds(args)

    expect(result).toEqual([
      {
        paymentIntentId: 'pi_live',
        status: 'requires_capture',
        captureBefore: fromUnixTime(1893800000),
        declineCode: null,
      },
      {
        paymentIntentId: 'pi_declined',
        status: 'requires_payment_method',
        captureBefore: fromUnixTime(created + (4 * 24 + 18) * 60 * 60),
        declineCode: 'insufficient_funds',
      },
    ])
  })

  it('maps a Stripe failure to a 502', async () => {
    paymentIntentsList.mockReturnValue({
      autoPagingToArray: vi.fn().mockRejectedValue(new Error('stripe down')),
    })

    await expect(service.findOutreachHolds(args)).rejects.toBeInstanceOf(
      BadGatewayException,
    )
  })
})

describe('StripeService.cancelSubscription', () => {
  let service: StripeService

  beforeEach(() => {
    service = new StripeService(
      {} as unknown as UsersService,
      createMockLogger(),
    )
  })

  it('cancels an active subscription', async () => {
    subscriptionsRetrieve.mockResolvedValue({
      id: 'sub_live',
      status: 'active',
    })
    subscriptionsCancel.mockResolvedValue({
      id: 'sub_live',
      status: 'canceled',
    })

    const result = await service.cancelSubscription('sub_live')

    expect(subscriptionsCancel).toHaveBeenCalledWith(
      'sub_live',
      {},
      { idempotencyKey: 'cancel-subscription-sub_live' },
    )
    expect(result).toMatchObject({ id: 'sub_live', status: 'canceled' })
  })

  // The status read above is a check against state a concurrent request can
  // change: two overlapping de-Pro clicks both retrieve `active`, so both reach
  // the cancel and the already-canceled branch never fires for the second one.
  // Only a key Stripe recognises as the same request makes that second cancel
  // replay instead of raising StripeInvalidRequestError, so what matters is that
  // the key is derived from the subscription rather than from the attempt.
  it('sends the same idempotency key for overlapping cancels of one subscription', async () => {
    subscriptionsRetrieve.mockResolvedValue({
      id: 'sub_live',
      status: 'active',
    })
    subscriptionsCancel.mockResolvedValue({
      id: 'sub_live',
      status: 'canceled',
    })

    await Promise.all([
      service.cancelSubscription('sub_live'),
      service.cancelSubscription('sub_live'),
    ])

    const keys = subscriptionsCancel.mock.calls.map(
      ([, , options]) => options?.idempotencyKey,
    )
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(1)
    expect(keys[0]).toBe('cancel-subscription-sub_live')
  })

  it('keys each subscription separately so one cancel cannot replay for another', async () => {
    subscriptionsRetrieve.mockImplementation((id: string) =>
      Promise.resolve({ id, status: 'active' }),
    )
    subscriptionsCancel.mockImplementation((id: string) =>
      Promise.resolve({ id, status: 'canceled' }),
    )

    await service.cancelSubscription('sub_one')
    await service.cancelSubscription('sub_two')

    const keys = subscriptionsCancel.mock.calls.map(
      ([, , options]) => options?.idempotencyKey,
    )
    expect(keys).toEqual([
      'cancel-subscription-sub_one',
      'cancel-subscription-sub_two',
    ])
  })

  // Race between a retried de-Pro click and the customer.subscription.deleted
  // webhook, or an out-of-band cancel from the Stripe dashboard, leaves the
  // sub already canceled. Cancel must NOT rethrow — otherwise the caller's DB
  // write is skipped and the campaign stays stuck as Pro (ENG-10660).
  it('is idempotent when the subscription is already canceled', async () => {
    subscriptionsRetrieve.mockResolvedValue({
      id: 'sub_gone',
      status: 'canceled',
    })

    const result = await service.cancelSubscription('sub_gone')

    expect(subscriptionsCancel).not.toHaveBeenCalled()
    expect(result).toMatchObject({ id: 'sub_gone', status: 'canceled' })
  })

  // The window neither of the guards above can close: the subscription reads
  // `active`, and is then canceled from the Stripe dashboard (or by an earlier
  // retry through another code path) before our cancel lands. That actor sends
  // none of our idempotency keys, so Stripe rejects the cancel on its merits.
  // Rethrowing would 502 and skip the caller's `isPro: false` write, leaving the
  // campaign stuck as Pro — the ENG-10660 symptom, reached by a third route.
  it('treats a cancel lost to an out-of-band cancel as success', async () => {
    subscriptionsRetrieve
      .mockResolvedValueOnce({ id: 'sub_live', status: 'active' })
      .mockResolvedValueOnce({ id: 'sub_live', status: 'canceled' })
    subscriptionsCancel.mockRejectedValue(
      new MockStripeError('No such active subscription'),
    )

    const result = await service.cancelSubscription('sub_live')

    expect(result).toMatchObject({ id: 'sub_live', status: 'canceled' })
  })

  // The status read is what makes the recovery above safe rather than hopeful.
  // "Invalid request" is broader than "already canceled", so a cancel that
  // failed for some other reason must not be reported as a cancel that
  // succeeded — that would clear the campaign's Pro flag while Stripe carried
  // on billing it, which is worse than the 502 it replaced.
  it('does not report success when the subscription is still live', async () => {
    subscriptionsRetrieve.mockResolvedValue({
      id: 'sub_live',
      status: 'active',
    })
    subscriptionsCancel.mockRejectedValue(new MockStripeError('nope'))

    await expect(service.cancelSubscription('sub_live')).rejects.toBeInstanceOf(
      BadGatewayException,
    )
  })

  // A stale pointer: details.subscriptionId still set, the subscription gone
  // from Stripe. De-Pro wants no subscription billing the campaign and there is
  // none, so failing here would block the admin over a subscription that cannot
  // charge anyone.
  it('treats a subscription Stripe has never heard of as already canceled', async () => {
    const missing = new MockStripeError('No such subscription')
    Object.assign(missing, { code: 'resource_missing' })
    subscriptionsRetrieve.mockRejectedValue(missing)

    await expect(service.cancelSubscription('sub_gone')).resolves.toBeNull()
    expect(subscriptionsCancel).not.toHaveBeenCalled()
  })

  // And only that code. Any other invalid-request failure is a real failure.
  it('still fails for an invalid request that is not a missing subscription', async () => {
    subscriptionsRetrieve.mockRejectedValue(new MockStripeError('bad request'))

    await expect(service.cancelSubscription('sub_live')).rejects.toBeInstanceOf(
      BadGatewayException,
    )
  })

  // What the recovery keys on is the status, not the error class, so a failure
  // of any class is recovered if the subscription did in fact stop — a
  // connection error raised after the cancel landed is the ordinary way that
  // happens, and 502ing over it would abandon a de-Pro that already succeeded.
  it('recovers any cancel failure that still left the subscription canceled', async () => {
    subscriptionsRetrieve
      .mockResolvedValueOnce({ id: 'sub_live', status: 'active' })
      .mockResolvedValueOnce({ id: 'sub_live', status: 'canceled' })
    subscriptionsCancel.mockRejectedValue(new Error('connection reset'))

    const result = await service.cancelSubscription('sub_live')

    expect(result).toMatchObject({ id: 'sub_live', status: 'canceled' })
  })

  it('still fails when the cancel fails and the subscription is untouched', async () => {
    subscriptionsRetrieve.mockResolvedValue({
      id: 'sub_live',
      status: 'active',
    })
    subscriptionsCancel.mockRejectedValue(new Error('stripe down'))

    await expect(service.cancelSubscription('sub_live')).rejects.toBeInstanceOf(
      BadGatewayException,
    )
  })

  it('maps a Stripe retrieve failure to a 502', async () => {
    subscriptionsRetrieve.mockRejectedValue(new Error('stripe down'))

    await expect(service.cancelSubscription('sub_live')).rejects.toBeInstanceOf(
      BadGatewayException,
    )
  })
})

const firstTimeBuyer = { ...proUser, metaData: null } as unknown as User

describe('StripeService.createCustomCheckoutSession', () => {
  let service: StripeService
  let setCustomerIdIfAbsent: ReturnType<typeof vi.fn>

  beforeEach(() => {
    setCustomerIdIfAbsent = vi.fn().mockResolvedValue(true)
    customersCreate.mockResolvedValue({ id: 'cus_new_checkout' })
    service = new StripeService(
      {
        setCustomerIdIfAbsent,
        findUser: vi.fn(),
      } as unknown as UsersService,
      createMockLogger(),
    )
  })

  // An email-only session minted a new Stripe customer per checkout, so one
  // payer's history was scattered across many customers.
  it('creates and stores a customer for a first-time buyer and pins it', async () => {
    sessionsCreate.mockResolvedValue({
      id: 'cs_test_first',
      client_secret: 'cs_test_first_secret',
      amount_total: 1092,
    })

    await service.createCustomCheckoutSession(firstTimeBuyer, {
      type: PaymentType.OUTREACH_PURCHASE,
      purchaseType: PurchaseType.TEXT,
      amount: 1092,
      productName: 'SMS Outreach',
      returnUrl: 'https://app.test/dashboard/purchase/complete',
    })

    expect(customersCreate).toHaveBeenCalledTimes(1)
    expect(setCustomerIdIfAbsent).toHaveBeenCalledWith(
      userId,
      'cus_new_checkout',
    )
    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.customer).toBe('cus_new_checkout')
    expect(args.customer_email).toBeUndefined()
    expect(args.customer_creation).toBeUndefined()
    expect(args.customer_update).toEqual({ name: 'auto', address: 'auto' })
  })

  it('pins the stored customer without creating one', async () => {
    sessionsCreate.mockResolvedValue({
      id: 'cs_test_stored',
      client_secret: 'cs_test_stored_secret',
      amount_total: 1092,
    })

    await service.createCustomCheckoutSession(proUser, {
      type: PaymentType.OUTREACH_PURCHASE,
      purchaseType: PurchaseType.TEXT,
      amount: 1092,
      productName: 'SMS Outreach',
      returnUrl: 'https://app.test/dashboard/purchase/complete',
    })

    expect(customersCreate).not.toHaveBeenCalled()
    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.customer).toBe(storedCustomerId)
  })

  // The admin campaign payments search and refund/dispute reads only see
  // the PaymentIntent, never the session.
  it('stamps the GP ids on the PaymentIntent', async () => {
    sessionsCreate.mockResolvedValue({
      id: 'cs_test_ids',
      client_secret: 'cs_test_ids_secret',
      amount_total: 1092,
    })

    await service.createCustomCheckoutSession(proUser, {
      type: PaymentType.OUTREACH_PURCHASE,
      purchaseType: PurchaseType.TEXT,
      amount: 1092,
      productName: 'SMS Outreach',
      returnUrl: 'https://app.test/dashboard/purchase/complete',
      metadata: {
        campaignId,
        organizationSlug: 'campaign-111',
        outreachId: 5,
      },
    })

    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.payment_intent_data.metadata).toEqual({
      userId: String(userId),
      campaignId: String(campaignId),
      organizationSlug: 'campaign-111',
      purchaseType: PurchaseType.TEXT,
    })
    expect(args.metadata).toMatchObject({
      userId: String(userId),
      campaignId: String(campaignId),
      outreachId: '5',
    })
  })

  it('leaves out the ids a Serve checkout does not have', async () => {
    sessionsCreate.mockResolvedValue({
      id: 'cs_test_serve',
      client_secret: 'cs_test_serve_secret',
      amount_total: 1092,
    })

    await service.createCustomCheckoutSession(proUser, {
      type: PaymentType.OUTREACH_PURCHASE,
      purchaseType: PurchaseType.SERVE_TEXT,
      amount: 1092,
      productName: 'SMS Outreach',
      returnUrl: 'https://app.test/dashboard/purchase/complete',
      metadata: { campaignId: undefined, organizationSlug: 'eo-org' },
    })

    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.payment_intent_data.metadata).toEqual({
      userId: String(userId),
      organizationSlug: 'eo-org',
      purchaseType: PurchaseType.SERVE_TEXT,
    })
  })

  // A bank debit completes checkout 'unpaid' and settles days later, which
  // stranded a candidate's paid text sends behind a deferred fulfillment
  // (2026-09-21). Only methods that confirm at checkout may be offered.
  it('offers only payment methods that confirm at checkout', async () => {
    sessionsCreate.mockResolvedValue({
      id: 'cs_test_one_time',
      client_secret: 'cs_test_one_time_secret',
      amount_total: 1092,
    })

    await service.createCustomCheckoutSession(proUser, {
      type: PaymentType.OUTREACH_PURCHASE,
      purchaseType: PurchaseType.TEXT,
      amount: 1092,
      productName: 'SMS Outreach',
      returnUrl: 'https://app.test/dashboard/purchase/complete',
    })

    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.payment_method_types).toEqual(['card', 'amazon_pay'])
  })

  it('requires a billing address and adds tax on top when collecting sales tax', async () => {
    sessionsCreate.mockResolvedValue({
      id: 'cs_test_tax',
      client_secret: 'cs_test_tax_secret',
      amount_total: 29900,
    })

    await service.createCustomCheckoutSession(proUser, {
      type: PaymentType.PLAN,
      purchaseType: PurchaseType.PLAN,
      amount: 29900,
      productName: 'Pro plan',
      returnUrl: 'https://app.test/dashboard/purchase/complete',
      collectSalesTax: true,
    })

    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.automatic_tax).toEqual({ enabled: true })
    expect(args.billing_address_collection).toBe('required')
    expect(args.shipping_address_collection).toBeUndefined()
    const priceData = args.line_items[0].price_data
    expect(priceData.tax_behavior).toBe('exclusive')
    expect(priceData.product_data.tax_code).toBe(PLAN_TAX_CODE)
  })

  it('leaves tax off a plan session that does not collect it', async () => {
    sessionsCreate.mockResolvedValue({
      id: 'cs_test_no_tax',
      client_secret: 'cs_test_no_tax_secret',
      amount_total: 29900,
    })

    await service.createCustomCheckoutSession(proUser, {
      type: PaymentType.PLAN,
      purchaseType: PurchaseType.PLAN,
      amount: 29900,
      productName: 'Pro plan',
      returnUrl: 'https://app.test/dashboard/purchase/complete',
    })

    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.automatic_tax).toBeUndefined()
    expect(args.billing_address_collection).toBeUndefined()
    const priceData = args.line_items[0].price_data
    expect(priceData.tax_behavior).toBeUndefined()
    expect(priceData.product_data.tax_code).toBeUndefined()
  })

  // Win SMS hold billing: the hold is created by authorizing the Checkout
  // Session's PaymentIntent with manual capture.
  it('authorizes a manual-capture hold when manualCapture is set, keeping receipt_email', async () => {
    sessionsCreate.mockResolvedValue({
      id: 'cs_test_hold',
      client_secret: 'cs_test_hold_secret',
      amount_total: 10500,
    })

    await service.createCustomCheckoutSession(proUser, {
      type: PaymentType.OUTREACH_PURCHASE,
      purchaseType: PurchaseType.TEXT,
      amount: 10500,
      productName: 'SMS Outreach',
      returnUrl: 'https://app.test/dashboard/purchase/complete',
      manualCapture: true,
    })

    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.payment_intent_data).toMatchObject({
      description: 'SMS Outreach',
      receipt_email: email,
      capture_method: 'manual',
    })
  })

  it('leaves capture automatic (no capture_method) when manualCapture is unset', async () => {
    sessionsCreate.mockResolvedValue({
      id: 'cs_test_auto',
      client_secret: 'cs_test_auto_secret',
      amount_total: 1092,
    })

    await service.createCustomCheckoutSession(proUser, {
      type: PaymentType.OUTREACH_PURCHASE,
      purchaseType: PurchaseType.TEXT,
      amount: 1092,
      productName: 'SMS Outreach',
      returnUrl: 'https://app.test/dashboard/purchase/complete',
    })

    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.payment_intent_data.receipt_email).toBe(email)
    expect(args.payment_intent_data.capture_method).toBeUndefined()
    expect(args.payment_intent_data.description).toBe('SMS Outreach')
  })
})

describe('StripeService.createCustomCheckoutSession for plans', () => {
  let service: StripeService

  beforeEach(() => {
    service = new StripeService(
      {
        setCustomerIdIfAbsent: vi.fn().mockResolvedValue(true),
        findUser: vi.fn(),
      } as unknown as UsersService,
      createMockLogger(),
    )
    sessionsCreate.mockResolvedValue({
      id: 'cs_plan',
      client_secret: 'cs_plan_secret',
      amount_total: 29900,
    })
  })

  const planPayload = {
    type: PaymentType.OUTREACH_PURCHASE,
    purchaseType: PurchaseType.PLAN,
    amount: 29900,
    productName: 'Pro plan',
    returnUrl: 'https://app.test/dashboard/purchase/complete',
  }

  it('offers Afterpay and an invoice, on a customer made before the session', async () => {
    customersCreate.mockResolvedValue({ id: 'cus_plan_buyer' })

    await service.createCustomCheckoutSession(firstTimeBuyer, planPayload)

    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(args.payment_method_types).toEqual(['card', 'afterpay_clearpay'])
    expect(args.customer).toBe('cus_plan_buyer')
    expect(args.customer_creation).toBeUndefined()
    expect(args.invoice_creation).toEqual({ enabled: true })
  })

  it('reuses the stored customer instead of creating one', async () => {
    await service.createCustomCheckoutSession(proUser, planPayload)

    const args = firstOrThrow(sessionsCreate.mock.calls)[0]
    expect(customersCreate).not.toHaveBeenCalled()
    expect(args.customer).toBe(storedCustomerId)
    expect(args.customer_creation).toBeUndefined()
    expect(args.invoice_creation).toEqual({ enabled: true })
  })

  it.each([
    PurchaseType.TEXT,
    PurchaseType.POLL,
    PurchaseType.DOMAIN_REGISTRATION,
  ])(
    'keeps %s on card and Amazon Pay with no invoice',
    async (purchaseType) => {
      await service.createCustomCheckoutSession(proUser, {
        ...planPayload,
        purchaseType,
      })

      const args = firstOrThrow(sessionsCreate.mock.calls)[0]
      expect(args.payment_method_types).toEqual(['card', 'amazon_pay'])
      expect(args.invoice_creation).toBeUndefined()
      expect(args.customer_creation).toBeUndefined()
    },
  )
})

describe('StripeService.searchPaymentIntentsByCampaign', () => {
  let service: StripeService

  beforeEach(() => {
    paymentIntentsSearch.mockReset()
    service = new StripeService(
      {} as unknown as UsersService,
      createMockLogger(),
    )
  })

  it('follows the pages until Stripe has no more', async () => {
    paymentIntentsSearch
      .mockResolvedValueOnce({
        data: [{ id: 'pi_1' }],
        has_more: true,
        next_page: 'page_2',
      })
      .mockResolvedValueOnce({
        data: [{ id: 'pi_2' }],
        has_more: false,
        next_page: null,
      })

    const found = await service.searchPaymentIntentsByCampaign(campaignId, 3)

    expect(found.intents.map(({ id }) => id)).toEqual(['pi_1', 'pi_2'])
    expect(found.hasMore).toBe(false)
    const [first, second] = paymentIntentsSearch.mock.calls.map(
      ([params]) => params,
    )
    expect(first).toEqual({
      query: `metadata['campaignId']:'${campaignId}'`,
      limit: 100,
    })
    expect(second).toMatchObject({ page: 'page_2' })
  })

  it('stops at the page cap and says there is more', async () => {
    paymentIntentsSearch.mockResolvedValue({
      data: [{ id: 'pi_page' }],
      has_more: true,
      next_page: 'page_next',
    })

    const found = await service.searchPaymentIntentsByCampaign(campaignId, 2)

    expect(paymentIntentsSearch).toHaveBeenCalledTimes(2)
    expect(found.intents).toHaveLength(2)
    expect(found.hasMore).toBe(true)
  })
})

describe('StripeService.regeneratePromotionCode', () => {
  let service: StripeService
  const spent = {
    id: 'promo_spent',
    code: 'ONETIME50',
    active: false,
    expires_at: null,
    customer: null,
    metadata: { campaignId: '9' },
    restrictions: {
      first_time_transaction: false,
      minimum_amount: 500,
      minimum_amount_currency: 'usd',
    },
    promotion: { type: 'coupon', coupon: 'co_1' },
  }

  beforeEach(() => {
    promoCodesRetrieve.mockReset()
    promoCodesCreate.mockReset()
    service = new StripeService(
      {} as unknown as UsersService,
      createMockLogger(),
    )
  })

  it('mints a single-use replacement with the same code, coupon and restrictions', async () => {
    promoCodesRetrieve.mockResolvedValue(spent)
    promoCodesCreate.mockResolvedValue({ id: 'promo_new' })

    const result = await service.regeneratePromotionCode('promo_spent')

    expect(result).toEqual({ id: 'promo_new' })
    expect(promoCodesCreate).toHaveBeenCalledWith({
      promotion: { type: 'coupon', coupon: 'co_1' },
      code: 'ONETIME50',
      max_redemptions: 1,
      restrictions: {
        first_time_transaction: false,
        minimum_amount: 500,
        minimum_amount_currency: 'usd',
      },
      metadata: { campaignId: '9', restoredFrom: 'promo_spent' },
    })
  })

  it('drops first-purchase-only from the spent code so a paid customer can use it', async () => {
    promoCodesRetrieve.mockResolvedValue({
      ...spent,
      restrictions: { first_time_transaction: true },
    })
    promoCodesCreate.mockResolvedValue({ id: 'promo_new' })

    await service.regeneratePromotionCode('promo_spent')

    expect(promoCodesCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        restrictions: { first_time_transaction: false },
      }),
    )
  })

  it('does nothing when the code is still active', async () => {
    promoCodesRetrieve.mockResolvedValue({ ...spent, active: true })

    expect(await service.regeneratePromotionCode('promo_spent')).toBeNull()
    expect(promoCodesCreate).not.toHaveBeenCalled()
  })

  it('does nothing when the code has already expired', async () => {
    promoCodesRetrieve.mockResolvedValue({ ...spent, expires_at: 1_000 })

    expect(await service.regeneratePromotionCode('promo_spent')).toBeNull()
    expect(promoCodesCreate).not.toHaveBeenCalled()
  })

  it('surfaces a Stripe failure as a 502', async () => {
    promoCodesRetrieve.mockRejectedValue(new Error('boom'))

    await expect(
      service.regeneratePromotionCode('promo_spent'),
    ).rejects.toBeInstanceOf(BadGatewayException)
  })
})
