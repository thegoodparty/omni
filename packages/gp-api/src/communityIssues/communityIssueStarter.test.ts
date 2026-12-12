import { HttpStatus } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { v7 as uuidv7 } from 'uuid'
import {
  CommunityIssueCategory,
  CommunityIssueList,
  CommunityIssuePriority,
  FirstWinHorizon,
  FocusFactSource,
} from '../generated/prisma'
import { LlmService } from '@/llm/services/llm.service'
import { WebGroundedCompletionService } from '@/llm/services/webGroundedCompletion.service'
import { useTestService } from '@/test-service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { JobsService } from '@/jobs/jobs.service'
import { addMinutes } from 'date-fns'
import {
  CommunityIssueDispatchService,
  communityIssueOnboardingJobName,
  communityIssueWelcomeResearchJobName,
} from './services/communityIssueDispatch.service'

const service = useTestService({ jobs: true })

const PATH = '/v1/community-issues/onboarding'

let eoOrgSlug: string

const eoHeaders = () => ({ headers: { 'x-organization-slug': eoOrgSlug } })

const research = vi.fn()
const jsonCompletion = vi.fn()

const researchSpy = () => service.app.get(WebGroundedCompletionService).research
const jsonCompletionSpy = () => service.app.get(LlmService).jsonCompletion
const dispatchSpy = () =>
  service.app.get(CommunityIssueDispatchService).onElectedOfficeCreated

const ROUTE_3_URL = 'https://news.example.com/route-3'

const STARTER_ISSUES = {
  issues: [
    {
      title: 'Route 3 apartment proposal',
      summary: 'Residents packed a hearing over a 40-unit plan on Route 3.',
      category: CommunityIssueCategory.housing_and_development,
      priority: CommunityIssuePriority.high,
      first_win: FirstWinHorizon.months,
      recap_line: 'the Route 3 apartment proposal.',
      sources: [
        {
          name: 'Residents push back on Route 3 plan',
          url: ROUTE_3_URL,
          publisher: 'Maplewood Gazette',
          article_date: '2026-09-01',
        },
      ],
    },
    {
      title: 'Unsourced rumor',
      summary: 'Nothing backs this up.',
      category: CommunityIssueCategory.other,
      priority: CommunityIssuePriority.low,
      first_win: FirstWinHorizon.weeks,
      recap_line: 'the rumor',
      sources: [{ name: 'No link', url: 'not a url' }],
    },
  ],
} as const

const researched = (text: string, sourceUrls: string[]) => ({
  text,
  sourceUrls: new Set(sourceUrls),
  citations: sourceUrls.map((url) => ({ url, label: new URL(url).hostname })),
})

const completed = (object: unknown) => ({ object })

beforeEach(async () => {
  const id = uuidv7()
  eoOrgSlug = `eo-${id}`
  await service.prisma.organization.create({
    data: { slug: eoOrgSlug, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: { id, userId: service.user.id, organizationSlug: eoOrgSlug },
  })

  vi.spyOn(
    service.app.get(OrganizationsService),
    'resolveServeContext',
  ).mockResolvedValue({ state: 'MN', positionName: 'Maplewood City Council' })
  research
    .mockReset()
    .mockResolvedValue(researched('search results', [ROUTE_3_URL]))
  jsonCompletion.mockReset().mockResolvedValue(completed(STARTER_ISSUES))
  vi.spyOn(
    service.app.get(WebGroundedCompletionService),
    'research',
  ).mockImplementation(research)
  vi.spyOn(service.app.get(LlmService), 'jsonCompletion').mockImplementation(
    jsonCompletion,
  )
  vi.spyOn(
    service.app.get(CommunityIssueDispatchService),
    'onElectedOfficeCreated',
  ).mockResolvedValue(undefined)
})

describe('community issues onboarding start', () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each(['browser', 'pre-visit', 'concurrent'] as const)(
    'shares one search between both triggers (%s first)',
    async (first) => {
      vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
      const office = await service.prisma.electedOffice.findUniqueOrThrow({
        where: { organizationSlug: eoOrgSlug },
      })
      const dispatch = service.app.get(CommunityIssueDispatchService)
      const jobs = service.app.get(JobsService)
      const search = Promise.withResolvers<void>()
      research.mockImplementation(async () => {
        await search.promise
        return researched('search results', [ROUTE_3_URL])
      })
      const browser = async () => {
        const res = await service.client.post(PATH, {}, eoHeaders())
        expect(res.status).toBe(HttpStatus.OK)
      }
      const preVisit = () => dispatch.queueWelcomeResearch(office)
      const readFocus = () =>
        service.client.get('/v1/priorities/onboarding/focus', eoHeaders())

      try {
        if (first === 'concurrent') {
          const sendMany = jobs.sendMany.bind(jobs)
          const checked = Promise.withResolvers<void>()
          const release = Promise.withResolvers<void>()
          vi.spyOn(jobs, 'sendMany').mockImplementationOnce(async (...args) => {
            checked.resolve()
            await release.promise
            return sendMany(...args)
          })
          const opened = browser()
          await checked.promise
          let preVisitFinished = false
          const queued = preVisit().then(() => {
            preVisitFinished = true
          })
          try {
            await vi.waitFor(
              async () => {
                if (preVisitFinished) return
                const [row] = await service.prisma.$queryRaw<
                  { waiting: boolean }[]
                >`
                SELECT EXISTS (
                  SELECT 1 FROM pg_stat_activity
                  WHERE datname = current_database() AND wait_event_type = 'Lock'
                    AND query LIKE '%elected_office%'
                ) AS waiting`
                expect(row?.waiting).toBe(true)
              },
              { timeout: 2000 },
            )
          } finally {
            release.resolve()
            await Promise.all([opened, queued])
          }
        } else if (first === 'browser') {
          await browser()
          await preVisit()
        } else {
          await preVisit()
          jobs.wakeWorkersForTest([communityIssueWelcomeResearchJobName])
          await vi.waitFor(() => expect(researchSpy()).toHaveBeenCalledOnce())
          await browser()
        }

        const [browserJob, preVisitJob] = await Promise.all([
          jobs.getJobState(communityIssueOnboardingJobName, eoOrgSlug),
          jobs.getJobState(communityIssueWelcomeResearchJobName, eoOrgSlug),
        ])
        expect([browserJob, preVisitJob].filter(Boolean)).toHaveLength(1)
        if (first === 'browser') expect(preVisitJob).toBeNull()
        if (first === 'pre-visit') expect(browserJob).toBeNull()
        const pending = await readFocus()
        expect(pending.status).toBe(HttpStatus.OK)
        expect(pending.data).toMatchObject({ searchPending: true, options: [] })
      } finally {
        search.resolve()
        await service.jobs.settle()
      }

      expect(researchSpy()).toHaveBeenCalledTimes(1)
      expect((await readFocus()).data).toMatchObject({
        searchPending: false,
        options: [
          expect.objectContaining({ title: 'Route 3 apartment proposal' }),
        ],
      })
    },
  )

  it.each(['created', 'retry'] as const)(
    'starts the browser search immediately over background work in %s',
    async (state) => {
      vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
      const jobs = service.app.get(JobsService)
      const background = await jobs.send(
        communityIssueWelcomeResearchJobName,
        { organizationSlug: eoOrgSlug },
        { key: eoOrgSlug, startAfter: addMinutes(new Date(), 5) },
      )
      if (state === 'retry') {
        await service.prisma.$executeRaw`
          UPDATE pgboss.job SET state = 'retry' WHERE id = ${background}::uuid`
      }
      const search = Promise.withResolvers<void>()
      research.mockImplementation(async () => {
        await search.promise
        return researched('search results', [ROUTE_3_URL])
      })
      const readFocus = () =>
        service.client.get('/v1/priorities/onboarding/focus', eoHeaders())

      try {
        expect(
          await jobs.getJobState(
            communityIssueWelcomeResearchJobName,
            eoOrgSlug,
          ),
        ).toBe(state)
        expect((await readFocus()).data).toMatchObject({ searchPending: false })
        expect((await service.client.post(PATH, {}, eoHeaders())).status).toBe(
          HttpStatus.OK,
        )
        jobs.wakeWorkersForTest([communityIssueOnboardingJobName])
        await vi.waitFor(() => expect(researchSpy()).toHaveBeenCalledOnce())
        expect((await readFocus()).data).toMatchObject({ searchPending: true })
        await service.prisma.$executeRaw`
          UPDATE pgboss.job SET start_after = now() WHERE id = ${background}::uuid`
        await vi.waitFor(
          async () => {
            jobs.wakeWorkersForTest([communityIssueWelcomeResearchJobName])
            const backgroundState = await jobs.getJobState(
              communityIssueWelcomeResearchJobName,
              eoOrgSlug,
            )
            expect(backgroundState).toBe('completed')
          },
          { timeout: 2000 },
        )
      } finally {
        search.resolve()
        await service.prisma.$executeRaw`
          UPDATE pgboss.job SET start_after = now() WHERE id = ${background}::uuid`
        await service.jobs.settle()
      }

      expect(researchSpy()).toHaveBeenCalledTimes(1)
      expect(dispatchSpy()).toHaveBeenCalledTimes(1)
      expect((await readFocus()).data).toMatchObject({ searchPending: false })
    },
  )

  it('answers before the paid search, then writes starter issues and dispatches the full runs', async () => {
    let releaseSearch: () => void = () => undefined
    const searchHeld = new Promise<void>((resolve) => {
      releaseSearch = resolve
    })
    research.mockImplementation(async () => {
      await searchHeld
      return researched('search results', [ROUTE_3_URL])
    })

    const res = await service.client.post<{ queued: boolean }>(
      PATH,
      {},
      eoHeaders(),
    )

    // The response is out while the search is still blocked: the route no
    // longer holds the browser for the generation.
    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.queued).toBe(true)
    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: eoOrgSlug },
      }),
    ).toBe(0)

    releaseSearch()
    await service.jobs.settle()

    const rows = await service.prisma.communityIssue.findMany({
      where: { organizationSlug: eoOrgSlug },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      list: CommunityIssueList.top_community,
      title: 'Route 3 apartment proposal',
      rank: 1,
      lastRefreshedRunId: null,
      firstWin: FirstWinHorizon.months,
      firstWinSource: FocusFactSource.local_sources,
      recapLine: 'the Route 3 apartment proposal',
    })
    expect(rows[0]?.detail).toMatchObject({
      sources: [{ id: 's1', url: ROUTE_3_URL }],
      overview: { source_ids: ['s1'] },
    })
    expect(dispatchSpy()).toHaveBeenCalledTimes(1)
  })

  it('drops an issue whose only source the research never fetched', async () => {
    research.mockResolvedValue(researched('search results', []))
    jsonCompletion.mockResolvedValue(
      completed({
        issues: [
          {
            title: 'A story nobody read',
            summary: 'Cites a page the research never opened.',
            category: CommunityIssueCategory.other,
            priority: CommunityIssuePriority.high,
            first_win: FirstWinHorizon.weeks,
            recap_line: 'the unread story',
            sources: [
              {
                name: 'A plausible link',
                url: 'https://news.example.com/never-fetched',
              },
            ],
          },
        ],
      }),
    )

    await service.client.post(PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: eoOrgSlug },
      }),
    ).toBe(0)
    expect(dispatchSpy()).toHaveBeenCalledTimes(1)
  })

  it('keeps only the sources the research fetched', async () => {
    jsonCompletion.mockResolvedValue(
      completed({
        issues: [
          {
            ...STARTER_ISSUES.issues[0],
            sources: [
              ...STARTER_ISSUES.issues[0].sources,
              {
                name: 'Made up',
                url: 'https://news.example.com/also-never-fetched',
              },
            ],
          },
        ],
      }),
    )

    await service.client.post(PATH, {}, eoHeaders())
    await service.jobs.settle()

    const [row] = await service.prisma.communityIssue.findMany({
      where: { organizationSlug: eoOrgSlug },
    })
    expect(row?.detail).toMatchObject({
      sources: [{ id: 's1', url: ROUTE_3_URL }],
      overview: { source_ids: ['s1'] },
    })
  })

  it('gives each issue only the citations it used, on the card and the detail page', async () => {
    const libraryUrl = 'https://news.example.com/forbes-library-hours'
    research.mockResolvedValue(
      researched('search results', [ROUTE_3_URL, libraryUrl]),
    )
    jsonCompletion.mockResolvedValue(
      completed({
        issues: [
          {
            ...STARTER_ISSUES.issues[0],
            sources: [
              ...STARTER_ISSUES.issues[0].sources,
              // The same page named twice must not become two sources.
              ...STARTER_ISSUES.issues[0].sources,
              {
                name: 'Library hours',
                url: 'https://news.example.com/invented',
              },
            ],
          },
          {
            title: 'Sunday hours at Forbes Library',
            summary: 'Residents want the Sunday hours restored.',
            category: CommunityIssueCategory.quality_of_life,
            priority: CommunityIssuePriority.high,
            first_win: FirstWinHorizon.weeks,
            recap_line: 'Sunday hours at Forbes Library',
            sources: [
              {
                name: 'Library board weighs Sunday hours',
                url: libraryUrl,
                publisher: 'Maplewood Gazette',
                article_date: '2026-10-04',
              },
            ],
          },
        ],
      }),
    )

    await service.client.post(PATH, {}, eoHeaders())
    await service.jobs.settle()

    const cards = await service.client.get<{
      issues: { id: string; title: string; citations?: { url: string }[] }[]
    }>('/v1/community-issues?list=top_community', eoHeaders())
    expect(cards.status).toBe(HttpStatus.OK)
    const cardsByTitle = new Map(
      cards.data.issues.map((issue) => [issue.title, issue]),
    )
    expect(cardsByTitle.get('Route 3 apartment proposal')?.citations).toEqual([
      { url: ROUTE_3_URL, label: 'news.example.com' },
    ])
    expect(
      cardsByTitle.get('Sunday hours at Forbes Library')?.citations,
    ).toEqual([{ url: libraryUrl, label: 'news.example.com' }])

    const detailOf = async (title: string) => {
      const id = cardsByTitle.get(title)?.id ?? ''
      return (
        await service.client.get<{
          detail: {
            sources: {
              id: string
              url: string | null
              name: string
              publisher: string | null
              article_date: string | null
              retrieved_text_or_snapshot: string
            }[]
            overview: { summary: string; source_ids: string[] }
          } | null
        }>(`/v1/community-issues/${id}`, eoHeaders())
      ).data.detail
    }
    const routeThree = await detailOf('Route 3 apartment proposal')
    expect(routeThree?.sources).toHaveLength(1)
    expect(routeThree?.sources[0]).toMatchObject({
      id: 's1',
      url: ROUTE_3_URL,
      name: 'Residents push back on Route 3 plan',
      publisher: 'Maplewood Gazette',
      article_date: '2026-09-01',
      retrieved_text_or_snapshot: STARTER_ISSUES.issues[0].summary,
    })
    expect(routeThree?.overview).toEqual({
      summary: STARTER_ISSUES.issues[0].summary,
      source_ids: ['s1'],
    })
    const library = await detailOf('Sunday hours at Forbes Library')
    expect(library?.sources.map(({ url }) => url)).toEqual([libraryUrl])
    expect(library?.overview.source_ids).toEqual(
      library?.sources.map(({ id }) => id),
    )
  })

  it('leaves an existing top list alone', async () => {
    await service.prisma.communityIssue.create({
      data: {
        organizationSlug: eoOrgSlug,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.high,
        title: 'Already here',
        summary: 'From a full run.',
        rank: 1,
      },
    })

    await service.client.post(PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(jsonCompletionSpy()).not.toHaveBeenCalled()
    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: eoOrgSlug },
      }),
    ).toBe(1)
  })

  it('still dispatches the full runs when the quick search fails', async () => {
    research.mockRejectedValue(new Error('search unavailable'))

    await service.client.post(PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: eoOrgSlug },
      }),
    ).toBe(0)
    expect(dispatchSpy()).toHaveBeenCalledTimes(1)
  })

  it('searches again on a retry when the first attempt wrote no starter issues', async () => {
    research.mockRejectedValueOnce(new Error('search unavailable'))
    vi.mocked(dispatchSpy()).mockRejectedValueOnce(new Error('dispatch failed'))

    await service.client.post(PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(dispatchSpy()).toHaveBeenCalledTimes(2)
    expect(researchSpy()).toHaveBeenCalledTimes(2)
    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: eoOrgSlug },
      }),
    ).toBe(1)
  })

  it('runs one generation for concurrent starts on the same org', async () => {
    const [first, second] = await Promise.all([
      service.client.post(PATH, {}, eoHeaders()),
      service.client.post(PATH, {}, eoHeaders()),
    ])

    expect(first.status).toBe(HttpStatus.OK)
    expect(second.status).toBe(HttpStatus.OK)
    await service.jobs.settle()

    // The dispatch runs once per job, so this is what the org-slug key buys:
    // seed guards the generation itself (inFlight, then hasTopList), so those
    // two counts hold even with two jobs.
    expect(dispatchSpy()).toHaveBeenCalledTimes(1)
    expect(researchSpy()).toHaveBeenCalledTimes(1)
    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: eoOrgSlug },
      }),
    ).toBe(1)
  })
})
