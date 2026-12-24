import { describe, expect, it } from 'vitest'
import {
  checkMarketingRevalidateSecret,
  MARKETING_REVALIDATE_URL,
} from './marketing-revalidation'

type FetchCall = { url: string; init?: RequestInit }

const fetchReturning = (
  status: number,
  calls: FetchCall[] = [],
): typeof fetch =>
  (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(null, { status })
  }) as typeof fetch

describe('checkMarketingRevalidateSecret', () => {
  it('passes when the marketing endpoint accepts the secret', async () => {
    const calls: FetchCall[] = []
    const result = await checkMarketingRevalidateSecret(
      'prod',
      'shared-secret',
      fetchReturning(400, calls),
    )

    expect(result).toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://goodparty.org/api/revalidate-person')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(calls[0]?.init?.headers).toEqual({
      'content-type': 'application/json',
      'x-revalidate-secret': 'shared-secret',
    })
    expect(calls[0]?.init?.body).toBe('not-json')
  })

  it('checks the dev override endpoint for dev', async () => {
    const calls: FetchCall[] = []
    await checkMarketingRevalidateSecret(
      'dev',
      'shared-secret',
      fetchReturning(400, calls),
    )
    expect(calls[0]?.url).toBe(MARKETING_REVALIDATE_URL.dev)
  })

  it('fails on a 401 mismatch', async () => {
    const result = await checkMarketingRevalidateSecret(
      'prod',
      'stale-secret',
      fetchReturning(401),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.kind).toBe('mismatch')
      expect(result.message).toContain('GP_API_PROD')
      expect(result.message).toContain('401')
    }
  })

  it('fails when gp-marketing has no secret configured', async () => {
    const result = await checkMarketingRevalidateSecret(
      'dev',
      'shared-secret',
      fetchReturning(503),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.kind).toBe('not-configured')
      expect(result.message).toContain('gp-marketing develop')
    }
  })

  it('fails without a request when the gp-api secret is empty', async () => {
    const calls: FetchCall[] = []
    const result = await checkMarketingRevalidateSecret(
      'prod',
      '',
      fetchReturning(400, calls),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.kind).toBe('not-configured')
      expect(result.message).toContain('GP_API_PROD')
    }
    expect(calls).toHaveLength(0)
  })

  it('reports an unverified result when the endpoint cannot be reached', async () => {
    const result = await checkMarketingRevalidateSecret(
      'prod',
      'shared-secret',
      (async () => {
        throw new Error('network down')
      }) as typeof fetch,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.kind).toBe('unverified')
      expect(result.message).toContain('network down')
    }
  })

  it('reports an unverified result on an unexpected status', async () => {
    const result = await checkMarketingRevalidateSecret(
      'prod',
      'shared-secret',
      fetchReturning(500),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.kind).toBe('unverified')
      expect(result.message).toContain('500')
    }
  })
})
