import { z } from 'zod'

export const agenticComplianceKickoffSchema = z.object({
  campaignId: z.number().int(),
  tcrComplianceId: z.cuid(),
  clerkUserId: z.string().min(1),
})

export const agenticComplianceKickoffContinuationSchema =
  agenticComplianceKickoffSchema.extend({
    unownedKickoffAt: z.number().int().optional(),
  })

export type ComplianceKickoffPayload = z.infer<
  typeof agenticComplianceKickoffContinuationSchema
>
