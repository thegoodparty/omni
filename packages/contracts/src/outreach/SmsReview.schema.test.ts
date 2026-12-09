import { describe, expect, it } from 'vitest'
import { SMS_STANDARDS_RULE_VALUES } from './SmsStandardsRules.const'
import { SmsApprovalQueueItemSchema } from './SmsAdminConsole.schema'
import {
  SMS_REVIEW_RULE_COPY,
  SmsReviewFindingSchema,
  SmsReviewRuleSchema,
  worstVerdict,
  type SmsReviewFinding,
} from './SmsReview.schema'

const finding = (
  rule: SmsReviewFinding['rule'],
  verdict: SmsReviewFinding['verdict'],
): SmsReviewFinding => ({ rule, source: 'ai', verdict })

describe('worstVerdict', () => {
  it('passes an empty list', () => {
    expect(worstVerdict([])).toBe('pass')
  })

  it('ranks fail over unsure over pass', () => {
    expect(
      worstVerdict([
        finding('length', 'pass'),
        finding('send_frequency', 'unsure'),
      ]),
    ).toBe('unsure')
    expect(
      worstVerdict([
        finding('send_frequency', 'unsure'),
        finding('paid_for_by', 'fail'),
        finding('length', 'pass'),
      ]),
    ).toBe('fail')
  })

  it('never lets engagement_prompt raise the verdict above pass', () => {
    expect(worstVerdict([finding('engagement_prompt', 'unsure')])).toBe('pass')
    expect(worstVerdict([finding('engagement_prompt', 'fail')])).toBe('pass')
  })
})

describe('SmsReviewFindingSchema', () => {
  it('rejects a note over 200 characters', () => {
    const base = { rule: 'length', source: 'ai', verdict: 'unsure' }
    expect(
      SmsReviewFindingSchema.safeParse({ ...base, note: 'a'.repeat(200) })
        .success,
    ).toBe(true)
    expect(
      SmsReviewFindingSchema.safeParse({ ...base, note: 'a'.repeat(201) })
        .success,
    ).toBe(false)
  })
})

describe('SmsReviewRuleSchema', () => {
  it('accepts every SmsStandardsRule id', () => {
    SMS_STANDARDS_RULE_VALUES.forEach((rule) => {
      expect(SmsReviewRuleSchema.safeParse(rule).success).toBe(true)
    })
  })
})

describe('SMS_REVIEW_RULE_COPY', () => {
  it('has an entry for every rule', () => {
    expect(Object.keys(SMS_REVIEW_RULE_COPY).sort()).toEqual(
      [...SmsReviewRuleSchema.options].sort(),
    )
  })

  it('keeps every candidate string to one sentence of 20 words or fewer', () => {
    Object.values(SMS_REVIEW_RULE_COPY).forEach(({ candidate }) => {
      expect(candidate.trim().split(/\s+/).length).toBeLessThanOrEqual(20)
      expect(candidate.match(/[.!?]/g)?.length).toBe(1)
      expect(candidate).not.toMatch(/\b(review(ed)?|staff|team)\b/i)
    })
  })
})

describe('SmsApprovalQueueItemSchema review', () => {
  const sample = SmsApprovalQueueItemSchema.shape
  it('declares review as nullable', () => {
    expect(sample.review.safeParse(null).success).toBe(true)
    expect(
      sample.review.safeParse({
        verdict: 'unsure',
        findings: [finding('send_frequency', 'unsure')],
        shadow: true,
        createdAt: '2026-12-08T00:00:00.000Z',
      }).success,
    ).toBe(true)
  })
})
