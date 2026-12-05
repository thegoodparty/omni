import { z } from 'zod'
import { trackerArtifactSchema } from '../services/campaignTrackerTasks.service'

// The original input contract in gp-api's names, plus the run's owner. The
// contract declares `additionalProperties: false`, so the nullables are
// nullable rather than omitted: the dispatcher sends every field, and a
// campaign with no city sends null.
export const CampaignTrackerTasksInputSchema = z.object({
  organizationSlug: z.string().min(1),
  raceId: z.string().min(1),
  userFullName: z.string().min(1),
  mode: z.enum(['initial', 'weekly']),
  today: z.iso.date(),
  // Any string, as the original contract declares it: `details.electionDate`
  // is free-form (a fixture's `toISOString()` value, or an empty string), and
  // a date-shaped check here would refuse a campaign whose stored value is.
  electionDate: z.string().nullable(),
  state: z.string().nullable(),
  city: z.string().nullable(),
  campaignPlan: z.string().nullable(),
  campaignStory: z.string().nullable(),
})
export type CampaignTrackerTasksInput = z.infer<
  typeof CampaignTrackerTasksInputSchema
>

// The output shape, kept identical to the retired engine's artifacts so the
// ingest path and staff readers see one schema.
export const CampaignTrackerTasksOutputSchema = trackerArtifactSchema
