import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { residentPath, residentSetupPath } from 'app/join/paths'
import ResidentSetupPage from './page'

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
// AddressAutocomplete pulls the Google Places widget in; the page under test is
// about its gates and its exits, not that field.
vi.mock('@shared/AddressAutocomplete', () => ({
  default: ({ value }: { value?: string }) => (
    <input aria-label="Street address" value={value ?? ''} readOnly />
  ),
}))

const SLUG = 'eo-city-council'

const office = {
  officeSlug: SLUG,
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

// The page renders a step or it exits; either way the test sees one or the
// other, never both.
const renderPage = async (): Promise<string | null> => {
  try {
    render(
      await ResidentSetupPage({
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
  serverRequest.mockReset()
  auth.mockResolvedValue({ userId: 'user_1' })
  unAuthFetch.mockResolvedValue({ office })
  getCurrentUserOrganizations.mockResolvedValue([
    { slug: SLUG, role: 'resident' },
  ])
  serverRequest.mockResolvedValue({ ok: true, data: { profile: null } })
})

describe('ResidentSetupPage', () => {
  // This page is the ONE place that decides whether a resident still owes a
  // step, which is why every join path can point at it unconditionally: the
  // landing page, the panel's POST and a resident returning to their link all
  // come here, and only somebody with no saved profile sees the form.
  it('renders the step for a resident who has not answered yet', async () => {
    await renderPage()

    expect(
      screen.getByRole('heading', { name: 'Where do you live?' }),
    ).toBeVisible()
    expect(screen.getByTestId('resident-address-form')).toBeVisible()
  })

  // The page is under /resident, which the middleware authenticates. It still
  // checks for itself, because a server component can be rendered by a path the
  // matcher did not see and a redirect is cheaper than a failed write.
  it('bounces a visitor with no session to sign in, and back here', async () => {
    auth.mockResolvedValue({ userId: null })

    expect(await renderPage()).toBe(
      `/login?redirect_url=${encodeURIComponent('/resident/setup/eo-city-council')}`,
    )
    expect(serverRequest).not.toHaveBeenCalled()
  })

  it('404s an office that is not open to sign-up', async () => {
    unAuthFetch.mockResolvedValue({ office: null })

    expect(await renderPage()).toBe('not-found')
  })

  it('404s when the office lookup itself fails', async () => {
    unAuthFetch.mockRejectedValue(new Error('boom'))

    expect(await renderPage()).toBe('not-found')
  })

  it.each([['campaignAdmin'], ['volunteer'], ['owner']])(
    '404s a %s member of the office, who has no onboarding here',
    async (role) => {
      getCurrentUserOrganizations.mockResolvedValue([{ slug: SLUG, role }])

      expect(await renderPage()).toBe('not-found')
      expect(serverRequest).not.toHaveBeenCalled()
    },
  )

  it('404s a signed-in visitor with no membership at all', async () => {
    getCurrentUserOrganizations.mockResolvedValue([])

    expect(await renderPage()).toBe('not-found')
    expect(serverRequest).not.toHaveBeenCalled()
  })

  it('forwards a resident who already consented for this office to their shell', async () => {
    serverRequest.mockResolvedValue({ ok: true, data: { profile: ANSWERS } })

    expect(await renderPage()).toBe('/resident/eo-city-council')
  })

  // Consent is per office, and the address is per person. A resident who
  // finished setup for office A and then joined office B has a profile but no
  // consent for B, so they still owe B's step: sending them to B's shell would
  // mean B never got its own agreement. The address they already gave comes
  // back pre-filled, so the only new answer is the consent.
  it('sends a resident with an address but no consent for THIS office to the step, with the address filled in', async () => {
    serverRequest.mockResolvedValue({
      ok: true,
      data: {
        profile: {
          ...ANSWERS,
          consentVersion: null,
          consentAcceptedAt: null,
        },
      },
    })

    expect(await renderPage()).toBeNull()
    expect(screen.getByTestId('resident-address-form')).toBeVisible()
    expect(screen.getByLabelText('Street address')).toHaveValue('12 Elm St')
    expect(screen.getByPlaceholderText('Asheville')).toHaveValue('Asheville')
    expect(screen.getByPlaceholderText('28801')).toHaveValue('28801')
    expect(screen.getByTestId('resident-consent')).not.toBeChecked()
  })

  // The inverse of the org switcher's rule, from the same helper: onboarding is
  // one page under the setup path and the shell is where an org lives. A
  // resident who finished is sent to the shell, never back through the step.
  it('never renders the step twice for the same resident and office', async () => {
    serverRequest.mockResolvedValue({ ok: true, data: { profile: ANSWERS } })

    const destination = await renderPage()

    expect(destination).toBe(residentPath(SLUG))
    expect(destination).not.toBe(residentSetupPath(SLUG))
  })

  // The write is an upsert, so showing the empty form at somebody who already
  // answered would replace their address and re-stamp their consent. A read
  // that FAILED is not the same as one that returned nothing, so it shows an
  // error and no form at all.
  it('shows an error instead of the form when the profile read fails', async () => {
    serverRequest.mockResolvedValue({ ok: false, data: undefined, status: 500 })

    await renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent(
      'We couldn\u2019t load what you saved. Refresh the page to try again.',
    )
    expect(screen.queryByTestId('resident-address-form')).toBeNull()
  })
})
