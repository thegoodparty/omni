import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import {
  AgentWebService,
  baseContentType,
} from '@/agents/tools/agentWeb.service'
import { defineTool, type ToolContext } from '@/agents/tools/tool'
import { parsePdfTextInWorker } from '@/ocr/extractors/pdfTextWorker'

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
const MAX_TEXT_CHARS = 4_000_000

// How many pages one parse walks. The walk is the CPU, and a code PDF is
// hundreds of pages of front matter, indexes and tables before the chapters; a
// document past this is truncated with `pagesTruncated` set rather than left to
// run unbounded. 400 pages is well past the largest real code seen (a 156-page
// bylaws) while still bounding one job.
export const MAX_PAGES_PER_PARSE = 400

// The hard ceiling for one parse, on its own thread. The worker is TERMINATED
// at this point, so a pathological file costs this much CPU and no more; pdfjs
// has no cancellation, so killing the thread is the only stop there is.
export const PDF_PARSE_DEADLINE_MS = 60_000

// How many documents the PROCESS buffers and parses at once, across every run.
// `agentRun` takes 100 runs per task, so without this a burst of signups for
// towns that publish large code PDFs could put a dozen 50 MB buffers and their
// parses on one task. The parse runs on a worker thread, so this bounds the
// threads and their buffers, not the event loop.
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
  // True when `MAX_PAGES_PER_PARSE` capped the walk, so the TOC a caller derives
  // from this text is honestly partial rather than the whole code.
  pagesTruncated: boolean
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
      // The document has more pages than the parse walked.
      pagesTruncated: boolean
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
        | 'parse_timeout'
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
// needs and no other does.
//
// The parse itself runs on a `worker_threads` worker (`parsePdfTextInWorker`):
// pdfjs disables its own worker on Node, so an in-thread parse would block the
// API's event loop for the length of the walk. Two bounds hold here — admission
// (one parse at a time in the process, a two-deep queue, `busy` past that) and
// the worker's own deadline and page cap, which terminate it rather than
// abandon it.
// What this process may retain for runs it has finished reading, or that died
// without reaching `release`. The reviewer's point: `release` runs only from
// `onArtifact`/`onFailure`, so a run whose earlier attempt parsed PDFs and was
// retried on ANOTHER task, or one that ended in `RunStoppedError` or a shutdown,
// never releases — and each run can hold 8 documents of 4M characters.
//
// So the cache is bounded by REAL retained weight and by a modest run count, not
// by run count alone. Both caps are deliberately small: this is a cache, and an
// evicted document costs a refetch rather than a wrong answer.
export const MAX_RETAINED_RUNS = 20
// Two full documents' worth of text. A code PDF's kept text is the heavy part;
// the parsed bytes are released when the worker exits.
export const MAX_RETAINED_CHARS = 8_000_000

type RunDocuments = {
  documents: Map<string, RunDocument>
  // Sum of retained text, so the cap is on memory rather than on run count.
  chars: number
  // Monotonic use order, for evicting the least recently read run.
  touched: number
}

@Injectable()
export class OrdinancePdfService {
  // Per-run. A task that dies and resumes starts empty, which costs one refetch
  // rather than serving a wrong answer.
  private readonly documentsByRun = new Map<string, RunDocuments>()
  // Runs with a read in flight. Never evicted: dropping a run's documents while
  // its parse is live would leave the caller holding a document the cache no
  // longer tracks, and the parse admission it holds must not be released early.
  private readonly inFlight = new Set<string>()
  private clock = 0

  // The weight cap. A field, not a constructor argument: Nest resolves a
  // provider's constructor parameters as injection tokens, so an optional
  // override there breaks the module graph. Tests set it directly.
  maxRetainedChars: number = MAX_RETAINED_CHARS
  maxTextChars: number = MAX_TEXT_CHARS

  private active = 0
  private readonly waiters: (() => void)[] = []

  private documentsFor(runId: string): Map<string, RunDocument> {
    const existing = this.documentsByRun.get(runId)
    if (existing) {
      existing.touched = ++this.clock
      return existing.documents
    }
    const fresh: RunDocuments = {
      documents: new Map(),
      chars: 0,
      touched: ++this.clock,
    }
    this.documentsByRun.set(runId, fresh)
    this.trimToCaps(runId)
    return fresh.documents
  }

  // Evicts least-recently-used runs until both caps hold, skipping the run that
  // is asking and any run with a read in flight.
  private trimToCaps(keepRunId: string): void {
    const totalChars = (): number => {
      let sum = 0
      for (const entry of this.documentsByRun.values()) sum += entry.chars
      return sum
    }
    const evictable = () =>
      [...this.documentsByRun.entries()]
        .filter(([runId]) => runId !== keepRunId && !this.inFlight.has(runId))
        .sort((a, b) => a[1].touched - b[1].touched)

    for (;;) {
      const overRuns = this.documentsByRun.size > MAX_RETAINED_RUNS
      const overChars = totalChars() > this.maxRetainedChars
      if (!overRuns && !overChars) return
      const [oldest] = evictable()
      // Every remaining run is the caller's or in flight: stop rather than drop
      // live work. The caller's own run is freed by `release`.
      if (!oldest) return
      this.documentsByRun.delete(oldest[0])
    }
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

    // A run with a read in flight is never evicted, and a parse it is admitted
    // for is never released early from here.
    this.inFlight.add(ctx.runId)
    let document: RunDocument | ReadCodePdfResult
    try {
      document = cached ?? (await this.fetchAndParse(input.url, ctx))
    } finally {
      this.inFlight.delete(ctx.runId)
    }
    if ('ok' in document) return document
    if (!cached) {
      documents.set(input.url, document)
      const entry = this.documentsByRun.get(ctx.runId)
      if (entry) {
        entry.chars += document.text.length
        this.trimToCaps(ctx.runId)
      }
    }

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
      pagesTruncated: document.pagesTruncated,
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

      // The body is transferred to the worker rather than copied, so the 50 MB
      // buffer exists once. It is unreadable here afterwards by design.
      const parsed = await parsePdfTextInWorker(page.body, {
        deadlineMs: PDF_PARSE_DEADLINE_MS,
        maxPages: MAX_PAGES_PER_PARSE,
        signal: ctx.signal,
      })
      if (!parsed.ok && parsed.reason === 'timedOut') {
        return { ok: false, reason: 'parse_timeout' }
      }
      if (!parsed.ok) return { ok: false, reason: 'parse_failed' }

      const text = parsed.value.text.trim()
      if (!hasTextLayer(text)) return { ok: false, reason: 'no_text' }
      return {
        url,
        text: text.slice(0, this.maxTextChars),
        pages: parsed.value.pages,
        pagesTruncated:
          parsed.value.pages !== null &&
          parsed.value.pagesParsed !== null &&
          parsed.value.pagesParsed < parsed.value.pages,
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
  description: `Read a PDF's text layer, up to ${PDF_CHARS} characters a call. Use it for a code of ordinances or bylaws published as a PDF, which fetchPage cannot read. Re-read the same url with no offset to continue where that read stopped, or pass offset. Each document is fetched and parsed once a run, on a worker thread. A scanned PDF with no text layer returns no_text. busy means another document is being parsed and the run should try again or carry on. parse_timeout means the parse hit its hard ceiling and was stopped. pagesTruncated means the document has more pages than were read, so a table of contents built from it is partial.`,
  input: readCodePdfInput,
  execute: (input, ctx) => ctx.get(OrdinancePdfService).read(input, ctx),
})
