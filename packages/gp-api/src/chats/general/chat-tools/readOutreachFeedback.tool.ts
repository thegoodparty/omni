import { z } from 'zod'
import { OutreachTypeSchema } from '@goodparty_org/contracts'
import type { LlmStreamTool } from '@/llm/services/llm.service'
import {
  OutreachFeedback,
  PooledTheme,
  PriorityFlowOutreachService,
} from '../priority-flow/services/priorityFlowOutreach.service'

const readOutreachFeedbackInput = z.object({
  outreachId: z
    .number()
    .int()
    .optional()
    .describe('One send, from read_past_outreach. Omit for every send.'),
  channel: OutreachTypeSchema.optional().describe(
    'Limit to one channel: doorKnocking for the doors, phoneBanking for ' +
      'calls, text for texts. Omit to read every channel.',
  ),
})

export const buildReadOutreachFeedbackTool = (deps: {
  outreach: PriorityFlowOutreachService
  priorityId: string | null
  organizationSlug: string
  // The office's zone, the one the prompt's date line is in.
  timeZone: string
}): LlmStreamTool<typeof readOutreachFeedbackInput> => ({
  description:
    'Read what came back from the office’s sends in people’s own words: ' +
    'each text reply (opt-outs left out), each door or call note with the ' +
    'issues and stances pulled from it, and the themes the latest summary ' +
    'found. This is where door knocking and phone banking results are; ' +
    'read_past_outreach counts text replies only. ' +
    (deps.priorityId === null
      ? 'Without an outreachId it reads the office’s most recent sends, ' +
        'every walk, list and text together. When the official asks about ' +
        'the doors or the calls, pass that channel. When they name a walk, ' +
        'call list or send, find its outreachId by name with ' +
        'read_past_outreach and read only that one. '
      : 'Without an outreachId it reads every send for this priority, and ' +
        'priorityThemes are the themes across all of them, texts, calls ' +
        'and doors together; lead with those. ') +
    'Call it before you say anything about what constituents said, and ' +
    'never ask the official how many replied or what people said: read it ' +
    'here. Quote people’s words when they make the point, and say how many ' +
    'people a theme covers. A door or call note that is not confirmed is a ' +
    'volunteer’s account the official has not reviewed yet.',
  inputSchema: readOutreachFeedbackInput,
  execute: async ({
    outreachId,
    channel,
  }): Promise<{
    priorityThemes: PooledTheme[]
    sends: OutreachFeedback[]
  }> => ({
    priorityThemes:
      deps.priorityId === null
        ? []
        : await deps.outreach.pooledThemes(
            deps.organizationSlug,
            deps.priorityId,
          ),
    sends: await deps.outreach.feedbackFor(
      deps.organizationSlug,
      { priorityId: deps.priorityId, outreachId, channel },
      deps.timeZone,
    ),
  }),
})

// A campaign has no priorities and no good-read hold, so its read is the
// campaign's door and call notes with their themes.
export const buildCampaignManagerReadOutreachFeedbackTool = (deps: {
  outreach: PriorityFlowOutreachService
  campaignId: number
  timeZone: string
}): LlmStreamTool<typeof readOutreachFeedbackInput> => ({
  description:
    'Read what voters told the campaign at the door or on a call: each ' +
    'note the canvasser or caller took, with the issues and stances pulled ' +
    'from it, and the themes the latest summary found. This is where door ' +
    'knocking and phone banking results are; read_past_outreach counts ' +
    "text replies only. Without an outreachId it reads the campaign's most " +
    'recent door knocking and phone banking, every walk and list together. ' +
    'When the candidate asks about the doors or the calls, pass that ' +
    'channel. When they name a walk or call list, find its outreachId by ' +
    'name with read_past_outreach and read only that one. Texts are not ' +
    'here: their replies come back as counts, never ' +
    'words. Call it before you say anything about what voters said, ' +
    'and never ask the candidate what voters said: read it here. Quote ' +
    'voters’ words when they make the point, and say how many voters a ' +
    'theme covers. A note that is not confirmed is a volunteer’s account ' +
    'the candidate has not reviewed yet.',
  inputSchema: readOutreachFeedbackInput,
  execute: async ({
    outreachId,
    channel,
  }): Promise<{ sends: OutreachFeedback[] }> => ({
    sends: await deps.outreach.feedbackForCampaign(
      deps.campaignId,
      deps.timeZone,
      outreachId,
      channel,
    ),
  }),
})
