import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { api } from 'helpers/test-utils/api-mocking'
import JoinDonePage from './JoinDonePage'

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
}))

vi.mock('@clerk/nextjs', () => ({
  useUser: () => ({ isLoaded: true, isSignedIn: true }),
}))

beforeEach(() => {
  replace.mockReset()
})

// The done page is the one place the membership is written, and its redirect is
// decided by the role the POST returned — never by anything in the URL.
describe('JoinDonePage', () => {
  it('sends a new resident to the address step they still owe', async () => {
    api.mock('POST /v1/resident-join', {
      status: 200,
      data: {
        office: {
          officeSlug: 'eo-city-council',
          officeName: 'City Council',
          officialName: 'Dana Okafor',
        },
        role: 'resident',
        alreadyMember: false,
      },
    })
    render(<JoinDonePage officeSlug="eo-city-council" />)

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/join/eo-city-council/address'),
    )
  })

  // An owner or a team member already has a product account and keeps their
  // role, so they go where their own access lives rather than a second shell.
  it.each([
    ['owner', '/dashboard'],
    ['campaignAdmin', '/dashboard'],
    ['volunteer', '/volunteer'],
  ])('sends a %s to %s', async (role, destination) => {
    api.mock('POST /v1/resident-join', {
      status: 200,
      data: {
        office: {
          officeSlug: 'eo-city-council',
          officeName: 'City Council',
          officialName: 'Dana Okafor',
        },
        role: role as never,
        alreadyMember: true,
      },
    })
    render(<JoinDonePage officeSlug="eo-city-council" />)

    await waitFor(() => expect(replace).toHaveBeenCalledWith(destination))
  })

  it('says so and offers a way back when the join fails', async () => {
    api.mock('POST /v1/resident-join', { status: 500, data: {} })
    render(<JoinDonePage officeSlug="eo-city-council" />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not sign you up. Please try again.',
    )
    expect(screen.getByRole('link', { name: 'Try again' })).toHaveAttribute(
      'href',
      '/join/eo-city-council',
    )
    expect(replace).not.toHaveBeenCalled()
  })
})
