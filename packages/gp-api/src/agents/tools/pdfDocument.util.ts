import { MimeTypes } from 'http-constants-ts'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { AgentWebService } from './agentWeb.service'
import { PAGE_CHARS } from './fetchPage'
import {
  PDF_PARSE_DEADLINE_MS,
  readPdfText,
  withParseSlot,
} from './pdfText.util'
import type { ToolContext } from './tool'

// One PDF read, for every agent that reads a document: the fetch, the parse on
// its own thread (pdfText.util), the process-wide slot, and the per-run cache.
// Two agents read documents now — `readCodePdf` a code published on the
// public web, `readAgenda` the packet an official uploaded — and a second copy
// of any of this would be a second parse limit for one process's memory,
// which is the bound the whole thing exists to hold.

// The text kept from one document. The largest real code PDF found (38 MB, 816
// pages) yielded 764k characters, so this covers it with room and still bounds
// what one document can pin in a task's heap.
const MAX_PDF_TEXT_CHARS = 1_000_000

const PAGE_MARKER = /-- \d+ of \d+ --/g

// How many runs' documents the process keeps at once. The cache exists so a
// second read of the same document is a slice rather than a re-fetch; it must
// not become a store that outlives the runs using it. A failed attempt with
// retries left releases nothing (the agent engine calls `onFailure` only on the
// last attempt), and pg-boss may hand the retry to another task, so an entry
// can otherwise sit here for the process's life. Bounded by count and idle age,
// it is collected either way.
const CACHE_IDLE_MS = 15 * 60 * 1000

export const MAX_CACHED_RUNS = 8

// Where a document comes from. `maxBytes` is the caller's cap: a publisher's
// code and an official's packet reach different sizes, and the cap is a product
// rule that belongs with the product, not here. A URL read holds no cap of its
// own beyond what the caller passes, so the fetch enforces it; an object read
// checks the stored length before it downloads anything.
export type PdfSource =
  | { kind: 'url'; url: string; maxBytes: number }
  | { kind: 'object'; bucket: string; key: string; maxBytes: number }

export type PdfDocument = {
  text: string
  pages: number | null
  pagesParsed: number | null
  finalUrl: string | null
  status: number | null
}

export type PdfReadFailure = { ok: false; reason: string }
export type PdfReadResult = ({ ok: true } & PdfDocument) | PdfReadFailure

const pdfSourceKey = (source: PdfSource): string =>
  source.kind === 'url'
    ? `url:${source.url}`
    : `object:${source.bucket}/${source.key}`

type PdfBytes =
  | {
      ok: true
      bytes: Buffer
      finalUrl: string | null
      status: number | null
    }
  | PdfReadFailure

// A read is sized before it starts, because that is when the slot has to be
// chosen. An object's size is its stored length, one HEAD away. A URL's is the
// cap the caller passed, which the fetch enforces, so a public read costs no
// extra request to size itself.
type PdfSize = { ok: true; bytes: number | null } | PdfReadFailure

const sizeOf = async (
  source: PdfSource,
  ctx: ToolContext,
): Promise<PdfSize> => {
  if (source.kind === 'url') return { ok: true, bytes: null }
  const head = await ctx.get(S3Service).headObject(source.bucket, source.key)
  if (!head) return { ok: false, reason: 'not_found' }
  if (head.contentLength !== null && head.contentLength > source.maxBytes) {
    return { ok: false, reason: 'too_large' }
  }
  return { ok: true, bytes: head.contentLength }
}

const bytesOf = async (
  source: PdfSource,
  ctx: ToolContext,
): Promise<PdfBytes> => {
  if (source.kind === 'object') {
    const body = await ctx
      .get(S3Service)
      .getFileBytes(source.bucket, source.key)
    if (!body) return { ok: false, reason: 'not_found' }
    if (body.byteLength > source.maxBytes) {
      return { ok: false, reason: 'too_large' }
    }
    return { ok: true, bytes: body, finalUrl: null, status: null }
  }

  const page = await ctx
    .get(AgentWebService)
    .get(ctx, source.url, source.maxBytes)
  if (!page.ok) return page
  if (page.status < 200 || page.status >= 300) {
    return { ok: false, reason: 'http_error' }
  }
  // The publisher's own type, not the extension: a DocumentCenter URL carries
  // no suffix, and an HTML 404 page served at a PDF path is not a document.
  if (page.contentType !== MimeTypes.APPLICATION_PDF) {
    return { ok: false, reason: 'not_a_pdf' }
  }
  return {
    ok: true,
    bytes: page.body,
    finalUrl: page.finalUrl,
    status: page.status,
  }
}

// Fetch and parse inside ONE slot: the body is what costs memory before pdfjs
// allocates anything, so a limit that only wrapped the parse would still let
// every caller hold its own body.
const readInSlot = async (
  source: PdfSource,
  ctx: ToolContext,
): Promise<PdfReadResult> => {
  const fetched = await bytesOf(source, ctx)
  if (!fetched.ok) return fetched

  const parsed = await readPdfText(new Uint8Array(fetched.bytes), {
    deadlineMs: PDF_PARSE_DEADLINE_MS,
    signal: ctx.signal,
  })
  if (!parsed.ok) return { ok: false, reason: `pdf_${parsed.reason}` }
  return {
    ok: true,
    text: parsed.value.text.slice(0, MAX_PDF_TEXT_CHARS),
    pages: parsed.value.pages,
    pagesParsed: parsed.value.pagesParsed,
    finalUrl: fetched.finalUrl,
    status: fetched.status,
  }
}

const readSized = async (
  source: PdfSource,
  ctx: ToolContext,
): Promise<PdfReadResult> => {
  const size = await sizeOf(source, ctx)
  if (!size.ok) return size
  // Without a stored length (a URL, an object HEAD could not size) the caller's
  // own cap is what the read may reach, so that is what it holds.
  return withParseSlot(size.bytes ?? source.maxBytes, () =>
    readInSlot(source, ctx),
  )
}

// The parsed document of each source this run has read, so paging through one
// costs neither a second read nor a second parse. This is process state, so a
// run gives its entry back when it ends (`releasePdfCache`) or a task that
// served thousands of runs would hold every document it ever read.
//
// The map is created on first use and kept, and an in-flight read is registered
// before it awaits: a prompt may ask for several candidates in parallel, and a
// read that only inserted after its own fetch would let its siblings each start
// a fresh map and re-read a document another had already begun.
type RunDocuments = {
  documents: Map<string, Promise<PdfReadResult>>
  lastUsed: number
}

const documentsByRun = new Map<string, RunDocuments>()

export const releasePdfCache = (runId: string): void => {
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

export const readPdfDocument = async (
  ctx: ToolContext,
  source: PdfSource,
): Promise<PdfReadResult> => {
  const now = Date.now()
  evictStale(now)
  const entry = documentsByRun.get(ctx.runId) ?? {
    documents: new Map<string, Promise<PdfReadResult>>(),
    lastUsed: now,
  }
  entry.lastUsed = now
  documentsByRun.set(ctx.runId, entry)

  const key = pdfSourceKey(source)
  const started = entry.documents.get(key) ?? readSized(source, ctx)
  entry.documents.set(key, started)

  const evictRead = () => {
    if (entry.documents.get(key) === started) entry.documents.delete(key)
  }
  const held = await started.catch((error: Error) => {
    evictRead()
    throw error
  })
  // A failure is not cached against the source: the next read of it is a fresh
  // attempt, as a transient 429 or a busy parse has to be.
  if (!held.ok) evictRead()
  return held
}

export type PdfPageResult =
  | { ok: false; reason: 'no_text' }
  | {
      ok: true
      content: string
      offset: number
      totalChars: number
      truncated: boolean
      pages: number | null
      pagesTruncated: boolean
      finalUrl: string | null
      status: number | null
    }

// One page of characters out of a held document. `pages` is the document's real
// count, so a read that walked only MAX_PAGES_PER_PARSE pages of it says so in
// `pagesTruncated` rather than reading as a short document.
export const pdfPage = (
  document: PdfDocument,
  offset: number,
): PdfPageResult => {
  // pdf-parse separates pages with a `-- n of m --` marker of its own, so a
  // scan with no text layer still yields those and nothing else.
  if (document.text.replace(PAGE_MARKER, '').trim() === '') {
    return { ok: false, reason: 'no_text' }
  }

  const content = document.text.slice(offset, offset + PAGE_CHARS)
  return {
    ok: true,
    content,
    offset,
    totalChars: document.text.length,
    truncated: offset + content.length < document.text.length,
    pages: document.pages,
    pagesTruncated:
      document.pages !== null &&
      document.pagesParsed !== null &&
      document.pagesParsed < document.pages,
    finalUrl: document.finalUrl,
    status: document.status,
  }
}
