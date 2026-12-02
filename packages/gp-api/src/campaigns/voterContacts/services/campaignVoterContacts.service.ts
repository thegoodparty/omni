import { Injectable } from '@nestjs/common'
import type {
  CampaignVoterContacts,
  VoterGoals,
} from '@goodparty_org/contracts'
import { Campaign } from '@/generated/prisma'
import { ContactsMadeResolutionService } from '@/contactInteraction/services/contactsMadeResolution.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'

// Recorded channels that count a person reached. Social views, digital ad
// impressions (both `digital`, the older "Digital Ads" key, and `digitalAds`)
// and yard signs measure attention, not a contact, so one post could otherwise
// fill the meter.
const RECORDED_CONTACT_KEYS = [
  'doorKnocking',
  'calls',
  'directMail',
  'text',
  'events',
  'robocall',
  'phoneBanking',
] as const satisfies readonly (keyof VoterGoals)[]

const MAX_COUNT = Number.MAX_SAFE_INTEGER

@Injectable()
export class CampaignVoterContactsService extends createPrismaBase(
  MODELS.OutreachEmailRecipient,
) {
  constructor(private readonly contactsMade: ContactsMadeResolutionService) {
    super()
  }

  async forCampaign(campaign: Campaign): Promise<CampaignVoterContacts> {
    const [interactions, emailsDelivered] = await Promise.all([
      this.contactsMade.countContactsMade(campaign.organizationSlug),
      this.model.count({
        where: {
          status: 'delivered',
          outreachEmail: { outreach: { campaignId: campaign.id } },
        },
      }),
    ])
    const goals = campaign.data?.reportedVoterGoals ?? {}
    // Counts recorded before today's validation can be fractional, huge or
    // not numbers at all, and the response schema requires safe integers, so
    // one bad entry would fail the read and hide the meter for that campaign.
    const recorded = RECORDED_CONTACT_KEYS.reduce((sum, key) => {
      const value = goals[key]
      return typeof value === 'number' && Number.isFinite(value)
        ? Math.min(MAX_COUNT, sum + Math.max(0, Math.floor(value)))
        : sum
    }, 0)
    const sent = interactions + emailsDelivered
    return {
      sent,
      recorded,
      total: Math.min(MAX_COUNT, sent + recorded),
    }
  }
}
