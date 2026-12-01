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
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { peopleTable as peopleTableFor } from '@/peopleDb/databricks/databricksVoterSql.util'
import { PeopleDatasetService } from '@/peopleDb/services/peopleDataset.service'
import { PrismaService } from '@/prisma/prisma.service'
import { MeetingBriefingsService } from '../services/meetingBriefings.service'
import { getOfficeContext } from './getOfficeContext.tool'
import { MEETING_BRIEFING_PROMPT } from './meetingBriefing.prompt'
import { readAgenda } from './readAgenda.tool'
import {
  MeetingBriefingInputSchema,
  MeetingBriefingOutputSchema,
  toMeetingBriefingArtifact,
} from './meetingBriefing.schema'

const L2_COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// Use the org's mart view: gp-api's SELECT grant does not cover raw dbt models.
export const meetingBriefingDatabricksTables = async (
  ctx: ToolContext,
): Promise<string[]> => {
  const organization = await ctx
    .get(OrganizationsService)
    .client.organization.findUnique({ where: { slug: ctx.organizationSlug } })
  if (!organization) return []
  const dataset = await ctx.get(PeopleDatasetService).resolve(organization)
  return [peopleTableFor(dataset)]
}

// The run's own input, read by run id, never anything the model sends. The
// dispatcher built it from the org's serve context, so it is the office's own
// state and L2 district; a run with no valid input refuses every query.
const runInput = async (
  ctx: ToolContext,
): Promise<{
  state: string
  district: { column: string; value: string } | null
} | null> => {
  const run = await ctx.get(PrismaService).agentRun.findUnique({
    where: { id: ctx.runId },
    select: { input: true, organizationSlug: true },
  })
  if (!run || run.organizationSlug !== ctx.organizationSlug) return null
  const input = MeetingBriefingInputSchema.safeParse(run.input)
  if (!input.success) return null
  const { state, l2DistrictType, l2DistrictName } = input.data
  if (Boolean(l2DistrictType) !== Boolean(l2DistrictName)) return null
  const district =
    l2DistrictType && l2DistrictName && L2_COLUMN_NAME.test(l2DistrictType)
      ? { column: l2DistrictType, value: l2DistrictName }
      : null
  return { state, district }
}

// A half L2 pair, or no state, refuses every query: a briefing's sentiment is
// either its own district's or its state's, and never a guess between them.
export const meetingBriefingDatabricksScope = async (
  ctx: ToolContext,
): Promise<DatabricksScope | null> => {
  const input = await runInput(ctx)
  if (!input) return null
  return { state: input.state, district: input.district }
}

// The meeting_briefing experiment on gp-api's own agents. The manifest's model
// is "sonnet" with thinking off, and its scope.data_required_unless carve-out
// is declared below: a run that reads no data may still submit a placeholder.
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
    getOfficeContext,
    webSearch,
    fetchPage,
    checkLink,
    renderPage,
    readAgenda,
    queryDatabricks: databricksTool({
      tables: meetingBriefingDatabricksTables,
      maxRows: 50_000,
      // The only dimension the sentiment pipeline slices by is the activity
      // flag; the state and the office's own L2 district column come from the
      // run's scope, so they need no entry here.
      dimensions: ['Active'],
      minCellSize: 100,
      scope: meetingBriefingDatabricksScope,
    }),
  },
  onArtifact: (output, run, { get }) =>
    get(MeetingBriefingsService).onBriefingArtifact(
      { runId: run.runId, organizationSlug: run.input.organizationSlug },
      toMeetingBriefingArtifact(output),
    ),
  // A shape change supersedes a run and starts a successor from the same input,
  // submission id included. The document binding still names the superseded
  // run, so without this the successor reads no packet, publishes nothing, and
  // leaves the official on "Finishing up" for a slot that will never settle.
  //
  // The transfer is exact on purpose: only rows naming the superseded run move,
  // so a concurrent finalize that has already rewritten the slot to its own
  // submission is never taken over. It runs inside the transaction that creates
  // the successor.
  onSuperseded: async ({ runId, successorRunId }, tx) => {
    await tx.userAgendaUpload.updateMany({
      where: { agentRunId: runId },
      data: { agentRunId: successorRunId },
    })
  },
})
