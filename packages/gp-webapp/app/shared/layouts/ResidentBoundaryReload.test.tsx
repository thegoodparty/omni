import { render } from '@testing-library/react'
import { usePathname } from 'next/navigation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ResidentBoundaryReload from './ResidentBoundaryReload'

const reload = vi.fn()

beforeEach(() => {
  reload.mockReset()
  Object.defineProperty(window, 'location', {
    value: { ...window.location, reload },
    writable: true,
  })
})

describe('ResidentBoundaryReload', () => {
  it('reloads when a resident document navigates to the dashboard', () => {
    vi.mocked(usePathname).mockReturnValue('/dashboard')
    render(<ResidentBoundaryReload resident />)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads when an app document navigates to a resident page', () => {
    vi.mocked(usePathname).mockReturnValue('/resident/eo-1')
    render(<ResidentBoundaryReload resident={false} />)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('stays put while the path is on the same side', () => {
    vi.mocked(usePathname).mockReturnValue('/resident/setup/eo-1')
    render(<ResidentBoundaryReload resident />)
    expect(reload).not.toHaveBeenCalled()
  })
})
