import validator from 'validator'
import { z } from 'zod'

// The canonical stored form is E.164: a leading '+', a non-zero country code,
// no separators. Clerk already issues it, and every SMS vendor takes it.
const E164_SHAPE = /^\+[1-9]\d{7,14}$/

// validator's locale table is what rejected E.164 US numbers in the first place,
// and it also rejects exchanges a real carrier delivers (a 555 one), so +1 is
// checked against NANP's own shape instead — and never falls through to
// validator, which accepts a +1 number on any locale pattern that happens to
// match its digits. Only the area code is constrained: every form in the product
// has always accepted any 10 digits (`isValidPhone` in the webapp only counts
// them), so enforcing the exchange rule here would reject input that works today.
const NANP_E164_SHAPE = /^\+1[2-9]\d{9}$/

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

// A +1 number is answered by the NANP shape alone and never falls through to
// validator, which accepts one on any locale pattern that happens to match its
// digits. Everything else is asked of validator whole, '+' included, because
// several of its locale patterns only match in that form.
const isDeliverableE164 = (value: string): boolean =>
  value.startsWith('+1')
    ? NANP_E164_SHAPE.test(value)
    : E164_SHAPE.test(value) && validator.isMobilePhone(value)

// What a write accepts: anything that canonicalizes to a deliverable E.164
// number.
export const PhoneSchema = z
  .string()
  .transform(toE164)
  .refine(isDeliverableE164, 'Must be valid phone number')

// What the `User.phone` column can actually hold, which is not the same as what
// a write should accept. Values reach it without passing PhoneSchema: Clerk's
// own verified number, which clerk-auth.service takes as-is, and rows written
// before this rule in whatever shape they were entered. So this only asks
// whether the value looks like a phone number at all — it is the difference
// between a response that renders an odd number and one that 500s the route.
export const StoredPhoneSchema = z
  .string()
  .trim()
  .refine(
    (value) =>
      SEPARATORS_ONLY.test(value) &&
      /^\d{7,15}$/.test(value.replace(/\D/g, '')),
    'Must be valid phone number',
  )
