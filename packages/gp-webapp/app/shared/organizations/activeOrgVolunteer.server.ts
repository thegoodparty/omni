import { cookies } from 'next/headers'
import type { Organization } from 'gpApi/api-endpoints'
import {
  getCurrentUserOrganizations,
  getCurrentUserOrganizationsResult,
} from 'helpers/getCurrentUserOrganizations'
import { getCurrentUserResidentPanels } from 'helpers/getCurrentUserResidentPanels'
import { ORG_SLUG_COOKIE } from './constants'
import { residentOnlyOfficeSlugFrom } from './residentOnly'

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
 * The office to send the user to when being a resident is all they are: they
 * hold no organization membership at all, and they hold at least one civic
 * panel seat.
 *
 * A resident has no organization membership row, so a resident-only account is
 * a zero-org account. A brand-new signup is also zero-org, so the panel seat is
 * the signal that tells them apart: no organizations and at least one panel
 * means resident-only; no organizations and no panels means a brand-new user.
 *
 * An org list that could not be read is NOT resident-only: a failed read is
 * not proof of zero orgs, and an unread answer must never move someone off
 * their account onto the resident page.
 *
 * Both resident redirects (the post-auth resolver and the `/dashboard` gate)
 * use this: an account that also holds a campaign, office or volunteer seat is
 * NOT resident-only — they reach the panel from the resident shell's switcher,
 * as their own pick.
 */
export const residentOnlyOfficeSlug = async (): Promise<string | null> => {
  const result = await getCurrentUserOrganizationsResult()
  const organizations = result.ok ? result.organizations : null
  const panels =
    organizations?.length === 0 ? await getCurrentUserResidentPanels() : []
  return residentOnlyOfficeSlugFrom(organizations, panels)
}
