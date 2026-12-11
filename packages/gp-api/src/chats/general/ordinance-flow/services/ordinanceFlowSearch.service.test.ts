import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrdinanceFlowSearchService } from './ordinanceFlowSearch.service'

const braveReply = (body: unknown, init: ResponseInit = { status: 200 }) =>
  new Response(JSON.stringify(body), init)

describe('OrdinanceFlowSearchService', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('forwards the query and clamp to the shared Brave client', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    let requested = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested = url
        return braveReply({
          web: {
            results: [
              {
                title: 'Chapter 9.16 Noise',
                url: 'https://example.gov/9.16',
                description: 'Regulates noise levels.',
                page_age: '2021-05-01T00:00:00',
              },
            ],
          },
        })
      }),
    )

    const result = await new OrdinanceFlowSearchService().search(
      'noise ordinance',
      3,
    )

    const url = new URL(requested)
    expect(url.searchParams.get('q')).toBe('noise ordinance')
    expect(url.searchParams.get('count')).toBe('3')
    expect(url.searchParams.get('extra_snippets')).toBe('true')
    expect(result).toEqual({
      ok: true,
      query: 'noise ordinance',
      results: [
        {
          title: 'Chapter 9.16 Noise',
          url: 'https://example.gov/9.16',
          description: 'Regulates noise levels.',
          age: '2021-05-01T00:00:00',
        },
      ],
    })
  })

  it('reports expected failures as values, never throws', async () => {
    vi.stubEnv('BRAVE_API_KEY', undefined)
    await expect(
      new OrdinanceFlowSearchService().search('q'),
    ).resolves.toEqual({ ok: false, reason: 'not_configured' })

    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => braveReply({}, { status: 429 })),
    )
    await expect(
      new OrdinanceFlowSearchService().search('q'),
    ).resolves.toEqual({ ok: false, reason: 'http_error', status: 429 })
  })

  it('ends the step on a cancelled request', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    const controller = new AbortController()
    controller.abort()

    await expect(
      new OrdinanceFlowSearchService().search(
        'q',
        undefined,
        controller.signal,
      ),
    ).rejects.toThrow()
  })
})
