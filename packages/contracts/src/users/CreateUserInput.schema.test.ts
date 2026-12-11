import { describe, expect, it } from 'vitest'
import { CreateUserInputSchema } from './CreateUserInput.schema'

const valid = {
  firstName: 'Dee',
  lastName: 'Jetton',
  email: 'dee@goodparty.org',
  roles: [],
}

describe('CreateUserInputSchema phone', () => {
  // The canonical stored form is E.164, so the write schema has to accept what
  // it produces. Plain NANP input keeps working because every existing form
  // sends 10 bare digits.
  it.each([
    ['an E.164 US number', '+15551234567', '+15551234567'],
    ['a plain 10-digit NANP number', '5551234567', '+15551234567'],
    ['an 11-digit NANP number with a leading 1', '15551234567', '+15551234567'],
    ['a formatted NANP number', '(555) 123-4567', '+15551234567'],
    ['a number padded with whitespace', ' 5551234567 ', '+15551234567'],
  ])('accepts %s and stores it in E.164', (_label, input, expected) => {
    const result = CreateUserInputSchema.safeParse({ ...valid, phone: input })

    expect(result.success).toBe(true)
    expect(result.success && result.data.phone).toBe(expected)
  })

  it('rejects a value that is not a phone number', () => {
    expect(
      CreateUserInputSchema.safeParse({ ...valid, phone: 'not-a-phone' })
        .success,
    ).toBe(false)
  })
})

// ENG-5508: the API must not store a padded name, and a check that runs before
// the trim lets a single letter through on the strength of its whitespace.
describe('CreateUserInputSchema names', () => {
  it('trims surrounding whitespace from both name fields', () => {
    const result = CreateUserInputSchema.parse({
      ...valid,
      firstName: '  Dee ',
      lastName: '\tJetton  ',
    })

    expect(result.firstName).toBe('Dee')
    expect(result.lastName).toBe('Jetton')
  })

  it('trims the optional full name', () => {
    const result = CreateUserInputSchema.parse({
      ...valid,
      name: '  Dee Jetton ',
    })

    expect(result.name).toBe('Dee Jetton')
  })

  it('rejects a padded single letter, measured after the trim', () => {
    expect(
      CreateUserInputSchema.safeParse({ ...valid, firstName: ' A ' }).success,
    ).toBe(false)
  })

  it('keeps a name that is only inner whitespace intact', () => {
    const result = CreateUserInputSchema.parse({
      ...valid,
      firstName: 'Mary Jane',
    })

    expect(result.firstName).toBe('Mary Jane')
  })
})
