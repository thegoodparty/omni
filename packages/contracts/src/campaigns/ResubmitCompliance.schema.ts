import { z } from 'zod'

export const ResubmitComplianceOutputSchema = z.object({
  status: z.literal('queued'),
  runId: z.string().min(1),
})

export type ResubmitComplianceOutput = z.infer<
  typeof ResubmitComplianceOutputSchema
>
