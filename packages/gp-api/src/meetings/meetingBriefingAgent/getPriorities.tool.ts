import { z } from 'zod'
import { defineTool } from '@/agents/tools/tool'
import { PrioritiesService } from '@/priorities/services/priorities.service'

// Derive the office from the run's organization rather than the model.
export const getPriorities = defineTool({
  description:
    "Read the organization's active priorities: its non-archived list, each with the id, title and description needed to match an agenda item to it. Empty when the office has none.",
  input: z.object({}),
  execute: async (_input, ctx) => {
    const office = await ctx
      .get(PrioritiesService)
      .client.electedOffice.findFirst({
        where: { organizationSlug: ctx.organizationSlug },
        select: { id: true },
      })
    if (!office) return { items: [] }
    const priorities = await ctx.get(PrioritiesService).listActive(office.id)
    return {
      items: priorities.map((priority) => ({
        id: priority.id,
        title: priority.title,
        description: priority.description,
      })),
    }
  },
})
