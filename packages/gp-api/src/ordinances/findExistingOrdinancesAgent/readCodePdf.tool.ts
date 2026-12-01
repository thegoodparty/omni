import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import {
  AgentWebService,
  baseContentType,
} from '@/agents/tools/agentWeb.service'
import { defineTool, type ToolContext } from '@/agents/tools/tool'
import { parsePdfText } from '@/ocr/extractors/pdf.extractor'

// A code PDF is a document, not a page: the ordinance instruction captures city
// codes up to 50 MB, and gp-api's plain-HTTP page cap (10 MB) refuses a document
// the PMF Engine fetched. This is the one tool that raises that cap, to the same
// 50 MB the PMF Engine captures, still bounded, still behind the same
// private-address guard on every redirect hop.
export const MAX_PDF_BYTES = 50 * 1024 * 1024

// The same read window fetchPage uses, so the model's offset paging is one
// behaviour across both tools.
export const PDF_CHARS = 10_000

// A run reads a handful of documents; this is the ceiling past which its own
// step budget would already be gone. It exists so one run cannot hold eight
// 50 MB buffers plus their text.
export const MAX_DOCUMENTS_PER_RUN = 8

// The text kept from one document. A code of ordinances is prose, and 4M
// characters is far past any real one; past this the read is cut rather than
// letting one pathological file sit in a task's heap for the length of a run.
export const MAX_TEXT_CHARS = 4_000_000

// How many documents the PROCESS buffers and parses at once, across every run.
// `agentRun` takes 100 runs per task, so without this a burst of signups for
// towns that publish large code PDFs could put a dozen 50 MB buffers and their
// parses on one task. The parse itself runs in pdf-parse's worker thread, but
// the fetched bytes are this thread's memory until it is handed over.
export const MAX_CONCURRENT_PARSES = 1
// A caller that finds no slot does not queue without limit: the queue is this
// small, and past it the tool answers `busy` so the model reads what it already
// has. A dequeued caller keeps its slot; a cancelled one gives it back.
export const MAX_WAITING_PARSES = 2

const readCodePdfInput = z.object({
  url: z.string().describe('Absolute http(s) URL of a PDF'),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Character offset to read on from. Omit on the first read of a ' +
        'document. Omit too when re-reading the document you just read: that ' +
        'continues from where the last read stopped.',
    ),
})

type ReadCodePdfInput = z.infer<typeof readCodePdfInput>

type RunDocument = {
  url: string
  text: string
  pages: number | null
  finalUrl: string
  status: number
  // Where the last read of this document stopped, so a re-read of the same URL
  // with no offset continues rather than starting over.
  nextOffset: number
}

export type ReadCodePdfResult =
  | {
      ok: true
      url: string
      finalUrl: string
      status: number
      content: string
      offset: number
      totalChars: number
      pages: number | null
      truncated: boolean
    }
  | {
      ok: false
      reason:
        | 'invalid_url'
        | 'blocked_host'
        | 'too_many_redirects'
        | 'timeout'
        | 'too_large'
        | 'fetch_failed'
        | 'http_error'
        | 'unsupported_content_type'
        | 'parse_failed'
        | 'no_text'
        | 'bad_offset'
        | 'document_limit'
        | 'busy'
        | 'aborted'
      status?: number
      contentType?: string
    }

type ReadFailure = Extract<ReadCodePdfResult, { ok: false }>

const isPdf = (contentType: string): boolean =>
  baseContentType(contentType) === 'application/pdf'

// pdf-parse joins pages with `-- N of M --` markers of its own, which a scan
// with no text layer still emits: a document that is only markers has no text.
const hasTextLayer = (text: string): boolean =>
  text.replace(/^-- \d+ of \d+ --$/gm, '').trim() !== ''

// The ordinance agent's document reader. PDFs are documents, and `fetchPage`
// refuses them: it reads HTML and text only. This fetches the bytes through the
// same guarded web service and returns the text layer, paginated like a page.
// A scan with no text layer comes back `no_text` rather than being retried or
// OCR'd, for the same reason the PMF Engine's instruction bounds it: a scanned
// document is unverifiable, and OCR is a different tool's job.
//
// Deliberately not a shared agent tool. It carries per-run state this one agent
// needs and no other does. It also has no parse deadline on purpose: pdf-parse
// is a walk with no cancellation, so a `Promise.race` deadline would reject the
// tool while the parser kept the buffer — worse than letting one bounded
// document finish. What bounds the process instead is admission: one buffered
// fetch-and-parse at a time, a two-deep queue, and `busy` past that.
@Injectable()
export class OrdinancePdfService {
  // Per-run. A task that dies and resumes starts empty, which costs one refetch
  // rather than serving a wrong answer.
  private readonly documentsByRun = new Map<string, Map<string, RunDocument>>()

  private active = 0
  private readonly waiters: (() => void)[] = []

  private documentsFor(runId: string): Map<string, RunDocument> {
    const existing = this.documentsByRun.get(runId)
    if (existing) return existing
    const fresh = new Map<string, RunDocument>()
    this.documentsByRun.set(runId, fresh)
    return fresh
  }

  // Frees a finished run's documents, so the map cannot grow for the life of
  // the process. Safe for a run that read no PDF.
  release(runId: string): void {
    this.documentsByRun.delete(runId)
  }

  // One slot for one buffered fetch-and-parse. Resolves true when admitted,
  // false when the small queue is full or the run was cancelled while waiting.
  private async admit(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false
    if (this.active < MAX_CONCURRENT_PARSES) {
      this.active += 1
      return true
    }
    if (this.waiters.length >= MAX_WAITING_PARSES) return false

    return new Promise<boolean>((resolve) => {
      const admitWaiter = () => {
        signal.removeEventListener('abort', onAbort)
        // The slot was handed over by `release`, so `active` is already this
        // caller's and must not be incremented again.
        resolve(true)
      }
      const onAbort = () => {
        const at = this.waiters.indexOf(admitWaiter)
        if (at >= 0) this.waiters.splice(at, 1)
        resolve(false)
      }
      this.waiters.push(admitWaiter)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  // Gives a slot back: to the next waiter in line, or to the pool.
  private releaseSlot(): void {
    const next = this.waiters.shift()
    if (next) {
      next()
      return
    }
    this.active -= 1
  }

  async read(
    input: ReadCodePdfInput,
    ctx: ToolContext,
  ): Promise<ReadCodePdfResult> {
    const documents = this.documentsFor(ctx.runId)
    const cached = documents.get(input.url)
    if (!cached && documents.size >= MAX_DOCUMENTS_PER_RUN) {
      return { ok: false, reason: 'document_limit' }
    }

    const document = cached ?? (await this.fetchAndParse(input.url, ctx))
    if ('ok' in document) return document
    if (!cached) documents.set(input.url, document)

    const offset = input.offset ?? document.nextOffset
    if (offset >= document.text.length) {
      return { ok: false, reason: 'bad_offset' }
    }

    const content = document.text.slice(offset, offset + PDF_CHARS)
    document.nextOffset = offset + content.length
    return {
      ok: true,
      url: input.url,
      finalUrl: document.finalUrl,
      status: document.status,
      content,
      offset,
      totalChars: document.text.length,
      pages: document.pages,
      truncated: document.nextOffset < document.text.length,
    }
  }

  private async fetchAndParse(
    url: string,
    ctx: ToolContext,
  ): Promise<RunDocument | ReadFailure> {
    const admitted = await this.admit(ctx.signal)
    if (!admitted) {
      return {
        ok: false,
        reason: ctx.signal.aborted ? 'aborted' : 'busy',
      }
    }
    try {
      const page = await ctx.get(AgentWebService).get(ctx, url, MAX_PDF_BYTES)
      if (!page.ok) return page
      if (page.status < 200 || page.status >= 300) {
        return { ok: false, reason: 'http_error', status: page.status }
      }
      if (!isPdf(page.contentType)) {
        return {
          ok: false,
          reason: 'unsupported_content_type',
          contentType: page.contentType || 'unknown',
        }
      }

      let parsed: { text: string; pages: number | null }
      try {
        // `page.body` is already a Uint8Array, and pdf-parse takes ownership of
        // it, so it is handed over as is: copying it would hold two 50 MB
        // buffers at the one moment this cap exists for.
        parsed = await parsePdfText(page.body)
      } catch {
        return { ok: false, reason: 'parse_failed' }
      }
      if (!hasTextLayer(parsed.text)) return { ok: false, reason: 'no_text' }
      return {
        url,
        text: parsed.text.slice(0, MAX_TEXT_CHARS),
        pages: parsed.pages,
        finalUrl: page.finalUrl,
        status: page.status,
        nextOffset: 0,
      }
    } finally {
      this.releaseSlot()
    }
  }
}

export const readCodePdf = defineTool({
  description: `Read a PDF's text layer, up to ${PDF_CHARS} characters a call. Use it for a code of ordinances or bylaws published as a PDF, which fetchPage cannot read. Re-read the same url with no offset to continue where that read stopped, or pass offset. Each document is fetched and parsed once a run. A scanned PDF with no text layer returns no_text; busy means another document is being parsed and the run should try again or carry on.`,
  input: readCodePdfInput,
  execute: (input, ctx) => ctx.get(OrdinancePdfService).read(input, ctx),
})
