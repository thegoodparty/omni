import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real parser spawns a worker thread and walks a PDF, which is seconds of
// CPU for one document. This file tests the CACHE — eviction, the per-run
// budget, admission, TTL — not extraction, and doing the real work per entry
// meant ~200 threads serially to fill the cache: minutes under a loaded CI
// shard, and a test that timed out left entries behind for the next one.
//
// So the parser seam is stubbed and every other line stays real. Real worker
// extraction is covered by `src/ocr/extractors/pdfTextWorker.test.ts` and by
// `readAgenda.test.ts`, which parse actual PDFs through the tool.
const parsePdfTextInWorker = vi.hoisted(() => vi.fn())
vi.mock('@/ocr/extractors/pdfTextWorker', () => ({
  parsePdfTextInWorker,
  // The module's other export, for any importer that reads it.
  pdfTextWorkerPath: () => 'stubbed',
}))

import {
  agendaPacketCacheStats,
  ENTRY_TTL_MS,
  MAX_CACHED_RUNS,
  MAX_CONCURRENT_PARSES,
  MAX_PARSES_PER_RUN,
  parsedPacket,
  resetAgendaPacketCache,
} from './agendaPacketCache'

// A one-page PDF per call, so a parse produces text and the cache can store it.
// Built as a byte literal rather than through the renderer, so this file has no
// dependency on the briefing PDF pipeline.
const pdfWith = (text: string): Uint8Array =>
  new Uint8Array(
    Buffer.from(
      `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 74>>stream
BT /F1 12 Tf 72 720 Td (${text}) Tj ET
endstream
endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`,
      'latin1',
    ),
  )

const ok = (bytes: Uint8Array) => ({ ok: true as const, bytes })

// Stands in for the worker: one page, its text the caller's marker, so a test
// can still assert WHAT was cached rather than only that something was.
const stubParse = (pages = 1) => {
  parsePdfTextInWorker.mockImplementation(async (bytes: Uint8Array) => ({
    ok: true as const,
    value: {
      text: Buffer.from(bytes).toString('latin1'),
      pages,
      pagesParsed: pages,
      pageEntries: Array.from({ length: pages }, (_, index) => ({
        num: index + 1,
        text: `page ${index + 1}`,
      })),
    },
  }))
}

const SIGNAL = new AbortController().signal

beforeEach(() => {
  resetAgendaPacketCache()
  parsePdfTextInWorker.mockReset()
  stubParse()
})

afterEach(() => {
  resetAgendaPacketCache()
  vi.useRealTimers()
})

describe('agendaPacketCache', () => {
  it('parses once and serves a page turn from memory, never re-fetching', async () => {
    // The cost this removes: a 13-40 call packet previously re-downloaded up to
    // 75 MB and re-extracted every page on every call.
    const bytes = vi.fn(async () =>
      ok(pdfWith('Ordinance 26-D appropriates $100')),
    )

    const first = await parsedPacket('run-1', 'upload:a.pdf', bytes, SIGNAL)
    const second = await parsedPacket('run-1', 'upload:a.pdf', bytes, SIGNAL)

    expect(first).toMatchObject({ ok: true, cached: false })
    expect(second).toMatchObject({ ok: true, cached: true })
    // The thunk is what a cache hit must not call: one download per document.
    expect(bytes).toHaveBeenCalledTimes(1)
    if (second.ok) {
      // The cached page text is the stub's, served without a second parse.
      expect(second.parsed.pageText.get(1)).toBe('page 1')
    }
  })

  it('keeps one document per run and source, so two sources both parse', async () => {
    const packet = vi.fn(async () => ok(pdfWith('Packets')))
    await parsedPacket('run-1', 'upload:packet.pdf', packet, SIGNAL)
    await parsedPacket(
      'run-1',
      'url:https://city.gov/item-5.pdf',
      packet,
      SIGNAL,
    )
    // Same run, different document: the second is a real parse.
    expect(packet).toHaveBeenCalledTimes(2)
    expect(agendaPacketCacheStats().entries).toBe(2)
  })

  it('stops a run after its parse budget rather than parsing forever', async () => {
    const bytes = vi.fn(async () => ok(pdfWith('Attachment')))
    for (let index = 0; index < MAX_PARSES_PER_RUN; index += 1) {
      const result = await parsedPacket(
        'run-1',
        `url:https://city.gov/${index}`,
        bytes,
        SIGNAL,
      )
      expect(result.ok).toBe(true)
    }
    const over = await parsedPacket(
      'run-1',
      'url:https://city.gov/one-too-many',
      bytes,
      SIGNAL,
    )
    expect(over).toEqual({ ok: false, reason: 'run_parse_limit' })
    // The budget is enforced before the work, not after.
    expect(bytes).toHaveBeenCalledTimes(MAX_PARSES_PER_RUN)
  })

  it('does not count a cached read against the budget', async () => {
    const bytes = vi.fn(async () => ok(pdfWith('Packet')))
    await parsedPacket('run-1', 'upload:a.pdf', bytes, SIGNAL)
    for (let index = 0; index < 20; index += 1) {
      expect(
        (await parsedPacket('run-1', 'upload:a.pdf', bytes, SIGNAL)).ok,
      ).toBe(true)
    }
    expect(bytes).toHaveBeenCalledTimes(1)
  })

  it('expires an entry after its TTL and parses again', async () => {
    vi.useFakeTimers()
    const bytes = vi.fn(async () => ok(pdfWith('Packet')))
    await parsedPacket('run-1', 'upload:a.pdf', bytes, SIGNAL)
    vi.advanceTimersByTime(ENTRY_TTL_MS + 1)
    await parsedPacket('run-1', 'upload:a.pdf', bytes, SIGNAL)
    expect(bytes).toHaveBeenCalledTimes(2)
  })

  it('evicts the oldest run when the cache is full', async () => {
    const bytes = vi.fn(async () => ok(pdfWith('Packet')))
    // Fill to the cap with one entry per run, then add one more.
    for (let index = 0; index <= MAX_CACHED_RUNS; index += 1) {
      await parsedPacket(`run-${index}`, 'upload:a.pdf', bytes, SIGNAL)
    }
    const stats = agendaPacketCacheStats()
    expect(stats.entries).toBeLessThanOrEqual(MAX_CACHED_RUNS)
    // The first run is gone, so asking for it again is a real parse.
    const before = bytes.mock.calls.length
    await parsedPacket('run-0', 'upload:a.pdf', bytes, SIGNAL)
    expect(bytes.mock.calls.length).toBe(before + 1)
  })

  it('admits at most MAX_CONCURRENT_PARSES at a time', async () => {
    // The failure this exists to stop: 100 agent loops parsing 75 MB packets
    // at once on the main thread of the task that also serves API traffic.
    let active = 0
    let peak = 0
    const bytes = async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return ok(pdfWith('Packet'))
    }

    await Promise.all(
      Array.from({ length: MAX_CONCURRENT_PARSES + 3 }, (_, index) =>
        parsedPacket(`run-${index}`, 'upload:a.pdf', bytes, SIGNAL),
      ),
    )

    expect(peak).toBeLessThanOrEqual(MAX_CONCURRENT_PARSES)
    expect(agendaPacketCacheStats().activeParses).toBe(0)
  })

  it('reports a document it cannot parse without caching the failure', async () => {
    // The worker's own failure shape: it parsed nothing, so nothing is stored.
    parsePdfTextInWorker.mockResolvedValue({
      ok: false,
      reason: 'parseFailed',
      message: 'not a pdf',
    })
    const bytes = vi.fn(async () => ok(pdfWith('not a pdf')))
    expect(
      await parsedPacket('run-1', 'upload:bad.pdf', bytes, SIGNAL),
    ).toEqual({
      ok: false,
      reason: 'unreadable_pdf',
    })
    expect(agendaPacketCacheStats().entries).toBe(0)
  })

  it('parses once when the same source is requested concurrently', async () => {
    // One step can ask for pages 1-10, 11-20 and 21-30 at once. Without an
    // in-flight entry each of those downloads and parses the whole packet.
    let resolveFetch: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      resolveFetch = resolve
    })
    const bytes = vi.fn(async () => {
      await gate
      return ok(pdfWith('Packet'))
    })

    const calls = [0, 1, 2].map(() =>
      parsedPacket('run-1', 'upload:a.pdf', bytes, SIGNAL),
    )
    resolveFetch?.()
    const results = await Promise.all(calls)

    expect(bytes).toHaveBeenCalledTimes(1)
    expect(parsePdfTextInWorker).toHaveBeenCalledTimes(1)
    // One parse, three answers: the later two are served from the same work.
    expect(results.filter((r) => r.ok)).toHaveLength(3)
    expect(agendaPacketCacheStats().entries).toBe(1)
  })

  it('caps five distinct sources requested at once', async () => {
    // The cap used to be checked before any await, so five concurrent sources
    // all saw room and all parsed.
    const bytes = vi.fn(async () => ok(pdfWith('Packet')))
    const results = await Promise.all(
      Array.from({ length: MAX_PARSES_PER_RUN + 1 }, (_, index) =>
        parsedPacket(
          'run-1',
          `url:https://city.gov/${index}.pdf`,
          bytes,
          SIGNAL,
        ),
      ),
    )

    expect(results.filter((r) => r.ok)).toHaveLength(MAX_PARSES_PER_RUN)
    expect(results.filter((r) => !r.ok)).toHaveLength(1)
    expect(bytes).toHaveBeenCalledTimes(MAX_PARSES_PER_RUN)
  })

  it('charges a failed source against the budget so it cannot retry forever', async () => {
    parsePdfTextInWorker.mockResolvedValue({
      ok: false,
      reason: 'parseFailed',
      message: 'truncated',
    })
    const bytes = vi.fn(async () => ok(pdfWith('Packet')))

    // The same failing document, repeated: it is charged once and served from
    // the cache's view of the budget rather than refetched each time.
    for (let attempt = 0; attempt < MAX_PARSES_PER_RUN; attempt += 1) {
      const result = await parsedPacket(
        'run-1',
        `url:https://city.gov/broken-${attempt}.pdf`,
        bytes,
        SIGNAL,
      )
      expect(result).toEqual({ ok: false, reason: 'unreadable_pdf' })
    }
    const over = await parsedPacket(
      'run-1',
      'url:https://city.gov/one-more.pdf',
      bytes,
      SIGNAL,
    )
    // Past the budget, and the fetch is not even attempted.
    expect(over).toEqual({ ok: false, reason: 'run_parse_limit' })
    expect(bytes).toHaveBeenCalledTimes(MAX_PARSES_PER_RUN)
  })

  it('abandons the download when the run is already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const bytes = vi.fn(async () => ok(pdfWith('Packet')))

    const result = await parsedPacket(
      'run-1',
      'upload:a.pdf',
      bytes,
      controller.signal,
    )

    expect(result).toEqual({ ok: false, reason: 'cancelled' })
    expect(bytes).not.toHaveBeenCalled()
  })
})
