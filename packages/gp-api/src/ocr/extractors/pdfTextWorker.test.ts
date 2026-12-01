import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import PDFDocument from 'pdfkit'
import { parsePdfTextInWorker, pdfTextWorkerPath } from './pdfTextWorker'

// A real two-page PDF, generated here rather than checked in: the point of the
// test is that pdfjs actually parses bytes on another thread, so the input has
// to be a genuine PDF with a text layer.
const makePdf = async (texts: string[]): Promise<Uint8Array> => {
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
  return new Uint8Array(Buffer.concat(chunks))
}

// pdfjs parses on whichever thread calls it, so "did a worker run" is not
// observable from the result alone. The resolver points at a real file that only
// exists because SWC emits it, and the parse only succeeds if that thread has
// `pdf-parse` — both of which a main-thread call would not prove.
describe('parsePdfTextInWorker', () => {
  it('resolves a worker file next to the compiled client', () => {
    expect(pdfTextWorkerPath()).toBe(
      join(__dirname, '..', 'workers', 'pdfText.worker.js'),
    )
    expect(readFileSync(pdfTextWorkerPath(), 'utf8')).toContain(
      'worker_threads',
    )
  })

  it('extracts a PDF text layer through the worker', async () => {
    const pdf = await makePdf([
      'Chapter 1 General Provisions',
      'Chapter 5 Animals and Fowl',
    ])

    const result = await parsePdfTextInWorker(pdf, {
      deadlineMs: 30_000,
      maxPages: 400,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.pages).toBe(2)
    expect(result.value.text).toContain('Chapter 1 General Provisions')
    expect(result.value.text).toContain('Chapter 5 Animals and Fowl')
  })

  // The cap is a page bound on the walk, which is the CPU. The document's real
  // page count still comes back, so a caller can say its TOC is partial.
  it('caps the pages walked and reports the real page count', async () => {
    const pdf = await makePdf(
      Array.from({ length: 5 }, (_, i) => `Section ${i + 1} of the code`),
    )

    const result = await parsePdfTextInWorker(pdf, {
      deadlineMs: 30_000,
      maxPages: 2,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.pages).toBe(5)
    expect(result.value.pagesParsed).toBe(2)
    expect(result.value.text).toContain('Section 1')
    expect(result.value.text).not.toContain('Section 5')
  })

  // The deadline terminates the worker rather than abandoning it: a parse that
  // runs past the ceiling comes back timedOut, not as a partial document.
  it('returns timedOut and stops the worker at the deadline', async () => {
    const pdf = await makePdf(
      Array.from({ length: 200 }, (_, i) => `Section ${i + 1}`),
    )

    const result = await parsePdfTextInWorker(pdf, {
      deadlineMs: 1,
      maxPages: 400,
    })

    expect(result).toEqual({ ok: false, reason: 'timedOut' })
  })

  it('returns timedOut without starting when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const pdf = await makePdf(['Chapter 1'])

    const result = await parsePdfTextInWorker(pdf, {
      deadlineMs: 30_000,
      signal: controller.signal,
    })

    expect(result).toEqual({ ok: false, reason: 'timedOut' })
  })

  it('aborts a parse in flight when the caller cancels', async () => {
    const controller = new AbortController()
    const pdf = await makePdf(
      Array.from({ length: 200 }, (_, i) => `Section ${i + 1}`),
    )

    const pending = parsePdfTextInWorker(pdf, {
      deadlineMs: 30_000,
      signal: controller.signal,
    })
    controller.abort()

    expect(await pending).toEqual({ ok: false, reason: 'timedOut' })
  })

  it('reports a corrupt PDF as a parse failure, not a throw', async () => {
    const result = await parsePdfTextInWorker(new Uint8Array([1, 2, 3, 4]), {
      deadlineMs: 30_000,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('parseFailed')
  })
})
