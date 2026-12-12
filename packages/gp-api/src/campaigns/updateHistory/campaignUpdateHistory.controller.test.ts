import { randomUUID } from 'crypto'
import { useTestService } from '@/test-service'
import { describe, expect, it } from 'vitest'

const service = useTestService()

describe('GET /v1/campaigns/mine/update-history', () => {
  const seedCampaign = async (
    slug: string,
    details: { electionDate: string },
    didWin: boolean | null,
  ) => {
    await service.prisma.organization.create({
      data: { slug, ownerId: service.user.id },
    })
    return service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: `${slug}-campaign`,
        organizationSlug: slug,
        details,
        didWin,
      },
    })
  }

  it('resolves the active campaign when no slug is given, not the first', async () => {
    // Concluded campaign created first, so the old findByUserId (first row)
    // would have picked it; the active one is created second.
    const concluded = await seedCampaign(
      'campaign-1',
      { electionDate: '2099-11-03' },
      true,
    )
    const active = await seedCampaign(
      'campaign-2',
      { electionDate: '2099-11-03' },
      null,
    )

    await service.prisma.campaignUpdateHistory.create({
      data: {
        campaignId: concluded.id,
        userId: service.user.id,
        type: 'calls',
        quantity: 1,
      },
    })
    await service.prisma.campaignUpdateHistory.create({
      data: {
        campaignId: active.id,
        userId: service.user.id,
        type: 'doorKnocking',
        quantity: 2,
      },
    })

    const result = await service.client.get('/v1/campaigns/mine/update-history')

    expect(result.status).toBe(200)
    expect(result.data).toHaveLength(1)
    expect(result.data[0]).toMatchObject({
      campaignId: active.id,
      type: 'doorKnocking',
    })
  })

  it('returns 404 when the user has no active campaign', async () => {
    await seedCampaign('campaign-3', { electionDate: '2099-11-03' }, true)

    const result = await service.client.get('/v1/campaigns/mine/update-history')

    expect(result.status).toBe(404)
  })

  it('names each entry author, not the requesting user', async () => {
    const campaign = await seedCampaign(
      'campaign-5',
      { electionDate: '2099-11-03' },
      null,
    )
    const coworker = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'coworker@goodparty.org',
        firstName: 'Dana',
        lastName: 'Okafor',
      },
    })
    await service.prisma.campaignUpdateHistory.create({
      data: {
        campaignId: campaign.id,
        userId: coworker.id,
        type: 'calls',
        quantity: 3,
      },
    })

    const result = await service.client.get('/v1/campaigns/mine/update-history')

    expect(result.status).toBe(200)
    expect(result.data).toHaveLength(1)
    expect(result.data[0].user.name).toBe('Dana Okafor')
  })

  it('nulls an empty-string avatar rather than passing it through', async () => {
    const campaign = await seedCampaign(
      'campaign-4',
      { electionDate: '2099-11-03' },
      null,
    )
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { avatar: '' },
    })
    await service.prisma.campaignUpdateHistory.create({
      data: {
        campaignId: campaign.id,
        userId: service.user.id,
        type: 'calls',
        quantity: 1,
      },
    })

    const result = await service.client.get('/v1/campaigns/mine/update-history')

    expect(result.status).toBe(200)
    expect(result.data[0].user.avatar).toBeNull()
  })
})
