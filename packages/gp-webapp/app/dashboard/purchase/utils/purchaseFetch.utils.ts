import { FetchError } from 'ofetch'
import { PRO_COMPLIANCE_SUPPORT_EMAIL as SUPPORT_EMAIL } from '@shared/utils/supportContact'
import { PURCHASE_TYPES } from 'helpers/purchaseTypes'
import { apiRoutes } from 'gpApi/routes'
import { clientFetch, ApiResponse } from 'gpApi/clientFetch'
import { clientRequest } from 'gpApi/typed-request'

interface CompletePurchaseResponse {
  success: boolean
}

export interface CheckoutSessionResponse {
  // `id` and `amount` come back for the one-time Custom Checkout sessions but
  // not for the Pro subscription session (gp-api returns only `clientSecret`),
  // so both are optional. Consumers already default `amount` and treat `id` as
  // an optional Stripe session id.
  id?: string
  clientSecret: string
  amount?: number
  // A Win SMS authorization hold prices the count before the free texts
  // come off; capture takes them off later. Absent on the Pro session.
  isHold?: boolean
  // The session needs a billing address so Stripe Tax can place the buyer.
  collectsSalesTax?: boolean
}

export function createCheckoutSession(
  type: string,
  metadata: Record<string, string | number | boolean | undefined>,
  receiptEmail?: string,
  returnUrl?: string,
  allowPromoCodes = true,
): Promise<ApiResponse<CheckoutSessionResponse>> {
  return clientFetch(apiRoutes.payments.createCustomCheckoutSession, {
    type,
    metadata,
    ...(receiptEmail && { receiptEmail }),
    returnUrl,
    allowPromoCodes,
  })
}

// Pro $10/mo subscription. Mounts the same embedded Stripe Custom Checkout as
// the one-time flow, but the session is created by gp-api's
// `createProCheckoutSession` (embedded mode) which returns only a
// `clientSecret`. `returnUrl` is where Stripe sends the candidate when a
// confirm requires a redirect (e.g. 3DS). `isPro` is flipped by the Stripe
// webhook, not here.
// gp-api's checkout-session guards (ENG-10771) answer with typed errorCodes;
// surfacing them verbatim left candidates staring at a generic "[POST] ...:
// 400" after filling out the whole wizard (ENG-10892). Translate each guard
// into an actionable message for the payment step's error surface.
const PRO_CHECKOUT_ERROR_MESSAGES: Record<string, string> = {
  NO_ACTIVE_CAMPAIGN:
    'Your campaign is not currently active, so we could not start a Pro ' +
    'subscription. This usually means the election date has passed or an ' +
    `election result was recorded. Contact us at ${SUPPORT_EMAIL} ` +
    'and we will get your campaign updated.',
  ALREADY_PRO: 'You already have an active Pro subscription.',
  CHECKOUT_ALREADY_COMPLETED:
    'Your payment already went through. Your account should update in a ' +
    'moment — try refreshing the page.',
  CHECKOUT_IN_PROGRESS:
    'Another checkout is already in progress. Please wait a moment and try again.',
}

// A guard refusal gp-api answers with a typed errorCode and copy the buyer can
// act on, rather than a failure nobody can fix. Kept as its own type so the
// provider can tell the two apart when it reports to Faro: a refusal is a
// state of the buyer's account, so it must not page as a defect in what we
// shipped (ENG-11837).
export class CheckoutGuardError extends Error {
  readonly errorCode: string

  constructor(errorCode: string, message: string) {
    super(message)
    this.name = 'CheckoutGuardError'
    this.errorCode = errorCode
  }
}

// CHECKOUT_IN_PROGRESS is the guard refusal the buyer is walked through: a
// previous session was still live a moment ago, the copy tells them to try
// again, and retrying is what clears it. It is a state of the buyer's own
// account, so the provider reports it as an interruption. A genuine second tab
// still gets the 409 and the guard still refuses the sale; only the report
// changes.
export const isCheckoutInterruption = (error: unknown): boolean =>
  error instanceof CheckoutGuardError &&
  error.errorCode === 'CHECKOUT_IN_PROGRESS'

export async function createProSubscriptionCheckoutSession(
  returnUrl?: string,
): Promise<CheckoutSessionResponse> {
  let data
  try {
    ;({ data } = await clientRequest(
      'POST /v1/payments/purchase/checkout-session',
      { embedded: true, returnUrl },
    ))
  } catch (err) {
    const errorCode =
      err instanceof FetchError
        ? (err.data as { errorCode?: string } | undefined)?.errorCode
        : undefined
    const message = errorCode && PRO_CHECKOUT_ERROR_MESSAGES[errorCode]
    if (message) {
      throw new CheckoutGuardError(errorCode, message)
    }
    throw err
  }

  if (!data.clientSecret) {
    throw new Error('Missing client secret for Pro subscription checkout')
  }

  return { clientSecret: data.clientSecret }
}

// gp-api's PLAN purchase guards answer with typed errorCodes, and the
// provider would otherwise show only the generic failure for them.
const PLAN_CHECKOUT_ERROR_MESSAGES: Record<string, string> = {
  PLANS_NOT_AVAILABLE: 'Plans are not available yet.',
  NOT_CAMPAIGN_OWNER:
    'Only the campaign owner can change the plan. Ask the owner to upgrade.',
  NO_ACTIVE_CAMPAIGN:
    'Your campaign is not currently active, so we could not start this ' +
    'upgrade. This usually means the election date has passed or an ' +
    `election result was recorded. Contact us at ${SUPPORT_EMAIL} ` +
    'and we will get your campaign updated.',
  SUBSCRIPTION_PLAN:
    'Your campaign is on a Pro subscription. Contact us to switch plans at ' +
    SUPPORT_EMAIL +
    '.',
  ALREADY_ON_PLAN: 'Your campaign already has this plan.',
}

export async function createPlanCheckoutSession(
  campaignId: number,
  plan: 'pro' | 'team',
  returnUrl: string,
): Promise<CheckoutSessionResponse> {
  const response = await createCheckoutSession(
    PURCHASE_TYPES.PLAN,
    { campaignId, plan },
    undefined,
    returnUrl,
  )
  if (!response.ok) {
    const body = response.data as { errorCode?: string } | undefined
    const message =
      body?.errorCode && PLAN_CHECKOUT_ERROR_MESSAGES[body.errorCode]
    throw new Error(message || 'Failed to create checkout session')
  }
  return response.data
}

export function completeCheckoutSession(
  checkoutSessionId: string,
): Promise<ApiResponse<CompletePurchaseResponse>> {
  return clientFetch(apiRoutes.payments.completeCheckoutSession, {
    checkoutSessionId,
  })
}

export function completeFreePurchase(
  purchaseType: string,
  metadata: Record<string, string | number | boolean | undefined>,
): Promise<ApiResponse<CompletePurchaseResponse>> {
  return clientFetch(apiRoutes.payments.completeFreePurchase, {
    purchaseType,
    metadata,
  })
}
