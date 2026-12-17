import { Injectable } from '@nestjs/common'
import { searchWeb, type WebSearchOutcome } from '@/agents/tools/webSearch'

@Injectable()
export class OrdinanceFlowSearchService {
  async search(
    query: string,
    count?: number,
    signal?: AbortSignal,
  ): Promise<WebSearchOutcome> {
    signal?.throwIfAborted()
    const result = await searchWeb(query, { count, signal })
    signal?.throwIfAborted()
    return result
  }
}
