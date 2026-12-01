import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import {
  TestModeMenuItem,
  TEST_MODE_IMPERSONATION_NOTICE,
} from './TestModeMenuItem'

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

  it('renders the item disabled with the reason while impersonating, and never opens the sheet', async () => {
    withEmail('staff@goodparty.org')
    mockUseIsImpersonating.mockReturnValue(true)

    render(<TestModeMenuItem />)

    const item = screen.getByRole('button', { name: 'Test mode' })
    expect(item).toBeDisabled()
    expect(item).toHaveAccessibleDescription(TEST_MODE_IMPERSONATION_NOTICE)
    expect(screen.getByText(TEST_MODE_IMPERSONATION_NOTICE)).toBeVisible()
    expect(screen.queryByTestId('test-mode-sheet')).not.toBeInTheDocument()

    await userEvent.click(item)

    expect(screen.queryByTestId('test-mode-sheet')).not.toBeInTheDocument()
  })

  it('keeps the impersonation notice off a staff session', () => {
    withEmail('staff@goodparty.org')

    render(<TestModeMenuItem />)

    expect(
      screen.queryByText(TEST_MODE_IMPERSONATION_NOTICE),
    ).not.toBeInTheDocument()
  })
})
