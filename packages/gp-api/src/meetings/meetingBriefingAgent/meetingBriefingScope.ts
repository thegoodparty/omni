import type { DatabricksScope } from '@/agents/tools/queryDatabricks'
import type { ToolContext } from '@/agents/tools/tool'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { peopleTable as peopleTableFor } from '@/peopleDb/databricks/databricksVoterSql.util'
import { PeopleDatasetService } from '@/peopleDb/services/peopleDataset.service'
import { PrismaService } from '@/prisma/prisma.service'
import { MeetingBriefingInputSchema } from './meetingBriefing.schema'

// The run's warehouse scope and table, in their own module so the tools that
// need them do not import the agent that registers them — that was a cycle
// (agent → tool → agent), which SWC resolves to `undefined` at capture time.
//
// The run's own input, read by run id, never anything the model sends. The
// dispatcher built it from the org's serve context, so it is the office's own
// state and L2 district.
const runScope = async (ctx: ToolContext): Promise<DatabricksScope | null> => {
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
    l2DistrictType &&
    l2DistrictName &&
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(l2DistrictType)
      ? { column: l2DistrictType, value: l2DistrictName }
      : null
  return { state, district }
}

// A half L2 pair, or no state, refuses every query.
export const meetingBriefingDatabricksScope = runScope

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
