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
// its own thread (pdfText.util), the process-wide slot, and the run-keyed cache.
// Two agents read documents now — `readCodePdf` a code published on the
// public web, `readAgenda` the packet an official uploaded — and a second copy
// of any of this would be a second parse limit for one process's memory,
// which is the bound the whole thing exists to hold.

// The text kept from one document. The largest real code PDF found (38 MB, 816
// pages) yielded 764k characters, so this covers it with room and still bounds
// what one document can pin in a task's heap.
const MAX_PDF_TEXT_CHARS = 1_000_000

const PAGE_MARKER = /-- \d+ of \d+ --/g

// A failed attempt with retries left releases nothing (`onFailure` runs only
// on the last attempt), and pg-boss may retry on a different task.
const CACHE_IDLE_MS = 15 * 60 * 1000

// This bounds accounted data retained by the completed cache, not process
// RSS. Downloads and worker memory are separately limited by the parse slots.
const MAX_PDF_CACHE_BYTES = 150_000_000
const CACHE_ENTRY_OVERHEAD_BYTES = 256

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
    // A sliced string can keep the entire parser output alive in V8.
    text:
      parsed.value.text.length <= MAX_PDF_TEXT_CHARS
        ? parsed.value.text
        : Buffer.from(
            parsed.value.text.slice(0, MAX_PDF_TEXT_CHARS),
            'utf16le',
          ).toString('utf16le'),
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

type CompletedDocument = {
  result: Extract<PdfReadResult, { ok: true }>
  bytes: number
  lastUsed: number
}

const runKeyPrefix = (runId: string) => `${JSON.stringify(runId)}:`

export const createPdfDocumentCache = (
  maxCacheBytes: number,
  load: typeof readSized,
) => {
  const completed = new Map<string, CompletedDocument>()
  // Pending reads share a promise, but cannot evict completed text or be
  // evicted by byte pressure and start a duplicate fetch.
  const pending = new Map<string, Promise<PdfReadResult>>()
  let cachedBytes = 0

  const evict = (key: string, entry: CompletedDocument): void => {
    completed.delete(key)
    cachedBytes -= entry.bytes
  }

  const releasePdfCache = (runId: string): void => {
    const prefix = runKeyPrefix(runId)
    for (const [key, entry] of completed) {
      if (key.startsWith(prefix)) evict(key, entry)
    }
    for (const key of pending.keys()) {
      if (key.startsWith(prefix)) pending.delete(key)
    }
  }

  const readPdfDocument = async (
    ctx: ToolContext,
    source: PdfSource,
  ): Promise<PdfReadResult> => {
    const now = performance.now()
    for (const [key, entry] of completed) {
      if (now - entry.lastUsed <= CACHE_IDLE_MS) break
      evict(key, entry)
    }

    const key = `${runKeyPrefix(ctx.runId)}${pdfSourceKey(source)}`
    const cached = completed.get(key)
    if (cached) {
      cached.lastUsed = now
      completed.delete(key)
      completed.set(key, cached)
      return cached.result
    }
    const inFlight = pending.get(key)
    if (inFlight) return inFlight

    const started: Promise<PdfReadResult> = load(source, ctx)
      .then((result) => {
        if (!result.ok || pending.get(key) !== started) return result
        const bytes =
          2 *
            (key.length + result.text.length + (result.finalUrl?.length ?? 0)) +
          CACHE_ENTRY_OVERHEAD_BYTES
        if (bytes > maxCacheBytes) return result

        for (const [oldKey, entry] of completed) {
          if (cachedBytes + bytes <= maxCacheBytes) break
          evict(oldKey, entry)
        }
        completed.set(key, { result, bytes, lastUsed: performance.now() })
        cachedBytes += bytes
        return result
      })
      .finally(() => {
        if (pending.get(key) === started) pending.delete(key)
      })
    pending.set(key, started)
    return started
  }

  return { readPdfDocument, releasePdfCache }
}

export const { readPdfDocument, releasePdfCache } = createPdfDocumentCache(
  MAX_PDF_CACHE_BYTES,
  readSized,
)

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
