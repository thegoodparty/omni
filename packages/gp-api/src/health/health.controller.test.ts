import { useTestService } from '@/test-service'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpStatus } from '@nestjs/common'
import type { MockInstance } from 'vitest'
import { HealthService } from './health.service'

const service = useTestService()

// The spy is restored explicitly rather than with `vi.restoreAllMocks()`: that
// also restores the harness's own spies, and the next request then arrives
// unauthenticated (401) for reasons that have nothing to do with this file.
let checkHealth: MockInstance | undefined

afterEach(() => {
  checkHealth?.mockRestore()
  checkHealth = undefined
})

describe('GET /v1/health/live', () => {
  it('answers 200 without auth and without asking the database', async () => {
    // The property the ALB health check depends on, asserted through the route
    // rather than inferred from a 200: if this handler ever asks the database
    // again, a restart of that database takes every task out of service
    // (ENG-11891).
    checkHealth = vi
      .spyOn(service.app.get(HealthService), 'checkHealth')
      .mockResolvedValue(false)

    // The harness client attaches a valid token to every request that leaves
    // `Authorization` unset, so a bare request would still be authenticated and
    // a route that started requiring auth would keep answering 200. A bad
    // token is ignored by a public route and 401s a guarded one, which is the
    // distinction the ALB probe depends on: it sends no credentials at all.
    const res = await service.client.get('/v1/health/live', {
      headers: { Authorization: 'Bearer invalid.token.value' },
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toBe('OK')
    expect(checkHealth).not.toHaveBeenCalled()
  })
})

describe('GET /v1/health', () => {
  it('stays the readiness signal and fails when the database does', async () => {
    // Readiness keeps its database check, which is what makes it different
    // from the liveness path above.
    checkHealth = vi
      .spyOn(service.app.get(HealthService), 'checkHealth')
      .mockResolvedValue(false)

    const res = await service.client.get('/v1/health', {
      validateStatus: () => true,
    })

    expect(res.status).toBe(HttpStatus.SERVICE_UNAVAILABLE)
  })
})
