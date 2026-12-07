import { z } from 'zod'
import { defineTool } from '@/agents/tools/tool'
import { CampaignTrackerTaskResponseSchema } from '../schemas/trackerTaskResponse.schema'
import { CampaignTrackerTasksService } from '../services/campaignTrackerTasks.service'

const listCampaignTrackerTasksInput = z.object({})

// Derive the campaign from the run’s organization, not model input. The
// route’s response schema keeps bookkeeping such as sourceRunId internal.
export const listCampaignTrackerTasks = defineTool({
  description:
    "List the candidate's current campaign tracker tasks, each with its " +
    'title, phase, channel, due date, and whether it is completed. Use this ' +
    'in weekly mode to see what was generated before and which tasks the ' +
    'candidate already finished, so you can carry forward ' +
    'incomplete-but-important work and avoid repeating completed tasks.',
  input: listCampaignTrackerTasksInput,
  execute: async (_input, ctx) => {
    const tracker = ctx.get(CampaignTrackerTasksService)
    const campaign = await tracker.client.campaign.findUnique({
      where: { organizationSlug: ctx.organizationSlug },
    })
    if (!campaign) return []
    return z
      .array(CampaignTrackerTaskResponseSchema)
      .parse(await tracker.readTrackerTasks(campaign))
  },
})
