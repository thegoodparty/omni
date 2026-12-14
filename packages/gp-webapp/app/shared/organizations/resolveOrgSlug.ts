import type { Organization } from 'gpApi/api-endpoints'

/**
 * Whether an org can be the AMBIENT organization — the one the org-slug cookie
 * names and every request's `X-Organization-Slug` header carries.
 *
 * A resident membership is not one. It is a row on somebody else's office (a
 * civic panel subscription), so it opens no org-scoped route: naming it would
 * make every dashboard call 403. A panel is somewhere you visit, never where
 * the account lives, so the picker navigates to `/resident/<slug>` without
 * writing the cookie and the user's own org stays the ambient one.
 */
export const canBeAmbientOrg = (org: Organization | undefined): boolean =>
  org?.role !== 'resident'

/**
 * The one rule for "which organization is this user in".
 *
 * Extracted from the org-slug hook so the impersonation hand-off can apply the
 * same rule the provider will apply a moment later, rather than restating it.
 * Kept free of `document.cookie`, `next/headers` and `'use client'` — the
 * caller supplies the cookie's value — so a server component can share it too
 * if the server-side half of this ever needs the rule; today none does, and
 * every server read of the org still goes straight through the cookie.
 *
 * A valid cookie always wins: it is the user's own pick from the org switcher,
 * and nothing here may override it. Which org leads the list otherwise is
 * gp-api's call (`listOrganizations`), not this function's.
 *
 * A cookie naming a resident panel is not valid — see `canBeAmbientOrg` — so it
 * falls through to the first org that can be ambient. That is what heals an
 * account that already has a panel slug written from before this rule existed.
 */
export const resolveOrgSlug = (
  organizations: Organization[],
  cookieSlug: string | null | false,
): string | null => {
  const ambient = organizations.filter(canBeAmbientOrg)
  const isValid = cookieSlug && ambient.some((o) => o.slug === cookieSlug)
  return isValid ? (cookieSlug as string) : (ambient[0]?.slug ?? null)
}
