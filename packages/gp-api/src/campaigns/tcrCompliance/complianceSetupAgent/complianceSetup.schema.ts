import { z } from 'zod'

export const MAX_COMPLIANCE_RESUMES = 5

export const ComplianceSetupInputSchema = z.strictObject({
  organizationSlug: z.string().min(1),
  campaignId: z.number().int().positive(),
  tcrComplianceId: z.cuid(),
  candidateLastName: z.string().trim().min(1),
  electionDate: z.iso.date(),
  domainBudgetCapUsd: z.number().int().min(1).max(30).default(10),
  resumeAttempts: z
    .number()
    .int()
    .min(0)
    .max(MAX_COMPLIANCE_RESUMES)
    .default(0),
})

export type ComplianceSetupInput = z.infer<typeof ComplianceSetupInputSchema>

export const ComplianceSetupOutputSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('submitted'),
    peerlyIdentityId: z.string().min(1).nullable(),
  }),
  z.strictObject({
    outcome: z.literal('wait'),
    reason: z.enum(['dns_propagation', 'vercel_verification', 'transient']),
  }),
  z.strictObject({
    outcome: z.literal('blocked'),
    reason: z.enum([
      'unexpected_state',
      'budget_exceeded',
      'domain_purchase_rejected',
      'profile_incomplete',
      'website_verification_failed',
      'filing_review_hold',
      'peerly_rejection',
    ]),
  }),
])
