import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

// The text layer of a PDF, parsed on a worker thread.
//
// This exists because pdfjs cannot offload a Node parse by itself: on Node it
// sets `PDFWorker.#isWorkerDisabled = true`
// (node_modules/pdfjs-dist/legacy/build/pdf.mjs), so `parsePdfText` in
// `pdf.extractor.ts` runs the whole page walk on whatever thread calls it —
// the Fastify server's, in an `agentRun` worker. A code PDF is up to 50 MB and
// hundreds of pages, so that walk holds the event loop for seconds and health
// checks time out.
//
// The interface is deliberately small: bytes in, text out, and a hard deadline
// that TERMINATES the worker rather than abandoning it. pdfjs has no
// cancellation, so `Promise.race` around an in-thread call would leave the
// walk running and the buffer held; killing the thread is the only cancellation
// there is. A caller that hits the deadline gets `timedOut`, not a partial
// answer.

export type PdfTextResult = {
  // Raw text, including pdf-parse's own `-- n of m --` page markers.
  text: string
  // The document's real page count, even when parsing was capped.
  pages: number | null
  // Pages actually parsed; below `pages` only when `maxPages` capped the walk.
  pagesParsed: number | null
  // One entry per parsed page, present only when the caller asked for
  // `pageEntries`. `text` above is untouched either way — this is the same
  // parse, reported per page, not a re-split of the rendered text.
  pageEntries?: Array<{ num: number; text: string }>
}

export type PdfTextFailure =
  | { ok: false; reason: 'timedOut' }
  | { ok: false; reason: 'parseFailed'; message: string }

export type PdfTextSucceeded = { ok: true; value: PdfTextResult }

export const PDF_TEXT_WORKER_FILE = 'pdfText.worker.js'

// Resolved from the client's own directory up to `ocr/workers/`: this file lives
// in `ocr/extractors/` (both in `src/` and in the compiled `dist/`, which SWC
// emits 1:1). SWC copies the .js worker verbatim, so one path serves a source
// run and the built image alike.
export const pdfTextWorkerPath = (): string =>
  join(__dirname, '..', 'workers', PDF_TEXT_WORKER_FILE)

export type ParsePdfTextInWorkerOptions = {
  // Hard ceiling for one parse. The worker is terminated at this point.
  deadlineMs: number
  // Cap on pages walked, which is the CPU the walk costs. `pages` still reports
  // the real count.
  maxPages?: number
  // Joins the caller's cancellation (a job abort, a deploy) to the worker.
  signal?: AbortSignal
  // Ask for structured per-page text as well as the flat document text. A
  // caller that pages by index needs it; one that only wants the text pays
  // nothing for leaving it off.
  pageEntries?: boolean
}

type WorkerMessage =
  | { ok: true; value: PdfTextResult }
  | { ok: false; message: string }

export const parsePdfTextInWorker = async (
  bytes: Uint8Array,
  options: ParsePdfTextInWorkerOptions,
): Promise<PdfTextSucceeded | PdfTextFailure> => {
  if (options.signal?.aborted) return { ok: false, reason: 'timedOut' }

  // A view, not a copy, when the caller's buffer already spans its whole
  // ArrayBuffer (the axios body does). Otherwise one copy is unavoidable, and it
  // is taken now rather than held while a second stays live: the caller must not
  // read `bytes` after this returns, which is true of a fetched HTTP body with
  // no other reader.
  const buffer =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        )
  if (!(buffer instanceof ArrayBuffer)) {
    return { ok: false, reason: 'parseFailed', message: 'pdf bytes are shared' }
  }

  const worker = new Worker(pdfTextWorkerPath(), {
    // The API preloads its telemetry SDK; a short-lived parser must not.
    execArgv: [],
    workerData: {
      bytes: new Uint8Array(buffer),
      maxPages: options.maxPages,
      pageEntries: options.pageEntries === true,
    },
    transferList: [buffer],
  })

  let settled = false

  return new Promise<PdfTextSucceeded | PdfTextFailure>((resolve) => {
    const finish = (result: PdfTextSucceeded | PdfTextFailure) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      void worker.terminate().then(
        () => resolve(result),
        () => resolve(result),
      )
    }

    const timer = setTimeout(
      () => finish({ ok: false, reason: 'timedOut' }),
      options.deadlineMs,
    )
    const onAbort = () => finish({ ok: false, reason: 'timedOut' })
    options.signal?.addEventListener('abort', onAbort, { once: true })

    worker.once('message', (message: WorkerMessage) =>
      finish(
        message.ok
          ? { ok: true, value: message.value }
          : { ok: false, reason: 'parseFailed', message: message.message },
      ),
    )
    worker.once('error', (error: Error) =>
      finish({ ok: false, reason: 'parseFailed', message: error.message }),
    )
    worker.once('exit', (code) => {
      finish({
        ok: false,
        reason: 'parseFailed',
        message: `worker exited before returning text (code ${code})`,
      })
    })
  })
}
