import { describe, expect, it } from 'vitest'
import {
  isPoBoxLine,
  ResidentProfileWriteRequestSchema,
  ResidentProfileAddressSchema,
  ResidentProfileSchema,
} from './ResidentProfile.schema'

// The address is stored as its components, never a formatted line, because
// every later reader (matching, district resolution) needs the parts. Google
// Places fills them in; a resident who types the address gets the same shape.
describe('ResidentProfileAddressSchema', () => {
  it('keeps the components apart', () => {
    const parsed = ResidentProfileAddressSchema.parse({
      addressLine1: '12 Elm St',
      addressLine2: 'Apt 3',
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      googlePlaceId: 'ChIJabc',
    })

    expect(parsed).toEqual({
      addressLine1: '12 Elm St',
      addressLine2: 'Apt 3',
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      googlePlaceId: 'ChIJabc',
    })
  })

  it('normalizes a lower-case state to its abbreviation', () => {
    expect(
      ResidentProfileAddressSchema.parse({
        addressLine1: '12 Elm St',
        city: 'Asheville',
        state: 'nc',
        zip: '28801',
      }).state,
    ).toBe('NC')
  })

  // A blank unit line and a missing one are the same answer, so both land as
  // null rather than leaving an empty string for every reader to interpret.
  it.each([
    ['absent', undefined],
    ['null', null],
    ['blank', ''],
    ['whitespace', '   '],
  ])('stores an %s unit line as null', (_label, addressLine2) => {
    expect(
      ResidentProfileAddressSchema.parse({
        addressLine1: '12 Elm St',
        addressLine2,
        city: 'Asheville',
        state: 'NC',
        zip: '28801',
      }).addressLine2,
    ).toBeNull()
  })

  it('treats a missing place id as null', () => {
    expect(
      ResidentProfileAddressSchema.parse({
        addressLine1: '12 Elm St',
        city: 'Asheville',
        state: 'NC',
        zip: '28801',
        googlePlaceId: '',
      }).googlePlaceId,
    ).toBeNull()
  })

  it.each([
    ['a state written out', { state: 'North Carolina' }],
    ['a one-letter state', { state: 'N' }],
    ['a ZIP with too few digits', { zip: '2880' }],
    ['an empty street', { addressLine1: '' }],
    ['an empty city', { city: '' }],
  ])('rejects %s', (_label, patch) => {
    const result = ResidentProfileAddressSchema.safeParse({
      addressLine1: '12 Elm St',
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      ...patch,
    })

    expect(result.success).toBe(false)
  })
})

describe('ResidentProfileWriteRequestSchema', () => {
  const base = {
    officeSlug: 'eo-city-council',
    addressLine1: '12 Elm St',
    city: 'Asheville',
    state: 'NC',
    zip: '28801',
    consentVersion: 'v1',
  }

  it('accepts an address with the office and the consent version', () => {
    expect(ResidentProfileWriteRequestSchema.parse(base).officeSlug).toBe(
      'eo-city-council',
    )
  })

  // Consent is the record that they agreed; a request with no version cannot
  // be one, so it is not a request this route will accept.
  it('requires a consent version', () => {
    expect(
      ResidentProfileWriteRequestSchema.safeParse({
        ...base,
        consentVersion: '',
      }).success,
    ).toBe(false)
  })

  it('requires the office', () => {
    expect(
      ResidentProfileWriteRequestSchema.safeParse({
        ...base,
        officeSlug: '',
      }).success,
    ).toBe(false)
  })

  // `consentAcceptedAt` is stamped by gp-api, so it is not a field the client
  // can send. The schema strips it, which is what keeps a client-supplied time
  // from ever reaching the service as evidence of consent.
  it('drops a client-supplied consent timestamp', () => {
    expect(
      ResidentProfileWriteRequestSchema.parse({
        ...base,
        consentAcceptedAt: '2020-01-01T00:00:00.000Z',
      }),
    ).not.toHaveProperty('consentAcceptedAt')
  })
})

describe('ResidentProfileSchema', () => {
  const address = {
    addressLine1: '12 Elm St',
    addressLine2: null,
    city: 'Asheville',
    state: 'NC',
    zip: '28801',
    googlePlaceId: null,
  }

  // The read carries the address, which is one fact about the person, plus
  // THIS office's consent. Null consent is a resident who joined a second
  // office and still owes that office its agreement.
  it('allows the consent to be absent for an office that has none', () => {
    expect(
      ResidentProfileSchema.parse({
        ...address,
        consentVersion: null,
        consentAcceptedAt: null,
      }),
    ).toEqual({ ...address, consentVersion: null, consentAcceptedAt: null })
  })

  it('carries the consent when this office holds one', () => {
    const parsed = ResidentProfileSchema.parse({
      ...address,
      consentVersion: 'v1',
      consentAcceptedAt: '2026-12-12T00:00:00.000Z',
    })

    expect(parsed.consentVersion).toBe('v1')
    expect(parsed.consentAcceptedAt).toBeInstanceOf(Date)
  })
})

describe('isPoBoxLine', () => {
  it.each([
    'PO Box 12',
    'P.O. Box 12',
    'po box #12',
    'Post Office Box 9',
    'POB 4',
    'Box 7',
  ])('refuses %s', (line) => {
    expect(isPoBoxLine(line)).toBe(true)
  })

  it.each(['12 Boxwood Ln', '12 Elm St', 'Pobox Farm Rd', '1 Post Office Sq'])(
    'keeps %s',
    (line) => {
      expect(isPoBoxLine(line)).toBe(false)
    },
  )

  it('refuses a P.O. box in the write request', () => {
    expect(
      ResidentProfileWriteRequestSchema.safeParse({
        officeSlug: 'eo-city-council',
        addressLine1: 'PO Box 12',
        city: 'Asheville',
        state: 'NC',
        zip: '28801',
      }).success,
    ).toBe(false)
  })
})
