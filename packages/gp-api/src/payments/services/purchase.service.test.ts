import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { Test, TestingModule } from '@nestjs/testing'
import { Campaign, CampaignPlanLevel, User } from '../../generated/prisma'
import { PinoLogger } from 'nestjs-pino'
import { StripeService } from 'src/vendors/stripe/services/stripe.service'
import { FeaturesService } from '@/features/services/features.service'
import Stripe from 'stripe'
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockedFunction,
} from 'vitest'
import {
  CheckoutSessionPostPurchaseHandler,
  PurchaseHandler,
  PurchaseType,
} from '../purchase.types'
import { PaymentType } from '../payments.types'
import {
  PurchaseService,
  type CompleteCheckoutSessionCaller,
} from './purchase.service'
import { WebhookRedeliveryRequestedException } from '@/exceptions/webhookRedelivery.exception'

// Helper to create mock Stripe Response objects
const mockStripeLastResponse = {
  headers: {},
  requestId: 'req_test',
  statusCode: 200,
}

function mockCheckoutSession(
  overrides: Partial<Stripe.Checkout.Session>,
): Stripe.Response<Stripe.Checkout.Session> {
  return {
    id: 'cs_test',
    object: 'checkout.session',
    status: 'complete',
    payment_status: 'paid',
    metadata: {},
    ...overrides,
    lastResponse: mockStripeLastResponse,
  } as Stripe.Response<Stripe.Checkout.Session>
}

function mockPaymentIntent(
  overrides: Partial<Stripe.PaymentIntent>,
): Stripe.Response<Stripe.PaymentIntent> {
  return {
    id: 'pi_test',
    object: 'payment_intent',
    metadata: {},
    ...overrides,
    lastResponse: mockStripeLastResponse,
  } as Stripe.Response<Stripe.PaymentIntent>
}

describe('PurchaseService', () => {
  let service: PurchaseService
  let mockStripeService: {
    createCustomCheckoutSession: MockedFunction<
      StripeService['createCustomCheckoutSession']
    >
    retrieveCheckoutSession: MockedFunction<
      StripeService['retrieveCheckoutSession']
    >
    retrievePaymentIntent: MockedFunction<
      StripeService['retrievePaymentIntent']
    >
    updatePaymentIntentMetadata: MockedFunction<
      StripeService['updatePaymentIntentMetadata']
    >
  }
  let mockCheckoutSessionPostPurchaseHandler: MockedFunction<
    CheckoutSessionPostPurchaseHandler<unknown>
  >

  const mockUser: User = {
    id: 1,
    email: 'test@example.com',
    firstName: 'Test',
    lastName: 'User',
    name: 'Test User',
    phone: '1234567890',
    zip: '12345',
    createdAt: new Date(),
    updatedAt: new Date(),
    avatar: null,
    password: null,
    hasPassword: false,
    metaData: null,
    passwordResetToken: null,
    clerkId: 'user_test',
    personId: null,
    residentPersonId: null,
    peerlyAgentId: null,
  }

  const mockCampaign: Campaign = {
    id: 111,
    organizationSlug: 'campaign-111',
    slug: 'test-campaign',
    createdAt: new Date(),
    updatedAt: new Date(),
    isActive: true,
    isVerified: true,
    isPro: true,
    isDemo: false,
    didWin: null,
    votesReceived: null,
    primaryResult: null,
    ballotStatus: null,
    signupGoal: null,
    dateVerified: null,
    tier: null,
    formattedAddress: null,
    placeId: null,
    campaignEmail: null,
    data: {},
    details: {},
    vendorTsData: {},
    userId: 1,
    canDownloadFederal: false,
    completedTaskIds: [],
    hasFreeTextsOffer: true,
    freeTextsOfferRedeemedAt: null,
    plan: CampaignPlanLevel.free,
    planPricingModel: null,
    planPaidAt: null,
    planEndsAtOverride: null,
    planEndedAt: null,
    outreachCreditCents: 0,
    legacyTrackerRunCreatedAt: null,
    raceOpponentCollectionClaimedAt: null,
    raceOpponentCollectionRunId: null,
  }

  // Defaults OFF (pre-feature behavior, matching the old env var's default);
  // the hold-billing tests below flip it to true per-call.
  const mockIsFeatureEnabled = vi.fn()

  beforeEach(async () => {
    mockStripeService = {
      createCustomCheckoutSession: vi.fn(),
      retrieveCheckoutSession: vi.fn(),
      retrievePaymentIntent: vi.fn(),
      updatePaymentIntentMetadata: vi.fn(),
    }
    mockIsFeatureEnabled.mockReset().mockResolvedValue(false)

    mockCheckoutSessionPostPurchaseHandler = vi.fn().mockResolvedValue({
      success: true,
    })

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PurchaseService,
        { provide: PinoLogger, useValue: createMockLogger() },
        {
          provide: StripeService,
          useValue: mockStripeService,
        },
        {
          provide: FeaturesService,
          useValue: { isFeatureEnabled: mockIsFeatureEnabled },
        },
      ],
    }).compile()

    service = module.get<PurchaseService>(PurchaseService)
  })

  describe('createCheckoutSession', () => {
    it('should create a checkout session with promo codes enabled', async () => {
      // Arrange
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(5000), // $50.00 in cents
        getProductName: vi.fn().mockReturnValue('SMS Outreach - 500 texts'),
        getProductDescription: vi
          .fn()
          .mockReturnValue('Send 500 text messages'),
      }
      service.registerPurchaseHandler(PurchaseType.TEXT, mockHandler)

      mockStripeService.createCustomCheckoutSession.mockResolvedValue({
        id: 'cs_test_abc123',
        clientSecret: 'cs_secret_xyz',
        amount: 50,
      })

      // Act
      const result = await service.createCheckoutSession({
        user: mockUser,
        dto: {
          type: PurchaseType.TEXT,
          metadata: {
            contactCount: 500,
          },
        },
        metadata: { campaignId: mockCampaign.id },
      })

      // Assert
      expect(
        mockStripeService.createCustomCheckoutSession,
      ).toHaveBeenCalledWith(
        mockUser,
        expect.objectContaining({
          purchaseType: PurchaseType.TEXT,
          amount: 5000,
          productName: 'SMS Outreach - 500 texts',
          productDescription: 'Send 500 text messages',
          allowPromoCodes: true,
          metadata: expect.objectContaining({
            contactCount: 500,
            campaignId: 111,
          }),
        }),
      )
      expect(result.id).toBe('cs_test_abc123')
      expect(result.clientSecret).toBe('cs_secret_xyz')
      // Named after pricing, with the amount, so it can say what was bought.
      expect(mockHandler.getProductName).toHaveBeenCalledWith(
        expect.objectContaining({ contactCount: 500, campaignId: 111 }),
        5000,
      )
    })

    // Win SMS hold billing: a p2p TEXT checkout under the flag asks the Stripe
    // layer to authorize a manual-capture hold instead of charging.
    it('requests a manual-capture hold for a Win p2p checkout when the flag is on', async () => {
      mockIsFeatureEnabled.mockResolvedValue(true)
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(10500),
        getProductName: vi.fn().mockReturnValue('SMS Outreach'),
      }
      service.registerPurchaseHandler(PurchaseType.TEXT, mockHandler)
      mockStripeService.createCustomCheckoutSession.mockResolvedValue({
        id: 'cs_hold',
        clientSecret: 'cs_hold_secret',
        amount: 105,
      })

      const result = await service.createCheckoutSession({
        user: mockUser,
        dto: {
          type: PurchaseType.TEXT,
          metadata: { contactCount: 3000, outreachType: 'p2p' },
        },
        metadata: { campaignId: mockCampaign.id },
      })

      expect(result.isHold).toBe(true)
      // A hold takes promo codes like any checkout, and the session carries
      // the hold decision for a code that leaves it no PaymentIntent.
      expect(
        mockStripeService.createCustomCheckoutSession,
      ).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          manualCapture: true,
          allowPromoCodes: true,
          metadata: expect.objectContaining({ winSmsHoldBilling: 'true' }),
        }),
      )
      // ENTRY: evaluated once for the paying user against the managed flag,
      // and threaded into calculateAmount's metadata (the SAME value reused
      // for manualCapture above — never a second read).
      expect(mockIsFeatureEnabled).toHaveBeenCalledWith({
        user: mockUser,
        feature: 'win_sms_hold_billing',
      })
      expect(mockHandler.calculateAmount).toHaveBeenCalledWith(
        expect.objectContaining({ winSmsHoldBillingEnabled: true }),
      )
    })

    it('leaves a Win p2p checkout on immediate capture when the flag is off', async () => {
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(10500),
        getProductName: vi.fn().mockReturnValue('SMS Outreach'),
      }
      service.registerPurchaseHandler(PurchaseType.TEXT, mockHandler)
      mockStripeService.createCustomCheckoutSession.mockResolvedValue({
        id: 'cs_auto',
        clientSecret: 'cs_auto_secret',
        amount: 105,
      })

      const result = await service.createCheckoutSession({
        user: mockUser,
        dto: {
          type: PurchaseType.TEXT,
          // A client cannot mark its own checkout a hold.
          metadata: {
            contactCount: 3000,
            outreachType: 'p2p',
            winSmsHoldBilling: 'true',
          },
        },
        metadata: { campaignId: mockCampaign.id },
      })

      expect(result.isHold).toBe(false)

      // An immediate-capture checkout keeps promo-code support.
      expect(
        mockStripeService.createCustomCheckoutSession,
      ).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          manualCapture: false,
          allowPromoCodes: true,
          metadata: expect.objectContaining({ winSmsHoldBilling: undefined }),
        }),
      )
    })

    it('does not request a hold for a non-p2p TEXT checkout even when the flag is on', async () => {
      mockIsFeatureEnabled.mockResolvedValue(true)
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(3500),
        getProductName: vi.fn().mockReturnValue('SMS Outreach'),
      }
      service.registerPurchaseHandler(PurchaseType.TEXT, mockHandler)
      mockStripeService.createCustomCheckoutSession.mockResolvedValue({
        id: 'cs_text',
        clientSecret: 'cs_text_secret',
        amount: 35,
      })

      await service.createCheckoutSession({
        user: mockUser,
        dto: {
          type: PurchaseType.TEXT,
          metadata: { contactCount: 1000, outreachType: 'text' },
        },
        metadata: { campaignId: mockCampaign.id },
      })

      expect(
        mockStripeService.createCustomCheckoutSession,
      ).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ manualCapture: false }),
      )
      // Scoped BEFORE the Amplitude round-trip: a non-p2p TEXT checkout never
      // even evaluates the flag.
      expect(mockIsFeatureEnabled).not.toHaveBeenCalled()
    })

    // getPaymentType's default branch THROWS, so an unmapped PurchaseType
    // makes checkout 500 with an error that mentions neither Serve nor SMS.
    // This pins the mapping rather than the handler.
    it('maps SERVE_TEXT to the outreach_purchase payment type', async () => {
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(3500),
        getProductName: vi.fn().mockReturnValue('Constituent text messages'),
      }
      service.registerPurchaseHandler(PurchaseType.SERVE_TEXT, mockHandler)

      mockStripeService.createCustomCheckoutSession.mockResolvedValue({
        id: 'cs_test_serve_sms',
        clientSecret: 'cs_secret_serve_sms',
        amount: 35,
      })

      await service.createCheckoutSession({
        user: mockUser,
        dto: {
          type: PurchaseType.SERVE_TEXT,
          metadata: { outreachId: 42, organizationSlug: 'town-of-example' },
        },
        metadata: { organizationSlug: 'town-of-example' },
      })

      expect(
        mockStripeService.createCustomCheckoutSession,
      ).toHaveBeenCalledWith(
        mockUser,
        expect.objectContaining({
          type: PaymentType.OUTREACH_PURCHASE,
          purchaseType: PurchaseType.SERVE_TEXT,
          amount: 3500,
          productName: 'Constituent text messages',
        }),
      )
    })

    it('should throw error when no handler is registered', async () => {
      // Act & Assert
      await expect(
        service.createCheckoutSession({
          user: mockUser,
          dto: {
            type: PurchaseType.TEXT,
            metadata: {},
          },
          metadata: {},
        }),
      ).rejects.toThrow('No handler found for purchase type: TEXT')
    })

    it('should use default product name when handler does not provide one', async () => {
      // Arrange
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(2500),
        // No getProductName provided
      }
      service.registerPurchaseHandler(PurchaseType.POLL, mockHandler)

      mockStripeService.createCustomCheckoutSession.mockResolvedValue({
        id: 'cs_test_poll',
        clientSecret: 'cs_secret_poll',
        amount: 25,
      })

      // Act
      await service.createCheckoutSession({
        user: mockUser,
        dto: {
          type: PurchaseType.POLL,
          metadata: { pollId: 123 },
        },
        metadata: {},
      })

      // Assert: Should use default product name
      expect(
        mockStripeService.createCustomCheckoutSession,
      ).toHaveBeenCalledWith(
        mockUser,
        expect.objectContaining({
          productName: 'Poll Credits',
        }),
      )
    })

    it('should skip Stripe and defer post-purchase handler when amount is 0', async () => {
      // Arrange: Handler returns zero amount (free texts offer covers all)
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(0),
        getProductName: vi.fn().mockReturnValue('SMS Outreach'),
      }
      service.registerPurchaseHandler(PurchaseType.TEXT, mockHandler)
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      // Act
      const result = await service.createCheckoutSession({
        user: mockUser,
        dto: {
          type: PurchaseType.TEXT,
          metadata: {
            contactCount: 298,
            campaignId: 111,
          },
        },
        metadata: { campaignId: mockCampaign.id },
      })

      // Assert: Should NOT call Stripe
      expect(
        mockStripeService.createCustomCheckoutSession,
      ).not.toHaveBeenCalled()

      // Assert: Should return synthetic response
      expect(result.id).toMatch(/^free_\d+_1$/)
      expect(result.clientSecret).toBe('')
      expect(result.amount).toBe(0)
      expect(result.isHold).toBe(false)

      // Assert: Should NOT execute post-purchase handler during session creation
      // Post-purchase is deferred to completeFreePurchase() when user explicitly confirms
      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
    })

    it('should return synthetic free_ session ID for zero-amount checkout without calling handler', async () => {
      // Arrange: The zero-amount path generates a synthetic free_ session ID.
      // Post-purchase handler is NOT called here — it's deferred to completeFreePurchase.
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(0),
      }
      service.registerPurchaseHandler(PurchaseType.TEXT, mockHandler)
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      // Act
      const result = await service.createCheckoutSession({
        user: mockUser,
        dto: {
          type: PurchaseType.TEXT,
          metadata: { contactCount: 200 },
        },
        metadata: {},
      })

      // Assert: Session ID must start with free_ prefix
      expect(result.id).toMatch(/^free_/)
      expect(result.clientSecret).toBe('')
      expect(result.amount).toBe(0)

      // Assert: Handler is NOT called during session creation
      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
    })

    it('should reject invalid purchase types', async () => {
      // Arrange: This covers the CodeQL "unvalidated dynamic method call" alert
      // where dto.type was used to look up handlers without validation
      await expect(
        service.createCheckoutSession({
          user: mockUser,
          dto: {
            type: 'INVALID_TYPE' as PurchaseType,
            metadata: {},
          },
          metadata: {},
        }),
      ).rejects.toThrow('Invalid purchase type: INVALID_TYPE')
    })

    it('should not call post-purchase handler on zero-amount checkout (deferred to confirmation)', async () => {
      // Arrange
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(0),
      }
      const failingHandler = vi
        .fn()
        .mockRejectedValue(new Error('Failed to redeem free texts'))
      service.registerPurchaseHandler(PurchaseType.TEXT, mockHandler)
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        failingHandler,
      )

      // Act: Should NOT throw because post-purchase handler is not called
      const result = await service.createCheckoutSession({
        user: mockUser,
        dto: {
          type: PurchaseType.TEXT,
          metadata: { contactCount: 100 },
        },
        metadata: { campaignId: mockCampaign.id },
      })

      // Assert: Should return synthetic response without calling handler
      expect(result.amount).toBe(0)
      expect(failingHandler).not.toHaveBeenCalled()
    })
  })

  describe('failCheckoutSession', () => {
    it('dispatches to the payment-failed handler registered for the type', async () => {
      const handler = vi.fn().mockResolvedValue(undefined)
      service.registerCheckoutSessionPaymentFailedHandler(
        PurchaseType.TEXT,
        handler,
      )
      const session = mockCheckoutSession({
        id: 'cs_failed',
        metadata: {
          purchaseType: PurchaseType.TEXT,
          outreachId: '42',
          campaignId: '111',
        },
      })

      await service.failCheckoutSession(session)

      expect(handler).toHaveBeenCalledExactlyOnceWith(
        'cs_failed',
        session.metadata,
      )
    })

    it('is a no-op for a purchase type with nothing to unwind', async () => {
      const session = mockCheckoutSession({
        id: 'cs_failed',
        metadata: { purchaseType: PurchaseType.POLL },
      })

      await expect(
        service.failCheckoutSession(session),
      ).resolves.toBeUndefined()
    })
  })

  describe('completeCheckoutSession', () => {
    it('should complete checkout session and run post-purchase handler', async () => {
      // Arrange
      const sessionId = 'cs_test_complete'
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_intent: 'pi_test_payment',
          metadata: {
            purchaseType: PurchaseType.TEXT,
            contactCount: '500',
            userId: '1',
          },
        }),
      )

      mockStripeService.retrievePaymentIntent.mockResolvedValue(
        mockPaymentIntent({
          id: 'pi_test_payment',
          metadata: {}, // No postPurchaseCompletedAt - not yet processed
        }),
      )

      mockStripeService.updatePaymentIntentMetadata.mockResolvedValue(
        mockPaymentIntent({}),
      )

      // Act
      const result = await service.completeCheckoutSession({
        checkoutSessionId: sessionId,
      })

      // Assert
      expect(result.alreadyProcessed).toBe(false)
      expect(mockCheckoutSessionPostPurchaseHandler).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({
          purchaseType: PurchaseType.TEXT,
          contactCount: '500',
        }),
      )
      // Should mark as processed after handler succeeds
      expect(
        mockStripeService.updatePaymentIntentMetadata,
      ).toHaveBeenCalledWith(
        'pi_test_payment',
        expect.objectContaining({
          postPurchaseCompletedAt: expect.any(String),
        }),
      )
    })

    it('uses the prefetched session and skips the Stripe re-fetch', async () => {
      const sessionId = 'cs_prefetched'
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      const prefetched = mockCheckoutSession({
        id: sessionId,
        status: 'complete',
        payment_status: 'paid',
        payment_intent: 'pi_prefetched',
        metadata: { purchaseType: PurchaseType.TEXT, userId: '1' },
      })

      mockStripeService.retrievePaymentIntent.mockResolvedValue(
        mockPaymentIntent({ id: 'pi_prefetched', metadata: {} }),
      )
      mockStripeService.updatePaymentIntentMetadata.mockResolvedValue(
        mockPaymentIntent({}),
      )

      const result = await service.completeCheckoutSession(
        { checkoutSessionId: sessionId },
        prefetched,
      )

      expect(result.alreadyProcessed).toBe(false)
      expect(mockStripeService.retrieveCheckoutSession).not.toHaveBeenCalled()
      expect(mockCheckoutSessionPostPurchaseHandler).toHaveBeenCalled()
    })

    it('defers fulfillment when payment is not yet confirmed', async () => {
      const sessionId = 'cs_test_unpaid'
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_status: 'unpaid',
          payment_intent: 'pi_test_payment',
          metadata: {
            purchaseType: PurchaseType.TEXT,
            userId: '1',
          },
        }),
      )

      const result = await service.completeCheckoutSession({
        checkoutSessionId: sessionId,
      })

      expect(result.alreadyProcessed).toBe(false)
      expect(result.deferred).toBe(true)
      expect(result.result).toBeUndefined()
      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
      // The live PI IS read (to durably check capture_method, never a flag) —
      // it comes back with no capture_method (the mock's default), so this
      // correctly falls through to the ACH-style defer below.
      expect(mockStripeService.retrievePaymentIntent).toHaveBeenCalledWith(
        'pi_test_payment',
      )
      expect(
        mockStripeService.updatePaymentIntentMetadata,
      ).not.toHaveBeenCalled()
    })

    // A Win SMS hold completes the session 'unpaid' (funds authorized, not
    // captured). Unlike ACH, it is ready to fulfill now, so it must NOT defer.
    // Detected off the live PI's capture_method — NOT a flag read, and NOT
    // reset between this call and session-creation — so a flag flip after
    // entry can never make an already-placed hold fall through to the ACH
    // deferral below (which would strand it: a manual-capture hold has no
    // async_payment_succeeded follow-up to ever retrigger fulfillment).
    it('fulfills an unpaid session whose PI is an authorized manual-capture hold', async () => {
      const sessionId = 'cs_test_hold_unpaid'
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_status: 'unpaid',
          payment_intent: 'pi_hold',
          metadata: { purchaseType: PurchaseType.TEXT, userId: '1' },
        }),
      )
      mockStripeService.retrievePaymentIntent.mockResolvedValue(
        mockPaymentIntent({
          id: 'pi_hold',
          status: 'requires_capture',
          capture_method: 'manual',
        }),
      )

      const result = await service.completeCheckoutSession({
        checkoutSessionId: sessionId,
      })

      expect(result.deferred).toBeUndefined()
      expect(mockCheckoutSessionPostPurchaseHandler).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ purchaseType: PurchaseType.TEXT }),
      )
      // NO-STRAND GUARANTEE: this suite's FeaturesService mock defaults to
      // OFF (see beforeEach) and is never flipped on here — proving the
      // fulfillment above happened WITHOUT consulting the flag at all.
      expect(mockIsFeatureEnabled).not.toHaveBeenCalled()
    })

    // A manual-capture hold has no async follow-up event, so deferring would
    // strand the send forever. While the PI is not yet requires_capture, THROW
    // (not defer) so checkout.session.completed redelivers and fulfills once the
    // synchronous authorization lands. The throw is typed so its reply carries a
    // retry hint (ENG-11887): that is what keeps the deliberate 500 out of the
    // route alert on /v1/payments/events, so the type is part of the contract,
    // not an implementation detail. The hint is narrower than the throw: only a
    // caller that redelivers and a state a redelivery can change get it.
    const pendingHoldAttempt = async ({
      status,
      caller,
    }: {
      status: Stripe.PaymentIntent.Status
      caller?: CompleteCheckoutSessionCaller
    }) => {
      const sessionId = `cs_test_hold_${status}_${caller ?? 'default'}`
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_status: 'unpaid',
          payment_intent: 'pi_pending',
          metadata: { purchaseType: PurchaseType.TEXT, userId: '1' },
        }),
      )
      mockStripeService.retrievePaymentIntent.mockResolvedValue(
        mockPaymentIntent({
          id: 'pi_pending',
          status,
          capture_method: 'manual',
        }),
      )

      return service
        .completeCheckoutSession({ checkoutSessionId: sessionId }, undefined, {
          caller,
        })
        .catch((error: unknown) => error)
    }

    it('marks a transient hold for a webhook redelivery', async () => {
      const thrown = await pendingHoldAttempt({
        status: 'processing',
        caller: 'stripe-webhook',
      })

      expect(thrown).toBeInstanceOf(WebhookRedeliveryRequestedException)
      // The message is kept word for word: operators grep for the guard, and the
      // page that diagnosed this one quoted it.
      expect((thrown as Error).message).toMatch(/not yet authorized/)
      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
    })

    it('keeps the client redirect paging: it does not redeliver, so its 500 is a fault', async () => {
      const thrown = await pendingHoldAttempt({
        status: 'processing',
        caller: 'client-redirect',
      })

      expect(thrown).toBeInstanceOf(Error)
      expect(thrown).not.toBeInstanceOf(WebhookRedeliveryRequestedException)
      expect((thrown as Error).message).toMatch(/does not redeliver/)
      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
    })

    it('does not hint the default caller, which is the client redirect', async () => {
      const thrown = await pendingHoldAttempt({ status: 'processing' })

      expect(thrown).not.toBeInstanceOf(WebhookRedeliveryRequestedException)
      expect((thrown as Error).message).toMatch(/does not redeliver/)
    })

    it('keeps a terminal hold paging even from the webhook: no redelivery can fix it', async () => {
      const thrown = await pendingHoldAttempt({
        status: 'canceled',
        caller: 'stripe-webhook',
      })

      expect(thrown).toBeInstanceOf(Error)
      expect(thrown).not.toBeInstanceOf(WebhookRedeliveryRequestedException)
      expect((thrown as Error).message).toMatch(/can never be authorized/)
      expect((thrown as Error).message).toMatch(/canceled/)
      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
    })

    // A genuine delayed-notification (ACH) session is a non-hold unpaid session:
    // it must keep deferring (an async_payment_succeeded re-enters later), never
    // throw. Flag off keeps it out of the hold branch entirely.
    it('still defers a non-hold (automatic-capture, e.g. ACH) unpaid session, never throws', async () => {
      const sessionId = 'cs_test_ach_unpaid'
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_status: 'unpaid',
          payment_intent: 'pi_ach',
          metadata: { purchaseType: PurchaseType.TEXT, userId: '1' },
        }),
      )
      mockStripeService.retrievePaymentIntent.mockResolvedValue(
        mockPaymentIntent({
          id: 'pi_ach',
          status: 'processing',
          capture_method: 'automatic',
        }),
      )

      const result = await service.completeCheckoutSession({
        checkoutSessionId: sessionId,
      })

      expect(result.deferred).toBe(true)
      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
      // The live PI IS read (durable capture_method check, not a flag) — an
      // automatic-capture PI correctly still defers like any other ACH-style
      // pending payment.
      expect(mockStripeService.retrievePaymentIntent).toHaveBeenCalledWith(
        'pi_ach',
      )
    })

    // manualCapture is only ever set for PurchaseType.TEXT at session
    // creation, so no other purchase type can ever carry a manual-capture
    // PI — checking capture_method for a domain/poll/pro-plan purchase would
    // be a wasted Stripe round trip and a new failure mode (a transient read
    // error throwing instead of deferring) for every ACH-paid purchase of
    // every other type.
    it('defers a non-TEXT unpaid session (e.g. an ACH-paid domain) without reading the PI at all', async () => {
      const sessionId = 'cs_test_domain_unpaid'
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.DOMAIN_REGISTRATION,
        mockCheckoutSessionPostPurchaseHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_status: 'unpaid',
          payment_intent: 'pi_domain_ach',
          metadata: {
            purchaseType: PurchaseType.DOMAIN_REGISTRATION,
            userId: '1',
          },
        }),
      )

      const result = await service.completeCheckoutSession({
        checkoutSessionId: sessionId,
      })

      expect(result.deferred).toBe(true)
      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
      expect(mockStripeService.retrievePaymentIntent).not.toHaveBeenCalled()
    })

    it('fulfills a session a promotion code covered in full', async () => {
      // Stripe completes a $0 session with payment_status
      // no_payment_required and no PaymentIntent; there is nothing to wait
      // for, so deferring it would leave the purchase unfulfilled forever.
      const sessionId = 'cs_test_full_promo'
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_status: 'no_payment_required',
          payment_intent: null,
          amount_total: 0,
          metadata: {
            purchaseType: PurchaseType.TEXT,
            userId: '1',
          },
        }),
      )

      const result = await service.completeCheckoutSession({
        checkoutSessionId: sessionId,
      })

      expect(result.deferred).toBeUndefined()
      expect(result.alreadyProcessed).toBe(false)
      expect(mockCheckoutSessionPostPurchaseHandler).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ purchaseType: PurchaseType.TEXT }),
      )
      expect(mockStripeService.retrievePaymentIntent).not.toHaveBeenCalled()
      expect(
        mockStripeService.updatePaymentIntentMetadata,
      ).not.toHaveBeenCalled()
    })

    it('should skip handler if already processed (idempotency)', async () => {
      // Arrange
      const sessionId = 'cs_test_already_done'
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_intent: 'pi_test_payment',
          metadata: {
            purchaseType: PurchaseType.TEXT,
          },
        }),
      )

      mockStripeService.retrievePaymentIntent.mockResolvedValue(
        mockPaymentIntent({
          id: 'pi_test_payment',
          metadata: {
            postPurchaseCompletedAt: '2024-01-15T10:00:00.000Z', // Already processed!
          },
        }),
      )

      // Act
      const result = await service.completeCheckoutSession({
        checkoutSessionId: sessionId,
      })

      // Assert
      expect(result.alreadyProcessed).toBe(true)
      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
      expect(
        mockStripeService.updatePaymentIntentMetadata,
      ).not.toHaveBeenCalled()
    })

    it('should throw if session is not complete', async () => {
      // Arrange
      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: 'cs_test_incomplete',
          status: 'open', // Not complete
          metadata: {},
        }),
      )

      // Act & Assert
      await expect(
        service.completeCheckoutSession({
          checkoutSessionId: 'cs_test_incomplete',
        }),
      ).rejects.toThrow('Checkout session not completed: open')
    })

    it('should throw if no purchase type in metadata', async () => {
      // Arrange
      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: 'cs_test_no_type',
          status: 'complete',
          payment_intent: 'pi_test',
          metadata: {}, // No purchaseType!
        }),
      )

      mockStripeService.retrievePaymentIntent.mockResolvedValue(
        mockPaymentIntent({
          id: 'pi_test',
          metadata: {},
        }),
      )

      // Act & Assert
      await expect(
        service.completeCheckoutSession({
          checkoutSessionId: 'cs_test_no_type',
        }),
      ).rejects.toThrow('No purchase type found in session metadata')
    })

    it('should throw if no handler registered for purchase type', async () => {
      // Arrange
      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: 'cs_test_no_handler',
          status: 'complete',
          payment_intent: 'pi_test',
          metadata: {
            purchaseType: PurchaseType.DOMAIN_REGISTRATION,
          },
        }),
      )

      mockStripeService.retrievePaymentIntent.mockResolvedValue(
        mockPaymentIntent({
          id: 'pi_test',
          metadata: {},
        }),
      )

      // No handler registered for DOMAIN_REGISTRATION

      // Act & Assert
      await expect(
        service.completeCheckoutSession({
          checkoutSessionId: 'cs_test_no_handler',
        }),
      ).rejects.toThrow(
        'No checkout session post-purchase handler found for this purchase type',
      )
    })

    it('should NOT mark as processed if handler fails', async () => {
      // Arrange
      const sessionId = 'cs_test_handler_fails'
      const failingHandler = vi
        .fn()
        .mockRejectedValue(new Error('Handler failed'))
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        failingHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_intent: 'pi_test_payment',
          metadata: {
            purchaseType: PurchaseType.TEXT,
          },
        }),
      )

      mockStripeService.retrievePaymentIntent.mockResolvedValue(
        mockPaymentIntent({
          id: 'pi_test_payment',
          metadata: {},
        }),
      )

      // Act & Assert
      await expect(
        service.completeCheckoutSession({
          checkoutSessionId: sessionId,
        }),
      ).rejects.toThrow('Handler failed')

      // Should NOT mark as processed since handler failed
      expect(
        mockStripeService.updatePaymentIntentMetadata,
      ).not.toHaveBeenCalled()
    })
  })

  describe('completeCheckoutSession without payment_intent', () => {
    it('should still run handler but skip metadata update when no payment_intent', async () => {
      // Arrange: Session has no payment_intent (unusual but possible)
      const sessionId = 'cs_no_payment_intent'
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      mockStripeService.retrieveCheckoutSession.mockResolvedValue(
        mockCheckoutSession({
          id: sessionId,
          status: 'complete',
          payment_intent: null, // No payment intent!
          metadata: {
            purchaseType: PurchaseType.TEXT,
            contactCount: '100',
          },
        }),
      )

      // Act
      const result = await service.completeCheckoutSession({
        checkoutSessionId: sessionId,
      })

      // Assert: Handler should run
      expect(result.alreadyProcessed).toBe(false)
      expect(mockCheckoutSessionPostPurchaseHandler).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({
          purchaseType: PurchaseType.TEXT,
        }),
      )

      // Assert: Should NOT try to retrieve or update PaymentIntent
      expect(mockStripeService.retrievePaymentIntent).not.toHaveBeenCalled()
      expect(
        mockStripeService.updatePaymentIntentMetadata,
      ).not.toHaveBeenCalled()
    })
  })

  describe('completeFreePurchase', () => {
    const registerZeroAmountFreePurchaseHandlers = () => {
      const mockHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(0),
      }

      service.registerPurchaseHandler(PurchaseType.TEXT, mockHandler)
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )
    }

    it('should execute post-purchase handler with server-validated campaignId', async () => {
      // Arrange
      registerZeroAmountFreePurchaseHandlers()

      // Act
      const result = await service.completeFreePurchase({
        dto: {
          purchaseType: PurchaseType.TEXT,
          metadata: {
            contactCount: 298,
            outreachType: 'p2p',
            audienceSize: 500,
          },
        },
        campaign: mockCampaign,
        user: mockUser,
      })

      // Assert: Handler should be called with server-validated campaignId
      expect(mockCheckoutSessionPostPurchaseHandler).toHaveBeenCalledOnce()
      expect(mockCheckoutSessionPostPurchaseHandler).toHaveBeenCalledWith(
        expect.stringMatching(/^free_confirmed_\d+$/),
        expect.objectContaining({
          contactCount: 298,
          outreachType: 'p2p',
          campaignId: 111,
          userId: '1',
          purchaseType: PurchaseType.TEXT,
        }),
      )
      expect(result.result).toEqual({ success: true })
    })

    it('should throw for invalid purchase type', async () => {
      await expect(
        service.completeFreePurchase({
          dto: {
            purchaseType: 'INVALID' as PurchaseType,
            metadata: {},
          },
          user: mockUser,
        }),
      ).rejects.toThrow('Invalid purchase type: INVALID')
    })

    it('should throw when no purchase handler is registered', async () => {
      await expect(
        service.completeFreePurchase({
          dto: {
            purchaseType: PurchaseType.TEXT,
            metadata: {
              contactCount: 100,
              outreachType: 'p2p',
              audienceSize: 200,
            },
          },
          campaign: mockCampaign,
          user: mockUser,
        }),
      ).rejects.toThrow('No handler found for purchase type: TEXT')
    })

    it('should propagate errors from post-purchase handler', async () => {
      // Arrange
      const purchaseHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(0),
      }
      const failingHandler = vi
        .fn()
        .mockRejectedValue(new Error('Failed to redeem free texts'))
      service.registerPurchaseHandler(PurchaseType.TEXT, purchaseHandler)
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        failingHandler,
      )

      // Act & Assert
      await expect(
        service.completeFreePurchase({
          dto: {
            purchaseType: PurchaseType.TEXT,
            metadata: {
              contactCount: 100,
              outreachType: 'p2p',
              audienceSize: 200,
            },
          },
          campaign: mockCampaign,
          user: mockUser,
        }),
      ).rejects.toThrow('Failed to redeem free texts')
    })

    it('should work without a campaign (no campaignId merged)', async () => {
      // Arrange
      registerZeroAmountFreePurchaseHandlers()

      // Act
      await service.completeFreePurchase({
        dto: {
          purchaseType: PurchaseType.TEXT,
          metadata: {
            contactCount: 50,
            outreachType: 'p2p',
            audienceSize: 100,
          },
        },
        // No campaign provided
        user: mockUser,
      })

      // Assert: Handler called without campaignId
      expect(mockCheckoutSessionPostPurchaseHandler).toHaveBeenCalledWith(
        expect.stringMatching(/^free_confirmed_\d+$/),
        expect.objectContaining({
          contactCount: 50,
          userId: '1',
          purchaseType: PurchaseType.TEXT,
        }),
      )
    })

    it('should reject free completion when calculated amount is greater than 0', async () => {
      // Arrange
      const nonFreeHandler: PurchaseHandler<unknown> = {
        validatePurchase: vi.fn().mockResolvedValue(undefined),
        calculateAmount: vi.fn().mockResolvedValue(1234),
      }
      service.registerPurchaseHandler(PurchaseType.TEXT, nonFreeHandler)
      service.registerCheckoutSessionPostPurchaseHandler(
        PurchaseType.TEXT,
        mockCheckoutSessionPostPurchaseHandler,
      )

      // Act & Assert
      await expect(
        service.completeFreePurchase({
          dto: {
            purchaseType: PurchaseType.TEXT,
            metadata: {
              contactCount: 6000,
              outreachType: 'p2p',
              audienceSize: 10000,
            },
          },
          campaign: mockCampaign,
          user: mockUser,
        }),
      ).rejects.toThrow(
        'Free purchase completion is only allowed for zero-amount purchases. Calculated amount: 1234',
      )

      expect(mockCheckoutSessionPostPurchaseHandler).not.toHaveBeenCalled()
    })
  })
})
