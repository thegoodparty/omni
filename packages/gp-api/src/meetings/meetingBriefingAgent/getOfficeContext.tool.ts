import { z } from 'zod'
import { defineTool } from '@/agents/tools/tool'
import { PrioritiesService } from '@/priorities/services/priorities.service'
import { CommunityIssueReadService } from '@/communityIssues/services/communityIssueRead.service'

const getOfficeContextInput = z.object({
  list: z
    .enum(['priorities', 'top_community', 'trending'])
    .describe(
      "Which of the office's own lists to read: its durable priorities, or the top_community / trending community issue list.",
    ),
})

// The office's priorities and community issues, as the PMF Engine's
// GET_priorities / GET_community_issues MCP tools read them. Those tools ride
// an MCP round trip; here the run's own organization is the only office the
// read can reach, so the model never names an id.
export const getOfficeContext = defineTool({
  description:
    "Read one of the organization's own lists: its active priorities, or its top_community / trending community issues, each with the id, title and text needed to match an agenda item to it. Call once per list.",
  input: getOfficeContextInput,
  execute: async ({ list }, ctx) => {
    if (list === 'priorities') {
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
    }

    const read = ctx.get(CommunityIssueReadService)
    const office = await read.client.electedOffice.findFirst({
      where: { organizationSlug: ctx.organizationSlug },
      select: { id: true },
    })
    if (!office) return { items: [] }
    const { issues } = await read.listForOrg(
      ctx.organizationSlug,
      office.id,
      list,
    )
    return {
      items: issues.map((issue) => ({
        id: issue.id,
        title: issue.title,
        summary: issue.summary,
        category: issue.category,
      })),
    }
  },
})
