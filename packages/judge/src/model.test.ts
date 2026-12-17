import { describe, expect, it } from 'vitest'
import { resolveJudgeModel } from './pairwise'

// `JUDGE_MODEL` names the provider as its prefix, so the credentials the run
// needs are that provider's own — not the AI Gateway's.

describe('resolveJudgeModel', () => {
  it('resolves the anthropic prefix to the direct Anthropic provider', () => {
    const model = resolveJudgeModel('anthropic/claude-sonnet-4-6')
    expect(typeof model).toBe('object')
    expect(model).not.toBe('anthropic/claude-sonnet-4-6')
    expect(JSON.stringify(model)).not.toContain('"anthropic/claude-sonnet-4-6"')
  })

  it('resolves the bedrock prefix to Bedrock with the us. inference profile', () => {
    const model = resolveJudgeModel('bedrock.anthropic.claude-sonnet-5-5')
    expect(typeof model).toBe('object')
    expect(model).toMatchObject({
      provider: 'bedrock.anthropic.messages',
      modelId: 'us.anthropic.claude-sonnet-5-5',
    })
  })

  it('leaves an unknown prefix to the AI SDK default provider', () => {
    expect(resolveJudgeModel('some-gateway/anthropic/claude')).toBe(
      'some-gateway/anthropic/claude',
    )
  })

  it('refuses an id with no provider prefix', () => {
    expect(() => resolveJudgeModel('claude-sonnet-4-6')).toThrow(
      /must be an AI SDK model id/,
    )
  })

  it('refuses a prefix with no model', () => {
    expect(() => resolveJudgeModel('anthropic/')).toThrow(
      /must be an AI SDK model id/,
    )
  })
})
