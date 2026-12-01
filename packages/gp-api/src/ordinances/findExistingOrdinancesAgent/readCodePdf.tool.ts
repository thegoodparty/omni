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

// One document, parsed once. The text is kept so paging costs no second
// download or second parse.
type ParsedDocument = {
  text: string
  pages: number | null
  finalUrl: string
  status: number
}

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
// is a synchronous walk with no cancellation, so a `Promise.race` deadline
// would reject the tool while the parser kept the worker's CPU and the whole
// buffer — worse than letting one bounded document finish.
@Injectable()
export class OrdinancePdfService {
  // Per-run. A task that dies and resumes starts empty, which costs one refetch
  // rather than serving a wrong answer.
  private readonly documentsByRun = new Map<string, Map<string, RunDocument>>()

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

    let parsed: ParsedDocument
    try {
      parsed = {
        ...(await parsePdfText(new Uint8Array(page.body))),
        finalUrl: page.finalUrl,
        status: page.status,
      }
    } catch {
      return { ok: false, reason: 'parse_failed' }
    }
    if (!hasTextLayer(parsed.text)) return { ok: false, reason: 'no_text' }
    return { ...parsed, url, nextOffset: 0 }
  }
}

export const readCodePdf = defineTool({
  description: `Read a PDF's text layer, up to ${PDF_CHARS} characters a call. Use it for a code of ordinances or bylaws published as a PDF, which fetchPage cannot read. Re-read the same url with no offset to continue where that read stopped, or pass offset. Each document is fetched and parsed once a run. A scanned PDF with no text layer returns no_text.`,
  input: readCodePdfInput,
  execute: (input, ctx) => ctx.get(OrdinancePdfService).read(input, ctx),
})
