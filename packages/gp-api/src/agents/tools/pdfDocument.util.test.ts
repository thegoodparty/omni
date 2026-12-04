import { describe, expect, it, vi } from 'vitest'
import {
  createPdfDocumentCache,
  pdfPage,
  type PdfDocument,
  type PdfReadResult,
} from './pdfDocument.util'
import type { ToolContext } from './tool'

const base: PdfDocument = {
  text: 'Line one\n-- 1 of 2 --\nLine two',
  pages: 2,
  pagesParsed: 2,
  finalUrl: null,
  status: null,
}

const document = (overrides: Partial<PdfDocument> = {}): PdfDocument => ({
  ...base,
  ...overrides,
})

describe('pdfPage', () => {
  it('keeps the parser\u2019s page markers in the text it returns', () => {
    const page = pdfPage(document(), 0)

    expect(page).toMatchObject({ ok: true, pages: 2, pagesTruncated: false })
    expect(page.ok ? page.content : '').toContain('-- 1 of 2 --')
  })

  it('reports a read capped before the document ended as page-truncated, not short', () => {
    const page = pdfPage(document({ pages: 900, pagesParsed: 400 }), 0)

    expect(page).toMatchObject({ ok: true, pages: 900, pagesTruncated: true })
  })

  it('reports the character window and whether more text follows it', () => {
    const held = document({ text: 'a'.repeat(30_000) })

    const first = pdfPage(held, 0)
    const last = pdfPage(held, 29_000)

    expect(first).toMatchObject({
      ok: true,
      truncated: true,
      totalChars: 30_000,
    })
    expect(last).toMatchObject({ ok: true, truncated: false })
  })

  it('is no_text for a scan, whose only text is the page markers', () => {
    const page = pdfPage(document({ text: '-- 1 of 2 --\n-- 2 of 2 --' }), 0)

    expect(page).toEqual({ ok: false, reason: 'no_text' })
  })
})

const ctx = (runId: string): ToolContext => ({
  runId,
  stepKey: '0',
  organizationSlug: 'eo-test',
  signal: new AbortController().signal,
  get: () => {
    throw new Error('unexpected provider')
  },
})

const source = {
  kind: 'object',
  bucket: 'test',
  key: 'agenda.pdf',
  maxBytes: 50 * 1024 * 1024,
} as const

const parsed = { ok: true, ...document({ text: 'a'.repeat(200) }) } as const

describe('PDF document cache', () => {
  it('evicts the least recently used completed text only when it exceeds the byte budget', async () => {
    const load = vi.fn().mockResolvedValue(parsed)
    const { readPdfDocument } = createPdfDocumentCache(1_500, load)
    const read = (runId: string) => readPdfDocument(ctx(runId), source)

    await read('run-a')
    await read('run-b')
    await read('run-a')
    expect(load).toHaveBeenCalledTimes(2)

    const third = Promise.withResolvers<PdfReadResult>()
    load.mockReturnValueOnce(third.promise)
    const pending = read('run-c')
    await read('run-b')
    await read('run-a')
    expect(load).toHaveBeenCalledTimes(3)
    const duplicate = read('run-c')
    third.resolve(parsed)
    await expect(Promise.all([pending, duplicate])).resolves.toEqual([
      parsed,
      parsed,
    ])

    await read('run-c')
    await read('run-a')
    expect(load).toHaveBeenCalledTimes(3)
    await read('run-b')
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('returns an oversized document without retaining it or evicting smaller entries', async () => {
    const oversized = { ...parsed, text: 'a'.repeat(400) }
    const load = vi
      .fn()
      .mockResolvedValue(oversized)
      .mockResolvedValueOnce(parsed)
    const { readPdfDocument } = createPdfDocumentCache(1_000, load)
    const read = (runId: string) => readPdfDocument(ctx(runId), source)

    await read('run-a')
    await expect(read('run-b')).resolves.toEqual(oversized)
    await read('run-a')
    await expect(read('run-b')).resolves.toEqual(oversized)
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('releases only the named run and does not repopulate it from a pending read', async () => {
    const first = Promise.withResolvers<PdfReadResult>()
    const load = vi
      .fn()
      .mockResolvedValue(parsed)
      .mockReturnValueOnce(first.promise)
    const { readPdfDocument, releasePdfCache } = createPdfDocumentCache(
      1_500,
      load,
    )
    const read = (runId: string) => readPdfDocument(ctx(runId), source)

    const pending = read('run-a')
    await read('run-ab')
    releasePdfCache('run-a')
    first.resolve(parsed)
    await pending

    await read('run-ab')
    expect(load).toHaveBeenCalledTimes(2)
    await read('run-a')
    expect(load).toHaveBeenCalledTimes(3)
    releasePdfCache('run-a')
    await read('run-a')
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('expires idle documents but keeps those read more recently', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    try {
      const load = vi.fn().mockResolvedValue(parsed)
      const { readPdfDocument } = createPdfDocumentCache(1_500, load)
      const read = (runId: string) => readPdfDocument(ctx(runId), source)

      await read('run-a')
      await read('run-b')
      now.mockReturnValue(10 * 60 * 1000)
      await read('run-b')
      now.mockReturnValue(16 * 60 * 1000)
      await read('run-a')
      await read('run-b')
      expect(load).toHaveBeenCalledTimes(3)
    } finally {
      now.mockRestore()
    }
  })

  it('retries a rejected read', async () => {
    const error = new Error('read failed')
    const load = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(parsed)
    const { readPdfDocument } = createPdfDocumentCache(1_500, load)

    await expect(readPdfDocument(ctx('run-a'), source)).rejects.toBe(error)
    await expect(readPdfDocument(ctx('run-a'), source)).resolves.toEqual(parsed)
    expect(load).toHaveBeenCalledTimes(2)
  })
})
