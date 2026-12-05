import { z } from 'zod'

// The id of the compliance record the resubmit queued an agent run for. The run
// itself starts on the kickoff job, so there is no run id to return yet.
export const ResubmitComplianceOutputSchema = z.object({
  tcrComplianceId: z.string(),
})

export type ResubmitComplianceOutput = z.infer<
  typeof ResubmitComplianceOutputSchema
>
