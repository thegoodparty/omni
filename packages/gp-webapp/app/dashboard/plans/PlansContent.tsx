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
}

// The plan comparison itself, shared by the plans page and the plans sheet.
export const PlansContent = ({
  highlightTeam,
  checkoutBackTo,
}: PlansContentProps): React.JSX.Element => {
  const { plan: currentPlan, heldPlan, onSubscription } = usePlan()
  const highlighted: PlanKey = highlightTeam ? 'team' : 'pro'
  // Only a Free campaign is told which plan we recommend.
  const recommended: PlanKey | null =
    currentPlan === 'free' ? highlighted : null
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
      <div className="hidden md:block">
        <PlansTable
          currentPlan={currentPlan}
          heldPlan={heldPlan}
          onSubscription={onSubscription}
          highlighted={highlighted}
          recommended={recommended}
          offerFor={offerFor}
        />
      </div>
      <div className="md:hidden">
        <PlanCards
          currentPlan={currentPlan}
          heldPlan={heldPlan}
          onSubscription={onSubscription}
          highlighted={highlighted}
          recommended={recommended}
          offerFor={offerFor}
        />
      </div>
    </div>
  )
}
