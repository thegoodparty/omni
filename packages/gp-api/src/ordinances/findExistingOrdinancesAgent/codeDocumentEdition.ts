// Which of two published code documents is the CURRENT one.
//
// The judge's a9 evidence: a run found a town's November 2024 General Bylaws and
// its June 2026 General Bylaws on the same host and recorded the 2024 one as
// `ok`. Both were readable, both had a real TOC, and the record claimed current
// law from a superseded edition. Readability and completeness do not rank
// versions; an explicit date does.
//
// So a version is ranked by the date it STATES — in its link text, or in the
// PDF's own front matter — never by anything inferred. A URL's document id
// (`View/87221`) is an opaque handle: two versions on one host can have any ids
// in any order, so it is not a signal and is never read. When no candidate
// states a date, nothing is ranked and nothing may be called current.

const MONTHS =
  'january|february|march|april|may|june|july|august|september|october|november|december'

// "June 15, 2026", "15 June 2026", "June 2026", "2026-06-15", "6/15/2026".
// Ordered so a full date wins over a month-only form, and BOTH a month and a
// year are required: a bare "June" says nothing about which year's edition this
// is, and a bare "2025" says nothing about which of that year's editions.
const DATE_PATTERNS: readonly RegExp[] = [
  new RegExp(`\\b(${MONTHS})\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'i'),
  new RegExp(`\\b(\\d{1,2})\\s+(${MONTHS})\\s+(\\d{4})\\b`, 'i'),
  new RegExp(`\\b(\\d{4})-(\\d{2})-(\\d{2})\\b`),
  new RegExp(`\\b(\\d{1,2})/(\\d{1,2})/(\\d{4})\\b`),
  new RegExp(`\\b(${MONTHS})\\s+(\\d{4})\\b`, 'i'),
]

const MONTH_INDEX: Record<string, number> = Object.fromEntries(
  MONTHS.split('|').map((name, index) => [name, index + 1]),
)

const two = (value: number): string => String(value).padStart(2, '0')

// A calendar day as `yyyy-MM-dd`, or null when the text states no usable date.
export const statedDate = (text: string): string | null => {
  for (const pattern of DATE_PATTERNS) {
    const match = pattern.exec(text)
    if (!match) continue
    const parts = match.slice(1).filter((part) => part !== undefined)
    const [first, secondPart, third] = parts
    if (first === undefined) continue
    const month = MONTH_INDEX[first.toLowerCase()]
    if (month !== undefined) {
      const day = third === undefined ? 1 : Number(secondPart)
      const year = Number(third ?? secondPart)
      if (!Number.isFinite(year) || year < 1900 || year > 2200) continue
      if (!Number.isFinite(day) || day < 1 || day > 31) continue
      return `${year}-${two(month)}-${two(day)}`
    }
    const secondMonth = MONTH_INDEX[secondPart?.toLowerCase() ?? '']
    if (secondMonth !== undefined && third !== undefined) {
      const day = Number(first)
      const year = Number(third)
      if (!Number.isFinite(year) || year < 1900 || year > 2200) continue
      if (!Number.isFinite(day) || day < 1 || day > 31) continue
      return `${year}-${two(secondMonth)}-${two(day)}`
    }
    const numbers = parts.map(Number)
    if (numbers.some((value) => !Number.isFinite(value))) continue
    const [a, b, c] = numbers
    if (a === undefined || b === undefined || c === undefined) continue
    const [year, month2, day2] = a > 1900 ? [a, b, c] : [c, a, b]
    if (year < 1900 || year > 2200) continue
    if (month2 < 1 || month2 > 12 || day2 < 1 || day2 > 31) continue
    return `${year}-${two(month2)}-${two(day2)}`
  }
  return null
}

// The code-document families a town posts as versions of one body of law. Only
// two hits in the SAME family on the SAME host are comparable: a "General
// Bylaws" 2024 and a "Zoning Bylaw" 2026 are different documents, and ranking
// them against each other would be exactly the invention this avoids.
const CODE_FAMILY_PATTERNS: readonly { family: string; pattern: RegExp }[] = [
  { family: 'bylaws', pattern: /\b(bylaws?|by-laws?)\b/i },
  {
    family: 'code',
    pattern:
      /\b(code of ordinances|municipal code|city code|town code|village code|codified ordinances|general code)\b/i,
  },
]

const familyOf = (title: string): string | null =>
  CODE_FAMILY_PATTERNS.find((entry) => entry.pattern.test(title))?.family ??
  null

// A government host. The point is to rank versions a TOWN publishes, not to
// re-rank a codifier's search rows, whose own ordering is already the
// resolution order the prompt works.
const isGovernmentHost = (url: string): boolean => {
  try {
    return /\.(gov|us)$/.test(new URL(url).hostname.toLowerCase())
  } catch {
    return false
  }
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

// A version a search result advertises, when it is a dated code document on a
// government host.
type DatedVersion = { date: string; family: string; host: string }

const datedVersionOf = (hit: {
  url: string
  title: string
  description: string
}): DatedVersion | null => {
  if (!isGovernmentHost(hit.url)) return null
  const host = hostOf(hit.url)
  const family = familyOf(hit.title)
  if (!host || !family) return null
  // The title is the publisher's own label; the snippet is a search engine's
  // excerpt and may quote an unrelated date. Only the title dates a version.
  const date = statedDate(hit.title)
  return date ? { date, family, host } : null
}

// Reorders a search result list so that, WITHIN one host and one family, the
// explicitly dated versions appear newest first. Every other row keeps its
// position, and no row is dropped: the model still sees the whole list, it just
// meets the current edition before the superseded ones, so the two documents it
// may read are the right ones to compare.
export const orderDatedCodeVersions = <
  T extends { url: string; title: string; description: string },
>(
  hits: T[],
): T[] => {
  const dated = hits.map(datedVersionOf)
  const slots = dated.flatMap((entry, index) => (entry ? [index] : []))
  if (slots.length < 2) return hits

  const rows = slots.map((index) => ({ index, version: dated[index]! }))
  // Group by host+family; sort each group newest first, then write the sorted
  // rows back into the very slots the dated rows occupied.
  const groups = new Map<string, typeof rows>()
  for (const row of rows) {
    const key = `${row.version.host}|${row.version.family}`
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  const ordered = [...hits]
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const sorted = [...group].sort((a, b) =>
      a.version.date < b.version.date
        ? 1
        : a.version.date > b.version.date
          ? -1
          : 0,
    )
    group.forEach((slot, i) => {
      ordered[slot.index] = hits[sorted[i]!.index]!
    })
  }
  return ordered
}

// A predictable phrase a town uses when its own page designates one copy as the
// current one ("Current General Bylaws", "in effect"). This is STATED evidence
// the run read, not a mechanical check, so it only ever lets an artifact say
// "ok" without a date; it can never make a dated choice for the run.
const CURRENT_COPY_MARKER =
  /\bcurrent\b[^.;]{0,40}?\b(edition|version|code|bylaws?|copy)\b|\b(edition|version|code|bylaws?|copy)\b[^.;]{0,20}?\((current|in effect)\)|\b(currently in effect|as amended through)\b/i

export const marksCurrentCopy = (text: string): boolean =>
  CURRENT_COPY_MARKER.test(text)
