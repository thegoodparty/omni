import type { Organization } from 'gpApi/api-endpoints'
import type { ResidentPanel } from '@goodparty_org/contracts'

/**
 * The office a resident-only account belongs in, or null. `organizations` is
 * `null` when the list could not be read: a failed read says nothing about org
 * membership, so it can never classify an account as resident-only. Only a
 * successfully read empty list plus at least one panel seat does.
 */
export const residentOnlyOfficeSlugFrom = (
  organizations: Organization[] | null,
  panels: ResidentPanel[],
): string | null =>
  organizations?.length === 0 ? (panels[0]?.officeSlug ?? null) : null
