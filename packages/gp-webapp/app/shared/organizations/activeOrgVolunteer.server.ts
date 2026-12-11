import { cookies } from 'next/headers'
import type { Organization } from 'gpApi/api-endpoints'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import { ORG_SLUG_COOKIE } from './constants'

// Mirrors useSelectedOrgSlug's pickSlug: the cookie's org if it's still one
// of the user's, else the first org — the server-side equivalent so a
// redirect decision agrees with whichever org the client-side picker lands
// on.
const resolveActiveOrg = (
  organizations: Organization[],
  activeSlug: string | undefined,
): Organization | undefined =>
  (activeSlug && organizations.find((o) => o.slug === activeSlug)) ||
  organizations[0]

const activeOrg = async (): Promise<Organization | undefined> => {
  const [organizations, cookieStore] = await Promise.all([
    getCurrentUserOrganizations(),
    cookies(),
  ])
  return resolveActiveOrg(
    organizations,
    cookieStore.get(ORG_SLUG_COOKIE)?.value,
  )
}

/**
 * Whether the signed-in user's ACTIVE org (not any org they hold) is one
 * where they're a volunteer (ENG-11052).
 *
 * Shared by `candidateAccess.ts` (the /dashboard/* → /volunteer bounce and
 * the post-auth redirect) and `app/volunteer/layout.tsx` (the shell's own
 * gate), so the three can't drift on what "active org" means.
 */
export const isActiveOrgVolunteer = async (): Promise<boolean> =>
  (await activeOrg())?.role === 'volunteer'

/**
 * The office to send the user to when being a resident is all they are — every
 * organization they hold is a `resident` membership.
 *
 * Both resident redirects (the post-auth resolver and the `/dashboard` gate)
 * use this rather than the active org: a panel membership must never decide
 * where somebody who also has their own campaign, office or volunteer seat
 * starts their session or lands when they type a dashboard URL. Those users
 * reach the panel from the resident shell's switcher, as their own pick.
 */
export const residentOnlyOfficeSlug = async (): Promise<string | null> => {
  const [organizations, cookieStore] = await Promise.all([
    getCurrentUserOrganizations(),
    cookies(),
  ])
  const active = resolveActiveOrg(
    organizations,
    cookieStore.get(ORG_SLUG_COOKIE)?.value,
  )
  if (active?.role !== 'resident') return null
  return organizations.every((org) => org.role === 'resident')
    ? active.slug
    : null
}
