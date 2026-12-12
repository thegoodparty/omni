import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { useClerk } from '@clerk/nextjs'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import { ImpersonatingTracker } from './ImpersonatingTracker'

const mockSetImpersonating = vi.fn()
vi.mock('helpers/analyticsHelper', () => ({
  setImpersonating: (value: boolean) => mockSetImpersonating(value),
}))

const mockReportClientInterruption = vi.fn()
vi.mock('@shared/observability/reportClientError', () => ({
  reportClientInterruption: (...args: unknown[]) =>
    mockReportClientInterruption(...args),
}))

vi.mock('@shared/hooks/useIsImpersonating', () => ({
  useIsImpersonating: vi.fn(),
}))

vi.mock('@clerk/nextjs', () => ({ useClerk: vi.fn() }))

const TOUCH_INTERVAL_MS = 4 * 60 * 1000

const visibility = (state: DocumentVisibilityState) =>
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)

describe('ImpersonatingTracker', () => {
  const touch = vi.fn()

  beforeEach(() => {
    touch.mockReset().mockResolvedValue({})
    mockSetImpersonating.mockReset()
    mockReportClientInterruption.mockReset()
    vi.mocked(useClerk).mockReturnValue({
      session: { touch },
    } as unknown as ReturnType<typeof useClerk>)
    vi.mocked(useIsImpersonating).mockReturnValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps an impersonated session alive the whole time the tab is open', async () => {
    vi.useFakeTimers()
    render(<ImpersonatingTracker />)

    await act(() => vi.advanceTimersByTimeAsync(TOUCH_INTERVAL_MS))
    expect(touch).toHaveBeenCalledTimes(1)

    await act(() => vi.advanceTimersByTimeAsync(TOUCH_INTERVAL_MS * 2))
    expect(touch).toHaveBeenCalledTimes(3)
  })

  it('never touches a normal session', async () => {
    vi.mocked(useIsImpersonating).mockReturnValue(false)
    vi.useFakeTimers()
    render(<ImpersonatingTracker />)

    await act(() => vi.advanceTimersByTimeAsync(TOUCH_INTERVAL_MS * 3))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(touch).not.toHaveBeenCalled()
  })

  it('touches when the tab comes back to the foreground', async () => {
    vi.useFakeTimers()
    render(<ImpersonatingTracker />)

    const hidden = visibility('hidden')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(touch).not.toHaveBeenCalled()

    hidden.mockReturnValue('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(touch).toHaveBeenCalledTimes(1)
  })

  it('touches when the window regains focus', async () => {
    vi.useFakeTimers()
    render(<ImpersonatingTracker />)

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })

    expect(touch).toHaveBeenCalledTimes(1)
  })

  it('stops touching once the component unmounts', async () => {
    vi.useFakeTimers()
    const { unmount } = render(<ImpersonatingTracker />)

    unmount()

    await act(() => vi.advanceTimersByTimeAsync(TOUCH_INTERVAL_MS * 2))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(touch).not.toHaveBeenCalled()
  })

  it('stops touching once impersonation ends', async () => {
    vi.useFakeTimers()
    const { rerender } = render(<ImpersonatingTracker />)

    vi.mocked(useIsImpersonating).mockReturnValue(false)
    rerender(<ImpersonatingTracker />)

    await act(() => vi.advanceTimersByTimeAsync(TOUCH_INTERVAL_MS * 2))

    expect(touch).not.toHaveBeenCalled()
  })

  it('reports a failed touch without breaking the page', async () => {
    touch.mockRejectedValueOnce(new Error('session not found'))
    vi.useFakeTimers()
    expect(() => render(<ImpersonatingTracker />)).not.toThrow()

    await act(() => vi.advanceTimersByTimeAsync(TOUCH_INTERVAL_MS))

    expect(mockReportClientInterruption).toHaveBeenCalledWith(
      'impersonation session touch failed',
      { error: 'session not found' },
    )
  })
})
