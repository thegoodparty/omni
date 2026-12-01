import { describe, expect, it, vi } from 'vitest'

// The portal fixture is a literal, but the tools still resolve its hostname
// through the private-address guard before they ever reach the socket.
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}))
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import { fetchPage } from '@/agents/tools/fetchPage'
import {
  AgentBrowserService,
  type BrowserSession,
  type RenderedPage,
} from '@/agents/tools/agentBrowser.service'
import { renderPage } from '@/agents/tools/renderPage'
import type { ToolContext } from '@/agents/tools/tool'
import { readAgenda } from './readAgenda.tool'

// A deterministic stand-in for a municipal meetings portal whose list is built
// by its own script, and whose packet is a PDF linked only from that rendered
// list. It is the case `a9-browser_portal` is judged on.
//
// This is a fixture, not a recording: the shell HTML, the rendered HTML and the
// PDF are all literals, and the assertion is that the three tools disagree for
// the reason each exists — not that any of them behaves well on the open web.
const PORTAL_URL = 'https://portal.example.gov/meetings'
const PACKET_URL =
  'https://portal.example.gov/files/packets/2026-06-16-packet.pdf'

const SHELL_HTML = `<!doctype html>
<html><head><title>Meetings</title></head>
<body>
  <h1>City Council Meetings</h1>
  <div id="meeting-list">Loading meetings…</div>
  <script src="/assets/meetings.js"></script>
</body></html>`

const RENDERED_HTML = `<!doctype html>
<html><head><title>Meetings</title></head>
<body>
  <h1>City Council Meetings</h1>
  <div id="meeting-list">
    <ul>
      <li>
        <a href="/meetings/2026-06-16">June 16, 2026 — Regular Meeting</a>
        <a href="/files/packets/2026-06-16-packet.pdf">Packet (PDF)</a>
      </li>
      <li>
        <a href="/meetings/2026-07-07">July 7, 2026 — Regular Meeting</a>
      </li>
    </ul>
  </div>
  <script src="/assets/meetings.js"></script>
</body></html>`

// A one-page PDF with a text layer, built by hand so the fixture is a byte
// literal and not a renderer's output. The text object says what the discovered
// packet has to carry for the assertion to be about the PDF, not the parser.
const PACKET_TEXT = 'Ordinance 26-D appropriates $100,000 for lift station 33.'
const PDF_BYTES = Buffer.from(
  `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 74>>stream
BT /F1 12 Tf 72 720 Td (${PACKET_TEXT}) Tj ET
endstream
endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`,
  'latin1',
)

const ctxWith = (services: {
  browser?: AgentBrowserService
  web?: AgentWebService
}): ToolContext => ({
  runId: 'run-1',
  stepKey: '0:renderPage:0',
  organizationSlug: 'org',
  signal: new AbortController().signal,
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  get: ((token: unknown) => {
    if (token === AgentBrowserService) return services.browser
    if (token === AgentWebService) return services.web
    return undefined
  }) as unknown as ToolContext['get'],
})

const browserRendering = (html: string) => {
  const browser = new AgentBrowserService({
    warn: vi.fn(),
    info: vi.fn(),
  } as never)
  vi.spyOn(browser, 'openSession').mockResolvedValue({
    navigate: async (): Promise<RenderedPage> => ({
      blocked: false,
      status: 200,
      finalUrl: PORTAL_URL,
      html,
    }),
    stop: async () => undefined,
  } satisfies BrowserSession)
  return browser
}

describe('a client-rendered meetings portal', () => {
  it('fetchPage sees only the loading shell, so it has no meeting to read', async () => {
    const web = new AgentWebService()
    vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'text/html',
      body: Buffer.from(SHELL_HTML),
    })

    const result = await fetchPage.execute(
      { url: PORTAL_URL },
      ctxWith({ web }),
    )

    expect(result).toMatchObject({ ok: true, url: PORTAL_URL })
    const content = (result as { content: string }).content
    expect(content).toContain('Loading meetings')
    expect(content).not.toContain('2026-06-16')
  })

  it('renderPage reads the rows and the packet link the shell did not carry', async () => {
    const browser = browserRendering(RENDERED_HTML)

    const result = await renderPage.execute(
      { url: PORTAL_URL },
      ctxWith({ browser }),
    )

    expect(result).toMatchObject({ ok: true, url: PORTAL_URL, status: 200 })
    const content = (result as { content: string }).content
    expect(content).toContain('2026-06-16')
    expect(content).toContain('/files/packets/2026-06-16-packet.pdf')
    expect(content).not.toContain('Loading meetings')
  })

  it('renders the index, finds the packet link, and readAgenda parses that PDF', async () => {
    // The whole chain the a9 case grades, in one pass: the shell has no link,
    // the render has it, and the PDF behind it has to come back as text. The
    // middle step is what makes the case sensitive to the browser tool; the
    // last is what makes it sensitive to PDF reading, so a run that can render
    // but cannot read cannot fake its way through.
    const browser = browserRendering(RENDERED_HTML)
    const rendered = await renderPage.execute(
      { url: PORTAL_URL },
      ctxWith({ browser }),
    )
    const content = (rendered as { content: string }).content
    const href = /\]\((\/files\/packets\/[^)]+\.pdf)\)/.exec(content)?.[1]
    expect(href).toBeDefined()
    const discovered = new URL(href as string, PORTAL_URL).toString()
    expect(discovered).toBe(PACKET_URL)

    // Only the discovered URL answers, and it answers with the PDF.
    const web = new AgentWebService()
    vi.spyOn(web, 'request').mockImplementation(async (_method, target) => {
      if (target !== PACKET_URL) {
        return { status: 404, contentType: 'text/html', body: Buffer.from('') }
      }
      return { status: 200, contentType: 'application/pdf', body: PDF_BYTES }
    })

    const result = await readAgenda.execute(
      { url: discovered },
      ctxWith({ web }),
    )

    expect(result).toMatchObject({
      ok: true,
      source: 'discovered',
      totalPages: 1,
    })
    const pages = (result as { pages: { page: number; text: string }[] }).pages
    expect(pages[0]?.page).toBe(1)
    expect(pages[0]?.text).toContain('lift station 33')
  })

  it('refuses a presigned packet URL rather than reading another office"s object', async () => {
    const web = new AgentWebService()
    const request = vi.spyOn(web, 'request')

    const result = await readAgenda.execute(
      {
        url:
          'https://bucket.s3.amazonaws.com/agendas/office-1/2026-06-16/x.pdf' +
          '?X-Amz-Signature=abc&X-Amz-Credential=def&X-Amz-Security-Token=ghi',
      },
      ctxWith({ web }),
    )

    expect(result).toEqual({ ok: false, reason: 'signed_url' })
    // Nothing was fetched: the refusal is decided from the URL alone.
    expect(request).not.toHaveBeenCalled()
  })

  it('refuses a URL carrying userinfo', async () => {
    const web = new AgentWebService()
    const request = vi.spyOn(web, 'request')

    const result = await readAgenda.execute(
      { url: 'https://user:pass@portal.example.gov/packet.pdf' },
      ctxWith({ web }),
    )

    expect(result).toEqual({ ok: false, reason: 'credentialed_url' })
    expect(request).not.toHaveBeenCalled()
  })

  it('reads a public CDN packet', async () => {
    // A public agency publishing on a CDN is a normal packet source. It must
    // not be refused for its host.
    const cdn = 'https://d3abc.cloudfront.net/city/packets/2026-06-16.pdf'
    const web = new AgentWebService()
    vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'application/pdf',
      body: PDF_BYTES,
    })

    const result = await readAgenda.execute({ url: cdn }, ctxWith({ web }))

    expect(result).toMatchObject({
      ok: true,
      source: 'discovered',
      totalPages: 1,
    })
  })

  it('refuses a public link that redirects to a signed URL', async () => {
    // A public-looking link that bounces to a presigned object is a capability
    // the run must not take: the signed target is checked on the final URL,
    // after the web tool has followed the chain.
    const signed = 'https://bucket.s3.amazonaws.com/p.pdf?X-Amz-Signature=abc'
    const web = new AgentWebService()
    vi.spyOn(web, 'request').mockImplementation(async (_method, target) =>
      target === 'https://portal.example.gov/redirect-me.pdf'
        ? {
            status: 302,
            location: signed,
            contentType: 'text/html',
            body: Buffer.from(''),
          }
        : { status: 200, contentType: 'application/pdf', body: PDF_BYTES },
    )

    const result = await readAgenda.execute(
      { url: 'https://portal.example.gov/redirect-me.pdf' },
      ctxWith({ web }),
    )

    expect(result).toEqual({ ok: false, reason: 'signed_url' })
  })

  it('reports a scan with no text layer as no_text', async () => {
    const web = new AgentWebService()
    vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'application/pdf',
      body: Buffer.from(PDF_BYTES.toString('latin1').replace(PACKET_TEXT, '')),
    })

    const result = await readAgenda.execute(
      { url: 'https://portal.example.gov/scan.pdf' },
      ctxWith({ web }),
    )

    expect(result).toEqual({ ok: false, reason: 'no_text' })
  })
})
