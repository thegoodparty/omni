import { describe, expect, it } from 'vitest'
import { PhoneSchema, StoredPhoneSchema } from './Phone.schema'

// The canonical stored form is E.164. Clerk issues and stores E.164, and every
// SMS vendor takes it, so the write schema normalizes to it and the read schema
// keeps accepting whatever a row already holds.
describe('PhoneSchema (write)', () => {
  it.each([
    ['an E.164 number', '+15551234567'],
    ['bare NANP digits', '5551234567'],
    ['11 digits with a leading 1', '15551234567'],
    ['a formatted NANP number', '(555) 123-4567'],
    ['digits padded with whitespace', ' 5551234567 '],
    ['dashes', '555-123-4567'],
    ['dots', '555.123.4567'],
  ])('canonicalizes %s to E.164', (_label, input) => {
    expect(PhoneSchema.parse(input)).toBe('+15551234567')
  })

  it('keeps a non-NANP number that already carries a country code', () => {
    expect(PhoneSchema.parse('+447700900123')).toBe('+447700900123')
  })

  // Prependng 1 to a `+`-prefixed number would rewrite a Danish or
  // Singaporean one into a US number; the '+' means the caller named their own
  // country code, so it is not ours to add.
  it.each(['+4520123456', '+4915123456789', '+819012345678'])(
    'does not assume a country code for %s',
    (input) => {
      expect(PhoneSchema.parse(input)).toBe(input)
    },
  )

  // validator's locale table rejects a 555 exchange, which a real carrier
  // delivers, so a US number is checked against NANP itself.
  it.each(['555-123-4567', '5551234567', '+15551234567'])(
    'accepts the US number %s',
    (input) => {
      expect(PhoneSchema.parse(input)).toBe('+15551234567')
    },
  )

  // Stripping every non-digit would turn each of these into a valid-looking
  // number, and two of them into a *different* number than the one typed.
  it.each([
    ['free text', 'not-a-phone'],
    ['an empty string', ''],
    ['whitespace only', '   '],
    ['too few digits', '555-1234'],
    ['digits with words around them', 'call 5551234567'],
    ['an extension', '555-123-4567 ext 9'],
    ['a number with a note', '5551234567 (cell)'],
  ])('rejects %s', (_label, input) => {
    expect(PhoneSchema.safeParse(input).success).toBe(false)
  })
})

describe('StoredPhoneSchema (read)', () => {
  it.each([
    ['an E.164 number', '+15551234567'],
    ['bare NANP digits', '5551234567'],
    ['11 digits with a leading 1', '15551234567'],
    ['a formatted NANP number', '(555) 123-4567'],
    ['a separator style the write schema never produced', '+1.3126851162'],
    ['a leading-0 national number no locale this repo targets', '07700900123'],
    ['an E.164 number whose digits match no locale validator ships', '+881612345678'],
  ])('accepts %s, which the column can already hold', (_label, input) => {
    expect(StoredPhoneSchema.safeParse(input).success).toBe(true)
  })

  it('still rejects free text', () => {
    expect(StoredPhoneSchema.safeParse('not-a-phone').success).toBe(false)
  })
})
