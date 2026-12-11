import { useTestService } from '@/test-service'
import { describe, expect, it } from 'vitest'
import { HttpStatus } from '@nestjs/common'
import { HealthController } from './health.controller'
import { HealthService } from './health.service'

const service = useTestService()

describe('GET /v1/health/live', () => {
  it('answers 200 without auth', async () => {
    const res = await service.client.get('/v1/health/live')

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toBe('OK')
  })

  // The property the ALB health check depends on, asserted directly rather
  // than inferred from a 200: if this handler ever asks the database again, a
  // restart of that database takes every task out of service (ENG-11891).
  it('never calls the database check', () => {
    let askedTheDatabase = false
    const controller = new HealthController({
      checkHealth: () => {
        askedTheDatabase = true
        return Promise.resolve(true)
      },
    } as unknown as HealthService)

    expect(controller.getLiveness()).toBe('OK')
    expect(askedTheDatabase).toBe(false)
  })
})

describe('GET /v1/health', () => {
  it('stays the readiness signal: 200 while the database answers', async () => {
    const res = await service.client.get('/v1/health')

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toBe('OK')
  })
})
