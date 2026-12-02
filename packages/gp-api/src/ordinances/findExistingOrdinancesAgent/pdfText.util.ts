import { Worker } from 'node:worker_threads'
import pLimit from 'p-limit'

// The text layer of a PDF, parsed on a thread of its own.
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

// The task's whole memory (deploy/components/service.ts), less what the 100
// `agentRun` conversations and live API traffic already use on it.
export const TASK_PDF_BUDGET_BYTES = 1024 * 1024 * 1024

const parseLimit = pLimit(MAX_CONCURRENT_PARSES)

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

  // A queued caller can be cancelled while it waits, so the signal is checked
  // again inside the slot, before a worker is started for it.
  return parseLimit(() => parseInWorker(bytes, options))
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
