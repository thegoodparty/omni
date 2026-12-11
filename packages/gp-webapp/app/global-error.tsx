'use client'

import NextError from 'next/error'
import { useEffect } from 'react'
import { recoverOrReportRouteError } from '@shared/observability/recoverOrReportRouteError'

const GlobalError = ({ error }: { error: Error & { digest?: string } }) => {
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
