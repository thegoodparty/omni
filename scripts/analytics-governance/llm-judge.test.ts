import { describe, expect, it } from 'vitest'
import {
  judgeBatch,
  maxTokensFor,
  parseToolResponse,
  runGraceful,
  type JudgeClient,
  type JudgeResponse,
  type JudgeTool,
} from './llm-judge'

const TOOL: JudgeTool = {
  name: 'report',
  description: 'd',
  inputSchema: { type: 'object', properties: {}, required: [] },
}

const response = (
  payload: unknown,
  finishReason = 'tool-calls',
): JudgeResponse => ({
  finishReason,
  toolCalls: [{ toolName: 'report', input: payload }],
})

describe('maxTokensFor', () => {
  it('scales with the item count between a floor and a ceiling', () => {
    expect(maxTokensFor(0)).toBe(1024)
    expect(maxTokensFor(10)).toBe(1024 + 400 * 10)
    expect(maxTokensFor(10_000)).toBe(32_000)
  })
})

describe('parseToolResponse', () => {
  it('keys verdicts by id', () => {
    const out = parseToolResponse(
      response({
        verdicts: [
          { id: 'a', v: 1 },
          { id: 'b', v: 2 },
        ],
      }),
      ['a', 'b'],
    )
    expect(out).toEqual({ a: { id: 'a', v: 1 }, b: { id: 'b', v: 2 } })
  })

  it('names truncation before any schema problem', () => {
    // A max-token stop leaves the tool input incomplete. Reporting a schema error here points
    // the reader at the wrong thing and once hid a month of un-judged candidates.
    expect(() =>
      parseToolResponse(response({ verdicts: [] }, 'length'), ['a', 'b']),
    ).toThrow(/truncated at max_tokens/)
  })

  it('throws when there is no tool call', () => {
    expect(() =>
      parseToolResponse({ finishReason: 'stop', toolCalls: [] }, ['a']),
    ).toThrow(/no tool_use block/)
  })

  it('drops an id that was never sent', () => {
    const out = parseToolResponse(
      response({ verdicts: [{ id: 'a' }, { id: 'invented' }] }),
      ['a'],
    )
    expect(Object.keys(out)).toEqual(['a'])
  })

  it('runs validate over the whole payload before filtering by id', () => {
    // A malformed verdict can ride in on an id that was never sent. Validating only after
    // filtering would silently drop it instead of failing the batch.
    const validate = (payload: Record<string, unknown>) => {
      const results = payload.verdicts as { id?: string }[]
      if (results.some((verdict) => !verdict.id))
        throw new Error('malformed verdict')
      return payload
    }
    expect(() =>
      parseToolResponse(response({ verdicts: [{ id: 'a' }, {}] }), ['a', 'b'], {
        validate,
      }),
    ).toThrow(/malformed verdict/)
  })
})

describe('judgeBatch', () => {
  it('forces the tool and sizes the budget', async () => {
    const seen: Record<string, unknown>[] = []
    const client: JudgeClient = async (request) => {
      seen.push(request as unknown as Record<string, unknown>)
      return response({ verdicts: [{ id: 'a' }] })
    }
    const out = await judgeBatch([{ id: 'a' }], {
      model: 'm',
      system: 'sys',
      tool: TOOL,
      client,
      messageBuilder: () => [{ role: 'user', content: 'x' }],
    })
    expect(out).toEqual({ a: { id: 'a' } })
    expect(seen[0].tool).toBe(TOOL)
    expect(seen[0].maxOutputTokens).toBe(maxTokensFor(1))
    expect(seen[0].system).toBe('sys')
  })
})

describe('runGraceful', () => {
  const base = {
    model: 'm',
    tool: TOOL,
    messageBuilder: () => [] as { role: 'user'; content: string }[],
    systemFactory: () => 'sys',
    unavailableStatus: 'skipped: source unavailable',
  }

  it('never throws and names each failure', async () => {
    expect(await runGraceful([], { ...base, apiKey: 'k' })).toEqual([
      {},
      'no-candidates',
    ])
    expect(await runGraceful([{ id: 'a' }], { ...base, apiKey: null })).toEqual(
      [{}, 'skipped: ANTHROPIC_API_KEY unset'],
    )

    const unreadable = await runGraceful([{ id: 'a' }], {
      ...base,
      apiKey: 'k',
      systemFactory: () => {
        throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      },
    })
    expect(unreadable).toEqual([{}, 'skipped: source unavailable'])

    const otherPromptError = await runGraceful([{ id: 'a' }], {
      ...base,
      apiKey: 'k',
      systemFactory: () => {
        throw new Error('boom')
      },
    })
    expect(otherPromptError[0]).toEqual({})
    expect(otherPromptError[1].startsWith('failed: ')).toBe(true)

    const [verdicts, status] = await runGraceful([{ id: 'a' }], {
      ...base,
      apiKey: 'k',
      clientFactory: () => async () => {
        throw new Error('network down')
      },
    })
    expect(verdicts).toEqual({})
    expect(status.startsWith('failed: ')).toBe(true)
  })

  it('resolves the ok path through the injected client', async () => {
    const [verdicts, status] = await runGraceful([{ id: 'a' }], {
      ...base,
      apiKey: 'k',
      clientFactory: () => async () =>
        response({ verdicts: [{ id: 'a', v: 1 }] }),
    })
    expect(status).toBe('ok')
    expect(verdicts.a).toEqual({ id: 'a', v: 1 })
  })
})
