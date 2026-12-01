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
  client_name?: string
  product_id?: string
  url?: string
  edition_or_date?: string | null
  toc?: { title: string; number?: string }[]
  candidates?: { client_id: string; client_name: string }[]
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

  // A plain name is not itself evidence once a sibling is proven: two Moabs in
  // the state's directory are two jurisdictions, and only the county separates
  // them. Picking the first array index would be an arbitrary county.
  it('reports ambiguous instead of picking between two clients of one name', async () => {
    const { request, ctx } = webServing({
      '/States': states,
      '/Clients/stateId/1': [
        { ClientID: 200, ClientName: 'Moab, (Grand County)' },
        { ClientID: 201, ClientName: 'Moab, (San Juan County)' },
      ],
    })

    const result = await lookup(ctx, { state: 'UT', place: 'Moab' })

    expect(result).toMatchObject({ ok: true, match: 'ambiguous' })
    expect(result.candidates?.map((c) => c.client_id).sort()).toEqual([
      '200',
      '201',
    ])
    // No product was chosen and no client page was fetched: an ambiguity is not
    // a hit, and it must not cost a Products call for a guessed client.
    expect(result.product_id).toBeUndefined()
    expect(
      request.mock.calls.some(([, url]) => url.includes('/Products')),
    ).toBe(false)
  })

  // The exact spelling is not a tiebreaker either, once a sibling proves the
  // name is shared: "Washington Township" and "Washington Township, (Stark
  // County)" both normalize to the same place, so there are two clients.
  it('reports ambiguous when a generic exact name has a proven sibling', async () => {
    const { ctx } = webServing({
      '/States': [{ StateID: 3, StateAbbreviation: 'NJ' }],
      '/Clients/stateId/3': [
        { ClientID: 300, ClientName: 'Washington Township' },
        { ClientID: 301, ClientName: 'Washington Township, (Stark County)' },
        { ClientID: 302, ClientName: 'Washington Township, (Mercer County)' },
      ],
    })

    const result = await lookup(ctx, {
      state: 'NJ',
      place: 'Washington Township',
    })

    expect(result).toMatchObject({ ok: true, match: 'ambiguous' })
    expect(result.candidates).toHaveLength(3)
    expect(result.product_id).toBeUndefined()
  })

  it('matches a single client whose name normalizes to the place', async () => {
    const { ctx } = webServing({
      '/States': states,
      '/Clients/stateId/1': [
        { ClientID: 100, ClientName: 'Moab, (Grand County)' },
        { ClientID: 101, ClientName: 'Monticello' },
      ],
      '/Products/clientId/100': [{ ProductID: 9, ProductName: 'City Code' }],
      '/Jobs/latest/9': { Id: 1, OnlineDate: '2026-01-01' },
      '/codesToc?jobId=1&productId=9': { Children: [] },
    })

    expect(await lookup(ctx, { state: 'UT', place: 'Moab' })).toMatchObject({
      match: 'normalized',
      client_id: '100',
    })
  })

  it('an exact match with no sibling is an exact match', async () => {
    const { ctx } = webServing({
      '/States': states,
      '/Clients/stateId/1': [
        { ClientID: 201, ClientName: 'Moab' },
        { ClientID: 202, ClientName: 'Monticello' },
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
  // that ends the run before the search tier is tried. A request that never got
  // an answer is NOT a wall, and carries no status — so nothing downstream can
  // claim a 403 on its strength.
  it('reports an unanswered request as api_unreachable with no status', async () => {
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

  // The public endpoint answers a production task with a Cloudflare 403 (that is
  // the live behaviour on 2026-11-30). A wall is a normal fall-through to the
  // search tier, not an error, and this tool never tries to defeat it. It keeps
  // the STATUS the API sent, which is what makes a truthful disclosure possible
  // — and what stops a run claiming a 403 the tool never saw.
  it.each([401, 403, 429])(
    'reports a %i as a wall with its status, not a throw',
    async (status) => {
      const web = new AgentWebService()
      const request = vi.spyOn(web, 'request').mockResolvedValue({
        status,
        contentType: 'text/html',
        body: Buffer.from('<html>Just a moment...</html>'),
      })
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
        reason: 'api_walled',
        status,
      })
      // One request, no retry loop and no spoofed header before giving up.
      expect(request).toHaveBeenCalledTimes(1)
    },
  )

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
