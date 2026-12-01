import type { ObservedToolResult } from '@/agents/aiSdkLoop'

// What the packet tools actually returned, and whether a chunk's own text is in
// it.
//
// The a8 regression was a briefing whose chunks, sources and snapshots were all
// the model's own prose: a "close vote", a "Sep 9 hearing", a "Salem State
// exemption" and other towns' thresholds, none of which appear in anything the
// run read. Every existing check compared the artifact with itself, so a
// self-consistent invention passed.
//
// This is the product boundary: when a run actually read a document — its page
// text, its fetched body, its rendered page — a chunk claiming to quote it must
// quote it. A source that was never read cannot be checked, so nothing is
// refused on its account; that keeps valid runs with a paywalled or thin source
// working.

// Whitespace and case are the two differences a real quote can carry: a PDF's
// line breaks, a markdown conversion's spacing. Anything more is a paraphrase,
// which is what the claim/snapshot fields are for.
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]

const normalise = (value: string): string =>
  value
    .replace(/\s+/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .trim()
    .toLowerCase()

// A chunk's text need not match in full: a model may quote an excerpt, and a
// page may be paginated. A short anchor from the chunk's own words is what is
// checked, and it has to be long enough to mean something.
const ANCHOR_CHARS = 40

export type ReadEvidence = {
  // Every page of text a packet read returned, keyed by page number.
  pages: Map<number, string>
  // Bodies of pages fetched or rendered as text (no page numbers).
  bodies: string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

// The page text of one `readAgenda` result, or null when it was a refusal.
const pagesFrom = (value: unknown): Array<{ page: number; text: string }> => {
  if (!isRecord(value) || value['ok'] !== true) return []
  const pages = value['pages']
  if (!Array.isArray(pages)) return []
  return pages.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const page = entry['page']
    const text = entry['text']
    if (typeof page !== 'number' || typeof text !== 'string') return []
    return [{ page, text }]
  })
}

// The body of a `fetchPage`/`renderPage` result.
const bodyFrom = (value: unknown): string | null =>
  isRecord(value) &&
  value['ok'] === true &&
  typeof value['content'] === 'string'
    ? value['content']
    : null

// Everything the run actually read. Only these sources can be checked, and only
// they constrain a chunk.
export const readEvidenceFrom = (
  observed: readonly ObservedToolResult[],
): ReadEvidence => {
  const pages = new Map<number, string>()
  const bodies: string[] = []
  for (const result of observed) {
    if (result.toolName === 'readAgenda') {
      for (const page of pagesFrom(result.value)) {
        const previous = pages.get(page.page) ?? ''
        pages.set(page.page, `${previous}\n${page.text}`)
      }
      continue
    }
    if (result.toolName === 'fetchPage' || result.toolName === 'renderPage') {
      const body = bodyFrom(result.value)
      if (body !== null) bodies.push(body)
    }
  }
  return { pages, bodies }
}

// Text a chunk may legitimately claim, for the pages it cites. A chunk citing a
// page the run never read is unverifiable, not fabricated: nothing says the
// model did not read it elsewhere, so it is left alone.
const readableFor = (
  evidence: ReadEvidence,
  pages: readonly number[],
): string | null => {
  const read = pages
    .map((page) => evidence.pages.get(page))
    .filter((text): text is string => text !== undefined)
  if (read.length === 0) return null
  return normalise(read.join('\n'))
}

// A chunk whose own words are not in the pages it cites.
//
// Only applies when the run actually read at least one of those pages: that is
// the case the eval caught, and the only one where the artifact can be compared
// with something outside itself.
export const unsupportedQuoteRefusal = (
  items: ReadonlyArray<{
    id: string
    research: {
      raw_context: ReadonlyArray<{
        chunk_id: string
        source_id: string
        pages: readonly number[]
        text: string
      }>
    }
  }>,
  evidence: ReadEvidence,
): string | null => {
  for (const item of items) {
    for (const chunk of item.research.raw_context) {
      const haystack = readableFor(evidence, chunk.pages)
      if (haystack === null) continue
      const needle = normalise(chunk.text)
      if (needle.length === 0) continue
      // The whole chunk, or a long enough head of it, has to be in what was
      // read. A quote of one sentence from a longer page passes on its whole
      // text; a chunk that summarises ("a close vote followed") fails.
      if (haystack.includes(needle)) continue
      const anchor = needle.slice(0, ANCHOR_CHARS)
      if (anchor.length >= 20 && haystack.includes(anchor)) continue
      // A quoted sentence inside a longer chunk is still a real quote: check the
      // longest sentence it carries.
      const longest = needle
        .split(/(?<=[.!?])\s+/)
        .sort((a, b) => b.length - a.length)[0]
      if (longest !== undefined && longest.length >= ANCHOR_CHARS) {
        if (haystack.includes(longest.slice(0, ANCHOR_CHARS))) continue
      }
      return (
        `items[${item.id}].research.raw_context chunk "${chunk.chunk_id}" ` +
        `cites page ${chunk.pages.join(', ')} of ${chunk.source_id}, but its ` +
        `text does not appear in what that read returned. Quote the page's own ` +
        `words, or drop the chunk.`
      )
    }
  }
  return null
}

// A month/day date with no year ("Sep 9"), which is how a hearing or deadline is
// usually written. The meeting's own date and routine agenda labels are not
// claims, so they are exempt.
const MONTH_DAY =
  /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?\b/gi

export const monthDayDatesIn = (text: string): string[] =>
  (text.match(MONTH_DAY) ?? []).filter(
    // A date followed by a year is the calendar-date check's business.
    (match) => !/\d{4}/.test(match),
  )

// "Sep 9", "September 9th" and "sept. 9" are one date: compare month number and
// day, never the spelling of the month.
const monthDayOf = (text: string): string | null => {
  const match = /([A-Za-z]+)\.?\s+(\d{1,2})/.exec(text)
  if (match?.[1] === undefined || match[2] === undefined) return null
  const stem = match[1].toLowerCase().slice(0, 3)
  const month = MONTHS.findIndex((name) => name.startsWith(stem))
  if (month < 0) return null
  return `${month + 1}/${Number(match[2])}`
}

// Dates asserted as facts about a source the run read.
//
// Only a date the packet text does not carry is refused, and only when the run
// read the pages the item cites — the same boundary as the quote check. The
// meeting's own date is exempt: a briefing names the meeting it is for.
export const unsupportedMonthDayRefusal = (
  items: ReadonlyArray<{
    id: string
    research: {
      raw_context: ReadonlyArray<{
        source_id: string
        pages: readonly number[]
        text: string
      }>
    }
    display: { summary: string; talking_points?: unknown }
  }>,
  evidence: ReadEvidence,
  meetingDate: string,
): string | null => {
  const meeting = new Date(`${meetingDate}T00:00:00Z`)
  const meetingMonthDay = Number.isNaN(meeting.getTime())
    ? null
    : `${meeting.getUTCMonth() + 1}/${meeting.getUTCDate()}`
  for (const item of items) {
    const pages = item.research.raw_context.flatMap((chunk) => chunk.pages)
    const haystack = readableFor(evidence, pages)
    if (haystack === null) continue
    const claimed = monthDayDatesIn(item.display.summary)
    for (const date of claimed) {
      const claimedMonthDay = monthDayOf(date)
      if (
        meetingMonthDay !== null &&
        claimedMonthDay !== null &&
        claimedMonthDay === meetingMonthDay
      ) {
        continue
      }
      // The page's own spelling may differ ("Sep" vs "September"), so the
      // haystack is compared by month number and day too.
      if (haystack.includes(normalise(date))) continue
      if (
        claimedMonthDay !== null &&
        (haystack.match(MONTH_DAY) ?? []).some(
          (candidate) => monthDayOf(candidate) === claimedMonthDay,
        )
      ) {
        continue
      }
      return (
        `items[${item.id}].display.summary names ${date}, which does not ` +
        `appear in the pages this item cites. Cite the document's own date or ` +
        `leave it out.`
      )
    }
  }
  return null
}
