import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import { useUser } from '@shared/hooks/useUser'
import { useClerk } from '@clerk/nextjs'
import ImpersonationBanner from './ImpersonationBanner'

const mockSignOut = vi.fn()
vi.mock('@shared/hooks/useIsImpersonating', () => ({
  useIsImpersonating: vi.fn(),
}))

vi.mock('@shared/hooks/useUser', () => ({
  useUser: vi.fn(),
}))

vi.mock('@clerk/nextjs', () => ({
  useClerk: vi.fn(),
}))

beforeEach(() => {
  mockSignOut.mockReset().mockResolvedValue(undefined)

  vi.mocked(useIsImpersonating).mockReturnValue(false)
  vi.mocked(useClerk).mockReturnValue({
    signOut: mockSignOut,
    loaded: true,
  } as any)
  vi.mocked(useUser).mockReturnValue([
    { email: 'target@example.com' } as any,
    vi.fn(),
    false,
  ])
})

describe('ImpersonationBanner', () => {
  it('renders nothing when not impersonating', () => {
    render(<ImpersonationBanner />)
    expect(screen.queryByText(/impersonating/i)).not.toBeInTheDocument()
  })

  it('shows the impersonated user email', () => {
    vi.mocked(useIsImpersonating).mockReturnValue(true)
    render(<ImpersonationBanner />)
    expect(screen.getByText('target@example.com')).toBeInTheDocument()
  })

  it('falls back to "this user" when email is unavailable', () => {
    vi.mocked(useIsImpersonating).mockReturnValue(true)
    vi.mocked(useUser).mockReturnValue([null, vi.fn(), false])
    render(<ImpersonationBanner />)
    expect(screen.getByText('this user')).toBeInTheDocument()
  })

  it('ends only the impersonated session when Stop Impersonating is clicked', async () => {
    vi.mocked(useIsImpersonating).mockReturnValue(true)
    vi.mocked(useClerk).mockReturnValue({
      signOut: mockSignOut,
      session: { id: 'sess_actor' },
      loaded: true,
    } as any)
    // stopImpersonating navigates via window.location.href; stub it so jsdom
    // does not attempt a real navigation.
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: '' },
    })
    const user = userEvent.setup()
    render(<ImpersonationBanner />)

    await user.click(
      screen.getByRole('button', { name: /stop impersonating/i }),
    )

    await waitFor(() => {
      expect(mockSignOut).toHaveBeenCalledWith({ sessionId: 'sess_actor' })
    })
    expect(window.location.href).toBe('http://localhost:3500/')
  })
})
