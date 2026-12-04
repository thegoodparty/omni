import { defineAgent } from '@/agents/defineAgent'
import { checkLink } from '@/agents/tools/checkLink'
import { fetchPage } from '@/agents/tools/fetchPage'
import { agentPeopleTools } from '@/agents/tools/peopleData'
import { renderPage } from '@/agents/tools/renderPage'
import type { ToolContext } from '@/agents/tools/tool'
import { webSearch } from '@/agents/tools/webSearch'
import { getCommunityIssues } from '@/communityIssues/trendingIssuesAgent/getCommunityIssues.tool'
import type { MeetingBriefingOutput as BriefingArtifact } from '@/generated/agent-job-contracts'
import {
  readCodePdf,
  releaseCodePdfCache,
} from '@/ordinances/findExistingOrdinancesAgent/readCodePdf.tool'
import { PeopleDataService } from '@/peopleDb/services/peopleData.service'
import { MeetingBriefingsService } from '../services/meetingBriefings.service'
import { getPriorities } from './getPriorities.tool'
import {
  MEETING_BRIEFING_PROMPT,
  NO_MODELED_SENTIMENT,
} from './meetingBriefing.prompt'
import {
  MeetingBriefingInputSchema,
  type MeetingBriefingOutput,
  MeetingBriefingOutputSchema,
  toMeetingBriefingArtifact,
} from './meetingBriefing.schema'
import { readAgenda, releaseAgendaCache } from './readAgenda.tool'

const resolveBriefingScope = async (ctx: ToolContext) => {
  // The persisted meeting input can veto a read, never grant a district.
  const input = MeetingBriefingInputSchema.safeParse(ctx.runInput)
  if (!input.success || input.data.organizationSlug !== ctx.organizationSlug)
    return null
  const scope = await ctx
    .get(PeopleDataService)
    .scope(ctx.organizationSlug, 'serve')
  return scope &&
    scope.state === input.data.state &&
    scope.districtType !== 'State' &&
    scope.districtType === input.data.l2DistrictType &&
    scope.districtName === input.data.l2DistrictName
    ? scope
    : null
}

const allowsAgendaOnlyBriefing = (output: MeetingBriefingOutput) => {
  // submitOutput has already validated the generated contract's JSON schema.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const artifact = output as BriefingArtifact
  if (
    artifact.briefing_status !== 'briefing_ready' &&
    artifact.briefing_status !== 'agenda_provided_by_user'
  ) {
    return false
  }
  const { agenda_availability, run_decisions } = artifact.run_metadata
  const disclosed = run_decisions?.some(
    ({ decision }) => decision === 'modeled_sentiment_omitted',
  )
  const agendaSources = new Set(
    artifact.sources
      .filter((source) => source.source_type === 'agenda_packet')
      .map(({ id }) => id),
  )
  return (
    (agenda_availability === 'full_packet' ||
      agenda_availability === 'html_agenda') &&
    artifact.items.some(({ research }) =>
      research.raw_context.some((context) =>
        agendaSources.has(context.source_id),
      ),
    ) &&
    artifact.executive_summary.lead_in.includes(NO_MODELED_SENTIMENT) &&
    disclosed === true &&
    artifact.items.every(
      ({ display, research }) =>
        display.constituent_sentiment == null &&
        research.full_treatment?.haystaq_detail == null,
    ) &&
    artifact.sources.every(
      (source) =>
        source.source_type !== 'haystaq' &&
        source.haystaq_column == null &&
        source.score_value == null &&
        source.district_voters_n == null,
    ) &&
    artifact.claims.every(
      (claim) =>
        claim.claim_type !== 'constituent_sentiment' &&
        claim.section !== 'constituent_sentiment' &&
        claim.required_source_type !== 'haystaq',
    )
  )
}

// Both PDF readers keep their parsed documents per run and bound the store by
// count, so a run that ends here hands its buffers back instead of leaving them
// in the task for the next one. The engine calls this on the last failed
// attempt and after a publish, which is every way a run can end.
const releaseDocuments = (runId: string) => {
  releaseCodePdfCache(runId)
  releaseAgendaCache(runId)
}

// Keep the manifest's data-required carve-out so a run that read no data can
// still submit a placeholder.
export const meetingBriefingAgent = defineAgent({
  input: MeetingBriefingInputSchema,
  output: MeetingBriefingOutputSchema,
  model: 'claude-sonnet-5-5',
  prompt: MEETING_BRIEFING_PROMPT,
  dataRequiredUnless: {
    field: 'briefing_status',
    values: ['awaiting_agenda', 'no_meeting_found', 'error'],
  },
  allowWithoutWarehouseData: allowsAgendaOnlyBriefing,
  tools: {
    getPriorities,
    getCommunityIssues,
    webSearch,
    fetchPage,
    checkLink,
    renderPage,
    readAgenda,
    readCodePdf,
    ...agentPeopleTools('serve', resolveBriefingScope),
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
