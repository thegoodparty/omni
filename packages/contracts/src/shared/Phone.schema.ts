import { parsePhoneNumberFromString } from 'libphonenumber-js'
import { z } from 'zod'

// libphonenumber rejects some exchanges a real carrier delivers (555 among
// them), and every form in the product has always accepted any 10 digits
// (`isValidPhone` in the webapp only counts them), so +1 is checked against
// NANP's own shape instead. Only the area code is constrained: enforcing the
// exchange rule here would reject input that works today.
const NANP_E164_SHAPE = /^\+1[2-9]\d{9}$/

// A bare 10-digit number, or 11 digits with a leading 1, is North American,
// which is the only market the product's forms collect for.
const NANP_DIGITS = /^1?[2-9]\d{9}$/

// Only the separators a person types into a formatted phone number. Anything
// else (an extension, a word) stays in the value so the shape check rejects it
// rather than having it silently stripped into a different number.
const SEPARATORS_ONLY = /^\+?[\d\s().-]+$/

// The canonical stored form is E.164: a leading '+', a country code, no
// separators. libphonenumber supplies the country code for every input here.
const toE164 = (value: string): string => {
  const trimmed = value.trim()
  if (!SEPARATORS_ONLY.test(trimmed)) return trimmed

  const carriesCountryCode = trimmed.startsWith('+')
  const digits = trimmed.replace(/\D/g, '')

  // Bare digits carry no country code, so the only ones this can place are the
  // two North American shapes the forms send. An 11-digit non-1 number, or a
  // foreign national number, has no region to infer — a US default would read
  // it as a nonsense +1 number — so it is left alone for the shape check to
  // reject. Guessing a country is worse than refusing the write.
  if (!carriesCountryCode && !NANP_DIGITS.test(digits)) return trimmed

  const parsed = parsePhoneNumberFromString(
    trimmed,
    carriesCountryCode ? undefined : 'US',
  )
  if (!parsed) return trimmed

  // A value that is a real number under the country code it names keeps that
  // country: a Danish or Singaporean number must not become American.
  if (carriesCountryCode && parsed.isValid()) return parsed.number

  // A '+' in front of NANP-shaped digits that is not a valid number in the
  // country those digits spell is a number that lost its own country code —
  // `+5551234567` for 555-123-4567 — so it is read as North American. The cost
  // is an invalid foreign number whose digits happen to fit NANP's shape also
  // becoming a +1 number; there is no signal in the string that tells the two
  // apart, and the alternative is storing a number no vendor can dial.
  if (/^[2-9]\d{9}$/.test(digits)) return `+1${digits}`

  return parsed.number
}

// A +1 number is answered by the NANP shape alone and never falls through to
// libphonenumber, which rejects a 555 exchange a real carrier delivers.
// Everything else has to be a number libphonenumber recognizes.
const isDeliverableE164 = (value: string): boolean =>
  value.startsWith('+1')
    ? NANP_E164_SHAPE.test(value)
    : (parsePhoneNumberFromString(value)?.isValid() ?? false)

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
// It deliberately never asks libphonenumber whether the number is real: a
// verified E.164 number for a region the library does not know is a row this
// must still accept.
export const StoredPhoneSchema = z
  .string()
  .trim()
  .refine(
    (value) =>
      SEPARATORS_ONLY.test(value) &&
      /^\d{7,15}$/.test(value.replace(/\D/g, '')),
    'Must be valid phone number',
  )
