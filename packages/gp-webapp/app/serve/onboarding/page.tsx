import { Suspense } from 'react'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { LoaderCircleIcon } from '@styleguide/components/ui/icons'
import { serverRequest } from 'gpApi/server-request'
import type { ElectedOffice, MyElectedOffice } from 'gpApi/api-endpoints'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import { ORG_SLUG_COOKIE } from '@shared/organizations/constants'
import { canBeAmbientOrg } from '@shared/organizations/resolveOrgSlug'
import { requireAuth } from 'helpers/authHelper'
import { SERVE_ONBOARDING_PATH } from 'helpers/resolvePostAuthRedirectPath.util'
import { getFlagVariants } from '@shared/experiments/getFlagVariants'
import { SERVE_WARM_WELCOME_FLAG_KEY } from '@shared/experiments/serveWarmWelcomeFlag'
import ServeOnboardingFlow from './ServeOnboardingFlow'
import { isWarmWelcomeOffice } from './warmWelcome/warmWelcomeConfig'
import { WelcomeWait } from './warmWelcome/WelcomeWait'

const switchToOrg = (slug?: string): never => {
  const handoff = new URLSearchParams({ next: SERVE_ONBOARDING_PATH })
  if (slug) handoff.set('org', slug)
  return redirect(`/post-auth-redirect?${handoff.toString()}`)
}

/**
 * Server guard for the serve onboarding flow:
 *  - Require auth (sales-sent magic link redeems before landing here).
 *  - Pin the elected-office org slug cookie so every `clientRequest` inside the
 *    flow resolves the EO (the elected-office endpoints resolve by the selected
 *    org's X-Organization-Slug). If the user owns an EO org that isn't the
 *    active slug, route through /post-auth-redirect to switch it and return —
 *    the same trick as `serveAccess`. An unfinished office from a win wins over a
 *    finished one, so a user who already serves and wins another seat lands
 *    on the seat still to set up (the dashboard sends them here until then).
 *  - If onboarding is already complete, send them to the Chief of Staff home
 *    (the default Serve landing) instead of re-running onboarding.
 *  - If their only unfinished office sits in a campaign awaiting its result
 *    (a prepared office), send them to the election result page to report it.
 *    "I won" there claims that same office, so onboarding then opens it.
 */
export default async function ServeOnboardingPage(): Promise<React.JSX.Element> {
  await requireAuth()

  const [currentRes, mineRes, flags] = await Promise.all([
    serverRequest(
      'GET /v1/elected-office/current',
      {},
      { ignoreResponseError: true },
    ),
    serverRequest(
      'GET /v1/elected-office/mine',
      {},
      { ignoreResponseError: true },
    ),
    getFlagVariants(),
  ])
  const mine = mineRes.ok ? (mineRes.data as MyElectedOffice[]) : []
  // Only a win's office overrides the selected one: a finished official with
  // a stray unfinished lead office still belongs on the chief of staff, and a
  // prepared office is not a win yet.
  const unfinishedWin = mine.find(
    (office) =>
      office.campaignId != null &&
      !office.prepared &&
      !office.onboardingCompletedAt,
  )
  // When the only unfinished office is one prepared ahead of a result, there
  // is nothing to onboard: the pledge refuses it until its campaign has a
  // result. Send the holder to report one — "I won" there claims this same
  // office, and onboarding then opens it.
  const unfinished = mine.filter((office) => !office.onboardingCompletedAt)
  if (unfinished.length > 0 && unfinished.every((office) => office.prepared)) {
    redirect('/dashboard/election-result')
  }

  if (currentRes.ok) {
    const eo = currentRes.data as ElectedOffice
    if (eo.onboardingCompletedAt) {
      if (unfinishedWin) switchToOrg(`eo-${unfinishedWin.id}`)
      redirect('/dashboard/chief-of-staff')
    }
  } else {
    // The EO org isn't the active org (e.g. a logged-in user with a campaign
    // org selected opened the onboarding link). If they own one, switch to it
    // via post-auth-redirect and come back; otherwise fall through and let the
    // client flow create the EO.
    const [organizations, cookieStore] = await Promise.all([
      getCurrentUserOrganizations(),
      cookies(),
    ])
    const currentSlug = cookieStore.get(ORG_SLUG_COOKIE)?.value
    const targetSlug = unfinishedWin
      ? `eo-${unfinishedWin.id}`
      : organizations.find((org) => org.electedOfficeId && canBeAmbientOrg(org))
          ?.slug
    if (targetSlug && targetSlug !== currentSlug) {
      switchToOrg(unfinishedWin ? targetSlug : undefined)
    }
  }

  // A winner the warm welcome will open for waits on the welcome's own
  // background, from the first paint, and never on a spinner. This only
  // picks what the wait looks like; the flow decides which onboarding opens.
  const office =
    (currentRes.ok ? (currentRes.data as ElectedOffice) : null) ??
    mine.find((each) => !each.prepared && !each.onboardingCompletedAt) ??
    null
  const opensWelcome =
    flags?.[SERVE_WARM_WELCOME_FLAG_KEY]?.value === 'on' &&
    office !== null &&
    isWarmWelcomeOffice(office, office.party ?? null)

  return (
    <Suspense
      fallback={
        opensWelcome ? (
          <WelcomeWait />
        ) : (
          <div className="flex min-h-[60vh] items-center justify-center">
            <LoaderCircleIcon className="animate-spin" />
          </div>
        )
      }
    >
      <ServeOnboardingFlow opensWelcome={opensWelcome} />
    </Suspense>
  )
}
