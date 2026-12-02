import { describe, expect, it, vi } from 'vitest'
import PDFDocument from 'pdfkit'
import { MAX_CONCURRENT_PARSES } from './pdfText.util'
import { readCodePdf } from './readCodePdf.tool'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import type { ToolContext } from '@/agents/tools/tool'

// The only direct proof that the tool queues through its limiter: count how
// many workers are alive at once. `node:worker_threads`' own `Worker` is what
// every parse constructs, so wrapping it observes the real parse path rather
// than a replica of the limiter.
const live = { now: 0, peak: 0 }

vi.mock('node:worker_threads', async () => {
  const actual = await vi.importActual<typeof import('node:worker_threads')>(
    'node:worker_threads',
  )
  class CountingWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args)
      live.now += 1
      live.peak = Math.max(live.peak, live.now)
      // `terminate` is how a parse ends, whether it finished or timed out.
      const terminate = this.terminate.bind(this)
      this.terminate = () => {
        live.now -= 1
        return terminate()
      }
    }
  }
  return {
    ...actual,
    Worker: CountingWorker,
    default: { Worker: CountingWorker },
  }
})

const makePdf = async (texts: string[]): Promise<Uint8Array> => {
  const doc = new PDFDocument({ size: 'LETTER' })
  const chunks: Buffer[] = []
  doc.on('data', (chunk: Buffer) => chunks.push(chunk))
  const done = new Promise<void>((resolve) => doc.on('end', () => resolve()))
  texts.forEach((text, index) => {
    if (index > 0) doc.addPage()
    doc.text(text)
  })
  doc.end()
  await done
  return new Uint8Array(Buffer.concat(chunks))
}

describe('readPdfText concurrency', () => {
  it('never runs more parses at once than the limit, and gives every slot back', async () => {
    const pdf = await makePdf(['Chapter 1 General Provisions'])

    const get = async (_ctx: unknown, url: string) => ({
      ok: true as const,
      via: 'http' as const,
      status: 200,
      contentType: 'application/pdf',
      finalUrl: url,
      body: Buffer.from(pdf),
    })
    const ctx = (runId: string): ToolContext => ({
      runId,
      stepKey: '0',
      organizationSlug: 'eo-test',
      signal: new AbortController().signal,
      get: (<S>(type: new (...args: never[]) => S): S => {
        if (type === AgentWebService) return { get } as unknown as S
        throw new Error('unexpected provider')
      }) as ToolContext['get'],
    })

    await Promise.all(
      Array.from({ length: MAX_CONCURRENT_PARSES * 2 }, (_, index) =>
        readCodePdf.execute(
          { url: `https://town.example/code-${index}.pdf` },
          ctx('run-concurrency'),
        ),
      ),
    )

    expect(live.peak).toBe(MAX_CONCURRENT_PARSES)
    expect(live.now).toBe(0)
  })
})
