import { cache } from 'react'
import { serverRequest } from 'gpApi/server-request'
import type { Organization } from 'gpApi/api-endpoints'

export type CurrentUserOrganizationsResult = {
  ok: boolean
  organizations: Organization[]
}

/**
 * Request-scoped fetch of the signed-in user's organizations, keeping whether
 * the read succeeded. A failed request is not an empty list: callers that must
 * tell "holds no organizations" from "could not read the list" use this, while
 * callers that only need the list use `getCurrentUserOrganizations`.
 */
export const getCurrentUserOrganizationsResult = cache(
  async (): Promise<CurrentUserOrganizationsResult> => {
    const resp = await serverRequest(
      'GET /v1/organizations',
      {},
      { ignoreResponseError: true },
    )
    return {
      ok: resp.ok,
      organizations: resp.ok ? resp.data.organizations : [],
    }
  },
)

/**
 * Request-scoped fetch of the signed-in user's organizations.
 * Dedupes with React `cache()` when multiple server components call it in the same render.
 */
export const getCurrentUserOrganizations = async (): Promise<Organization[]> =>
  (await getCurrentUserOrganizationsResult()).organizations
