import { describe, expect, it } from 'vitest'
import {
  MAX_CACHED_RUNS,
  pdfPage,
  releasePdfCache,
  type PdfDocument,
} from './pdfDocument.util'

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

  it('gives a run\u2019s documents back on request', () => {
    // The cache is process state, so the one thing a caller must be able to do
    // is release it; `readCodePdf` and `readAgenda` both export this.
    expect(() => releasePdfCache('run-that-never-read')).not.toThrow()
    expect(MAX_CACHED_RUNS).toBeGreaterThan(0)
  })
})
