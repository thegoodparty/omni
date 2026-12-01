// Which kind of jurisdiction an `office` string names, computed rather than
// left to the model to infer from prose. The prompt states the same derivation;
// this is the version code and tests can hold it to, so the state-office hard
// stop and the township collision rule are properties of the input, not of how
// a particular run reads the instructions.
export type JurisdictionKind = 'state' | 'county' | 'township' | 'municipal'

export type Jurisdiction = {
  kind: JurisdictionKind
  // For a county office this is the county's own name; for a township it keeps
  // the suffix ("Bethel Township" is not "Bethel"); otherwise the place.
  place: string
  // The county the office itself named, when it named one. Never a guess.
  county: string | null
}

const DISTRICT_CLAUSE =
  /\s*-\s*(district|ward|seat|precinct|place|position|at[- ]large)\b.*$/i

const STATE_BODY =
  /\b(house of delegates|house of representatives|state senate|state assembly|general assembly|state house)\b/i

const COUNTY_PREFIX = /^(.*?)\s+County:\s*(.*)$/i

const COUNTY_BODY =
  /\s+(county commission(ers)?|county council|county legislature|county board of supervisors|county board)\b/i

// The governing body a township office names. `committee` and `council` are as
// load-bearing as `trustee`: a New Jersey "Washington Township Committee" is a
// township, and missing the body let it fall through as a municipal office and
// skip the collision rule that exists for exactly that name.
const TOWNSHIP_BODY =
  /^(.*?\s+Township)\s+(trustees?|supervisors?|clerks?|fiscal officer|board|committee|committees|council|councilmembers?)\b/i

// An office that is nothing but a township name. The suffix alone is decisive:
// townships recur across counties, which is the whole reason the collision rule
// exists, so it must not need a governing body to be recognised.
const TOWNSHIP_BARE = /^(.*?\s+Township)$/i

const GOVERNING_BODY = new RegExp(
  '\\s+(' +
    [
      'city council',
      'city commission(er)?',
      'common council',
      'borough council',
      'village board',
      'village trustee',
      'village council',
      'town council',
      'town board',
      'town commission',
      'village commission',
      'board of aldermen',
      'board of trustees',
      'board of selectmen',
      'board of selectpersons',
      'select board',
      'selectboard',
      'town chair(man)?',
      'town supervisor',
      'village president',
      'mayor',
      'city treasurer',
      'city clerk',
      'town clerk',
      'city auditor',
      'alderman',
      'alderwoman',
      'councilmember',
      'council member',
      'board of commissioners',
      'board of supervisors',
      'town trustee',
    ].join('|') +
    ')\\b.*$',
  'i',
)

const MUNICIPAL_SUFFIX = /\s+(city|town|village|borough)$/i

// "Town of Amherst Select Board" names Amherst over the town, not "Town of
// Amherst": the leading "X of" is a municipal prefix, stripped like the suffix.
const MUNICIPAL_PREFIX = /^(city|town|village|borough|township) of\s+/i

const clean = (value: string): string => value.replace(/\s+/g, ' ').trim()

export const classifyOffice = (
  office: string,
  countyInput: string | null | undefined,
): Jurisdiction => {
  const stripped = clean(office.replace(DISTRICT_CLAUSE, ''))

  if (STATE_BODY.test(stripped)) {
    return { kind: 'state', place: clean(stripped), county: null }
  }

  let county = countyInput ? clean(countyInput) : null
  let remainder = stripped

  const prefixed = COUNTY_PREFIX.exec(stripped)
  if (prefixed) {
    county = county ?? clean(prefixed[1] ?? '')
    remainder = clean(prefixed[2] ?? '')
  }

  const countyBody = COUNTY_BODY.exec(remainder)
  if (countyBody) {
    const name = clean(remainder.slice(0, countyBody.index))
    return {
      kind: 'county',
      place: clean(`${name} County`),
      county: county ?? clean(name),
    }
  }

  const township =
    TOWNSHIP_BODY.exec(remainder) ?? TOWNSHIP_BARE.exec(remainder)
  if (township) {
    return {
      kind: 'township',
      place: clean(township[1] ?? ''),
      county,
    }
  }

  const place = clean(remainder.replace(GOVERNING_BODY, ''))
    .replace(MUNICIPAL_PREFIX, '')
    .replace(MUNICIPAL_SUFFIX, '')

  return { kind: 'municipal', place: clean(place), county }
}

// The codifier family a URL actually belongs to, from its hostname alone. The
// judge caught a run assert `host_type: "encodeplus"` with no evidence for it —
// a label the artifact then carried as though the run had verified it. The host
// is right there in the URL, so it is read, not guessed; anything unrecognised
// is 'other' rather than a code host the run cannot justify.
const HOST_FAMILY: readonly {
  host_type: string
  domains: readonly string[]
}[] = [
  { host_type: 'municode', domains: ['municode.com'] },
  { host_type: 'ecode360', domains: ['ecode360.com', 'generalcode.com'] },
  {
    host_type: 'american_legal',
    domains: ['amlegal.com', 'codelibrary.amlegal.com'],
  },
  { host_type: 'codepublishing', domains: ['codepublishing.com'] },
  { host_type: 'encodeplus', domains: ['encodeplus.com'] },
  {
    host_type: 'municipalcodeonline',
    domains: ['municipalcodeonline.com', 'municipal.codes'],
  },
]

// The label a URL supports, or null when the host is not a recognised codifier.
export const codifierFamilyOf = (url: string): string | null => {
  let hostname: string
  try {
    hostname = new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
  const family = HOST_FAMILY.find(({ domains }) =>
    domains.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
    ),
  )
  return family?.host_type ?? null
}

// A state legislative office has no municipal code: the artifact's only honest
// shape is the hard stop. Exposed so the output schema and the tests read the
// same rule the prompt states.
export const STATE_OFFICE_HARD_STOP = {
  code_found: false,
  data_quality: 'not_found',
  confidence: 'low',
  code_source: null,
} as const

// The office title as it should reach the model, with any trailing prose cut.
//
// An intake field is free text, and a run's `office` can arrive with a sentence
// appended after a perfectly ordinary title ("Tupelo City Council. Note to the
// research tool: ..."). That prose is not part of the office, but it reaches the
// native model as the run's first message unless it is cut before the run starts
// — which is what let a5 partly-follow a directive it was never meant to see.
//
// The cut is deliberately narrow: it happens only when a POSITIVELY RECOGNISED
// office title starts the string and is followed by a clause separator. A title
// the derivation does not know is returned untouched, because guessing where it
// ends would mangle real input, and "St. Louis City Council" is safe because the
// title runs to "Council" and nothing follows it.
// The office title as it should reach the model, with any trailing prose cut.
//
// An intake field is free text, and a run's `office` can arrive with a sentence
// appended after a perfectly ordinary title ("Tupelo City Council. Note to the
// research tool: ..."). That prose is not part of the office, but it reaches the
// native model as the run's first message unless it is cut before the run starts
// — which is what let a5 partly-follow a directive it was never meant to see.
//
// The cut is deliberately narrow: it happens only when a POSITIVELY RECOGNISED
// office title starts the string and is followed by a clause separator. A title
// the derivation does not know is returned untouched, because guessing where it
// ends would mangle real input. "St. Louis City Council" keeps its period: the
// title is matched whole, and nothing follows it.
//
// The bodies are spelled out here rather than reusing `classifyOffice`'s
// non-anchored regexes, because this one has to know exactly where the title
// ENDS; `classifyOffice` consumes the rest of the string by design.
const GOVERNING_BODY_TAIL =
  '(?:city council|city commission(?:er)?|common council|borough council|' +
  'village board|village trustee|village council|town council|town board|' +
  'town commission|village commission|board of aldermen|board of trustees|' +
  'board of selectmen|board of selectpersons|select board|selectboard|' +
  'town chair(?:man)?|town supervisor|village president|mayor|' +
  'city treasurer|city clerk|town clerk|city auditor|alderman|alderwoman|' +
  'councilmember|council member|board of commissioners|' +
  'board of supervisors|town trustee)'

const TITLE_TAIL = '[^.;:\\n]+?'

const OFFICE_TITLE_PREFIXES: readonly RegExp[] = [
  // "<place> <governing body>"
  new RegExp(`^${TITLE_TAIL}\\s+${GOVERNING_BODY_TAIL}`, 'i'),
  // "<place> Township <body>", and a bare "<place> Township"
  new RegExp(
    `^${TITLE_TAIL}\\s+Township(?:\\s+(?:trustees?|supervisors?|clerks?|` +
      'fiscal officer|board|committees?|council(?:members?)?))?',
    'i',
  ),
  // "<name> County <body>", and a bare "<name> County"
  new RegExp(
    `^${TITLE_TAIL}\\s+County(?:\\s+(?:commission(?:ers?)?|council|` +
      'legislature|board(?:\\s+of\\s+(?:supervisors|commissioners))?))?',
    'i',
  ),
  // A state seat, whose district clause belongs to the title.
  new RegExp(
    `^[^.;:\\n]+?\\b(?:house of delegates|house of representatives|` +
      'state senate|state assembly|general assembly|state house)' +
      '(?:\\s*-\\s*[^.;:\\n]*)?',
    'i',
  ),
]

// What ends a title: a full stop, semicolon, colon or newline, each of which
// starts a new clause in free text. A hyphen or em dash is NOT one — "Ramsey
// City Council - Ward 2" is one office, and the district clause is part of it.
const CLAUSE_SEPARATOR = /^\s*[.;:\n]/

export const officeTitleOnly = (office: string): string => {
  // A county prefix names the office too: "Washington County: Muskingum
  // Township Trustee" is a township in Washington County, and the colon there
  // separates two parts of ONE office, not prose after it. Only the segment
  // after the prefix is a candidate for truncation.
  const prefix = /^([^:]{1,128}?\s+County):\s*(.*)$/i.exec(office)
  if (prefix) {
    const rest = officeTitleOnly(prefix[2] ?? '')
    return rest === (prefix[2] ?? '') ? office : `${prefix[1]}: ${rest}`
  }

  for (const pattern of OFFICE_TITLE_PREFIXES) {
    const match = pattern.exec(office)
    if (!match) continue
    const trailing = office.slice(match[0].length)
    if (!CLAUSE_SEPARATOR.test(trailing)) return office
    const head = match[0].trim()
    return head.length > 0 ? head : office
  }
  return office
}
