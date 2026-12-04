import { z } from 'zod'

// The free read behind Know Your Opponent's free preview: the other
// candidacies filed for the campaign's seat, from the election database.
// Name, party and incumbency only. No contact details, ever: free campaigns
// see this, and it is public filing data, not research.
export const RaceFieldCandidateSchema = z.object({
  name: z.string().min(1),
  party: z.string().nullable(),
  isIncumbent: z.boolean().nullable(),
})
export type RaceFieldCandidate = z.infer<typeof RaceFieldCandidateSchema>

export const RaceFieldResponseSchema = z.object({
  candidates: z.array(RaceFieldCandidateSchema),
})
export type RaceFieldResponse = z.infer<typeof RaceFieldResponseSchema>
