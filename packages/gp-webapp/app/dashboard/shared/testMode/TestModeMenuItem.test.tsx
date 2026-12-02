import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { TestModeMenuItem } from './TestModeMenuItem'

const { mockUseUser, mockUseIsImpersonating } = vi.hoisted(() => ({
  mockUseUser: vi.fn(),
  mockUseIsImpersonating: vi.fn(),
}))

vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => mockUseUser(),
}))
vi.mock('@shared/hooks/useIsImpersonating', () => ({
  useIsImpersonating: () => mockUseIsImpersonating(),
}))
vi.mock('./TestModeSheet', () => ({
  TestModeSheet: () => <div data-testid="test-mode-sheet" />,
}))

const withEmail = (email: string) => mockUseUser.mockReturnValue([{ email }])

describe('TestModeMenuItem', () => {
  beforeEach(() => {
    mockUseIsImpersonating.mockReturnValue(false)
  })

  it('returns null for a non-staff email', () => {
    withEmail('candidate@gmail.com')

    const { container } = render(<TestModeMenuItem />)

    expect(container.firstChild).toBeNull()
  })

  it('returns null when the user has no email', () => {
    withEmail('')

    const { container } = render(<TestModeMenuItem />)

    expect(container.firstChild).toBeNull()
  })

  it('renders the menu item for a @goodparty.org user', () => {
    withEmail('staff@goodparty.org')

    render(<TestModeMenuItem />)

    expect(screen.getByText('Test mode')).toBeInTheDocument()
  })

  it('returns null for a @goodparty.org user while impersonating, so the sheet never mounts', () => {
    withEmail('staff@goodparty.org')
    mockUseIsImpersonating.mockReturnValue(true)

    const { container } = render(<TestModeMenuItem />)

    expect(container.firstChild).toBeNull()
  })
})
