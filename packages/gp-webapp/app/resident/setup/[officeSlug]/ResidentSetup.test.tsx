import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { RESIDENT_CONSENT_VERSION } from '../consentCopy'
import ResidentSetup from './ResidentSetup'

const { trackEvent } = vi.hoisted(() => ({ trackEvent: vi.fn() }))

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent,
}))

vi.mock('@clerk/nextjs', () => ({
  useUser: () => ({
    user: {
      fullName: 'Jane Doe',
      firstName: 'Jane',
      primaryEmailAddress: { emailAddress: 'jane@example.com' },
      primaryPhoneNumber: { phoneNumber: '+15555550100' },
    },
  }),
}))

// The phone step drives Clerk's phone resources; the flow under test is the
// step model, so the step is stubbed to the props the page hands it and its
// one callback.
vi.mock('./ResidentPhoneForm', () => ({
  default: ({
    step,
    needsConsent,
    onVerified,
  }: {
    step: number
    needsConsent: boolean
    onVerified: (consentGiven: boolean) => void
  }) => (
    <div>
      <p data-testid="stub-phone-props">
        step {step}, consent {needsConsent ? 'owed' : 'given'}
      </p>
      <button
        type="button"
        data-testid="stub-phone-verified"
        onClick={() => onVerified(false)}
      >
        stub phone
      </button>
      <button
        type="button"
        data-testid="stub-phone-verified-with-consent"
        onClick={() => onVerified(true)}
      >
        stub phone with consent
      </button>
    </div>
  ),
}))

// The thank-you screen pours confetti through matter-js, which jsdom cannot
// draw; under reduced motion it pours none.
vi.mock('app/serve/onboarding/warmWelcome/Reveal', () => ({
  prefersReducedMotion: () => true,
}))

// The stepper scrolls the window back to the top on every step change, which
// is a design rule, not something jsdom implements.
window.scrollTo = vi.fn()

// AddressAutocomplete pulls the Google Places widget in; the flow under test is
// the step model, so the field is a plain input a resident can type into.
vi.mock('@shared/AddressAutocomplete', () => ({
  default: ({
    value,
    onChange,
  }: {
    value?: string
    onChange?: (value: string) => void
  }) => (
    <input
      aria-label="Street address"
      value={value ?? ''}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
}))

const CANDIDATE = {
  firstName: 'Jane',
  lastName: 'Doe',
  age: null,
  addressLine: null,
}

const SAVED = {
  addressLine1: '12 Elm St',
  addressLine2: null,
  city: 'Asheville',
  state: 'NC',
  zip: '28801',
  googlePlaceId: null,
  consentVersion: RESIDENT_CONSENT_VERSION,
  consentAcceptedAt: new Date(),
}

beforeEach(() => {
  trackEvent.mockReset()
  api.mock('PUT /v1/resident-join/profile', {
    status: 200,
    data: { profile: SAVED },
  })
  api.mock('POST /v1/resident-join/match', {
    status: 200,
    data: {
      outcome: 'verified',
      residentPersonId: null,
      confirmable: true,
      candidate: CANDIDATE,
      match: null,
    },
  })
})

const fillAddress = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByLabelText('Street address'), '12 Elm St')
  await user.type(screen.getByLabelText('City'), 'Asheville')
  await user.type(screen.getByLabelText('ZIP'), '28801')
  await user.click(screen.getByRole('combobox'))
  await user.click(screen.getByRole('option', { name: 'NC' }))
}

const FRAME = {
  officialName: 'Dana Okafor',
  officeName: 'City Council',
  officialAvatarUrl: null,
  place: 'Asheville',
}

const renderSetup = (initialStep: 1 | 2 | 3 = 1) =>
  render(
    <ResidentSetup
      officeSlug="eo-city-council"
      officeName="City Council"
      office={FRAME}
      initialAddress={null}
      needsConsent
      initialStep={initialStep}
    />,
  )

describe('ResidentSetup', () => {
  // The whole onboarding, in one page and one stepper: phone, address and
  // consent, then "Is this you?", then the thank-you screen. This is the flow
  // the resident walks, so it is asserted as one walk rather than one step at
  // a time.
  it('walks a resident from the phone through the address and the match to the thank-you screen', async () => {
    const user = userEvent.setup()
    const writes: unknown[] = []
    api.mock('PUT /v1/resident-join/profile', ({ body }) => {
      writes.push(body)
      return { status: 200, data: { profile: SAVED } }
    })
    renderSetup()

    // The join page's email code was step 1, so the phone is step 2 of 4.
    expect(screen.getByTestId('stub-phone-props')).toHaveTextContent(
      'step 2, consent owed',
    )
    await user.click(screen.getByTestId('stub-phone-verified'))

    // The address is the next step of the same page, not a new URL.
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      'Step 3 of 4',
    )
    await fillAddress(user)
    await user.click(screen.getByTestId('resident-consent'))
    await user.click(screen.getByTestId('resident-address-submit'))

    // The match is the last step of the same page, not a new URL.
    expect(await screen.findByText('Jane Doe')).toBeInTheDocument()
    expect(screen.getByText('12 Elm St, Asheville 28801')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Is this you?' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      'Step 4 of 4',
    )
    expect(writes).toEqual([
      expect.objectContaining({
        officeSlug: 'eo-city-council',
        addressLine1: '12 Elm St',
        city: 'Asheville',
        state: 'NC',
        zip: '28801',
        consentVersion: RESIDENT_CONSENT_VERSION,
      }),
    ])

    api.mock('POST /v1/resident-join/match', {
      status: 200,
      data: {
        outcome: 'settled',
        residentPersonId: '0a0a0a0a-0000-4000-8000-00000000000a',
        confirmable: false,
        candidate: null,
        match: null,
      },
    })
    await user.click(screen.getByTestId('resident-match-confirm'))

    // The thank-you screen asks nothing, so the step bar and header are gone.
    expect(
      await screen.findByRole('heading', { name: 'Thanks for joining, Jane' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByTestId('resident-official')).toBeNull()

    const viewed = trackEvent.mock.calls
      .filter(([name]) => name === 'Civic Panel - Sign-up Step Viewed')
      .map(([, props]) => props.step)
    expect(viewed).toEqual(['phone', 'address', 'match', 'done'])
    const completed = trackEvent.mock.calls
      .filter(([name]) => name === 'Civic Panel - Sign-up Step Completed')
      .map(([, props]) => props)
    expect(completed).toEqual([
      { step: 'phone', officeSlug: 'eo-city-council' },
      { step: 'address', officeSlug: 'eo-city-council' },
      {
        step: 'match',
        officeSlug: 'eo-city-council',
        matchAnswer: 'confirm',
      },
    ])
  })

  it('copies a share link that marks the sign-up as shared', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    api.mock('POST /v1/resident-join/match', {
      status: 200,
      data: {
        outcome: 'settled',
        residentPersonId: '0a0a0a0a-0000-4000-8000-00000000000a',
        confirmable: false,
        candidate: null,
        match: null,
      },
    })
    renderSetup(3)

    await user.click(await screen.findByTestId('resident-done-share'))

    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/join/eo-city-council?src=share`,
    )
    expect(
      await screen.findByText('Link copied. Paste it anywhere to share.'),
    ).toBeInTheDocument()
    expect(trackEvent).toHaveBeenCalledWith(
      'Civic Panel - Sign-up Link Shared',
      { officeSlug: 'eo-city-council', method: 'copy' },
    )
  })

  // Consent is per office. A resident of two offices who has agreed to the
  // first arrives with their address pre-filled and still owes the second
  // office's consent, which is what the address step is: the form, with the
  // address already in it.
  it('starts a second office at the address step, with the address pre-filled', () => {
    render(
      <ResidentSetup
        officeSlug="eo-city-council"
        officeName="City Council"
        office={FRAME}
        initialAddress={{
          addressLine1: '12 Elm St',
          addressLine2: null,
          city: 'Asheville',
          state: 'NC',
          zip: '28801',
          googlePlaceId: null,
          consentVersion: null,
          consentAcceptedAt: null,
        }}
        needsConsent
        initialStep={2}
      />,
    )

    expect(screen.getByLabelText('Street address')).toHaveValue('12 Elm St')
    expect(screen.getByTestId('resident-consent')).not.toBeChecked()
    expect(screen.queryByText('Jane Doe')).toBeNull()
  })

  // A resident who consented for this office already starts at the match,
  // which is the question that consent unlocks.
  it('starts a resident who already consented here at the match step', async () => {
    renderSetup(3)

    expect(await screen.findByText('Jane Doe')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      'Step 4 of 4',
    )
    expect(screen.queryByTestId('resident-address-form')).toBeNull()
  })

  // The phone comes first, before the address and before anything is compared:
  // it is the second channel a match can be corroborated against.
  it('starts a resident with no verified phone at the phone step, and verifying advances to the address', async () => {
    const user = userEvent.setup()
    renderSetup()

    expect(screen.getByTestId('stub-phone-verified')).toBeInTheDocument()
    expect(screen.queryByTestId('resident-address-form')).toBeNull()

    await user.click(screen.getByTestId('stub-phone-verified'))

    expect(await screen.findByTestId('resident-address-form')).toBeVisible()
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      'Step 3 of 4',
    )
    expect(screen.getByTestId('resident-consent')).toBeInTheDocument()
  })

  // Consent given on the phone step is not asked for again on the address.
  it('skips the address step’s consent box once the phone step took consent', async () => {
    const user = userEvent.setup()
    renderSetup()

    await user.click(screen.getByTestId('stub-phone-verified-with-consent'))

    expect(await screen.findByTestId('resident-address-form')).toBeVisible()
    expect(screen.queryByTestId('resident-consent')).toBeNull()
  })

  it('goes back from the match to the address', async () => {
    const user = userEvent.setup()
    renderSetup(3)
    await screen.findByText('Jane Doe')

    await user.click(screen.getByTestId('resident-back'))

    expect(await screen.findByTestId('resident-address-form')).toBeVisible()
  })
})
