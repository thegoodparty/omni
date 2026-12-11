import { z } from 'zod'
import { zCoerceDate } from '../shared/Date.schema'
import { P2P_SCRIPT_MAX_LENGTH } from './OutreachScript.const'
import { SMS_STANDARDS_RULE_VALUES } from './SmsStandardsRules.const'

export const SMS_REVIEW_RULE_VALUES = [
  ...SMS_STANDARDS_RULE_VALUES,
  'send_frequency',
  'jurisdiction_disclaimer',
  'prohibited_content_context',
  'voice_and_voting_claims',
  'engagement_prompt',
  'send_window',
] as const
export const SmsReviewRuleSchema = z.enum(SMS_REVIEW_RULE_VALUES)
export type SmsReviewRule = z.infer<typeof SmsReviewRuleSchema>

export const SmsReviewVerdictSchema = z.enum(['pass', 'unsure', 'fail'])
export type SmsReviewVerdict = z.infer<typeof SmsReviewVerdictSchema>

export const SmsReviewFindingSchema = z.object({
  rule: SmsReviewRuleSchema,
  source: z.enum(['code', 'ai']),
  verdict: SmsReviewVerdictSchema,
  note: z.string().max(200).optional(),
})
export type SmsReviewFinding = z.infer<typeof SmsReviewFindingSchema>

export const SmsReviewResultSchema = z.object({
  verdict: SmsReviewVerdictSchema,
  findings: z.array(SmsReviewFindingSchema),
})
export type SmsReviewResult = z.infer<typeof SmsReviewResultSchema>

export const SmsReviewRequestSchema = z.object({
  script: z.string().max(P2P_SCRIPT_MAX_LENGTH),
  outreachId: z.number().int().positive().optional(),
})
export type SmsReviewRequest = z.infer<typeof SmsReviewRequestSchema>

export const AdminSmsQueueReviewSchema = SmsReviewResultSchema.extend({
  shadow: z.boolean(),
  createdAt: zCoerceDate(),
}).nullable()
export type AdminSmsQueueReview = z.infer<typeof AdminSmsQueueReviewSchema>

export const CandidateOutreachReviewSchema = z
  .object({
    verdict: z.enum(['unsure', 'fail']),
    findings: z.array(SmsReviewFindingSchema),
  })
  .nullable()
export type CandidateOutreachReview = z.infer<
  typeof CandidateOutreachReviewSchema
>

const VERDICT_RANK: Record<SmsReviewVerdict, number> = {
  pass: 0,
  unsure: 1,
  fail: 2,
}

export const worstVerdict = (
  findings: readonly SmsReviewFinding[],
): SmsReviewVerdict =>
  findings.reduce<SmsReviewVerdict>(
    (worst, finding) =>
      finding.rule !== 'engagement_prompt' &&
      VERDICT_RANK[finding.verdict] > VERDICT_RANK[worst]
        ? finding.verdict
        : worst,
    'pass',
  )

export const SMS_REVIEW_RULE_COPY: Record<
  SmsReviewRule,
  { candidate: string; staff: string }
> = {
  opt_out_line: {
    candidate: 'Add a line telling people to reply STOP to opt out.',
    staff: 'The message has no "Reply STOP" opt-out line.',
  },
  first_name_token: {
    candidate: 'Address each person by name with the first name token.',
    staff: 'The message is missing the {first_name} token.',
  },
  candidate_name: {
    candidate: 'Say who the message is from by including your name.',
    staff: 'The message does not name the candidate.',
  },
  paid_for_by: {
    candidate: 'Add a "Paid for by" line that names your committee.',
    staff:
      'The "Paid for by" disclaimer is missing or does not name the committee.',
  },
  length: {
    candidate: 'Shorten the message so it fits within the text length limit.',
    staff: 'The message is over the maximum script length.',
  },
  link_shortener: {
    candidate: 'Replace shortened links with your full web address.',
    staff: 'The message contains a link shortener, which carriers block.',
  },
  restricted_word: {
    candidate: 'Remove words that carriers commonly block.',
    staff: 'The message contains a carrier-restricted word.',
  },
  invalid_url: {
    candidate: 'Check that every link in your message is written correctly.',
    staff: 'The message contains a malformed or invalid URL.',
  },
  send_frequency: {
    candidate:
      'You have several texts scheduled close together to similar voters.',
    staff:
      'More than 2 texts to a matching audience fall within 7 days of this send.',
  },
  jurisdiction_disclaimer: {
    candidate: 'Your state may require a specific disclaimer in this message.',
    staff:
      'The message may be missing a disclaimer required in the campaign jurisdiction.',
  },
  prohibited_content_context: {
    candidate: 'Some wording in this message may be flagged by carriers.',
    staff:
      'The message may contain prohibited content such as SHAFT-category language.',
  },
  voice_and_voting_claims: {
    candidate: 'Some claims about voting or the voter may not be allowed.',
    staff:
      'The message may make a misleading claim about voting or speak as someone else.',
  },
  engagement_prompt: {
    candidate: 'A question can help voters reply to your message.',
    staff:
      'The message has no engagement prompt. Advisory only; never blocks approval.',
  },
  send_window: {
    candidate: 'The send window for this text has closed.',
    staff:
      'Approve refused because the send window is closed or the day has passed.',
  },
}
