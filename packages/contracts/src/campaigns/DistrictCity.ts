/**
 * The place an office serves, as Serve copy names it ("Know what Fayetteville
 * thinks"), from the district's L2 name. Shared so gp-api's drafts and the
 * webapp's cards name the same place.
 *
 * Handles known patterns:
 *   "Fayetteville Ward 4"          → "Fayetteville"
 *   "Kyle District 3"              → "Kyle"
 *   "City of Kyle"                 → "Kyle"
 *   "Town of Chapel Hill"          → "Chapel Hill"
 *   "Fayetteville"                 → "Fayetteville"  (already clean)
 *   "Pocatello City (Est.)"        → "Pocatello"
 *   "North Port City (Est.)"       → "North Port"
 *   "West Mifflin Boro"            → "West Mifflin"
 *   "Alvin City Cncl D"            → "Alvin"
 *   "Phoenix City Cncl 8"          → "Phoenix"
 *   "New York City Cncl Dist 25 (Est.)" → "New York"
 *   "Dubuque City Ward 3"          → "Dubuque"
 *   "Mona Shores Public Schls"     → "Mona Shores Public Schools"
 *
 * Returns null if the result is empty or looks like a non-city name.
 */
export const cityFromDistrictName = (districtName: string): string | null => {
  let name = districtName.trim()

  // Strip leading "City of", "Town of", "Village of", "Borough of"
  name = name.replace(/^(City|Town|Village|Borough|Township)\s+of\s+/i, '')

  // Strip trailing parenthetical qualifiers: "(Est.)", "(Ind.)", "(Pt.)", etc.
  name = name.replace(/\s*\([^)]*\)\.?\s*$/i, '')

  // Strip trailing abbreviated council/district suffixes before ward/district stripping:
  // "Cncl D", "Cncl Dist", "Cncl 8", "Cncl Dist 8", "Council D", "Council Dist 8"
  name = name.replace(
    /\s+(?:Cncl|Council)(?:\s+(?:D(?:ist(?:rict)?)?\.?(?=\s|$)|\d[\w-]*\.?))?(?:\s+\d[\w-]*\.?)?\s*$/i,
    '',
  )

  // Strip trailing ward/district/precinct suffixes: "Ward 4", "District 3", "Precinct 2A"
  name = name.replace(
    /\s+(Ward|District|Precinct|Division|At-Large)\s*[\w-]*$/i,
    '',
  )

  // Strip trailing municipality type: "Johnstown City" → "Johnstown"
  // Includes "Boro" as a short form of "Borough"
  name = name.replace(/\s+(City|Town|Village|Borough|Boro|Township)$/i, '')

  // L2 abbreviates school districts ("MONA SHORES PUBLIC SCHLS", "LEE CNTY
  // SCHL BD DIST 1"); Serve copy names the place, so it spells the word out,
  // in the name's own casing so cityNameCase still title-cases it.
  name = name.replace(/\bSchl(s?)\b/gi, (word, plural: string) => {
    const full = `School${plural ? 's' : ''}`
    return word === word.toUpperCase() ? full.toUpperCase() : full
  })

  name = name.trim()

  // Reject if empty or looks non-city (pure number, single char, etc.)
  if (!name || name.length < 2 || /^\d+$/.test(name)) return null

  return name
}

import { isStateCode } from './StateCode'

const LOWERCASE_WORDS = new Set(['of', 'on', 'the'])

const capitalizePart = (part: string): string => {
  const lower = part.toLowerCase()
  const apostrophe = /^([od])['’](.+)$/.exec(lower)
  if (apostrophe) {
    const [, prefix, rest] = apostrophe
    return `${prefix.toUpperCase()}'${capitalizePart(rest)}`
  }
  if (/^mc[a-z]/.test(lower)) {
    return `Mc${lower.charAt(2).toUpperCase()}${lower.slice(3)}`
  }
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

// A state code standing alone, or after a comma ("Raleigh, NC"), is the
// state: never "Nc". Elsewhere "OR" or "LA" may be part of a name.
const upperStateCodes = (name: string): string => {
  const words = name.split(' ')
  return words
    .map((word, index) =>
      isStateCode(word) &&
      (words.length === 1 || words[index - 1]?.endsWith(','))
        ? word.toUpperCase()
        : word,
    )
    .join(' ')
}

/**
 * Title-cases a place name that arrives in ALL CAPS ("WINSTON-SALEM" →
 * "Winston-Salem", "MCALLEN" → "McAllen", "O'FALLON" → "O'Fallon"). A name
 * with any lowercase letter keeps its casing, since it was chosen, except a
 * state code, which is always upper case ("Raleigh, Nc" → "Raleigh, NC").
 */
export const cityNameCase = (name: string): string => {
  if (!/[A-Z]/.test(name) || /[a-z]/.test(name)) return upperStateCodes(name)
  return upperStateCodes(
    name
      .split(' ')
      .map((word, index) => {
        const lower = word.toLowerCase()
        if (index > 0 && LOWERCASE_WORDS.has(lower)) return lower
        return word.split('-').map(capitalizePart).join('-')
      })
      .join(' '),
  )
}
