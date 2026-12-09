import { z } from 'zod'
import type { LlmStreamTool } from '@/llm/services/llm.service'
import {
  CardDraftRow,
  PriorityFlowOutreachService,
} from '../priority-flow/services/priorityFlowOutreach.service'

const readCardDraftsInput = z.object({})

const DESCRIPTION =
  'Read the texts saved from outreach cards that have not been sent yet, ' +
  'newest first: the name, the message as it stands now, the list, how ' +
  'many people it reached when last saved, the day they plan to send it ' +
  'and the day it was last saved. A card saves its text as it is edited, ' +
  'so this is the latest on a card, which can differ from the message you ' +
  'proposed. Call it before talking about a text card that has not gone ' +
  'out, and quote the saved message rather than the one you proposed.'

export const buildReadCardDraftsTool = (deps: {
  outreach: PriorityFlowOutreachService
  organizationSlug: string
  priorityId: string | null
  timeZone: string
}): LlmStreamTool<typeof readCardDraftsInput> => ({
  description: DESCRIPTION,
  inputSchema: readCardDraftsInput,
  execute: async (): Promise<{ drafts: CardDraftRow[] }> => ({
    drafts: await deps.outreach.cardDrafts(
      {
        organizationSlug: deps.organizationSlug,
        priorityId: deps.priorityId,
      },
      deps.timeZone,
    ),
  }),
})

export const buildCampaignManagerReadCardDraftsTool = (deps: {
  outreach: PriorityFlowOutreachService
  campaignId: number
  timeZone: string
}): LlmStreamTool<typeof readCardDraftsInput> => ({
  description: DESCRIPTION,
  inputSchema: readCardDraftsInput,
  execute: async (): Promise<{ drafts: CardDraftRow[] }> => ({
    drafts: await deps.outreach.cardDrafts(
      { campaignId: deps.campaignId },
      deps.timeZone,
    ),
  }),
})
