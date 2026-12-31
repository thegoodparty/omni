import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen } from '@testing-library/react'
import type { ResidentProfile } from '@goodparty_org/contracts'
import type { ResidentFrameOffice } from 'app/join/ResidentFrame'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import ResidentAddressForm from './ResidentAddressForm'
import { RESIDENT_CONSENT_VERSION } from '../consentCopy'

const { onSaved } = vi.hoisted(() => ({ onSaved: vi.fn() }))

// AddressAutocomplete pulls the Google Places widget in; the widget itself is
// not what this test is about, so the input is stubbed with a plain one and the
// form is driven the way a resident typing their own address drives it.
vi.mock('@shared/AddressAutocomplete', () => ({
  default: ({
    value,
    onChange,
    onSelect,
    placeholder,
  }: {
    value?: string
    onChange?: (value: string) => void
    onSelect?: (place: never) => void
    placeholder?: string
  }) => (
    <>
      <input
        aria-label="Street address"
        placeholder={placeholder}
        value={value ?? ''}
        onChange={(e) => onChange?.(e.target.value)}
      />
      <button
        type="button"
        data-testid="pick-place"
        onClick={() =>
          onSelect?.({
            formatted_address: '12 Elm St, Asheville, NC 28801, USA',
            place_id: 'place-1',
            address_components: [
              { types: ['street_number'], long_name: '12', short_name: '12' },
              { types: ['route'], long_name: 'Elm St', short_name: 'Elm St' },
              { types: ['subpremise'], long_name: 'Apt 3', short_name: '3' },
              {
                types: ['neighborhood'],
                long_name: 'Downtown',
                short_name: 'Downtown',
              },
              { types: ['locality'], long_name: 'Asheville', short_name: 'A' },
              {
                types: ['administrative_area_level_1'],
                long_name: 'North Carolina',
                short_name: 'NC',
              },
              {
                types: ['postal_code'],
                long_name: '28801',
                short_name: '28801',
              },
            ],
          } as never)
        }
      >
        pick
      </button>
    </>
  ),
}))

const fillAddress = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByLabelText('Street address'), '12 Elm St')
  await user.type(screen.getByLabelText('City'), 'Asheville')
  await user.type(screen.getByLabelText('ZIP'), '28801')
  await user.click(screen.getByRole('combobox'))
  await user.click(screen.getByRole('option', { name: 'NC' }))
}

beforeEach(() => {
  onSaved.mockReset()
  api.mock('PUT /v1/resident-join/profile', {
    status: 200,
    data: {
      profile: {
        addressLine1: '12 Elm St',
        addressLine2: null,
        city: 'Asheville',
        state: 'NC',
        zip: '28801',
        googlePlaceId: null,
        consentVersion: RESIDENT_CONSENT_VERSION,
        consentAcceptedAt: new Date(),
      } satisfies ResidentProfile,
    },
  })
})

const OFFICE = {
  officialName: 'Dana Okafor',
  officeName: 'City Council',
  officialAvatarUrl: null,
  place: 'Asheville',
}

const renderForm = (
  initialAddress: ResidentProfile | null = null,
  needsConsent = true,
  office: ResidentFrameOffice = OFFICE,
) =>
  render(
    <ResidentAddressForm
      officeSlug="eo-city-council"
      office={office}
      step={3}
      officialName="Dana Okafor"
      needsConsent={needsConsent}
      initialAddress={initialAddress}
      onSaved={onSaved}
    />,
  )

describe('ResidentAddressForm', () => {
  it('asks where the resident lives, naming the town, as step 3 of 4', () => {
    renderForm()

    expect(
      screen.getByRole('heading', { name: 'Where do you live?' }),
    ).toBeVisible()
    expect(
      screen.getByText('We’ll use it to make sure you live in Asheville.'),
    ).toBeVisible()
    expect(screen.getByLabelText('Apt or unit (optional)')).toBeVisible()
    expect(
      screen.getByRole('progressbar', { name: 'Progress' }),
    ).toHaveAttribute('aria-valuetext', 'Step 3 of 4')
    expect(screen.getByTestId('resident-bottom-bar')).toContainElement(
      screen.getByTestId('resident-address-submit'),
    )
  })

  it('writes the address and the consent version, then advances to the match step', async () => {
    const user = userEvent.setup()
    const writes: unknown[] = []
    api.mock('PUT /v1/resident-join/profile', ({ body }) => {
      writes.push(body)
      return { status: 200, data: { profile: {} as never } }
    })
    renderForm()

    await fillAddress(user)
    await user.click(screen.getByTestId('resident-consent'))
    await user.click(screen.getByTestId('resident-address-submit'))

    expect(writes).toEqual([
      {
        officeSlug: 'eo-city-council',
        addressLine1: '12 Elm St',
        addressLine2: null,
        city: 'Asheville',
        state: 'NC',
        zip: '28801',
        googlePlaceId: null,
        consentVersion: RESIDENT_CONSENT_VERSION,
      },
    ])
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  // The join form took consent already, so the step asks only for the address
  // and sends no version: the server keeps the consent the join stamped.
  it('asks only for the address when consent was given on the join form', async () => {
    const user = userEvent.setup()
    const writes: unknown[] = []
    api.mock('PUT /v1/resident-join/profile', ({ body }) => {
      writes.push(body)
      return { status: 200, data: { profile: {} as never } }
    })
    renderForm(null, false)

    expect(screen.queryByTestId('resident-consent')).toBeNull()
    await fillAddress(user)
    await user.click(screen.getByTestId('resident-address-submit'))

    expect(writes).toEqual([
      {
        officeSlug: 'eo-city-council',
        addressLine1: '12 Elm St',
        addressLine2: null,
        city: 'Asheville',
        state: 'NC',
        zip: '28801',
        googlePlaceId: null,
      },
    ])
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('keeps the submit disabled until the address is complete', async () => {
    const user = userEvent.setup()
    renderForm()

    expect(screen.getByTestId('resident-address-submit')).toBeDisabled()

    await fillAddress(user)
    expect(screen.getByTestId('resident-address-submit')).toBeEnabled()
  })

  it('asks for the consent box on submit and saves nothing without it', async () => {
    const user = userEvent.setup()
    const writes: unknown[] = []
    api.mock('PUT /v1/resident-join/profile', ({ body }) => {
      writes.push(body)
      return { status: 200, data: { profile: {} as never } }
    })
    renderForm()

    await fillAddress(user)
    await user.click(screen.getByTestId('resident-address-submit'))

    expect(screen.getByText('Check the box to join.')).toBeVisible()
    expect(writes).toEqual([])
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('says so and stays put when the save fails', async () => {
    api.mock('PUT /v1/resident-join/profile', { status: 500, data: {} })
    const user = userEvent.setup()
    renderForm()

    await fillAddress(user)
    await user.click(screen.getByTestId('resident-consent'))
    await user.click(screen.getByTestId('resident-address-submit'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t save your address. Try again.',
    )
    expect(onSaved).not.toHaveBeenCalled()
  })

  // The address is how the office knows where a resident lives, so there is
  // no way past it without one.
  it('offers no way to skip the address', () => {
    renderForm()

    expect(screen.queryByRole('link', { name: 'Skip for now' })).toBeNull()
  })

  it('refuses a P.O. box before saving anything', async () => {
    const user = userEvent.setup()
    const writes: unknown[] = []
    api.mock('PUT /v1/resident-join/profile', ({ body }) => {
      writes.push(body)
      return { status: 200, data: { profile: {} as never } }
    })
    renderForm()

    await user.type(screen.getByLabelText('Street address'), 'PO Box 12')
    await user.type(screen.getByLabelText('City'), 'Asheville')
    await user.type(screen.getByLabelText('ZIP'), '28801')
    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByRole('option', { name: 'NC' }))
    await user.click(screen.getByTestId('resident-consent'))
    await user.click(screen.getByTestId('resident-address-submit'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter the street address where you live, not a P.O. box.',
    )
    expect(writes).toEqual([])
  })

  // gp-api answers an address it can tell is outside the office with its own
  // error code; the fields stay so a mistyped address can be fixed.
  it('says under the ZIP that the address is outside the town', async () => {
    api.mock('PUT /v1/resident-join/profile', {
      status: 400,
      data: {
        message: 'This address is outside the office',
        errorCode: 'RESIDENT_ADDRESS_OUTSIDE_AREA',
      } as never,
    })
    const user = userEvent.setup()
    renderForm()

    await fillAddress(user)
    await user.click(screen.getByTestId('resident-consent'))
    await user.click(screen.getByTestId('resident-address-submit'))

    expect(
      await screen.findByTestId('resident-address-outside'),
    ).toHaveTextContent(
      'Dana Okafor’s updates are for Asheville residents. Check your ZIP code.',
    )
    expect(screen.getByLabelText('ZIP')).toHaveAttribute(
      'aria-describedby',
      'resident-address-outside',
    )
    expect(screen.getByLabelText('Street address')).toHaveValue('12 Elm St')
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('falls back to plain words when the office names no town', async () => {
    api.mock('PUT /v1/resident-join/profile', {
      status: 400,
      data: {
        message: 'This address is outside the office',
        errorCode: 'RESIDENT_ADDRESS_OUTSIDE_AREA',
      } as never,
    })
    const user = userEvent.setup()
    renderForm(null, false, { ...OFFICE, place: null })

    expect(
      screen.getByText('We’ll use it to make sure you live in the area.'),
    ).toBeVisible()
    await fillAddress(user)
    await user.click(screen.getByTestId('resident-address-submit'))

    expect(
      await screen.findByTestId('resident-address-outside'),
    ).toHaveTextContent(
      'Dana Okafor’s updates are for people who live in the area. Check your ZIP code.',
    )
  })

  // A resident who joined a second office already gave their address to the
  // first one, so the form opens filled in and only the consent is new. The
  // write still carries the address, which is what makes the row the same one
  // they already had.
  it('opens pre-filled for a resident who already gave an address, with consent unchecked', async () => {
    const user = userEvent.setup()
    const writes: unknown[] = []
    api.mock('PUT /v1/resident-join/profile', ({ body }) => {
      writes.push(body)
      return { status: 200, data: { profile: {} as never } }
    })
    renderForm({
      addressLine1: '12 Elm St',
      addressLine2: null,
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      googlePlaceId: null,
      consentVersion: null,
      consentAcceptedAt: null,
    })

    expect(screen.getByLabelText('Street address')).toHaveValue('12 Elm St')
    expect(screen.getByLabelText('City')).toHaveValue('Asheville')
    expect(screen.getByTestId('resident-consent')).not.toBeChecked()

    await user.click(screen.getByTestId('resident-consent'))
    await user.click(screen.getByTestId('resident-address-submit'))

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
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})

// A picked Google Places suggestion fills the components the step stores,
// which is the one path a resident takes when they do not type the address in.
describe('ResidentAddressForm, from a Places suggestion', () => {
  it('fills every component, keeps the unit, and records the place id', async () => {
    const user = userEvent.setup()
    const writes: unknown[] = []
    api.mock('PUT /v1/resident-join/profile', ({ body }) => {
      writes.push(body)
      return { status: 200, data: { profile: {} as never } }
    })
    renderForm()

    await user.click(screen.getByTestId('pick-place'))
    await user.click(screen.getByTestId('resident-consent'))
    await user.click(screen.getByTestId('resident-address-submit'))

    expect(writes).toEqual([
      expect.objectContaining({
        addressLine1: '12 Elm St',
        // The unit comes from the suggestion, not from a field the resident
        // had to fill in again.
        addressLine2: 'Apt 3',
        // The locality wins over the neighborhood, which Places also returns.
        city: 'Asheville',
        state: 'NC',
        zip: '28801',
        googlePlaceId: 'place-1',
      }),
    ])
  })

  it('locks the city and ZIP after a pick, and opens them with the state to fix', async () => {
    const user = userEvent.setup()
    renderForm()

    expect(screen.getByRole('combobox')).toBeVisible()
    await user.click(screen.getByTestId('pick-place'))

    expect(screen.getByLabelText('City')).toBeDisabled()
    expect(screen.getByLabelText('City')).toHaveValue('Asheville')
    expect(screen.getByLabelText('ZIP')).toBeDisabled()
    expect(screen.getByLabelText('ZIP')).toHaveValue('28801')
    expect(screen.queryByRole('combobox')).toBeNull()

    await user.click(screen.getByTestId('resident-address-unlock'))

    expect(screen.getByLabelText('City')).toBeEnabled()
    expect(screen.getByLabelText('ZIP')).toBeEnabled()
    expect(screen.getByRole('combobox')).toBeVisible()
    expect(screen.queryByTestId('resident-address-unlock')).toBeNull()
  })

  it('opens the city and ZIP again when the street is retyped after a pick', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.click(screen.getByTestId('pick-place'))
    expect(screen.getByLabelText('ZIP')).toBeDisabled()

    await user.type(screen.getByLabelText('Street address'), 'x')

    expect(screen.getByLabelText('City')).toBeEnabled()
    expect(screen.getByLabelText('ZIP')).toBeEnabled()
  })
})
