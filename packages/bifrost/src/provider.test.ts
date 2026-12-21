import { generateText } from 'ai'
import { describe, expect, it } from 'vitest'
import {
  BIFROST_API_KEY_VARIABLE,
  createBifrost,
  DEFAULT_BIFROST_BASE_URL,
} from './index'

const completion = (text: string) =>
  JSON.stringify({
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 1_797_600_000,
    model: 'accounts/fireworks/models/deepseek-v4p1-flash-1214-us',
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content: text },
      },
    ],
    usage: { prompt_tokens: 34, completion_tokens: 6, total_tokens: 40 },
  })

const jsonResponse = (status: number, body: string) =>
  new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  })

describe('createBifrost', () => {
  it('refuses to build without a key unless the caller opts out', () => {
    expect(() => createBifrost({ env: {} })).toThrow(
      new RegExp(BIFROST_API_KEY_VARIABLE),
    )
    expect(() => createBifrost({ env: {}, requireKey: false })).not.toThrow()
  })

  it('defaults to the workbench gateway and the BIFROST_API_KEY variable', () => {
    const gateway = createBifrost({
      env: { [BIFROST_API_KEY_VARIABLE]: 'vk_test' },
      fetch: async () => jsonResponse(200, completion('ok')),
    })
    expect(gateway.baseURL).toBe(DEFAULT_BIFROST_BASE_URL)
  })

  it('sends the OpenAI chat completions request with the virtual key', async () => {
    const seen: { url: string; headers: Headers; body: unknown }[] = []
    const gateway = createBifrost({
      apiKey: 'vk_test',
      fetch: async (input, init) => {
        seen.push({
          url: String(input),
          headers: new Headers(init?.headers),
          body: JSON.parse(String(init?.body)),
        })
        return jsonResponse(200, completion('hi there'))
      },
    })
    const { text } = await generateText({
      model: gateway.languageModel(
        'fireworks/accounts/fireworks/models/deepseek-v4p1-flash-1214-us',
      ),
      prompt: 'say hi',
    })
    expect(text).toBe('hi there')
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe(`${DEFAULT_BIFROST_BASE_URL}/chat/completions`)
    expect(seen[0]!.headers.get('authorization')).toBe('Bearer vk_test')
    expect(seen[0]!.body).toMatchObject({
      model: 'fireworks/accounts/fireworks/models/deepseek-v4p1-flash-1214-us',
    })
  })

  it('waits through a 503 rollover and answers from the retry', async () => {
    let now = 0
    let calls = 0
    const gateway = createBifrost({
      apiKey: 'vk_test',
      now: () => now,
      sleep: async (ms) => {
        now += ms
      },
      probe: async () => now >= 10_000,
      fetch: async () => {
        calls++
        return calls === 1
          ? new Response('', { status: 503 })
          : jsonResponse(200, completion('after the deploy'))
      },
    })
    const { text } = await generateText({
      model: gateway.languageModel(
        'bedrock/global.anthropic.claude-sonnet-5-5',
      ),
      prompt: 'say hi',
    })
    expect(text).toBe('after the deploy')
    expect(calls).toBe(2)
  })

  it('leaves a 503 from a healthy gateway to the SDK bounded backoff', async () => {
    let calls = 0
    const gateway = createBifrost({
      apiKey: 'vk_test',
      probe: async () => true,
      fetch: async () => {
        calls++
        return jsonResponse(
          503,
          JSON.stringify({ error: { message: 'provider unavailable' } }),
        )
      },
    })
    await expect(
      generateText({
        model: gateway.languageModel(
          'fireworks/accounts/fireworks/models/deepseek-v4p1-flash-1214-us',
        ),
        prompt: 'say hi',
        maxRetries: 0,
      }),
    ).rejects.toThrow(/provider unavailable/)
    expect(calls).toBe(1)
  })

  it('makes one attempt past the deadline, because the SDK must not restart the wait', async () => {
    let now = 0
    let calls = 0
    const gateway = createBifrost({
      apiKey: 'vk_test',
      deadlineMs: 12_000,
      now: () => now,
      sleep: async (ms) => {
        now += ms
      },
      probe: async () => false,
      fetch: async () => {
        calls++
        return new Response('', { status: 503 })
      },
    })
    await expect(
      generateText({
        model: gateway.languageModel(
          'fireworks/accounts/fireworks/models/deepseek-v4p1-flash-1214-us',
        ),
        prompt: 'say hi',
      }),
    ).rejects.toThrow(/Bifrost answered 503/)
    expect(calls).toBe(1)
    expect(now).toBe(12_000)
  })

  it('fails at once on a 401 rather than waiting', async () => {
    let probes = 0
    const gateway = createBifrost({
      apiKey: 'vk_stale',
      now: () => 0,
      sleep: async () => {
        throw new Error('should not wait')
      },
      probe: async () => {
        probes++
        return true
      },
      fetch: async () =>
        jsonResponse(
          401,
          JSON.stringify({ error: { message: 'invalid virtual key' } }),
        ),
    })
    await expect(
      generateText({
        model: gateway.languageModel(
          'fireworks/accounts/fireworks/models/deepseek-v4p1-flash-1214-us',
        ),
        prompt: 'say hi',
      }),
    ).rejects.toThrow(/invalid virtual key/)
    expect(probes).toBe(0)
  })
})
