import { z } from 'zod'
import { defineTool, type ToolContext } from '@/agents/tools/tool'
import { CommunityIssueReadService } from '../services/communityIssueRead.service'

const getCommunityIssuesInput = z.object({
  list: z.enum(['top_community', 'trending']),
})

const readIssues = async (
  list: z.infer<typeof getCommunityIssuesInput>['list'],
  ctx: ToolContext,
) => {
  const read = ctx.get(CommunityIssueReadService)
  const office = await read.client.electedOffice.findFirst({
    where: { organizationSlug: ctx.organizationSlug },
    select: { id: true },
  })
  if (!office) return { issues: [] }
  const { issues } = await read.listForOrg(
    ctx.organizationSlug,
    office.id,
    list,
  )
  return { issues }
}

// The run's own organization's live feed, as the PMF Engine's
// GET_community_issues MCP tool reads it (GET /v1/community-issues).
export const getCommunityIssues = defineTool({
  description:
    "List the organization's current community issues on one list, with each issue's id, title, category, priority, rank, whether the official prioritized it, and whether the official dismissed it.",
  input: getCommunityIssuesInput,
  execute: ({ list }, ctx) => readIssues(list, ctx),
})

// For agents that only raise issues (the meeting briefing). The issue agents
// keep the dismissed rows above, or a dismissed issue would come back as new.
export const getLiveCommunityIssues = defineTool({
  description:
    "List the organization's current community issues on one list, with each issue's id, title, category, priority, rank and whether the official prioritized it.",
  input: getCommunityIssuesInput,
  execute: async ({ list }, ctx) => {
    const { issues } = await readIssues(list, ctx)
    return { issues: issues.filter((issue) => !issue.dismissed) }
  },
})
