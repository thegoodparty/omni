import { MimeTypes } from 'http-constants-ts'
import { z } from 'zod'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import { PAGE_CHARS } from '@/agents/tools/fetchPage'
import { defineTool, type ToolContext } from '@/agents/tools/tool'
import { PDF_PARSE_DEADLINE_MS, readPdfText } from './pdfText.util'

// A code PDF is a document, not a page. The PMF Engine captured city codes up
// to 50 MB and gp-api's plain-HTTP page cap refuses one at 10 MB, so this read
// alone raises that cap — still bounded, and still behind the same
// private-address guard on every redirect hop, because it is the same client.
export const MAX_PDF_BYTES = 50 * 1024 * 1024

// The text kept from one document. A code of ordinances is prose, and 4M
// characters is far past any real one; past this the read is cut rather than
// letting one pathological file sit in a task's heap for the length of a run.
const MAX_TEXT_CHARS = 4_000_000

const PAGE_MARKER = /-- \d+ of \d+ --/g

const readCodePdfInput = z.object({
  url: z.string().describe('Absolute http(s) URL of a PDF'),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Character offset to read on from. Omit on the first read of a document.',
    ),
})

type ParsedDocument = {
  ok: true
  text: string
  pages: number | null
  pagesParsed: number | null
  finalUrl: string
  status: number
}

type ReadFailure = { ok: false; reason: string }

// The parsed text of each document this run has read, so paging through one
// costs neither a second fetch nor a second parse. This is process state, so a
// run gives its entry back when it ends (`releaseCodePdfCache`) or a task that
// served thousands of runs would hold every code it ever read.
//
// The map is created on first use and kept, and an in-flight read is registered
// before it awaits: the prompt asks for up to three candidates in parallel, and
// a read that only inserted after its own fetch would let its siblings each
// start a fresh map and re-fetch a document another had already begun.
const documentsByRun = new Map<
  string,
  Map<string, Promise<ParsedDocument | ReadFailure>>
>()

export const releaseCodePdfCache = (runId: string): void => {
  documentsByRun.delete(runId)
}

const fetchAndParse = async (
  url: string,
  ctx: ToolContext,
): Promise<ParsedDocument | ReadFailure> => {
  const page = await ctx.get(AgentWebService).get(ctx, url, MAX_PDF_BYTES)
  if (!page.ok) return page
  if (page.status < 200 || page.status >= 300) {
    return { ok: false, reason: 'http_error' }
  }
  // The publisher's own type, not the extension: a DocumentCenter URL carries
  // no suffix, and an HTML 404 page served at a PDF path is not a document.
  if (page.contentType !== MimeTypes.APPLICATION_PDF) {
    return { ok: false, reason: 'not_a_pdf' }
  }

  const parsed = await readPdfText(new Uint8Array(page.body), {
    deadlineMs: PDF_PARSE_DEADLINE_MS,
    signal: ctx.signal,
  })
  if (!parsed.ok) return { ok: false, reason: `pdf_${parsed.reason}` }
  return {
    ok: true,
    text: parsed.value.text.slice(0, MAX_TEXT_CHARS),
    pages: parsed.value.pages,
    pagesParsed: parsed.value.pagesParsed,
    finalUrl: page.finalUrl,
    status: page.status,
  }
}

export const readCodePdf = defineTool({
  description: `Read a PDF as text: up to ${PAGE_CHARS} characters a call, with its page count. Pass offset to read on, or call it again on the same url to page through the document you already hold. Use this for a code published as a PDF, which fetchPage refuses.`,
  input: readCodePdfInput,
  execute: async ({ url, offset = 0 }, ctx) => {
    const documents =
      documentsByRun.get(ctx.runId) ??
      new Map<string, Promise<ParsedDocument | ReadFailure>>()
    const started = documents.get(url) ?? fetchAndParse(url, ctx)
    documents.set(url, started)
    documentsByRun.set(ctx.runId, documents)

    const held = await started
    // A failure is not cached against the URL: the next read of it is a fresh
    // attempt, as a transient 429 or a busy parse has to be.
    if (!held.ok) {
      documents.delete(url)
      return held
    }

    // pdf-parse separates pages with a `-- n of m --` marker of its own, so a
    // scan with no text layer still yields those and nothing else.
    if (held.text.replace(PAGE_MARKER, '').trim() === '') {
      return { ok: false, reason: 'no_text' }
    }

    const content = held.text.slice(offset, offset + PAGE_CHARS)
    return {
      ok: true,
      url,
      finalUrl: held.finalUrl,
      status: held.status,
      content,
      offset,
      totalChars: held.text.length,
      pages: held.pages,
      truncated: offset + content.length < held.text.length,
      // The document has more pages than the parse walked, so any structure
      // read from this text is honestly partial.
      pagesTruncated:
        held.pages !== null &&
        held.pagesParsed !== null &&
        held.pagesParsed < held.pages,
    }
  },
})
