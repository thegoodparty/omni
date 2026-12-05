import { describe, it, expect, vi, beforeEach } from 'vitest'
import { http, HttpResponse, delay } from 'msw'
import { act } from '@testing-library/react'
import { mswServer } from 'helpers/test-utils/api-mocking'
import { render } from 'helpers/test-utils/render'
import { PURCHASE_TYPES } from 'helpers/purchaseTypes'
import {
  CheckoutSessionProvider,
  useCheckoutSession,
  CheckoutSessionContextValue,
} from './CheckoutSessionProvider'
import { CheckoutGuardError } from 'app/dashboard/purchase/utils/purchaseFetch.utils'

const { reportClientErrorMock, reportClientInterruptionMock } = vi.hoisted(
  () => ({
    reportClientErrorMock: vi.fn(),
    reportClientInterruptionMock: vi.fn(),
  }),
)

vi.mock('@shared/observability/reportClientError', () => ({
  reportClientError: reportClientErrorMock,
  reportClientInterruption: reportClientInterruptionMock,
}))

const LEGACY_URL = '/api/v1/payments/purchase/create-checkout-session'

const captureContext = (ref: {
  current: CheckoutSessionContextValue | null
}) => {
  const Probe = () => {
    ref.current = useCheckoutSession()
    return null
  }
  return Probe
}

describe('CheckoutSessionProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('caches the resolved clientSecret and only hits the network once', async () => {
    let hits = 0
    mswServer.use(
      http.post(LEGACY_URL, () => {
        hits += 1
        return HttpResponse.json(
          { id: 'cs_1', clientSecret: 'secret-1', amount: 500 },
          { status: 200 },
        )
      }),
    )

    const ref: { current: CheckoutSessionContextValue | null } = {
      current: null,
    }
    const Probe = captureContext(ref)

    render(
      <CheckoutSessionProvider type={PURCHASE_TYPES.DOMAIN_REGISTRATION}>
        <Probe />
      </CheckoutSessionProvider>,
    )

    let first = ''
    await act(async () => {
      first = await ref.current!.fetchClientSecret()
    })
    // ref.current is re-captured above after the state update settles, so
    // this second call reads the just-updated `checkoutSession` and takes
    // the cache-hit branch instead of firing a second request.
    const second = await ref.current!.fetchClientSecret()

    expect(first).toBe('secret-1')
    expect(second).toBe('secret-1')
    expect(hits).toBe(1)
  })

  it('dedupes two concurrent in-flight calls into a single network request', async () => {
    let hits = 0
    mswServer.use(
      http.post(LEGACY_URL, async () => {
        hits += 1
        await delay(50)
        return HttpResponse.json(
          { id: 'cs_1', clientSecret: 'secret-1', amount: 500 },
          { status: 200 },
        )
      }),
    )

    const ref: { current: CheckoutSessionContextValue | null } = {
      current: null,
    }
    const Probe = captureContext(ref)

    render(
      <CheckoutSessionProvider type={PURCHASE_TYPES.DOMAIN_REGISTRATION}>
        <Probe />
      </CheckoutSessionProvider>,
    )

    let first = ''
    let second = ''
    await act(async () => {
      ;[first, second] = await Promise.all([
        ref.current!.fetchClientSecret(),
        ref.current!.fetchClientSecret(),
      ])
    })

    expect(first).toBe('secret-1')
    expect(second).toBe('secret-1')
    expect(hits).toBe(1)
  })

  it('rejects with "Invalid purchase type" when type is not recognized and no createSession is injected', async () => {
    const ref: { current: CheckoutSessionContextValue | null } = {
      current: null,
    }
    const Probe = captureContext(ref)

    render(
      <CheckoutSessionProvider type="not_a_type">
        <Probe />
      </CheckoutSessionProvider>,
    )

    await act(async () => {
      await expect(ref.current!.fetchClientSecret()).rejects.toThrow(
        'Invalid purchase type',
      )
    })
    expect(reportClientErrorMock).toHaveBeenCalled()
  })

  it("surfaces gp-api's message on a 4xx response", async () => {
    // Nest serializes a BadRequestException, and the Stripe validation error
    // the controller rethrows, as `{ statusCode, message }`.
    const message =
      "The Checkout Session's total amount due must add up to at least $0.50 USD"
    mswServer.use(
      http.post(LEGACY_URL, () =>
        HttpResponse.json({ statusCode: 400, message }, { status: 400 }),
      ),
    )

    const ref: { current: CheckoutSessionContextValue | null } = {
      current: null,
    }
    const Probe = captureContext(ref)

    render(
      <CheckoutSessionProvider type={PURCHASE_TYPES.DOMAIN_REGISTRATION}>
        <Probe />
      </CheckoutSessionProvider>,
    )

    await act(async () => {
      await expect(ref.current!.fetchClientSecret()).rejects.toThrow(message)
    })
    expect(ref.current!.error).toBe(message)
    expect(reportClientErrorMock).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ message, status: 400 }),
    )
  })

  it('keeps the generic message on a 5xx and reports the server one', async () => {
    mswServer.use(
      http.post(LEGACY_URL, () =>
        HttpResponse.json(
          { statusCode: 500, message: 'Internal server error' },
          { status: 500 },
        ),
      ),
    )

    const ref: { current: CheckoutSessionContextValue | null } = {
      current: null,
    }
    const Probe = captureContext(ref)

    render(
      <CheckoutSessionProvider type={PURCHASE_TYPES.DOMAIN_REGISTRATION}>
        <Probe />
      </CheckoutSessionProvider>,
    )

    await act(async () => {
      await expect(ref.current!.fetchClientSecret()).rejects.toThrow(
        'Failed to create checkout session',
      )
    })
    expect(ref.current!.error).toBe('Failed to create checkout session')
    expect(reportClientErrorMock).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        status: 500,
        serverMessage: 'Internal server error',
      }),
    )
  })

  it('keeps the generic message on a non-JSON edge response and reports its status', async () => {
    mswServer.use(
      http.post(
        LEGACY_URL,
        () =>
          new HttpResponse('<html>502 Bad Gateway</html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html' },
          }),
      ),
    )

    const ref: { current: CheckoutSessionContextValue | null } = {
      current: null,
    }
    const Probe = captureContext(ref)

    render(
      <CheckoutSessionProvider type={PURCHASE_TYPES.DOMAIN_REGISTRATION}>
        <Probe />
      </CheckoutSessionProvider>,
    )

    await act(async () => {
      await expect(ref.current!.fetchClientSecret()).rejects.toThrow(
        'Failed to create checkout session',
      )
    })
    expect(ref.current!.error).toBe('Failed to create checkout session')
    expect(reportClientErrorMock).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ status: 502 }),
    )
  })

  it('uses an injected createSession and never calls the legacy URL', async () => {
    let legacyHits = 0
    mswServer.use(
      http.post(LEGACY_URL, () => {
        legacyHits += 1
        return HttpResponse.json(
          { id: 'cs_1', clientSecret: 'legacy-secret', amount: 500 },
          { status: 200 },
        )
      }),
    )

    const createSession = vi.fn().mockResolvedValue({
      clientSecret: 'injected-secret',
    })

    const ref: { current: CheckoutSessionContextValue | null } = {
      current: null,
    }
    const Probe = captureContext(ref)

    render(
      <CheckoutSessionProvider createSession={createSession}>
        <Probe />
      </CheckoutSessionProvider>,
    )

    let secret = ''
    await act(async () => {
      secret = await ref.current!.fetchClientSecret()
    })

    expect(secret).toBe('injected-secret')
    expect(legacyHits).toBe(0)
  })

  it('rejects and surfaces the message when an injected createSession throws', async () => {
    const createSession = vi.fn().mockRejectedValue(new Error('boom'))

    const ref: { current: CheckoutSessionContextValue | null } = {
      current: null,
    }
    const Probe = captureContext(ref)

    render(
      <CheckoutSessionProvider createSession={createSession}>
        <Probe />
      </CheckoutSessionProvider>,
    )

    await act(async () => {
      await expect(ref.current!.fetchClientSecret()).rejects.toThrow('boom')
    })
    expect(ref.current!.error).toBe('boom')
    expect(reportClientErrorMock).toHaveBeenCalled()
  })

  it('reports a CHECKOUT_IN_PROGRESS refusal as an interruption, not an exception (ENG-11837)', async () => {
    const refusal = new CheckoutGuardError(
      'CHECKOUT_IN_PROGRESS',
      'Another checkout is already in progress. Please wait a moment and try again.',
    )
    const createSession = vi.fn().mockRejectedValue(refusal)

    const ref: { current: CheckoutSessionContextValue | null } = {
      current: null,
    }
    const Probe = captureContext(ref)

    render(
      <CheckoutSessionProvider createSession={createSession}>
        <Probe />
      </CheckoutSessionProvider>,
    )

    await act(async () => {
      await expect(ref.current!.fetchClientSecret()).rejects.toThrow(
        'Another checkout is already in progress',
      )
    })
    // The buyer still sees the copy; only the report kind changes.
    expect(ref.current!.error).toContain('Another checkout is already')
    expect(reportClientErrorMock).not.toHaveBeenCalled()
    expect(reportClientInterruptionMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        message: expect.stringContaining('Another checkout is already'),
      }),
    )
  })

  it('throws when useCheckoutSession is used outside a CheckoutSessionProvider', () => {
    const Probe = () => {
      useCheckoutSession()
      return null
    }

    expect(() => render(<Probe />)).toThrow(
      'useCheckoutSession must be used within a CheckoutSessionProvider',
    )
  })
})
