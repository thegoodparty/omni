import { describe, it, expect, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { TestModeMenuItem } from './TestModeMenuItem'

const { mockUseUser } = vi.hoisted(() => ({
  mockUseUser: vi.fn(),
}))

vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => mockUseUser(),
}))
vi.mock('./TestModeSheet', () => ({
  TestModeSheet: () => <div data-testid="test-mode-sheet" />,
}))

const withEmail = (email: string) => mockUseUser.mockReturnValue([{ email }])

describe('TestModeMenuItem', () => {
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
})
