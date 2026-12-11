import { createMockLogger } from 'src/shared/test-utils/mockLogger.util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentCoreWebAnswerTransport,
  WEB_ANSWER_GATEWAY_URL_ENV,
} from './webAnswerTransport'

const GATEWAY =
  'https://gateway-abc.gateway.bedrock-agentcore.us-east-1.amazonaws.com/mcp'

type RpcRequest = { id?: number | string; method: string; params?: unknown }

const rpcResult = (id: RpcRequest['id'], result: unknown) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

const INITIALIZE = {
  protocolVersion: '2025-06-18',
  capabilities: { tools: {} },
  serverInfo: { name: 'gateway', version: '1.0.0' },
}

type ToolResult = { result: unknown; isError?: boolean }

const answered = (structuredContent?: unknown): ToolResult => ({
  result: {
    content: [{ type: 'text', text: 'an answer' }],
    ...(structuredContent === undefined ? {} : { structuredContent }),
  },
})

const failedCall = (): ToolResult => ({
  result: { content: [{ type: 'text', text: 'no' }], isError: true },
})

// A stand-in for an IAM-authorized AgentCore Gateway: one JSON-RPC response
// per POST, and every request it saw, so a test can assert on the tool name,
// the question and the SigV4 headers that reached it.
const gateway = (
  toolResult: ToolResult,
  toolNames: string[] = ['web-answer-tool___WebAnswer'],
) => {
  const calls: RpcRequest[] = []
  const headers: Headers[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(null, { status: 405 })
      }
      headers.push(new Headers(init?.headers))
      const request = JSON.parse(String(init?.body ?? '{}')) as RpcRequest
      calls.push(request)
      switch (request.method) {
        case 'initialize':
          return rpcResult(request.id, INITIALIZE)
        case 'notifications/initialized':
          return new Response(null, { status: 202 })
        case 'tools/list':
          return rpcResult(request.id, {
            tools: toolNames.map((name) => ({
              name,
              inputSchema: { type: 'object' },
            })),
          })
        case 'tools/call':
          return rpcResult(request.id, {
            ...toolResult.result,
            ...(toolResult.isError ? { isError: true } : {}),
          })
        default:
          return rpcResult(request.id, null)
      }
    }),
  )
  return { calls, headers }
}

// A resolved credential pair: the default chain reads the machine's own AWS
// profile, which a unit test must not touch.
const CREDENTIALS = () =>
  Promise.resolve({
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'secret',
  })

const transport = () =>
  new AgentCoreWebAnswerTransport(createMockLogger(), CREDENTIALS)

const ask = (question = 'What is the stormwater fee?') =>
  transport().ask(question, { signal: AbortSignal.timeout(5_000) })

describe('AgentCoreWebAnswerTransport', () => {
  beforeEach(() => {
    vi.stubEnv(WEB_ANSWER_GATEWAY_URL_ENV, GATEWAY)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('signs each gateway request with SigV4, and stores no credential', async () => {
    const { headers } = gateway(
      answered({ answer: [{ text: 'Six percent.' }] }),
    )

    await ask()

    expect(headers.length).toBeGreaterThan(0)
    for (const header of headers) {
      expect(header.get('authorization')).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/bedrock-agentcore\/aws4_request, SignedHeaders=.*host.*, Signature=[0-9a-f]{64}$/,
      )
      expect(header.get('x-amz-date')).toMatch(/^\d{8}T\d{6}Z$/)
    }
  })

  it('finds the Web Answer tool by suffix, not position', async () => {
    const { calls } = gateway(
      answered({ answer: [{ text: 'Six percent.' }] }),
      [
        'gateway___x_amz_bedrock_agentcore_search',
        'web-answer-tool___WebAnswer',
      ],
    )

    await ask()

    expect(calls.find((call) => call.method === 'tools/call')?.params).toEqual({
      name: 'web-answer-tool___WebAnswer',
      arguments: { query: 'What is the stormwater fee?' },
    })
  })

  it('returns the parsed answer and its citations', async () => {
    gateway(
      answered({
        answer: [
          {
            text: 'The fee is 6%.',
            citations: [
              { url: 'https://example.gov/fee', domain: 'example.gov' },
            ],
          },
        ],
      }),
    )

    await expect(ask()).resolves.toEqual({
      ok: true,
      text: 'The fee is 6%.',
      sourceUrls: new Set(['https://example.gov/fee']),
      citations: [{ url: 'https://example.gov/fee', label: 'example.gov' }],
    })
  })

  it('reports a tool error rather than an answer', async () => {
    gateway(failedCall())

    await expect(ask()).resolves.toEqual({ ok: false, reason: 'tool_error' })
  })

  it('reports an unreadable structured result', async () => {
    gateway(answered({ notAnAnswer: [] }))

    await expect(ask()).resolves.toEqual({
      ok: false,
      reason: 'protocol_error',
    })
  })

  it('reports a gateway that exposes no Web Answer tool', async () => {
    gateway(answered({ answer: [{ text: 'unused' }] }), [
      'gateway___x_amz_bedrock_agentcore_search',
    ])

    await expect(ask()).resolves.toEqual({ ok: false, reason: 'tool_missing' })
  })

  it('reports a failed call without throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('connection reset')
      }),
    )

    await expect(ask()).resolves.toMatchObject({
      ok: false,
      reason: 'transport_failed',
    })
  })

  it('reports a gateway HTTP error with its status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('denied', { status: 403 })),
    )

    const result = await ask()

    expect(result).toMatchObject({ ok: false, reason: 'transport_failed' })
    expect(result.ok === false && result.status).toBe(403)
  })

  it('reports cancellation as its own reason', async () => {
    const controller = new AbortController()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        controller.abort()
        throw new DOMException('aborted', 'AbortError')
      }),
    )

    await expect(
      transport().ask('the fee', { signal: controller.signal }),
    ).resolves.toEqual({ ok: false, reason: 'cancelled' })
  })

  it('is not configured without a gateway URL, and calls nothing', async () => {
    const fetchFn = vi.fn()
    vi.stubGlobal('fetch', fetchFn)
    vi.stubEnv(WEB_ANSWER_GATEWAY_URL_ENV, undefined)

    await expect(ask()).resolves.toEqual({
      ok: false,
      reason: 'not_configured',
    })
    expect(fetchFn).not.toHaveBeenCalled()
  })
})
