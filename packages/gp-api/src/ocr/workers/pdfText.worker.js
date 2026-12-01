// The pdf text parse, on a thread of its own.
//
// pdfjs (which pdf-parse drives) cannot run off the main thread inside a
// worker_threads worker the way it does in a browser: on Node it hard-sets
// `PDFWorker.#isWorkerDisabled = true`
// (node_modules/pdfjs-dist/legacy/build/pdf.mjs), so `Worker` here is not
// pdfjs's own worker but Node's, and THIS thread is where the walk happens.
//
// Plain CommonJS on purpose. SWC compiles `src/**` .js files too (see nest-cli
// `extensions`), so this lands in `dist/` beside its client with no build step
// of its own, and a worker entry needs no path aliases or decorators.

const { parentPort, workerData } = require('worker_threads')

const port = parentPort
if (!port) throw new Error('pdfText.worker must run as a worker_threads worker')

const parse = async () => {
  const { PDFParse } = require('pdf-parse')
  const { bytes, maxPages, pageEntries } = workerData
  const parser = new PDFParse({ data: new Uint8Array(bytes) })
  try {
    // `first` caps the page walk, which is the CPU. `total` still reports the
    // document's real page count, so the caller can be honest about truncation
    // instead of presenting a capped read as the whole document.
    const result = maxPages
      ? await parser.getText({ first: maxPages })
      : await parser.getText()
    return {
      text: result.text ?? '',
      pages: result.total ?? null,
      pagesParsed: Array.isArray(result.pages) ? result.pages.length : null,
      // The structured per-page entries, only when asked for. A caller that
      // pages by index (the briefing packet reader) needs one entry per page;
      // the text itself is left exactly as pdf-parse produced it, markers and
      // all, so nothing here re-splits or re-renders it.
      ...(pageEntries && Array.isArray(result.pages)
        ? {
            pageEntries: result.pages.map((page) => ({
              num: page.num,
              text: page.text ?? '',
            })),
          }
        : {}),
    }
  } finally {
    await parser.destroy()
  }
}

parse().then(
  (value) => port.postMessage({ ok: true, value }),
  (error) => {
    port.postMessage({
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    })
  },
)
