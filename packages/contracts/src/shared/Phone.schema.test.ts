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

  // The bug this test exists for: a '+' in front of a bare NANP number is a
  // number that lost its country code, and libphonenumber reads it as a
  // Brazilian one. It used to be stored unchanged, which no SMS vendor dials.
  it('adds the country code to a + with NANP digits and no country code', () => {
    expect(PhoneSchema.parse('+5551234567')).toBe('+15551234567')
  })

  it('keeps a non-NANP number that already carries a country code', () => {
    expect(PhoneSchema.parse('+447400123456')).toBe('+447400123456')
  })

  // A value that is a real number under the country code it names keeps that
  // country: prepending 1 would rewrite a Danish or Singaporean one as US.
  it.each(['+4520123456', '+4915123456789', '+819012345678', '+33612345678'])(
    'does not assume a country code for %s',
    (input) => {
      expect(PhoneSchema.parse(input)).toBe(input)
    },
  )

  // A US number is checked against NANP's own shape rather than libphonenumber,
  // which rejects a 555 exchange a real carrier delivers. The exchange is not
  // checked even though NANP forbids a 0/1 one: every form in the product has
  // always accepted any 10 digits, so enforcing it here would reject input that
  // works today.
  it.each([
    ['555-123-4567', '+15551234567'],
    ['5551234567', '+15551234567'],
    ['+15551234567', '+15551234567'],
    ['415-555-2671', '+14155552671'],
    ['+4155552671', '+14155552671'],
  ])('accepts and canonicalizes the US number %s', (input, expected) => {
    expect(PhoneSchema.parse(input)).toBe(expected)
  })

  // The delegate's case: an area code starting 0 or 1 is not a deliverable NANP
  // number, and libphonenumber rejects both.
  //
  // The exchange is not enforced. The delegate read a missing exchange check as a
  // loosening, and it is one — accepted deliberately, because every form in the
  // product has always accepted any 10 digits (`isValidPhone` in the webapp only
  // counts them), so enforcing it would reject input that works today and is
  // already on rows and in flight. `+12020231234` is therefore still accepted:
  // its digits are area code 202, exchange 023, which is the shape the schema
  // commits to and nothing stronger.
  it.each([
    ['an area code starting 0', '+10235550100'],
    ['an area code starting 1', '+11235550100'],
  ])('rejects %s', (_label, input) => {
    expect(PhoneSchema.safeParse(input).success).toBe(false)
  })

  // A bare number with no country code has no region to infer, and a US default
  // would read it as a nonsense +1 number, so it is rejected rather than
  // guessed at. A foreign number has to name its country with a '+'.
  it.each([
    ['an 11-digit number that does not start with 1', '447700900123'],
    ['a foreign national number', '33612345678'],
    ['a leading-0 national number', '07700900123'],
  ])('rejects %s, which carries no country code', (_label, input) => {
    expect(PhoneSchema.safeParse(input).success).toBe(false)
  })

  // A '+' with digits that spell no real number in any country is not a number
  // that can be rescued by adding a country code.
  it.each([
    ['a country code libphonenumber does not know', '+999999999999'],
    ['a UK number libphonenumber calls invalid', '+447700900123'],
  ])('rejects %s', (_label, input) => {
    expect(PhoneSchema.safeParse(input).success).toBe(false)
  })

  // Stripping every non-digit would turn each of these into a valid-looking
  // number, and two of them into a *different* number than the one typed.
  it.each([
    ['free text', 'not-a-phone'],
    ['an empty string', ''],
    ['whitespace only', '   '],
    ['too few digits', '555-1234'],
    ['digits with words around them', 'call 5551234567'],
    ['an extension', '555-123-4567 ext 9'],
    ['an extension with an x', '(555) 123-4567 x9'],
    ['a number with a note', '5551234567 (cell)'],
  ])('rejects %s', (_label, input) => {
    expect(PhoneSchema.safeParse(input).success).toBe(false)
  })
})

describe('StoredPhoneSchema (read)', () => {
  // The column is wider than the write schema: Clerk's verified number lands in
  // it without passing PhoneSchema, and rows written before this rule hold
  // whatever shape they were entered in. A read that rejects one 500s the whole
  // route through ZodResponseInterceptor, which is the bug the split exists for.
  it.each([
    ['an E.164 number', '+15551234567'],
    ['bare NANP digits', '5551234567'],
    ['11 digits with a leading 1', '15551234567'],
    ['a formatted NANP number', '(555) 123-4567'],
    ['a separator style the write schema never produced', '+1.3126851162'],
    ['a leading-0 national number no locale this repo targets', '07700900123'],
    [
      'an E.164 number whose digits match no locale validator ships',
      '+881612345678',
    ],
  ])('accepts %s, which the column can already hold', (_label, input) => {
    expect(StoredPhoneSchema.safeParse(input).success).toBe(true)
  })

  it('still rejects free text', () => {
    expect(StoredPhoneSchema.safeParse('not-a-phone').success).toBe(false)
  })
})
