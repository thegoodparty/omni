import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { useTestService } from '@/test-service'

const service = useTestService({ jobs: true })

const LIST_PATH = '/v1/admin/jobs'

const queuedRows = async (name: string) => {
  const rows = await service.prisma.$queryRaw<
    Array<{ state: string; data: object }>
  >`SELECT state::text, data FROM pgboss.job
    WHERE name = ${name} AND state IN ('created', 'retry', 'active')`
  return rows
}

describe('admin job dispatch', () => {
  beforeEach(() => {
    vi.spyOn(
      service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
      'verifyM2MToken',
    ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
    service.client.defaults.headers.Authorization = 'Bearer mt_test'
  })

  it('rejects a session user', async () => {
    delete service.client.defaults.headers.Authorization
    const res = await service.client.get(LIST_PATH)

    expect(res.status).toBe(HttpStatus.FORBIDDEN)
  })

  it('lists only the jobs marked dispatchable, with their payload schemas', async () => {
    const res = await service.client.get(LIST_PATH)

    expect(res.status).toBe(HttpStatus.OK)
    const names = res.data.map((job: { name: string }) => job.name)
    expect(names).toEqual(['winOfficeResearchBackfill', 'winReplyBackfill'])
    const reply = res.data.find(
      (job: { name: string }) => job.name === 'winReplyBackfill',
    )
    expect(reply.inputSchema).toMatchObject({
      type: 'object',
      properties: { dryRun: { type: 'boolean' } },
      required: ['dryRun'],
    })
  })

  it('queues a dispatchable job and returns its id', async () => {
    const res = await service.client.post(`${LIST_PATH}/winReplyBackfill`, {
      data: { dryRun: true },
    })

    expect(res.status).toBe(HttpStatus.ACCEPTED)
    expect(res.data.jobId).toEqual(expect.any(String))
    const [row] = await queuedRows('winReplyBackfill')
    expect(row?.data).toEqual({ dryRun: true })
  })

  it('refuses a payload the job schema rejects', async () => {
    const res = await service.client.post(`${LIST_PATH}/winReplyBackfill`, {
      data: { dryRun: 'yes' },
    })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(await queuedRows('winReplyBackfill')).toEqual([])
  })

  it('refuses a job that is not dispatchable', async () => {
    const res = await service.client.post(`${LIST_PATH}/winOfficeSync`, {
      data: { campaignId: 1 },
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(await queuedRows('winOfficeSync')).toEqual([])
  })

  it('refuses a queue name that does not exist', async () => {
    const res = await service.client.post(`${LIST_PATH}/notAJob`, {
      data: {},
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})
