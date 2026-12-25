import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import JoinLandingPage from './page'

const {
  unAuthFetch,
  auth,
  getCurrentUserOrganizations,
  getCurrentUserResidentPanels,
  ExitSignal,
} = vi.hoisted(() => {
  class ExitSignal extends Error {}
  return {
    unAuthFetch: vi.fn(),
    auth: vi.fn(),
    getCurrentUserOrganizations: vi.fn(),
    getCurrentUserResidentPanels: vi.fn(),
    ExitSignal,
  }
})

vi.mock('gpApi/unAuthFetch', () => ({ unAuthFetch }))
vi.mock('@clerk/nextjs/server', () => ({ auth }))
vi.mock('helpers/getCurrentUserOrganizations', () => ({
  getCurrentUserOrganizations,
}))
vi.mock('helpers/getCurrentUserResidentPanels', () => ({
  getCurrentUserResidentPanels,
}))
// `notFound()` and `redirect()` both throw in real Next.js to halt rendering.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  notFound: () => {
    throw new ExitSignal('not-found')
  },
  redirect: (url: string) => {
    throw new ExitSignal(url)
  },
}))
// The panel's Clerk behaviour is covered by JoinPanel.test.tsx; here it only
// has to render.
vi.mock('@clerk/nextjs', () => ({
  useUser: () => ({ isLoaded: false, isSignedIn: false }),
}))

const office = {
  officeSlug: 'eo-city-council',
  officeName: 'City Council',
  officialName: 'Dana Okafor',
  officialAvatarUrl: null,
}

const renderPage = async (): Promise<string | null> => {
  try {
    render(
      await JoinLandingPage({
        params: Promise.resolve({ officeSlug: office.officeSlug }),
        searchParams: Promise.resolve({}),
      } as never),
    )
    return null
  } catch (e) {
    if (e instanceof ExitSignal) return e.message
    throw e
  }
}

beforeEach(() => {
  unAuthFetch.mockReset()
  auth.mockReset()
  getCurrentUserOrganizations.mockReset()
  getCurrentUserResidentPanels.mockReset()
  auth.mockResolvedValue({ userId: null })
  getCurrentUserOrganizations.mockResolvedValue([])
  getCurrentUserResidentPanels.mockResolvedValue([])
  unAuthFetch.mockResolvedValue({ office })
})

describe('JoinLandingPage', () => {
  // The whole point of the landing page: a visitor who opens the link has not
  // joined anything. It is the one public resident route.
  it('describes the panel without posting anything', async () => {
    await renderPage()

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Share what matters to you',
    )
    // The official heads the page, so a resident can see who is asking.
    expect(screen.getByTestId('resident-official')).toHaveTextContent(
      'Dana Okafor',
    )
    expect(screen.getByText('City Council')).toBeVisible()
    // What joining asks for is said before anything is asked.
    expect(screen.getByTestId('join-shared')).toHaveTextContent(
      'Your mobile number',
    )
    expect(screen.getByTestId('join-start')).toBeVisible()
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

    expect(screen.getByTestId('join-start')).toBeVisible()
  })

  // A resident goes to their onboarding, not straight to their shell: the setup
  // page is the one place that knows whether they still owe a step, and forwards
  // anyone who already answered on to the shell. That is also the way back for
  // somebody who joined and never finished.
  it('sends a resident who is already signed up to their onboarding', async () => {
    auth.mockResolvedValue({ userId: 'user_1' })
    getCurrentUserResidentPanels.mockResolvedValue([office])

    expect(await renderPage()).toBe('/resident/setup/eo-city-council')
  })

  // A team member holds a seat on this office, which `/resident` is not: they
  // go to the dashboard they already have instead of a resident page that would
  // bounce them back here.
  it.each([
    ['campaignAdmin', '/dashboard'],
    ['owner', '/dashboard'],
    ['volunteer', '/volunteer'],
  ])('sends a %s to %s', async (role, destination) => {
    auth.mockResolvedValue({ userId: 'user_1' })
    getCurrentUserOrganizations.mockResolvedValue([
      { slug: office.officeSlug, role },
    ])

    expect(await renderPage()).toBe(destination)
  })

  // Someone who joined the panel and later accepted a team invite holds both.
  // The org seat on this office outranks the panel seat, so they reach the
  // account they already have rather than resident setup.
  it.each([
    ['campaignAdmin', '/dashboard'],
    ['owner', '/dashboard'],
    ['volunteer', '/volunteer'],
  ])(
    'sends a dual member (panel + %s) to %s, not resident setup',
    async (role, destination) => {
      auth.mockResolvedValue({ userId: 'user_1' })
      getCurrentUserOrganizations.mockResolvedValue([
        { slug: office.officeSlug, role },
      ])
      getCurrentUserResidentPanels.mockResolvedValue([office])

      expect(await renderPage()).toBe(destination)
    },
  )

  // An org seat on a different office is not a seat here: the panel seat on
  // this office still routes them to its setup.
  it('sends a panel member whose org is on another office to resident setup', async () => {
    auth.mockResolvedValue({ userId: 'user_1' })
    getCurrentUserOrganizations.mockResolvedValue([
      { slug: 'campaign-elsewhere', role: 'owner' },
    ])
    getCurrentUserResidentPanels.mockResolvedValue([office])

    expect(await renderPage()).toBe('/resident/setup/eo-city-council')
  })

  it('falls back to plain words when the office has no name on file', async () => {
    unAuthFetch.mockResolvedValue({
      office: { ...office, officeName: null, officialName: null },
    })

    await renderPage()

    expect(screen.getByTestId('resident-official')).toHaveTextContent(
      'Your elected official',
    )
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
