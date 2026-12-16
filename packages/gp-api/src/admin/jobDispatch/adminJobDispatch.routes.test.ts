import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { OutreachInboundSweepService } from '@/outreach/services/outreachInboundSweep.service'
import { useTestService } from '@/test-service'

const service = useTestService({ jobs: true })

const LIST_PATH = '/v1/admin/jobs'

// The worker is the outcome a dispatch is for, so the suite watches it run
// rather than reading queue rows (src/jobs/AGENTS.md § Tests).
const watchWinReplyBackfill = () =>
  vi
    .spyOn(OutreachInboundSweepService.prototype, 'runWinReplyBackfill')
    .mockResolvedValue(undefined)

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
    expect(names).toEqual([
      'campaignRaceBackfill',
      'winOfficeResearchBackfill',
      'winReplyBackfill',
    ])
    const reply = res.data.find(
      (job: { name: string }) => job.name === 'winReplyBackfill',
    )
    expect(reply.inputSchema).toMatchObject({
      type: 'object',
      properties: { dryRun: { type: 'boolean' } },
      required: ['dryRun'],
    })
  })

  it('queues a dispatchable job that runs with the payload it was given', async () => {
    const worker = watchWinReplyBackfill()

    const res = await service.client.post(`${LIST_PATH}/winReplyBackfill`, {
      data: { dryRun: true },
    })
    await service.jobs.settle()

    expect(res.status).toBe(HttpStatus.ACCEPTED)
    expect(res.data.jobId).toEqual(expect.any(String))
    expect(worker).toHaveBeenCalledTimes(1)
    expect(worker.mock.calls[0]?.[0]).toMatchObject({ data: { dryRun: true } })
  })

  it('refuses a payload the job schema rejects', async () => {
    const worker = watchWinReplyBackfill()

    const res = await service.client.post(`${LIST_PATH}/winReplyBackfill`, {
      data: { dryRun: 'yes' },
    })
    await service.jobs.settle()

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(worker).not.toHaveBeenCalled()
  })

  it('refuses a job that is not dispatchable', async () => {
    const worker = vi
      .spyOn(CrmCampaignsService.prototype, 'trackCampaign')
      .mockResolvedValue(undefined)

    const res = await service.client.post(`${LIST_PATH}/crmCampaignSync`, {
      data: { campaignId: 1 },
    })
    await service.jobs.settle()

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(worker).not.toHaveBeenCalled()
  })

  it('refuses a queue name that does not exist', async () => {
    const res = await service.client.post(`${LIST_PATH}/notAJob`, {
      data: {},
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})
