import { MockLanguageModelV3 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { judgeModel } from './general-grader'

// `generateText` asks for native JSON output, so the mock answers with a JSON
// object in a text part.
const jsonModel = (json: string) =>
  new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: 'text', text: json }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 2, text: 2, reasoning: 0 },
      },
      warnings: [],
    }),
  })

const usage = { inputTokens: 1, outputTokens: 1 }

describe('judgeModel', () => {
  it('makes one judgment call with the model, schema and prompt', async () => {
    const calls: { model: unknown; prompt: string }[] = []
    const model = judgeModel({
      model: 'judge-model',
      generate: async ({ model, prompt }) => {
        calls.push({ model, prompt })
        return {
          output: { answer: 'yes' },
          usage,
          finishReason: 'stop',
          tries: 1,
        }
      },
    })
    const answer = await model(z.object({ answer: z.string() }), 'Clean?')
    expect(answer).toEqual({ answer: 'yes' })
    expect(calls).toEqual([{ model: 'judge-model', prompt: 'Clean?' }])
  })

  it('asks for native JSON output, which a model id the SDK does not know requires', async () => {
    const model = jsonModel('{"answer":"yes"}')
    const answers = await judgeModel({ model })(
      z.object({ answer: z.string() }),
      'Clean?',
    )
    expect(answers).toEqual({ answer: 'yes' })
    expect(model.doGenerateCalls[0]!.responseFormat).toMatchObject({
      type: 'json',
    })
  })
})
