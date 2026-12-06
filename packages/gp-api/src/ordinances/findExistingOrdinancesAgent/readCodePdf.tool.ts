import { z } from 'zod'
import { PAGE_CHARS } from '@/agents/tools/fetchPage'
import {
  pdfPage,
  readPdfDocument,
  releasePdfCache,
} from '@/agents/tools/pdfDocument.util'
import { defineTool } from '@/agents/tools/tool'

// A code PDF is a document, not a page. The PMF Engine captured city codes up
// to 50 MB and gp-api's plain-HTTP page cap refuses one at 10 MB, so this read
// alone raises that cap — still bounded, and still behind the same
// private-address guard on every redirect hop, because it is the same client.
export const MAX_PDF_BYTES = 50 * 1024 * 1024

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

// The document cache is shared with every other reader in the process, so a run
// that ends here releases the whole thing.
export const releaseCodePdfCache = releasePdfCache

export const readCodePdf = defineTool({
  description: `Read a PDF as text: up to ${PAGE_CHARS} characters a call, with its page count. Pass offset to read on, or call it again on the same url to page through the document you already hold. Use this for a code published as a PDF, which fetchPage refuses.`,
  input: readCodePdfInput,
  execute: async ({ url, offset = 0 }, ctx) => {
    const document = await readPdfDocument(ctx, {
      kind: 'url',
      url,
      maxBytes: MAX_PDF_BYTES,
    })
    if (!document.ok) return document
    const page = pdfPage(document, offset)
    if (!page.ok) return page
    return { url, ...page }
  },
})
