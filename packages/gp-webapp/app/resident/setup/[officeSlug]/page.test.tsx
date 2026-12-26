import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { residentPath } from 'app/join/paths'
import ResidentSetupPage from './page'

const {
  auth,
  unAuthFetch,
  getCurrentUserResidentPanels,
  serverRequest,
  ExitSignal,
} = vi.hoisted(() => {
  class ExitSignal extends Error {}
  return {
    auth: vi.fn(),
    unAuthFetch: vi.fn(),
    getCurrentUserResidentPanels: vi.fn(),
    serverRequest: vi.fn(),
    ExitSignal,
  }
})

vi.mock('@clerk/nextjs/server', () => ({ auth }))
vi.mock('gpApi/unAuthFetch', () => ({ unAuthFetch }))
vi.mock('gpApi/server-request', () => ({ serverRequest }))
vi.mock('helpers/getCurrentUserResidentPanels', () => ({
  getCurrentUserResidentPanels,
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
// about its gates, its step and its exits, not that field.
vi.mock('@shared/AddressAutocomplete', () => ({
  default: ({ value }: { value?: string }) => (
    <input aria-label="Street address" value={value ?? ''} readOnly />
  ),
}))
// The match step makes its own request on mount. This suite is about which
// step the page starts on, so the step itself is a labelled stub here and its
// own test covers the question.
vi.mock('./ResidentMatchStep', () => ({
  default: ({ officeSlug }: { officeSlug: string }) => (
    <div data-testid="resident-match-step">{officeSlug}</div>
  ),
}))
// The phone step drives Clerk's phone resources on the client. This suite is
// about which step the page starts on, so the step is a labelled stub here.
vi.mock('./ResidentPhoneForm', () => ({
  default: () => <div data-testid="resident-phone-step" />,
}))

// The setup stepper scrolls the window back to the top on every step change,
// which is a design rule, not something jsdom implements.
window.scrollTo = vi.fn()

const SLUG = 'eo-city-council'

const office = {
  officeSlug: SLUG,
  officeName: 'City Council',
  officialName: 'Dana Okafor',
  officialAvatarUrl: null,
  place: 'Asheville',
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

const VERIFIED_PHONE = {
  number: '+15551234567',
  verifiedAt: new Date(),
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
  getCurrentUserResidentPanels.mockReset()
  serverRequest.mockReset()
  auth.mockResolvedValue({ userId: 'user_1' })
  unAuthFetch.mockResolvedValue({ office })
  getCurrentUserResidentPanels.mockResolvedValue([office])
  serverRequest.mockResolvedValue({
    ok: true,
    data: { profile: null, phone: null, consentAcceptedAt: null },
  })
})

describe('ResidentSetupPage', () => {
  // This page is the ONE place that decides whether a resident still owes a
  // step, which is why every join path can point at it unconditionally: the
  // landing page, the panel's POST and a resident returning to their link all
  // come here, and only somebody who owes no step reaches the match.
  it('starts a resident who has answered nothing at the phone step', async () => {
    await renderPage()

    expect(screen.getByTestId('resident-phone-step')).toBeVisible()
    expect(screen.queryByTestId('resident-address-form')).toBeNull()
    expect(screen.queryByTestId('resident-match-step')).toBeNull()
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

  it('404s a visitor with a seat on a different office only', async () => {
    getCurrentUserResidentPanels.mockResolvedValue([
      { ...office, officeSlug: 'eo-other-office' },
    ])

    expect(await renderPage()).toBe('not-found')
    expect(serverRequest).not.toHaveBeenCalled()
  })

  it('404s a signed-in visitor with no panel seat at all', async () => {
    getCurrentUserResidentPanels.mockResolvedValue([])

    expect(await renderPage()).toBe('not-found')
    expect(serverRequest).not.toHaveBeenCalled()
  })

  // Consent for this office is what the match step's question is unlocked by,
  // so a resident who has given it (and verified a phone, which everything
  // after the phone step is gated on) starts there. The match step itself reads
  // whether a question is left: an answered resident is `settled` and forwarded
  // on, which is why this page does not read `residentPersonId`.
  it('starts a resident who consented for this office at the match step', async () => {
    serverRequest.mockResolvedValue({
      ok: true,
      data: {
        profile: ANSWERS,
        phone: VERIFIED_PHONE,
        consentAcceptedAt: ANSWERS.consentAcceptedAt,
      },
    })

    expect(await renderPage()).toBeNull()
    expect(screen.getByTestId('resident-match-step')).toBeVisible()
    expect(screen.queryByTestId('resident-address-form')).toBeNull()
  })

  // Consent is per office, and the address is per person. A resident who
  // finished setup for office A and then joined office B has a profile but no
  // consent for B, so they still owe B's address-and-consent step: sending them
  // to B's match would mean B never got its own agreement. The address they
  // already gave comes back pre-filled, so the only new answer is the consent.
  it('sends a resident with an address but no consent for THIS office to the address step, filled in', async () => {
    serverRequest.mockResolvedValue({
      ok: true,
      data: {
        profile: {
          ...ANSWERS,
          consentVersion: null,
          consentAcceptedAt: null,
        },
        phone: VERIFIED_PHONE,
        consentAcceptedAt: null,
      },
    })

    expect(await renderPage()).toBeNull()
    expect(screen.getByTestId('resident-address-form')).toBeVisible()
    // The town from the lookup reaches the step's copy.
    expect(
      screen.getByText('We’ll use it to make sure you live in Asheville.'),
    ).toBeVisible()
    expect(screen.getByLabelText('Street address')).toHaveValue('12 Elm St')
    expect(screen.getByLabelText('City')).toHaveValue('Asheville')
    expect(screen.getByLabelText('ZIP')).toHaveValue('28801')
    expect(screen.getByTestId('resident-consent')).not.toBeChecked()
    expect(screen.queryByTestId('resident-match-step')).toBeNull()
  })

  // The join form usually takes consent, so a new resident owes only the
  // address: the step shows without a consent box.
  it('sends a resident who consented on the join form to the address step, with no consent box', async () => {
    serverRequest.mockResolvedValue({
      ok: true,
      data: {
        profile: null,
        phone: VERIFIED_PHONE,
        consentAcceptedAt: new Date(),
      },
    })

    expect(await renderPage()).toBeNull()
    expect(screen.getByTestId('resident-address-form')).toBeVisible()
    expect(screen.queryByTestId('resident-consent')).toBeNull()
  })

  // The phone is the first gate: nothing below it can be corroborated without
  // a number the resident does not simply type into gp-api. A verified number
  // is the only one that counts.
  it('sends a resident with a verified phone but no consent for THIS office to the address step', async () => {
    serverRequest.mockResolvedValue({
      ok: true,
      data: {
        profile: { ...ANSWERS, consentAcceptedAt: null },
        phone: VERIFIED_PHONE,
        consentAcceptedAt: null,
      },
    })

    expect(await renderPage()).toBeNull()
    expect(screen.getByTestId('resident-address-form')).toBeVisible()
    expect(screen.queryByTestId('resident-match-step')).toBeNull()
  })

  it('sends a resident with no consent and no verified phone to the phone step', async () => {
    serverRequest.mockResolvedValue({
      ok: true,
      data: {
        profile: { ...ANSWERS, consentAcceptedAt: null },
        phone: null,
        consentAcceptedAt: null,
      },
    })

    expect(await renderPage()).toBeNull()
    expect(screen.getByTestId('resident-phone-step')).toBeVisible()
    expect(screen.queryByTestId('resident-address-form')).toBeNull()
  })

  // Consent for one office is not a reason to skip the phone step: the number
  // is a fact about the resident's account, not about the office, so an
  // unverified one (here, a row with no stamp) still owes the step.
  it('sends a resident who consented here but has no verified phone to the phone step', async () => {
    serverRequest.mockResolvedValue({
      ok: true,
      data: {
        profile: ANSWERS,
        phone: { number: '+15551234567', verifiedAt: null },
        consentAcceptedAt: ANSWERS.consentAcceptedAt,
      },
    })

    expect(await renderPage()).toBeNull()
    expect(screen.getByTestId('resident-phone-step')).toBeVisible()
    expect(screen.queryByTestId('resident-match-step')).toBeNull()
  })

  // The inverse of the org switcher's rule, from the same helper: onboarding is
  // the setup page and the shell is where an org lives. A resident who finished
  // the match is forwarded by the match step, and the shell stays the only
  // place an org is.
  it('is never the shell: finishing the flow is the match step forwarding on', async () => {
    serverRequest.mockResolvedValue({
      ok: true,
      data: {
        profile: ANSWERS,
        phone: VERIFIED_PHONE,
        consentAcceptedAt: ANSWERS.consentAcceptedAt,
      },
    })

    const destination = await renderPage()

    expect(destination).toBeNull()
    expect(destination).not.toBe(residentPath(SLUG))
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
    expect(screen.queryByTestId('resident-phone-step')).toBeNull()
    expect(screen.queryByTestId('resident-address-form')).toBeNull()
    expect(screen.queryByTestId('resident-match-step')).toBeNull()
  })
})
