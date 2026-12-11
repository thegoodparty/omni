import { Client } from '@hubspot/api-client'
import { BadGatewayException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AnalyticsService } from '@/analytics/analytics.service'
import { HubspotService } from '@/crm/hubspot.service'
import { useTestService } from '@/test-service'
import { PeerlyAgentService } from '@/vendors/peerly/services/peerlyAgent.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { OutreachPeerlyAgentService } from './outreachPeerlyAgent.service'

const service = useTestService()

const CAMPAIGN_ID = 5101
const COMPANY_ID = 'hs-company-1'

const createAgent = vi.fn<PeerlyAgentService['createAgent']>()
const getCompany = vi.fn()
const track = vi.fn<AnalyticsService['track']>()
const slackMessage = vi.fn<SlackService['message']>()

let agents: OutreachPeerlyAgentService

const createCampaign = async (data: { hubspotId?: string } = {}) => {
  const orgSlug = `campaign-${CAMPAIGN_ID}`
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id, positionId: 'pos-1' },
  })
  await service.prisma.campaign.create({
    data: {
      id: CAMPAIGN_ID,
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: 'jane-doe',
      data,
    },
  })
}

const storedAgentId = async () =>
  (
    await service.prisma.user.findUniqueOrThrow({
      where: { id: service.user.id },
    })
  ).peerlyAgentId

beforeEach(() => {
  agents = service.app.get(OutreachPeerlyAgentService)
  createAgent.mockReset().mockResolvedValue('new-agent@11537225')
  getCompany.mockReset().mockResolvedValue({ properties: {} })
  track
    .mockReset()
    .mockResolvedValue({} as Awaited<ReturnType<AnalyticsService['track']>>)
  slackMessage.mockReset().mockResolvedValue(undefined)
  vi.spyOn(
    service.app.get(PeerlyAgentService),
    'createAgent',
  ).mockImplementation(createAgent)
  vi.spyOn(service.app.get(AnalyticsService), 'track').mockImplementation(track)
  vi.spyOn(service.app.get(SlackService), 'message').mockImplementation(
    slackMessage,
  )
  const hubspot = service.app.get(HubspotService)
  vi.spyOn(hubspot, 'isConfigured', 'get').mockReturnValue(true)
  vi.spyOn(hubspot, 'client', 'get').mockReturnValue({
    crm: { companies: { basicApi: { getById: getCompany } } },
  } as unknown as Client)
})

describe('OutreachPeerlyAgentService.agentIdsForCampaign', () => {
  it('reuses the agent already stored on the owner', async () => {
    await createCampaign({ hubspotId: COMPANY_ID })
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { peerlyAgentId: 'stored@11537225' },
    })

    expect(await agents.agentIdsForCampaign(CAMPAIGN_ID)).toEqual([
      'stored@11537225',
    ])
    expect(getCompany).not.toHaveBeenCalled()
    expect(createAgent).not.toHaveBeenCalled()
    expect(track).not.toHaveBeenCalled()
  })

  it('adopts the agent HubSpot holds without creating one', async () => {
    await createCampaign({ hubspotId: COMPANY_ID })
    getCompany.mockResolvedValue({
      properties: { peerly_agent_id: ' zap@11537225 ' },
    })

    expect(await agents.agentIdsForCampaign(CAMPAIGN_ID)).toEqual([
      'zap@11537225',
    ])
    expect(getCompany).toHaveBeenCalledWith(COMPANY_ID, ['peerly_agent_id'])
    expect(createAgent).not.toHaveBeenCalled()
    expect(track).not.toHaveBeenCalled()
    expect(await storedAgentId()).toBe('zap@11537225')
  })

  it('creates the owner as an agent and fires the event', async () => {
    await createCampaign({ hubspotId: COMPANY_ID })
    const owner = await service.prisma.user.findUniqueOrThrow({
      where: { id: service.user.id },
    })

    expect(await agents.agentIdsForCampaign(CAMPAIGN_ID)).toEqual([
      'new-agent@11537225',
    ])
    expect(createAgent).toHaveBeenCalledWith({
      firstName: owner.firstName ?? '',
      lastName: owner.lastName ?? '',
      email: owner.email,
    })
    expect(await storedAgentId()).toBe('new-agent@11537225')
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Outreach.PeerlyAgentCreated,
      {
        peerly_agent_id: 'new-agent@11537225',
        agent_email: owner.email,
        campaign_id: CAMPAIGN_ID,
        company_hubspot_id: COMPANY_ID,
      },
    )
  })

  it('creates an agent when the HubSpot read fails', async () => {
    await createCampaign({ hubspotId: COMPANY_ID })
    getCompany.mockRejectedValue(new Error('hubspot down'))

    expect(await agents.agentIdsForCampaign(CAMPAIGN_ID)).toEqual([
      'new-agent@11537225',
    ])
  })

  it('creates an agent for a campaign with no HubSpot company', async () => {
    await createCampaign()

    expect(await agents.agentIdsForCampaign(CAMPAIGN_ID)).toEqual([
      'new-agent@11537225',
    ])
    expect(getCompany).not.toHaveBeenCalled()
    expect(track.mock.calls[0]?.[2]).not.toHaveProperty('company_hubspot_id')
  })

  it('keeps the first agent stored when one lands concurrently', async () => {
    await createCampaign()
    createAgent.mockImplementation(async () => {
      await service.prisma.user.update({
        where: { id: service.user.id },
        data: { peerlyAgentId: 'winner@11537225' },
      })
      return 'loser@11537225'
    })

    expect(await agents.agentIdsForCampaign(CAMPAIGN_ID)).toEqual([
      'winner@11537225',
    ])
    expect(await storedAgentId()).toBe('winner@11537225')
    expect(track).not.toHaveBeenCalled()
    expect(JSON.stringify(slackMessage.mock.calls[0])).toContain(
      'loser@11537225',
    )
  })

  it('tells CAS when the agent created event fails', async () => {
    await createCampaign()
    track.mockRejectedValue(new Error('segment down'))

    expect(await agents.agentIdsForCampaign(CAMPAIGN_ID)).toEqual([
      'new-agent@11537225',
    ])
    expect(await storedAgentId()).toBe('new-agent@11537225')
    expect(slackMessage).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(slackMessage.mock.calls[0])).toContain(
      'password reset',
    )
  })

  it('returns no agent and tells CAS when Peerly refuses', async () => {
    await createCampaign()
    createAgent.mockRejectedValue(new BadGatewayException('Peerly down'))

    expect(await agents.agentIdsForCampaign(CAMPAIGN_ID)).toEqual([])
    expect(await storedAgentId()).toBeNull()
    expect(track).not.toHaveBeenCalled()
    expect(slackMessage).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(slackMessage.mock.calls[0])).toContain(
      String(CAMPAIGN_ID),
    )
  })

  it('still returns no agent when the Slack notice fails', async () => {
    await createCampaign()
    createAgent.mockRejectedValue(new BadGatewayException('Peerly down'))
    slackMessage.mockRejectedValue(new Error('slack down'))

    expect(await agents.agentIdsForCampaign(CAMPAIGN_ID)).toEqual([])
  })
})
