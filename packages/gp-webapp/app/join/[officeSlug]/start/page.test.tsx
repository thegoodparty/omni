import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import JoinStartPage from './page'

const { unAuthFetch, auth, getCurrentUserOrganizations, ExitSignal } =
  vi.hoisted(() => {
    class ExitSignal extends Error {}
    return {
      unAuthFetch: vi.fn(),
      auth: vi.fn(),
      getCurrentUserOrganizations: vi.fn(),
      ExitSignal,
    }
  })

vi.mock('gpApi/unAuthFetch', () => ({ unAuthFetch }))
vi.mock('@clerk/nextjs/server', () => ({ auth }))
vi.mock('helpers/getCurrentUserOrganizations', () => ({
  getCurrentUserOrganizations,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  notFound: () => {
    throw new ExitSignal('not-found')
  },
  redirect: (url: string) => {
    throw new ExitSignal(url)
  },
}))
// The form's own Clerk behaviour is covered by JoinForm.test.tsx; here it only
// has to render.
vi.mock('@clerk/nextjs/legacy', () => ({
  useSignUp: () => ({ isLoaded: false, signUp: {} }),
}))

const office = {
  officeSlug: 'eo-city-council',
  officeName: 'City Council',
  officialName: 'Dana Okafor',
}

const renderPage = async (): Promise<string | null> => {
  try {
    render(
      await JoinStartPage({
        params: Promise.resolve({ officeSlug: office.officeSlug }),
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
  auth.mockResolvedValue({ userId: null })
  getCurrentUserOrganizations.mockResolvedValue([])
  unAuthFetch.mockResolvedValue({ office })
})

describe('JoinStartPage', () => {
  it('renders the sign-up form for a logged-out visitor', async () => {
    await renderPage()

    expect(screen.getByTestId('join-form')).toBeVisible()
    expect(
      screen.getByRole('heading', { name: 'Sign up to hear from Dana Okafor' }),
    ).toBeVisible()
  })

  it('sends a resident who already joined to their shell', async () => {
    auth.mockResolvedValue({ userId: 'user_1' })
    getCurrentUserOrganizations.mockResolvedValue([
      { slug: office.officeSlug, role: 'resident' },
    ])

    await renderPage()

    expect(
      screen.getByRole('link', { name: 'Go to your account' }),
    ).toHaveAttribute('href', '/resident/eo-city-council')
  })

  it('sends a team member to their own dashboard, not a second sign-up', async () => {
    auth.mockResolvedValue({ userId: 'user_1' })
    getCurrentUserOrganizations.mockResolvedValue([
      { slug: office.officeSlug, role: 'campaignAdmin' },
    ])

    await renderPage()

    expect(
      screen.getByRole('link', { name: 'Go to your dashboard' }),
    ).toHaveAttribute('href', '/dashboard')
  })

  it('sends a volunteer to the volunteer home', async () => {
    auth.mockResolvedValue({ userId: 'user_1' })
    getCurrentUserOrganizations.mockResolvedValue([
      { slug: office.officeSlug, role: 'volunteer' },
    ])

    await renderPage()

    expect(
      screen.getByRole('link', { name: 'Go to your dashboard' }),
    ).toHaveAttribute('href', '/volunteer')
  })

  // A signed-in visitor with no membership on this office has one click left,
  // and it lands on the done page — the page that makes the one POST.
  it('offers a signed-in non-member the one click that joins', async () => {
    auth.mockResolvedValue({ userId: 'user_1' })

    await renderPage()

    expect(screen.getByRole('link', { name: 'Sign up' })).toHaveAttribute(
      'href',
      '/join/eo-city-council/done',
    )
  })

  it('404s an office that is not open to sign-up', async () => {
    unAuthFetch.mockResolvedValue({ office: null })

    expect(await renderPage()).toBe('not-found')
  })

  it('404s when the lookup fails', async () => {
    unAuthFetch.mockRejectedValue(new Error('boom'))

    expect(await renderPage()).toBe('not-found')
  })
})
