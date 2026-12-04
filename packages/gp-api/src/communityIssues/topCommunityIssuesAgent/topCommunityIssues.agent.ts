import { defineAgent } from '@/agents/defineAgent'
import { agentPeopleTools } from '@/agents/tools/peopleData'
import { checkLink } from '@/agents/tools/checkLink'
import { fetchPage } from '@/agents/tools/fetchPage'
import { renderPage } from '@/agents/tools/renderPage'
import { defineTool, type ToolContext } from '@/agents/tools/tool'
import { webSearch } from '@/agents/tools/webSearch'
import type { WorkerContext } from '@/jobs/jobs.registry'
import { PeopleDatasetService } from '@/peopleDb/services/peopleDataset.service'
import { CommunityIssueService } from '../services/communityIssue.service'
import { getCommunityIssues } from '../trendingIssuesAgent/getCommunityIssues.tool'
import { TOP_COMMUNITY_ISSUES_PROMPT } from './topCommunityIssues.prompt'
import {
  topCommunityIssuesArtifact,
  type TopCommunityIssuesInput,
  TopCommunityIssuesInputSchema,
  TopCommunityIssuesOutputSchema,
} from './topCommunityIssues.schema'

const resolveRunScope = (
  input: TopCommunityIssuesInput,
  { get }: WorkerContext,
) =>
  input.districtBinding
    ? get(PeopleDatasetService).resolveAgentScope(
        input.organizationSlug,
        'serve',
        { ...input.districtBinding, state: input.state },
      )
    : Promise.resolve(null)

const toolRunInput = (ctx: ToolContext) => {
  const input = TopCommunityIssuesInputSchema.parse(ctx.runInput)
  if (input.organizationSlug !== ctx.organizationSlug)
    throw new Error('The run organization does not match the tool scope')
  return input
}

// The top_community_issues experiment on gp-api's own agents. The manifest's
// model is "sonnet" with thinking off.
export const topCommunityIssuesAgent = defineAgent({
  input: TopCommunityIssuesInputSchema,
  output: TopCommunityIssuesOutputSchema,
  model: 'claude-sonnet-4-6',
  prompt: TOP_COMMUNITY_ISSUES_PROMPT,
  // The manifest's scope.data_required_unless, which the PMF Engine broker
  // enforces at publish: a run that read no data may not report findings
  // unless it declares it found insufficient signal.
  dataRequiredUnless: {
    field: 'data_quality',
    values: ['insufficient_signal'],
  },
  tools: {
    getCommunityIssues: defineTool({
      ...getCommunityIssues,
      execute: async (args, ctx) => {
        const input = toolRunInput(ctx)
        if (!input.districtBinding) return { issues: [] }
        await ctx
          .get(PeopleDatasetService)
          .assertAgentDistrict(input.organizationSlug, 'serve', {
            ...input.districtBinding,
            state: input.state,
          })
        return getCommunityIssues.execute(args, ctx)
      },
    }),
    webSearch,
    fetchPage,
    checkLink,
    renderPage,
    ...agentPeopleTools('serve', (ctx) =>
      resolveRunScope(toolRunInput(ctx), ctx),
    ),
  },
  validateRun: async (
    { districtBinding, organizationSlug, state },
    { get },
  ) => {
    if (!districtBinding) return
    await get(PeopleDatasetService).assertAgentDistrict(
      organizationSlug,
      'serve',
      { ...districtBinding, state },
    )
  },
  onArtifact: async (output, { runId, input }, { get }) => {
    const { districtBinding, organizationSlug, state } = input
    if (!districtBinding) return
    return get(CommunityIssueService).ingestAgentArtifact(
      {
        runId,
        organizationSlug,
        beforeWrite: async (tx) => {
          await tx.$queryRaw`
            SELECT 1 FROM organization
            WHERE slug = ${organizationSlug} FOR SHARE
          `
          await get(PeopleDatasetService).assertAgentDistrict(
            organizationSlug,
            'serve',
            { ...districtBinding, state },
            tx,
          )
        },
      },
      topCommunityIssuesArtifact(output, { runId, organizationSlug }),
    )
  },
})
