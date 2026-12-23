import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import ResidentPage from './page'

const {
  auth,
  unAuthFetch,
  getCurrentUserOrganizations,
  getCurrentUserResidentPanels,
  ExitSignal,
} = vi.hoisted(() => {
  class ExitSignal extends Error {}
  return {
    auth: vi.fn(),
    unAuthFetch: vi.fn(),
    getCurrentUserOrganizations: vi.fn(),
    getCurrentUserResidentPanels: vi.fn(),
    ExitSignal,
  }
})

vi.mock('@clerk/nextjs/server', () => ({ auth }))
vi.mock('gpApi/unAuthFetch', () => ({ unAuthFetch }))
vi.mock('helpers/getCurrentUserOrganizations', () => ({
  getCurrentUserOrganizations,
}))
vi.mock('helpers/getCurrentUserResidentPanels', () => ({
  getCurrentUserResidentPanels,
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new ExitSignal(url)
  },
}))
vi.mock('./SignOutLink', () => ({ default: () => <button>Sign out</button> }))
vi.mock('@shared/organization-picker', () => ({
  ResidentOrgSwitcher: () => null,
}))

const SLUG = 'eo-city-council'

const renderPage = async (): Promise<string | null> => {
  try {
    render(
      await ResidentPage({
        params: Promise.resolve({ officeSlug: SLUG }),
      } as never),
    )
    return null
  } catch (e) {
    if (e instanceof ExitSignal) return e.message
    throw e
  }
}

beforeEach(() => {
  auth.mockReset()
  unAuthFetch.mockReset()
  getCurrentUserOrganizations.mockReset()
  getCurrentUserResidentPanels.mockReset()
  auth.mockResolvedValue({ userId: 'user_1' })
  unAuthFetch.mockResolvedValue({
    office: {
      officeSlug: SLUG,
      officeName: 'City Council',
      officialName: 'Dana Okafor',
      officialAvatarUrl: null,
    },
  })
  getCurrentUserOrganizations.mockResolvedValue([])
  getCurrentUserResidentPanels.mockResolvedValue([
    {
      officeSlug: SLUG,
      officeName: 'City Council',
      officialName: 'Dana Okafor',
      officialAvatarUrl: null,
    },
  ])
})

// The shell is under /resident, which is not a public prefix: the middleware
// sends a visitor with no session to sign in before this page runs. The page
// checks again anyway, since a server component cannot rely on the matcher
// having seen its path, and a redirect here is what keeps an unauthenticated
// reader off a resident's page even if that ever changes.
describe('ResidentPage', () => {
  it('bounces a visitor with no session to sign in, and back here', async () => {
    auth.mockResolvedValue({ userId: null })

    expect(await renderPage()).toBe(
      `/login?redirect_url=${encodeURIComponent('/resident/eo-city-council')}`,
    )
    expect(getCurrentUserOrganizations).not.toHaveBeenCalled()
  })

  it('sends a non-resident back to the landing page', async () => {
    getCurrentUserResidentPanels.mockResolvedValue([])

    expect(await renderPage()).toBe('/join/eo-city-council')
  })

  // The shell renders for a resident who also holds a real org, giving the
  // switcher the real orgs (and not the panel) so they can reach their own
  // dashboard from it.
  it('renders the shell for a resident who also holds an organization', async () => {
    getCurrentUserOrganizations.mockResolvedValue([
      { slug: 'campaign-1', role: 'owner' },
    ])

    expect(await renderPage()).toBeNull()
    expect(getCurrentUserOrganizations).toHaveBeenCalled()
  })
})
