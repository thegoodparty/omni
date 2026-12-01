import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import type { ToolContext } from '@/agents/tools/tool'
import { lookupMunicodeCode } from './lookupMunicodeCode.tool'

// The Municode API as the tool sees it: a scripted body per path, served through
// the real guarded web service so the redirect and address checks are exercised,
// not stubbed away.
const webServing = (bodies: Record<string, unknown>) => {
  const web = new AgentWebService()
  const request = vi
    .spyOn(web, 'request')
    .mockImplementation(async (_m, url) => {
      const path = url.replace('https://api.municode.com', '')
      const body = bodies[path]
      if (body === undefined) {
        return {
          status: 404,
          contentType: 'application/json',
          body: Buffer.from(''),
        }
      }
      return {
        status: 200,
        contentType: 'application/json',
        body: Buffer.from(JSON.stringify(body)),
      }
    })
  const ctx: ToolContext = {
    runId: 'run-1',
    stepKey: '0:lookupMunicodeCode:0',
    organizationSlug: 'org',
    signal: new AbortController().signal,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    get: (() => web) as unknown as ToolContext['get'],
  }
  return { request, ctx }
}

type LookupResult = {
  ok: boolean
  match?: string
  client_id?: string
  product_id?: string
  url?: string
  edition_or_date?: string | null
  toc?: { title: string; number?: string }[]
  reason?: string
}

const lookup = async (
  ctx: ToolContext,
  input: { state: string; place: string },
): Promise<LookupResult> =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  (await lookupMunicodeCode.execute(input, ctx)) as LookupResult

afterEach(() => {
  vi.restoreAllMocks()
})

const states = [
  { StateID: 1, StateAbbreviation: 'UT' },
  { StateID: 2, StateAbbreviation: 'MS' },
]

describe('lookupMunicodeCode', () => {
  it('returns the client, product, URL, edition and full top-level TOC', async () => {
    const { ctx } = webServing({
      '/States': states,
      '/Clients/stateId/1': [
        { ClientID: 100, ClientName: 'Moab' },
        { ClientID: 101, ClientName: 'Moab Township' },
      ],
      '/Products/clientId/100': [
        { ProductID: 9, ProductName: 'Moab City Code' },
      ],
      '/Jobs/latest/9': { Id: 77, OnlineDate: '2026-08-25' },
      '/codesToc?jobId=77&productId=9': {
        Children: Array.from({ length: 14 }, (_, i) => ({
          Heading: `Title ${i + 1}`,
          Number: String(i + 1),
          Children: [{ Heading: 'nested', Number: '1.1' }],
        })),
      },
    })

    const result = await lookup(ctx, { state: 'UT', place: 'Moab' })

    expect(result).toMatchObject({
      ok: true,
      match: 'exact',
      client_id: '100',
      product_id: '9',
      url: 'https://library.municode.com/ut/moab/codes/code_of_ordinances',
      edition_or_date: '2026-08-25',
    })
    // The whole top-level structure, not the first five a 10k-character page
    // read would leave behind.
    expect(result.toc).toHaveLength(14)
    expect(result.toc?.[0]).toEqual({ title: 'Title 1', number: '1' })
    // Descendants stay out of the top-level list.
    expect(result.toc?.some?.((entry) => entry.title === 'nested')).toBeFalsy()
  })

  it('matches a client after normalization', async () => {
    const { ctx } = webServing({
      '/States': states,
      '/Clients/stateId/1': [
        { ClientID: 100, ClientName: 'Moab, (Grand County)' },
      ],
      '/Products/clientId/100': [
        { ProductID: 9, ProductName: 'Code of Ordinances' },
      ],
      '/Jobs/latest/9': { Id: 77, OnlineDate: null },
      '/codesToc?jobId=77&productId=9': { Children: [] },
    })

    expect(await lookup(ctx, { state: 'UT', place: 'Moab' })).toMatchObject({
      match: 'normalized',
      client_id: '100',
    })
  })

  // A township name is common to many counties, so the tool reports the exact
  // client it matched and never picks one when several normalized names collide.
  it('prefers an exact client name over a township sibling', async () => {
    const { ctx } = webServing({
      '/States': states,
      '/Clients/stateId/1': [
        { ClientID: 200, ClientName: 'Moab Township' },
        { ClientID: 201, ClientName: 'Moab' },
      ],
      '/Products/clientId/201': [{ ProductID: 3, ProductName: 'City Code' }],
      '/Jobs/latest/3': { Id: 1, OnlineDate: '2026-01-01' },
      '/codesToc?jobId=1&productId=3': { Children: [] },
    })

    expect(await lookup(ctx, { state: 'UT', place: 'Moab' })).toMatchObject({
      match: 'exact',
      client_id: '201',
    })
  })

  it('reports a miss when the state is not indexed', async () => {
    const { ctx } = webServing({ '/States': states })

    expect(await lookup(ctx, { state: 'ZZ', place: 'Nowhere' })).toMatchObject({
      ok: true,
      match: 'none',
      reason: 'state_not_indexed',
    })
  })

  it('reports a miss for a client with no code product', async () => {
    const { ctx } = webServing({
      '/States': states,
      '/Clients/stateId/1': [{ ClientID: 100, ClientName: 'Moab' }],
      '/Products/clientId/100': [
        { ProductID: 5, ProductName: 'Zoning Ordinance' },
      ],
    })

    expect(await lookup(ctx, { state: 'UT', place: 'Moab' })).toMatchObject({
      ok: true,
      match: 'none',
      reason: 'no_code_product',
    })
  })

  // A walled or unreachable API is a value the model works around, not a throw
  // that ends the run before the search tier is tried.
  it('returns a miss, not a throw, when the API is unreachable', async () => {
    const web = new AgentWebService()
    vi.spyOn(web, 'request').mockRejectedValue(new Error('ECONNRESET'))
    const ctx: ToolContext = {
      runId: 'run-1',
      stepKey: '0:lookupMunicodeCode:0',
      organizationSlug: 'org',
      signal: new AbortController().signal,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      get: (() => web) as unknown as ToolContext['get'],
    }

    expect(await lookup(ctx, { state: 'UT', place: 'Moab' })).toMatchObject({
      ok: false,
      reason: 'api_unreachable',
    })
  })

  it('keeps the pointer when only the TOC is unreadable', async () => {
    const { ctx } = webServing({
      '/States': states,
      '/Clients/stateId/1': [{ ClientID: 100, ClientName: 'Moab' }],
      '/Products/clientId/100': [{ ProductID: 9, ProductName: 'City Code' }],
    })

    expect(await lookup(ctx, { state: 'UT', place: 'Moab' })).toMatchObject({
      ok: true,
      match: 'exact',
      url: 'https://library.municode.com/ut/moab/codes/code_of_ordinances',
      reason: 'toc_unreadable',
    })
  })
})
