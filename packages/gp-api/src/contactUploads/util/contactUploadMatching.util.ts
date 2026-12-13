import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ContactUploadMatchMethod } from '@/generated/prisma'
import type {
  ContactUploadMatchCandidateRow,
  FirstNameMatch,
} from '@/peopleDb/databricks/contactUploadMatchSql.util'

// Must agree with the warehouse side in contactUploadMatchSql.util.ts:
// lowercased, letters only.
export const nameKey = (value: string | null): string =>
  (value ?? '').toLowerCase().replace(/[^a-z]/g, '')

// data/nicknames.csv, from github.com/carltonnorthern/nicknames (Apache 2.0,
// data/nicknames.LICENSE.txt): rows of `name1,has_nickname,name2`.
const nicknamesOf = new Map<string, Set<string>>()
const canonicalsOf = new Map<string, Set<string>>()
for (const line of readFileSync(
  path.join(__dirname, '..', 'data', 'nicknames.csv'),
  'utf8',
)
  .split('\n')
  .slice(1)) {
  const [canonicalName, , nicknameName] = line.split(',')
  const canonical = nameKey(canonicalName ?? null)
  const nickname = nameKey(nicknameName ?? null)
  if (!canonical || !nickname) continue
  nicknamesOf.set(
    canonical,
    (nicknamesOf.get(canonical) ?? new Set()).add(nickname),
  )
  canonicalsOf.set(
    nickname,
    (canonicalsOf.get(nickname) ?? new Set()).add(canonical),
  )
}

// The first name, its nicknames and the names it is a nickname of. Never a
// nickname's other full names' nicknames: that walk links "bob" to "bill"
// and "ron" to "erin".
export const firstNameAliases = (firstKey: string): string[] =>
  [
    ...new Set([
      firstKey,
      ...(nicknamesOf.get(firstKey) ?? []),
      ...(canonicalsOf.get(firstKey) ?? []),
    ]),
  ].sort()

export const FIRST_NAME_MATCH_POINTS: Record<FirstNameMatch, number> = {
  exact: 30,
  alias: 20,
  prefix: 15,
  typo: 5,
}
export const PHONE_AGREES_POINTS = 20
export const ADDRESS_AGREES_POINTS = 20

// buildContactUploadMatchSql ranks a row's candidates by the same sum, so
// the top MAX_CANDIDATES_PER_ROW it returns are the strongest.
export const candidateScore = (
  candidate: ContactUploadMatchCandidateRow,
): number =>
  FIRST_NAME_MATCH_POINTS[candidate.firstNameMatch] +
  (candidate.phoneAgrees ? PHONE_AGREES_POINTS : 0) +
  (candidate.addressAgrees ? ADDRESS_AGREES_POINTS : 0)

const STREET_DIRECTIONS = new Set([
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw',
  'north',
  'south',
  'east',
  'west',
])

const STREET_DESIGNATORS = new Set([
  'st',
  'street',
  'ave',
  'avenue',
  'blvd',
  'boulevard',
  'rd',
  'road',
  'dr',
  'drive',
  'ln',
  'lane',
  'ct',
  'court',
  'pl',
  'place',
  'way',
  'cir',
  'circle',
  'ter',
  'terrace',
  'trl',
  'trail',
  'pkwy',
  'parkway',
  'hwy',
  'highway',
  'sq',
  'square',
  'loop',
  'aly',
  'alley',
  'run',
  'pass',
  'xing',
  'crossing',
])

const UNIT_MARKERS = new Set(['apt', 'apartment', 'unit', 'ste', 'suite'])

const streetTokens = (line: string): string[] =>
  line
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean)

// "123 N Oak Hill St Apt 4" -> house '123', houseKey '123', streetKey 'oak',
// streetNameKey 'oakhill'. Four keys because the two callers need different
// reach:
//
// - `house` is the digits only, which is what an import has always compared
//   against `Residence_Addresses_HouseNumber`. Keeping it as it was leaves
//   existing imports matching exactly as they did.
// - `houseKey` keeps the letter suffix ('123A' -> '123a'). L2 stores the
//   suffix in the same column, so stripping it made an identical house number
//   fail to agree with itself. Only the resident path reads it.
// - `streetKey` is the first street token only, which is what an import
//   compares by prefix: "Oak St" and "Oak Street" agree, and a leading
//   direction is skipped because L2 keeps it out of
//   `Residence_Addresses_StreetName`.
// - `streetNameKey` is the whole name with ONE trailing designator or
//   direction dropped, for an exact comparison: a first token alone cannot tell
//   "Oak St" from "Oakwood Ave". Exactly one, not a run of them, because
//   `Run`, `Pass`, `Way` and `Loop` are also real street-name words: `123 Fox
//   Run Rd` is "foxrun", not "fox". It keeps the last token when that is all
//   there is, so a street actually named `Court` or `Way` keeps its name
//   instead of keying as empty and silently never agreeing.
export const addressParts = (
  addressLine: string | null,
): {
  house: string | null
  houseKey: string | null
  streetKey: string | null
  streetNameKey: string | null
} => {
  const match = /^\s*(\d+\S*)\s+(.*)$/.exec(addressLine ?? '')
  if (!match?.[1] || match[2] === undefined) {
    return { house: null, houseKey: null, streetKey: null, streetNameKey: null }
  }
  const houseKey = match[1].toLowerCase().replace(/[^a-z0-9]/g, '') || null
  // The import path's own key: the leading run of digits of the token as it
  // arrives, which is what it has always compared. `123-125 Main` is `123`
  // here and `123125` in houseKey, and `123.5 Oak` is `123` here, so reading
  // this off houseKey would change an existing import's address agreement.
  const house = /^\d+/.exec(match[1])?.[0] ?? null
  // A `#` is an unambiguous unit separator, so it is cut before tokenizing:
  // `123 Main St #4` keys as 'main', while `123 Highway 9` keeps its 9, which a
  // bare trailing digit could not tell apart.
  const tokens = streetTokens(match[2].split('#')[0] ?? '')
  const [first, second] = tokens
  const streetKey =
    first !== undefined && STREET_DIRECTIONS.has(first) && second
      ? second
      : (first ?? null)

  const unitAt = tokens.findIndex((token) => UNIT_MARKERS.has(token))
  const street = unitAt >= 0 ? tokens.slice(0, unitAt) : [...tokens]
  while (street.length > 0 && STREET_DIRECTIONS.has(street[0] ?? '')) {
    street.shift()
  }
  // At most one designator and at most one direction, because both are words a
  // real street name can contain: Run, Pass, Way and Loop are designators here,
  // so a run of pops keys `123 Fox Run Rd` as 'fox', which never equals the
  // warehouse's 'foxrun'. L2 keeps the designator and any post-direction out of
  // `StreetName`, so `Main St` and `Main St N` both key 'main'.
  let droppedDesignator = false
  let droppedDirection = false
  while (street.length > 1) {
    const last = street.at(-1) ?? ''
    if (!droppedDirection && STREET_DIRECTIONS.has(last)) {
      droppedDirection = true
    } else if (!droppedDesignator && STREET_DESIGNATORS.has(last)) {
      droppedDesignator = true
    } else {
      break
    }
    street.pop()
  }

  return { house, houseKey, streetKey, streetNameKey: street.join('') || null }
}

export type MatchDecision = {
  outcome: 'matched' | 'new' | 'needs_input'
  method: ContactUploadMatchMethod | null
  firstNameMatch: FirstNameMatch | null
  personId: string | null
  isNewPerson: boolean
  candidatePersonIds: string[]
  suggestedPersonId: string | null
}

// Strongest first, by the points both sides of a match already agree on.
// Ties break on person id so the order never depends on the warehouse's.
export const rankCandidates = (
  candidates: ContactUploadMatchCandidateRow[],
): Array<{ candidate: ContactUploadMatchCandidateRow; score: number }> =>
  candidates
    .map((candidate) => ({ candidate, score: candidateScore(candidate) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.candidate.personId < b.candidate.personId ? -1 : 1),
    )

// A candidate is auto-matched only when its first name is closer than a
// typo, its phone or address agrees, and it outscores every other candidate.
// Returns null when nobody in the district is a candidate: a new person.
export const decideFromCandidates = (
  candidates: ContactUploadMatchCandidateRow[],
): MatchDecision | null => {
  const ranked = rankCandidates(candidates)
  const [top, runnerUp] = ranked
  if (!top) return null
  if (
    top.candidate.firstNameMatch !== 'typo' &&
    (top.candidate.phoneAgrees || top.candidate.addressAgrees) &&
    (!runnerUp || top.score > runnerUp.score)
  ) {
    return {
      outcome: 'matched',
      method: top.candidate.phoneAgrees
        ? ContactUploadMatchMethod.name_and_phone
        : ContactUploadMatchMethod.name_and_address,
      firstNameMatch: top.candidate.firstNameMatch,
      personId: top.candidate.personId,
      isNewPerson: false,
      candidatePersonIds: [],
      suggestedPersonId: null,
    }
  }
  return {
    outcome: 'needs_input',
    method: null,
    firstNameMatch: null,
    personId: null,
    isNewPerson: false,
    candidatePersonIds: ranked.map(({ candidate }) => candidate.personId),
    suggestedPersonId:
      top.candidate.candidateCount === 1 &&
      top.candidate.firstNameMatch === 'exact'
        ? top.candidate.personId
        : null,
  }
}
