'use client'

import { ReactNode, useEffect } from 'react'
import { CheckoutProvider } from '@stripe/react-stripe-js/checkout'
import { Button, Spinner } from '@styleguide'
import CheckoutForm from './CheckoutForm'
import { useCheckoutSession } from './CheckoutSessionProvider'
import {
  STRIPE_LOAD_FAILED_MESSAGE,
  useStripeLoader,
} from 'app/dashboard/shared/stripe/useStripeLoader'

// Stripe's Appearance API needs concrete color values, so the design tokens
// are resolved from the live cascade (SSR falls back to the token defaults).
const cssColor = (name: string, fallback: string): string => {
  if (typeof window === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim()
  return value || fallback
}

// Embedded checkout styled to the design system: token colors, the app's
// Open Sans (served to Stripe's iframes via cssSrc), 8px radii, semibold
// labels — per the voter outreach pay-step decision; every custom-session
// consumer (text outreach now, robocall in phase 3) shares this look.
const elementsOptions = () => ({
  fonts: [
    {
      cssSrc:
        'https://fonts.googleapis.com/css2?family=Open+Sans:wght@400;600&display=swap',
    },
  ],
  appearance: {
    variables: {
      colorPrimary: cssColor('--color-primary', '#2f42f6'),
      colorText: cssColor('--color-foreground', '#000000'),
      colorTextSecondary: cssColor('--color-muted-foreground', '#70757A'),
      colorDanger: cssColor('--color-destructive', '#E00C30'),
      fontFamily: "'Open Sans', sans-serif",
      borderRadius: '8px',
    },
    rules: {
      '.Label': {
        fontWeight: '600',
        color: cssColor('--color-foreground', '#000000'),
      },
    },
  },
})

export type CheckoutPaymentProps = {
  onPaymentSuccess?: (sessionId: string) => void
  // Used when there is no Stripe session id client-side (the Pro subscription),
  // where fulfillment happens via the webhook and the form just confirms.
  onPaymentConfirmed?: () => void | Promise<void>
  onPaymentError?: (errorMessage: string) => void
  // Stripe's total in dollars, re-reported whenever it changes (a promo code
  // applying or being removed). The session amount the parent holds is the
  // pre-discount price, so anything outside the form that states the charge
  // has to read this instead.
  onTotalChange?: (totalDollars: number) => void
  submitLabel?: string
  // Per-campaign pricing form: wallet buttons, accordion methods.
  walletsAndAccordion?: boolean
  hidePromoSection?: boolean
  // For a caller that presses Pay from outside the form (a flow footer): the
  // form's id, so the button can submit it, and a flag to drop the form's own
  // button. `onSubmittingChange` reports the confirm in flight so the outside
  // button can show it.
  formId?: string
  hideSubmit?: boolean
  onSubmittingChange?: (submitting: boolean) => void
  // Lays out chrome around the form (card, order summary) inside the
  // CheckoutProvider so it can read the live total via Stripe's useCheckout —
  // e.g. the Pro plan payment step.
  renderLayout?: (form: ReactNode, stripeReady: boolean) => ReactNode
  // Reports when the Stripe form is mounted and usable, so an outside pay
  // button (a flow footer) can stay disabled while Stripe.js loads or fails.
  onReadyChange?: (ready: boolean) => void
}

const CheckoutPayment: React.FC<CheckoutPaymentProps> = ({
  onPaymentSuccess,
  onPaymentConfirmed,
  onPaymentError,
  onTotalChange,
  submitLabel,
  walletsAndAccordion,
  hidePromoSection,
  formId,
  hideSubmit,
  onSubmittingChange,
  renderLayout,
  onReadyChange,
}) => {
  const { checkoutSession } = useCheckoutSession()
  const { stripePromise, loadFailed, retry } = useStripeLoader(
    Boolean(checkoutSession?.clientSecret),
  )
  const isReady = Boolean(
    checkoutSession?.clientSecret && stripePromise && !loadFailed,
  )

  useEffect(() => {
    onReadyChange?.(isReady)
  }, [isReady, onReadyChange])

  if (!checkoutSession?.clientSecret) return null

  if (loadFailed || !stripePromise) {
    const status = loadFailed ? (
      <div className="space-y-4">
        <p role="alert" className="text-sm text-destructive">
          {STRIPE_LOAD_FAILED_MESSAGE}
        </p>
        <Button type="button" size="large" className="w-full" onClick={retry}>
          Try again
        </Button>
      </div>
    ) : (
      <div className="flex justify-center py-6">
        <Spinner />
      </div>
    )
    return renderLayout ? renderLayout(status, false) : status
  }

  const form = (
    <CheckoutForm
      onSuccess={onPaymentSuccess}
      onConfirmed={onPaymentConfirmed}
      onError={onPaymentError}
      onTotalChange={onTotalChange}
      sessionId={checkoutSession.id}
      submitLabel={submitLabel}
      walletsAndAccordion={walletsAndAccordion}
      hidePromoSection={hidePromoSection}
      formId={formId}
      hideSubmit={hideSubmit}
      onSubmittingChange={onSubmittingChange}
    />
  )

  return (
    <CheckoutProvider
      stripe={stripePromise}
      options={{
        clientSecret: checkoutSession.clientSecret,
        elementsOptions: elementsOptions(),
      }}
    >
      {renderLayout ? renderLayout(form, true) : form}
    </CheckoutProvider>
  )
}

export default CheckoutPayment
