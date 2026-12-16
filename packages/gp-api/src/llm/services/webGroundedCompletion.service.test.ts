import { BadGatewayException } from '@nestjs/common'
import { createMockLogger } from 'src/shared/test-utils/mockLogger.util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import { type WebAnswerOutcome } from './webAnswer'
import {
  WEB_ANSWER_TRANSPORT,
  type WebAnswerTransport,
} from './webAnswerTransport'
import {
  WEB_RESEARCH_MODEL,
  WebGroundedCompletionService,
} from './webGroundedCompletion.service'

const ANSWER: WebAnswerOutcome = {
  ok: true,
  text: 'The fee is 6%.',
  sourceUrls: new Set(['https://example.gov/fee']),
  citations: [{ url: 'https://example.gov/fee', label: 'example.gov' }],
}

const build = (outcome: WebAnswerOutcome | Error) => {
  const transport: WebAnswerTransport = {
    ask: vi.fn(async () => {
      if (outcome instanceof Error) throw outcome
      return outcome
    }),
  }
  const web = new AgentWebService()
  const service = new WebGroundedCompletionService(
    web,
    createMockLogger(),
    transport,
  )
  return { service, transport, web }
}

const questions = (transport: WebAnswerTransport): string[] =>
  (transport.ask as unknown as { mock: { calls: [string][] } }).mock.calls.map(
    ([question]) => question,
  )

describe('WebGroundedCompletionService', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('is injectable and stays pinned to the catalog research model', () => {
    expect(WEB_ANSWER_TRANSPORT).toBe('AGENTCORE_WEB_ANSWER_TRANSPORT')
    expect(WEB_RESEARCH_MODEL).toBe('bedrock.anthropic.claude-sonnet-5-5')
    const { service } = build(ANSWER)
    expect(service).toBeInstanceOf(WebGroundedCompletionService)
  })

  it('asks the connector and returns its answer with citations', async () => {
    const { service, transport } = build(ANSWER)

    await expect(service.research('stormwater fee')).resolves.toEqual({
      text: ANSWER.text,
      sourceUrls: ANSWER.sourceUrls,
      citations: ANSWER.citations,
    })
    expect(questions(transport)).toEqual([
      expect.stringContaining('stormwater fee'),
    ])
  })

  it('fails with a 502 when the connector is not configured', async () => {
    const { service } = build({ ok: false, reason: 'not_configured' })

    await expect(service.research('the fee')).rejects.toThrow(
      /AGENTCORE_WEB_ANSWER_GATEWAY_URL/,
    )
    await expect(service.research('the fee')).rejects.toBeInstanceOf(
      BadGatewayException,
    )
  })

  it('fails with a 502 on every other connector failure', async () => {
    for (const reason of [
      'tool_missing',
      'tool_error',
      'protocol_error',
      'no_answer',
      'transport_failed',
      'cancelled',
    ] as const) {
      const { service } = build({ ok: false, reason })
      await expect(service.research('the fee')).rejects.toBeInstanceOf(
        BadGatewayException,
      )
    }
  })

  it('fails with a 502 when the transport itself throws', async () => {
    const { service } = build(new Error('socket hang up'))

    await expect(service.research('the fee')).rejects.toBeInstanceOf(
      BadGatewayException,
    )
  })

  it('reads a cited page and its redirect target through the safe reader', async () => {
    const { service, web } = build(ANSWER)
    const request = vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: Buffer.from('<p>Call the stormwater office at 303-555-0100.</p>'),
    })

    const { pages, unreadUrls } = await service.readCitedPages([
      'https://example.gov/fee',
    ])

    expect(request).toHaveBeenCalledTimes(1)
    expect(unreadUrls).toEqual([])
    expect([...pages.keys()]).toEqual(['https://example.gov/fee'])
    expect(pages.get('https://example.gov/fee')?.[0]).toContain('303-555-0100')
  })

  it('drops a cited page the safe reader refused, and never throws', async () => {
    const { service } = build(ANSWER)

    const { pages, unreadUrls } = await service.readCitedPages([
      'http://127.0.0.1/private',
      'not a url',
    ])

    expect(pages.size).toBe(0)
    expect(unreadUrls).toEqual(['http://127.0.0.1/private', 'not a url'])
  })

  it('reads each cited page once across a full outlet run', async () => {
    const { service, web } = build(ANSWER)
    const request = vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: Buffer.from('page'),
    })
    const urls = Array.from(
      { length: 27 },
      (_, index) => `https://example.gov/${index}`,
    )

    const { pages, unreadUrls } = await service.readCitedPages([
      ...urls,
      urls[0]!,
    ])

    expect(pages.size).toBe(27)
    expect(unreadUrls).toEqual([])
    expect(request).toHaveBeenCalledTimes(27)
  })

  it('reports cited pages beyond the cap as unread', async () => {
    const { service, web } = build(ANSWER)
    vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: Buffer.from('page'),
    })
    const urls = Array.from(
      { length: 29 },
      (_, index) => `https://example.gov/${index}`,
    )

    const { pages, unreadUrls } = await service.readCitedPages(urls)

    expect(pages.size).toBe(27)
    expect(unreadUrls).toEqual(urls.slice(27))
  })

  it('reads one more chunk of a truncated page, keyed to its final URL', async () => {
    const { service, web } = build(ANSWER)
    const request = vi
      .spyOn(web, 'request')
      .mockImplementation(async (_method, url) =>
        url === 'https://example.gov/fee'
          ? {
              status: 301,
              contentType: 'text/html',
              body: Buffer.from(''),
              location: 'https://www.example.gov/fee',
            }
          : {
              status: 200,
              contentType: 'text/plain; charset=utf-8',
              body: Buffer.from('x'.repeat(12_000)),
            },
      )

    const { pages, unreadUrls } = await service.readCitedPages([
      'https://example.gov/fee',
    ])

    expect(request).toHaveBeenCalledTimes(3)
    expect(unreadUrls).toEqual([])
    expect([...pages.keys()]).toEqual([
      'https://example.gov/fee',
      'https://www.example.gov/fee',
    ])
    expect(pages.get('https://example.gov/fee')?.length).toBe(2)
  })

  it('drops a cited page that answered with an HTTP error', async () => {
    const { service, web } = build(ANSWER)
    vi.spyOn(web, 'request').mockResolvedValue({
      status: 404,
      contentType: 'text/html',
      body: Buffer.from('missing'),
    })

    await expect(
      service.readCitedPages(['https://example.gov/fee']),
    ).resolves.toEqual({
      pages: new Map(),
      unreadUrls: ['https://example.gov/fee'],
    })
  })
})
