import { cache } from 'react'
import { serverRequest } from 'gpApi/server-request'
import type { ResidentPanel } from '@goodparty_org/contracts'

/**
 * Request-scoped fetch of the civic panels the signed-in user holds a seat on.
 * A resident holds no organization membership row, so this is the server-side
 * signal that tells a resident-shaped zero-org account apart from a brand-new
 * signup. Dedupes with React `cache()` within a render.
 */
export const getCurrentUserResidentPanels = cache(
  async (): Promise<ResidentPanel[]> => {
    const resp = await serverRequest(
      'GET /v1/resident-join/panels',
      {},
      { ignoreResponseError: true },
    )
    return resp.ok ? resp.data.panels : []
  },
)
