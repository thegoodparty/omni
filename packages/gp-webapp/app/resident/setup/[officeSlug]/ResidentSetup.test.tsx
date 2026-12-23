import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { RESIDENT_CONSENT_VERSION } from '../consentCopy'
import ResidentSetup from './ResidentSetup'

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
}))

// The phone step drives Clerk's phone resources; the flow under test is the
// step model, so the step is stubbed to its one callback.
vi.mock('./ResidentPhoneForm', () => ({
  default: ({ onVerified }: { onVerified: () => void }) => (
    <button
      type="button"
      data-testid="stub-phone-verified"
      onClick={onVerified}
    >
      stub phone
    </button>
  ),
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

beforeEach(() => {
  replace.mockReset()
  api.mock('PUT /v1/resident-join/profile', {
    status: 200,
    data: { profile: {} as never },
  })
  api.mock('POST /v1/resident-join/match', {
    status: 200,
    data: {
      outcome: 'verified',
      residentPersonId: null,
      confirmable: false,
      candidate: CANDIDATE,
      match: null,
    },
  })
})

const fillAddress = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByLabelText('Street address'), '12 Elm St')
  await user.type(screen.getByPlaceholderText('Asheville'), 'Asheville')
  await user.type(screen.getByPlaceholderText('28801'), '28801')
  await user.click(screen.getByRole('combobox'))
  await user.click(screen.getByRole('option', { name: 'NC' }))
}

const FRAME = {
  officialName: 'Dana Okafor',
  officeName: 'City Council',
  officialAvatarUrl: null,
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
  // consent, then "Is this you?", then the shell. This is the flow the resident
  // walks, so it is asserted as one walk rather than one step at a time.
  it('walks a resident from the phone through the address and the match to the shell', async () => {
    const user = userEvent.setup()
    const writes: unknown[] = []
    api.mock('PUT /v1/resident-join/profile', ({ body }) => {
      writes.push(body)
      return { status: 200, data: { profile: {} as never } }
    })
    renderSetup()

    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '1',
    )
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      'Step 1 of 3',
    )
    await user.click(screen.getByTestId('stub-phone-verified'))

    // The address is step two of the same page, not a new URL.
    await fillAddress(user)
    await user.click(screen.getByTestId('resident-consent'))
    await user.click(screen.getByTestId('resident-address-submit'))

    // The match is step three of the same page, not a new URL.
    expect(await screen.findByText('Jane Doe')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Is this you?' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '3',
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

    // The only answer the card offers: confirming is off until a second
    // channel can corroborate what the resident typed, and a walk that clicked
    // a button the API never enables would be covering a path nobody takes.
    await user.click(screen.getByTestId('resident-match-reject'))

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/resident/eo-city-council'),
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
      'aria-valuenow',
      '3',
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
      'Step 2 of 3',
    )
  })
})
