import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import type { ToolContext } from '@/agents/tools/tool'
import { readCodePdf, releaseCodePdfCache } from './readCodePdf.tool'
import { MAX_CACHED_RUNS } from '@/agents/tools/pdfDocument.util'
import { MAX_CONCURRENT_PARSES } from '@/agents/tools/pdfText.util'

const ctx = (runId: string): ToolContext => ({
  runId,
  stepKey: '0:readCodePdf:0',
  organizationSlug: 'eo-test',
  signal: new AbortController().signal,
  get: (<S>(type: new (...args: never[]) => S): S => {
    if (type === AgentWebService) return { get } as unknown as S
    throw new Error('unexpected provider')
  }) as ToolContext['get'],
})

let get = vi.fn()

const pdfReply = (body: Buffer, contentType = 'application/pdf') =>
  get.mockResolvedValue({
    ok: true as const,
    via: 'http' as const,
    status: 200,
    contentType,
    finalUrl: 'https://town.example/code.pdf',
    body,
  })

// A real PDF text layer, generated here rather than checked in: the point is
// that pdfjs actually parses bytes, so the input has to be a genuine document.
const makePdf = async (texts: string[]): Promise<Buffer> => {
  const { default: PDFDocument } = await import('pdfkit')
  const doc = new PDFDocument({ size: 'LETTER' })
  const chunks: Buffer[] = []
  doc.on('data', (chunk: Buffer) => chunks.push(chunk))
  const done = new Promise<void>((resolve) => doc.on('end', () => resolve()))
  texts.forEach((text, index) => {
    if (index > 0) doc.addPage()
    doc.text(text)
  })
  doc.end()
  await done
  return Buffer.concat(chunks)
}

describe('readCodePdf', () => {
  afterEach(() => {
    releaseCodePdfCache('run-1')
    vi.restoreAllMocks()
    get = vi.fn()
  })

  it('reads a PDF\u2019s text layer and its page count', async () => {
    pdfReply(
      await makePdf([
        'GENERAL BYLAWS OF THE TOWN OF AMHERST MASSACHUSETTS',
        'ARTICLE 3 TOWN MEETINGS',
      ]),
    )

    const result = await readCodePdf.execute(
      { url: 'https://town.example/code.pdf' },
      ctx('run-1'),
    )

    expect(result).toMatchObject({
      ok: true,
      pages: 2,
      pagesTruncated: false,
      offset: 0,
      truncated: false,
    })
    expect(result).toHaveProperty(
      'content',
      expect.stringContaining('GENERAL BYLAWS OF THE TOWN OF AMHERST'),
    )
  })

  it('pages within one document without fetching it a second time', async () => {
    pdfReply(await makePdf(['Section 1 ' + 'A'.repeat(12_000)]))

    const tool = readCodePdf
    const first = await tool.execute(
      { url: 'https://town.example/code.pdf' },
      ctx('run-1'),
    )
    const second = await tool.execute(
      { url: 'https://town.example/code.pdf', offset: 10_000 },
      ctx('run-1'),
    )

    expect(get).toHaveBeenCalledTimes(1)
    expect(first).toMatchObject({ ok: true, truncated: true })
    expect(second).toMatchObject({ ok: true, offset: 10_000, truncated: false })
  })

  it('fetches once when a run reads three candidates in parallel, and once per URL', async () => {
    const body = await makePdf(['Chapter 1 General Provisions'])
    get.mockImplementation(async (_ctx: unknown, url: string) => ({
      ok: true as const,
      via: 'http' as const,
      status: 200,
      contentType: 'application/pdf',
      finalUrl: url,
      body,
    }))

    await Promise.all([
      readCodePdf.execute({ url: 'https://a.example/code.pdf' }, ctx('run-1')),
      readCodePdf.execute({ url: 'https://a.example/code.pdf' }, ctx('run-1')),
      readCodePdf.execute({ url: 'https://b.example/code.pdf' }, ctx('run-1')),
    ])

    expect(get).toHaveBeenCalledTimes(2)
  })

  it('retries a URL a read failed on, so a transient error is not cached', async () => {
    get.mockResolvedValueOnce({ ok: false, reason: 'fetch_failed' })
    pdfReply(await makePdf(['Chapter 1 General Provisions']))

    const first = await readCodePdf.execute(
      { url: 'https://town.example/code.pdf' },
      ctx('run-1'),
    )
    const second = await readCodePdf.execute(
      { url: 'https://town.example/code.pdf' },
      ctx('run-1'),
    )

    expect(first).toEqual({ ok: false, reason: 'fetch_failed' })
    expect(second).toMatchObject({ ok: true })
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('fetches inside the parse slot, so a body is not held outside the limit', async () => {
    // The body is what costs memory before pdfjs allocates anything, so the
    // limit has to cover the fetch. Observed here as: while all slots are busy,
    // a further read has not yet asked the web client for its body.
    const body = await makePdf(['Chapter 1 General Provisions'])
    let inFlight = 0
    let peakFetches = 0
    get.mockImplementation(async () => {
      inFlight += 1
      peakFetches = Math.max(peakFetches, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 150))
      inFlight -= 1
      return {
        ok: true as const,
        via: 'http' as const,
        status: 200,
        contentType: 'application/pdf',
        finalUrl: 'u',
        body,
      }
    })

    await Promise.all(
      Array.from({ length: MAX_CONCURRENT_PARSES + 3 }, (_, index) =>
        readCodePdf.execute(
          { url: `https://town.example/code-${index}.pdf` },
          ctx('run-slot'),
        ),
      ),
    )

    expect(peakFetches).toBeLessThanOrEqual(MAX_CONCURRENT_PARSES)
  })

  it('keeps only a bounded number of runs\u2019 documents', async () => {
    pdfReply(await makePdf(['Chapter 1 General Provisions']))
    // Every run's documents are held until evicted, so reading across more runs
    // than the cache holds has to drop the oldest rather than keep growing.
    for (let index = 0; index < MAX_CACHED_RUNS + 4; index++) {
      await readCodePdf.execute(
        { url: `https://town.example/code-${index}.pdf` },
        ctx(`run-${index}`),
      )
    }
    // The first runs have been evicted, so reading one of them again is a fresh
    // fetch rather than the cached one.
    const before = get.mock.calls.length
    await readCodePdf.execute(
      { url: 'https://town.example/code-0.pdf' },
      ctx('run-0'),
    )

    expect(get.mock.calls.length).toBe(before + 1)
  })

  it('asks the shared web client for the raised PDF cap', async () => {
    pdfReply(await makePdf(['Chapter 1 General Provisions']))

    await readCodePdf.execute(
      { url: 'https://town.example/code.pdf' },
      ctx('run-1'),
    )

    expect(get).toHaveBeenCalledWith(
      expect.anything(),
      'https://town.example/code.pdf',
      50 * 1024 * 1024,
    )
  })

  it('is a failure value, not a throw, for each wrong input', async () => {
    pdfReply(Buffer.from('<html>not a pdf</html>'), 'text/html')
    await expect(
      readCodePdf.execute({ url: 'https://town.example/code' }, ctx('run-1')),
    ).resolves.toEqual({ ok: false, reason: 'not_a_pdf' })

    get.mockResolvedValue({ ok: false, reason: 'blocked_host' })
    await expect(
      readCodePdf.execute({ url: 'http://127.0.0.1/code.pdf' }, ctx('run-1')),
    ).resolves.toEqual({ ok: false, reason: 'blocked_host' })

    pdfReply(await makePdf(['x']), 'application/pdf')
    get.mockResolvedValue({
      ok: true,
      via: 'http',
      status: 404,
      contentType: 'application/pdf',
      finalUrl: 'https://town.example/code.pdf',
      body: Buffer.alloc(0),
    })
    await expect(
      readCodePdf.execute(
        { url: 'https://town.example/code.pdf' },
        ctx('run-1'),
      ),
    ).resolves.toEqual({ ok: false, reason: 'http_error' })
  })

  it('reports a scanned PDF, with no text layer, as no_text rather than inventing one', async () => {
    get.mockResolvedValue({
      ok: true,
      via: 'http',
      status: 200,
      contentType: 'application/pdf',
      finalUrl: 'https://town.example/scan.pdf',
      body: await makePdf(['']),
    })

    const result = await readCodePdf.execute(
      { url: 'https://town.example/scan.pdf' },
      ctx('run-1'),
    )

    expect(result).toEqual({ ok: false, reason: 'no_text' })
  })
})
