import validator from 'validator'
import { z } from 'zod'

// The canonical stored form is E.164: a leading '+', a non-zero country code,
// no separators. Clerk already issues it, and every SMS vendor takes it.
const E164_SHAPE = /^\+[1-9]\d{7,14}$/

const isE164Shaped = (value: string): boolean => E164_SHAPE.test(value)

// A North American number in E.164, checked against the NANP rule itself rather
// than validator's locale table: that table is a set of per-locale patterns
// written for lowercase/national ids, and it rejects some numbers a real
// carrier delivers to. Area code and exchange both start 2-9.
const isNanpE164 = (value: string): boolean =>
  /^\+1[2-9]\d{2}\d{7}$/.test(value)

// Only the separators a person types into a formatted phone number. Anything
// else (an extension, a word) stays in the value so the shape check rejects it
// rather than having it silently stripped into a different number.
const SEPARATORS_ONLY = /^\+?[\d\s().-]+$/

// A country code is only implied when the caller sent none: 10 bare digits and
// 11 with a leading 1 are North American, the only market the product's forms
// collect for. A value that already carries a '+' keeps its own country code —
// prepending 1 to a `+`-prefixed number would rewrite a Danish or Singaporean
// one into a US number.
const toE164 = (value: string): string => {
  const trimmed = value.trim()
  if (!SEPARATORS_ONLY.test(trimmed)) return trimmed
  const digits = trimmed.replace(/\D/g, '')
  if (trimmed.startsWith('+')) return `+${digits}`
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`
  return digits.length === 10 ? `+1${digits}` : `+${digits}`
}

// NANP first, because validator's table rejects numbers a US carrier delivers
// (a 555 exchange, for one). Everything else is asked of the table whole, `+`
// included — several of its patterns only match in that form, so checking bare
// digits would reject numbers the old schema accepted.
const isDeliverableE164 = (value: string): boolean =>
  isNanpE164(value) ||
  (isE164Shaped(value) && validator.isMobilePhone(value))

// What a write accepts: anything that canonicalizes to a deliverable E.164
// number.
export const PhoneSchema = z
  .string()
  .transform(toE164)
  .refine(isDeliverableE164, 'Must be valid phone number')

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
