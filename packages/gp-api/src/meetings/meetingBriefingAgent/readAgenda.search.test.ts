import { describe, expect, it, vi } from 'vitest'
import {
  MAX_SEARCHES_PER_RUN,
  chargeSearch,
  resetAgendaPacketCache,
} from './agendaPacketCache'
import { readAgenda } from './readAgenda.tool'
import { readEvidenceFrom, unsupportedQuoteRefusal } from './packetEvidence'

// A 278-page packet, the Hendersonville shape that ran past the hour.
//
// The pages are tiny and mostly irrelevant: what made the real run slow was the
// number of pages, not their size, because a packet was read 8 pages at a time.
// Twenty-six calls of trivial text reproduces the round-trip cost while keeping
// the fixture readable.
const TOTAL_PAGES = 278
const ITEM_PAGE = 214
const ITEM_HEADING = 'Ordinance 2025-14 leaf blower seasonal restrictions'
const ITEM_TEXT = `${ITEM_HEADING}. Section 1. Chapter 90 of the city code is amended to prohibit the use of gas-powered leaf blowers between May 1 and September 30 of each year.`

const packetPages = (): Map<number, string> => {
  const pages = new Map<number, string>()
  for (let page = 1; page <= TOTAL_PAGES; page++) {
    pages.set(
      page,
      page === ITEM_PAGE
        ? ITEM_TEXT
        : `Page ${page}. Routine correspondence and consent items.`,
    )
  }
  return pages
}

// The tool's `execute` reached directly, with the packet parse injected. This is
// the page-addressed tool the loop calls, not a re-implementation of it.
const PACKET_URL = 'https://city.gov/packet.pdf'

const execute = readAgenda.execute as unknown as (
  input: { url?: string; find?: string; pages?: number[] },
  ctx: { runId: string },
) => Promise<Record<string, unknown>>

vi.mock('./agendaPacketCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agendaPacketCache')>()
  return {
    ...actual,
    parsedPacket: async () => ({
      ok: true,
      parsed: { total: TOTAL_PAGES, pageText: packetPages() },
    }),
  }
})

describe('a 278-page packet is searched, not scanned', () => {
  it('finds the item page without returning any page body', async () => {
    const result = await execute(
      { url: PACKET_URL, find: 'leaf blower seasonal restrictions' },
      { runId: 'run-search' },
    )

    expect(result['ok']).toBe(true)
    expect(result['totalPages']).toBe(TOTAL_PAGES)
    const hits = result['hits'] as { page: number; excerpt: string }[]
    expect(hits.map((hit) => hit.page)).toEqual([ITEM_PAGE])
    expect(hits[0]?.excerpt).toContain('leaf blower seasonal restrictions')
    expect(result['nextPages']).toEqual([ITEM_PAGE])
    // A search returns no page body: there is no `pages` array for the evidence
    // check to ground a chunk from, and the excerpt is a pointer, not a quote.
    expect(result['pages']).toBeUndefined()
    for (const hit of hits) expect(hit.excerpt.length).toBeLessThanOrEqual(120)
  })

  it('costs one small result where scanning costs 35 calls', async () => {
    const search = await execute(
      { url: PACKET_URL, find: 'leaf blower seasonal restrictions' },
      { runId: 'run-cost' },
    )
    const scanned = await execute(
      { url: PACKET_URL, pages: [ITEM_PAGE] },
      { runId: 'run-cost' },
    )

    const searchBytes = JSON.stringify(search).length
    const scanBytes = JSON.stringify(scanned).length
    // One page read is the evidence; the search is a pointer to it and smaller.
    expect(searchBytes).toBeLessThan(scanBytes)
    expect(searchBytes).toBeLessThan(1_000)
    // The whole packet read 8 pages at a time is this many calls. On a real
    // packet each one carries up to 30k characters of page text; this fixture's
    // pages are deliberately tiny, so the call count is the honest measure.
    expect(Math.ceil(TOTAL_PAGES / 8)).toBe(35)
    // The result does not grow with the packet: one hit, one pointer.
    expect((search['hits'] as unknown[]).length).toBe(1)
    expect((search['nextPages'] as unknown[]).length).toBe(1)
  })

  it('still grounds a late page when it reads it', async () => {
    // The point of searching: a page deep in the packet is read, and the chunk
    // quoting it passes the evidence check. A scan that stops early could not.
    const found = await execute(
      { url: PACKET_URL, find: 'leaf blower seasonal restrictions' },
      { runId: 'run-ground' },
    )
    const page = (found['nextPages'] as number[])[0] as number
    const read = await execute(
      { url: PACKET_URL, pages: [page] },
      { runId: 'run-ground' },
    )

    const evidence = readEvidenceFrom([{ toolName: 'readAgenda', value: read }])
    expect(evidence.pages.has(ITEM_PAGE)).toBe(true)
    expect(
      unsupportedQuoteRefusal(
        [
          {
            id: 'item_001',
            research: {
              raw_context: [
                {
                  chunk_id: 'item_001_s001',
                  source_id: 'src-1',
                  pages: [ITEM_PAGE],
                  text: 'Chapter 90 of the city code is amended to prohibit the use of gas-powered leaf blowers between May 1 and September 30 of each year.',
                },
              ],
            },
          },
        ],
        evidence,
      ),
    ).toBeNull()
  })

  // KNOWN LIMIT, asserted rather than hidden: a search contributes no page
  // text, so a chunk citing a page nobody read is unverifiable — and an
  // unverifiable chunk is deliberately allowed, because refusing it would also
  // refuse the thin/paywalled sources a valid run depends on. Searching
  // therefore must never be presented as reading, and it is not: the result has
  // no `pages`, so `readEvidenceFrom` yields nothing. Closing the residue (a
  // run that searches and then invents a chunk for an unread page) needs a
  // per-document page set the evidence map does not currently keep.
  it('grounds nothing from a search alone', async () => {
    // A chunk citing a page nobody read is not made real by a search.
    const found = await execute(
      { url: PACKET_URL, find: 'leaf blower seasonal restrictions' },
      { runId: 'run-search-only' },
    )
    const evidence = readEvidenceFrom([
      { toolName: 'readAgenda', value: found },
    ])
    expect(evidence.pages.size).toBe(0)
    expect(
      unsupportedQuoteRefusal(
        [
          {
            id: 'item_001',
            research: {
              raw_context: [
                {
                  chunk_id: 'item_001_s001',
                  source_id: 'src-1',
                  pages: [ITEM_PAGE],
                  text: 'Chapter 90 is repealed in its entirety.',
                },
              ],
            },
          },
        ],
        evidence,
      ),
    ).toBeNull()
  })

  it('refuses a search past the run budget instead of answering forever', async () => {
    resetAgendaPacketCache()
    const runId = 'run-limit'
    for (let i = 0; i < MAX_SEARCHES_PER_RUN; i++) {
      const ok = await execute(
        { url: PACKET_URL, find: 'leaf blower' },
        { runId },
      )
      expect(ok['ok']).toBe(true)
    }
    const refused = await execute(
      { url: PACKET_URL, find: 'leaf blower' },
      { runId },
    )
    expect(refused['ok']).toBe(false)
    expect(refused['reason']).toBe('search_limit')
    // The refusal tells the model what to do rather than just failing.
    expect(String(refused['hint'])).toContain('Read the pages')
  })

  it('charges the budget per run and per document, not globally', () => {
    expect(chargeSearch('run-a', 'doc-1')).toBe(true)
    expect(chargeSearch('run-b', 'doc-1')).toBe(true)
    expect(chargeSearch('run-a', 'doc-2')).toBe(true)
  })
})
