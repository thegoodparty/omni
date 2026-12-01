import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import type { ToolContext } from '@/agents/tools/tool'
import { readCodePdf, releaseCodePdfCache } from './readCodePdf.tool'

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
