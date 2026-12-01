import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMessageRole } from '@/generated/prisma'
import { useTestService } from '@/test-service'
import type { ToolContext } from '@/agents/tools/tool'
import {
  MAX_ORDINANCE_SEARCHES_PER_RUN,
  OrdinanceSearchService,
  cappedWebSearch,
  savedSearches,
  type OrdinanceSearchResult,
} from './cappedWebSearch.tool'

const service = useTestService()

const ORG = 'ord-search-cap-org'

const searchCall = (query: string) => ({
  type: 'tool-call',
  toolCallId: `call-${query}`,
  toolName: 'webSearch',
  input: { query },
})

const seedRun = async (
  messages: { role: AgentMessageRole; parts: unknown }[],
) => {
  await service.prisma.organization.upsert({
    where: { slug: ORG },
    create: { slug: ORG, ownerId: service.user.id },
    update: {},
  })
  const run = await service.prisma.agentRun.create({
    data: {
      agentName: 'find_existing_ordinances',
      organizationSlug: ORG,
      status: 'running',
      manifest: {},
      shapeHash: 'hash-1',
      input: { organizationSlug: ORG },
    },
  })
  if (messages.length > 0) {
    await service.prisma.agentMessage.createMany({
      data: messages.map((message, index) => ({
        agentRunId: run.id,
        index,
        role: message.role,
        parts: message.parts as never,
      })),
    })
  }
  return run
}

const ctxFor = (runId: string): ToolContext => ({
  runId,
  stepKey: '0:webSearch:0',
  organizationSlug: ORG,
  signal: new AbortController().signal,
  get: <S>(type: new (...args: never[]) => S) => service.app.get(type),
})

// A fresh Response per call: a body can only be read once.
const braveOk = () => {
  const fetchSpy = vi.fn().mockImplementation(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          web: { results: [{ title: 'Code', url: 'https://a.gov/code' }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ),
  )
  vi.stubGlobal('fetch', fetchSpy)
  return fetchSpy
}

const searches = () => service.app.get(OrdinanceSearchService)

// `execute` is typed `unknown` by the shared AgentTool shape, so the result is
// narrowed here into the union the service returns.
const search = async (
  query: string,
  ctx: ToolContext,
): Promise<OrdinanceSearchResult> =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  (await cappedWebSearch.execute({ query }, ctx)) as OrdinanceSearchResult

const allowed = (result: OrdinanceSearchResult) => !('reason' in result)

beforeEach(() => {
  vi.stubEnv('BRAVE_API_KEY', 'test-key')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('cappedWebSearch', () => {
  it('charges each search to the run and refuses past the cap', async () => {
    const fetchSpy = braveOk()
    const run = await seedRun([])
    const ctx = ctxFor(run.id)

    for (let i = 0; i < MAX_ORDINANCE_SEARCHES_PER_RUN; i++) {
      expect(await search(`q${i}`, ctx)).toMatchObject({ ok: true })
    }

    const refused = await search('third', ctx)
    expect(refused).toEqual({
      ok: false,
      reason: 'search_limit',
      limit: MAX_ORDINANCE_SEARCHES_PER_RUN,
    })
    // The refused call makes no request, so a burnt budget costs nothing extra.
    expect(fetchSpy).toHaveBeenCalledTimes(MAX_ORDINANCE_SEARCHES_PER_RUN)
  })

  it('counts per run, so another run still has its own budget', async () => {
    braveOk()
    const run = await seedRun([])
    const other = await seedRun([])

    for (let i = 0; i < MAX_ORDINANCE_SEARCHES_PER_RUN; i++) {
      await search(`q${i}`, ctxFor(run.id))
    }

    const otherRun = await search('q', ctxFor(other.id))

    expect(otherRun).toMatchObject({ ok: true })
  })

  // A resumed run loads its saved rows, so the budget has to be counted from
  // them: a process map alone resets to zero on another task (or after a
  // deploy) and lets the run search past its cap.
  it('counts searches a previous attempt already saved, so a resume keeps the cap', async () => {
    const fetchSpy = braveOk()
    const run = await seedRun([
      // One step that issued both searches in parallel: one assistant row.
      {
        role: AgentMessageRole.assistant,
        parts: [searchCall('one'), searchCall('two')],
      },
    ])

    const refused = await search('three', ctxFor(run.id))

    expect(refused).toMatchObject({ ok: false, reason: 'search_limit' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('releases a finished run’s count', async () => {
    braveOk()
    const run = await seedRun([])
    await search('q1', ctxFor(run.id))
    searches().release(run.id)

    // A released run re-reads its (empty) saved rows and starts again; this is
    // the bookkeeping the agent uses after a run ends.
    const afterRelease = await search('q2', ctxFor(run.id))

    expect(afterRelease).toMatchObject({ ok: true })
  })

  // A step's tool calls run concurrently, and the first calls of a run hit an
  // empty counter at the same moment. Both must be charged: an unseeded race
  // that lets one overwrite the other's charge would let a third search through.
  it('charges every one of two parallel first calls', async () => {
    const fetchSpy = braveOk()
    const run = await seedRun([])
    const ctx = ctxFor(run.id)

    const results = await Promise.all([search('one', ctx), search('two', ctx)])
    const third = await search('three', ctx)

    expect(results.every(allowed)).toBe(true)
    expect(third).toMatchObject({ ok: false, reason: 'search_limit' })
    expect(fetchSpy).toHaveBeenCalledTimes(MAX_ORDINANCE_SEARCHES_PER_RUN)
  })

  it('charges every one of three parallel first calls against the cap', async () => {
    const fetchSpy = braveOk()
    const run = await seedRun([])
    const ctx = ctxFor(run.id)

    const results = await Promise.all([
      search('one', ctx),
      search('two', ctx),
      search('three', ctx),
    ])

    // Two run, one is refused: the budget never reports more headroom than it
    // has, however many callers arrive together.
    expect(results.filter(allowed)).toHaveLength(MAX_ORDINANCE_SEARCHES_PER_RUN)
    expect(fetchSpy).toHaveBeenCalledTimes(MAX_ORDINANCE_SEARCHES_PER_RUN)
  })

  it('is two searches a run', () => {
    expect(MAX_ORDINANCE_SEARCHES_PER_RUN).toBe(2)
  })
})

describe('savedSearches', () => {
  // One assistant message holds the whole step's tool calls, so a step that
  // searched twice is two spent searches in a single row.
  it('counts two search calls in one saved message as two', () => {
    expect(
      savedSearches([
        [searchCall('one'), searchCall('two')],
        [{ type: 'text', text: 'thinking' }],
      ]),
    ).toBe(2)
  })

  it('counts a saved search call and ignores every other part', () => {
    expect(
      savedSearches([
        [searchCall('one')],
        [{ type: 'text', text: 'thinking' }],
        [
          {
            type: 'tool-call',
            toolCallId: 'call-fetch',
            toolName: 'fetchPage',
            input: { url: 'https://a.gov' },
          },
        ],
      ]),
    ).toBe(1)
  })
})
