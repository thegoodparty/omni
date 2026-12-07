import { randomUUID } from 'node:crypto'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { useTestService } from '@/test-service'
import { describe, expect, it, vi } from 'vitest'

const service = useTestService({ jobs: true })

const HEADER = 'x-organization-slug'

const seedCampaign = async () => {
  const slug = `crm-sync-job-${randomUUID()}`
  const org = await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  const campaign = await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `crm-sync-job-${randomUUID()}`,
      details: { state: 'CA' },
      organizationSlug: slug,
    },
  })
  return { org, campaign }
}

describe('crmCampaignSync job (ENG-11842)', () => {
  // The save must answer without the HubSpot write, and the queued job must
  // still perform it. Spying on trackCampaign also keeps the HubSpot client
  // out of the test: the job's outcome is that the sync ran for this campaign.
  it('saves without the sync and then syncs the campaign from the queue', async () => {
    const { org, campaign } = await seedCampaign()
    const crm = service.app.get(CrmCampaignsService)
    const trackSpy = vi.spyOn(crm, 'trackCampaign').mockResolvedValue(undefined)

    const result = await service.client.put(
      '/v1/campaigns/mine',
      { details: { city: 'Oakland' } },
      { headers: { [HEADER]: org.slug } },
    )

    expect(result.status).toBe(200)
    expect(trackSpy).not.toHaveBeenCalled()

    await service.jobs.settle()

    expect(trackSpy).toHaveBeenCalledWith(campaign.id)
  })

  it('keeps the save fast while the queued sync is slow', async () => {
    const { org } = await seedCampaign()
    const crm = service.app.get(CrmCampaignsService)
    let releaseSync!: () => void
    const syncGate = new Promise<void>((resolve) => {
      releaseSync = resolve
    })
    const trackSpy = vi
      .spyOn(crm, 'trackCampaign')
      .mockImplementation(async () => {
        await syncGate
        return undefined
      })

    const savedAt = Date.now()
    const result = await service.client.put(
      '/v1/campaigns/mine',
      { details: { city: 'Oakland' } },
      { headers: { [HEADER]: org.slug } },
    )
    const saveMs = Date.now() - savedAt

    expect(result.status).toBe(200)
    // The gateway that killed the ticket's request gave it 120s; the save no
    // longer waits on HubSpot at all, so it answers in request time.
    expect(saveMs).toBeLessThan(5_000)

    releaseSync()
    await service.jobs.settle()
    expect(trackSpy).toHaveBeenCalledTimes(1)
  })
})
