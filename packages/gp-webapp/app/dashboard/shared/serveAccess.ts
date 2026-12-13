import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { apiRoutes } from 'gpApi/routes'
import { serverFetch } from 'gpApi/serverFetch'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import { ORG_SLUG_COOKIE } from '@shared/organizations/constants'
import { canBeAmbientOrg } from '@shared/organizations/resolveOrgSlug'
import { isServeRoutePath } from './serveRoutes'

export default async function serveAccess(): Promise<void> {
  const resp = await serverFetch(apiRoutes.electedOffice.current)
  if (resp?.ok && resp?.data) {
    return
  }

  // The elected-office (and meetings) endpoints resolve by the selected org's
  // slug, so the lookup above fails whenever the user lands here with a
  // different org selected — e.g. a logged-in user opening a /dashboard/briefings
  // deep link from a marketing email while their campaign org is active. If the
  // user owns an elected-office org that isn't the one currently selected,
  // route through /post-auth-redirect to switch the org slug cookie and come
  // back, rather than incorrectly bouncing them to /dashboard.
  const [organizations, cookieStore, headerStore] = await Promise.all([
    getCurrentUserOrganizations(),
    cookies(),
    headers(),
  ])
  const currentSlug = cookieStore.get(ORG_SLUG_COOKIE)?.value
  // A resident panel also carries an electedOfficeId, but it is not the
  // viewer's office: picking it would send them to /post-auth-redirect with a
  // `next` that makes it the ambient org, and every org-scoped call would 403.
  const electedOfficeOrg = organizations.find(
    (org) => org.electedOfficeId && canBeAmbientOrg(org),
  )

  // Only redirect when switching to a *different* org could actually help.
  // If the elected-office org is already selected (or none exists), fall back
  // to /dashboard so we can't loop back here through post-auth-redirect.
  if (electedOfficeOrg && electedOfficeOrg.slug !== currentSlug) {
    // Preserve the page the user actually asked for (set by the middleware on
    // the `x-pathname` / `x-search` headers) so we return them to e.g. a
    // specific briefing or a polls route with its query intact. Fall back to
    // the Chief of Staff home (the default Serve landing page) when the
    // pathname is missing or isn't a serve route.
    const pathname = headerStore.get('x-pathname') ?? ''
    const search = headerStore.get('x-search') ?? ''
    const next = isServeRoutePath(pathname)
      ? `${pathname}${search}`
      : '/dashboard/chief-of-staff'
    return redirect(`/post-auth-redirect?next=${encodeURIComponent(next)}`)
  }

  return redirect('/dashboard')
}
