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
 * The office a resident signed up with, when their active org is one they
 * only hold a `resident` membership on. A resident is not a team member and
 * has no campaign, so every candidate/volunteer destination is wrong for
 * them; their shell is `/resident/<officeSlug>`.
 */
export const activeResidentOfficeSlug = async (): Promise<string | null> => {
  const org = await activeOrg()
  return org?.role === 'resident' ? org.slug : null
}
