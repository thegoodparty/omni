import {
  BadGatewayException,
  forwardRef,
  Inject,
  Injectable,
} from '@nestjs/common'
import { User } from '../../../generated/prisma'
import { PinoLogger } from 'nestjs-pino'
import { UsersService } from 'src/users/services/users.service'
import { WrapperType } from 'src/shared/types/utility.types'
import {
  CheckoutSessionMode,
  CustomCheckoutSessionPayload,
  PaymentIntentPayload,
  PaymentType,
  PurchaseIntentPayloadEntry,
} from 'src/payments/payments.types'
import { PurchaseType } from 'src/payments/purchase.types'
import { PLAN_TAX_CODE } from '@/shared/util/planSalesTax.util'
import { serializeError } from 'serialize-error'
import { addHours, fromUnixTime, getUnixTime, subDays } from 'date-fns'
import Stripe from 'stripe'

import { requireEnv } from 'src/shared/util/env.util'

// Thrown by createManualCaptureHold when the card is declined off-session. A
// declined hold is an expected business outcome (→ hold_failed), not a 502, so
// it carries its own type the caller can branch on.
export class StripeHoldDeclinedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StripeHoldDeclinedError'
  }
}

// An outreach payment hold the card refused. Carries Stripe's decline code so
// the hold row can record why.
export class StripeOutreachHoldDeclinedError extends StripeHoldDeclinedError {
  constructor(
    message: string,
    readonly declineCode: string | null,
  ) {
    super(message)
    this.name = 'StripeOutreachHoldDeclinedError'
  }
}

// Stripe puts a manual-capture deadline on the charge's card details, not the
// intent. Without it, assume the shortest card window (Visa off-session, 4
// days 18 hours from placement) rather than overstate how long the hold lasts.
const outreachHoldCaptureBefore = (
  intent: Stripe.PaymentIntent,
  placedAt: Date,
): Date => {
  const charge =
    typeof intent.latest_charge === 'object' ? intent.latest_charge : null
  const captureBeforeUnix = charge?.payment_method_details?.card?.capture_before
  return captureBeforeUnix
    ? fromUnixTime(captureBeforeUnix)
    : addHours(placedAt, 4 * 24 + 18)
}

// A declined off-session robocall fresh charge. Carries the declined Payment
// intent id so the caller can record it (marking the run charge-attempted, so
// it is not retried) and so a later dispute/refund webhook can reconcile it.
export class StripeChargeDeclinedError extends Error {
  constructor(
    message: string,
    readonly paymentIntentId: string | null,
  ) {
    super(message)
    this.name = 'StripeChargeDeclinedError'
  }
}

// Metadata marker on a robocall fresh-charge PaymentIntent. Distinguishes it
// from the run's authorization-hold PI, which carries the same outreachId — so
// the crash-recovery search finds only the fresh charge.
const ROBOCALL_FRESH_CHARGE_KIND = 'robocall_fresh_charge'

const STRIPE_SECRET_KEY = requireEnv('STRIPE_SECRET_KEY')
const WEBAPP_ROOT_URL = requireEnv('WEBAPP_ROOT_URL')
const STRIPE_WEBSOCKET_SECRET = requireEnv('STRIPE_WEBSOCKET_SECRET')

const LIVE_PRODUCT_ID = 'prod_QCGFVVUhD6q2Jo'
const TEST_PRODUCT_ID = 'prod_QAR4xrqUhyHHqX'

@Injectable()
export class StripeService {
  private stripe = new Stripe(STRIPE_SECRET_KEY)

  constructor(
    // Resolvable without StripeModule importing UsersModule because UsersModule
    // is @Global; forwardRef breaks the UsersService <-> StripeService cycle.
    @Inject(forwardRef(() => UsersService))
    private readonly usersService: WrapperType<UsersService>,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(StripeService.name)
  }

  // Returns the user's Stripe customerId, creating and persisting one the first
  // time. Concurrency-safe via a set-if-absent CAS: racing requests each create
  // a customer, but only one wins the CAS and persists its id; the losers drop
  // their now-orphan customer (no card attached) and return the stored winner,
  // so a card is never vaulted against an abandoned customer.
  async ensureCustomer(user: User): Promise<string> {
    const existingCustomerId = user.metaData?.customerId
    if (existingCustomerId) {
      return existingCustomerId
    }

    const name = [user.firstName, user.lastName]
      .filter(Boolean)
      .join(' ')
      .trim()

    let customer: Stripe.Customer
    try {
      customer = await this.stripe.customers.create({
        ...(user.email ? { email: user.email } : {}),
        ...(name ? { name } : {}),
        metadata: { userId: String(user.id) },
      })
    } catch (err) {
      this.logger.error({ err }, 'Failed to create Stripe customer')
      throw new BadGatewayException('Failed to create Stripe customer')
    }

    const won = await this.usersService.setCustomerIdIfAbsent(
      user.id,
      customer.id,
    )
    if (won) {
      return customer.id
    }

    // Lost the race: another request persisted a customerId first, so our
    // just-created customer is an orphan. Drop it best-effort — no card is
    // attached, and a cleanup failure must not fail a request that already has
    // a valid stored customerId.
    try {
      await this.stripe.customers.del(customer.id)
    } catch (err) {
      this.logger.error({ err }, 'Failed to delete orphan Stripe customer')
    }

    const winner = await this.usersService.findUser({ id: user.id })
    const winnerCustomerId = winner?.metaData?.customerId
    if (!winnerCustomerId) {
      throw new BadGatewayException(
        'Lost the customer-id race but found no stored customerId',
      )
    }
    return winnerCustomerId
  }

  // Off-session usage pre-authenticates the saved card so the later robocall
  // charge can run without the candidate present. Cards only: an off-session
  // vaulted bank debit would settle as ACH (delayed, returnable), breaking the
  // hold-then-capture model (mirrors createCustomCheckoutSession's pinning).
  async createSetupIntent(
    customerId: string,
  ): Promise<{ clientSecret: string }> {
    let setupIntent: Stripe.SetupIntent
    try {
      // A fresh SetupIntent per call, no idempotency key: a customer-scoped key
      // would, inside Stripe's 24h window, return a since-succeeded intent whose
      // client_secret the Payment Element refuses to mount — breaking a
      // retry-after-success or card-replacement flow. Abandoned intents are
      // cheap and Stripe reaps them.
      setupIntent = await this.stripe.setupIntents.create({
        customer: customerId,
        usage: 'off_session',
        payment_method_types: ['card'],
      })
    } catch (err) {
      this.logger.error({ err }, 'Failed to create Stripe setup intent')
      throw new BadGatewayException('Failed to create Stripe setup intent')
    }

    if (!setupIntent.client_secret) {
      throw new BadGatewayException(
        'Failed to create setup intent: no client_secret returned',
      )
    }

    return { clientSecret: setupIntent.client_secret }
  }

  private getPrice = async () => {
    const { default_price: price } = await this.stripe.products.retrieve(
      STRIPE_SECRET_KEY?.includes('live') ? LIVE_PRODUCT_ID : TEST_PRODUCT_ID,
    )
    return price
  }

  async createPaymentIntent<T extends PaymentType>(
    user: User,
    { amount, description, type, ...restMetadata }: PaymentIntentPayload<T>,
  ) {
    const userId = user.id
    const customerId = user.metaData?.customerId

    const cleanedMetadata = Object.entries(restMetadata)
      .filter(
        ([_, value]: [string, PurchaseIntentPayloadEntry]) => value != null,
      )
      .reduce(
        (acc, [key, value]: [string, PurchaseIntentPayloadEntry]) => ({
          ...acc,
          [key]: value,
        }),
        {},
      )

    return await this.stripe.paymentIntents.create({
      customer: customerId,
      amount: Math.floor(amount), // Stripe expects an integer of cents
      currency: 'usd',
      description,
      automatic_payment_methods: {
        enabled: true,
      },
      metadata: {
        ...(cleanedMetadata as Record<string, string | number>),
        userId,
        paymentType: type,
      },
    })
  }

  async retrievePaymentIntent(paymentId: string) {
    return await this.stripe.paymentIntents.retrieve(paymentId)
  }

  // Captures an authorized manual-capture hold for a specific amount. The caller
  // clamps amountToCaptureInCents to <= the authorized amount (INV-1); Stripe
  // releases any uncaptured remainder. A stable idempotencyKey makes a retried
  // capture replay the same result instead of erroring, so a lost response never
  // double-charges. Returns the captured PaymentIntent (read amount_received).
  async capturePaymentIntent(
    paymentIntentId: string,
    amountToCaptureInCents: number,
    idempotencyKey: string,
  ): Promise<Stripe.PaymentIntent> {
    return await this.stripe.paymentIntents.capture(
      paymentIntentId,
      { amount_to_capture: amountToCaptureInCents },
      { idempotencyKey },
    )
  }

  async updatePaymentIntentMetadata(
    paymentIntentId: string,
    metadata: Record<string, string>,
  ) {
    return await this.stripe.paymentIntents.update(paymentIntentId, {
      metadata,
    })
  }

  // Retrieves a saved payment method so the caller can confirm it belongs to
  // the expected customer before authorizing a charge against it.
  async retrievePaymentMethod(
    paymentMethodId: string,
  ): Promise<Stripe.PaymentMethod> {
    try {
      return await this.stripe.paymentMethods.retrieve(paymentMethodId)
    } catch (err) {
      this.logger.error({ err }, 'Failed to retrieve Stripe payment method')
      throw new BadGatewayException('Failed to retrieve Stripe payment method')
    }
  }

  // Places a manual-capture authorization hold on the vaulted card off-session
  // (the candidate is not present). Returns the intent id and the capture
  // deadline Stripe stamps on the auth. capture_before is the real deadline,
  // parsed from the response (falling back to now+7d when Stripe omits it). A
  // card decline is an expected business
  // outcome, surfaced as StripeHoldDeclinedError so the caller can record
  // hold_failed rather than a 502; every other failure is infra → 502. The DB
  // write of the returned ids happens in the caller, outside this try/catch.
  async createManualCaptureHold({
    customerId,
    paymentMethodId,
    amountInCents,
    robocallId,
    attempt,
    metadata,
    description,
  }: {
    customerId: string
    paymentMethodId: string
    amountInCents: number
    robocallId: number
    attempt: number
    metadata: Record<string, string>
    description: string
  }): Promise<{ paymentIntentId: string; captureBefore: Date }> {
    let intent: Stripe.PaymentIntent
    try {
      intent = await this.stripe.paymentIntents.create(
        {
          amount: amountInCents,
          currency: 'usd',
          customer: customerId,
          payment_method: paymentMethodId,
          capture_method: 'manual',
          confirm: true,
          off_session: true,
          metadata,
          description,
        },
        // The key has to be unique across every database on one Stripe
        // account. PR previews each have their own database on one test
        // account, so outreach ids repeat between them: two previews both
        // sent robocall-hold-6-1 and Stripe refused the second (2026-10-20).
        // The customer separates them and is the same on every retry.
        {
          idempotencyKey: `robocall-hold-${customerId}-${robocallId}-${attempt}`,
        },
      )
    } catch (err) {
      // An off-session confirm that the card refuses raises StripeCardError
      // (card_declined, authentication_required, insufficient_funds, …). That
      // is a business outcome the caller resolves by asking for a new card, not
      // an infra fault — signal it distinctly so it never becomes a 502.
      if (err instanceof Stripe.errors.StripeCardError) {
        throw new StripeHoldDeclinedError(err.message)
      }
      this.logger.error({ err }, 'Failed to place robocall authorization hold')
      throw new BadGatewayException('Failed to place authorization hold')
    }

    // Verify the auth actually reserved funds before the caller stamps
    // authorized. A confirmed manual-capture PI that did not reach
    // requires_capture (requires_action / processing / requires_payment_method
    // returned WITHOUT throwing) is not a usable hold — treat it as a decline,
    // not a success the caller would authorize against ("verify before stamping
    // state").
    if (intent.status !== 'requires_capture') {
      throw new StripeHoldDeclinedError(
        `Hold did not authorize: status ${intent.status}`,
      )
    }

    // Stripe returns capture_before (Unix seconds) on a manual-capture auth, but
    // the SDK type does not expose it. Fall back to the standard ~7-day lifetime
    // when it is absent so a downstream capture-window check always has a bound.
    const captureBeforeUnix = (
      intent as Stripe.PaymentIntent & { capture_before?: number | null }
    ).capture_before
    return {
      paymentIntentId: intent.id,
      captureBefore: captureBeforeUnix
        ? fromUnixTime(captureBeforeUnix)
        : addHours(new Date(), 7 * 24),
    }
  }

  // The shared outreach hold (src/paymentHolds/). On-session when the user is
  // there to see a decline, off-session from a sweep. Stripe refuses a replayed
  // idempotency key whose parameters differ, so a retry of one attempt must
  // pass the same offSession as the attempt it replays.
  async createOutreachManualCaptureHold({
    customerId,
    paymentMethodId,
    amountInCents,
    outreachId,
    holdAttempt,
    offSession,
    metadata,
    description,
  }: {
    customerId: string
    paymentMethodId: string
    amountInCents: number
    outreachId: number
    holdAttempt: number
    offSession: boolean
    metadata: Record<string, string>
    description: string
  }): Promise<{ paymentIntentId: string; captureBefore: Date }> {
    let intent: Stripe.PaymentIntent
    try {
      intent = await this.stripe.paymentIntents.create(
        {
          amount: amountInCents,
          currency: 'usd',
          customer: customerId,
          payment_method: paymentMethodId,
          capture_method: 'manual',
          confirm: true,
          // Stripe refuses an on-session confirm with no return_url unless
          // redirect-based methods are off. A card that needs 3-D Secure
          // then comes back requires_action, which is recorded as a decline.
          automatic_payment_methods: {
            enabled: true,
            allow_redirects: 'never',
          },
          ...(offSession ? { off_session: true } : {}),
          metadata,
          description,
          expand: ['latest_charge'],
        },
        {
          idempotencyKey: `outreach-hold-${customerId}-${outreachId}-${holdAttempt}`,
        },
      )
    } catch (err) {
      if (err instanceof Stripe.errors.StripeCardError) {
        throw new StripeOutreachHoldDeclinedError(
          err.message,
          err.decline_code ?? err.code ?? null,
        )
      }
      this.logger.error({ err }, 'Failed to place outreach payment hold')
      throw new BadGatewayException('Failed to place payment hold')
    }

    // A confirmed intent short of requires_capture (requires_action with no
    // one to authenticate, requires_payment_method) holds no funds.
    if (intent.status !== 'requires_capture') {
      throw new StripeOutreachHoldDeclinedError(
        `Hold did not authorize: status ${intent.status}`,
        intent.last_payment_error?.decline_code ?? intent.status,
      )
    }

    return {
      paymentIntentId: intent.id,
      captureBefore: outreachHoldCaptureBefore(intent, new Date()),
    }
  }

  // Every intent placed for one attempt of an outreach hold, whatever its
  // status, so recovery can see what a placement that never committed left at
  // Stripe. A list, not a search: search is eventually consistent, and an
  // empty answer here lets recovery place a fresh attempt, so a lagging index
  // would stack a second hold on the card.
  async findOutreachHolds({
    customerId,
    outreachId,
    holdAttempt,
  }: {
    customerId: string
    outreachId: number
    holdAttempt: number
  }): Promise<
    {
      paymentIntentId: string
      status: Stripe.PaymentIntent.Status
      captureBefore: Date
      declineCode: string | null
    }[]
  > {
    let intents: Stripe.PaymentIntent[]
    try {
      // No card holds an authorization longer than 7 days, so an older
      // intent can't be live.
      intents = await this.stripe.paymentIntents
        .list({
          customer: customerId,
          created: { gte: getUnixTime(subDays(new Date(), 8)) },
          limit: 100,
          expand: ['data.latest_charge'],
        })
        .autoPagingToArray({ limit: 10000 })
    } catch (err) {
      this.logger.error({ err, outreachId }, 'Failed to list payment holds')
      throw new BadGatewayException('Failed to list payment holds')
    }
    return intents
      .filter(
        (intent) =>
          intent.metadata.outreachId === String(outreachId) &&
          intent.metadata.holdAttempt === String(holdAttempt),
      )
      .map((intent) => ({
        paymentIntentId: intent.id,
        status: intent.status,
        captureBefore: outreachHoldCaptureBefore(
          intent,
          fromUnixTime(intent.created),
        ),
        declineCode: intent.last_payment_error?.decline_code ?? null,
      }))
  }

  // Charges the saved card off-session for a DELIVERED robocall run whose
  // authorization hold lapsed before capture (immediate/automatic capture — a
  // fresh charge, NOT a hold). RESERVES + CAPTURES REAL MONEY in one step. The
  // caller has already clamped amountInCents to <= the originally authorized
  // amount (INV-1). The idempotency key is stable per outreach (the amount is
  // deterministic per run), so a retried charge REPLAYS the same PaymentIntent
  // instead of charging twice. A card decline is a business outcome, not a 502:
  // it raises StripeChargeDeclinedError carrying the declined PI id (the confirm
  // creates the PI before the decline), so the caller records it and does not
  // retry. Verifies the PI reached `succeeded` before returning, so a confirmed-
  // but-not-captured status is treated as a decline, never a false success.
  async createOffSessionCharge({
    customerId,
    paymentMethodId,
    amountInCents,
    robocallId,
    metadata,
    description,
  }: {
    customerId: string
    paymentMethodId: string
    amountInCents: number
    robocallId: number
    metadata: Record<string, string>
    description: string
  }): Promise<{ paymentIntentId: string }> {
    let intent: Stripe.PaymentIntent
    try {
      intent = await this.stripe.paymentIntents.create(
        {
          amount: amountInCents,
          currency: 'usd',
          customer: customerId,
          payment_method: paymentMethodId,
          capture_method: 'automatic',
          confirm: true,
          off_session: true,
          // Stamp the kind so a crash-recovery search can find a landed charge
          // by metadata and reconcile it WITHOUT charging again — the hold PI
          // carries the same outreachId, so kind is what distinguishes them.
          metadata: { ...metadata, kind: ROBOCALL_FRESH_CHARGE_KIND },
          description,
        },
        // The customer is in the key for the same reason as the hold's.
        { idempotencyKey: `robocall-fresh-charge-${customerId}-${robocallId}` },
      )
    } catch (err) {
      if (err instanceof Stripe.errors.StripeCardError) {
        throw new StripeChargeDeclinedError(
          err.message,
          err.payment_intent?.id ?? null,
        )
      }
      this.logger.error({ err }, 'Failed to place robocall fresh charge')
      throw new BadGatewayException('Failed to place fresh charge')
    }

    // `processing` is NOT a decline — the charge may still settle. Throw a plain
    // Error (not StripeChargeDeclinedError) so the caller's transient-failure
    // path reverts to uncollectable WITHOUT recording chargeIntentId. The next
    // sweep replays under the stable idempotency key and findSucceededChargeByOutreach
    // reconciles the PI once it lands — never a phantom `charged`, and never a
    // row permanently locked out of recovery with money silently collected.
    if (intent.status === 'processing') {
      throw new Error(`Fresh charge still processing: status ${intent.status}`)
    }
    // Any other confirmed-but-not-`succeeded` status (requires_action off-session
    // won't self-resolve, requires_payment_method, canceled) did not collect
    // funds and won't — a decline carrying the PI id so the caller marks the run
    // charge-attempted, never a success recorded as `charged`.
    if (intent.status !== 'succeeded') {
      throw new StripeChargeDeclinedError(
        `Fresh charge did not succeed: status ${intent.status}`,
        intent.id,
      )
    }
    return { paymentIntentId: intent.id }
  }

  // Finds an already-SUCCEEDED fresh-charge for a robocall outreach, by the kind
  // + outreachId metadata createOffSessionCharge stamps. The crash-recovery path
  // uses it to reconcile a charge that landed before its DB commit was lost —
  // WITHOUT re-charging — so recovery is idempotent independent of Stripe's 24h
  // idempotency-key window (which a recovery delayed days can outlast). Search
  // is eventually consistent (~1m index lag); recovery only
  // runs on rows already stranded past ROBOCALL_CHARGING_STALE_MINUTES, far
  // longer. Returns the succeeded PI's id + amount_received, or null.
  // Scoped to the customer for the same reason the keys carry it: PR previews
  // share one Stripe account and repeat outreach ids, so outreachId alone can
  // match another preview's charge.
  async findSucceededChargeByOutreach(
    outreachId: number,
    customerId: string,
  ): Promise<{
    paymentIntentId: string
    amountReceived: number | null
  } | null> {
    const res = await this.stripe.paymentIntents.search({
      query:
        `status:'succeeded' AND customer:'${customerId}' AND ` +
        `metadata['kind']:'${ROBOCALL_FRESH_CHARGE_KIND}' AND ` +
        `metadata['outreachId']:'${outreachId}'`,
    })
    const intent = res.data[0]
    return intent
      ? {
          paymentIntentId: intent.id,
          amountReceived: intent.amount_received ?? null,
        }
      : null
  }

  // Releases an authorization hold (rollback when a placed hold turns out to be
  // unusable, or when a lost state race means the hold must not stand).
  // Best-effort: a failed void — Stripe down, or the PI already canceled — must
  // never block the DB revert that follows it on the caller's rollback path, or
  // the row would strand in hold_pending. A void that does not land is recorded
  // in RobocallOrphanedHold at the call site so the hold-reconcile sweep
  // confirms and re-voids it (and it auto-expires within the auth lifetime).
  async voidHold(paymentIntentId: string): Promise<void> {
    try {
      await this.stripe.paymentIntents.cancel(paymentIntentId)
    } catch (err) {
      this.logger.error({ err }, 'Failed to void robocall authorization hold')
    }
  }

  // Looks up a reward promotion code by its human code. Stripe only APPLIES a
  // code to a Checkout Session or invoice; the robocall hold is a bare
  // PaymentIntent, so the caller folds the coupon into the held amount itself
  // and Stripe is only asked whether the code exists and is still active. The
  // `active` filter already excludes an expired or exhausted code (Stripe
  // clears `active` when the coupon stops being valid). Returns null for an
  // unknown or inactive code; a Stripe failure is a 502 like every other call.
  async findActivePromotionCode(
    code: string,
  ): Promise<Stripe.PromotionCode | null> {
    let found: Stripe.ApiList<Stripe.PromotionCode>
    try {
      found = await this.stripe.promotionCodes.list({
        code,
        active: true,
        limit: 1,
        expand: ['data.promotion.coupon'],
      })
    } catch (err) {
      this.logger.error({ err }, 'Failed to look up Stripe promotion code')
      throw new BadGatewayException('Failed to look up promotion code')
    }
    return found.data[0] ?? null
  }

  // A single-use promotion code on an existing coupon. Stripe never counts a
  // redemption we apply outside Checkout, so max_redemptions is a label here;
  // deactivation on consume is what actually stops a second use.
  async createPromotionCode({
    couponId,
    code,
    metadata,
    expiresAt,
  }: {
    couponId: string
    code: string
    metadata: Record<string, string>
    expiresAt: Date
  }): Promise<Stripe.PromotionCode> {
    try {
      return await this.stripe.promotionCodes.create({
        promotion: { type: 'coupon', coupon: couponId },
        code,
        max_redemptions: 1,
        expires_at: getUnixTime(expiresAt),
        metadata,
      })
    } catch (err) {
      this.logger.error({ err }, 'Failed to create Stripe promotion code')
      throw new BadGatewayException('Failed to create promotion code')
    }
  }

  // Hands a spent promotion code back. Checkout counts a redemption against
  // max_redemptions, and Stripe will not reactivate a code that reached it, so
  // the only way to give the reward back is a fresh code on the same coupon.
  // It reuses the human code (Stripe only requires it to be unique among ACTIVE
  // codes, and the spent one is inactive) so the candidate re-enters what they
  // were given. Returns null when there is nothing to hand back: the code is
  // still active (reusable, or never exhausted) or has already expired.
  async regeneratePromotionCode(
    promotionCodeId: string,
  ): Promise<Stripe.PromotionCode | null> {
    try {
      const spent = await this.stripe.promotionCodes.retrieve(promotionCodeId)
      if (spent.active) return null
      if (spent.expires_at != null && spent.expires_at * 1000 <= Date.now()) {
        return null
      }
      const coupon = spent.promotion.coupon
      // A replacement is for a customer who has already paid (the spent code
      // was redeemed), so first-purchase-only must not be copied across.
      const { minimum_amount, minimum_amount_currency } = spent.restrictions
      return await this.stripe.promotionCodes.create({
        promotion: {
          type: 'coupon',
          coupon: typeof coupon === 'string' ? coupon : (coupon?.id ?? ''),
        },
        code: spent.code,
        max_redemptions: 1,
        ...(spent.expires_at != null ? { expires_at: spent.expires_at } : {}),
        ...(spent.customer
          ? {
              customer:
                typeof spent.customer === 'string'
                  ? spent.customer
                  : spent.customer.id,
            }
          : {}),
        restrictions: {
          first_time_transaction: false,
          ...(minimum_amount != null
            ? {
                minimum_amount,
                minimum_amount_currency: minimum_amount_currency ?? undefined,
              }
            : {}),
        },
        metadata: { ...spent.metadata, restoredFrom: spent.id },
      })
    } catch (err) {
      this.logger.error(
        { err, promotionCodeId },
        'Failed to regenerate Stripe promotion code',
      )
      throw new BadGatewayException('Failed to regenerate promotion code')
    }
  }

  // Marks a promotion code redeemed (or restores it) by flipping `active`.
  // Stripe never counts a redemption for a code we applied outside Checkout, so
  // deactivating on consume is what stops a second use, and reactivating on a
  // cancel-before-send hands the reward back. Best-effort: the money state
  // already committed, and our own redemption record is the second guard.
  async setPromotionCodeActive(
    promotionCodeId: string,
    active: boolean,
  ): Promise<void> {
    try {
      await this.stripe.promotionCodes.update(promotionCodeId, { active })
    } catch (err) {
      this.logger.error(
        { err, promotionCodeId, active },
        'Failed to update Stripe promotion code active flag',
      )
    }
  }

  // Finds LIVE (requires_capture) manual-capture holds for a robocall outreach,
  // by the outreachId metadata createManualCaptureHold stamps. Used by the
  // hold_pending stale-recovery sweep to locate an orphan hold whose intent id
  // was never persisted (the placement crashed before its commit). status
  // requires_capture is unique to a manual-capture auth, so this matches only
  // genuinely-live robocall holds — a voided one is `canceled`, a captured one
  // `succeeded`. Stripe search is eventually consistent (a just-placed PI can
  // lag ~1m before it is indexed); the recovery only runs on rows already
  // stranded past ROBOCALL_HOLD_PENDING_STALE_MINUTES, far longer than that lag.
  // Scoped to the customer like findSucceededChargeByOutreach. A row with no
  // customer recorded keeps the unscoped search: the cost of missing a live
  // orphan is a second hold on the card, worse than matching a preview's.
  async findLiveManualHoldsByOutreach(
    outreachId: number,
    customerId: string | null,
  ): Promise<string[]> {
    const customerClause = customerId ? `customer:'${customerId}' AND ` : ''
    const res = await this.stripe.paymentIntents.search({
      query:
        `status:'requires_capture' AND ${customerClause}` +
        `metadata['outreachId']:'${outreachId}'`,
    })
    return res.data.map((intent) => intent.id)
  }

  // Every PaymentIntent stamped with the campaign's id, read up to maxPages
  // pages. Search is eventually consistent, so a payment from the last minute
  // or so can be missing.
  async searchPaymentIntentsByCampaign(
    campaignId: number,
    maxPages: number,
  ): Promise<{ intents: Stripe.PaymentIntent[]; hasMore: boolean }> {
    const intents: Stripe.PaymentIntent[] = []
    let page: string | undefined
    for (let read = 0; read < maxPages; read++) {
      const res = await this.stripe.paymentIntents.search({
        query: `metadata['campaignId']:'${campaignId}'`,
        limit: 100,
        ...(page ? { page } : {}),
      })
      intents.push(...res.data)
      if (!res.has_more || !res.next_page) {
        return { intents, hasMore: false }
      }
      page = res.next_page
    }
    return { intents, hasMore: true }
  }

  // Cancels a hold and THROWS on failure — the strict counterpart to the
  // best-effort voidHold. The hold_pending recovery sweep uses this: if the
  // cancel fails it must NOT proceed to revert the draft (that would release the
  // row while a possibly-live orphan hold still reserves the card, and a re-auth
  // would then stack a second hold). Propagating the failure keeps the row
  // hold_pending for the next sweep to retry. Only called on a hold search just
  // reported as requires_capture, so a "cannot cancel" state error never occurs.
  async cancelHold(paymentIntentId: string): Promise<void> {
    try {
      await this.stripe.paymentIntents.cancel(paymentIntentId)
    } catch (err) {
      this.logger.error({ err, paymentIntentId }, 'Failed to cancel hold')
      throw new BadGatewayException('Failed to cancel authorization hold')
    }
  }

  // Full refund of a completed one-time payment (cancel-before-send).
  // Callers pass a stable idempotency key so a retried cancel can never
  // refund twice.
  async refundPaymentIntent(paymentIntentId: string, idempotencyKey: string) {
    return await this.stripe.refunds.create(
      { payment_intent: paymentIntentId },
      { idempotencyKey },
    )
  }

  // Full refund issued against the CHARGE rather than the PaymentIntent (Win SMS
  // hold release). The durable charge id is recorded on the satellite at capture
  // time, so a refund keyed on it survives a lapsed hold and keys its idempotency
  // to the specific money movement — a deny and a cancel racing the same charge
  // pass the same key and so can never refund twice. Callers pass a stable
  // charge-derived key.
  async refundCharge(chargeId: string, idempotencyKey: string) {
    return await this.stripe.refunds.create(
      { charge: chargeId },
      { idempotencyKey },
    )
  }

  // Lists the refunds already issued against a charge. The Win SMS refunding
  // reconcile sweep reads this BEFORE acting on a row stranded in `refunding`,
  // so it can tell a refund that already committed (the owner crashed after
  // Stripe landed it) from one that never ran — and stamp refunded without a
  // second refund in the former case. The charge-keyed idempotency key would
  // replay the pre-crash refund at most once anyway, but reading first avoids a
  // needless Stripe write and is what lets the sweep verify before it moves money.
  async listChargeRefunds(chargeId: string): Promise<Stripe.Refund[]> {
    const refunds = await this.stripe.refunds.list({ charge: chargeId })
    return refunds.data
  }

  async retrieveCheckoutSession(
    sessionId: string,
  ): Promise<Stripe.Checkout.Session> {
    return await this.stripe.checkout.sessions.retrieve(sessionId)
  }

  // Receipt read: card brand/last4 and the hosted receipt URL live on the
  // payment intent's latest charge, which plain retrieve leaves as an id.
  async retrieveCheckoutSessionWithCharge(sessionId: string) {
    return await this.stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent.latest_charge'],
    })
  }

  // Pro receipt read: the subscription's most recent paid invoice and the
  // charge behind it (card brand, last4, hosted receipt). Stripe caps
  // expansion at four levels and the charge sits five deep from an invoice
  // list (payments -> payment -> payment_intent -> latest_charge), so the
  // payment intent is read in a second call.
  async retrieveLatestPaidInvoice(subscriptionId: string): Promise<{
    invoice: Stripe.Invoice
    charge: Stripe.Charge | null
  } | null> {
    const { data } = await this.stripe.invoices.list({
      subscription: subscriptionId,
      status: 'paid',
      limit: 1,
      expand: ['data.payments'],
    })
    const invoice = data[0]
    if (!invoice) return null
    const payment = invoice.payments?.data[0]?.payment
    const paymentIntentId =
      typeof payment?.payment_intent === 'string'
        ? payment.payment_intent
        : (payment?.payment_intent?.id ?? null)
    if (!paymentIntentId) return { invoice, charge: null }
    const paymentIntent = await this.stripe.paymentIntents.retrieve(
      paymentIntentId,
      { expand: ['latest_charge'] },
    )
    const charge =
      typeof paymentIntent.latest_charge === 'object'
        ? paymentIntent.latest_charge
        : null
    return { invoice, charge }
  }

  // Returns the session's terminal disposition: a completed session means a
  //  payment already went through, which callers must treat differently from
  //  an expired one — the paid session's fulfillment may still be in flight,
  //  so it must block a new checkout rather than clear the way for one.
  async expireCheckoutSession(
    checkoutSessionId: string,
  ): Promise<'expired' | 'complete'> {
    try {
      await this.stripe.checkout.sessions.expire(checkoutSessionId)
      return 'expired'
    } catch (error) {
      if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) {
        this.logger.error(
          { error: serializeError(error), checkoutSessionId },
          'Failed to expire checkout session',
        )
        throw new BadGatewayException(
          `Failed to expire checkout session ${checkoutSessionId}`,
        )
      }
    }

    // Expire raises StripeInvalidRequestError only when the session is not
    //  open: it completed, already expired, or does not exist on this
    //  environment's Stripe key. Retrieve to tell which.
    try {
      const session =
        await this.stripe.checkout.sessions.retrieve(checkoutSessionId)
      return session.status === 'complete' ? 'complete' : 'expired'
    } catch (error) {
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        this.logger.info(
          { checkoutSessionId },
          'Previous checkout session not found, skipping expiry',
        )
        return 'expired'
      }
      this.logger.error(
        { error: serializeError(error), checkoutSessionId },
        'Failed to retrieve checkout session after expiry conflict',
      )
      throw new BadGatewayException(
        `Failed to expire checkout session ${checkoutSessionId}`,
      )
    }
  }

  // Shared params for the Pro subscription Checkout Session, used by both the
  //  redirect flow (createCheckoutSession) and the embedded flow
  //  (createEmbeddedProSubscriptionCheckoutSession). The webhook
  //  (checkout.session.completed) identifies the campaign and sets isPro from
  //  metadata.userId, so both flows must carry it identically. The same ids on
  //  subscription_data stamp the SUBSCRIPTION, which is the copy that survives
  //  a lost completion webhook (ENG-11182).
  private getProSubscriptionSessionParams = async (
    user: User,
    campaignId: number,
  ): Promise<Stripe.Checkout.SessionCreateParams> => ({
    metadata: {
      userId: user.id,
      campaignId,
    },
    subscription_data: {
      metadata: {
        userId: user.id,
        campaignId,
      },
    },
    // Pin the stored customer instead of customer_email: an email-only
    // session mints a NEW Stripe customer per completed checkout, so Stripe
    // cannot dedupe duplicate Pro subscriptions itself (ENG-11084).
    customer: await this.ensureCustomer(user),
    billing_address_collection: 'auto',
    line_items: [
      {
        // We should never have more than 1 price for Pro. But if we do, this
        //  will need to be more intelligent.
        // Stripe SDK uses broad union types — default_price is string | Price | null
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        price: (await this.getPrice()) as string,
        quantity: 1,
      },
    ],
    mode: CheckoutSessionMode.SUBSCRIPTION,
    // Pinned for the same reason as the one-time session: left to Stripe's
    // dashboard set this offered bank debit, which completes checkout
    // 'unpaid' and settles days later. The completion webhook flips isPro
    // on completion, so an ACH signup was Pro before any money moved.
    payment_method_types: ['card'],
    allow_promotion_codes: true,
    // Expanding for Segment / analytics
    expand: [
      'subscription',
      'subscription.items.data.price',
      'payment_intent.payment_method',
    ],
  })

  async createCheckoutSession(user: User, campaignId: number) {
    const session = await this.stripe.checkout.sessions.create({
      ...(await this.getProSubscriptionSessionParams(user, campaignId)),
      success_url: `${WEBAPP_ROOT_URL}/dashboard/pro-upgrade/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${WEBAPP_ROOT_URL}/dashboard`,
    })

    const { url: redirectUrl, id: checkoutSessionId } = session
    return { redirectUrl, checkoutSessionId }
  }

  // Embedded (in-wizard) variant of the Pro subscription checkout. Mirrors the
  //  one-time embedded path (createCustomCheckoutSession): ui_mode 'custom' +
  //  return_url, returns a client_secret instead of a redirect url. isPro is
  //  still flipped only by the checkout.session.completed and the
  //  customer.subscription.created webhooks.
  async createEmbeddedProSubscriptionCheckoutSession(
    user: User,
    campaignId: number,
    returnUrl: string = `${WEBAPP_ROOT_URL}/dashboard/pro-upgrade?session_id={CHECKOUT_SESSION_ID}`,
  ) {
    const session = await this.stripe.checkout.sessions.create({
      ...(await this.getProSubscriptionSessionParams(user, campaignId)),
      ui_mode: 'custom',
      return_url: returnUrl,
    })

    if (!session.client_secret) {
      throw new BadGatewayException(
        'Failed to create checkout session: no client_secret returned',
      )
    }

    return {
      clientSecret: session.client_secret,
      checkoutSessionId: session.id,
    }
  }

  async createCustomCheckoutSession(
    user: User,
    payload: CustomCheckoutSessionPayload,
  ): Promise<{
    id: string
    clientSecret: string
    amount: number
  }> {
    const cleanedMetadata = Object.entries(payload.metadata || {})
      .filter(([_, value]) => value != null)
      .reduce(
        (acc, [key, value]) => ({
          ...acc,
          [key]: String(value),
        }),
        {},
      )

    const isPlan = payload.purchaseType === PurchaseType.PLAN
    const { id: userId, email } = user
    // Pinned like the Pro session: an email-only session mints a new Stripe
    // customer per completed checkout, scattering one payer's history.
    const customerId = await this.ensureCustomer(user)
    const { campaignId, organizationSlug } = payload.metadata ?? {}

    const session = await this.stripe.checkout.sessions.create({
      ui_mode: 'custom',
      mode: 'payment',
      // Explicit list: Stripe's automatic set adds BNPL options (Klarna,
      // Affirm) that are off-brand for campaign charges (product call,
      // Aug 19). Afterpay is on for plans only: the PRD wants buy now, pay
      // later on the plan price (confirmed Nov 18). Plans do not offer Amazon
      // Pay: the Nov 23 checkout design is wallets (Apple Pay, Google Pay, which
      // ride on `card`), Card and Afterpay. Bank debit is excluded
      // on purpose: it completes checkout
      // 'unpaid' and settles days later, which does not fit a text with a
      // send date two days out and left a candidate's paid sends stranded
      // (2026-09-21). Only methods that confirm at checkout stay.
      payment_method_types: isPlan
        ? ['card', 'afterpay_clearpay']
        : ['card', 'amazon_pay'],
      customer: customerId,
      // What the payer enters at checkout is saved to their own customer.
      // Nothing syncs GP profile edits to it (product call).
      customer_update: { name: 'auto', address: 'auto' },
      // A plan buyer gets an invoice so Billing history can open Stripe's
      // hosted portal.
      ...(isPlan ? { invoice_creation: { enabled: true } } : {}),
      // Stripe Tax places the buyer by billing address, and only charges
      // where we hold a registration. Never set shipping_address_collection
      // here: Stripe Tax would use the shipping address instead.
      ...(payload.collectSalesTax
        ? {
            automatic_tax: { enabled: true },
            billing_address_collection: 'required' as const,
          }
        : {}),
      // capture_method 'manual' is added only when the caller asked for a
      // hold (Win SMS hold billing), so every other checkout keeps its
      // immediate (automatic) capture. The GP ids go on the PaymentIntent as
      // well as the session because refunds, disputes and the admin campaign
      // payments search only see the PaymentIntent.
      payment_intent_data: {
        description: payload.productName,
        ...(email ? { receipt_email: email } : {}),
        ...(payload.manualCapture ? { capture_method: 'manual' as const } : {}),
        metadata: {
          userId: String(userId),
          ...(campaignId != null ? { campaignId: String(campaignId) } : {}),
          ...(organizationSlug != null
            ? { organizationSlug: String(organizationSlug) }
            : {}),
          purchaseType: payload.purchaseType,
        },
      },
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: payload.productName,
              ...(payload.productDescription
                ? { description: payload.productDescription }
                : {}),
              ...(payload.collectSalesTax ? { tax_code: PLAN_TAX_CODE } : {}),
            },
            // Tax is added on top of the plan price (product call, 2026-12-17).
            ...(payload.collectSalesTax
              ? { tax_behavior: 'exclusive' as const }
              : {}),
            unit_amount: Math.floor(payload.amount), // Stripe expects cents as integer
          },
          quantity: 1,
        },
      ],
      ...(payload.allowPromoCodes ? { allow_promotion_codes: true } : {}),
      return_url: payload.returnUrl,
      metadata: {
        ...cleanedMetadata,
        userId: String(userId),
        paymentType: payload.type,
        purchaseType: payload.purchaseType,
      },
    })

    if (!session.client_secret) {
      throw new BadGatewayException(
        'Failed to create checkout session: no client_secret returned',
      )
    }

    return {
      id: session.id,
      clientSecret: session.client_secret,
      amount:
        session.amount_total != null
          ? session.amount_total / 100
          : payload.amount / 100,
    }
  }

  async createPortalSession(customerId: string) {
    return await this.stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${WEBAPP_ROOT_URL}/profile`,
    })
  }

  async parseWebhookEvent(rawBody: Buffer, stripeSignature: string) {
    return this.stripe.webhooks.constructEvent(
      rawBody,
      stripeSignature,
      STRIPE_WEBSOCKET_SECRET,
    )
  }

  async fetchCustomerIdFromCheckoutSession(
    checkoutSessionId: string,
  ): Promise<string | null> {
    let checkoutSession: Stripe.Checkout.Session
    try {
      checkoutSession =
        await this.stripe.checkout.sessions.retrieve(checkoutSessionId)
    } catch (error) {
      this.logger.error(
        { error },
        `Failed to retrieve checkout session ${checkoutSessionId}`,
      )
      throw new BadGatewayException(
        'Failed to retrieve checkout session from Stripe',
      )
    }

    if (checkoutSession.payment_status !== 'paid') {
      this.logger.warn(
        `Checkout session ${checkoutSessionId} has status: ${checkoutSession.payment_status}`,
      )
      return null
    }

    const { customer } = checkoutSession

    if (!customer) {
      return null
    }

    if (typeof customer === 'string') {
      return customer
    }

    return customer.id
  }

  // Returns the customer as Stripe holds it, deleted ones included — a deleted
  // customer comes back as `{ deleted: true }` with none of its fields, which
  // callers have to handle rather than treat as a failure.
  async retrieveCustomer(customerId: string) {
    try {
      return await this.stripe.customers.retrieve(customerId)
    } catch (e) {
      if (e instanceof Error) {
        this.logger.error(e, `Failed to retrieve customer ${customerId}`)
        throw new BadGatewayException(
          `Failed to retrieve customer ${customerId}`,
          e.message,
        )
      }
      throw e
    }
  }

  isProSubscription(subscription: Stripe.Subscription) {
    const proProductId = STRIPE_SECRET_KEY?.includes('live')
      ? LIVE_PRODUCT_ID
      : TEST_PRODUCT_ID
    return subscription.items.data.some(({ price }) =>
      typeof price.product === 'string'
        ? price.product === proProductId
        : price.product.id === proProductId,
    )
  }

  async retrieveSubscription(
    subscriptionId: string,
    params?: Stripe.SubscriptionRetrieveParams,
  ) {
    try {
      return await this.stripe.subscriptions.retrieve(subscriptionId, params)
    } catch (e) {
      if (e instanceof Error) {
        this.logger.error(
          e,
          `Failed to retrieve subscription ${subscriptionId}`,
        )
        throw new BadGatewayException(
          `Failed to retrieve subscription ${subscriptionId}`,
          e.message,
        )
      }
      throw e
    }
  }

  // Idempotent cancel: a retry after the DB write failed, a race with the
  // customer.subscription.deleted webhook that clears details.subscriptionId,
  // or an out-of-band cancel from the Stripe dashboard all leave the caller
  // asking to cancel a subscription Stripe already shows as canceled. Stripe
  // rejects that as StripeInvalidRequestError, which would surface as a 502
  // and abort the caller's DB write — leaving the campaign stuck as Pro. Read
  // status first and treat an already-canceled sub as success.
  //
  // The status read cannot stand alone, because it is a check against state
  // somebody else can change before the cancel runs. Three layers, because
  // there are three distinct ways this races and each needs a different one:
  //
  //   already canceled when we start   -> the status read returns it
  //   two callers of THIS method       -> the idempotency key replays the first
  //                                       response rather than erroring, which
  //                                       is why the key is derived from the
  //                                       subscription and not the attempt
  //   canceled out of band mid-flight  -> the inner catch below
  //
  // The key does nothing for the third: an admin cancelling from the Stripe
  // dashboard, or an earlier retry through another code path, sends no key of
  // ours, so the cancel is rejected on its merits and only the subscription's
  // settled status says whether that rejection still got us what we wanted.
  async cancelSubscription(subscriptionId: string) {
    try {
      const existing = await this.stripe.subscriptions.retrieve(subscriptionId)
      if (existing.status === 'canceled') {
        return existing
      }
      try {
        return await this.stripe.subscriptions.cancel(
          subscriptionId,
          {},
          { idempotencyKey: `cancel-subscription-${subscriptionId}` },
        )
      } catch (e) {
        // The settled status decides, not the error class. Gating on the class
        // is both too broad and too narrow: StripeInvalidRequestError also
        // covers a mismatched idempotent replay and states Stripe refuses to
        // cancel, neither of which stopped the subscription, while a connection
        // error thrown after the cancel landed did stop it. Recovering a cancel
        // that did not happen is the expensive direction, because the caller
        // clears the campaign's Pro flag on the strength of this return.
        const settled = await this.stripe.subscriptions.retrieve(subscriptionId)
        if (settled.status !== 'canceled') {
          throw e
        }
        this.logger.info(
          { subscriptionId },
          'Subscription was canceled out of band mid-cancel; treating as success',
        )
        return settled
      }
    } catch (e) {
      // A subscription id that no longer resolves is indistinguishable from
      // success: de-Pro wants nothing billing this campaign, and nothing is.
      // Stripe answers resource_missing when the record was hard-deleted from
      // the dashboard, or when details.subscriptionId was left behind because
      // the customer.subscription.deleted webhook never fired. Both are stale
      // pointers, and a 502 over one blocks the admin from de-Pro-ing a
      // campaign that cannot be charged anyway. Callers await this for its
      // effect and read nothing, so null costs them nothing.
      if (
        e instanceof Stripe.errors.StripeInvalidRequestError &&
        e.code === 'resource_missing'
      ) {
        this.logger.info(
          { subscriptionId },
          'Subscription not found in Stripe; treating as already canceled',
        )
        return null
      }
      if (e instanceof Error) {
        this.logger.error(e, `Failed to cancel subscription ${subscriptionId}`)
        throw new BadGatewayException(
          `Failed to cancel subscription ${subscriptionId}`,
          { cause: e },
        )
      }
      throw e
    }
  }
}
