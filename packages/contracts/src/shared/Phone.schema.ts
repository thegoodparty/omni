import validator from 'validator'
import { z } from 'zod'

// The canonical stored form is E.164: a leading '+', a non-zero country code,
// no separators. Clerk already issues it, and every SMS vendor takes it.
const E164_SHAPE = /^\+[1-9]\d{7,14}$/

// Only the separators a person types into a formatted phone number. Anything
// else (an extension, a word) stays in the value so the shape check rejects it
// rather than having it silently stripped into a different number.
const SEPARATORS_ONLY = /^\+?[\d\s().-]+$/

const isE164Shaped = (value: string): boolean => E164_SHAPE.test(value)

const isE164Phone = (value: string): boolean =>
  isE164Shaped(value) && validator.isMobilePhone(value.slice(1))

// Bare 10 digits and 11 digits with a leading 1 are North American, which is
// the only market the product serves; anything longer is already carrying a
// country code and only gains the '+'.
const toE164 = (value: string): string => {
  const trimmed = value.trim()
  if (!SEPARATORS_ONLY.test(trimmed)) return trimmed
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
// question as what a write should accept. Two values reach it without passing
// PhoneSchema and neither may 500 a response, so this checks shape only:
//
// - Clerk's own verified number, which clerk-auth.service takes as-is. It is
//   E.164 but need not match any locale pattern validator ships, and checking
//   it against that table would reintroduce exactly the 500 this fixes.
// - rows written before this rule, whose shape the locale-less isMobilePhone
//   check accepted.
export const StoredPhoneSchema = z.string().refine(
  (value) =>
    isE164Shaped(value) ||
    isE164Shaped(toE164(value)) ||
    validator.isMobilePhone(value.trim()),
  'Must be valid phone number',
)
