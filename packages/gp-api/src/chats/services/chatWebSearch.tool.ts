import { searchWeb, webSearch } from '@/agents/tools/webSearch'
import type { LlmStreamTool } from '@/llm/services/llm.service'

export const MAX_SEARCHES_PER_TURN = 5

// A turn calls this once, so the counter is scoped to the turn and cannot leak
// into the next one. Background agents have no such cap: their run's step
// budget is the bound.
export const buildChatWebSearchTool = (): LlmStreamTool<
  typeof webSearch.input
> => {
  let calls = 0
  return {
    description: webSearch.description,
    inputSchema: webSearch.input,
    execute: async ({ query, count }, options) => {
      const signal = options?.abortSignal
      signal?.throwIfAborted()
      if (calls >= MAX_SEARCHES_PER_TURN) {
        return { ok: false, reason: 'search_limit' }
      }
      calls += 1
      const result = await searchWeb(query, { count, signal })
      // A disconnected client ends the turn rather than reading as a search
      // that failed on Brave's side.
      signal?.throwIfAborted()
      return result
    },
  }
}
