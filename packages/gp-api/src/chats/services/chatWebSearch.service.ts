import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import axios from 'axios'
import { z } from 'zod'

export const MAX_SEARCH_RESULTS = 8
const SEARCH_TIMEOUT_MS = 10_000
export const MAX_DESCRIPTION_CHARS = 600
const BRAVE_SEARCH_URL = 'https://api.search.brave.com/res/v1/web/search'

export type ChatWebSearchHttpResult =
  | { kind: 'ok'; status: number; body: string }
  | { kind: 'error'; reason: 'timeout' | 'network' }

export interface ChatWebSearchHttp {
  get(
    url: string,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<ChatWebSearchHttpResult>
}

export const CHAT_WEB_SEARCH_HTTP = 'CHAT_WEB_SEARCH_HTTP'

export interface ChatWebSearchHit {
  title: string
  url: string
  description: string
  extraSnippets?: string[]
  age?: string
}

export type ChatWebSearchResult =
  | { ok: true; query: string; results: ChatWebSearchHit[] }
  | {
      ok: false
      reason: 'not_configured' | 'timeout' | 'http_error' | 'search_failed'
      status?: number
    }

const defaultChatWebSearchHttp: ChatWebSearchHttp = {
  get: async (url, headers, signal) => {
    try {
      const res = await axios.get<string>(url, {
        timeout: SEARCH_TIMEOUT_MS,
        responseType: 'text',
        transformResponse: [(data: string) => data],
        validateStatus: () => true,
        maxContentLength: 5 * 1024 * 1024,
        maxBodyLength: 5 * 1024 * 1024,
        headers,
        signal,
        maxRedirects: 0,
      })
      return {
        kind: 'ok',
        status: res.status,
        body: typeof res.data === 'string' ? res.data : '',
      }
    } catch (err) {
      if (axios.isAxiosError(err) && err.code === 'ECONNABORTED') {
        return { kind: 'error', reason: 'timeout' }
      }
      return { kind: 'error', reason: 'network' }
    }
  },
}

const BraveResponseSchema = z.object({
  web: z
    .object({
      results: z
        .array(
          z.object({
            title: z.string().optional(),
            url: z.string().optional(),
            description: z.string().optional(),
            extra_snippets: z.array(z.string()).optional(),
            page_age: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
})

const braveHttpErrorMsg = (status: number): string =>
  status === 401 || status === 403
    ? 'Brave search auth failed — check BRAVE_API_KEY'
    : status === 429
      ? 'Brave search rate-limited/quota exhausted'
      : 'Brave search returned non-2xx'

// Expected failures are tool results, not stream failures.
@Injectable()
export class ChatWebSearchService {
  private readonly logger = new Logger(ChatWebSearchService.name)

  constructor(
    @Optional()
    @Inject(CHAT_WEB_SEARCH_HTTP)
    private readonly http: ChatWebSearchHttp = defaultChatWebSearchHttp,
    @Optional()
    private readonly apiKey?: string,
  ) {}

  async search(
    query: string,
    count: number = MAX_SEARCH_RESULTS,
    signal?: AbortSignal,
  ): Promise<ChatWebSearchResult> {
    signal?.throwIfAborted()
    const key = this.apiKey ?? process.env.BRAVE_API_KEY
    if (!key) return { ok: false, reason: 'not_configured' }

    const params = new URLSearchParams({
      q: query,
      count: String(Math.min(count, MAX_SEARCH_RESULTS)),
      extra_snippets: 'true',
    })

    let res: ChatWebSearchHttpResult
    try {
      res = await this.http.get(
        `${BRAVE_SEARCH_URL}?${params.toString()}`,
        { Accept: 'application/json', 'X-Subscription-Token': key },
        signal,
      )
    } catch {
      signal?.throwIfAborted()
      return { ok: false, reason: 'search_failed' }
    }
    signal?.throwIfAborted()
    if (res.kind === 'error') {
      this.logger.warn({ reason: res.reason }, 'Brave search transport failure')
      return {
        ok: false,
        reason: res.reason === 'timeout' ? 'timeout' : 'search_failed',
      }
    }
    if (res.status < 200 || res.status >= 300) {
      this.logger.warn({ status: res.status }, braveHttpErrorMsg(res.status))
      return { ok: false, reason: 'http_error', status: res.status }
    }

    let parsed: z.infer<typeof BraveResponseSchema>
    try {
      const result = BraveResponseSchema.safeParse(JSON.parse(res.body))
      if (!result.success) {
        this.logger.warn('Brave search response failed schema parse')
        return { ok: false, reason: 'search_failed' }
      }
      parsed = result.data
    } catch {
      this.logger.warn('Brave search returned unparseable body')
      return { ok: false, reason: 'search_failed' }
    }

    const results = (parsed.web?.results ?? [])
      .flatMap((r) => {
        if (!r.title || !r.url) return []
        const url = URL.parse(r.url)
        if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
          return []
        }
        return [
          {
            title: r.title,
            url: r.url,
            description: (r.description ?? '').slice(0, MAX_DESCRIPTION_CHARS),
            ...(r.extra_snippets?.length && {
              extraSnippets: r.extra_snippets,
            }),
            ...(r.page_age && { age: r.page_age }),
          },
        ]
      })
      .slice(0, Math.min(count, MAX_SEARCH_RESULTS))
    return { ok: true, query, results }
  }
}
