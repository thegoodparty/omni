import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Stripe } from '@stripe/stripe-js'

const stripeModule = vi.hoisted(() => ({ loadStripe: vi.fn() }))

vi.mock('@stripe/stripe-js/pure', () => ({
  loadStripe: (...args: unknown[]) => stripeModule.loadStripe(...args),
}))

const loadHook = async () => {
  vi.resetModules()
  const { useStripeLoader } = await import('./useStripeLoader')
  return useStripeLoader
}

beforeEach(() => {
  stripeModule.loadStripe.mockReset()
})

describe('useStripeLoader', () => {
  it('does not request Stripe.js until a payment surface enables it', async () => {
    const useStripeLoader = await loadHook()

    const { result } = renderHook(() => useStripeLoader(false))

    expect(stripeModule.loadStripe).not.toHaveBeenCalled()
    expect(result.current).toMatchObject({
      stripePromise: null,
      loadFailed: false,
    })
  })

  it('shares one lazy promise across payment surfaces', async () => {
    const deferred = Promise.withResolvers<Stripe | null>()
    stripeModule.loadStripe.mockReturnValue(deferred.promise)
    const useStripeLoader = await loadHook()

    const first = renderHook(() => useStripeLoader(true))
    const second = renderHook(() => useStripeLoader(true))

    expect(stripeModule.loadStripe).toHaveBeenCalledTimes(1)

    await act(async () => {
      deferred.resolve(null)
      await deferred.promise
    })

    await waitFor(() =>
      expect(first.result.current.stripePromise).toBe(deferred.promise),
    )
    expect(second.result.current.stripePromise).toBe(deferred.promise)
  })

  it('reports a failed load and requests Stripe.js again on retry', async () => {
    stripeModule.loadStripe
      .mockRejectedValueOnce(new Error('Failed to load Stripe.js'))
      .mockResolvedValueOnce(null)
    const useStripeLoader = await loadHook()

    const { result } = renderHook(() => useStripeLoader(true))

    await waitFor(() => expect(result.current.loadFailed).toBe(true))
    expect(result.current.stripePromise).toBeNull()

    act(() => result.current.retry())

    await waitFor(() => expect(result.current.stripePromise).not.toBeNull())
    expect(result.current.loadFailed).toBe(false)
    expect(stripeModule.loadStripe).toHaveBeenCalledTimes(2)
  })
})
