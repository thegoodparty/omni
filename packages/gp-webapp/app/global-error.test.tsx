import { expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import GlobalError from './global-error'

vi.mock('@shared/observability/recoverOrReportRouteError', () => ({
  recoverOrReportRouteError: vi.fn(),
}))

import { recoverOrReportRouteError } from '@shared/observability/recoverOrReportRouteError'

it('hands what it catches to the chunk-load recovery the route boundaries use', () => {
  const error = new Error(
    'Failed to load chunk /_next/static/chunks/22j-6s40gegs9.js from module 355143',
  )
  render(<GlobalError error={error} />, { container: document })

  expect(recoverOrReportRouteError).toHaveBeenCalledWith(error)
})
