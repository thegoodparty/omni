import { Worker } from 'node:worker_threads'
import pLimit from 'p-limit'

// The text layer of a PDF, parsed on a thread of its own.
//
// This is the parser every document read shares, whether the bytes came off the
// public web (`readCodePdf`) or out of the bucket an official uploaded their
// agenda packet to (`readAgenda`). One parser, one worker, one slot: a second
// copy would be a second memory bound that nothing counts.
//
// pdfjs (which pdf-parse drives) sets `PDFWorker.#isWorkerDisabled = true` on
// Node (pdfjs-dist/legacy/build/pdf.mjs), so a main-thread `getText` walks every
// page on the thread that called it — the Fastify server's, here. A code PDF is
// up to 50 MB and thousands of pages, and that walk holds the event loop for
// seconds while health checks wait. `eval: true` keeps the entry inline, so the
// worker needs no file of its own and no build step.
export type PdfTextResult = {
  // Raw text, including pdf-parse's own `-- n of m --` page markers.
  text: string
  // The document's real page count, even when the walk was capped.
  pages: number | null
  // Pages actually parsed; below `pages` only when `maxPages` capped the walk.
  pagesParsed: number | null
}

export type PdfTextOutcome =
  | { ok: true; value: PdfTextResult }
  | { ok: false; reason: 'parse_failed' | 'timeout'; message: string }

// Pages one parse walks. The walk is the CPU, and a code PDF is hundreds of
// pages of front matter and indexes before its chapters; past this the read is
// truncated and says so rather than running unbounded.
export const MAX_PAGES_PER_PARSE = 400

// Hard ceiling for one parse. pdfjs has no cancellation, so the worker is
// TERMINATED at this point — killing the thread is the only stop there is.
export const PDF_PARSE_DEADLINE_MS = 60_000

// `eval: true` keeps the entry inline, and a bare specifier resolves from the
// process's own node_modules, which is the dependency graph the API already
// runs on in the image and in a test run alike.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const run = async () => {
  const { PDFParse } = require('pdf-parse')
  const parser = new PDFParse({ data: new Uint8Array(workerData.bytes) })
  try {
    const result = await parser.getText(
      workerData.maxPages ? { first: workerData.maxPages } : undefined,
    )
    return {
      text: result.text ?? '',
      pages: result.total ?? null,
      pagesParsed: Array.isArray(result.pages) ? result.pages.length : null,
    }
  } finally {
    await parser.destroy()
  }
}
run().then(
  (value) => parentPort.postMessage({ ok: true, value }),
  (error) =>
    parentPort.postMessage({
      ok: false,
      message: String((error && error.message) || error),
    }),
)
`

// The buffer handed to the worker by transfer, so the bytes move instead of
// being copied. The caller must not read `bytes` afterwards, which holds for an
// HTTP body read once. A view into a larger buffer is copied, because
// transferring it would detach a buffer its owner still holds.
const transferableOf = (bytes: Uint8Array): ArrayBuffer => {
  const whole =
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  if (whole) return bytes.buffer
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return copy
}

// Heap ceiling for one parse. Node's default is the task's whole heap, so a
// pathological file would take the task down instead of failing its own read.
export const PDF_PARSE_HEAP_MB = 512

// How many PDFs this process parses at once. This is NOT a second agent cap:
// `agentRun`'s fleet-wide 100 counts runs to hold token flow against provider
// rate limits, and it assumes a running run costs memory only for its
// conversation (docs/adr/2026-11-19-the-agent-run-cap-is-the-cap-per-task.md).
// A read here holds the document's bytes plus the parse, which that assumption
// did not size for: the largest real code PDF found is 38 MB and one read of it
// peaked near 281 MB. So this bounds memory per read, not agent capacity, and
// three at once is ~850 MB on a 4 GB task that also serves live traffic.
// Revisit with the ADR if code PDFs start arriving far larger, or if a task
// still OOMs.
export const MAX_CONCURRENT_PARSES = 3

// What one read of the largest real code PDF measured: 38 MB fetched, and RSS
// rising ~281 MB once the transfer and the parse are done. The limit is only
// safe in company with this number, so the two are checked together.
export const WORST_READ_BYTES = 300 * 1024 * 1024

// The biggest document a read may ask for while still sharing the slots above.
// It is the public code cap, which is what WORST_READ_BYTES was measured on.
export const LARGE_DOCUMENT_BYTES = 50 * 1024 * 1024

// A read past that cap costs more than a slot is sized for. An official may
// upload a 75 MB agenda packet (`USER_AGENDA_MAX_BYTES`), and the same
// bytes-to-RSS factor the measured code PDF showed (~7.4x) puts that read near
// 560 MB — which is why a large read parses alone rather than beside two code
// PDFs. The factor is extrapolated, not measured on a 75 MB file; if one is ever
// observed, this number and the assertion below it move together.
export const LARGE_READ_WORST_BYTES = 560 * 1024 * 1024

// The task's whole memory (deploy/components/service.ts), less what the 100
// `agentRun` conversations and live API traffic already use on it.
export const TASK_PDF_BUDGET_BYTES = 1024 * 1024 * 1024

const parseLimit = pLimit(MAX_CONCURRENT_PARSES)

// Large reads take turns. Without this gate two of them could each hold a
// couple of slots and wait on a third that only the other can free.
const largeReadLimit = pLimit(1)

const acquireSlot = (): Promise<() => void> =>
  new Promise((resolve) => {
    void parseLimit(() => new Promise<void>((held) => resolve(() => held())))
  })

const holdAllSlots = async (): Promise<() => void> => {
  const releases: (() => void)[] = []
  for (let index = 0; index < MAX_CONCURRENT_PARSES; index++) {
    releases.push(await acquireSlot())
  }
  return () => releases.forEach((release) => release())
}

// One fetch-and-parse in its memory slot. A document at or under the public cap
// takes one slot, so three of them fit the budget. A larger one takes every
// slot and runs before the next large read is let in.
export const withParseSlot = <T>(
  maxBytes: number,
  read: () => Promise<T>,
): Promise<T> => {
  if (maxBytes <= LARGE_DOCUMENT_BYTES) return parseLimit(read)
  return largeReadLimit(async () => {
    const release = await holdAllSlots()
    try {
      return await read()
    } finally {
      release()
    }
  })
}

type WorkerMessage =
  | { ok: true; value: PdfTextResult }
  | { ok: false; message: string }

export const readPdfText = (
  bytes: Uint8Array,
  options: {
    deadlineMs?: number
    signal?: AbortSignal
  } = {},
): Promise<PdfTextOutcome> => {
  if (options.signal?.aborted) {
    return Promise.resolve({ ok: false, reason: 'timeout', message: 'aborted' })
  }

  return parseInWorker(bytes, options)
}

const parseInWorker = (
  bytes: Uint8Array,
  options: {
    deadlineMs?: number
    signal?: AbortSignal
  },
): Promise<PdfTextOutcome> => {
  if (options.signal?.aborted) {
    return Promise.resolve({ ok: false, reason: 'timeout', message: 'aborted' })
  }

  const buffer = transferableOf(bytes)
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    // The API preloads its telemetry SDK; a short-lived parser must not.
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: PDF_PARSE_HEAP_MB },
    workerData: { bytes: buffer, maxPages: MAX_PAGES_PER_PARSE },
    transferList: [buffer],
  })

  let settled = false

  return new Promise<PdfTextOutcome>((resolve) => {
    const finish = (outcome: PdfTextOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      void worker.terminate().then(
        () => resolve(outcome),
        () => resolve(outcome),
      )
    }

    const timer = setTimeout(
      () =>
        finish({
          ok: false,
          reason: 'timeout',
          message: `parse passed ${options.deadlineMs ?? PDF_PARSE_DEADLINE_MS}ms`,
        }),
      options.deadlineMs ?? PDF_PARSE_DEADLINE_MS,
    )
    const onAbort = () =>
      finish({ ok: false, reason: 'timeout', message: 'aborted' })
    options.signal?.addEventListener('abort', onAbort, { once: true })

    worker.once('message', (message: WorkerMessage) =>
      finish(
        message.ok
          ? { ok: true, value: message.value }
          : { ok: false, reason: 'parse_failed', message: message.message },
      ),
    )
    worker.once('error', (error: Error) =>
      finish({
        ok: false,
        reason: 'parse_failed',
        message: error.message,
      }),
    )
  })
}
