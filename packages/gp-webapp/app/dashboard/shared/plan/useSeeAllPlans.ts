import { createContext, useContext, type MouseEvent } from 'react'
import { useRouter } from 'next/navigation'
import { planFromAllPlansHref, type PitchedPlan } from './planPitch'

// Set by DashboardLayout's plans sheet. Without it (a page outside the
// layout, a component test) a plans link navigates to the plans page.
export const PlansSheetContext = createContext<
  ((plan: PitchedPlan) => void) | null
>(null)

// Every "See all plans" goes through here, so the plans open as a sheet over
// the page the candidate is on instead of sending them away from it.
export const useSeeAllPlans = (): {
  go: (href: string) => void
  onLinkClick: (
    href: string,
    before?: () => void,
  ) => (event: MouseEvent<HTMLAnchorElement>) => void
} => {
  const openSheet = useContext(PlansSheetContext)
  const router = useRouter()
  return {
    go: (href) => {
      if (openSheet) openSheet(planFromAllPlansHref(href))
      else router.push(href)
    },
    onLinkClick: (href, before) => (event) => {
      before?.()
      // A modified click still opens the plans page in a new tab.
      if (
        !openSheet ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return
      }
      event.preventDefault()
      openSheet(planFromAllPlansHref(href))
    },
  }
}
