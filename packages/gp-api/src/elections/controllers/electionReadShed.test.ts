import { afterEach, describe, expect, it, vi } from 'vitest'
import { ElectionReadCacheInterceptor } from '@/elections/interceptors/electionReadCache.interceptor'
import {
  SERVICE_READ_MAX_IN_FLIGHT,
  SERVICE_READ_RETRY_AFTER_SECONDS,
} from '@/elections/interceptors/serviceReadConcurrency.interceptor'
import { PersonProfilesService } from '@/personProfiles/services/person-profiles.service'
import { useTestService } from '@/test-service'
import { signTestVercelOidcToken, useTestVercelOidc } from '@/test-vercel-oidc'

const service = useTestService()
useTestVercelOidc()

const asServiceReader = () => ({
  headers: { Authorization: `Bearer ${signTestVercelOidcToken()}` },
})

// `/published` is gated by the machine-read cap and deliberately not cached, so
// each request takes one of the 30 slots on its own.
const SHED_ROUTE = '/v1/public-person-profiles/published'
// A cached route: two identical reads arriving together collapse onto one
// downstream call, which is the path a duplicated crawl URL takes.
const CACHED_ROUTE = '/v1/elections/places?state=WY'

// A refused read must leave every caller something to act on, and must not cost
// them the 30-second wait that wedged gp-api on 2026-12-01 (ENG-11826). The unit
// test covers the interceptor; these cover what reaches the wire, which is the
// part a crawler can honour.
describe('machine read refused over the cap', () => {
  const releases: Array<() => void> = []
  let held: Array<Promise<unknown>> = []
  let listPublished: ReturnType<typeof vi.spyOn>

  const pendingRead = () =>
    new Promise<never[]>((resolve) =>
      releases.push(() => resolve([])),
    ) as unknown as ReturnType<PersonProfilesService['listPublished']>

  const holdEverySlot = async () => {
    listPublished = vi
      .spyOn(service.app.get(PersonProfilesService), 'listPublished')
      .mockImplementation(pendingRead)
    held = Array.from({ length: SERVICE_READ_MAX_IN_FLIGHT }, () =>
      service.client.get(SHED_ROUTE, asServiceReader()),
    )
    await vi.waitFor(
      () => {
        if (listPublished.mock.calls.length < SERVICE_READ_MAX_IN_FLIGHT)
          throw new Error('the read slots have not all filled yet')
      },
      { timeout: 10_000 },
    )
  }

  afterEach(async () => {
    // Release every slot even when an assertion failed: the budget is static
    // and outlives this file's app, so a leak refuses reads in the next file.
    for (const release of releases.splice(0)) release()
    await Promise.allSettled(held)
    held = []
    listPublished?.mockRestore()
  })

  it('answers 503 with Retry-After after the short wait, not after 30s', async () => {
    await holdEverySlot()

    const startedAt = Date.now()
    const refused = await service.client.get(SHED_ROUTE, asServiceReader())
    const waitedMs = Date.now() - startedAt

    expect(refused.status).toBe(503)
    expect(refused.data).toEqual({
      statusCode: 503,
      message: 'Election data is busy',
      error: 'Service Unavailable',
    })
    expect(refused.headers['retry-after']).toBe(
      String(SERVICE_READ_RETRY_AFTER_SECONDS),
    )
    // A literal, not the constant: the bound must not move with the wait it is
    // meant to catch a regression of.
    expect(waitedMs).toBeLessThan(5_000)
  })

  it('answers the duplicate that joined a refused read with the same Retry-After', async () => {
    await holdEverySlot()

    const responses = await Promise.all(
      Array.from({ length: 2 }, () =>
        service.client.get(CACHED_ROUTE, asServiceReader()),
      ),
    )

    for (const response of responses) {
      expect(response.status).toBe(503)
      expect(response.headers['retry-after']).toBe(
        String(SERVICE_READ_RETRY_AFTER_SECONDS),
      )
    }

    // The two assertions above hold whether or not the duplicate joined: a
    // duplicate that missed the cache would take its own place in the cap's
    // queue, be refused on its own, and `HttpExceptionFilter` would write the
    // same 503 and `Retry-After`. The counters are what tell the two apart, and
    // the join is the path that made the hint travel on the exception instead
    // of on the reply: a joiner never reaches `refuse()`, it rethrows the
    // exception the first request got. `useTestService` clears the cache and
    // its counters before every test.
    const { joins, misses } = (
      ElectionReadCacheInterceptor as unknown as {
        counters: { joins: number; misses: number }
      }
    ).counters
    // One read went downstream; the duplicate collapsed onto it.
    expect(misses).toBe(1)
    expect(joins).toBe(1)
  })
})
