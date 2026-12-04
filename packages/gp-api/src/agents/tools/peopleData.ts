import {
  DISTRICT_SIGNALS_DESCRIPTION,
  PEOPLE_DATA_DESCRIPTION,
  PEOPLE_METADATA_DESCRIPTION,
  peopleMetadataInput,
  peopleQueryInput,
} from '@/llm/tools/peopleData.tools'
import type { PeopleDataScope } from '@/peopleDb/query/peopleDataQuery'
import { PeopleDataService } from '@/peopleDb/services/peopleData.service'
import { defineTool, type ToolContext } from './tool'

export const agentPeopleTools = (
  mode: PeopleDataScope['mode'],
  resolveScope = (ctx: ToolContext) =>
    ctx.get(PeopleDataService).scope(ctx.organizationSlug, mode),
) => ({
  query_people_data: defineTool({
    description: PEOPLE_DATA_DESCRIPTION,
    input: peopleQueryInput,
    execute: async ({ sql }, ctx) => {
      const people = ctx.get(PeopleDataService)
      return people.query(await resolveScope(ctx), sql, ctx.signal)
    },
  }),
  describe_people_data: defineTool({
    description: PEOPLE_METADATA_DESCRIPTION,
    input: peopleMetadataInput,
    execute: async (_, ctx) => {
      const people = ctx.get(PeopleDataService)
      return people.describe(await resolveScope(ctx), ctx.signal)
    },
  }),
  get_district_issue_signals: defineTool({
    description: DISTRICT_SIGNALS_DESCRIPTION,
    input: peopleMetadataInput,
    readsWarehouse: true,
    execute: async (_, ctx) => {
      const people = ctx.get(PeopleDataService)
      const result = await people.issueSignals(
        await resolveScope(ctx),
        ctx.signal,
      )
      return mode === 'win' &&
        result.ok &&
        result.topics.every(({ atLeast50 }) => atLeast50 === null)
        ? { ok: false, reason: 'no_coverage' }
        : result
    },
  }),
})
