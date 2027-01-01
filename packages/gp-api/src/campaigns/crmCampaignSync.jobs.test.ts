import { randomUUID } from 'node:crypto'
import { NotFoundException } from '@nestjs/common'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { HubspotService } from '@/crm/hubspot.service'
import { ElectionsService } from '@/elections/services/elections.service'
import { JobsService } from '@/jobs/jobs.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { useTestService } from '@/test-service'
import { describe, expect, it, vi } from 'vitest'

const service = useTestService({ jobs: true })

const HEADER = 'x-organization-slug'

const seedCampaign = async (organization?: {
  positionId?: string
  overrideDistrictId?: string
}) => {
  const slug = `crm-sync-job-${randomUUID()}`
  const org = await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id, ...organization },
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
  // The save must queue the HubSpot write, not run it, and the queued job must
  // still perform it. Spying on trackCampaign also keeps the HubSpot client
  // out of the test: the job's outcome is that the sync ran for this campaign.
  //
  // The assertion is the queue send, not "the sync has not run yet": with
  // workers on, `useListenNotify` lets the send's NOTIFY wake the job, which can
  // finish before the PUT resolves. The send happens inside the request, so it
  // is the deterministic half; the next case covers the timing.
  it('queues the sync for the campaign and runs it after the save', async () => {
    const { org, campaign } = await seedCampaign()
    const jobs = service.app.get(JobsService)
    const crm = service.app.get(CrmCampaignsService)
    const sendSpy = vi.spyOn(jobs, 'send')
    const trackSpy = vi.spyOn(crm, 'trackCampaign').mockResolvedValue(undefined)

    const result = await service.client.put(
      '/v1/campaigns/mine',
      { details: { city: 'Oakland' } },
      { headers: { [HEADER]: org.slug } },
    )

    expect(result.status).toBe(200)
    expect(sendSpy).toHaveBeenCalledWith(
      'crmCampaignSync',
      { campaignId: campaign.id },
      { group: `crm-campaign:${campaign.id}` },
    )

    await service.jobs.settle()

    expect(trackSpy).toHaveBeenCalledWith(campaign.id)
    trackSpy.mockRestore()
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
    trackSpy.mockRestore()
  })

  // ENG-12027: a deleted election-database row is a data-repair job, not a
  // permanent job failure. The resolver warns for the stale-row alert and
  // omits the missing piece, so the sync completes without a dead letter.
  it.each([
    {
      case: 'override district',
      organization: {
        overrideDistrictId: '995a0a33-4322-b7da-e73e-b54e72aaaad2',
      },
      staleField: 'overrideDistrictId' as const,
    },
    {
      case: 'position',
      organization: { positionId: '00000000-0000-4000-8000-000000000001' },
      staleField: 'positionId' as const,
    },
  ])(
    'completes without a dead letter when the org points at a deleted $case',
    async ({ organization, staleField }) => {
      const { org, campaign } = await seedCampaign(organization)
      const elections = service.app.get(ElectionsService)
      const staleSpy =
        staleField === 'overrideDistrictId'
          ? vi
              .spyOn(elections, 'getDistrict')
              .mockRejectedValue(new NotFoundException('District not found'))
          : vi
              .spyOn(elections, 'getPositionById')
              .mockRejectedValue(new NotFoundException('Position not found'))
      const hubspot = service.app.get(HubspotService)
      const configuredSpy = vi
        .spyOn(hubspot, 'isConfigured', 'get')
        .mockReturnValue(true)
      const clientSpy = vi.spyOn(hubspot, 'client', 'get').mockReturnValue({
        crm: {
          companies: {
            basicApi: { create: vi.fn().mockResolvedValue(undefined) },
          },
        },
      } as never)
      const warn = vi.spyOn(
        service.app.get(OrganizationsService).logger,
        'warn',
      )

      try {
        await service.app
          .get(JobsService)
          .send('crmCampaignSync', { campaignId: campaign.id })

        expect(await service.jobs.settle()).toEqual({ deadLetters: [] })
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({
            slug: org.slug,
            [staleField]: expect.any(String),
          }),
          expect.stringContaining(
            'Organization references an election database row',
          ),
        )
      } finally {
        staleSpy.mockRestore()
        configuredSpy.mockRestore()
        clientSpy.mockRestore()
        warn.mockRestore()
      }
    },
  )
})
