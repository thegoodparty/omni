import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PDFDocument from 'pdfkit'
import { AgentWebService, type WebHop } from '@/agents/tools/agentWeb.service'
import type { ToolContext } from '@/agents/tools/tool'
import {
  MAX_CONCURRENT_PARSES,
  MAX_DOCUMENTS_PER_RUN,
  MAX_PDF_BYTES,
  MAX_TEXT_CHARS,
  MAX_WAITING_PARSES,
  OrdinancePdfService,
  readCodePdf,
  type ReadCodePdfResult,
} from './readCodePdf.tool'

// A real one-page PDF with a text layer, so the parse path is exercised and not
// mocked.
const pdfBytes = async (text: string): Promise<Buffer> => {
  const doc = new PDFDocument({ size: 'LETTER' })
  const chunks: Buffer[] = []
  doc.on('data', (chunk: Buffer) => chunks.push(chunk))
  const done = new Promise<void>((resolve) => doc.on('end', () => resolve()))
  doc.text(text)
  doc.end()
  await done
  return Buffer.concat(chunks)
}

// The tool's `execute` is typed `unknown` by the shared AgentTool shape, so a
// read is narrowed here into the result union the service returns.
const read = async (
  ctx: ToolContext,
  input: { url: string; offset?: number },
): Promise<ReadCodePdfResult> =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  (await readCodePdf.execute(input, ctx)) as ReadCodePdfResult

const webServing = (hop: Partial<WebHop> | (() => Partial<WebHop>)) => {
  const web = new AgentWebService()
  const request = vi.spyOn(web, 'request').mockImplementation(async () => ({
    status: 200,
    contentType: 'application/pdf',
    body: Buffer.from(''),
    ...(typeof hop === 'function' ? hop() : hop),
  }))
  const ctx: ToolContext = {
    runId: 'run-1',
    stepKey: '0:readCodePdf:0',
    organizationSlug: 'org',
    signal: new AbortController().signal,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    get: ((type: unknown) =>
      type === AgentWebService
        ? web
        : pdfService) as unknown as ToolContext['get'],
  }
  return { request, ctx }
}

let pdfService: OrdinancePdfService

beforeEach(() => {
  pdfService = new OrdinancePdfService()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('readCodePdf', () => {
  it('reads a PDF’s text layer and reports its page count', async () => {
    const body = await pdfBytes('Chapter 1 General Provisions')
    const { ctx } = webServing({ body })

    const result = await read(ctx, { url: 'https://town.gov/bylaws.pdf' })

    expect(result).toMatchObject({ ok: true, pages: 1, offset: 0 })
    expect(result).toHaveProperty(
      'content',
      expect.stringContaining('General Provisions'),
    )
  })

  it('raises the fetch cap to the PMF Engine’s 50 MB capture bound', async () => {
    const body = await pdfBytes('Chapter 1')
    const { request, ctx } = webServing({ body })

    await read(ctx, { url: 'https://town.gov/code.pdf' })

    const maxBytes = request.mock.calls[0]?.[4]
    expect(maxBytes).toBe(MAX_PDF_BYTES)
    expect(MAX_PDF_BYTES).toBe(50 * 1024 * 1024)
  })

  // The whole document is read once. Paging is a slice of the text already in
  // hand, so a 156-page bylaws read in 10k slices is one download, not dozens.
  it('fetches and parses a document once, then pages out of memory', async () => {
    const body = await pdfBytes('Chapter 1 General Provisions')
    const { request, ctx } = webServing({ body })

    const first = await read(ctx, { url: 'https://town.gov/bylaws.pdf' })
    const second = await read(ctx, {
      url: 'https://town.gov/bylaws.pdf',
      offset: 5,
    })

    expect(first).toMatchObject({ ok: true })
    expect(second).toMatchObject({ ok: true, offset: 5 })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('continues a re-read of the same url with no offset', async () => {
    // Longer than one read window, so there is something left to continue to.
    const body = await pdfBytes(
      Array.from(
        { length: 400 },
        (_, i) => `Section 3.${i} General Provisions`,
      ).join('\n'),
    )
    const { request, ctx } = webServing({ body })

    const first = await read(ctx, { url: 'https://town.gov/bylaws.pdf' })
    if (!first.ok) throw new Error('expected a first read')

    const second = await read(ctx, { url: 'https://town.gov/bylaws.pdf' })

    // Where the last READ stopped, not where the document ends: the point of
    // the continuation is to keep paging the text already in hand.
    expect(second).toMatchObject({
      ok: true,
      offset: first.ok ? first.offset + first.content.length : -1,
    })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('starts at zero for a different document', async () => {
    const body = await pdfBytes('Chapter 1 General Provisions')
    const { ctx } = webServing({ body })

    await read(ctx, { url: 'https://town.gov/a.pdf' })
    const other = await read(ctx, { url: 'https://town.gov/b.pdf' })

    expect(other).toMatchObject({ ok: true, offset: 0 })
  })

  it('refuses a read past the end of the document', async () => {
    const body = await pdfBytes('Chapter 1')
    const { ctx } = webServing({ body })

    const result = await read(ctx, {
      url: 'https://town.gov/short.pdf',
      offset: 999_999,
    })

    expect(result).toMatchObject({ ok: false, reason: 'bad_offset' })
  })

  it('refuses a document past the per-run document limit', async () => {
    const body = await pdfBytes('Chapter 1')
    const { request, ctx } = webServing({ body })

    for (let i = 0; i < MAX_DOCUMENTS_PER_RUN; i++) {
      expect(
        await read(ctx, { url: `https://town.gov/${i}.pdf` }),
      ).toMatchObject({ ok: true })
    }

    const refused = await read(ctx, {
      url: 'https://town.gov/one-too-many.pdf',
    })

    expect(refused).toMatchObject({ ok: false, reason: 'document_limit' })
    // The refused document is never fetched.
    expect(request).toHaveBeenCalledTimes(MAX_DOCUMENTS_PER_RUN)
  })

  it('refuses a response that is not a PDF', async () => {
    const { ctx } = webServing({
      contentType: 'text/html',
      body: Buffer.from('<html></html>'),
    })

    const result = await read(ctx, { url: 'https://town.gov/code' })

    expect(result).toMatchObject({
      ok: false,
      reason: 'unsupported_content_type',
    })
  })

  it('reports a scanned PDF with no text layer as no_text', async () => {
    const body = await pdfBytes('')
    const { ctx } = webServing({ body })

    const result = await read(ctx, { url: 'https://town.gov/scan.pdf' })

    expect(result).toMatchObject({ ok: false, reason: 'no_text' })
  })

  it('reports an HTTP failure as a value', async () => {
    const { ctx } = webServing({ status: 404 })

    const result = await read(ctx, { url: 'https://town.gov/x.pdf' })

    expect(result).toMatchObject({
      ok: false,
      reason: 'http_error',
      status: 404,
    })
  })

  it('forgets a finished run’s documents', async () => {
    const body = await pdfBytes('Chapter 1')
    const { request, ctx } = webServing({ body })

    await read(ctx, { url: 'https://town.gov/a.pdf' })
    pdfService.release('run-1')
    await read(ctx, { url: 'https://town.gov/a.pdf' })

    expect(request).toHaveBeenCalledTimes(2)
  })
})

// The parse runs inside the shared gp-api task, so what bounds it is process
// admission, not per-run caps: one buffered fetch-and-parse at a time across
// every run, a two-deep queue, and `busy` past that.
describe('readCodePdf process admission', () => {
  // A fetch that never settles until the test resolves it, so a slot is held
  // for exactly as long as the assertion needs. The body is a non-PDF, which
  // fails the read quickly once its slot is released.
  const controlledFetch = () => {
    const pending: ((hop: Partial<WebHop>) => void)[] = []
    const web = new AgentWebService()
    const request = vi.spyOn(web, 'request').mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push((hop) =>
            resolve({
              status: 200,
              contentType: 'application/pdf',
              body: Buffer.from('not a pdf'),
              ...hop,
            }),
          )
        }),
    )
    return {
      web,
      request,
      pendingCount: () => pending.length,
      resolveNext: () => pending.shift()?.({}),
    }
  }

  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

  // Resolves the fetches that are waiting, one at a time, until every read has
  // settled. Each slot release admits the next waiter, so this walks the queue.
  const drain = async (
    fetch: ReturnType<typeof controlledFetch>,
    reads: Promise<unknown>[],
  ) => {
    for (let i = 0; i < 10; i++) {
      await tick()
      if (fetch.pendingCount() === 0) break
      fetch.resolveNext()
    }
    await Promise.allSettled(reads)
  }

  const ctxFor = (
    web: AgentWebService,
    service: OrdinancePdfService,
    runId: string,
    signal = new AbortController().signal,
  ): ToolContext => ({
    runId,
    stepKey: '0:readCodePdf:0',
    organizationSlug: 'org',
    signal,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    get: ((type: unknown) =>
      type === AgentWebService
        ? web
        : service) as unknown as ToolContext['get'],
  })

  let pdfService: OrdinancePdfService

  beforeEach(() => {
    pdfService = new OrdinancePdfService()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('is one concurrent parse, with a queue no deeper than two', () => {
    expect(MAX_CONCURRENT_PARSES).toBe(1)
    expect(MAX_WAITING_PARSES).toBeLessThanOrEqual(2)
  })

  // A caller that finds the slot taken does not fetch until it holds the slot:
  // the point is that only one buffer is being built at a time.
  it('holds a second caller until the first finishes', async () => {
    const fetch = controlledFetch()
    const first = readCodePdf.execute(
      { url: 'https://town.gov/a.pdf' },
      ctxFor(fetch.web, pdfService, 'run-1'),
    )
    const second = readCodePdf.execute(
      { url: 'https://town.gov/b.pdf' },
      ctxFor(fetch.web, pdfService, 'run-2'),
    )

    await tick()
    expect(fetch.request).toHaveBeenCalledTimes(MAX_CONCURRENT_PARSES)
    expect(fetch.pendingCount()).toBe(MAX_CONCURRENT_PARSES)

    fetch.resolveNext()
    await tick()

    // The first finished, so the second was admitted and made its own request.
    expect(fetch.request).toHaveBeenCalledTimes(2)

    await drain(fetch, [first, second])
  })

  // Past the queue depth the tool answers `busy` rather than growing an
  // unbounded queue of pending buffers.
  it('refuses with busy when the queue is full', async () => {
    const fetch = controlledFetch()
    const reads = ['run-1', 'run-2', 'run-3', 'run-4', 'run-5'].map(
      (runId, i) =>
        read(ctxFor(fetch.web, pdfService, runId), {
          url: `https://town.gov/${i}.pdf`,
        }),
    )

    await tick()
    const refused = await Promise.all(
      reads.slice(MAX_CONCURRENT_PARSES + MAX_WAITING_PARSES),
    )

    expect(
      refused.every((result) => !result.ok && result.reason === 'busy'),
    ).toBe(true)
    // The refused callers never fetched, so no buffer was built for them.
    expect(fetch.request).toHaveBeenCalledTimes(MAX_CONCURRENT_PARSES)

    await drain(fetch, reads)
  })

  // A cancelled run waiting for a slot gives it back and never fetches, so a
  // dead run cannot hold the one slot other runs need.
  it('gives a cancelled waiter up without fetching', async () => {
    const fetch = controlledFetch()
    const controller = new AbortController()
    const first = readCodePdf.execute(
      { url: 'https://town.gov/a.pdf' },
      ctxFor(fetch.web, pdfService, 'run-1'),
    )
    const waiting = read(
      ctxFor(fetch.web, pdfService, 'run-2', controller.signal),
      { url: 'https://town.gov/b.pdf' },
    )
    await tick()

    controller.abort()

    expect(await waiting).toMatchObject({ ok: false, reason: 'aborted' })
    expect(fetch.request).toHaveBeenCalledTimes(MAX_CONCURRENT_PARSES)

    await drain(fetch, [first])
  })

  // A body already past the text bound cannot hold more than the bound in heap,
  // however long the document is.
  it('cuts the text it keeps at the configured bound', async () => {
    const longText = Array.from(
      { length: 4000 },
      (_, i) => `Section ${i} of the general bylaws of this town`,
    ).join('\n')
    const body = await pdfBytes(longText)
    const web = new AgentWebService()
    vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'application/pdf',
      body,
    })

    const result = await read(ctxFor(web, pdfService, 'run-1'), {
      url: 'https://town.gov/long.pdf',
    })

    if (!result.ok) throw new Error('expected a read')
    expect(result.totalChars).toBeLessThanOrEqual(MAX_TEXT_CHARS)
  })
})
