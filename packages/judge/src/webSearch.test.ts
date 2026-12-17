import { MockLanguageModelV3 } from 'ai/test'
import { describe, expect, it, vi } from 'vitest'
import {
  comparisonSchema,
  createWebSearchTools,
  generateJudgment,
  WEB_SEARCH_STEPS,
} from './general-grader'

const usage = {
  inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 3, text: 3, reasoning: 0 },
}

const searchCall = {
  type: 'tool-call' as const,
  toolCallId: 'search-1',
  toolName: 'web_search',
  input: JSON.stringify({ query: 'permit fee' }),
  providerExecuted: true,
}

const searchResult = {
  type: 'tool-result' as const,
  toolCallId: 'search-1',
  toolName: 'web_search',
  result: [
    {
      type: 'web_search_result' as const,
      url: 'https://example.org/fee',
      title: 'Fee schedule',
      encryptedContent: 'opaque',
      pageAge: null,
    },
  ],
}

describe('web search tool', () => {
  it('is Anthropic’s server-side web search tool, always on', async () => {
    const tools = await createWebSearchTools()
    expect(Object.keys(tools)).toEqual(['web_search'])
    expect(tools.web_search).toMatchObject({
      type: 'provider',
      id: 'anthropic.web_search_20250305',
      args: { maxUses: WEB_SEARCH_STEPS },
    })
  })

  it('hands the search tool to the grader and grades an answer that searched', async () => {
    const model = new MockLanguageModelV3({
      doGenerate: {
        content: [
          searchCall,
          searchResult,
          {
            type: 'text',
            text: JSON.stringify({ preference: 'A', reason: 'A is right.' }),
          },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      },
    })
    const result = await generateJudgment({
      model,
      schema: comparisonSchema,
      prompt: 'compare',
      tools: await createWebSearchTools(),
    })
    expect(result.output).toEqual({ preference: 'A', reason: 'A is right.' })
    expect(model.doGenerateCalls[0]?.tools).toMatchObject([
      { type: 'provider', id: 'anthropic.web_search_20250305' },
    ])
  })

  it('fails the pair as unjudged when the search tool errors, without retrying', async () => {
    const model = new MockLanguageModelV3({
      doGenerate: {
        content: [
          searchCall,
          {
            type: 'tool-result' as const,
            toolCallId: 'search-1',
            toolName: 'web_search',
            result: {
              type: 'web_search_tool_result_error' as const,
              errorCode: 'unavailable',
            },
            isError: true,
          },
          {
            type: 'text',
            text: JSON.stringify({ preference: 'A', reason: 'A is right.' }),
          },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      },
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
    expect(sleep).not.toHaveBeenCalled()
  })
})
