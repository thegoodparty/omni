import { Suspense, useCallback, useRef, useState, type ReactNode } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { DrawerTitle } from '@styleguide'
import { useWinPerCampaignPricingFlag } from '@shared/experiments/winPerCampaignPricingFlag'
import { OutreachSheet } from '../outreach/v2/OutreachSheet'
import {
  PLANS_SHEET_PARAM,
  parsePlansSheetParam,
  plansSheetReturnHref,
} from '../pro-upgrade/proUpgradePlanParams'
import type { PitchedPlan } from '../shared/plan/planPitch'
import { PlansSheetContext } from '../shared/plan/useSeeAllPlans'
import { PlansContent } from './PlansContent'
import { PLANS_COPY } from './plansCopy'

// The current URL with `?plans=` set or removed. Written straight to
// history: the App Router keeps useSearchParams in step with pushState and
// replaceState without a server round trip, so the page underneath never
// reloads its data to open or close the sheet.
const withPlansParam = (plan: PitchedPlan | null): string => {
  const url = new URL(window.location.href)
  if (plan) url.searchParams.set(PLANS_SHEET_PARAM, plan)
  else url.searchParams.delete(PLANS_SHEET_PARAM)
  return `${url.pathname}${url.search}${url.hash}`
}

// Marks the history entry the sheet pushed. The App Router copies its own
// state into whatever object pushState is given, so the marker rides along.
const PUSHED_SHEET_KEY = 'plansSheetPushed'

const isPushedSheetState = (state: object | null): boolean =>
  state !== null && PUSHED_SHEET_KEY in state

const PlansSheetHost = (): React.JSX.Element => {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { enabled } = useWinPerCampaignPricingFlag()
  const plan = parsePlansSheetParam(searchParams?.get(PLANS_SHEET_PARAM))
  // Holds the last plan shown so the content stays put while the sheet
  // slides away after the param is gone.
  const [shownPlan, setShownPlan] = useState<PitchedPlan>(plan ?? 'pro')
  if (plan && plan !== shownPlan) setShownPlan(plan)
  const steppingBack = useRef(false)
  if (!plan) steppingBack.current = false

  return (
    <OutreachSheet
      open={enabled && plan !== null}
      onOpenChange={(next) => {
        if (next) return
        // Step back over the entry "See all plans" pushed, so the next Back
        // leaves the page. A sheet reached by URL (checkout's Back, a link)
        // pushed nothing, so it drops the param in place.
        if (isPushedSheetState(window.history.state)) {
          // Back lands a tick later, and a second close before then must not
          // step back past the page.
          if (steppingBack.current) return
          steppingBack.current = true
          window.history.back()
        } else window.history.replaceState(null, '', withPlansParam(null))
      }}
      wide
      headerless
      header={
        <DrawerTitle className="sr-only">{PLANS_COPY.heading}</DrawerTitle>
      }
    >
      {/* No header row here, so the content only clears the corner X. */}
      <div className="pt-10">
        <PlansContent
          highlightTeam={shownPlan === 'team'}
          checkoutBackTo={plansSheetReturnHref(pathname ?? '', shownPlan)}
          surface="sheet"
        />
      </div>
    </OutreachSheet>
  )
}

// Mounted by DashboardLayout, so "See all plans" anywhere in the dashboard
// opens the plans over the current page. Browser Back closes it.
export const PlansSheetProvider = ({
  children,
}: {
  children: ReactNode
}): React.JSX.Element => {
  const open = useCallback((plan: PitchedPlan) => {
    window.history.pushState(
      { [PUSHED_SHEET_KEY]: true },
      '',
      withPlansParam(plan),
    )
  }, [])
  return (
    <PlansSheetContext.Provider value={open}>
      {children}
      <Suspense fallback={null}>
        <PlansSheetHost />
      </Suspense>
    </PlansSheetContext.Provider>
  )
}
