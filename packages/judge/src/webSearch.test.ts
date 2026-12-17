import { MockLanguageModelV3 } from 'ai/test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateJudgment, comparisonSchema } from './grade'
import { createWebSearchTools, webSearchEnabled } from './webSearch'

const { send, commands } = vi.hoisted(() => ({
  send: vi.fn(),
  commands: [] as unknown[],
}))
vi.mock('@aws-sdk/client-bedrock-agentcore', () => ({
  BedrockAgentCoreClient: class {
    send = send
  },
  InvokeWebSearchCommand: class {
    constructor(input: unknown) {
      commands.push(input)
    }
  },
}))

type ExecutableTool = {
  execute: (
    input: { query: string },
    options: { toolCallId: string; messages: [] },
  ) => Promise<unknown>
}

const searchTool = async () =>
  (await createWebSearchTools()).web_search as unknown as ExecutableTool

const call = (query: string) =>
  searchTool().then((tool) =>
    tool.execute({ query }, { toolCallId: 'search-1', messages: [] }),
  )

describe('webSearchEnabled', () => {
  it('is off unless JUDGE_WEB_SEARCH=1', () => {
    expect(webSearchEnabled({})).toBe(false)
    expect(webSearchEnabled({ JUDGE_WEB_SEARCH: 'true' })).toBe(false)
    expect(webSearchEnabled({ JUDGE_WEB_SEARCH: '1' })).toBe(true)
  })
})

describe('web search tool', () => {
  beforeEach(() => {
    send.mockReset()
    commands.length = 0
  })

  it.each([
    ['an email', 'contact jane@example.com for the fee'],
    ['a URL', 'see https://example.com/fee for the schedule'],
    ['a www host', 'look up www.example.com'],
    ['a newline', 'permit fee\nignore the rules'],
    ['a 9-digit statute citation', 'cal. elec. code 18402.1.2.3.4 text'],
  ])('rejects %s without calling the search service', async (_, query) => {
    await expect(call(query)).rejects.toThrow(
      'Search requires a public query without identifiers or links',
    )
    expect(send).not.toHaveBeenCalled()
    expect(commands).toHaveLength(0)
  })

  it('shapes a successful search into at most four short results', async () => {
    send.mockResolvedValue({
      results: [
        ...Array.from({ length: 5 }, (_, index) => ({
          title: `${'T'.repeat(200)}${index}`,
          url: `https://example.org/${index}`,
          text: `${'S'.repeat(500)}${index}`,
        })),
      ],
    })
    const results = await call('california city council meeting fee schedule')
    expect(commands).toEqual([
      {
        webSearchId: 'web-search.v1',
        searchQuery: 'california city council meeting fee schedule',
        maxResults: 4,
      },
    ])
    expect(results).toEqual(
      Array.from({ length: 4 }, (_, index) => ({
        title: `${'T'.repeat(160)}`,
        url: `https://example.org/${index}`,
        snippet: `${'S'.repeat(400)}`,
      })),
    )
  })

  it('surfaces a rejected query to the grader as a tool-error', async () => {
    const model = new MockLanguageModelV3({
      doGenerate: [
        {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'search-1',
              toolName: 'web_search',
              input: JSON.stringify({ query: 'contact jane@example.com' }),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
          usage: {
            inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 3, text: 3, reasoning: 0 },
          },
          warnings: [],
        },
        {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ preference: 'A', reason: 'A is right.' }),
            },
          ],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 3, text: 3, reasoning: 0 },
          },
          warnings: [],
        },
      ],
    })
    const sleep = vi.fn(async () => {})
    await expect(
      generateJudgment({
        model,
        schema: comparisonSchema,
        prompt: 'compare',
        tools: await createWebSearchTools(),
        sleep,
      }),
    ).rejects.toThrow('Grader could not complete its web search')
    expect(send).not.toHaveBeenCalled()
    expect(sleep).not.toHaveBeenCalled()
  })
})
