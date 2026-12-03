import { defineAgent } from '@/agents/defineAgent'
import { agentPeopleTools } from '@/agents/tools/peopleData'
import { checkLink } from '@/agents/tools/checkLink'
import { fetchPage } from '@/agents/tools/fetchPage'
import { renderPage } from '@/agents/tools/renderPage'
import { webSearch } from '@/agents/tools/webSearch'
import { CommunityIssueService } from '../services/communityIssue.service'
import { getCommunityIssues } from '../trendingIssuesAgent/getCommunityIssues.tool'
import { TOP_COMMUNITY_ISSUES_PROMPT } from './topCommunityIssues.prompt'
import {
  topCommunityIssuesArtifact,
  TopCommunityIssuesInputSchema,
  TopCommunityIssuesOutputSchema,
} from './topCommunityIssues.schema'

// The top_community_issues experiment on gp-api's own agents. The manifest's
// model is "sonnet" with thinking off.
export const topCommunityIssuesAgent = defineAgent({
  historyVersion: 'scoped-people-data',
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
    getCommunityIssues,
    webSearch,
    fetchPage,
    checkLink,
    renderPage,
    ...agentPeopleTools('serve'),
  },
  onArtifact: (output, run, { get }) =>
    get(CommunityIssueService).ingestAgentArtifact(
      { runId: run.runId, organizationSlug: run.input.organizationSlug },
      topCommunityIssuesArtifact(output, {
        runId: run.runId,
        organizationSlug: run.input.organizationSlug,
      }),
    ),
})
