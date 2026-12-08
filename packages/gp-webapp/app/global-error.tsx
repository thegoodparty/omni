'use client'

import NextError from 'next/error'
import { useEffect } from 'react'
import { recoverOrReportRouteError } from '@shared/observability/recoverOrReportRouteError'

const GlobalError = ({ error }: { error: Error & { digest?: string } }) => {
  // Until this page existed as a recovery path, a root-layout failure only
  // reported: a chunk load that failed here is the one case where reloading is
  // the fix, so it takes the shared policy like the other two boundaries.
  useEffect(() => recoverOrReportRouteError(error), [error])

  return (
    <html>
      <body>
        <NextError statusCode={0} />
      </body>
    </html>
  )
}

export default GlobalError
