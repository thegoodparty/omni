import { BadGatewayException } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { LoggerModule } from 'nestjs-pino'
import { createMockLogger } from 'src/shared/test-utils/mockLogger.util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolCallOptions } from 'ai'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import { fetchPage, type PageOutcome } from '@/agents/tools/fetchPage'
import { LlmModule } from '../llm.module'
import {
  type WebSearchHit,
  type WebSearchOutcome,
  webSearch,
} from '@/agents/tools/webSearch'
import {
  type GenerateObjectFn,
  type GenerateTextFn,
  LlmService,
  type LlmTool,
  type ModelResolver,
  type StreamTextFn,
} from './llm.service'
import {
  WEB_RESEARCH_MODEL,
  WebGroundedCompletionService,
} from './webGroundedCompletion.service'

const stubModelResolver: ModelResolver = (model) =>
  ({ modelId: model }) as never

type StreamArgs = {
  tools?: Record<string, LlmTool>
  model?: { modelId: string }
  stopWhen?: (options: { steps: object[] }) => boolean
  onError?: (event: { error: Error }) => void
}

type ToolResult = WebSearchOutcome | PageOutcome
type ToolInput = { query: string } | { url: string; offset?: number }

const callOptions: ToolCallOptions = { toolCallId: 'call-1', messages: [] }

const fakeTextStream = (chunks: string[]): AsyncIterable<string> => ({
  async *[Symbol.asyncIterator]() {
    for (const c of chunks) yield c
  },
})

const fakeStreamResult = (text: string) => ({
  textStream: fakeTextStream([text]),
  text: Promise.resolve(text),
  usage: Promise.resolve({ inputTokens: 1, outputTokens: 1, totalTokens: 2 }),
  totalUsage: Promise.resolve({
    inputTokens: 1,
    outputTokens: 1,
    totalTokens: 2,
  }),
  toolCalls: Promise.resolve([]),
  response: Promise.resolve({ messages: [] }),
  steps: Promise.resolve([]),
})

type FakeStream = ReturnType<typeof fakeStreamResult>

// A real LlmService over a stubbed streamText, so the tools the research
// service registers are the ones this test drives.
const buildService = (
  model: (args: StreamArgs) => FakeStream | Promise<FakeStream>,
) => {
  const streamTextFn = vi.fn(
    (args: StreamArgs) => model(args) as unknown as ReturnType<StreamTextFn>,
  )
  const llm = new LlmService(
    createMockLogger(),
    streamTextFn as unknown as StreamTextFn,
    vi.fn() as unknown as GenerateTextFn,
    vi.fn() as unknown as GenerateObjectFn,
    stubModelResolver,
  )
  const web = new AgentWebService()
  return {
    service: new WebGroundedCompletionService(llm, web, createMockLogger()),
    streamTextFn,
    web,
  }
}

const braveReply = (results: Partial<WebSearchHit>[], init?: ResponseInit) =>
  new Response(JSON.stringify({ web: { results } }), init)

// The registered tool's own execute, called the way the SDK would call it.
const runTool = async (
  args: StreamArgs,
  name: 'webSearch' | 'fetchPage',
  input: ToolInput,
): Promise<ToolResult | undefined> => {
  const registered = args.tools?.[name] as unknown as
    | { execute: (i: ToolInput, o: ToolCallOptions) => Promise<ToolResult> }
    | undefined
  if (!registered) return undefined
  return registered.execute(input, callOptions)
}

describe('WebGroundedCompletionService', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key')
    vi.stubEnv('AI_MODELS', 'bedrock.anthropic.claude-sonnet-4-6')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('provides web research without loading the agent runner', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        LoggerModule.forRoot({ pinoHttp: { enabled: false } }),
        LlmModule,
      ],
    }).compile()
    try {
      expect(moduleRef.get(WebGroundedCompletionService)).toBeInstanceOf(
        WebGroundedCompletionService,
      )
    } finally {
      await moduleRef.close()
    }
  })

  it('hands the model the shared tools on the pinned model', async () => {
    const { service, streamTextFn } = buildService(() =>
      fakeStreamResult('an answer'),
    )

    await expect(service.research('the ordinance')).rejects.toThrow(
      'Web research made no successful web search',
    )

    const args = streamTextFn.mock.calls[0]?.[0]
    expect(args?.model?.modelId).toBe(WEB_RESEARCH_MODEL)
    expect(WEB_RESEARCH_MODEL).toBe('bedrock.anthropic.claude-sonnet-5-5')
    const toolSteps = Array.from({ length: 6 }, () => ({}))
    expect(args?.stopWhen?.({ steps: toolSteps })).toBe(false)
    expect(args?.stopWhen?.({ steps: [...toolSteps, {}] })).toBe(true)
    expect(args?.tools?.webSearch?.description).toBe(webSearch.description)
    expect(args?.tools?.webSearch?.inputSchema).toBe(webSearch.input)
    expect(args?.tools?.fetchPage?.description).toBe(fetchPage.description)
    expect(args?.tools?.fetchPage?.inputSchema).toBe(fetchPage.input)
  })

  it('searches Brave through the shared executor', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push(url)
        expect(init.headers).toMatchObject({
          'X-Subscription-Token': 'test-brave-key',
        })
        return braveReply([
          { title: 'Code', url: 'https://example.gov/code', description: 'x' },
        ])
      }),
    )

    let searched: ToolResult | undefined
    const { service } = buildService(async (args) => {
      searched = await runTool(args, 'webSearch', { query: 'city code' })
      return fakeStreamResult('an answer')
    })

    await service.research('city code')

    expect(calls[0]).toContain('q=city+code')
    expect(searched).toMatchObject({
      ok: true,
      results: [{ url: 'https://example.gov/code' }],
    })
  })

  it('returns the URLs of pages it fetched, never a snippet', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        braveReply([
          { title: 'Read', url: 'https://a.gov/start', description: 'lead' },
          { title: 'Lead', url: 'https://lead.gov/unread', description: 'x' },
        ]),
      ),
    )

    const { service, web } = buildService(async (args) => {
      await runTool(args, 'webSearch', { query: 'code' })
      await runTool(args, 'fetchPage', { url: 'https://a.gov/start' })
      return fakeStreamResult('an answer')
    })
    vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: Buffer.from('<p>The code.</p>'),
    })

    const result = await service.research('code')

    expect([...result.sourceUrls]).toEqual(['https://a.gov/start'])
    expect(result.text).toBe('an answer')
  })

  // A caller checking a claim against the page it cites needs the text, not
  // just the URL. Reading on with `offset` returns a later chunk of the same
  // page, and both chunks belong to it.
  it('keeps every chunk it read per fetched URL', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => braveReply([])),
    )

    const { service, web } = buildService(async (args) => {
      await runTool(args, 'webSearch', { query: 'code' })
      await runTool(args, 'fetchPage', { url: 'https://a.gov/start' })
      await runTool(args, 'fetchPage', {
        url: 'https://a.gov/start',
        offset: 9,
      })
      return fakeStreamResult('an answer')
    })
    vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: Buffer.from('The code. The number. The address.'),
    })

    const result = await service.research('code')

    expect(result.pages.get('https://a.gov/start')).toEqual([
      'The code. The number. The address.',
      ' The number. The address.',
    ])
  })

  it('leaves out a page the SSRF guard refused', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => braveReply([])),
    )

    let refused: ToolResult | undefined
    const { service } = buildService(async (args) => {
      await runTool(args, 'webSearch', { query: 'code' })
      refused = await runTool(args, 'fetchPage', {
        url: 'http://127.0.0.1/private',
      })
      return fakeStreamResult('an answer')
    })

    const result = await service.research('code')

    expect(refused).toMatchObject({ ok: false, reason: 'blocked_host' })
    expect([...result.sourceUrls]).toEqual([])
  })

  it('resolves with no sources when a search found nothing', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => braveReply([])),
    )

    let searched: ToolResult | undefined
    const { service } = buildService(async (args) => {
      searched = await runTool(args, 'webSearch', { query: 'nothing at all' })
      return fakeStreamResult('I could not find this.')
    })

    const result = await service.research('nothing at all')

    expect(searched).toMatchObject({ ok: true, results: [] })
    expect(result.text).toBe('I could not find this.')
    expect(result.sourceUrls.size).toBe(0)
  })

  it('fails when no search succeeded behind the answer', async () => {
    const { service } = buildService(() => fakeStreamResult('an answer'))

    await expect(service.research('code')).rejects.toBeInstanceOf(
      BadGatewayException,
    )
  })

  it('fails on a missing Brave key instead of answering anyway', async () => {
    vi.stubEnv('BRAVE_API_KEY', undefined)

    const { service } = buildService(async (args) => {
      await runTool(args, 'webSearch', { query: 'code' })
      return fakeStreamResult('an answer')
    })

    await expect(service.research('code')).rejects.toThrow(/BRAVE_API_KEY/)
  })

  it('fails when the search itself failed', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down')
      }),
    )

    const { service } = buildService(async (args) => {
      await runTool(args, 'webSearch', { query: 'code' })
      return fakeStreamResult('an answer')
    })

    await expect(service.research('code')).rejects.toThrow(
      /no successful web search/,
    )
  })

  it('fails when the model call itself throws', async () => {
    const { service } = buildService(() => {
      throw new Error('bedrock rejected the request')
    })

    await expect(service.research('code')).rejects.toThrow(/model call failed/)
  })

  it('fails on a mid-stream provider error', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => braveReply([])),
    )

    const { service } = buildService(async (args) => {
      await runTool(args, 'webSearch', { query: 'code' })
      args.onError?.({ error: new Error('provider fell over') })
      return fakeStreamResult('an answer')
    })

    await expect(service.research('code')).rejects.toThrow(/model call failed/)
  })

  it('fails on a blank answer', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => braveReply([])),
    )

    const { service } = buildService(async (args) => {
      await runTool(args, 'webSearch', { query: 'code' })
      return fakeStreamResult('   ')
    })

    await expect(service.research('code')).rejects.toThrow(/no answer/)
  })
})
