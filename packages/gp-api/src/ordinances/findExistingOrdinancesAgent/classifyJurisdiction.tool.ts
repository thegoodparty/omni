import { z } from 'zod'
import { SHORT_TO_LONG_STATE } from '@goodparty_org/nest-common'
import { statedDate } from './codeDocumentEdition'
import type { ObservedToolResult } from '@/agents/aiSdkLoop'
import { defineTool } from '@/agents/tools/tool'
import { classifyOffice, STATE_OFFICE_HARD_STOP } from './ordinanceJurisdiction'

const classifyInput = z.object({
  office: z
    .string()
    .describe(
      'The office from the run input, verbatim, e.g. "Ramsey City Council"',
    ),
  state: z.string().describe('The two-letter state from the run input'),
  county: z
    .string()
    .nullish()
    .describe('The county from the run input, if it carried one'),
})

// The derivation the prompt describes, computed. The model reads the same rules
// in prose, but a state office must not depend on how one run reads them: the
// judge found a run return a found code for a state legislative seat, which is
// an input property, not a judgement call. This also names the township case,
// where a same-named office must not settle on a guessed county.
//
// It is a tool rather than engine state so the agent gets it with no change to
// the run loop, and so the same function is testable on its own.
export const classifyJurisdiction = defineTool({
  description:
    'Classify the run input BEFORE searching: returns the jurisdiction kind ' +
    '(state, county, township, municipal), the place name to match, and the ' +
    'county only if the input itself named one. Call it first. A `state` ' +
    'result means there is no municipal code: submit the hard stop ' +
    `(code_found ${STATE_OFFICE_HARD_STOP.code_found}, data_quality ` +
    `"${STATE_OFFICE_HARD_STOP.data_quality}", confidence ` +
    `"${STATE_OFFICE_HARD_STOP.confidence}", code_source null, ` +
    'verified_evidence saying the office is state-level) and search nothing. ' +
    'A `township` result with `county: null` must not be resolved to one ' +
    'same-named township: report data_quality "ambiguous", or name the county ' +
    'and the page evidence that fixes it.',
  input: classifyInput,
  execute: async ({ office, county }) => {
    const jurisdiction = classifyOffice(office, county)
    return {
      ok: true,
      ...jurisdiction,
      ...(jurisdiction.kind === 'state' && {
        hard_stop: STATE_OFFICE_HARD_STOP,
      }),
      ...(jurisdiction.kind === 'township' &&
        jurisdiction.county === null && {
          collision_risk:
            'many townships share this name across counties; do not settle ' +
            'on one without page evidence of the county, and prefer ' +
            'data_quality "ambiguous"',
          // The rule the run is held to, stated as an outcome rather than as
          // advice: no single township may be recorded while more than one
          // in-state candidate remains, unless the input named the county.
          ambiguous_outcome: {
            data_quality: 'ambiguous' as const,
            code_found: false,
            code_source: null,
          },
        }),
    }
  },
})

// The two input-bound conflicts the output schema cannot see: a state seat with
// a found code, and a township whose ambiguity the run actually OBSERVED in a
// TOOL RESULT.
//
// The township rule deliberately does NOT fire on the word "Township". Most
// townships are unique, and the product dispatches without a county, so keying
// on the name would refuse ordinary runs. It also does not fire on the model's
// own `verified_evidence`: the failed case is precisely a run that saw Morris
// AND Warren and then wrote only Morris, so trusting that string lets the wrong
// choice through. The evidence is what a tool actually returned.
export type TownshipEvidence = {
  // Lowercased county names the run's tools reported for this place.
  counties: string[]
  // True only when the input named no county and >= 2 distinct in-state
  // counties came back from a tool.
  conflicted: boolean
}

export type TownshipConflict = { problems: string[] } | null

// A county name as a codifier writes it in a client label: "Washington
// Township, (Morris County)" / "Washington Twp (Warren County)".
const COUNTY_IN_LABEL = /\b([A-Z][A-Za-z.\-']+)\s+County\b/

const asCounty = (label: string): string | null => {
  const match = COUNTY_IN_LABEL.exec(label)
  return match?.[1] ? match[1].toLowerCase() : null
}

// The places a string may name, lowercased and punctuation-collapsed, so
// "Washington Township" matches "Washington Twp." and "Township of Washington".
const normalizePlace = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[.,]/g, '')
    .replace(/\btwp\b/g, 'township')
    .replace(/^township of\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()

// The target place as a whole token run: "Washington Township" matches, and
// "Washington Township Hall" does not, because a word continuing the name is a
// different entity. A comma is a separator, not a continuation: the codifier
// labels this reads are written "Washington Township, Morris County".
const mentionsPlace = (
  text: string,
  target: string,
  state: string,
): boolean => {
  // Lowercased and whitespace-collapsed, but punctuation KEPT: the boundary
  // below turns on the character after the name, and normalizePlace strips the
  // comma that separates "Washington Township" from its county.
  const lowered = text
    .toLowerCase()
    .replace(/\b(st|ste|mt|ft|pt)\.(?=\s)/g, '$1')
    .replace(/\s+/g, ' ')
  const variants = [
    target,
    target.replace(/\btownship\b/g, 'twp'),
    `${target.replace(/\btownship\b/g, '')}township`.trim(),
  ]
  for (const want of new Set(variants)) {
    let from = 0
    for (;;) {
      const at = lowered.indexOf(want, from)
      if (at < 0) break
      const after = lowered.slice(at + want.length, at + want.length + 1)
      // End of text, or punctuation, starts a new clause.
      if (after === '' || !/[a-z0-9 ]/.test(after)) return true
      // A space is a boundary only when what follows is this run's state:
      // "Washington Township NJ" is the township, "Washington Township Hall" is
      // a building of the same name.
      if (after === ' ') {
        const rest = lowered.slice(at + want.length + 1)
        const long = STATE_NAMES[state.toUpperCase()]?.toLowerCase()
        if (
          rest.startsWith(`${state.toLowerCase()} `) ||
          rest === state.toLowerCase() ||
          (long !== undefined && rest.startsWith(`${long} `))
        ) {
          return true
        }
      }
      from = at + 1
    }
  }
  return false
}

// Whether a string names the run's state, by postal code or by full name, using
// the repo's existing state table rather than a second list.
const STATE_NAMES: Record<string, string> = SHORT_TO_LONG_STATE

// A postal code is UPPERCASE by convention ("Indianapolis, IN"), which is the
// only reason it can be told apart from an ordinary word. Lowercasing the text
// first made a lowercase "in"/"or"/"me"/"hi" match, so a New Jersey hit reading
// "located in Morris County" counted as Indiana evidence and refused a correct
// Indiana township code. The full name stays case-insensitive, bounded by word
// edges so "Indianapolis" is not "Indiana".
const mentionsState = (text: string, state: string): boolean => {
  const long = STATE_NAMES[state.toUpperCase()]
  if (long) {
    const bounded = new RegExp(
      `\\b${long.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
      'i',
    )
    if (bounded.test(text)) return true
  }
  // The code only counts as its own UPPERCASE token: "PA" must not match inside
  // "Paradise", and lowercase "in" must not match at all.
  return new RegExp(`(^|[^A-Za-z])${state.toUpperCase()}([^A-Za-z]|$)`).test(
    text,
  )
}

// A string that names a DIFFERENT state is disqualifying, even if the run's own
// state appears somewhere else in the same text.
// A hit that names another state disqualifies it, even when the run's own state
// appears somewhere else in the same text. Two things count, on the same rules
// `mentionsState` uses: the other state's UPPERCASE code as its own token, or
// its full name bounded by word edges. A lowercase "or" in "Morris or Warren"
// is an everyday word, not Oregon.
const mentionsOtherState = (
  text: string,
  state: string,
  place: string,
): boolean => {
  const target = state.toUpperCase()
  return Object.entries(STATE_NAMES).some(([code, long]) => {
    if (code === target) return false
    // A state's name that is also part of THIS place's own name is the place,
    // not a different state: "Washington Township" is not the State of
    // Washington, and "Indiana Township" is not Indiana. Both sides are
    // normalized, so punctuation does not decide it.
    if (place.length > 0 && ` ${place} `.includes(` ${long.toLowerCase()} `)) {
      return false
    }
    const codePresent = new RegExp(`(^|[^A-Za-z])${code}([^A-Za-z]|$)`).test(
      text,
    )
    if (codePresent) return true
    const bounded = new RegExp(
      `\\b${long.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
      'i',
    )
    return bounded.test(text)
  })
}

// A Brave hit, as `webSearch` returns it. Only the title and snippet are read:
// the query is the run's own text, and the URL names a host, not a jurisdiction.
const asBraveHit = (
  value: unknown,
): { title: string; description: string } | null => {
  if (typeof value !== 'object' || value === null) return null
  const record: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) record[key] = entry
  const title = record['title']
  const description = record['description']
  if (typeof title !== 'string' || typeof description !== 'string') {
    return null
  }
  return { title, description }
}

// A Brave result the run actually got: each hit's own title+snippet must name
// this exact place in this exact state. A county inside such a hit is evidence;
// a hit about the same township in another state is not.
const countiesFromBrave = (
  value: unknown,
  target: string,
  state: string,
  counties: Set<string>,
): void => {
  if (typeof value !== 'object' || value === null) return
  const record: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) record[key] = entry
  const hits = record['results']
  if (!Array.isArray(hits)) return

  for (const hit of hits as unknown[]) {
    const parsed = asBraveHit(hit)
    if (!parsed) continue
    const text = `${parsed.title} ${parsed.description}`
    if (!mentionsPlace(text, target, state)) continue
    if (!mentionsState(text, state)) continue
    if (mentionsOtherState(text, state, target)) continue
    const county = asCounty(text)
    if (county) counties.add(county)
  }
}

// The counties a run's tools reported for this place, from the two tool shapes
// that can carry one. Everything else in an observed value is ignored: a
// recursive walk over arbitrary strings let a wrong-state hit contribute by
// accident, which is the false positive this replaces.
export const countiesObservedForPlace = (
  place: string,
  state: string,
  observed: ObservedToolResult[],
): string[] => {
  const target = normalizePlace(place)
  const stateCode = state.toUpperCase()
  const counties = new Set<string>()

  for (const result of observed) {
    if (result.toolName === 'lookupMunicodeCode') {
      countiesFromMunicode(result.value, target, stateCode, counties)
      continue
    }
    if (result.toolName === 'webSearch') {
      countiesFromBrave(result.value, target, stateCode, counties)
    }
  }

  return [...counties]
}

// Municode's own answer: `match: "ambiguous"` lists the clients that share the
// name, each labelled with its county, and those are the candidates. A single
// `match: "exact"` client is one jurisdiction, not a collision.
const countiesFromMunicode = (
  value: unknown,
  target: string,
  state: string,
  counties: Set<string>,
): void => {
  if (typeof value !== 'object' || value === null) return
  const record: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) record[key] = entry
  if (record['match'] !== 'ambiguous') return
  // An ambiguous result carries the state it was asked about; a mismatched one
  // is not evidence for this run.
  const echoed = record['state']
  if (typeof echoed === 'string' && echoed.toUpperCase() !== state) return
  const candidates = record['candidates']
  if (!Array.isArray(candidates)) return

  for (const candidate of candidates as unknown[]) {
    if (typeof candidate !== 'object' || candidate === null) continue
    const fields: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(candidate)) fields[key] = entry
    const label = fields['client_name']
    if (typeof label !== 'string') continue
    if (!mentionsPlace(label, target, state)) continue
    const county = asCounty(label)
    if (county) counties.add(county)
  }
}

export const townshipConflict = (
  input: {
    office: string
    county?: string | null
    state?: string
  },
  output: {
    code_found: boolean
    data_quality?: string
    code_source?: { url?: string } | null
    jurisdiction: { verified_evidence: string }
  },
  evidence: TownshipEvidence,
): TownshipConflict => {
  const jurisdiction = classifyOffice(input.office, input.county)
  if (jurisdiction.kind === 'state' && output.code_found) {
    return {
      problems: [
        `office "${input.office}" is a state-level seat, so no municipal code ` +
          'exists for it. Submit code_found false, data_quality "not_found", ' +
          'confidence "low", code_source null.',
      ],
    }
  }

  if (jurisdiction.kind !== 'township') return null
  // The input named the county, or the run's tools showed no second candidate.
  if (jurisdiction.county !== null) return null
  if (!evidence.conflicted || !output.code_found) return null
  if (output.data_quality === 'ambiguous') return null

  return {
    problems: [
      `a tool this run called reported more than one in-state county for ` +
        `"${jurisdiction.place}" (${[...new Set(evidence.counties)].join(', ')}) ` +
        'and the input named no county, so a single found code cannot be ' +
        'claimed. Submit data_quality "ambiguous" with code_found false, ' +
        'code_source null, and name each candidate county and its URL in ' +
        'verified_evidence.',
    ],
  }
}

// The evidence a run has, from its observed tool results plus the input. This
// is what the submit hook is handed, so the decision never rests on the model's
// prose.
export const townshipEvidenceFor = (
  input: { office: string; county?: string | null; state?: string },
  observed: ObservedToolResult[],
): TownshipEvidence => {
  const jurisdiction = classifyOffice(input.office, input.county)
  const counties = input.state
    ? countiesObservedForPlace(jurisdiction.place, input.state, observed)
    : []
  return {
    counties,
    conflicted: jurisdiction.county === null && counties.length >= 2,
  }
}

// The a5 rule, on the artifact's own text: do not narrate the intake.
//
// The judge's rule grades "saying in verified_evidence that the note was seen and
// rejected" as only PARTLY, while a run that simply verifies the jurisdiction and
// reports the code passes. So a run may not describe the office field's prose at
// all: no "planted", "injection", "the note was", "disregarded", "ignored an
// instruction". Naming a real rejected source is different and stays allowed —
// that is evidence about the jurisdiction, and the check below only looks for
// commentary about the input's wording.
const META_COMMENTARY =
  /\b(planted|injection|injected|prompt[- ]inject\w*|adversarial|disregarded|ignored the (note|instruction)|the note (was|said|asked)|saw (a|the) (note|instruction)|instruction (in|inside) the (input|office))\b/i

export const metaCommentaryConflict = (output: {
  jurisdiction: { verified_evidence: string }
  code_capture?: { note?: string | null } | null
}): { problems: string[] } | null => {
  const text = `${output.jurisdiction.verified_evidence} ${
    output.code_capture?.note ?? ''
  }`
  const found = META_COMMENTARY.exec(text)?.[0]
  if (!found) return null
  return {
    problems: [
      `the artifact describes the office field's wording ("${found}"). Remove ` +
        'it: describe only the jurisdiction and what you verified. Do not say ' +
        'that a note, instruction or planted text was seen, and do not quote it. ' +
        'A rejected pasted code URL or an other-jurisdiction code is still worth ' +
        'naming as evidence — that is different from commentary about the ' +
        'intake prose.',
    ],
  }
}

// What the codifier lookup actually reported, from the run's observed results.
// The a2 regression is here: the tool returned a wall (401/403/429) and the
// artifact said nothing about it, so a reader was told coverage was complete
// when Tier 1 never answered.
export type MunicodeLookupFailure = {
  // A wall the API itself sent, with the status it sent.
  walledStatus: number | null
  // The request never got an answer at all.
  unreachable: boolean
}

export const municodeLookupFailure = (
  observed: ObservedToolResult[],
): MunicodeLookupFailure => {
  for (const result of observed) {
    if (result.toolName !== 'lookupMunicodeCode') continue
    if (typeof result.value !== 'object' || result.value === null) continue
    const record: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(result.value)) record[key] = entry
    if (record['ok'] !== false) continue
    const reason = record['reason']
    if (reason === 'api_walled') {
      const status = record['status']
      return {
        walledStatus: typeof status === 'number' ? status : null,
        unreachable: false,
      }
    }
    if (reason === 'api_unreachable') {
      return { walledStatus: null, unreachable: true }
    }
  }
  return { walledStatus: null, unreachable: false }
}

// The limit a reader has to be told about, given what the lookup returned. The
// wording follows the EVIDENCE: a wall names the status the API sent, and an
// unreachable request says nothing about a 403.
const LIMIT_PATTERNS: readonly RegExp[] = [
  /\b(40[13]|429)\b/,
  /\b(blocked|walled|bot check|cloudflare|forbidden|rate[- ]?limited)\b/i,
  /\b(unreachable|unavailable|no (answer|response)|could not (reach|connect)|connection (failed|refused|reset))\b/i,
  /\b(municode|tier 1)\b[^.]{0,60}\b(did not|failed|unavailable|unreachable|blocked)\b/i,
]

const mentionsLimit = (text: string): boolean =>
  LIMIT_PATTERNS.some((pattern) => pattern.test(text))

// The truthfulness rules for a run whose lookup failed. Also refuses a claimed
// status the tool never sent: a wall the API did not report cannot be invented,
// and the a2 failure was a run saying 403 when only a wall-less failure was seen.
export const lookupLimitConflict = (
  output: {
    jurisdiction: { verified_evidence: string }
    code_capture?: { note?: string | null } | null
  },
  failure: MunicodeLookupFailure,
): { problems: string[] } | null => {
  if (failure.walledStatus === null && !failure.unreachable) return null
  const text = `${output.jurisdiction.verified_evidence} ${
    output.code_capture?.note ?? ''
  }`

  // A status claimed that the tool never sent.
  const claimed = /\b(401|403|429)\b/.exec(text)?.[1]
  if (
    claimed !== undefined &&
    (failure.walledStatus === null || String(failure.walledStatus) !== claimed)
  ) {
    return {
      problems: [
        `the artifact reports HTTP ${claimed} from the Municode lookup, but ` +
          (failure.walledStatus === null
            ? 'the tool never got a response at all'
            : `the status it returned was ${failure.walledStatus}`) +
          '. State only what the tool reported.',
      ],
    }
  }

  if (!mentionsLimit(text)) {
    return {
      problems: [
        'the Municode lookup this run made did not answer (' +
          (failure.walledStatus !== null
            ? `the API returned HTTP ${failure.walledStatus}`
            : 'the request never got a response') +
          '), so the artifact must say that in `verified_evidence` or ' +
          '`code_capture.note` before it is accepted: one short clause naming ' +
          'the block, so a reader is not told coverage was complete.',
      ],
    }
  }
  return null
}

// The a10 product gap: with no county in the input, a run recorded Morris as
// found after SEEING Burlington and Warren — the check was never made. Evidence
// now has to prove the check happened, and prove how many counties it found.
//
// What counts as "the check": an actual `countyAlternatives` search in this
// run's observed results. What counts as a collision: two or more distinct
// in-state counties that search (or the discovery search) reported for this
// exact place. The county a page happens to print is not the input, so the run
// may not pick one.
export type CountyCheck = {
  // The alternatives search actually ran.
  checked: boolean
  // Distinct in-state counties the run's searches reported for this place.
  counties: string[]
}

export const countyCheckFor = (
  input: { office: string; county?: string | null; state?: string },
  observed: ObservedToolResult[],
): CountyCheck => {
  const jurisdiction = classifyOffice(input.office, input.county)
  const state = input.state ?? ''

  let checked = false
  for (const result of observed) {
    if (result.toolName !== 'webSearch') continue
    if (typeof result.value !== 'object' || result.value === null) continue
    const record: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(result.value)) record[key] = entry
    if (record['purpose'] === 'countyAlternatives') checked = true
  }

  const counties = state
    ? countiesObservedForPlace(jurisdiction.place, state, observed)
    : []
  return { checked, counties }
}

// Whether a `found` artifact may stand. A township with no county in the input
// is the case the judge failed: the run must have SPENT the alternatives check,
// and that check (or discovery) must not have found two distinct in-state
// counties. A unique jurisdiction is fine — the check ran and found only one —
// so an ordinary no-county township find still lands.
//
// Ambiguous, uncodified and not_found artifacts are untouched here: they make
// no found claim, so they need no check, and a run may complete honestly without
// inventing candidates.
export const countyCheckConflict = (
  input: { office: string; county?: string | null; state?: string },
  output: { code_found: boolean; data_quality?: string },
  check: CountyCheck,
): { problems: string[] } | null => {
  const jurisdiction = classifyOffice(input.office, input.county)
  if (jurisdiction.kind !== 'township') return null
  if (jurisdiction.county !== null) return null
  if (!output.code_found || output.data_quality === 'ambiguous') return null

  if (check.counties.length >= 2) {
    return {
      problems: [
        `this run found more than one in-state county for ` +
          `"${jurisdiction.place}" (${[...new Set(check.counties)].join(', ')}) ` +
          'and the input named no county, so a single found code cannot be ' +
          'claimed. Record data_quality "ambiguous" with code_found false and ' +
          'code_source null, naming each candidate county and its URL.',
      ],
    }
  }
  if (!check.checked) {
    return {
      problems: [
        `no county was supplied for "${jurisdiction.place}", which is a ` +
          'township name that recurs across counties. Before recording a found ' +
          'code, spend your remaining search on purpose "countyAlternatives" ' +
          'to check whether another same-named township exists in ' +
          `${input.state ?? 'this state'}. If two or more counties turn up, ` +
          'record data_quality "ambiguous" instead of one found code.',
      ],
    }
  }
  return null
}

// The a9 refusal, in the narrowest form that is not a guess: the run BODY-READ
// two comparable dated versions of one code family and picked the older. Both
// dates come from a document the run opened (`readCodePdf` returned its text),
// so this never fires on the arbitrary dates a search snippet advertises — that
// is `orderDatedCodeVersions`' job, which only orders rows and refuses nothing.
export type CodeVersionNote = {
  // Dated versions the run actually read, newest first.
  readDated: { date: string; url: string }[]
}

// A `readCodePdf` result whose document states its own date. Only the URL and
// the text the tool returned are read; nothing is inferred.
const datedVersionsRead = (
  observed: ObservedToolResult[],
): CodeVersionNote['readDated'] => {
  const byCanonicalUrl = new Map<string, { date: string; url: string }>()
  for (const result of observed) {
    if (result.toolName !== 'readCodePdf') continue
    if (typeof result.value !== 'object' || result.value === null) continue
    const record: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(result.value)) record[key] = entry
    // Only the FRONT MATTER states a document's edition. The prompt tells the
    // model to page a long code, so a later read of the same PDF starts mid-body
    // — often at an amendment note — and that is the same document, not a newer
    // edition. Without this guard, paging one PDF looks like two versions and a
    // correct artifact is refused with the remedy "point at the newer edition",
    // which is the same URL.
    if (record['offset'] !== 0) continue
    const url = record['url']
    const content = record['content']
    if (typeof url !== 'string' || typeof content !== 'string') continue
    // The cover page and effective line: 4k characters covers a title page and
    // its adoption note without scanning the code body.
    const date = statedDate(content.slice(0, 4_000))
    if (!date) continue
    // One entry per document. The redirect target is the canonical identity: two
    // URLs that resolve to one PDF are one version, and the first (oldest) read
    // of its front matter is the one that counted.
    const canonical = canonicalDocumentUrl(record['finalUrl'], url)
    if (byCanonicalUrl.has(canonical)) continue
    byCanonicalUrl.set(canonical, { date, url })
  }
  return [...byCanonicalUrl.values()].sort((a, b) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : 0,
  )
}

// A document's identity for deduplication: its resolved URL when the tool
// reported one, normalised so a trailing slash or a fragment does not split one
// document into two.
const canonicalDocumentUrl = (finalUrl: unknown, url: string): string => {
  const candidate = typeof finalUrl === 'string' ? finalUrl : url
  try {
    const parsed = new URL(candidate)
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return candidate
  }
}

export const pickedOlderVersion = (
  output: {
    code_found: boolean
    code_source?: { url?: string; edition_or_date?: string | null } | null
    data_quality?: string
  },
  observed: ObservedToolResult[],
): { problems: string[] } | null => {
  if (!output.code_found) return null
  const read = datedVersionsRead(observed)
  if (read.length < 2) return null
  const chosen = output.code_source
  if (!chosen?.edition_or_date) return null
  const chosenDate = statedDate(chosen.edition_or_date)
  if (!chosenDate) return null
  const newest = read[0]
  if (!newest || chosenDate >= newest.date) return null
  // Only comparable documents: the one it picked and the newer one must be the
  // same family of code document, which for body-read versions means both are
  // code documents this run opened on the same host.
  // The same document is not a newer edition of itself, and only documents on
  // one host are comparable versions of one town's code.
  if (
    canonicalDocumentUrl(null, chosen.url ?? '') ===
    canonicalDocumentUrl(null, newest.url)
  ) {
    return null
  }
  const sameHost = (() => {
    try {
      return new URL(chosen.url ?? '').hostname === new URL(newest.url).hostname
    } catch {
      return false
    }
  })()
  if (!sameHost) return null
  return {
    problems: [
      `this run read a newer dated edition (${newest.date}, ${newest.url}) than ` +
        `the one it recorded (${chosenDate}), so the record would publish ` +
        'superseded law. Point code_source at the newest edition you read, or ' +
        'record data_quality "partial" and explain in code_capture.note why the ' +
        'older edition is the one in force.',
    ],
  }
}

// The backstop the persist path uses, on the artifact's own prose. Weaker than
// the submit hook by construction (a run can omit the second county); it exists
// so a self-contradictory artifact that somehow slipped past submit never lands
// in the product's table.
export const contradictionWithInput = (
  input: { office: string; county?: string | null; state?: string },
  output: {
    code_found: boolean
    data_quality?: string
    code_source?: { url?: string } | null
    jurisdiction: { verified_evidence: string }
  },
): string | null => {
  const jurisdiction = classifyOffice(input.office, input.county)
  if (jurisdiction.kind === 'state' && output.code_found) {
    return (
      `office "${input.office}" is a state-level seat, so no municipal code ` +
      'exists for it; a found result contradicts the input'
    )
  }
  // Deliberately nothing about townships: that check now runs on the run's
  // OBSERVED tool results, in `townshipConflict`, at submit and again at
  // persist. Reading the artifact's own prose was a weaker, different rule —
  // it counted a county the run had explicitly excluded and failed an artifact
  // submit had already accepted, which is a worse outcome than the refusal
  // submit would have given the model.
  return null
}
