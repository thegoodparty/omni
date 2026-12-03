import { z } from 'zod'
import { TrendingIssuesOutputSchema } from '../trendingIssuesAgent/trendingIssues.schema'

// The L2 pair is accepted for saved inputs; the tools only use server scope.
export const TopCommunityIssuesInputSchema = z.object({
  organizationSlug: z.string().min(1),
  state: z.string().regex(/^[A-Z]{2}$/),
  office: z.string().min(1),
  districtDescriptor: z.string().min(1),
  l2DistrictType: z.string().min(1).optional(),
  l2DistrictName: z.string().min(1).optional(),
  today: z.iso.date(),
})
export type TopCommunityIssuesInput = z.infer<
  typeof TopCommunityIssuesInputSchema
>

// The manifest's output_schema without organization_slug and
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
