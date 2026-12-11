import validator from 'validator'
import { z } from 'zod'

// The canonical stored form is E.164: a leading '+', a non-zero country code,
// no separators. Clerk already issues it, and every SMS vendor takes it.
const E164_SHAPE = /^\+[1-9]\d{7,14}$/

const isE164Phone = (value: string): boolean =>
  E164_SHAPE.test(value) && validator.isMobilePhone(value.slice(1))

// Bare 10 digits and 11 digits with a leading 1 are North American, which is
// the only market the product serves; anything longer is already carrying a
// country code and only gains the '+'.
const toE164 = (value: string): string => {
  const trimmed = value.trim()
  const digits = trimmed.replace(/\D/g, '')
  if (trimmed.startsWith('+')) return `+${digits}`
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`
  return digits.length === 10 ? `+1${digits}` : `+${digits}`
}

// What a write accepts: anything that canonicalizes to a real E.164 number.
export const PhoneSchema = z
  .string()
  .transform(toE164)
  .refine(isE164Phone, 'Must be valid phone number')

// What the `User.phone` column can actually hold, which is not the same
// question: a row can predate this rule, so every value the locale-less
// isMobilePhone check used to accept still reads as a phone.
export const StoredPhoneSchema = z.string().refine(
  (value) =>
    validator.isMobilePhone(value.trim()) || isE164Phone(toE164(value)),
  'Must be valid phone number',
)
