import { OrganizationRole } from '../../generated/prisma'

/**
 * The roles that may act as an organization's staff: the owner and a campaign
 * manager. Everything else (`volunteer`, and `resident`, which joined a civic
 * panel and holds no work surface at all) is denied by anything that does not
 * opt in explicitly.
 *
 * Exists so the role line reads the same everywhere it is enforced — the
 * route guard, and the two guards that resolve a role themselves instead of
 * deferring to it.
 */
export const MANAGER_OR_ABOVE_ROLES: readonly OrganizationRole[] = [
  OrganizationRole.owner,
  OrganizationRole.campaignAdmin,
]

export const isManagerOrAbove = (role: OrganizationRole): boolean =>
  MANAGER_OR_ABOVE_ROLES.includes(role)
