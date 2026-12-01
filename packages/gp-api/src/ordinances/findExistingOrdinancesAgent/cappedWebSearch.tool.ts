import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import { AgentMessageRole } from '@/generated/prisma'
import { webSearch } from '@/agents/tools/webSearch'
import type { AgentTool, ToolContext } from '@/agents/tools/tool'
import { PrismaService } from '@/prisma/prisma.service'

// The ordinance instruction's "HARD STOP, not a guideline": 2 searches a run,
// a run-total. gp-api's shared `webSearch` has no per-run budget, so this wraps
// it and refuses the third call rather than trusting the prompt to count.
export const MAX_ORDINANCE_SEARCHES_PER_RUN = 2

// The name the tool is mounted under. The budget is counted from the run's own
// saved tool calls, so it has to be the key the loop writes them under.
export const SEARCH_TOOL_NAME = 'webSearch'

// The refusal a run reads when the budget is gone: a value, not a throw, so the
// model can still write the honest lesser artifact it already holds evidence
// for (the instruction's own degrade rule).
export type OrdinanceSearchResult =
  | Awaited<ReturnType<typeof webSearch.execute>>
  | { ok: false; reason: 'search_limit'; limit: number }

// A ceiling on the in-process counters. Every completed or failed run releases
// its own entry; this only bounds the one run shape that releases neither (a
// superseded run, whose message rows are never read again).
const MAX_TRACKED_RUNS = 200

const SavedSearchCallSchema = z.object({
  type: z.literal('tool-call'),
  toolName: z.literal(SEARCH_TOOL_NAME),
})

// How many searches a run's saved messages already spent. The loop saves the
// assistant message holding the model's tool calls, so this counts a spent
// search whether or not its result came back.
export const savedSearches = (partsRows: unknown[]): number =>
  partsRows.filter((parts) => partsHasSearchCall(parts)).length

const partsHasSearchCall = (parts: unknown): boolean =>
  Array.isArray(parts) &&
  parts.some((part) => SavedSearchCallSchema.safeParse(part).success)

// The run-total search budget.
//
// The count has two halves, because either alone is wrong. The run's saved rows
// carry every search a previous attempt spent, so a resume — on another task,
// or the same one after a deploy — neither resets the budget to zero nor
// exceeds it. The in-process count carries the searches of the step in flight,
// which are not saved yet: a model that issues its two searches as parallel
// calls in one step would otherwise read a saved total of zero for both.
@Injectable()
export class OrdinanceSearchService {
  private readonly spentByRun = new Map<string, number>()

  constructor(private readonly prisma: PrismaService) {}

  // Seeds from the run's own history, then adds the searches this attempt has
  // made in steps not yet saved.
  private async spent(runId: string, unsaved: number): Promise<number> {
    if (!this.spentByRun.has(runId)) {
      const rows = await this.prisma.agentMessage.findMany({
        where: { agentRunId: runId, role: AgentMessageRole.assistant },
        select: { parts: true },
      })
      this.remember(runId, savedSearches(rows.map((row) => row.parts)))
    }
    return (this.spentByRun.get(runId) ?? 0) + unsaved
  }

  private remember(runId: string, value: number): void {
    if (
      !this.spentByRun.has(runId) &&
      this.spentByRun.size >= MAX_TRACKED_RUNS
    ) {
      const oldest = this.spentByRun.keys().next()
      if (!oldest.done) this.spentByRun.delete(oldest.value)
    }
    this.spentByRun.set(runId, value)
  }

  // Frees a finished run's counter. Safe for a run that searched nothing.
  release(runId: string): void {
    this.spentByRun.delete(runId)
  }

  // Charges one search to the run, then runs it. The refused call makes no
  // request, so a burnt budget costs nothing extra.
  async search(
    input: Parameters<typeof webSearch.execute>[0],
    ctx: ToolContext,
  ): Promise<OrdinanceSearchResult> {
    const used = await this.spent(ctx.runId, 0)
    if (used >= MAX_ORDINANCE_SEARCHES_PER_RUN) {
      return {
        ok: false,
        reason: 'search_limit',
        limit: MAX_ORDINANCE_SEARCHES_PER_RUN,
      }
    }
    // Charged before the request, so two parallel calls in one step cannot both
    // see the same count.
    this.spentByRun.set(ctx.runId, used + 1)
    return webSearch.execute(input, ctx)
  }
}

// The agent's `webSearch`: the same Brave implementation and the same result
// shape every other agent gets, with the ordinance run-total charged first. It
// keeps the name the model already knows, so the prompt's budget rule and the
// tool enforcing it are the same verb.
export const cappedWebSearch: AgentTool<typeof webSearch.input> = {
  description: `${webSearch.description} This agent gets ${MAX_ORDINANCE_SEARCHES_PER_RUN} searches a run, a hard cap: a further call is refused, so make each one count.`,
  input: webSearch.input,
  execute: (input, ctx) => ctx.get(OrdinanceSearchService).search(input, ctx),
}
