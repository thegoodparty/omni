'use client'

import { useCallback, useEffect, useState } from 'react'
import { loadStripe } from '@stripe/stripe-js/pure'
import type { Stripe } from '@stripe/stripe-js'
import { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY } from 'appEnv'

export const STRIPE_LOAD_FAILED_MESSAGE =
  "We couldn't load the payment form. Check your connection and try again."

let stripePromise: Promise<Stripe | null> | null = null

// Stripe.js is requested when the first payment surface mounts, not when this
// module is imported: the dashboard chat statically imports a payment
// component on every page, and an eager load put a js.stripe.com request and
// an unhandled rejection on pages with no payment form (ENG-12025). The
// promise stays shared so every payment surface reuses one loader.
const loadSharedStripe = (): Promise<Stripe | null> => {
  if (!stripePromise) {
    const promise = loadStripe(NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)
    stripePromise = promise
    // A failed script load clears the cache so a retry after the network
    // returns requests Stripe.js again. Handling the rejection here also keeps
    // the shared promise from becoming an uncaught rejection.
    promise.catch(() => {
      if (stripePromise === promise) stripePromise = null
    })
  }
  return stripePromise
}

type StripeLoaderState = {
  stripePromise: Promise<Stripe | null> | null
  loadFailed: boolean
}

export const useStripeLoader = (enabled: boolean) => {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<StripeLoaderState>({
    stripePromise: null,
    loadFailed: false,
  })

  useEffect(() => {
    if (!enabled) {
      setState({ stripePromise: null, loadFailed: false })
      return
    }

    let active = true
    setState({ stripePromise: null, loadFailed: false })
    const promise = loadSharedStripe()
    promise.then(
      () => {
        if (active) setState({ stripePromise: promise, loadFailed: false })
      },
      () => {
        if (active) setState({ stripePromise: null, loadFailed: true })
      },
    )

    return () => {
      active = false
    }
  }, [enabled, attempt])

  const retry = useCallback(() => {
    setState({ stripePromise: null, loadFailed: false })
    setAttempt((current) => current + 1)
  }, [])

  return { ...state, retry }
}
