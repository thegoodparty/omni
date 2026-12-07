import { z } from 'zod'
import { TrendingIssuesOutputSchema } from '../trendingIssuesAgent/trendingIssues.schema'

// The L2 pair is a hint; only the server-stamped binding gates district reads.
// A null binding is reserved for web-only judge runs that never ingest.
export const TopCommunityIssuesInputSchema = z.object({
  organizationSlug: z.string().min(1),
  state: z.string().regex(/^[A-Z]{2}$/),
  office: z.string().min(1),
  districtDescriptor: z.string().min(1),
  districtBinding: z
    .object({
      districtId: z.string().min(1).nullable(),
      positionId: z.string().min(1).nullable(),
    })
    .nullable(),
  l2DistrictType: z.string().min(1).optional(),
  l2DistrictName: z.string().min(1).optional(),
  today: z.iso.date(),
})
export type TopCommunityIssuesInput = z.infer<
  typeof TopCommunityIssuesInputSchema
>

// The original output contract without organization_slug and
// generated_for_run_id, which gp-api adds (topCommunityIssuesArtifact). The
// issue shape is trending_issues' byte for byte; only the list differs.
export const TopCommunityIssuesOutputSchema = TrendingIssuesOutputSchema.extend(
  { list: z.literal('top_community') },
).refine(
  (value) =>
    value.data_quality !== 'insufficient_signal' ||
    !value.sources_used?.includes('internal_voter_data'),
  { message: 'Do not cite modeled data when reporting insufficient signal.' },
)
export type TopCommunityIssuesOutput = z.infer<
  typeof TopCommunityIssuesOutputSchema
>

export const topCommunityIssuesArtifact = (
  output: TopCommunityIssuesOutput,
  run: { runId: string; organizationSlug: string },
) => ({
  ...output,
  organization_slug: run.organizationSlug,
  generated_for_run_id: run.runId,
})
