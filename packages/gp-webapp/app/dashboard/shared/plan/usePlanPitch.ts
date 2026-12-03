import { usePathname } from 'next/navigation'
import { useWinPerCampaignPricingFlag } from '@shared/experiments/winPerCampaignPricingFlag'
import { buildPlanPitch, type PlanPitch } from './planPitch'

// Every upgrade prompt sells Pro whatever the race size. Team's only extra is
// teammate logins, so it is pitched when someone adds a member, not before.
export const usePlanPitch = (): PlanPitch => {
  const { ready, enabled } = useWinPerCampaignPricingFlag()
  return buildPlanPitch(ready, enabled, false, usePathname())
}

export const useContextualPlanPitch = usePlanPitch
