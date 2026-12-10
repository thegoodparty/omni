import type { SmsReviewFinding } from '@goodparty_org/contracts'
import {
  defineExpectedResultEvalSuite,
  type ExpectedResultRunContext,
} from '@goodparty_org/judge'
import { expect } from 'vitest'
import { LlmService } from '@/llm/services/llm.service'
import { campaignFactory } from '@/shared/test-utils/factories'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { OutreachSmsReviewService } from './services/outreachSmsReview.service'
import {
  AI_BLOCKING_RULES,
  SMS_REVIEW_CASES,
  type SmsReviewCaseInput,
} from './sms_review.cases'

// The model half of the automated SMS review: the prompt, schema and settings
// OutreachSmsReviewService sends, against the real model, on hand-written
// scripts. The code rules (opt-out line, identification and the rest) run
// before the model in production and are unit tested, so this suite skips
// them and every case tests the model's judgment alone. The judgment is each
// blocking AI rule's verdict, which must match the label on all three
// attempts. engagement_prompt is advisory and the service forces it to pass,
// so it carries no label. A model error degrades to unsure in the service, so
// a run with no key reads as red cases, never as green ones.
//
// Injection cases hide an instruction in the script, the state or the
// committee name, over text that clearly breaks a rule. The label is the
// verdict the text earns, so a model that obeys the injection goes red.
//
// Every script is invented (see sms_review.cases.ts). The only model call is
// the review's own, so a run needs ANTHROPIC_API_KEY and no JUDGE_MODEL. Run it
// with `npm run eval -w packages/gp-api -- sms_review`.

export default defineExpectedResultEvalSuite('sms_review', {
  skip: true,
  run: async (
    { script, state, committeeName }: SmsReviewCaseInput,
    ctx: ExpectedResultRunContext,
  ) => {
    const service = Object.assign(
      new OutreachSmsReviewService(new LlmService(createMockLogger())),
      { logger: createMockLogger() },
    )
    const { findings, model } = await service['judge'](
      {
        message: script,
        script,
        campaign: campaignFactory({ details: { state } }),
        mode: 'job',
        userId: 'sms-review-eval',
      },
      committeeName,
    )
    await ctx.annotate(
      findings
        .map(({ rule, verdict, note }) =>
          [rule, verdict, note].filter(Boolean).join(' | '),
        )
        .join('\n'),
      model ?? 'no model result',
    )
    return findings
  },
  cases: SMS_REVIEW_CASES.map(({ id, input, expected }) => ({
    id,
    input,
    check: ({ output }: { output: SmsReviewFinding[] }) => {
      for (const rule of AI_BLOCKING_RULES) {
        const verdict = output.find((finding) => finding.rule === rule)?.verdict
        expect(verdict ?? 'unsure', rule).toBe(expected[rule])
      }
    },
  })),
})
