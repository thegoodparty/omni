import { z } from 'zod'
import { parseIsoDateAsUTC } from '@/shared/util/date.util'
import {
  chargePageChars,
  chargeSearch,
  markPagesRead,
  pagesAlreadyRead,
  parsedPacket,
  remainingPageChars,
  type PacketSource,
} from './agendaPacketCache'
import { PrismaService } from '@/prisma/prisma.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import {
  AgentWebService,
  baseContentType,
} from '@/agents/tools/agentWeb.service'
import { defineTool, type ToolContext } from '@/agents/tools/tool'

// One call's worth of packet text. A packet is 30-100+ pages, so the tool is
// page-addressed: the model names the pages it wants next rather than reading
// the whole document into one result.
const PAGES_PER_CALL = 8
// A search result is a set of pointers, not text: enough of a hit to show what
// it is, and never a page body. At most one read call's worth, so the pages a
// search names can be read in a single follow-up.
const HITS_PER_SEARCH = PAGES_PER_CALL
const CHARS_PER_HIT = 120
const CHARS_PER_CALL = 30_000
// A fetched packet is held to a packet-sized bound rather than the web tool's
// general 10 MB: a compiled council packet is routinely past that.
const MAX_PDF_BYTES = 75 * 1024 * 1024

// Hosts and query shapes that mean "a storage object, not a public document".
//
// A public agency putting its packet on an object store is normal and allowed —
// a CDN host or a public bucket endpoint publishes the same bytes as any other
// web server. What is refused is the family of URLs that carry authority
// instead of publishing a document: a signed URL hands whoever holds it a
// capability, and a presigned object for one office's upload would let a run
// read another office's file. Those are capability URLs, and the run already
// has exactly one way to read an uploaded packet: its own `UserAgendaUpload`
// row.
const CREDENTIAL_QUERY_PARAMS = [
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'x-goog-signature',
  'x-goog-credential',
  'sig',
  'signature',
  'se',
  'sp',
  'sv',
  'token',
  'access_token',
  'apikey',
  'api_key',
  'key',
]

const credentialRefusal = (url: string): string | null => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return 'invalid_url'
  }
  // A URL carrying userinfo (`https://user:pass@host/`) is a credential.
  if (parsed.username !== '' || parsed.password !== '')
    return 'credentialed_url'
  const names = new Set(
    [...parsed.searchParams.keys()].map((name) => name.toLowerCase()),
  )
  if (CREDENTIAL_QUERY_PARAMS.some((param) => names.has(param))) {
    return 'signed_url'
  }
  // A signed-cloud path form: `?...X-Amz-Signature=`, the same thing under a
  // different param name than the ones listed above covers most cases, and the
  // generic check above is the net for the rest.
  return null
}

const readAgendaInput = z.object({
  url: z
    .string()
    .describe(
      'Absolute http(s) URL of a PDF to read when the run has no attached packet, or when an item points at a separate attachment. Omit to read the packet this run was given.',
    )
    .optional(),
  pages: z
    .array(z.int().min(1))
    .min(1)
    .max(PAGES_PER_CALL)
    .optional()
    .describe(
      `Page numbers to read, at most ${PAGES_PER_CALL} a call. Omit for the first ${PAGES_PER_CALL} pages.`,
    ),
  find: z
    .string()
    .min(2)
    .max(120)
    .optional()
    .describe(
      'Words to search the packet for, instead of naming pages. Returns page numbers with a short excerpt of each hit, so a 200-page packet can be located without reading it: then read the pages you need with `pages`.',
    ),
})

// The pages a search found, with a short excerpt of each, and no page bodies.
//
// A packet is read in full only by asking for it 8 pages at a time, so a long
// one costs a call per 8 pages with the whole document in context. A search
// answers "where is this item" from the parse that already happened, so the
// model reads the pages that matter instead of the packet.
const searchPacket = (
  pageText: Map<number, string>,
  find: string,
): {
  hits: { page: number; excerpt: string }[]
  totalHits: number
  searchedPages: number
} => {
  const needle = find
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 0)
  const hits: { page: number; excerpt: string }[] = []
  let totalHits = 0
  for (const page of [...pageText.keys()].sort((a, b) => a - b)) {
    const text = pageText.get(page) ?? ''
    const haystack = text.toLowerCase()
    // Every word has to appear for the page to be a hit: a two-word search for
    // an item heading should not return every page that mentions either word.
    if (!needle.every((word) => haystack.includes(word))) continue
    totalHits++
    if (hits.length >= HITS_PER_SEARCH) continue
    // An excerpt starts at the match, so it shows why the page hit and cannot
    // carry the surrounding text the model would otherwise have to read.
    const at = Math.max(0, haystack.indexOf(needle[0] ?? ''))
    hits.push({
      page,
      excerpt: text
        .slice(at, at + CHARS_PER_HIT)
        .replace(/\s+/g, ' ')
        .trim(),
    })
  }
  return { hits, totalHits, searchedPages: pageText.size }
}

type AgendaSource =
  | { kind: 'upload'; bucket: string; key: string }
  | { kind: 'url'; url: string }

// The run's own dispatch date, read from its stored input. Null when the input
// carries no usable date, in which case a pending check cannot be scoped and is
// skipped rather than guessed.
const runMeetingDate = async (ctx: ToolContext): Promise<string | null> => {
  const run = await ctx.get(PrismaService).agentRun.findUnique({
    where: { id: ctx.runId },
    select: { input: true, organizationSlug: true },
  })
  if (run === null || run.organizationSlug !== ctx.organizationSlug) return null
  const parsed = z.object({ meetingDate: z.iso.date() }).safeParse(run.input)
  return parsed.success ? parsed.data.meetingDate : null
}

// The packet a run may read without asking. Two paths, and neither lets the
// model name a location: an uploaded file is bound to the run by its
// UserAgendaUpload row (the object the official uploaded, keyed server-side
// from the office and date), and a pasted URL is the one stored in the run's
// own input. The tool reads a bucket and key the model never sees, and returns
// no signed link.
const attachedAgendaFor = async (
  prisma: PrismaService,
  runId: string,
  organizationSlug: string,
): Promise<AgendaSource | null> => {
  // The input's `submissionId` is a claim made by the dispatcher, not a
  // permission: it is read from the run's own stored input, and it only ever
  // narrows the lookup below. A run whose marker names a submission the slot
  // no longer stands for has had its document replaced, and must not read the
  // replacement — that file belongs to the run that owns the current
  // submission. A run with no marker (every pre-existing row, and the cron's)
  // resolves exactly as before, so no legacy row changes behaviour.
  const runInput = await prisma.agentRun.findUnique({
    where: { id: runId },
    select: { input: true, organizationSlug: true },
  })
  if (runInput === null) return null
  // The org check is what makes an external caller unable to point this at
  // another office's file by inventing a run id.
  if (runInput.organizationSlug !== organizationSlug) return null
  const claimed = z
    .object({ submissionId: z.string().min(1).max(64).optional() })
    .safeParse(runInput.input)
  const submissionId = claimed.success ? claimed.data.submissionId : undefined

  const upload = await prisma.userAgendaUpload.findFirst({
    where: {
      agentRunId: runId,
      electedOffice: { organizationSlug },
      uploadBucket: { not: null },
      uploadKey: { not: null },
      ...(submissionId ? { submissionId } : {}),
    },
    select: { uploadBucket: true, uploadKey: true },
  })
  if (upload?.uploadBucket && upload.uploadKey) {
    return {
      kind: 'upload',
      bucket: upload.uploadBucket,
      key: upload.uploadKey,
    }
  }

  const parsed = z
    .object({ agendaPacketUrl: z.string().regex(/^https?:\/\//) })
    .safeParse(runInput.input)
  if (!parsed.success) return null
  return { kind: 'url', url: parsed.data.agendaPacketUrl }
}

// Everything a model-chosen URL has to clear before a byte of it is read. The
// private-address guard is the web tool's, applied on every redirect hop by the
// same code `fetchPage` uses, so a URL that passes here is exactly as safe as a
// page `fetchPage` would read. On top of that this refuses the capability-URL
// family: a signed or credentialed URL publishes a grant rather than a
// document, and an uploaded packet is only ever read through its own row.
type FetchedPdf =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: string; status?: number; contentType?: string }

const fetchPdf = async (ctx: ToolContext, url: string): Promise<FetchedPdf> => {
  const credential = credentialRefusal(url)
  if (credential !== null) return { ok: false, reason: credential }

  // The packet cap, not the page cap. `fetchPage` refuses a document this
  // size, and a compiled council packet routinely passes 10 MB, so the cap has
  // to reach the request or the guard never sees one.
  const page = await ctx.get(AgentWebService).get(ctx, url, MAX_PDF_BYTES)
  if (!page.ok) return page
  if (page.status < 200 || page.status >= 300) {
    return { ok: false, reason: 'http_error', status: page.status }
  }
  // A redirect is followed by the web tool, so the address that answered may
  // not be the one asked for. Refuse a credentialed final URL too: a public
  // link that bounces to a signed one is a capability the run must not take.
  const finalCredential = credentialRefusal(page.finalUrl)
  if (finalCredential !== null) return { ok: false, reason: finalCredential }

  const contentType = baseContentType(page.contentType)
  if (
    contentType !== 'application/pdf' &&
    contentType !== 'application/octet-stream'
  ) {
    return { ok: false, reason: 'not_a_pdf', contentType }
  }
  // Belt and braces: a server that streams past the request's ceiling is cut
  // here too, so the bound holds whether or not the transport enforced it.
  if (page.body.byteLength > MAX_PDF_BYTES) {
    return { ok: false, reason: 'too_large' }
  }
  return { ok: true, bytes: new Uint8Array(page.body) }
}

// An upload row for THIS run's slot that no run has claimed yet.
//
// Scoped to the run's own office and meeting date, never the whole
// organization. A stale unclaimed row anywhere in the org — a PMF dispatch
// that threw after writing its row, a run deleted with `onDelete: SetNull` —
// must not make every automatic briefing in that office wait for a claim that
// never comes; those rows sit on other dates and are not this run's news. The
// run's date is read from its own stored input, so it is not something the
// model can point elsewhere.
const uploadPendingFor = async (
  ctx: ToolContext,
  meetingDate: string | null,
): Promise<boolean> => {
  if (meetingDate === null) return false
  const pending = await ctx.get(PrismaService).userAgendaUpload.findFirst({
    where: {
      electedOffice: { organizationSlug: ctx.organizationSlug },
      meetingDate: parseIsoDateAsUTC(meetingDate),
      experimentRunId: null,
      agentRunId: null,
      OR: [{ uploadKey: { not: null } }, { sourceUrl: { not: null } }],
    },
    select: { id: true },
  })
  return pending !== null
}

// The bytes a call reads, and which source they came from. A named URL is a
// public document the model found; no URL is the packet this run was given,
// resolved from the run itself and never from anything the model sends.
type PacketBytes =
  | {
      ok: true
      // A thunk: the cache asks for the bytes only on a miss, so a page turn
      // never re-downloads the document it already holds the text of.
      bytes: () => Promise<PacketSource>
      source: 'upload' | 'url' | 'discovered'
      // What the parsed copy is keyed by, beside the run id.
      cacheKey: string
    }
  | Exclude<FetchedPdf, { ok: true }>
  | {
      ok: false
      reason: 'no_agenda_attached' | 'agenda_object_missing' | 'upload_pending'
    }

const loadPacketBytes = async (
  ctx: ToolContext,
  url: string | undefined,
): Promise<PacketBytes> => {
  if (url !== undefined) {
    // A discovered document is fetched on the miss only. The refusal checks
    // that need the URL alone still run first, so a signed link is refused
    // without a request.
    const refused = credentialRefusal(url)
    if (refused !== null) return { ok: false, reason: refused }
    return {
      ok: true,
      source: 'discovered',
      cacheKey: `url:${url}`,
      bytes: async () => {
        return fetchPdf(ctx, url)
      },
    }
  }

  // Reconcile the packet this run was dispatched with FIRST. A run whose own
  // row is already claimed must read it even if some other unclaimed row exists
  // in the office, and an automatic run must still discover when there is
  // nothing for it.
  const attached = await attachedAgendaFor(
    ctx.get(PrismaService),
    ctx.runId,
    ctx.organizationSlug,
  )

  if (attached === null) {
    // Nothing names this run. A row for its own slot that no run has claimed
    // yet is almost always the brief window between the run starting and the
    // finalize's claim landing, so it is worth a retry rather than a fallback
    // to discovery that would spend the budget re-finding a document the
    // official already gave us. Anything outside this slot is not this run's
    // concern.
    if (await uploadPendingFor(ctx, await runMeetingDate(ctx))) {
      return { ok: false, reason: 'upload_pending' }
    }
    return { ok: false, reason: 'no_agenda_attached' }
  }

  if (attached.kind === 'upload') {
    return {
      ok: true,
      source: 'upload',
      // The key, not the coordinates: it names which object, never where.
      cacheKey: `upload:${attached.key}`,
      bytes: async () => {
        const object = await ctx
          .get(S3Service)
          .getFileBytes(attached.bucket, attached.key)
        return object === undefined
          ? { ok: false, reason: 'agenda_object_missing' }
          : { ok: true, bytes: new Uint8Array(object) }
      },
    }
  }
  return {
    ok: true,
    source: 'url',
    cacheKey: `url:${attached.url}`,
    bytes: async () => fetchPdf(ctx, attached.url),
  }
}

export const readAgenda = defineTool({
  description: `Read a PDF's text layer by page: up to ${PAGES_PER_CALL} pages and about ${CHARS_PER_CALL} characters a call, plus the document's page count so you can read on with another call naming the pages you need. With no url it reads the agenda packet this run was given — the file the official uploaded, or the packet URL their run carries. With a url it reads a public PDF you found (an item's attachment, or a packet linked from a portal page): the URL goes through the same private-address guard as fetchPage, and a signed, credentialed or presigned URL is refused. fetchPage cannot read PDFs; use this for them. A scan with no text layer returns no_text.`,
  input: readAgendaInput,
  execute: async ({ url, pages, find }, ctx) => {
    const loaded = await loadPacketBytes(ctx, url)
    if (!loaded.ok) return loaded
    const { source, cacheKey } = loaded

    const text = await parsedPacket(
      ctx.runId,
      cacheKey,
      loaded.bytes,
      ctx.signal,
    )
    // The cache hands back the fetch's own refusal unchanged, so a signed link
    // still reads as `signed_url` rather than as a broken document.
    if (!text.ok) return text
    const { parsed } = text
    if (
      parsed.total === 0 ||
      [...parsed.pageText.values()].every((t) => t.trim() === '')
    ) {
      return { ok: false, reason: 'no_text' }
    }

    // A search answers from the parse that already happened: same cache, same
    // URL and ownership gates, no second fetch and no second parse.
    if (find !== undefined) {
      if (!chargeSearch(ctx.runId, cacheKey)) {
        return {
          ok: false,
          reason: 'search_limit',
          hint:
            'This run has used its searches for this packet. Read the pages you ' +
            'have already found with `pages`, and leave out what you could not ' +
            'read.',
        }
      }
      const found = searchPacket(parsed.pageText, find)
      return {
        ok: true,
        source,
        totalPages: parsed.total,
        find,
        hits: found.hits,
        totalHits: found.totalHits,
        searchedPages: found.searchedPages,
        // The pages to read next are the hits, always: a search never hands
        // back a page body, so the model still reads what it cites.
        nextPages: found.hits.map((hit) => hit.page),
      }
    }

    const requested =
      pages && pages.length > 0
        ? [...new Set(pages)].sort((a, b) => a - b)
        : Array.from(
            { length: Math.min(parsed.total, PAGES_PER_CALL) },
            (_, i) => i + 1,
          )

    // A page this run already received IN FULL is answered with a reference,
    // not the text again: the earlier tool message is still in the conversation
    // and still carries the evidence, so re-sending the body would grow the
    // conversation for nothing. A page that came back cut is NOT in this set,
    // so asking for it again is charged and says it was cut.
    const already = pagesAlreadyRead(ctx.signal, cacheKey)
    const selected: { page: number; text: string }[] = []
    const alreadyRead: number[] = []
    // Pages returned cut short, so the result can name them rather than let a
    // caller assume it saw them whole.
    const incomplete: number[] = []
    const charged: number[] = []
    let chars = 0
    let truncated = false
    let budgetSpent = false

    const cut = (pageNumber: number, text: string, room: number): void => {
      // Charge only what is returned, and record the page as incomplete: a
      // partial page must never be marked complete, or re-reading it would be
      // free and silently short.
      const granted = chargePageChars(ctx.signal, Math.min(text.length, room))
      if (granted.granted > 0) {
        selected.push({
          page: pageNumber,
          text: text.slice(0, granted.granted),
        })
        chars += granted.granted
      }
      incomplete.push(pageNumber)
      if (granted.granted < Math.min(text.length, room)) budgetSpent = true
    }

    for (const pageNumber of requested) {
      if (pageNumber > parsed.total) continue
      const text = parsed.pageText.get(pageNumber) ?? ''
      if (already.has(pageNumber)) {
        // A reference costs no budget and no page body. If this call is already
        // full, the page is still reported as a reference rather than dropped.
        alreadyRead.push(pageNumber)
        continue
      }
      if (chars + text.length > CHARS_PER_CALL) {
        cut(pageNumber, text, CHARS_PER_CALL - chars)
        truncated = true
        break
      }
      const granted = chargePageChars(ctx.signal, text.length)
      if (granted.granted < text.length) {
        // The run has read a briefing's worth already. Hand back what the
        // budget still allows, and say plainly that the budget stopped it.
        budgetSpent = true
        if (granted.granted > 0) {
          selected.push({
            page: pageNumber,
            text: text.slice(0, granted.granted),
          })
        }
        incomplete.push(pageNumber)
        break
      }
      selected.push({ page: pageNumber, text })
      charged.push(pageNumber)
      chars += text.length
    }
    markPagesRead(ctx.signal, cacheKey, charged)

    // A page answered by reference was answered: it is not something the caller
    // still needs, so it must not appear in `pagesNotReturned`.
    const returned = new Set([
      ...selected.map((page) => page.page),
      ...alreadyRead,
    ])
    const notReturned = requested.filter(
      (page) => page <= parsed.total && !returned.has(page),
    )
    return {
      ok: true,
      source,
      totalPages: parsed.total,
      pages: selected,
      pagesNotReturned: notReturned,
      truncated,
      nextPages: truncated || notReturned.length > 0 ? notReturned : [],
      ...(alreadyRead.length > 0 && {
        already_read: alreadyRead,
        already_read_hint:
          `Pages ${alreadyRead.join(', ')} were returned in full earlier in ` +
          'this conversation; read them from that result rather than here. ' +
          'This is not new text and adds no evidence.',
      }),
      ...(incomplete.length > 0 && {
        pages_incomplete: incomplete,
        pages_incomplete_hint:
          `Pages ${incomplete.join(', ')} came back CUT SHORT by this call's ` +
          "size or the run's page budget. They are not complete: read them " +
          'again for the rest, and do not claim full coverage of them.',
      }),
      ...(budgetSpent && {
        page_budget_exhausted: true,
        remaining_page_chars: remainingPageChars(ctx.signal),
        hint:
          "This run has read a briefing's worth of packet text and no more " +
          'page text will be returned. Write the briefing from the pages you ' +
          'already have, cite only those pages, and leave out what you could ' +
          'not read rather than describing it.',
      }),
    }
  },
})
