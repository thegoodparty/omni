import { auth } from '@clerk/nextjs/server'
import { headers } from 'next/headers'
import { redirect, unstable_rethrow } from 'next/navigation'
import { apiRoutes } from 'gpApi/routes'
import { serverFetch } from 'gpApi/serverFetch'
import {
  getCurrentUserOrganizations,
  getCurrentUserOrganizationsResult,
} from 'helpers/getCurrentUserOrganizations'
import {
  resolvePostAuthRedirectPath,
  CampaignStatus,
  VOLUNTEER_PATH,
} from 'helpers/resolvePostAuthRedirectPath.util'
import {
  isActiveOrgVolunteer,
  residentOnlyOfficeSlug,
} from '@shared/organizations/activeOrgVolunteer.server'

export async function fetchCampaignStatus(): Promise<CampaignStatus> {
  try {
    const resp = await serverFetch<CampaignStatus>(apiRoutes.campaign.status)
    if (resp.status === 498) {
      redirect('/logout')
    }
    return resp.data
  } catch (e) {
    unstable_rethrow(e)
    console.log('error at fetchCampaignStatus', e)
    return { status: false }
  }
}

const fetchHasCurrentElectedOffice = async (): Promise<boolean> => {
  try {
    const resp = await serverFetch(apiRoutes.electedOffice.current)
    return resp.ok
  } catch {
    return false
  }
}

const fetchMyElectedOffices = async (): Promise<
  { onboardingCompletedAt: string | null }[]
> => {
  try {
    const resp = await serverFetch(apiRoutes.electedOffice.mine)
    return resp.ok && Array.isArray(resp.data) ? resp.data : []
  } catch {
    return []
  }
}

const fetchHasElectedOfficeOrg = async (): Promise<boolean> => {
  try {
    const organizations = await getCurrentUserOrganizations()
    return organizations.some((o) => o.electedOfficeId)
  } catch {
    return false
  }
}

export async function getPostAuthRedirectPath(): Promise<string> {
  const [
    campaignStatus,
    hasCurrentEO,
    myElectedOffices,
    hasEoOrg,
    activeOrgIsVolunteer,
    residentOfficeSlug,
  ] = await Promise.all([
    fetchCampaignStatus(),
    fetchHasCurrentElectedOffice(),
    fetchMyElectedOffices(),
    fetchHasElectedOfficeOrg(),
    isActiveOrgVolunteer(),
    residentOnlyOfficeSlug(),
  ])

  // Being a resident of a panel is the whole account: no campaign, no office,
  // no volunteer seat. Every candidate and volunteer destination is wrong
  // account state for that person, so they get their own shell. Somebody who
  // also holds a campaign, an office or a volunteer seat resolves through the
  // ordinary paths below and reaches the panel from the shell's switcher — a
  // panel membership never decides where an established account signs in.
  if (residentOfficeSlug) return `/resident/${residentOfficeSlug}`

  // Mirror the OTP /post-auth-redirect path: `/current` only resolves the
  // active-slug org's office (404s behind a campaign org), so scan every office
  // the user holds. An incomplete office routes the user into serve onboarding
  // from every entry point (/, /login, /sign-up), not just the OTP flow.
  const incompleteEO = myElectedOffices.find((eo) => !eo.onboardingCompletedAt)
  const relevantEO = incompleteEO ?? myElectedOffices[0] ?? null
  // Also honor an org that owns an elected office even when both EO endpoints
  // miss (e.g. a provisioning race), matching the OTP page's `!!electedOrg`.
  const hasElectedOffice =
    hasCurrentEO || myElectedOffices.length > 0 || hasEoOrg
  // Default to "complete" when no concrete EO record resolves so a legacy
  // win→serve user isn't looped back into /serve/onboarding on every login.
  const electedOfficeOnboardingComplete = relevantEO
    ? !!relevantEO.onboardingCompletedAt
    : true

  return resolvePostAuthRedirectPath(
    campaignStatus,
    hasElectedOffice,
    electedOfficeOnboardingComplete,
    false,
    activeOrgIsVolunteer,
  )
}

export default async function candidateAccess(): Promise<void> {
  const { userId, actor } = await auth()

  if (!userId) {
    return redirect('/sign-up')
  }

  // `candidateAccess` is also used by non-dashboard routes (e.g. `/polls/*`); only
  // bounce orgless users away from `/dashboard` where the UI assumes an organization.
  const pathname = (await headers()).get('x-pathname') ?? ''
  if (pathname.startsWith('/dashboard')) {
    // A resident (a civic panel member) has no campaign, no work surface and
    // no manager UI at all; their one product page is their own shell, so a
    // typed /dashboard/* URL goes there instead of rendering a candidate's
    // shell over an account that holds none of it.
    //
    // Checked before the zero-org room check: a resident-only account is
    // zero-org too, and it belongs on its panel page rather than in onboarding.
    //
    // Only when being a resident is all they are. With a campaign, office or
    // volunteer seat alongside it the dashboard is exactly theirs — the panel
    // is a switcher destination, not their home — and bouncing them from here
    // is what used to lock multi-org users out once the cookie went stale.
    const residentOfficeSlug = await residentOnlyOfficeSlug()
    if (residentOfficeSlug) {
      return redirect(`/resident/${residentOfficeSlug}`)
    }
    const organizations = await getCurrentUserOrganizationsResult()
    if (organizations.ok && organizations.organizations.length === 0) {
      return redirect('/onboarding/office-selection')
    }
    // A volunteer's active org gets the reductive /volunteer shell instead
    // of the campaign dashboard (ENG-11052) — enforced here, not just in the
    // nav, so a typed /dashboard/* URL can never render a manager UI shell
    // for them. Server-side because every dashboard page routes through this
    // gate before it renders anything.
    //
    // Exception: a /print/ download route (the phone-banking and
    // door-knocking call-sheet PDFs) is hit via a bare <a href>, not a page
    // navigation — bouncing it to /volunteer would swap the file download
    // for an HTML page. An assigned volunteer's request is still authorized
    // by gp-api itself (ENG-11050), so skip the bounce for these (ENG-11054).
    if (!pathname.includes('/print/') && (await isActiveOrgVolunteer())) {
      return redirect(VOLUNTEER_PATH)
    }
  }

  // Skip the legacy token check for impersonated sessions — actor tokens are Clerk JWTs
  // and won't have the legacy cookie that fetchCampaignStatus checks for (which would
  // return 498 and incorrectly sign out the session).
  // don't remove this call for non-impersonated users. It prevents the build process
  // from trying to cache this page which should be dynamic
  // https://nextjs.org/docs/messages/dynamic-server-error
  if (!actor) {
    await fetchCampaignStatus()
  }
}
