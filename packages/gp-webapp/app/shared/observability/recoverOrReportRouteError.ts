import { retryChunkLoadOnce } from './chunkLoadRecovery'
import { reportClientError } from './reportClientError'

/**
 * A route boundary's use of the shared chunk-load policy
 * (`chunkLoadRecovery.ts`): retry a failed script chunk load once per page per
 * tab, and report everything else, including the failure that follows a retry
 * inside the window.
 */
export const recoverOrReportRouteError = (error: Error) => {
  const cancelRetry = retryChunkLoadOnce(error)
  if (!cancelRetry) {
    reportClientError(error)
    return undefined
  }

  return cancelRetry
}
