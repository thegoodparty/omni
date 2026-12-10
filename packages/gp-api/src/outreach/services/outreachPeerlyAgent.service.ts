import { Injectable } from '@nestjs/common'
import { AnalyticsService } from '@/analytics/analytics.service'
import { HubspotService } from '@/crm/hubspot.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { PeerlyAgentService } from 'src/vendors/peerly/services/peerlyAgent.service'
import { SlackChannel } from 'src/vendors/slack/slackService.types'
import { SlackService } from 'src/vendors/slack/services/slack.service'

// The HubSpot company property the old Zapier flow stored the agent in.
const HUBSPOT_PEERLY_AGENT_PROPERTY = 'peerly_agent_id'

// OTEL_SERVICE_ENVIRONMENT, not IS_PROD: see outreachNotification.service.ts.
const CAS_CHANNEL =
  process.env.OTEL_SERVICE_ENVIRONMENT === 'prod'
    ? SlackChannel.botPolitics
    : SlackChannel.botDev

@Injectable()
export class OutreachPeerlyAgentService extends createPrismaBase(MODELS.User) {
  constructor(
    private readonly peerlyAgents: PeerlyAgentService,
    private readonly hubspot: HubspotService,
    private readonly analytics: AnalyticsService,
    private readonly slack: SlackService,
  ) {
    super()
  }

  // The agent answering a campaign's text replies is its owner, reused across
  // every send. Owners from before this existed already have one in HubSpot,
  // made by hand or by Zapier, so that is read before a new one is made. A
  // failure here returns no agent rather than failing a paid send: the job
  // still goes out and CAS is told to assign the agent in Peerly by hand.
  async agentIdsForCampaign(campaignId: number): Promise<string[]> {
    try {
      return [await this.resolveAgentId(campaignId)]
    } catch (err) {
      this.logger.error(
        { err, campaignId },
        'Peerly agent not assigned to the text job',
      )
      // The error itself stays out of Slack: the agent create carries a
      // password.
      await this.slack
        .message(
          {
            text:
              `Couldn't create or find the Peerly agent for campaign ` +
              `${campaignId}. Its text job was created without one: add ` +
              `the candidate as an agent in Peerly and assign them.`,
          },
          CAS_CHANNEL,
        )
        .catch((slackErr: Error) =>
          this.logger.error(
            { err: slackErr, campaignId },
            'Peerly agent failure Slack notice failed',
          ),
        )
      return []
    }
  }

  private async resolveAgentId(campaignId: number): Promise<string> {
    const campaign = await this.client.campaign.findUniqueOrThrow({
      where: { id: campaignId },
      include: { user: true },
    })
    const user = campaign.user
    if (!user) {
      throw new Error('Campaign has no owner to assign as Peerly agent')
    }
    if (user.peerlyAgentId) return user.peerlyAgentId

    const companyHubspotId = campaign.data.hubspotId
    const existing = companyHubspotId
      ? await this.readHubspotAgentId(companyHubspotId)
      : null
    if (existing) {
      await this.storeAgentId(user.id, existing)
      return existing
    }

    const created = await this.peerlyAgents.createAgent({
      firstName: user.firstName ?? '',
      lastName: user.lastName ?? '',
      email: user.email,
    })
    await this.storeAgentId(user.id, created)
    // Feeds the HubSpot emails that tell the candidate to set their Peerly
    // password and where to log in.
    void this.analytics
      .track(user.id, EVENTS.Outreach.PeerlyAgentCreated, {
        peerly_agent_id: created,
        agent_email: user.email,
        campaign_id: campaign.id,
        ...(companyHubspotId ? { company_hubspot_id: companyHubspotId } : {}),
      })
      .catch(() => undefined)
    return created
  }

  // A HubSpot failure falls through to creating an agent: if one already
  // exists for this email, Peerly refuses the create and that pages.
  private async readHubspotAgentId(
    companyHubspotId: string,
  ): Promise<string | null> {
    if (!this.hubspot.isConfigured) return null
    try {
      const company = await this.hubspot.client.crm.companies.basicApi.getById(
        companyHubspotId,
        [HUBSPOT_PEERLY_AGENT_PROPERTY],
      )
      return company?.properties[HUBSPOT_PEERLY_AGENT_PROPERTY]?.trim() || null
    } catch (err) {
      this.logger.warn(
        { err, companyHubspotId },
        'HubSpot Peerly agent lookup failed',
      )
      return null
    }
  }

  // Guarded on null so two sends finalizing at once keep the first agent.
  private async storeAgentId(userId: number, peerlyAgentId: string) {
    await this.model.updateMany({
      where: { id: userId, peerlyAgentId: null },
      data: { peerlyAgentId },
    })
  }
}
