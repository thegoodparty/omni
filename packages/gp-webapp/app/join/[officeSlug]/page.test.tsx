import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import JoinLandingPage from './page'

const { unAuthFetch, auth, getCurrentUserOrganizations, notFoundSignal } =
  vi.hoisted(() => {
    class NotFoundSignal extends Error {}
    return {
      unAuthFetch: vi.fn(),
      auth: vi.fn(),
      getCurrentUserOrganizations: vi.fn(),
      notFoundSignal: NotFoundSignal,
    }
  })

vi.mock('gpApi/unAuthFetch', () => ({ unAuthFetch }))
vi.mock('@clerk/nextjs/server', () => ({ auth }))
vi.mock('helpers/getCurrentUserOrganizations', () => ({
  getCurrentUserOrganizations,
}))
// `notFound()` and `redirect()` both throw in real Next.js to halt rendering.
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new notFoundSignal('not-found')
  },
  redirect: (url: string) => {
    throw new notFoundSignal(url)
  },
}))

const office = {
  officeSlug: 'eo-city-council',
  officeName: 'City Council',
  officialName: 'Dana Okafor',
}

const renderPage = async () => {
  try {
    render(
      await JoinLandingPage({
        params: Promise.resolve({ officeSlug: office.officeSlug }),
      } as never),
    )
    return null
  } catch (e) {
    if (e instanceof notFoundSignal) return e.message
    throw e
  }
}

beforeEach(() => {
  unAuthFetch.mockReset()
  auth.mockReset()
  getCurrentUserOrganizations.mockReset()
  auth.mockResolvedValue({ userId: null })
  getCurrentUserOrganizations.mockResolvedValue([])
  unAuthFetch.mockResolvedValue({ office })
})

describe('JoinLandingPage', () => {
  // The whole point of the landing page: a visitor who opens the link has not
  // joined anything. Nothing on this page may write.
  it('describes the panel without posting anything', async () => {
    await renderPage()

    expect(screen.getByRole('heading')).toHaveTextContent(
      'Share what matters to you',
    )
    expect(
      screen.getByText(/Dana Okafor represents City Council/),
    ).toBeVisible()
    expect(screen.getByTestId('join-start')).toHaveAttribute(
      'href',
      '/join/eo-city-council/start',
    )
    // The only network call is the public lookup that names the office.
    expect(unAuthFetch).toHaveBeenCalledWith(
      '/resident-join',
      { officeSlug: office.officeSlug },
      0,
    )
  })

  it('renders the Join button for a signed-in visitor too, without joining', async () => {
    auth.mockResolvedValue({ userId: 'user_1' })

    await renderPage()

    expect(screen.getByTestId('join-start')).toHaveAttribute(
      'href',
      '/join/eo-city-council/start',
    )
  })

  // A resident goes to the address step, not straight to their shell: that
  // page forwards anyone who already answered, so it is also the way back for
  // somebody who joined and never finished the step.
  it('sends a resident who is already signed up to the address step', async () => {
    auth.mockResolvedValue({ userId: 'user_1' })
    getCurrentUserOrganizations.mockResolvedValue([
      { slug: office.officeSlug, role: 'resident' },
    ])

    expect(await renderPage()).toBe('/join/eo-city-council/address')
  })

  // A team member or the owner keeps their own home; the landing page does not
  // tell them they are signed up when they are not.
  it('leaves a team member on the landing page', async () => {
    auth.mockResolvedValue({ userId: 'user_1' })
    getCurrentUserOrganizations.mockResolvedValue([
      { slug: office.officeSlug, role: 'campaignAdmin' },
    ])

    await renderPage()

    expect(screen.getByTestId('join-start')).toBeVisible()
  })

  it('falls back to plain words when the office has no name on file', async () => {
    unAuthFetch.mockResolvedValue({
      office: { ...office, officeName: null, officialName: null },
    })

    await renderPage()

    expect(
      screen.getByText(
        /Your elected official represents your elected official/,
      ),
    ).toBeVisible()
  })

  it('404s an office that is not open to sign-up', async () => {
    unAuthFetch.mockResolvedValue({ office: null })

    expect(await renderPage()).toBe('not-found')
  })

  it('404s when the lookup itself fails', async () => {
    unAuthFetch.mockRejectedValue(new Error('boom'))

    expect(await renderPage()).toBe('not-found')
  })
})
