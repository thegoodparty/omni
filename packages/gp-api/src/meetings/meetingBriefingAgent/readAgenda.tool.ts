import { z } from 'zod'
import { PAGE_CHARS } from '@/agents/tools/fetchPage'
import {
  pdfPage,
  readPdfDocument,
  releasePdfCache,
} from '@/agents/tools/pdfDocument.util'
import { defineTool, type ToolContext } from '@/agents/tools/tool'
import { UserAgendaSource } from '@/generated/prisma'
import { isRecord } from '@/llm/tools/util/isRecord.util'
import { PrismaService } from '@/prisma/prisma.service'
import { USER_AGENDA_MAX_BYTES } from '../schemas/userAgendaUpload.schema'

// The agenda packet an official uploaded for this run, read as text.
//
// The model names no bucket, no key and no date: the run it is already in is
// the whole input. The document is the one the run was dispatched for, found by
// the row that names this run's submission.
//
// A packet is up to 75 MB (`USER_AGENDA_MAX_BYTES`, enforced at presign and
// again at finalize), and it shares the process's one PDF parser, worker and
// per-run cache with `readCodePdf` — a second parser would be a second memory
// bound nothing counts. How a read that large stays inside this task's budget
// is `withParseSlot` in `pdfText.util.ts`.

const readAgendaInput = z.object({
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Character offset to read on from. Omit on the first read of the packet.',
    ),
})

type RunAgenda = {
  runId: string
  organizationSlug: string
  meetingDate: string | null
  submissionId: string | null
}

const textField = (value: unknown, field: string): string | null => {
  if (!isRecord(value)) return null
  const found = value[field]
  return typeof found === 'string' && found.length > 0 ? found : null
}

// The run as stored, never as the model described it. The stored input carries
// what the dispatch fixed — the office, the date, the submission — so a run
// cannot be talked into reading a document it was not dispatched for.
const loadRun = async (ctx: ToolContext): Promise<RunAgenda | null> => {
  const run = await ctx.get(PrismaService).agentRun.findUnique({
    where: { id: ctx.runId },
    select: { id: true, organizationSlug: true, input: true },
  })
  if (!run) return null
  return {
    runId: run.id,
    organizationSlug: run.organizationSlug,
    meetingDate: textField(run.input, 'meetingDate'),
    submissionId: textField(run.input, 'submissionId'),
  }
}

type ResolvedAgenda =
  | { ok: true; bucket: string; key: string }
  | { ok: false; reason: string }

// The row is matched by submission first. A re-submission rewrites the row that
// is unique on (office, date) underneath a run still in flight, and gp-api's
// engine retires a run whose manifest shape changed and starts a successor from
// the same input — so the successor carries the same submission while the row's
// run-id column still names the retired run. A row with no submission predates
// that column and matches on its run id alone.
//
// Every call re-reads the row and re-checks ownership, so the document cache
// below is only ever reachable through a row this run still owns: a run whose
// row now names another submission, another office or another date reads
// nothing. Failing closed matters more than serving a packet, because a briefing
// built from the wrong document is wrong in a way the official cannot see.
const resolveAgenda = async (
  ctx: ToolContext,
  run: RunAgenda,
): Promise<ResolvedAgenda> => {
  const upload = await ctx.get(PrismaService).userAgendaUpload.findFirst({
    where:
      run.submissionId !== null
        ? { submissionId: run.submissionId }
        : { agentRunId: run.runId },
    select: {
      source: true,
      uploadBucket: true,
      uploadKey: true,
      meetingDate: true,
      electedOffice: { select: { organizationSlug: true } },
    },
  })
  if (!upload) return { ok: false, reason: 'no_agenda_upload' }
  if (upload.electedOffice.organizationSlug !== run.organizationSlug) {
    return { ok: false, reason: 'no_agenda_upload' }
  }
  // The date is what the dispatch fixed, and a row for another date is another
  // meeting's packet however the row came to be found.
  if (
    run.meetingDate !== null &&
    upload.meetingDate.toISOString().slice(0, 10) !== run.meetingDate
  ) {
    return { ok: false, reason: 'no_agenda_upload' }
  }
  // A pasted link is read off the public web, not out of the bucket.
  if (upload.source !== UserAgendaSource.UPLOAD) {
    return { ok: false, reason: 'agenda_is_a_url' }
  }
  if (!upload.uploadBucket || !upload.uploadKey) {
    return { ok: false, reason: 'no_agenda_upload' }
  }
  return { ok: true, bucket: upload.uploadBucket, key: upload.uploadKey }
}

export const releaseAgendaCache = releasePdfCache

export const readAgenda = defineTool({
  description: `Read this meeting's agenda packet as text: up to ${PAGE_CHARS} characters a call, with its page count. Pass offset to read on. Use it before deciding the agenda is unavailable, and read enough to tell whether the meeting on it is the one you are briefing.`,
  input: readAgendaInput,
  execute: async ({ offset = 0 }, ctx) => {
    const run = await loadRun(ctx)
    if (!run) return { ok: false, reason: 'no_agenda_upload' }
    const agenda = await resolveAgenda(ctx, run)
    if (!agenda.ok) return agenda
    const document = await readPdfDocument(ctx, {
      kind: 'object',
      bucket: agenda.bucket,
      key: agenda.key,
      maxBytes: USER_AGENDA_MAX_BYTES,
    })
    if (!document.ok) return document
    const page = pdfPage(document, offset)
    if (!page.ok) return page
    return {
      ok: true,
      meetingDate: run.meetingDate,
      content: page.content,
      offset: page.offset,
      totalChars: page.totalChars,
      truncated: page.truncated,
      pages: page.pages,
      pagesTruncated: page.pagesTruncated,
    }
  },
})
