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
    // Counts recorded before today's validation can be fractional (or worse),
    // and the response schema requires whole numbers, so one bad entry would
    // fail the read and hide the meter for that campaign.
    const recorded = RECORDED_CONTACT_KEYS.reduce((sum, key) => {
      const value = Number(goals[key] ?? 0)
      return Number.isFinite(value) ? sum + Math.max(0, Math.floor(value)) : sum
    }, 0)
    const sent = interactions + emailsDelivered
    return { sent, recorded, total: sent + recorded }
  }
}
