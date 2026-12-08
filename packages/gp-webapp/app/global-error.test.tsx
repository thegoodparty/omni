import { describe, it, expect, vi, beforeEach } from 'vitest'
import { waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import GlobalError from './global-error'

vi.mock('@shared/observability/reportClientError', () => ({
  reportClientError: vi.fn(),
  reportClientInterruption: vi.fn(),
}))

import {
  reportClientError,
  reportClientInterruption,
} from '@shared/observability/reportClientError'

const mockReportClientError = vi.mocked(reportClientError)

beforeEach(() => {
  window.sessionStorage.clear()
  vi.clearAllMocks()
})

const stubReload = () => {
  const reloadSpy = vi.fn()
  const originalLocation = window.location
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, reload: reloadSpy },
  })

  return { reloadSpy, originalLocation }
}

const restoreLocation = (originalLocation: Location) =>
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: originalLocation,
  })

describe('GlobalError', () => {
  it('logs a retry for a chunk-load error instead of reporting it, then reloads', async () => {
    const { reloadSpy, originalLocation } = stubReload()
    const error = new Error(
      'Failed to load chunk /_next/static/chunks/17bg_j5w-edpf.js from module 355143',
    )

    render(<GlobalError error={error} />)

    expect(reportClientInterruption).toHaveBeenCalledOnce()
    expect(mockReportClientError).not.toHaveBeenCalled()

    await waitFor(() => {
      expect(reloadSpy).toHaveBeenCalled()
    })

    restoreLocation(originalLocation)
  })

  it('reports an error that is not a chunk-load error without reloading', () => {
    const { reloadSpy, originalLocation } = stubReload()
    const error = new Error('gp-api timed out')

    render(<GlobalError error={error} />)

    expect(mockReportClientError).toHaveBeenCalledWith(error)
    expect(reloadSpy).not.toHaveBeenCalled()

    restoreLocation(originalLocation)
  })
})
