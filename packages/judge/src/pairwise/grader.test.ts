import { InvokeWebSearchCommand } from '@aws-sdk/client-bedrock-agentcore'
import { MockLanguageModelV3 } from 'ai/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveJudgeModel } from '../model'
import { compareOutputs, judgeStatement } from './grader'

vi.mock('../model', () => ({ resolveJudgeModel: vi.fn() }))

const { send } = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('@aws-sdk/client-bedrock-agentcore', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@aws-sdk/client-bedrock-agentcore')
  >()),
  BedrockAgentCoreClient: class {
    send = send
  },
}))

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
}
const answer = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage,
  warnings: [],
})

const usesSearch = (query: string) => {
  const model = new MockLanguageModelV3({
    doGenerate: [
      {
        content: [
          {
            type: 'tool-call',
            toolCallId: 'search-1',
            toolName: 'web_search',
            input: JSON.stringify({ query }),
          },
        ],
        finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
        usage,
        warnings: [],
      },
      answer('{"preference":"B","reason":"Only B gives the correct fee."}'),
    ],
  })
  vi.mocked(resolveJudgeModel).mockReturnValue(model)
  return model
}

beforeEach(() => {
  send.mockReset()
  vi.stubEnv('JUDGE_MODEL', 'anthropic/test')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

it('searches AgentCore and uses the result to complete the same grading loop', async () => {
  const model = usesSearch('published permit fee')
  send.mockResolvedValue({
    results: [
      {
        title: 'Fee schedule',
        url: 'https://example.org/fees',
        text: 'The fee is $125.',
      },
    ],
  })

  const a = 'The fee is $150.'
  const b = 'The fee is $125.'
  await expect(compareOutputs(a, b)).resolves.toEqual({
    preference: 'B',
    reason: 'Only B gives the correct fee.',
  })
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.any(InvokeWebSearchCommand),
    {
      abortSignal: expect.any(AbortSignal),
    },
  )
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    input: {
      webSearchId: 'web-search.v1',
      searchQuery: 'published permit fee',
      maxResults: 4,
    },
  })
  expect(model.doGenerateCalls).toHaveLength(2)
  expect(model.doGenerateCalls[0]?.prompt).toContainEqual({
    role: 'user',
    content: [{ type: 'text', text: JSON.stringify({ A: a, B: b }) }],
  })
  expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain(
    'Fee schedule',
  )
})

it('does not search for an email or turn a refused search into a verdict', async () => {
  usesSearch('private@example.org')
  await expect(compareOutputs('first', 'second')).rejects.toThrow(
    'Grader could not complete its web search',
  )
  expect(send).not.toHaveBeenCalled()
})

it('does not return a verdict if AgentCore denies the search', async () => {
  usesSearch('published permit fee')
  send.mockRejectedValueOnce(new Error('Access denied'))
  await expect(compareOutputs('first', 'second')).rejects.toThrow(
    'Grader could not complete its web search',
  )
  expect(send).toHaveBeenCalledOnce()
})

it('validates the final JSON block when Bedrock puts prose before it', async () => {
  const model = new MockLanguageModelV3({
    doGenerate: {
      ...answer(''),
      content: [
        { type: 'text', text: 'I compared the published permit fees.' },
        {
          type: 'text',
          text: '{"preference":"B","reason":"B gives the correct fee."}',
        },
      ],
    },
  })
  vi.mocked(resolveJudgeModel).mockReturnValue(model)
  await expect(compareOutputs('first', 'second')).resolves.toEqual({
    preference: 'B',
    reason: 'B gives the correct fee.',
  })
  expect(model.doGenerateCalls).toHaveLength(1)
})

it('does not accept a final JSON block outside the verdict schema', async () => {
  const model = new MockLanguageModelV3({
    doGenerate: {
      ...answer(''),
      content: [
        { type: 'text', text: 'I compared the published permit fees.' },
        {
          type: 'text',
          text: '{"preference":"unknown","reason":"No strong signal."}',
        },
      ],
    },
  })
  vi.mocked(resolveJudgeModel).mockReturnValue(model)
  await expect(compareOutputs('first', 'second')).rejects.toMatchObject({
    name: 'AI_NoObjectGeneratedError',
  })
  expect(model.doGenerateCalls).toHaveLength(1)
})

it('returns a native boolean with a reason for a statement', async () => {
  const model = new MockLanguageModelV3({
    doGenerate: answer('{"holds":false,"reason":"There is no dollar figure."}'),
  })
  vi.mocked(resolveJudgeModel).mockReturnValue(model)
  await expect(
    judgeStatement('Cites a dollar figure from the budget.', {
      on: 'The council met.',
    }),
  ).resolves.toEqual({
    holds: false,
    reason: 'There is no dollar figure.',
  })
  expect(model.doGenerateCalls[0]?.tools ?? []).toEqual([])
})
