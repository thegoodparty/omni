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
  ])('canonicalizes %s to E.164', (_label, input) => {
    expect(PhoneSchema.parse(input)).toBe('+15551234567')
  })

  it('keeps a non-NANP number that already carries a country code', () => {
    expect(PhoneSchema.parse('+447700900123')).toBe('+447700900123')
  })

  it.each([
    ['free text', 'not-a-phone'],
    ['an empty string', ''],
    ['whitespace only', '   '],
    ['too few digits', '555-1234'],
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
  ])('accepts %s, which the column can already hold', (_label, input) => {
    expect(StoredPhoneSchema.safeParse(input).success).toBe(true)
  })

  it('still rejects free text', () => {
    expect(StoredPhoneSchema.safeParse('not-a-phone').success).toBe(false)
  })
})
