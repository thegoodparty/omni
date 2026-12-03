import { defineAgent } from '@/agents/defineAgent'
import { checkLink } from '@/agents/tools/checkLink'
import { fetchPage } from '@/agents/tools/fetchPage'
import {
  databricksTool,
  type DatabricksScope,
} from '@/agents/tools/queryDatabricks'
import { renderPage } from '@/agents/tools/renderPage'
import type { ToolContext } from '@/agents/tools/tool'
import { webSearch } from '@/agents/tools/webSearch'
import { getCommunityIssues } from '@/communityIssues/trendingIssuesAgent/getCommunityIssues.tool'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import {
  readCodePdf,
  releaseCodePdfCache,
} from '@/ordinances/findExistingOrdinancesAgent/readCodePdf.tool'
import { peopleTable } from '@/peopleDb/databricks/databricksVoterSql.util'
import { PeopleDatasetService } from '@/peopleDb/services/peopleDataset.service'
import { PrismaService } from '@/prisma/prisma.service'
import { MeetingBriefingsService } from '../services/meetingBriefings.service'
import { getPriorities } from './getPriorities.tool'
import { MEETING_BRIEFING_PROMPT } from './meetingBriefing.prompt'
import {
  MeetingBriefingInputSchema,
  MeetingBriefingOutputSchema,
  toMeetingBriefingArtifact,
} from './meetingBriefing.schema'
import { readAgenda, releaseAgendaCache } from './readAgenda.tool'

const L2_COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// The run's own input, read by run id, never anything the model sends. The
// dispatcher built it from the office's own serve context, so it is that
// office's state and L2 district; a run with no valid input refuses every
// query rather than running one unscoped.
const runScope = async (ctx: ToolContext): Promise<DatabricksScope | null> => {
  const run = await ctx.get(PrismaService).agentRun.findUnique({
    where: { id: ctx.runId },
    select: { input: true, organizationSlug: true },
  })
  if (!run || run.organizationSlug !== ctx.organizationSlug) return null
  const input = MeetingBriefingInputSchema.safeParse(run.input)
  if (!input.success) return null
  const { state, l2DistrictType, l2DistrictName } = input.data
  // Half an L2 pair is not a narrower scope, it is an unresolved one.
  if (Boolean(l2DistrictType) !== Boolean(l2DistrictName)) return null
  const district =
    l2DistrictType && l2DistrictName && L2_COLUMN_NAME.test(l2DistrictType)
      ? { column: l2DistrictType, value: l2DistrictName }
      : null
  return { state, district }
}

export const meetingBriefingDatabricksScope = runScope

// The one people mart this run may read: whichever PeopleDatasetService picks
// for the run's org, the same choice every other people read in the product
// makes. Resolved at query time rather than carried in the run's input, as
// `topCommunityIssuesDatabricksTables` does, so no caller starts a run against
// a table its org does not read. An org that no longer resolves refuses every
// query.
export const meetingBriefingDatabricksTables = async (
  ctx: ToolContext,
): Promise<string[]> => {
  const organization = await ctx
    .get(OrganizationsService)
    .client.organization.findUnique({ where: { slug: ctx.organizationSlug } })
  if (!organization) return []
  const dataset = await ctx.get(PeopleDatasetService).resolve(organization)
  return [peopleTable(dataset)]
}

// Both PDF readers keep their parsed documents per run and bound the store by
// count, so a run that ends here hands its buffers back instead of leaving them
// in the task for the next one. The engine calls this on the last failed
// attempt and after a publish, which is every way a run can end.
const releaseDocuments = (runId: string) => {
  releaseCodePdfCache(runId)
  releaseAgendaCache(runId)
}

// The meeting_briefing experiment on gp-api's own agents. The manifest's model
// is "sonnet" with thinking off, and its scope.data_required_unless carve-out
// is declared below: a run that read no data may still submit a placeholder.
export const meetingBriefingAgent = defineAgent({
  input: MeetingBriefingInputSchema,
  output: MeetingBriefingOutputSchema,
  model: 'claude-sonnet-4-6',
  prompt: MEETING_BRIEFING_PROMPT,
  dataRequiredUnless: {
    field: 'briefing_status',
    values: ['awaiting_agenda', 'no_meeting_found', 'error'],
  },
  tools: {
    getPriorities,
    getCommunityIssues,
    webSearch,
    fetchPage,
    checkLink,
    renderPage,
    readAgenda,
    readCodePdf,
    queryDatabricks: databricksTool({
      tables: meetingBriefingDatabricksTables,
      maxRows: 50_000,
      // The one dimension the sentiment query slices by is the activity flag;
      // the state and the office's own L2 district column come from the run's
      // scope, so they need no entry here.
      dimensions: ['Active'],
      minCellSize: 100,
      scope: meetingBriefingDatabricksScope,
    }),
  },
  onArtifact: (output, run, { get }) =>
    get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.runId, organizationSlug: run.input.organizationSlug },
        toMeetingBriefingArtifact(output),
      )
      .finally(() => releaseDocuments(run.runId)),
  onFailure: (run) => {
    releaseDocuments(run.runId)
    return Promise.resolve()
  },
})
