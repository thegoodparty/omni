import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { TestModeMenuItem } from './TestModeMenuItem'

const { mockUseUser, mockUseTestModeAccess } = vi.hoisted(() => ({
  mockUseUser: vi.fn(),
  mockUseTestModeAccess: vi.fn(),
}))

vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => mockUseUser(),
}))
vi.mock('./useTestMode', () => ({
  useTestModeAccess: (options: { enabled: boolean }) =>
    mockUseTestModeAccess(options),
}))
vi.mock('./TestModeSheet', () => ({
  TestModeSheet: () => <div data-testid="test-mode-sheet" />,
}))

const withEmail = (email: string) => mockUseUser.mockReturnValue([{ email }])
const withAccess = (allowed: boolean | undefined) =>
  mockUseTestModeAccess.mockReturnValue({
    data: allowed === undefined ? undefined : { allowed },
  })

describe('TestModeMenuItem', () => {
  beforeEach(() => {
    withAccess(true)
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

  it('does not ask gp-api for access for a non-staff email', () => {
    withEmail('candidate@gmail.com')

    render(<TestModeMenuItem />)

    expect(mockUseTestModeAccess).toHaveBeenCalledWith({ enabled: false })
  })

  it('renders the menu item for a @goodparty.org user gp-api allows', () => {
    withEmail('staff@goodparty.org')

    render(<TestModeMenuItem />)

    expect(mockUseTestModeAccess).toHaveBeenCalledWith({ enabled: true })
    expect(screen.getByText('Test mode')).toBeInTheDocument()
  })

  it('returns null for a @goodparty.org user gp-api refuses, such as an impersonation', () => {
    withEmail('staff@goodparty.org')
    withAccess(false)

    const { container } = render(<TestModeMenuItem />)

    expect(container.firstChild).toBeNull()
  })

  it('returns null until gp-api answers', () => {
    withEmail('staff@goodparty.org')
    withAccess(undefined)

    const { container } = render(<TestModeMenuItem />)

    expect(container.firstChild).toBeNull()
  })
})
