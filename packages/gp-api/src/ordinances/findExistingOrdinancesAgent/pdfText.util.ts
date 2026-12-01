import { Worker } from 'node:worker_threads'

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

// A copy, because a transfer would detach the caller's buffer and a view is
// not transferable. `slice` of a Buffer's ArrayBuffer is always an ArrayBuffer.
const copyOf = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return copy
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

  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    // The API preloads its telemetry SDK; a short-lived parser must not.
    execArgv: [],
    workerData: {
      bytes: copyOf(bytes),
      maxPages: MAX_PAGES_PER_PARSE,
    },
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
