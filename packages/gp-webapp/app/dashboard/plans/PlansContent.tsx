import { useEffect } from 'react'
import { Button } from '@styleguide'
import { ExternalLinkIcon } from '@styleguide/components/ui/icons'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { getMarketingUrl } from 'helpers/linkhelper'
import { usePlan } from '../shared/membership/deriveMembershipState'
import { PlanCards } from './PlanCards'
import { PlansTable } from './PlansTable'
import { planCheckoutHref } from './planCheckoutHref'
import { planColumnsFor, PLANS_COPY, planRank, type PlanKey } from './plansCopy'

interface PlansContentProps {
  highlightTeam: boolean
  // Where checkout's Back returns: the plans page, or the page the plans
  // sheet was open over with the sheet open again.
  checkoutBackTo: string
  surface: 'sheet' | 'page'
}

// The plan comparison itself, shared by the plans page and the plans sheet.
export const PlansContent = ({
  highlightTeam,
  checkoutBackTo,
  surface,
}: PlansContentProps): React.JSX.Element => {
  const { plan: currentPlan, heldPlan, onSubscription } = usePlan()
  const highlighted: PlanKey = highlightTeam ? 'team' : 'pro'

  // The sheet unmounts its content when it closes, so this is once per
  // opening of the sheet as well as once per page load.
  useEffect(() => {
    trackEvent(EVENTS.ProUpgrade.Compliance.PlansViewed, {
      surface,
      highlightedPlan: highlighted,
      currentPlan,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const offerFor = (plan: PlanKey): { href: string | null } | null => {
    const column = planColumnsFor(heldPlan, onSubscription).find(
      (c) => c.plan === plan,
    )
    if (plan === 'free' || !column?.cta) return null
    if (planRank(plan) <= planRank(currentPlan)) return null
    if (onSubscription) return { href: null }
    return {
      href: planCheckoutHref(plan, `Join ${column.name}`, checkoutBackTo),
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5 md:items-center md:text-center">
        <h1 className="text-xl font-semibold md:text-2xl">
          {PLANS_COPY.heading}
        </h1>
        <p className="text-sm text-muted-foreground md:text-base">
          {onSubscription ? PLANS_COPY.subscriptionNote : PLANS_COPY.subtitle}
        </p>
      </div>
      {/* The table needs about 1000px; tablets get the cards. */}
      <div className="hidden lg:block">
        <PlansTable
          currentPlan={currentPlan}
          heldPlan={heldPlan}
          onSubscription={onSubscription}
          highlighted={highlighted}
          offerFor={offerFor}
        />
      </div>
      <div className="mx-auto w-full max-w-[608px] lg:hidden">
        <PlanCards
          currentPlan={currentPlan}
          heldPlan={heldPlan}
          onSubscription={onSubscription}
          highlighted={highlighted}
          offerFor={offerFor}
        />
      </div>
      <p className="text-center text-sm text-muted-foreground">
        {PLANS_COPY.expertQuestion}{' '}
        {/* A new tab, so the plans stay open behind it. */}
        <Button asChild variant="link" size="inline">
          <a
            href={getMarketingUrl('/get-a-demo')}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() =>
              trackEvent(EVENTS.ProUpgrade.Compliance.ExpertContactOpened, {
                surface,
              })
            }
          >
            {PLANS_COPY.expertLink}
            <ExternalLinkIcon aria-hidden />
          </a>
        </Button>
      </p>
    </div>
  )
}
