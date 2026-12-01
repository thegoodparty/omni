import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMessageRole } from '@/generated/prisma'
import { useTestService } from '@/test-service'
import type { ToolContext } from '@/agents/tools/tool'
import {
  MAX_ORDINANCE_SEARCHES_PER_RUN,
  OrdinanceSearchService,
  cappedWebSearch,
  savedSearches,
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
      const result = await cappedWebSearch.execute({ query: `q${i}` }, ctx)
      expect(result).toMatchObject({ ok: true })
    }

    const refused = await cappedWebSearch.execute({ query: 'third' }, ctx)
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
      await cappedWebSearch.execute({ query: `q${i}` }, ctxFor(run.id))
    }

    const allowed = await cappedWebSearch.execute(
      { query: 'q' },
      ctxFor(other.id),
    )

    expect(allowed).toMatchObject({ ok: true })
  })

  // A resumed run loads its saved rows, so the budget has to be counted from
  // them: a process map alone resets to zero on another task (or after a
  // deploy) and lets the run search past its cap.
  it('counts searches a previous attempt already saved, so a resume keeps the cap', async () => {
    const fetchSpy = braveOk()
    const run = await seedRun([
      { role: AgentMessageRole.assistant, parts: [searchCall('one')] },
      { role: AgentMessageRole.assistant, parts: [searchCall('two')] },
    ])

    const refused = await cappedWebSearch.execute(
      { query: 'three' },
      ctxFor(run.id),
    )

    expect(refused).toMatchObject({ ok: false, reason: 'search_limit' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('releases a finished run’s count', async () => {
    braveOk()
    const run = await seedRun([])
    await cappedWebSearch.execute({ query: 'q1' }, ctxFor(run.id))
    searches().release(run.id)

    // A released run re-reads its (empty) saved rows and starts again; this is
    // the bookkeeping the agent uses after a run ends.
    const allowed = await cappedWebSearch.execute(
      { query: 'q2' },
      ctxFor(run.id),
    )

    expect(allowed).toMatchObject({ ok: true })
  })

  it('is two searches a run', () => {
    expect(MAX_ORDINANCE_SEARCHES_PER_RUN).toBe(2)
  })
})

describe('savedSearches', () => {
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
