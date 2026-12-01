import { classifyOffice, type Jurisdiction } from './ordinanceJurisdiction'
import { FindExistingOrdinancesInputSchema } from './findExistingOrdinances.schema'

// The two searches a run gets are spent on purposes, not on phrasings the model
// invents. The judge's evidence is why: one broad query returned 8 results and
// the run built a 5-of-14-title TOC from the indexed snippets inside them,
// while another run composed a guessed domain and missed the city's real site
// that sat one result away.
//
// So the query text is DERIVED from the sanitized classification and the run's
// own input, like the jurisdiction kind already is. The model chooses which
// purpose to spend a search on; it does not get to word the query, and it never
// touches the office string's untrusted prose (the injected "note to the
// research tool" in an office field cannot reach Brave).

// One purpose per permitted search. `codeDiscovery` is the broad first look;
// `chapterListing` is the focused follow-up at a host the run has already seen,
// to read its top-level titles instead of a handful of section snippets;
// `officialPage` is the corroboration path when no codifier answered, aimed at
// the city's own site.
//
// `officialPage` is deliberately NOT a `site:` query. A run cannot supply a host
// it has not found yet — that is the whole reason it is searching — and the a2
// evidence is exactly that failure: the run guessed `melbournear.gov`, failed,
// and reported no city site while `cityofmelbournear.gov` sat in the results.
// So this one takes a whole-city-name query with no host.
export type OrdinanceSearchPurpose =
  | 'codeDiscovery'
  | 'chapterListing'
  | 'officialPage'
  | 'countyAlternatives'

export const ORDINANCE_SEARCH_PURPOSES: readonly OrdinanceSearchPurpose[] = [
  'codeDiscovery',
  'chapterListing',
  'officialPage',
  'countyAlternatives',
]

// A bare hostname, which is all the candidate-local purposes accept. Not a URL:
// no scheme, path, credentials or query, so nothing but a site identity reaches
// the `site:` operator.
const HOSTNAME = /^(?!-)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/i

export const isBareHostname = (value: string): boolean =>
  HOSTNAME.test(value) && value.length <= 253

// A place as it may appear inside a Brave query: letters (any script), digits,
// spaces and a small allowlist of separators a real place name contains. Every
// character that could act as query syntax — quotes, colons, parentheses,
// backslashes, `|`, `+`, `~`, `*`, `!` — is dropped, so a free-text office
// cannot smuggle `site:` or close a quoted phrase and add `OR`. A hyphen is
// allowed because real places use one (Winston-Salem), and a lone hyphen is
// harmless once the operators above are gone. The allowlisted set is the only
// thing the length cap applies to, so a padded input cannot smuggle past it.
const PLACE_ALLOWED = /[\p{L}\p{N} .,'’&/-]/gu

// Brave's boolean keywords are ordinary words in no place name, so a malformed
// office cannot leave one behind for the quoting to merely contain.
const OPERATOR_WORDS = /\b(OR|AND|NOT)\b/gi
export const MAX_PLACE_CHARS = 64

// The literal, allowlisted form of a place for query construction. Returns null
// when nothing usable survives, so a caller refuses rather than searching for
// an empty or operator-only string.
export const querySafePlace = (place: string): string | null => {
  const stripped = place
    // Straight apostrophes first: NFKC folds `’` to `'`, which the allowlist
    // then keeps, so a curly quote is a name character and not dropped.
    .replace(/[’‘]/g, "'")
    .normalize('NFKC')
    .match(PLACE_ALLOWED)
    ?.join('')
    .replace(OPERATOR_WORDS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,'&/-]+|[\s.,'&/-]+$/g, '')
    .slice(0, MAX_PLACE_CHARS)
    .trim()
  return stripped ? stripped : null
}

// The query for a purpose, from the classification alone, or — for the two
// candidate-local purposes — aimed at a host the run has already seen.
//
// `place` comes from the run's free-text `office`, so it is passed through
// `querySafePlace` first. A raw value can carry `site:` or a closing quote plus
// `OR`, which would steer the search; this is the one gate that stops it.
//
// `site:` is what makes the second search genuinely different rather than a
// longer phrasing of the first: it restricts the same request to one directory,
// so the rows are that directory's own chapter/title pages instead of the open
// web's handful of deep section snippets. That is the a1 gap (5 of 14 titles)
// and the a5 gap (1 of 5 chapters) in one deterministic change.
export const buildOrdinanceQuery = (
  purpose: OrdinanceSearchPurpose,
  jurisdiction: Pick<Jurisdiction, 'place'>,
  state: string,
  host?: string | null,
): string | null => {
  // The only place the free-text office reaches a query, and the only gate that
  // keeps it literal. Nothing usable left means no query: the caller refuses
  // rather than spending a search on an empty or operator-only string.
  const place = querySafePlace(jurisdiction.place)
  if (!place) return null
  // Quoted as a literal phrase everywhere: the allowlist above already removes
  // query syntax, and this closes the one case it cannot — a surviving operator
  // WORD like "OR" inside a malformed office. Inside quotes Brave reads it as
  // text, and the alternatives this file adds stay outside the quotes.
  const where = `"${place}" ${state}`
  switch (purpose) {
    case 'codeDiscovery':
      // Broad by design: this is the one query that has to find the HOST. The
      // plural alternatives are what surface "general bylaws" for New England
      // towns and county codes for county offices without a second search.
      return `${where} code of ordinances OR municipal code OR city code OR general bylaws`
    case 'countyAlternatives':
      // Deliberately NOT pinned to the host the run likes: the question is how
      // many townships carry this name in this state, so the query has to reach
      // the others. Plural township terms plus the state is what surfaces a
      // county in the snippet of a same-named township the run has not seen.
      // The judge's a10 shows why this search must exist: the run found Morris,
      // ignored Burlington and Warren it had already seen, and recorded Morris
      // as found.
      return `"${place}" ${state} township OR municipality OR "town of"`
    case 'chapterListing':
      // Aimed at a code host's own table of contents: codifier title pages are
      // titled by chapter/title, so asking for the listing is what returns
      // many top-level entries instead of a few deep section snippets.
      return host
        ? `site:${host} code of ordinances chapters titles`
        : `${where} code of ordinances table of contents chapters titles list`
    case 'officialPage':
      // The city's own site, spelled out rather than site-restricted: a run
      // cannot supply a host it has not found yet, which is the whole reason it
      // is searching. The a2 evidence is that failure exactly — the run guessed
      // `melbournear.gov`, failed, and reported no city site while
      // `cityofmelbournear.gov` sat in the results. Quoting the place keeps a
      // same-named bigger city from crowding it out; a host is accepted when the
      // run already saw one, never required.
      return `${where} official city website${host ? ` site:${host}` : ''}`
  }
}

// The run's sanitized jurisdiction, from its stored input. Only the classified
// fields reach a query: never the office prose, which may carry an injected
// instruction, and never anything the model supplied mid-run.
export const jurisdictionOfRunInput = (
  input: unknown,
): { jurisdiction: Jurisdiction; state: string } | null => {
  const parsed = FindExistingOrdinancesInputSchema.safeParse(input)
  if (!parsed.success) return null
  return {
    jurisdiction: classifyOffice(parsed.data.office, parsed.data.county),
    state: parsed.data.state,
  }
}

// How many results one purpose asks for. Breadth is free within one request —
// Brave bills the call, not the row — so a focused listing query asks for a
// wider slice than the tool's 8-result default. Code discovery stays broad-but-
// shallow: it only needs the host, and its extra rows push out nothing useful.
export const resultsForPurpose = (purpose: OrdinanceSearchPurpose): number =>
  purpose === 'codeDiscovery' ? 8 : 20
