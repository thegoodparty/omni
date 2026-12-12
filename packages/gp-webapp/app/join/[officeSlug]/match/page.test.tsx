import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import ResidentMatchPage from './page'

const {
  auth,
  unAuthFetch,
  getCurrentUserOrganizations,
  serverRequest,
  ExitSignal,
} = vi.hoisted(() => {
  class ExitSignal extends Error {}
  return {
    auth: vi.fn(),
    unAuthFetch: vi.fn(),
    getCurrentUserOrganizations: vi.fn(),
    serverRequest: vi.fn(),
    ExitSignal,
  }
})

vi.mock('@clerk/nextjs/server', () => ({ auth }))
vi.mock('gpApi/unAuthFetch', () => ({ unAuthFetch }))
vi.mock('gpApi/server-request', () => ({ serverRequest }))
vi.mock('helpers/getCurrentUserOrganizations', () => ({
  getCurrentUserOrganizations,
}))
// `redirect()` and `notFound()` both throw in real Next.js to halt rendering.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  redirect: (url: string) => {
    throw new ExitSignal(url)
  },
  notFound: () => {
    throw new ExitSignal('not-found')
  },
}))

const office = {
  officeSlug: 'eo-city-council',
  officeName: 'City Council',
  officialName: 'Dana Okafor',
}

const ANSWERS = {
  addressLine1: '12 Elm St',
  addressLine2: null,
  city: 'Asheville',
  state: 'NC',
  zip: '28801',
  googlePlaceId: null,
  consentVersion: 'placeholder-v1',
  consentAcceptedAt: new Date(),
}

const renderPage = async () => {
  try {
    render(
      await ResidentMatchPage({
        params: Promise.resolve({ officeSlug: 'eo-city-council' }),
      } as never),
    )
    return 'rendered'
  } catch (err) {
    if (err instanceof ExitSignal) return err.message
    throw err
  }
}

beforeEach(() => {
  auth.mockResolvedValue({ userId: 'user_123' })
  unAuthFetch.mockResolvedValue({ office })
  getCurrentUserOrganizations.mockResolvedValue([
    { slug: 'eo-city-council', role: 'resident' },
  ])
  serverRequest.mockResolvedValue({ ok: true, data: { profile: ANSWERS } })
})

describe('ResidentMatchPage', () => {
  it('renders the question for a resident who answered the address', async () => {
    expect(await renderPage()).toBe('rendered')
    expect(
      screen.getByRole('heading', { name: 'Is this you?' }),
    ).toBeInTheDocument()
  })

  it('sends a signed-out visitor to the sign-up start', async () => {
    auth.mockResolvedValue({ userId: null })

    expect(await renderPage()).toBe('/join/eo-city-council/start')
  })

  it('404s an office that is not open to sign-up', async () => {
    unAuthFetch.mockResolvedValue({ office: null })

    expect(await renderPage()).toBe('not-found')
  })

  it.each([[[]], [[{ slug: 'eo-city-council', role: 'volunteer' }]]])(
    'sends a viewer with no resident row back to the sign-up',
    async (organizations) => {
      getCurrentUserOrganizations.mockResolvedValue(organizations)

      expect(await renderPage()).toBe('/join/eo-city-council/start')
    },
  )

  // The address is what the match reads, so a resident who has not answered it
  // has nothing to match against. The address page forwards anyone who has,
  // so sending them there is safe in both directions.
  it('sends a resident who has not answered the address back to it', async () => {
    serverRequest.mockResolvedValue({ ok: true, data: { profile: null } })

    expect(await renderPage()).toBe('/join/eo-city-council/address')
  })

  it('sends a resident back to the address step when the read fails', async () => {
    serverRequest.mockResolvedValue({ ok: false, data: {} })

    expect(await renderPage()).toBe('/join/eo-city-council/address')
  })
})
