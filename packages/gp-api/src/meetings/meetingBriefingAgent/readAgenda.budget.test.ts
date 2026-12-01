import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ENTRY_TTL_MS,
  MAX_PAGE_CHARS_PER_ATTEMPT,
  budgetsSizeForTest,
  chargeSearch,
  pagesAlreadyRead,
  remainingPageChars,
  resetAgendaPacketCache,
  sweepIdleBudgetsForTest,
} from './agendaPacketCache'
import { readAgenda } from './readAgenda.tool'
import { readEvidenceFrom, unsupportedQuoteRefusal } from './packetEvidence'

// A packet big enough to exhaust a run's text budget, and a second document so
// the budget is tested across documents, which is the a8 shape: a council
// packet, a portal page and item attachments are all separate sources.
const PAGES = 60
const PAGE_CHARS = 4_000
const ITEM_PAGE = 47
const ITEM_HEADING = 'Ordinance 2025-19 short-term rental licensing'
const ITEM_TEXT = `${ITEM_HEADING}. Section 1. Chapter 32 of the city code is amended to require a licence for any short-term rental operating more than 30 nights in a calendar year.`

const pageText = (page: number, salt: string): string =>
  page === ITEM_PAGE
    ? ITEM_TEXT
    : `${salt} page ${page}. ${'Routine correspondence and consent agenda. '.repeat(Math.ceil(PAGE_CHARS / 45)).slice(0, PAGE_CHARS)}`

const docs = new Map<string, Map<number, string>>()

vi.mock('./agendaPacketCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agendaPacketCache')>()
  return {
    ...actual,
    parsedPacket: async (_runId: string, source: string) => {
      let doc = docs.get(source)
      if (doc === undefined) {
        doc = new Map()
        for (let page = 1; page <= PAGES; page++) {
          doc.set(page, pageText(page, source))
        }
        docs.set(source, doc)
      }
      return { ok: true, parsed: { total: PAGES, pageText: doc } }
    },
  }
})

const execute = readAgenda.execute as unknown as (
  input: { url?: string; find?: string; pages?: number[] },
  ctx: { runId: string; signal: AbortSignal },
) => Promise<Record<string, unknown>>

const doc = (name: string) => `https://city.gov/${name}.pdf`

// One attempt's signal. Its identity is what scopes page delivery, so a test
// keeps one signal per attempt and mints a new one for a retry — which is
// exactly what AgentsService.execute does.
const attempt = (): AbortSignal => new AbortController().signal

const read = (
  runId: string,
  signal: AbortSignal,
  name: string,
  pages: number[],
) => execute({ url: doc(name), pages }, { runId, signal })

const pageCharsOf = (result: Record<string, unknown>): number =>
  (result['pages'] as { text: string }[]).reduce(
    (sum, page) => sum + page.text.length,
    0,
  )

// Pull fresh documents until the run's budget is spent. One 60-page document
// only reaches ~226k of the 240k budget, so exhaustion needs a second document —
// which is the a8 shape anyway: a packet, a portal page, item attachments.
const spendBudget = async (runId: string, signal: AbortSignal) => {
  for (let call = 0; call < 40; call++) {
    const name = `spend-${Math.floor(call / 8)}`
    const from = (call % 8) * 8 + 1
    const pages = Array.from({ length: 8 }, (_, i) => from + i)
    const result = await read(runId, signal, name, pages)
    if (result['page_budget_exhausted'] === true) return result
  }
  throw new Error('the budget never exhausted')
}

beforeEach(() => {
  resetAgendaPacketCache()
  docs.clear()
})

describe('a run reads a briefing worth of page text, not a library', () => {
  it('caps cumulative text across documents and says so', async () => {
    const sig = attempt()
    const runId = 'run-budget'
    let total = 0
    let stopped: Record<string, unknown> | null = null
    // Eight pages a call across successive documents, which is how a8's
    // discovery pulls a packet, a portal page and attachments.
    for (let call = 0; call < 40 && stopped === null; call++) {
      const name = `doc-${Math.floor(call / 5)}`
      const from = (call % 5) * 8 + 1
      const pages = Array.from({ length: 8 }, (_, i) => from + i)
      const result = await read(runId, sig, name, pages)
      total += pageCharsOf(result)
      if (result['page_budget_exhausted'] === true) stopped = result
    }

    expect(stopped).not.toBeNull()
    // The bound holds: never more than the budget, even across documents.
    expect(total).toBeLessThanOrEqual(MAX_PAGE_CHARS_PER_ATTEMPT)
    // The refusal is a coherent partial, not a bare error.
    expect(stopped?.['ok']).toBe(true)
    expect(stopped?.['remaining_page_chars']).toBe(0)
    expect(String(stopped?.['hint'])).toContain(
      'Write the briefing from the pages',
    )
    // Whatever it returned stays page-anchored: the result carries `pages`
    // (empty only when the budget ran out exactly at the requested page), never
    // a synthesised body, so nothing can be cited but what was read.
    expect(Array.isArray(stopped?.['pages'])).toBe(true)
  })

  it('answers a repeated read with references, not the body again', async () => {
    const sig = attempt()
    const runId = 'run-repeat'
    // Read two pages, then spend the rest of the budget on other documents.
    const first = await read(runId, sig, 'doc-big', [1, 2])
    await spendBudget(runId, sig)

    const again = await read(runId, sig, 'doc-big', [1, 2])
    // The first read is real evidence.
    expect(first['ok']).toBe(true)
    expect((first['pages'] as unknown[]).length).toBe(2)
    expect(first['already_read']).toBeUndefined()

    // The repeat is a reference: no page body, so the conversation does not
    // grow, but it is not an error and it still names what it has.
    expect(again['ok']).toBe(true)
    expect((again['pages'] as unknown[]).length).toBe(0)
    expect(again['already_read']).toEqual([1, 2])
    expect(String(again['already_read_hint'])).toContain(
      'earlier in this conversation',
    )
    // Not blocked, and not charged: the budget was already spent.
    expect(again['page_budget_exhausted']).toBeUndefined()
  })

  it('keeps the repeated payload bounded as the packet grows', async () => {
    const sig = attempt()
    const runId = 'run-bounded-repeat'
    // Seven pages fit in one call, so all seven are complete and the repeat is
    // a pure repeat — no page is re-sent for having been cut.
    const pages = [1, 2, 3, 4, 5, 6, 7]
    await read(runId, sig, 'doc-big', pages)
    // The baseline is the same read of the same number of pages: what a body costs.
    const firstBytes = JSON.stringify(
      await read(runId, sig, 'doc-big-second', pages),
    ).length
    const repeat = await read(runId, sig, 'doc-big', pages)
    const repeatBytes = JSON.stringify(repeat).length
    expect((repeat['pages'] as unknown[]).length).toBe(0)
    expect(repeat['already_read']).toEqual(pages)
    // A repeat costs references; a read costs page text. The repeat must be
    // far smaller, or asking again would grow the conversation like a read.
    expect(repeatBytes).toBeLessThan(firstBytes / 10)
    expect(repeatBytes).toBeLessThan(500)
  })

  it('does not mark a cut page complete, so re-reading it is charged', async () => {
    const sig = attempt()
    // A page larger than one call's cap comes back cut. It must not be recorded
    // as read, or the next request for it would be free and silently short.
    const runId = 'run-partial-page'
    const huge = 'h'.repeat(40_000)
    docs.set(
      `url:${doc('doc-huge')}`,
      new Map([
        [1, huge],
        [2, 'second page'],
      ]),
    )
    const first = await read(runId, sig, 'doc-huge', [1])
    expect(first['pages_incomplete']).toEqual([1])
    expect(String(first['pages_incomplete_hint'])).toContain('CUT SHORT')
    expect((first['pages'] as { text: string }[])[0]?.text).toHaveLength(30_000)

    const second = await read(runId, sig, 'doc-huge', [1])
    // Charged again, not served free as a repeat.
    expect(second['already_read']).toBeUndefined()
    expect(
      (second['pages'] as { text: string }[])[0]?.text.length,
    ).toBeGreaterThan(0)
    // Page 2, read once and whole, is complete.
    const whole = await read(runId, sig, 'doc-huge', [2])
    expect(whole['pages_incomplete']).toBeUndefined()
    expect(whole['already_read']).toBeUndefined()
  })

  it('serves a racing read of the same pages without double-charging', async () => {
    const sig = attempt()
    const runId = 'run-race'
    const pages = [ITEM_PAGE]
    // A step's tool calls run concurrently. Each request must succeed and each
    // must be answerable; the page body is sent once, and the others are told
    // the page is already in the conversation rather than charged again.
    const results = await Promise.all(
      Array.from({ length: 5 }, () => read(runId, sig, 'doc-race', pages)),
    )
    const bodies = results.filter(
      (result) => (result['pages'] as unknown[]).length > 0,
    )
    const references = results.filter(
      (result) =>
        (result['already_read'] as number[] | undefined)?.length === 1,
    )
    // Every request got an answer, and the page was charged at most once.
    expect(bodies.length).toBeGreaterThanOrEqual(1)
    expect(bodies.length + references.length).toBe(results.length)
    for (const result of results) {
      expect(result['ok']).toBe(true)
      expect(result['page_budget_exhausted']).toBeUndefined()
    }
  })

  it('leaves an ordinary small packet completely unaffected', async () => {
    const sig = attempt()
    // The budget must be invisible to the normal case: four pages, read once,
    // well inside one call's cap.
    const result = await read('run-small', sig, 'doc-small', [1, 2, 3, 4])
    expect(result['ok']).toBe(true)
    expect((result['pages'] as unknown[]).length).toBe(4)
    expect(result['page_budget_exhausted']).toBeUndefined()
    expect(result['truncated']).toBe(false)
    expect(result['pagesNotReturned']).toEqual([])
  })
})

describe('the scripted large ready path still submits a grounded briefing', () => {
  it('finds a late item, reads it across documents, and grounds its chunk', async () => {
    const sig = attempt()
    const runId = 'run-ready'
    // Discovery pulls several documents, as a8 does.
    for (let i = 0; i < 3; i++)
      await read(runId, sig, `filler-${i}`, [1, 2, 3, 4, 5, 6, 7, 8])

    const found = await execute(
      { url: doc('packet'), find: 'short-term rental licensing' },
      { runId, signal: sig },
    )
    expect(found['nextPages']).toEqual([ITEM_PAGE])

    const item = await read(runId, sig, 'packet', [ITEM_PAGE])
    expect(pageCharsOf(item)).toBeGreaterThan(0)

    const evidence = readEvidenceFrom([{ toolName: 'readAgenda', value: item }])
    expect(evidence.pages.has(ITEM_PAGE)).toBe(true)
    // The chunk quoting the item page passes: real page evidence, verbatim.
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
                  text: 'Chapter 32 of the city code is amended to require a licence for any short-term rental operating more than 30 nights in a calendar year.',
                },
              ],
            },
          },
        ],
        evidence,
      ),
    ).toBeNull()
  })

  it('refuses to ground an item page it never got to read', async () => {
    const sig = attempt()
    // Honest partial: after the budget, an unread page cannot be cited from
    // evidence — and the run is told so rather than silently faking coverage.
    const runId = 'run-partial'
    for (let call = 0; call < 40; call++) {
      const from = call * 8 + 1
      // Pages 1-8 in the first call, then on; ITEM_PAGE is deliberately in the
      // range the budget cannot reach.
      const pages = Array.from({ length: 8 }, (_, i) => ((from + i) % 60) + 1)
      const result = await read(runId, sig, 'doc-big', pages)
      if (result['page_budget_exhausted'] === true) break
    }
    // A document the run has never read: the budget is what stops it, not a
    // repeat, so there is nothing already-paid to fall back on.
    const blocked = await read(runId, sig, 'doc-never-read', [50])
    const evidence = readEvidenceFrom([
      { toolName: 'readAgenda', value: blocked },
    ])
    expect(evidence.pages.has(50)).toBe(false)
  })
})

describe('a retried attempt is not told it read pages it never received', () => {
  it('returns the body again when the earlier result was never saved', async () => {
    // The window the review named: an attempt delivers a page, then dies before
    // `onStepFinish` saves the tool result. The retry reuses the same runId but
    // replays only the SAVED conversation, so the delivered page is not in it.
    // Keyed on the attempt's signal, the retry has no record of that page and
    // gets the text again — rather than an `already_read` pointing at a message
    // that does not exist.
    const runId = 'run-resume-lost'
    const firstAttempt = attempt()
    const delivered = await read(runId, firstAttempt, 'doc-resume', [1, 2])
    expect((delivered['pages'] as unknown[]).length).toBe(2)

    // The attempt dies; pg-boss retries the same run on a new attempt.
    const retryAttempt = attempt()
    const retried = await read(runId, retryAttempt, 'doc-resume', [1, 2])

    // The body comes back, because this attempt's conversation never had it.
    expect((retried['pages'] as unknown[]).length).toBe(2)
    expect(retried['pages']).toEqual(delivered['pages'])
    expect(retried['already_read']).toBeUndefined()
  })

  it('still uses a reference when the same attempt received the page', async () => {
    // The behaviour that must survive: within ONE attempt, a repeat is a
    // reference, so a racing or repeated call does not grow the conversation.
    const runId = 'run-resume-present'
    const sig = attempt()
    const first = await read(runId, sig, 'doc-resume', [1, 2])
    const again = await read(runId, sig, 'doc-resume', [1, 2])

    expect((first['pages'] as unknown[]).length).toBe(2)
    expect((again['pages'] as unknown[]).length).toBe(0)
    expect(again['already_read']).toEqual([1, 2])
  })

  it('gives each attempt its own page budget, so a retry is not pre-spent', async () => {
    // This bounds an ATTEMPT's conversation. It is deliberately NOT a
    // fleet-global cap on the run: a retry that died before delivering evidence
    // must be able to read again.
    const runId = 'run-resume-budget'
    const firstAttempt = attempt()
    const spent = await spendBudget(runId, firstAttempt)
    expect(spent['page_budget_exhausted']).toBe(true)
    expect(remainingPageChars(firstAttempt)).toBe(0)

    const retryAttempt = attempt()
    expect(remainingPageChars(retryAttempt)).toBe(MAX_PAGE_CHARS_PER_ATTEMPT)
    const retried = await read(runId, retryAttempt, 'doc-fresh', [1, 2])
    expect(retried['page_budget_exhausted']).toBeUndefined()
    expect((retried['pages'] as unknown[]).length).toBe(2)
  })

  it('preserves same-attempt race behaviour across a resume', async () => {
    // Racing calls in one attempt still answer once with a body and the rest by
    // reference, and a later attempt is unaffected by that attempt's races.
    const runId = 'run-resume-race'
    const sig = attempt()
    const raced = await Promise.all(
      Array.from({ length: 3 }, () => read(runId, sig, 'doc-race2', [1])),
    )
    const bodies = raced.filter((r) => (r['pages'] as unknown[]).length > 0)
    const refs = raced.filter(
      (r) => (r['already_read'] as number[] | undefined)?.length === 1,
    )
    expect(bodies.length + refs.length).toBe(3)
    expect(bodies.length).toBeGreaterThanOrEqual(1)

    const later = attempt()
    const fresh = await read(runId, later, 'doc-race2', [1])
    expect((fresh['pages'] as unknown[]).length).toBe(1)
    expect(fresh['already_read']).toBeUndefined()
  })
})

describe("a run's read and search metadata expires with the run", () => {
  it('releases the run-scoped search budget when the run idles out', async () => {
    // Searches are run-scoped, so they need the sweep. Page delivery and its
    // budget are attempt-scoped and die with the attempt's signal, which is why
    // they are not asserted here: there is no run-level record to expire.
    const runId = 'run-expiry'
    expect(chargeSearch(runId, 'doc-expiry')).toBe(true)

    // Age the run past the entry TTL and sweep, which is what a later parse
    // does for every idle run.
    sweepIdleBudgetsForTest(Date.now() + ENTRY_TTL_MS + 1)

    // The budget is released, so the run starts fresh rather than carrying a
    // spent record for the life of the process.
    expect(budgetsSizeForTest()).toBe(0)
    expect(chargeSearch(runId, 'doc-expiry')).toBe(true)
  })

  it('collects an attempt page record with the attempt, not the run', async () => {
    // The attempt's own record is the thing that must not outlive a
    // conversation. Nothing sweeps it: it is unreachable once the attempt's
    // signal is dropped, so a new attempt at the same run starts empty.
    const runId = 'run-attempt-scope'
    const sig = attempt()
    await read(runId, sig, 'doc-attempt', [1, 2])
    expect(pagesAlreadyRead(sig, `url:${doc('doc-attempt')}`).size).toBe(2)

    const nextAttempt = attempt()
    expect(
      pagesAlreadyRead(nextAttempt, `url:${doc('doc-attempt')}`).size,
    ).toBe(0)
    expect(remainingPageChars(nextAttempt)).toBe(MAX_PAGE_CHARS_PER_ATTEMPT)
  })
})
