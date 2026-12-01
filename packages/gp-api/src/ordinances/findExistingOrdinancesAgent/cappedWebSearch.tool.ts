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

// What the shared `webSearch` returns, stated here because `AgentTool.execute`
// is typed `unknown`: a result list, or a failure value.
type WebSearchResult =
  | {
      ok: true
      query: string
      results: {
        title: string
        url: string
        description: string
        extraSnippets?: string[]
        age?: string
      }[]
    }
  | { ok: false; reason: string; status?: number }

// The refusal a run reads when the budget is gone: a value, not a throw, so the
// model can still write the honest lesser artifact it already holds evidence
// for (the instruction's own degrade rule).
export type OrdinanceSearchResult =
  | WebSearchResult
  | { ok: false; reason: 'search_limit'; limit: number }

// A ceiling on the in-process counters. Every completed or failed run releases
// its own entry; this only bounds the one run shape that releases neither (a
// superseded run, whose message rows are never read again).
const MAX_TRACKED_RUNS = 200

const SavedSearchCallSchema = z.object({
  type: z.literal('tool-call'),
  toolName: z.literal(SEARCH_TOOL_NAME),
})

// How many searches a run's saved messages already spent: the CALLS, not the
// messages holding them. The loop saves one assistant message per step carrying
// all of that step's tool calls, so a step that issued two searches in parallel
// is two spent searches in one row. Counting rows would let a resumed run make a
// third search.
export const savedSearches = (partsRows: unknown[]): number =>
  partsRows.reduce<number>(
    (total, parts) =>
      total +
      (Array.isArray(parts)
        ? parts.filter((part) => SavedSearchCallSchema.safeParse(part).success)
            .length
        : 0),
    0,
  )

type RunSpend = {
  // Searches a previous attempt saved, read once. Null until the read lands.
  saved: number | null
  // The read itself, so parallel first calls share ONE query and neither can
  // overwrite the other's charge.
  seeding: Promise<void> | null
  // Searches charged in this process since the read.
  charged: number
}

const freshSpend = (): RunSpend => ({ saved: null, seeding: null, charged: 0 })

// The run-total search budget.
//
// The count has two halves, because either alone is wrong. The run's saved rows
// carry every search a previous attempt spent, so a resume — on another task,
// or the same one after a deploy — neither resets the budget to zero nor
// exceeds it. The charged count carries the searches of the step in flight,
// which are not saved yet: a model that issues its two searches as parallel
// calls in one step would otherwise read a saved total of zero for both.
//
// Admission is the read-then-charge that runs synchronously once the seed
// resolves. Two parallel calls await the same seed promise and then resume one
// at a time, so the second sees the first's charge; nothing is written from a
// resumed continuation except to its own run's counter.
@Injectable()
export class OrdinanceSearchService {
  private readonly spendByRun = new Map<string, RunSpend>()

  constructor(private readonly prisma: PrismaService) {}

  private spendFor(runId: string): RunSpend {
    const existing = this.spendByRun.get(runId)
    if (existing) return existing
    if (this.spendByRun.size >= MAX_TRACKED_RUNS) {
      const oldest = this.spendByRun.keys().next()
      if (!oldest.done) this.spendByRun.delete(oldest.value)
    }
    const fresh = freshSpend()
    this.spendByRun.set(runId, fresh)
    return fresh
  }

  private async seed(runId: string, spend: RunSpend): Promise<void> {
    spend.seeding ??= this.savedSearchesFor(runId).then((saved) => {
      spend.saved = saved
    })
    await spend.seeding
  }

  private async savedSearchesFor(runId: string): Promise<number> {
    const rows = await this.prisma.agentMessage.findMany({
      where: { agentRunId: runId, role: AgentMessageRole.assistant },
      select: { parts: true },
    })
    return savedSearches(rows.map((row) => row.parts))
  }

  // Frees a finished run's counter. Safe for a run that searched nothing.
  release(runId: string): void {
    this.spendByRun.delete(runId)
  }

  // Charges one search to the run, then runs it. The refused call makes no
  // request, so a burnt budget costs nothing extra.
  async search(
    input: Parameters<typeof webSearch.execute>[0],
    ctx: ToolContext,
  ): Promise<OrdinanceSearchResult> {
    const spend = this.spendFor(ctx.runId)
    if (spend.saved === null) await this.seed(ctx.runId, spend)

    // Read and charge with no await between them, so a parallel call cannot
    // read the same headroom this one just spent.
    if ((spend.saved ?? 0) + spend.charged >= MAX_ORDINANCE_SEARCHES_PER_RUN) {
      return {
        ok: false,
        reason: 'search_limit',
        limit: MAX_ORDINANCE_SEARCHES_PER_RUN,
      }
    }
    spend.charged += 1
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    return webSearch.execute(input, ctx) as Promise<WebSearchResult>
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
