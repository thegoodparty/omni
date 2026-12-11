import { campaignWasEverPro } from '@goodparty_org/contracts'
import type { Campaign } from 'helpers/types'
import { servePartyFromCampaign } from 'app/serve/onboarding/winParty'
import { isWarmWelcomeOffice } from 'app/serve/onboarding/warmWelcome/warmWelcomeConfig'

// Whether "I won" goes straight to the warm welcome: the flag is on, the
// campaign was ever Pro, and the office it creates is one the welcome opens
// for. The office is created with the campaign's party, which is what the
// welcome's own rule reads.
export const winGoesToWelcome = (
  campaign: Campaign | null | undefined,
  flagOn: boolean,
): boolean =>
  flagOn &&
  campaign !== null &&
  campaign !== undefined &&
  campaignWasEverPro(campaign) &&
  isWarmWelcomeOffice(
    { campaignId: campaign.id, onboardingCompletedAt: null },
    servePartyFromCampaign(campaign.details) ?? null,
  )
