import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_DESCRIPTION_CHARS,
  MAX_SEARCH_RESULTS,
  webSearch,
} from './webSearch'

const ctx = {
  runId: 'run-1',
  stepKey: '0:webSearch:0',
  organizationSlug: 'eo-test',
  signal: new AbortController().signal,
  get: () => {
    throw new Error('unused')
  },
}

const braveReply = (body: unknown, init: ResponseInit = { status: 200 }) =>
  new Response(JSON.stringify(body), init)

const braveBody = (
  results: {
    title?: string
    url?: string
    description?: string
    extra_snippets?: string[]
    page_age?: string
  }[],
): unknown => ({ web: { results } })

describe('webSearch', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('returns Brave\u2019s ranked results for the query', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push(url)
        expect(init.headers).toMatchObject({
          'X-Subscription-Token': 'test-brave-key',
        })
        return braveReply(
          braveBody([
            {
              title: 'City code',
              url: 'https://example.gov/code',
              description: 'The code.',
              extra_snippets: ['Chapter 12'],
              page_age: '2026-01-01',
            },
            { title: 'No url', description: 'dropped' },
          ]),
        )
      }),
    )

    await expect(
      webSearch.execute({ query: 'city code' }, ctx),
    ).resolves.toEqual({
      ok: true,
      query: 'city code',
      results: [
        {
          title: 'City code',
          url: 'https://example.gov/code',
          description: 'The code.',
          extraSnippets: ['Chapter 12'],
          age: '2026-01-01',
        },
      ],
    })
    expect(calls[0]).toContain('q=city+code')
    expect(calls[0]).toContain('extra_snippets=true')
  })

  it('caps the result count at the tool\u2019s own maximum', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    let requested = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested = url
        return braveReply({ web: { results: [] } })
      }),
    )

    await webSearch.execute({ query: 'code', count: 50 }, ctx)

    expect(new URL(requested).searchParams.get('count')).toBe('8')
  })

  it('slices the parsed results down to the requested count', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        braveReply(
          braveBody(
            Array.from({ length: 10 }, (_v, i) => ({
              title: `r${i}`,
              url: `https://example.org/${i}`,
              description: 'd',
            })),
          ),
        ),
      ),
    )

    const result = (await webSearch.execute(
      { query: 'q', count: 3 },
      ctx,
    )) as { ok: true; results: unknown[] }
    expect(result.results).toHaveLength(3)
  })

  it('drops results missing a title or a public web URL', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        braveReply(
          braveBody([
            { title: 'ok', url: 'https://example.org/a', description: 'd' },
            { title: '', url: 'https://example.org/b', description: 'd' },
            { title: 'no url', description: 'd' },
            { title: 'not a web URL', url: 'file:///tmp/city-code' },
          ]),
        ),
      ),
    )

    const result = (await webSearch.execute({ query: 'q' }, ctx)) as {
      ok: true
      results: { url: string }[]
    }
    expect(result.results.map((r) => r.url)).toEqual(['https://example.org/a'])
  })

  it('caps the description and omits what Brave did not send', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        braveReply(
          braveBody([
            {
              title: 'Long',
              url: 'https://example.org/long',
              description: 'x'.repeat(800),
              extra_snippets: [],
            },
          ]),
        ),
      ),
    )

    const result = (await webSearch.execute({ query: 'q' }, ctx)) as {
      ok: true
      results: Record<string, unknown>[]
    }
    expect(result.results[0]).toStrictEqual({
      title: 'Long',
      url: 'https://example.org/long',
      description: 'x'.repeat(MAX_DESCRIPTION_CHARS),
    })
  })

  it('reports a missing key instead of throwing', async () => {
    vi.stubEnv('BRAVE_API_KEY', undefined)

    await expect(webSearch.execute({ query: 'code' }, ctx)).resolves.toEqual({
      ok: false,
      reason: 'not_configured',
    })
  })

  it('reports an HTTP error with its status', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => braveReply({}, { status: 429 })),
    )

    await expect(webSearch.execute({ query: 'code' }, ctx)).resolves.toEqual({
      ok: false,
      reason: 'http_error',
      status: 429,
    })
  })

  it('reports a transport failure and an unparseable body', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down')
      }),
    )
    await expect(webSearch.execute({ query: 'code' }, ctx)).resolves.toEqual({
      ok: false,
      reason: 'search_failed',
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => braveReply({ web: 'nope' })),
    )
    await expect(webSearch.execute({ query: 'code' }, ctx)).resolves.toEqual({
      ok: false,
      reason: 'search_failed',
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not json', { status: 200 })),
    )
    await expect(webSearch.execute({ query: 'code' }, ctx)).resolves.toEqual({
      ok: false,
      reason: 'search_failed',
    })
  })

  it('caps every caller at the same MAX_SEARCH_RESULTS', () => {
    const schema = webSearch.input
    expect(
      schema.safeParse({ query: 'q', count: MAX_SEARCH_RESULTS + 1 }).success,
    ).toBe(false)
  })
})
