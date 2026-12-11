import { toModelMessages } from '@/agents/agentMessages'
import { recordedToolResults } from '@/agents/aiSdkLoop'
import { defineAgent, type RecordedToolResults } from '@/agents/defineAgent'
import { checkLink } from '@/agents/tools/checkLink'
import { fetchPage } from '@/agents/tools/fetchPage'
import { agentPeopleTools } from '@/agents/tools/peopleData'
import { renderPage } from '@/agents/tools/renderPage'
import type { ToolContext } from '@/agents/tools/tool'
import { webSearch } from '@/agents/tools/webSearch'
import { getLiveCommunityIssues } from '@/communityIssues/trendingIssuesAgent/getCommunityIssues.tool'
import type { MeetingBriefingOutput as BriefingArtifact } from '@/generated/agent-job-contracts'
import { AgentMessageRole } from '@/generated/prisma'
import type { WorkerContext } from '@/jobs/jobs.registry'
import {
  readCodePdf,
  releaseCodePdfCache,
} from '@/ordinances/findExistingOrdinancesAgent/readCodePdf.tool'
import { PeopleDataService } from '@/peopleDb/services/peopleData.service'
import { PrismaService } from '@/prisma/prisma.service'
import { MeetingBriefingsService } from '../services/meetingBriefings.service'
import { getPriorities } from './getPriorities.tool'
import { briefingEvidence } from './meetingBriefingEvidence'
import { MEETING_BRIEFING_PROMPT } from './meetingBriefing.prompt'
import {
  type MeetingBriefingInput,
  MeetingBriefingInputSchema,
  type MeetingBriefingOutput,
  MeetingBriefingOutputSchema,
  toMeetingBriefingArtifact,
} from './meetingBriefing.schema'
import { readAgenda, releaseAgendaCache } from './readAgenda.tool'

const hasLocalDistrict = (input: MeetingBriefingInput) =>
  Boolean(
    input.l2DistrictType &&
    input.l2DistrictName &&
    input.l2DistrictType !== 'State',
  )

const authorizedBriefingScope = async (
  input: MeetingBriefingInput,
  { get }: WorkerContext,
) => {
  if (!hasLocalDistrict(input)) return null
  const scope = await get(PeopleDataService).scope(
    input.organizationSlug,
    'serve',
  )
  if (
    scope?.state !== input.state ||
    scope.districtType !== input.l2DistrictType ||
    scope.districtName !== input.l2DistrictName
  ) {
    throw new Error('The briefing district is no longer authorized')
  }
  return scope
}

const resolveBriefingScope = async (ctx: ToolContext) => {
  // The persisted meeting input can veto a read, never grant a district.
  const input = MeetingBriefingInputSchema.safeParse(ctx.runInput)
  return input.success && input.data.organizationSlug === ctx.organizationSlug
    ? authorizedBriefingScope(input.data, ctx)
    : null
}

const evidenceFor = (
  output: MeetingBriefingOutput,
  results: RecordedToolResults,
) => {
  // The agent output has already passed the generated contract's JSON schema.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const artifact = output as BriefingArtifact
  return artifact.briefing_status === 'briefing_ready' ||
    artifact.briefing_status === 'agenda_provided_by_user'
    ? briefingEvidence(artifact, results)
    : 'placeholder'
}

const validateOutputEvidence = (
  output: MeetingBriefingOutput,
  results: RecordedToolResults,
) => {
  const evidence = evidenceFor(output, results)
  if (evidence === 'unverified_agenda') {
    return (
      'Agenda-only briefings need a recorded agenda read linked to a ' +
      'verbatim source excerpt and the modeled-sentiment omission disclosure.'
    )
  }
  if (evidence === 'unverified_modeled') {
    return (
      'Modeled sentiment must match a recorded district signal and cite its ' +
      'matching topic, mean and coverage; otherwise omit it.'
    )
  }
  return undefined
}

// Both PDF readers keep their parsed documents per run and bound the store by
// count, so a run that ends here hands its buffers back instead of leaving them
// in the task for the next one. The engine calls this on the last failed
// attempt and after a publish, which is every way a run can end.
const releaseDocuments = (runId: string) => {
  releaseCodePdfCache(runId)
  releaseAgendaCache(runId)
}

// Keep the legacy data-required carve-out so a run that read no data can
// still submit a placeholder.
export const meetingBriefingAgent = defineAgent({
  allowDeadLetterRedrive: true,
  input: MeetingBriefingInputSchema,
  output: MeetingBriefingOutputSchema,
  model: 'bedrock.anthropic.claude-sonnet-5-5',
  prompt: MEETING_BRIEFING_PROMPT,
  dataRequiredUnless: {
    field: 'briefing_status',
    values: ['awaiting_agenda', 'no_meeting_found', 'error'],
  },
  validateRun: async (input, context) => {
    await authorizedBriefingScope(input, context)
  },
  allowWithoutWarehouseData: (output, results) =>
    evidenceFor(output, results) === 'agenda_only',
  validateOutputEvidence,
  tools: {
    getPriorities,
    getCommunityIssues: getLiveCommunityIssues,
    webSearch,
    fetchPage,
    checkLink,
    renderPage,
    readAgenda,
    readCodePdf,
    ...agentPeopleTools('serve', resolveBriefingScope),
  },
  onArtifact: async (output, run, context) => {
    const { get } = context
    try {
      const artifact = toMeetingBriefingArtifact(output)
      if (
        artifact.briefing_status === 'briefing_ready' ||
        artifact.briefing_status === 'agenda_provided_by_user'
      ) {
        const rows = await get(PrismaService).agentMessage.findMany({
          where: { agentRunId: run.runId, role: AgentMessageRole.tool },
          orderBy: { index: 'asc' },
          select: { role: true, parts: true },
        })
        const problem = validateOutputEvidence(
          output,
          recordedToolResults(toModelMessages(rows)),
        )
        if (problem) throw new Error(problem)
      }
      await get(MeetingBriefingsService).onBriefingArtifact(
        {
          runId: run.runId,
          organizationSlug: run.input.organizationSlug,
          ...(hasLocalDistrict(run.input) && {
            assertDistrict: async () => {
              await authorizedBriefingScope(run.input, context)
            },
          }),
        },
        artifact,
      )
    } finally {
      releaseDocuments(run.runId)
    }
  },
  onFailure: (run) => {
    releaseDocuments(run.runId)
    return Promise.resolve()
  },
})
