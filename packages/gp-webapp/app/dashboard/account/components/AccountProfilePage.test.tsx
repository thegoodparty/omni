import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { Campaign, User } from 'helpers/types'
import AccountProfilePage from './AccountProfilePage'

const { mockFlag, mockOrganization } = vi.hoisted(() => ({
  mockFlag: vi.fn(),
  mockOrganization: vi.fn(),
}))

vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => mockFlag(),
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => mockOrganization(),
}))
vi.mock('app/dashboard/shared/DashboardLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('app/dashboard/shared/DashboardPageHeader', () => ({
  default: ({ title }: { title: string }) => <h1>{title}</h1>,
}))
vi.mock('app/dashboard/profile/components/NotificationSection', () => ({
  default: () => null,
}))
vi.mock(
  'app/dashboard/profile/texting-compliance-agentic/components/ProUpgrade3Compliance',
  () => ({ default: () => null }),
)
vi.mock('./PersonalInformationCard', () => ({
  PersonalInformationCard: ({ title }: { title: string }) => <h2>{title}</h2>,
}))
vi.mock('./AccountInformationCard', () => ({
  AccountInformationCard: () => null,
}))
vi.mock('./DeleteAccountPage', () => ({ default: () => null }))

const user = { id: 1 } as unknown as User
const campaign = { id: 1 } as unknown as Campaign

describe('AccountProfilePage headings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockOrganization.mockReturnValue({ electedOfficeId: null })
  })

  it('uses sentence case with the pricing flag on', () => {
    mockFlag.mockReturnValue({ enabled: true })
    render(<AccountProfilePage user={user} campaign={campaign} />)
    expect(screen.getByText('Account settings')).toBeInTheDocument()
    expect(screen.getByText('Candidate information')).toBeInTheDocument()
  })

  it('keeps title case with the flag off', () => {
    mockFlag.mockReturnValue({ enabled: false })
    render(<AccountProfilePage user={user} campaign={campaign} />)
    expect(screen.getByText('Account Settings')).toBeInTheDocument()
    expect(screen.getByText('Candidate Information')).toBeInTheDocument()
  })
})

describe('AccountProfilePage texting opt-out list card', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFlag.mockReturnValue({ enabled: true })
    mockOrganization.mockReturnValue({ electedOfficeId: null })
  })

  it('opens the list from View list on Pro', () => {
    render(<AccountProfilePage user={user} campaign={campaign} isPro />)
    expect(screen.getByText('Texting opt-out list')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View list' })).toHaveAttribute(
      'href',
      '/dashboard/account/opt-out-list',
    )
  })

  it('is not offered without Pro', () => {
    render(<AccountProfilePage user={user} campaign={campaign} />)
    expect(screen.queryByText('Texting opt-out list')).not.toBeInTheDocument()
  })

  it('is not offered before the organization is known', () => {
    mockOrganization.mockReturnValue(undefined)
    render(<AccountProfilePage user={user} campaign={campaign} isPro />)
    expect(screen.queryByText('Texting opt-out list')).not.toBeInTheDocument()
  })

  it('is not offered without a campaign', () => {
    render(<AccountProfilePage user={user} campaign={null} isPro />)
    expect(screen.queryByText('Texting opt-out list')).not.toBeInTheDocument()
  })

  it('is not offered to an elected official', () => {
    mockOrganization.mockReturnValue({ electedOfficeId: 'eo-1' })
    render(<AccountProfilePage user={user} campaign={campaign} isPro />)
    expect(screen.queryByText('Texting opt-out list')).not.toBeInTheDocument()
  })
})
