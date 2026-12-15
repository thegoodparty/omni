'use client'

import Link from 'next/link'
import { Button } from '@styleguide'
import { ArrowLeftIcon } from '@styleguide/components/ui/icons'
import FeatureFlagGuard from '@shared/experiments/FeatureFlagGuard'
import { WIN_PER_CAMPAIGN_PRICING_FLAG_KEY } from '@shared/experiments/winPerCampaignPricingFlag'
import DashboardLayout from '../shared/DashboardLayout'
import { plansHrefWithBackTo } from '../pro-upgrade/proUpgradePlanParams'
import { PlansContent } from './PlansContent'
import { PLANS_COPY } from './plansCopy'

interface PlansPageProps {
  highlightTeam: boolean
  // The page that opened Plans, already checked against the allowed list.
  backTo: string | null
}

// The plans as a page, for a link opened directly or in a new tab. Inside
// the dashboard, "See all plans" opens the same content as a sheet instead.
const PlansPage = ({
  highlightTeam,
  backTo,
}: PlansPageProps): React.JSX.Element => (
  <FeatureFlagGuard
    flagKey={WIN_PER_CAMPAIGN_PRICING_FLAG_KEY}
    trackExposure={false}
  >
    <DashboardLayout pathname="/dashboard/plans" hideMenu hideChatDock>
      <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-6">
        <div className="flex items-center gap-3">
          <Button asChild variant="ghost" size="small">
            <Link href={backTo ?? '/dashboard'}>
              <ArrowLeftIcon className="size-4" aria-hidden />
              {PLANS_COPY.back}
            </Link>
          </Button>
        </div>
        {/* Checkout's Back returns here, and this page's Back still reaches
            where the candidate started. */}
        <PlansContent
          highlightTeam={highlightTeam}
          checkoutBackTo={plansHrefWithBackTo(backTo)}
          surface="page"
        />
      </div>
    </DashboardLayout>
  </FeatureFlagGuard>
)

export default PlansPage
