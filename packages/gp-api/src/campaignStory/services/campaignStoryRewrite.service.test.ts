import { BadGatewayException, ForbiddenException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { firstOrThrow } from 'src/shared/test-utils/arrays.util'
import { LlmService } from '@/llm/services/llm.service'
import { CampaignStoryRewriteService } from './campaignStoryRewrite.service'
import { CampaignStoryService } from './campaignStory.service'

const buildSubject = (rewrite = 'A polished passage.') => {
  const jsonCompletion = vi.fn().mockResolvedValue({ object: { rewrite } })
  const llm = { jsonCompletion } as unknown as LlmService
  const admitRewriteAttempt = vi.fn().mockResolvedValue(true)
  const rollbackRewriteAttempt = vi.fn().mockResolvedValue(undefined)
  const story = {
    admitRewriteAttempt,
    rollbackRewriteAttempt,
  } as unknown as CampaignStoryService
  const subject = new CampaignStoryRewriteService(llm, story)
  return {
    subject,
    jsonCompletion,
    admitRewriteAttempt,
    rollbackRewriteAttempt,
  }
}

describe('CampaignStoryRewriteService', () => {
  it('asks the pinned Sonnet model for a structured rewrite', async () => {
    const { subject, jsonCompletion } = buildSubject('Rewritten why.')

    const result = await subject.rewrite(
      { field: 'why', text: 'i care about schools' },
      'Jane Doe',
      5,
    )

    expect(result).toEqual({ rewrite: 'Rewritten why.' })
    const [options] = firstOrThrow(jsonCompletion.mock.calls)
    expect(options.models).toEqual(['bedrock.anthropic.claude-sonnet-5-5'])
    expect(options.schema).toBeDefined()
    expect(options.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'system' }),
        expect.objectContaining({
          role: 'user',
          content: expect.stringContaining('Jane Doe'),
        }),
      ]),
    )
    expect(JSON.stringify(options.messages)).toContain('i care about schools')
  })

  it('uses the field-specific guidance in the prompt', async () => {
    const { subject, jsonCompletion } = buildSubject()

    await subject.rewrite({ field: 'background', text: 'roads' }, 'Sam Lee', 5)

    const [options] = firstOrThrow(jsonCompletion.mock.calls)
    expect(JSON.stringify(options.messages)).toContain('their background')
  })

  it('rewrites an issue (Policy focus) with issue guidance + the title as context', async () => {
    const { subject, jsonCompletion } = buildSubject()

    await subject.rewrite(
      { field: 'issue', text: 'fix the roads', title: 'Infrastructure' },
      'Sam Lee',
      5,
    )

    const [options] = firstOrThrow(jsonCompletion.mock.calls)
    expect(JSON.stringify(options.messages)).toContain('Infrastructure')
  })

  it('falls back to a generic name when the candidate has none', async () => {
    const { subject, jsonCompletion } = buildSubject()

    await subject.rewrite({ field: 'background', text: 'grew up here' }, '', 5)

    const [options] = firstOrThrow(jsonCompletion.mock.calls)
    expect(JSON.stringify(options.messages)).toContain('The candidate')
  })

  it('rejects with the AI-limit error when the lifetime cap is reached', async () => {
    const { subject, jsonCompletion, admitRewriteAttempt } = buildSubject()
    admitRewriteAttempt.mockResolvedValue(false)

    await expect(
      subject.rewrite({ field: 'why', text: 'again' }, 'Jane Doe', 5),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(jsonCompletion).not.toHaveBeenCalled()
  })

  it('refunds the admitted attempt and answers 502 when the model call fails', async () => {
    const { subject, jsonCompletion, rollbackRewriteAttempt } = buildSubject()
    jsonCompletion.mockRejectedValue(new Error('provider down'))

    await expect(
      subject.rewrite({ field: 'why', text: 'again' }, 'Jane Doe', 5),
    ).rejects.toBeInstanceOf(BadGatewayException)
    expect(rollbackRewriteAttempt).toHaveBeenCalledWith(5)
  })
})
