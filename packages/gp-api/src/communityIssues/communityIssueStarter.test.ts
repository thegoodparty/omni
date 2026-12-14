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
import { useTestService } from '@/test-service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { GeminiService } from '@/vendors/google/services/gemini.service'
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

const structuredSpy = () => service.app.get(GeminiService).generateStructured
const dispatchSpy = () =>
  service.app.get(CommunityIssueDispatchService).onElectedOfficeCreated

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
          url: 'https://news.example.com/route-3',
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
}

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
  vi.spyOn(
    service.app.get(GeminiService),
    'generateWithSearch',
  ).mockResolvedValue({
    text: 'search results',
    searchQueries: [],
    sources: [],
  })
  vi.spyOn(
    service.app.get(GeminiService),
    'generateStructured',
  ).mockResolvedValue(STARTER_ISSUES)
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
      vi.mocked(structuredSpy()).mockImplementation(async () => {
        await search.promise
        return STARTER_ISSUES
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
          await vi.waitFor(() => expect(structuredSpy()).toHaveBeenCalledOnce())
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

      expect(structuredSpy()).toHaveBeenCalledTimes(1)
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
      vi.mocked(structuredSpy()).mockImplementation(async () => {
        await search.promise
        return STARTER_ISSUES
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
        await vi.waitFor(() => expect(structuredSpy()).toHaveBeenCalledOnce())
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

      expect(structuredSpy()).toHaveBeenCalledTimes(1)
      expect(dispatchSpy()).toHaveBeenCalledTimes(1)
      expect((await readFocus()).data).toMatchObject({ searchPending: false })
    },
  )

  it('answers before the paid search, then writes starter issues and dispatches the full runs', async () => {
    let releaseSearch: () => void = () => undefined
    const searchHeld = new Promise<void>((resolve) => {
      releaseSearch = resolve
    })
    vi.mocked(structuredSpy()).mockImplementation(async () => {
      await searchHeld
      return STARTER_ISSUES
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
      sources: [{ id: 's1', url: 'https://news.example.com/route-3' }],
      overview: { source_ids: ['s1'] },
    })
    expect(dispatchSpy()).toHaveBeenCalledTimes(1)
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

    expect(structuredSpy()).not.toHaveBeenCalled()
    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: eoOrgSlug },
      }),
    ).toBe(1)
  })

  it('still dispatches the full runs when the quick search fails', async () => {
    vi.mocked(structuredSpy()).mockRejectedValue(new Error('Gemini down'))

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
    vi.mocked(structuredSpy()).mockRejectedValueOnce(new Error('Gemini down'))
    vi.mocked(dispatchSpy()).mockRejectedValueOnce(new Error('dispatch failed'))

    await service.client.post(PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(dispatchSpy()).toHaveBeenCalledTimes(2)
    expect(structuredSpy()).toHaveBeenCalledTimes(2)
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
    expect(structuredSpy()).toHaveBeenCalledTimes(1)
    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: eoOrgSlug },
      }),
    ).toBe(1)
  })
})
