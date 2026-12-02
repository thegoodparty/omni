import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookupMunicodeCode } from './lookupMunicodeCode.tool'

type Reply = { status: number; body: unknown }

const replies = new Map<string, Reply>()

const stubFetch = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const reply = replies.get(url)
      if (!reply) throw new Error(`no stub for ${url}`)
      return new Response(JSON.stringify(reply.body), { status: reply.status })
    }),
  )

const STATES = 'https://api.municode.com/States'
const CLIENTS = 'https://api.municode.com/Clients/stateId/25'
const PRODUCTS = 'https://api.municode.com/Products/clientId/9000'
const JOB = 'https://api.municode.com/Jobs/latest/7001'
const TOC = 'https://api.municode.com/codesToc?jobId=abc&productId=7001'

const clients = (names: string[]) =>
  names.map((name, index) => ({ ClientID: 9000 + index, ClientName: name }))

const answerHappyPath = (names: string[]) => {
  replies.set(STATES, {
    status: 200,
    body: [{ StateID: 25, StateAbbreviation: 'MS' }],
  })
  replies.set(CLIENTS, { status: 200, body: clients(names) })
}

describe('lookupMunicodeCode', () => {
  afterEach(() => {
    replies.clear()
    vi.unstubAllGlobals()
  })

  it('answers the canonical library URL, edition and chapters for an exact match', async () => {
    stubFetch()
    answerHappyPath(['Oxford', 'Oxford County'])
    replies.set(PRODUCTS, {
      status: 200,
      body: [
        { ProductID: 7000, ProductName: 'Zoning Ordinance' },
        { ProductID: 7001, ProductName: 'Code of Ordinances' },
      ],
    })
    replies.set(JOB, {
      status: 200,
      body: { Id: 'abc', OnlineDate: '2026-04-01' },
    })
    replies.set(TOC, {
      status: 200,
      body: {
        Children: [
          { Heading: 'Chapter 1 General Provisions' },
          { Heading: 'Chapter 6 Business Licenses', Children: [] },
        ],
      },
    })

    await expect(
      lookupMunicodeCode.execute({ state: 'MS', place: 'Oxford' }, {} as never),
    ).resolves.toEqual({
      ok: true,
      match: 'exact',
      client_name: 'Oxford',
      client_id: '9000',
      product_id: '7001',
      url: 'https://library.municode.com/ms/oxford/codes/code_of_ordinances',
      edition_or_date: '2026-04-01',
      toc: [
        { number: 'Chapter 1', title: 'General Provisions' },
        { number: 'Chapter 6', title: 'Business Licenses' },
      ],
    })
  })

  it('normalises a county suffix and a leading "City of", and keeps punctuation in the slug', async () => {
    stubFetch()
    answerHappyPath(['St. Louis', 'Biloxi'])
    replies.set(PRODUCTS, {
      status: 200,
      body: [{ ProductID: 7001, ProductName: 'Code of Ordinances' }],
    })
    replies.set(JOB, { status: 200, body: { Id: 'abc' } })
    replies.set(TOC, { status: 200, body: { Children: [] } })

    const result = await lookupMunicodeCode.execute(
      { state: 'MS', place: 'City of St. Louis' },
      {} as never,
    )

    expect(result).toMatchObject({
      ok: true,
      match: 'normalized',
      client_name: 'St. Louis',
      url: 'https://library.municode.com/ms/st._louis/codes/code_of_ordinances',
      edition_or_date: null,
      toc_unreadable: true,
    })
  })

  it('does not strip "Township", so a township never matches its bare place name', async () => {
    stubFetch()
    answerHappyPath(['Bethel', 'Oxford'])

    await expect(
      lookupMunicodeCode.execute(
        { state: 'MS', place: 'Bethel Township' },
        {} as never,
      ),
    ).resolves.toEqual({ ok: true, match: 'none' })
  })

  it('reports every same-named client as ambiguous instead of picking one', async () => {
    stubFetch()
    answerHappyPath([
      'Washington Township',
      'Washington Township',
      'Washington Township',
    ])

    const result = await lookupMunicodeCode.execute(
      { state: 'MS', place: 'Washington Township' },
      {} as never,
    )

    expect(result).toEqual({
      ok: true,
      match: 'ambiguous',
      candidates: [
        { client_name: 'Washington Township', client_id: '9000' },
        { client_name: 'Washington Township', client_id: '9001' },
        { client_name: 'Washington Township', client_id: '9002' },
      ],
    })
    // No product is read for an ambiguous match: the county has to come from
    // the input, never from list order.
    expect(replies.get(PRODUCTS)).toBeUndefined()
  })

  it('treats a client with only a zoning product as a miss, not a code', async () => {
    stubFetch()
    answerHappyPath(['Oxford'])
    replies.set(PRODUCTS, {
      status: 200,
      body: [{ ProductID: 7000, ProductName: 'Zoning Ordinance' }],
    })

    await expect(
      lookupMunicodeCode.execute({ state: 'MS', place: 'Oxford' }, {} as never),
    ).resolves.toEqual({ ok: true, match: 'none' })
  })

  it('is a miss, never evidence of absence, when the API refuses or does not answer', async () => {
    stubFetch()
    replies.set(STATES, { status: 403, body: { message: 'Just a moment...' } })
    await expect(
      lookupMunicodeCode.execute({ state: 'MS', place: 'Oxford' }, {} as never),
    ).resolves.toEqual({ ok: false, reason: 'api_unreachable' })

    replies.clear()
    stubFetch()
    replies.set(STATES, {
      status: 200,
      body: [{ StateID: 25, StateAbbreviation: 'MS' }],
    })
    replies.set(CLIENTS, { status: 500, body: {} })
    await expect(
      lookupMunicodeCode.execute({ state: 'MS', place: 'Oxford' }, {} as never),
    ).resolves.toEqual({ ok: false, reason: 'api_unreachable' })
  })
})
