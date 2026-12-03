import { MimeTypes } from 'http-constants-ts'
import { z } from 'zod'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import { PAGE_CHARS } from '@/agents/tools/fetchPage'
import { defineTool, type ToolContext } from '@/agents/tools/tool'
import {
  MAX_CACHED_RUNS,
  PDF_PARSE_DEADLINE_MS,
  parseLimit,
  readPdfText,
} from './pdfText.util'

// A code PDF is a document, not a page. The PMF Engine captured city codes up
// to 50 MB and gp-api's plain-HTTP page cap refuses one at 10 MB, so this read
// alone raises that cap — still bounded, and still behind the same
// private-address guard on every redirect hop, because it is the same client.
export const MAX_PDF_BYTES = 50 * 1024 * 1024

// The text kept from one document. The largest real code PDF found (38 MB,
// 816 pages) yielded 764k characters, so this covers it with room and still
// bounds what one document can pin in a task's heap.
const MAX_TEXT_CHARS = 1_000_000

// How many runs' documents the process keeps at once. The cache exists so a
// second read of the same URL is a slice rather than a re-fetch, which the
// instruction requires; it must not become a store that outlives the runs using
// it. A failed attempt with retries left releases nothing (the agent engine
// calls `onFailure` only on the last attempt), and pg-boss may hand the retry to
// another task, so an entry can otherwise sit here for the process's life.
// Bounded by count and idle age, it is collected either way.
const CACHE_IDLE_MS = 15 * 60 * 1000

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
type RunDocuments = {
  documents: Map<string, Promise<ParsedDocument | ReadFailure>>
  lastUsed: number
}

const documentsByRun = new Map<string, RunDocuments>()

export const releaseCodePdfCache = (runId: string): void => {
  documentsByRun.delete(runId)
}

// Oldest first, so the least recently used entry is the one dropped. Called on
// every read, so the bound holds without a timer and a run that ends its cache
// is reclaimed by the next run's first read.
const evictStale = (now: number): void => {
  for (const [runId, entry] of documentsByRun) {
    if (now - entry.lastUsed > CACHE_IDLE_MS) documentsByRun.delete(runId)
  }
  while (documentsByRun.size > MAX_CACHED_RUNS) {
    const oldest = [...documentsByRun.entries()].sort(
      (a, b) => a[1].lastUsed - b[1].lastUsed,
    )[0]
    if (!oldest) break
    documentsByRun.delete(oldest[0])
  }
}

// Fetch and parse inside ONE slot: the body is what costs memory before pdfjs
// allocates anything, so a limit that only wrapped the parse would still let
// every caller hold its own 50 MB body.
const fetchAndParse = (url: string, ctx: ToolContext) =>
  parseLimit(() => fetchAndParseInSlot(url, ctx))

const fetchAndParseInSlot = async (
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
    const now = Date.now()
    evictStale(now)
    const entry = documentsByRun.get(ctx.runId) ?? {
      documents: new Map<string, Promise<ParsedDocument | ReadFailure>>(),
      lastUsed: now,
    }
    entry.lastUsed = now
    documentsByRun.set(ctx.runId, entry)
    const documents: Map<
      string,
      Promise<ParsedDocument | ReadFailure>
    > = entry.documents
    const started = documents.get(url) ?? fetchAndParse(url, ctx)
    documents.set(url, started)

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
