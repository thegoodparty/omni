import { isAfter, parseISO, startOfDay } from 'date-fns'
import { defineAgent } from '@/agents/defineAgent'
import { fetchPage } from '@/agents/tools/fetchPage'
import { agentPeopleTools } from '@/agents/tools/peopleData'
import { renderPage } from '@/agents/tools/renderPage'
import { webSearch } from '@/agents/tools/webSearch'
import { RaceOpponentFindingKind } from '@/generated/prisma'
import {
  readCodePdf,
  releaseCodePdfCache,
} from '@/ordinances/findExistingOrdinancesAgent/readCodePdf.tool'
import { PeopleDataService } from '@/peopleDb/services/peopleData.service'
import { PrismaService } from '@/prisma/prisma.service'
import { isTestUser } from '@/users/util/users.util'
import { ACTIVE_OPPONENT_RESEARCH_STATUSES } from '../raceOpponent.constants'
import { RaceOpponentResearchPersistService } from '../services/raceOpponentResearchPersist.service'
import { OPPONENT_RESEARCH_PROMPT } from './opponentResearch.prompt'
import {
  OpponentResearchInputSchema,
  OpponentResearchOutputSchema,
} from './opponentResearch.schema'

const { query_people_data, describe_people_data } = agentPeopleTools(
  'win',
  async ({ runInput, organizationSlug, get }) => {
    const input = OpponentResearchInputSchema.safeParse(runInput)
    const date = input.success ? input.data.raceContext.electionDate : null
    if (
      !date ||
      !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date) ||
      !isAfter(parseISO(date), startOfDay(new Date()))
    )
      return null

    const org = await get(PrismaService).organization.findUnique({
      where: { slug: organizationSlug },
      select: { owner: { select: { email: true } }, testModeCreatedAt: true },
    })
    if (
      !org ||
      org.testModeCreatedAt ||
      isTestUser({ email: org.owner.email ?? '' })
    ) {
      return null
    }
    return get(PeopleDataService).scope(organizationSlug, 'win')
  },
)

export const opponentResearchAgent = defineAgent({
  allowDeadLetterRedrive: false,
  input: OpponentResearchInputSchema,
  output: OpponentResearchOutputSchema,
  model: 'bedrock.anthropic.claude-sonnet-4-6',
  prompt: OPPONENT_RESEARCH_PROMPT,
  tools: {
    webSearch,
    fetchPage,
    renderPage,
    readCodePdf,
    query_people_data,
    describe_people_data,
  },
  onArtifact: async (output, { runId, input }, { get }) => {
    try {
      await get(RaceOpponentResearchPersistService).ingestOpponentAgentArtifact(
        { runId, organizationSlug: input.organizationSlug },
        output,
      )
    } finally {
      releaseCodePdfCache(runId)
    }
  },
  onSuperseded: async (runId, replacementId, tx) => {
    releaseCodePdfCache(runId)
    await tx.raceOpponentResearch.updateMany({
      where: {
        runId,
        kind: RaceOpponentFindingKind.opponent,
        status: { in: ACTIVE_OPPONENT_RESEARCH_STATUSES },
      },
      data: { runId: replacementId },
    })
  },
  onFailure: async ({ runId }, { get }) => {
    releaseCodePdfCache(runId)
    await get(RaceOpponentResearchPersistService).onOpponentAgentFailure({
      runId,
    })
  },
})
