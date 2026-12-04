import { describe, expect, it } from 'vitest'
import PDFDocument from 'pdfkit'
import {
  LARGE_DOCUMENT_BYTES,
  LARGE_READ_WORST_BYTES,
  MAX_CONCURRENT_PARSES,
  readPdfText,
  TASK_PDF_BUDGET_BYTES,
  WORST_READ_BYTES,
  withParseSlot,
} from './pdfText.util'
import { USER_AGENDA_MAX_BYTES } from '@/meetings/schemas/userAgendaUpload.schema'

// A real PDF text layer, generated here rather than checked in: the point is
// that pdfjs actually parses bytes on another thread, so the input has to be a
// genuine document.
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

describe('readPdfText', () => {
  it('extracts a text layer on a worker thread', async () => {
    const pdf = await makePdf([
      'Chapter 1 General Provisions',
      'Chapter 5 Animals',
    ])

    const result = await readPdfText(pdf, { deadlineMs: 60_000 })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.pages).toBe(2)
    expect(result.value.text).toContain('Chapter 1 General Provisions')
    expect(result.value.text).toContain('Chapter 5 Animals')
  })

  it('transfers the caller\u2019s buffer instead of copying it', async () => {
    // The transfer is observable: a moved buffer is detached, so its byteLength
    // reads 0 afterwards. A copy would leave it intact.
    const pdf = await makePdf(['Chapter 1 General Provisions'])
    expect(pdf.byteLength).toBeGreaterThan(0)

    const result = await readPdfText(pdf, { deadlineMs: 60_000 })

    expect(result.ok).toBe(true)
    expect(pdf.byteLength).toBe(0)
  })

  it('keeps the limit and the measured per-read cost inside the task budget', () => {
    // The limit alone is not a safety property: what matters is that the number
    // of reads at once, times the worst read measured, still fits. Raising the
    // limit past the budget has to fail here rather than in a killed task.
    expect(MAX_CONCURRENT_PARSES * WORST_READ_BYTES).toBeLessThanOrEqual(
      TASK_PDF_BUDGET_BYTES,
    )
  })

  it('fits an agenda packet too, which is read past the public code cap', () => {
    // A packet is allowed to be larger than the code cap, and a read at that
    // size must still fit the task: the large read runs alone, so its own
    // extrapolated worst case is the whole budget it takes, not that times
    // MAX_CONCURRENT_PARSES. Losing either half of this fails here.
    expect(USER_AGENDA_MAX_BYTES).toBeGreaterThan(LARGE_DOCUMENT_BYTES)
    expect(LARGE_READ_WORST_BYTES).toBeLessThanOrEqual(TASK_PDF_BUDGET_BYTES)
  })

  it('runs a large read alone and gives every slot back', async () => {
    let inFlight = 0
    let peak = 0
    const read = async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 50))
      inFlight -= 1
    }
    await Promise.all(
      Array.from({ length: MAX_CONCURRENT_PARSES + 2 }, () =>
        withParseSlot(LARGE_DOCUMENT_BYTES + 1, read),
      ),
    )
    expect(peak).toBe(1)

    // Released, so the ordinary three-at-once path is untouched afterwards.
    inFlight = 0
    peak = 0
    await Promise.all(
      Array.from({ length: MAX_CONCURRENT_PARSES }, () =>
        withParseSlot(LARGE_DOCUMENT_BYTES, read),
      ),
    )
    expect(peak).toBe(MAX_CONCURRENT_PARSES)
  })

  it('gives its slot back when a parse is aborted, so later parses still run', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      readPdfText(await makePdf(['x']), { signal: controller.signal }),
    ).resolves.toMatchObject({ ok: false, reason: 'timeout' })

    const pdf = await makePdf(['Chapter 1 General Provisions'])
    await expect(
      readPdfText(pdf, { deadlineMs: 60_000 }),
    ).resolves.toMatchObject({ ok: true })
  })
})
