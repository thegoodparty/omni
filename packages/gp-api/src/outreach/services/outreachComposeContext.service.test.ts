import { beforeEach, describe, expect, it } from 'vitest'
import { useTestService } from '@/test-service'
import { Campaign } from '../../generated/prisma'
import { OutreachComposeContextService } from './outreachComposeContext.service'

const service = useTestService()

let campaign: Campaign
let orgSlug: string

beforeEach(async () => {
  orgSlug = 'campaign-881'
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  campaign = await service.prisma.campaign.create({
    data: {
      id: 881,
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: 'jane-doe',
      details: { state: 'TX' },
      data: {},
    },
  })
})

const audienceContext = (listId: number) =>
  service.app
    .get(OutreachComposeContextService)
    .buildAudienceContext(campaign, listId)

describe('OutreachComposeContextService.buildAudienceContext', () => {
  it('describes the list by its name, ages and turnout', async () => {
    const list = await service.prisma.voterFileFilter.create({
      data: {
        name: 'Seniors in Ward 3',
        organizationSlug: orgSlug,
        age65Plus: true,
        audienceLikelyVoters: true,
      },
    })

    const [line, ...rest] = await audienceContext(list.id)

    expect(line).toContain('"Seniors in Ward 3"')
    expect(line).toContain('ages 65 and over; likely voters')
    expect(rest).toEqual([])
  })

  it('passes the last text this list got, so the draft does not repeat it', async () => {
    const list = await service.prisma.voterFileFilter.create({
      data: { name: 'Neighbors', organizationSlug: orgSlug },
    })
    const sent = {
      campaignId: campaign.id,
      organizationSlug: orgSlug,
      outreachType: 'p2p' as const,
      voterFileFilterId: list.id,
    }
    await service.prisma.outreach.create({
      data: { ...sent, status: 'completed', script: 'Old text about parks.' },
    })
    // Never sent, so it is not what the list received.
    await service.prisma.outreach.create({
      data: { ...sent, status: 'pending_payment', script: 'Unpaid text.' },
    })

    const lines = await audienceContext(list.id)

    expect(lines[1]).toContain('Old text about parks.')
    expect(lines[1]).toContain('Take a different angle.')
    expect(lines.join('\n')).not.toContain('Unpaid text.')
  })

  it("says nothing about another organization's list", async () => {
    await service.prisma.organization.create({
      data: { slug: 'campaign-882', ownerId: service.user.id },
    })
    const theirs = await service.prisma.voterFileFilter.create({
      data: { name: 'Theirs', organizationSlug: 'campaign-882' },
    })

    expect(await audienceContext(theirs.id)).toEqual([])
  })
})
