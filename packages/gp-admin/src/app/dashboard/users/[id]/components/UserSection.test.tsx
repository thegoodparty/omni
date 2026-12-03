import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { UserSection } from './UserSection'
import { UserProvider } from '../context/UserContext'
import { UserRole, type User } from '@/shared/gpApi'

// Loads its own state through server actions; covered by its own test.
vi.mock('./PublicProfileCard', () => ({
  PublicProfileCard: () => <div>Public profile card</div>,
}))

vi.mock('@/components/ProtectedContent', () => ({
  ProtectedContent: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}))

// Calls a server action; covered by its own test.
vi.mock('./ChangeEmailDialog', () => ({
  ChangeEmailDialog: () => <button>Change</button>,
}))

const mockUser: User = {
  id: 123,
  firstName: 'John',
  lastName: 'Doe',
  name: 'John Doe',
  avatar: 'https://example.com/avatar.jpg',
  email: 'john@example.com',
  phone: '5551234567',
  zip: '12345',
  hasPassword: true,
  createdAt: new Date('2024-01-01'),
  roles: [UserRole.admin, UserRole.candidate],
  metaData: {
    hubspotId: 'hs_12345',
    textNotifications: true,
  },
}

function renderWithUser(user: User, isPro = false) {
  return render(
    <UserProvider user={user}>
      <UserSection isPro={isPro} />
    </UserProvider>
  )
}

describe('UserSection', () => {
  it('renders personal information card', () => {
    renderWithUser(mockUser)

    expect(screen.getByText('Personal Information')).toBeInTheDocument()
    expect(screen.getByText('123')).toBeInTheDocument()
    expect(screen.getByText('John')).toBeInTheDocument()
    expect(screen.getByText('Doe')).toBeInTheDocument()
    expect(screen.getByText('john@example.com')).toBeInTheDocument()
    expect(screen.getByText('12345')).toBeInTheDocument()
  })

  it('formats phone number', () => {
    renderWithUser(mockUser)

    expect(screen.getByText('(555) 123-4567')).toBeInTheDocument()
  })

  it('shows the Pro badge when isPro is true', () => {
    renderWithUser(mockUser, true)

    expect(screen.getByText('Pro')).toBeInTheDocument()
  })

  it('hides the Pro badge when isPro is false', () => {
    renderWithUser(mockUser, false)

    expect(screen.queryByText('Pro')).not.toBeInTheDocument()
  })

  it('renders metadata card', () => {
    renderWithUser(mockUser)

    expect(screen.getByText('Metadata')).toBeInTheDocument()
    expect(screen.getByText('hs_12345')).toBeInTheDocument()
    expect(screen.getByText('Enabled')).toBeInTheDocument()
  })

  it('builds HubSpot link using hubspotId', () => {
    renderWithUser(mockUser)

    expect(screen.getByRole('link', { name: 'hs_12345' })).toHaveAttribute(
      'href',
      'https://app.hubspot.com/contacts/21589597/record/0-1/hs_12345'
    )
  })

  it('builds Amplitude link using user_id property', () => {
    renderWithUser(mockUser)

    expect(
      screen.getByRole('link', { name: 'View in Amplitude' })
    ).toHaveAttribute(
      'href',
      'https://app.amplitude.com/analytics/goodparty/users?property=user_id&search=123&searchType=search'
    )
  })

  it('links the Stripe customer to the test dashboard outside prod', () => {
    renderWithUser({ ...mockUser, metaData: { customerId: 'cus_123' } })

    expect(screen.getByRole('link', { name: 'cus_123' })).toHaveAttribute(
      'href',
      'https://dashboard.stripe.com/test/customers/cus_123'
    )
  })

  it('links the Stripe customer to the live dashboard in prod', () => {
    render(
      <UserProvider user={{ ...mockUser, metaData: { customerId: 'cus_9' } }}>
        <UserSection isPro={false} stripeLivemode />
      </UserProvider>
    )

    expect(screen.getByRole('link', { name: 'cus_9' })).toHaveAttribute(
      'href',
      'https://dashboard.stripe.com/customers/cus_9'
    )
  })

  it('says when the user has no Stripe customer', () => {
    renderWithUser(mockUser)

    expect(screen.getByText('No Stripe customer')).toBeInTheDocument()
  })

  it('shows Disabled for text notifications when false', () => {
    renderWithUser({
      ...mockUser,
      metaData: { textNotifications: false },
    })

    expect(screen.getByText('Disabled')).toBeInTheDocument()
  })

  it('renders roles', () => {
    renderWithUser(mockUser)

    expect(screen.getByText('Roles')).toBeInTheDocument()
    expect(screen.getByText('admin')).toBeInTheDocument()
    expect(screen.getByText('candidate')).toBeInTheDocument()
  })

  it('shows no roles message when user has no roles', () => {
    renderWithUser({ ...mockUser, roles: [] })

    expect(screen.getByText('No roles assigned')).toBeInTheDocument()
  })

  it('handles undefined metadata', () => {
    renderWithUser({ ...mockUser, metaData: undefined })

    expect(screen.getByText('Metadata')).toBeInTheDocument()
    expect(screen.getByText('No HubSpot ID')).toBeInTheDocument()
    expect(screen.getByText('Disabled')).toBeInTheDocument()
  })
})
