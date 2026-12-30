'use client'

import { type FormEvent, useState } from 'react'
import Link from 'next/link'
import { FetchError } from 'ofetch'
import {
  isPoBoxLine,
  RESIDENT_ADDRESS_OUTSIDE_AREA_ERROR_CODE,
  type ResidentProfile,
} from '@goodparty_org/contracts'
import {
  Alert,
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@styleguide'
import { clientRequest } from 'gpApi/typed-request'
import { extractApiErrorInfo } from 'helpers/extractApiErrorInfo'
import { flatStates, isStateAbbreviation } from 'helpers/statesHelper'
import AddressAutocomplete from '@shared/AddressAutocomplete'
import { extractPostalAddress } from 'app/dashboard/profile/texting-compliance/util/mapFormData.util'
import { RESIDENT_CONSENT_VERSION } from '../consentCopy'
import ResidentConsentLabel from '../ResidentConsentLabel'
import { joinPath } from 'app/join/paths'

const PO_BOX_ERROR = 'Enter the street address where you live, not a P.O. box.'

type AddressFields = {
  addressLine1: string
  addressLine2: string
  city: string
  state: string
  zip: string
}

const Field = ({
  id,
  label,
  children,
}: {
  id: string
  label: string
  children: React.ReactNode
}) => (
  <div className="flex w-full flex-col gap-1.5">
    <Label htmlFor={id}>{label}</Label>
    {children}
  </div>
)

// The address and consent step a resident owes right after joining. Both are
// asked on one page because both are one answer to one question: where are you,
// and may we write to you there. The address is captured through Google Places
// but stored as its components (what later matching needs), and a resident who
// types their address instead gets the same fields.
//
// The address is a fact about the person, so a resident who joined a second
// office arrives with theirs already filled in. Consent is an agreement with
// THIS office, and is usually given on the join form already; the box shows
// here only when it was not (a Google sign-up, or an account that was already
// signed in when they pressed Join), and then it starts unchecked.
//
// The address is required and must be a street address: there is no skip, and
// a P.O. box is refused here and by gp-api. An address gp-api can tell is
// outside the office (another state) gets the outside-the-area alert, which
// keeps the fields so a mistyped address can be fixed. A save with
// the box sends the version and stamps consent on this office's seat; a save
// without it sends none and keeps the join form's. A successful save calls
// `onSaved`, which advances the page's own stepper: the match step that
// follows reads the address that was just written.
export default function ResidentAddressForm({
  officeSlug,
  officeName,
  officialName,
  needsConsent,
  initialAddress,
  onSaved,
}: {
  officeSlug: string
  officeName: string
  officialName: string
  needsConsent: boolean
  initialAddress: ResidentProfile | null
  onSaved: (profile: ResidentProfile) => void
}): React.JSX.Element {
  const [address, setAddress] = useState<AddressFields>({
    addressLine1: initialAddress?.addressLine1 ?? '',
    addressLine2: initialAddress?.addressLine2 ?? '',
    city: initialAddress?.city ?? '',
    state: initialAddress?.state ?? '',
    zip: initialAddress?.zip ?? '',
  })
  const [placeId, setPlaceId] = useState<string | null>(
    initialAddress?.googlePlaceId ?? null,
  )
  const [agreed, setAgreed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outsideArea, setOutsideArea] = useState(false)

  // Any hand edit drops the selected place: the place id is provenance for the
  // answer, and keeping it on an edited address would claim a suggestion the
  // resident changed.
  const edit = (patch: Partial<AddressFields>) => {
    setAddress((current) => ({ ...current, ...patch }))
    setPlaceId(null)
    setError(null)
    setOutsideArea(false)
  }

  const poBox = isPoBoxLine(address.addressLine1)

  const complete =
    address.addressLine1.trim() !== '' &&
    address.city.trim() !== '' &&
    isStateAbbreviation(address.state) &&
    /^\d{5}(-\d{4})?$/.test(address.zip.trim())

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting || !complete || (needsConsent && !agreed)) return
    if (poBox) {
      setError(PO_BOX_ERROR)
      return
    }
    setError(null)
    setOutsideArea(false)
    setSubmitting(true)
    try {
      const { data } = await clientRequest('PUT /v1/resident-join/profile', {
        officeSlug,
        addressLine1: address.addressLine1,
        addressLine2: address.addressLine2 || null,
        city: address.city,
        state: address.state,
        zip: address.zip,
        googlePlaceId: placeId,
        ...(needsConsent && { consentVersion: RESIDENT_CONSENT_VERSION }),
      })
      // The match step is next on this same page, and it reads the address
      // this write just stored, so the page advances rather than navigating.
      onSaved(data.profile)
    } catch (err) {
      if (
        err instanceof FetchError &&
        extractApiErrorInfo(err.data).errorCode ===
          RESIDENT_ADDRESS_OUTSIDE_AREA_ERROR_CODE
      ) {
        setOutsideArea(true)
      } else {
        setError('We couldn’t save your address. Try again.')
      }
      setSubmitting(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1
          data-setup-step-title
          tabIndex={-1}
          className="text-[32px] leading-[44px] font-bold text-base-foreground outline-none font-outfit"
        >
          Where do you live?
        </h1>
        <p className="text-sm leading-5 text-muted-foreground">
          {`This helps ${officeName} confirm you live in the area.`}
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="flex flex-col gap-4"
        data-testid="resident-address-form"
      >
        <Field id="resident-address-line1" label="Home address">
          <AddressAutocomplete
            id="resident-address-line1"
            value={address.addressLine1}
            onChange={(value) => edit({ addressLine1: value })}
            onSelect={(place) => {
              const components = extractPostalAddress(place)
              // `extractPostalAddress` resolves the city as locality-or-
              // neighborhood, so a neighborhood listed first would be
              // stored as the city. Prefer the locality when Places gives
              // one, and fall back to the helper's answer when it does not.
              const locality = place.address_components?.find((component) =>
                component.types.includes('locality'),
              )?.long_name
              setAddress((current) => ({
                ...current,
                addressLine1:
                  components.streetLines[0] || place.formatted_address || '',
                city: locality || components.city,
                state: components.state,
                zip: components.postalCode,
                // A picked suggestion can carry a unit line; it goes in the
                // unit field rather than being dropped or jammed into the
                // street line.
                addressLine2:
                  place.address_components?.find((component) =>
                    component.types.includes('subpremise'),
                  )?.long_name ?? current.addressLine2,
              }))
              setPlaceId(place.place_id || null)
              setError(null)
            }}
            placeholder="123 Main St"
            className="w-full"
          />
        </Field>

        <Field
          id="resident-address-line2"
          label="Apt, suite or unit (optional)"
        >
          <Input
            id="resident-address-line2"
            name="addressLine2"
            autoComplete="address-line2"
            placeholder="Apt 3"
            value={address.addressLine2}
            onChange={(e) => edit({ addressLine2: e.target.value })}
          />
        </Field>

        <div className="flex flex-col gap-4 sm:flex-row">
          <Field id="resident-city" label="City">
            <Input
              id="resident-city"
              name="city"
              autoComplete="address-level2"
              placeholder="Asheville"
              value={address.city}
              onChange={(e) => edit({ city: e.target.value })}
            />
          </Field>
          <div className="flex w-full flex-col gap-1.5 sm:max-w-28">
            <Label htmlFor="resident-state">State</Label>
            <Select
              value={address.state}
              onValueChange={(state) => edit({ state })}
            >
              <SelectTrigger id="resident-state" className="w-full">
                <SelectValue placeholder="State" />
              </SelectTrigger>
              <SelectContent>
                {flatStates.map((state) => (
                  <SelectItem key={state} value={state}>
                    {state}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Field id="resident-zip" label="ZIP">
            <Input
              id="resident-zip"
              name="zip"
              autoComplete="postal-code"
              placeholder="28801"
              inputMode="numeric"
              value={address.zip}
              onChange={(e) => edit({ zip: e.target.value })}
            />
          </Field>
        </div>

        {needsConsent && (
          <div className="flex w-full items-start gap-2">
            <Checkbox
              id="resident-consent"
              checked={agreed}
              onCheckedChange={(checked) => setAgreed(checked === true)}
              className="mt-1"
              data-testid="resident-consent"
            />
            <Label
              htmlFor="resident-consent"
              variant="secondary"
              className="cursor-pointer"
            >
              <ResidentConsentLabel officialName={officialName} />
            </Label>
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {outsideArea && (
          <Alert variant="destructive" data-testid="resident-address-outside">
            {`${officialName}’s updates are for people who live in the area. Check your address, or `}
            <Link href={joinPath(officeSlug)} className="underline">
              {`go back to ${officialName}’s page`}
            </Link>
            .
          </Alert>
        )}

        <Button
          type="submit"
          className="w-full"
          loading={submitting}
          disabled={!complete || (needsConsent && !agreed)}
          data-testid="resident-address-submit"
        >
          Continue
        </Button>
      </form>
    </div>
  )
}
