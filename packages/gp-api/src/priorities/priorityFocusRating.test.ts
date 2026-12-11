import { beforeEach, describe, expect, it, vi } from 'vitest'
import { v7 as uuidv7 } from 'uuid'
import type { OnboardingFocus } from '@goodparty_org/contracts'
import { CommunityIssueDispatchService } from '@/communityIssues/services/communityIssueDispatch.service'
import { ElectionsService } from '@/elections/services/elections.service'
import {
  CommunityIssueCategory,
  CommunityIssueList,
  CommunityIssuePriority,
  FirstWinHorizon,
  FocusFactSource,
  PrioritySource,
} from '@/generated/prisma'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { useTestService } from '@/test-service'
import { LlmService } from '@/llm/services/llm.service'
import { WebGroundedCompletionService } from '@/llm/services/webGroundedCompletion.service'
import { FocusRatingsSchema } from './services/priorityFocusRating.service'

const service = useTestService({ jobs: true })

const START_PATH = '/v1/community-issues/onboarding'
const FOCUS_PATH = '/v1/priorities/onboarding/focus'

let eoId: string
let eoOrgSlug: string

const eoHeaders = () => ({ headers: { 'x-organization-slug': eoOrgSlug } })

const searchSpy = () => service.app.get(WebGroundedCompletionService).research
const jsonCompletion = vi.fn()
const dispatchSpy = () =>
  service.app.get(CommunityIssueDispatchService).onElectedOfficeCreated

const getFocus = async () =>
  (await service.client.get<OnboardingFocus>(FOCUS_PATH, eoHeaders())).data

const DAY_AVENUE_URL = 'https://news.example.com/day-avenue-petition'

const RATINGS = {
  ratings: [
    {
      id: 'p1',
      resident_interest: 'high',
      resident_interest_basis: 'local_sources',
      first_win: 'weeks',
      first_win_basis: 'local_sources',
      source_urls: [DAY_AVENUE_URL],
      recap_line: 'slowing the traffic on Day Avenue.',
    },
    {
      id: 'p2',
      resident_interest: 'low',
      // Claims a source it never names: recorded as an estimate.
      resident_interest_basis: 'local_sources',
      first_win: 'year_or_more',
      first_win_basis: 'estimate',
      source_urls: [],
      recap_line: 'housing people can afford',
    },
  ],
}

const researched = (sourceUrls: string[]) => ({
  text: 'search results',
  sourceUrls: new Set(sourceUrls),
  citations: sourceUrls.map((url) => ({ url, label: new URL(url).hostname })),
})

const ratedWith = (ratings: unknown[]) =>
  jsonCompletion.mockResolvedValue({ object: { ratings } })

const NO_STARTER_ISSUES = { issues: [] }

const createOffice = async (
  customIssues: { title: string; position: string }[] | null,
) => {
  eoId = uuidv7()
  eoOrgSlug = `eo-${eoId}`
  await service.prisma.organization.create({
    data: { slug: eoOrgSlug, ownerId: service.user.id },
  })
  const campaignSlug = `campaign-${uuidv7()}`
  await service.prisma.organization.create({
    data: { slug: campaignSlug, ownerId: service.user.id },
  })
  const campaign = customIssues
    ? await service.prisma.campaign.create({
        data: {
          slug: campaignSlug,
          userId: service.user.id,
          organizationSlug: campaignSlug,
          details: { customIssues },
        },
      })
    : null
  await service.prisma.electedOffice.create({
    data: {
      id: eoId,
      userId: service.user.id,
      organizationSlug: eoOrgSlug,
      campaignId: campaign?.id,
    },
  })
}

const RAN_ON = [
  {
    title: 'Slow the traffic on Day Avenue',
    position: 'Day Avenue is a cut-through past the school.',
  },
  {
    title: 'More housing people can afford',
    position: 'We need homes a teacher can afford.',
  },
]

// A top list that already carries a first win, so the starter search is
// skipped and every research call in the test is the rating's.
const createRatedIssue = () =>
  service.prisma.communityIssue.create({
    data: {
      organizationSlug: eoOrgSlug,
      list: CommunityIssueList.top_community,
      category: CommunityIssueCategory.quality_of_life,
      priority: CommunityIssuePriority.high,
      title: 'The flyering ordinance',
      summary: 'A temporary amendment went to the council.',
      rank: 1,
      firstWin: FirstWinHorizon.weeks,
      firstWinSource: FocusFactSource.local_sources,
    },
  })

const ranOnRows = () =>
  service.prisma.priority.findMany({
    where: { electedOfficeId: eoId, source: PrioritySource.win_import },
    orderBy: { createdAt: 'asc' },
  })

beforeEach(() => {
  const organizations = service.app.get(OrganizationsService)
  vi.spyOn(organizations, 'resolveServeContext').mockResolvedValue({
    state: 'MA',
    positionName: 'Northampton City Council',
    l2DistrictName: 'Northampton',
  })
  vi.spyOn(organizations, 'getDistrictAndLevelForOrgSlug').mockResolvedValue({
    district: {
      id: 'district-1',
      state: 'MA',
      l2Type: 'City',
      l2Name: 'Northampton',
    },
    level: 'local',
  })
  vi.spyOn(
    service.app.get(ElectionsService),
    'getVoterIssues',
  ).mockResolvedValue([
    { label: 'Traffic safety', score: 71, priority: 'high' },
    { label: 'Housing costs', score: 64, priority: 'high' },
  ])
  jsonCompletion.mockReset().mockImplementation((call) =>
    Promise.resolve({
      object: Object.is(call.schema, FocusRatingsSchema)
        ? RATINGS
        : NO_STARTER_ISSUES,
    }),
  )
  vi.spyOn(
    service.app.get(WebGroundedCompletionService),
    'research',
  ).mockResolvedValue(researched([DAY_AVENUE_URL]))
  vi.spyOn(service.app.get(LlmService), 'jsonCompletion').mockImplementation(
    jsonCompletion,
  )
  vi.spyOn(
    service.app.get(CommunityIssueDispatchService),
    'onElectedOfficeCreated',
  ).mockResolvedValue(undefined)
})

describe('rating what a winner ran on', () => {
  it('stores both facts, where each came from, and a recap phrase', async () => {
    await createOffice(RAN_ON)
    await createRatedIssue()

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(await ranOnRows()).toMatchObject([
      {
        title: 'Slow the traffic on Day Avenue',
        residentInterest: 'high',
        residentInterestSource: 'local_sources',
        firstWin: 'weeks',
        firstWinSource: 'local_sources',
        recapLine: 'slowing the traffic on Day Avenue',
      },
      {
        title: 'More housing people can afford',
        residentInterest: 'low',
        residentInterestSource: 'estimate',
        firstWin: 'year_or_more',
        firstWinSource: 'estimate',
        recapLine: 'housing people can afford',
      },
    ])

    const prompt = vi.mocked(searchSpy()).mock.calls[0]?.[0] ?? ''
    expect(prompt).toContain('Northampton')
    expect(prompt).not.toContain('Slow the traffic on Day Avenue')
    expect(prompt).not.toContain('Day Avenue is a cut-through')
    expect(prompt).not.toContain('Traffic safety; Housing costs')
    expect(prompt).not.toContain('71')
    expect(JSON.stringify(jsonCompletion.mock.calls)).toContain(
      'Traffic safety; Housing costs',
    )

    const focus = await getFocus()
    expect(focus.searchPending).toBe(false)
    expect(focus.options[0]?.citations).toEqual([
      { url: DAY_AVENUE_URL, label: 'news.example.com' },
    ])
    expect(focus.options[1]?.citations).toBeUndefined()
    expect(
      focus.options.map(({ title, residentInterest, firstWin, recapLine }) => ({
        title,
        residentInterest,
        firstWin,
        recapLine,
      })),
    ).toEqual([
      {
        title: 'Slow the traffic on Day Avenue',
        residentInterest: 'high',
        firstWin: 'weeks',
        recapLine: 'slowing the traffic on Day Avenue',
      },
      {
        title: 'More housing people can afford',
        residentInterest: 'low',
        firstWin: 'year_or_more',
        recapLine: 'housing people can afford',
      },
      {
        title: 'The flyering ordinance',
        residentInterest: 'high',
        firstWin: 'weeks',
        recapLine: 'The flyering ordinance',
      },
    ])
    expect(dispatchSpy()).toHaveBeenCalledTimes(1)
  })

  it('shows no facts while the search runs, then the real values', async () => {
    await createOffice(RAN_ON)
    await createRatedIssue()
    let releaseSearch: () => void = () => undefined
    const searchHeld = new Promise<void>((resolve) => {
      releaseSearch = resolve
    })
    vi.mocked(searchSpy()).mockImplementation(async () => {
      await searchHeld
      return researched([DAY_AVENUE_URL])
    })

    await service.client.post(START_PATH, {}, eoHeaders())
    await vi.waitFor(() => expect(searchSpy()).toHaveBeenCalled())

    const during = await getFocus()
    expect(during.searchPending).toBe(true)
    expect(during.options[0]).toMatchObject({
      title: 'Slow the traffic on Day Avenue',
      residentInterest: null,
      firstWin: null,
      recapLine: 'Slow the traffic on Day Avenue',
    })

    releaseSearch()
    await service.jobs.settle()

    const after = await getFocus()
    expect(after.searchPending).toBe(false)
    expect(after.options[0]).toMatchObject({
      residentInterest: 'high',
      firstWin: 'weeks',
      recapLine: 'slowing the traffic on Day Avenue',
    })
  })

  it('leaves a card unrated when the search fails and rates on the next attempt', async () => {
    await createOffice(RAN_ON)
    await createRatedIssue()
    vi.mocked(searchSpy()).mockRejectedValueOnce(new Error('search down'))
    // A failed dispatch is what makes the job run again. It runs after the
    // failed search, so what it reads is what an official would be shown.
    let afterFailedSearch: OnboardingFocus | null = null
    vi.mocked(dispatchSpy()).mockImplementationOnce(async () => {
      afterFailedSearch = await getFocus()
      throw new Error('dispatch failed')
    })

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(afterFailedSearch).toMatchObject({
      options: [
        {
          title: 'Slow the traffic on Day Avenue',
          residentInterest: null,
          firstWin: null,
          recapLine: 'Slow the traffic on Day Avenue',
        },
        {
          title: 'More housing people can afford',
          residentInterest: null,
          firstWin: null,
          recapLine: 'More housing people can afford',
        },
        { title: 'The flyering ordinance' },
      ],
    })
    expect(dispatchSpy()).toHaveBeenCalledTimes(2)
    expect(searchSpy()).toHaveBeenCalledTimes(2)
    expect((await getFocus()).options[0]).toMatchObject({
      residentInterest: 'high',
      firstWin: 'weeks',
    })
  })

  it('places a top community issue that has no first win yet', async () => {
    await createOffice([])
    const issue = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: eoOrgSlug,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.health_and_human_services,
        priority: CommunityIssuePriority.medium,
        title: 'The nicotine policy',
        summary: 'The Board of Health held a hearing.',
        rank: 1,
        lastRefreshedRunId: 'run-1',
      },
    })
    const nicotineUrl = 'https://news.example.com/nicotine-hearing'
    vi.mocked(searchSpy()).mockResolvedValue(researched([nicotineUrl]))
    ratedWith([
      {
        id: 'c1',
        resident_interest: 'high',
        resident_interest_basis: 'estimate',
        first_win: 'months',
        first_win_basis: 'local_sources',
        source_urls: [nicotineUrl],
        recap_line: 'the nicotine policy',
      },
    ])

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(
      await service.prisma.communityIssue.findUniqueOrThrow({
        where: { id: issue.id },
      }),
    ).toMatchObject({
      priority: CommunityIssuePriority.medium,
      firstWin: 'months',
      firstWinSource: 'local_sources',
      recapLine: 'the nicotine policy',
    })
    expect((await getFocus()).options).toEqual([
      {
        key: issue.id,
        kind: 'community',
        title: 'The nicotine policy',
        description: 'The Board of Health held a hearing.',
        residentInterest: 'medium',
        firstWin: 'months',
        recapLine: 'the nicotine policy',
        citations: [{ url: nicotineUrl, label: 'news.example.com' }],
      },
    ])
  })

  it('does not rate a community issue the official dismissed', async () => {
    await createOffice([])
    const unratedIssue = (title: string, dismissedAt: Date | null) =>
      service.prisma.communityIssue.create({
        data: {
          organizationSlug: eoOrgSlug,
          list: CommunityIssueList.top_community,
          category: CommunityIssueCategory.health_and_human_services,
          priority: CommunityIssuePriority.medium,
          title,
          summary: `${title} summary.`,
          rank: 1,
          lastRefreshedRunId: 'run-1',
          dismissedAt,
        },
      })
    const dismissed = await unratedIssue('Not mine', new Date())
    const live = await unratedIssue('The nicotine policy', null)
    ratedWith([
      {
        id: 'c1',
        resident_interest: 'high',
        resident_interest_basis: 'estimate',
        first_win: 'months',
        first_win_basis: 'estimate',
        source_urls: [],
        recap_line: 'the nicotine policy',
      },
    ])

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    const firstWinOf = async (id: string) =>
      (
        await service.prisma.communityIssue.findUniqueOrThrow({
          where: { id },
        })
      ).firstWin
    expect(await firstWinOf(live.id)).toBe('months')
    expect(await firstWinOf(dismissed.id)).toBeNull()
  })

  it('records a claimed source the research never fetched as an estimate', async () => {
    await createOffice(RAN_ON)
    await createRatedIssue()
    vi.mocked(searchSpy()).mockResolvedValue(
      researched(['https://news.example.com/one-page-it-did-read']),
    )
    ratedWith([
      {
        id: 'p1',
        resident_interest: 'high',
        resident_interest_basis: 'local_sources',
        first_win: 'weeks',
        first_win_basis: 'local_sources',
        source_urls: ['https://news.example.com/never-fetched'],
        recap_line: 'slowing the traffic on Day Avenue',
      },
    ])

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect((await ranOnRows())[0]).toMatchObject({
      residentInterest: 'high',
      residentInterestSource: 'estimate',
      firstWin: 'weeks',
      firstWinSource: 'estimate',
    })
  })

  it('cites each card only the sources its own rating used', async () => {
    await createOffice(RAN_ON)
    await createRatedIssue()
    const housingUrl = 'https://news.example.com/housing-trust-fund'
    vi.mocked(searchSpy()).mockResolvedValue(
      researched([DAY_AVENUE_URL, housingUrl]),
    )
    ratedWith([
      {
        id: 'p1',
        resident_interest: 'high',
        resident_interest_basis: 'local_sources',
        first_win: 'weeks',
        first_win_basis: 'local_sources',
        source_urls: [DAY_AVENUE_URL],
        recap_line: 'slowing the traffic on Day Avenue',
      },
      {
        id: 'p2',
        resident_interest: 'high',
        resident_interest_basis: 'local_sources',
        first_win: 'year_or_more',
        first_win_basis: 'local_sources',
        // Its own page, plus one the research never fetched.
        source_urls: [housingUrl, 'https://news.example.com/invented'],
        recap_line: 'housing people can afford',
      },
    ])

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(
      (await ranOnRows()).map(({ focusCitationUrls }) => focusCitationUrls),
    ).toEqual([[DAY_AVENUE_URL], [housingUrl]])

    const optionUrls = async () =>
      (await getFocus()).options.map((option) =>
        option.citations ? option.citations.map(({ url }) => url) : null,
      )
    expect(await optionUrls()).toEqual([[DAY_AVENUE_URL], [housingUrl], null])

    const shownKeys = (await getFocus()).options.map(({ key }) => key)
    await service.client.put(
      FOCUS_PATH,
      { shownKeys, ratedKeys: shownKeys, focusKey: shownKeys[0] },
      eoHeaders(),
    )
    expect(
      (await getFocus()).saved?.shown.map((option) =>
        option.citations ? option.citations.map(({ url }) => url) : null,
      ),
    ).toEqual([[DAY_AVENUE_URL], [housingUrl], null])
  })

  it('keeps links when one fact is sourced and drops them when neither is', async () => {
    await createOffice(RAN_ON)
    await createRatedIssue()
    const taxUrl = 'https://news.example.com/housing-trust-fund'
    vi.mocked(searchSpy()).mockResolvedValue(
      researched([DAY_AVENUE_URL, taxUrl]),
    )
    ratedWith([
      {
        id: 'p1',
        resident_interest: 'high',
        resident_interest_basis: 'local_sources',
        first_win: 'year_or_more',
        first_win_basis: 'estimate',
        source_urls: [DAY_AVENUE_URL],
        recap_line: 'slowing the traffic on Day Avenue',
      },
      {
        id: 'p2',
        resident_interest: 'low',
        resident_interest_basis: 'estimate',
        first_win: 'months',
        first_win_basis: 'estimate',
        // Named a page the research did fetch, but as neither fact's basis.
        source_urls: [taxUrl],
        recap_line: 'housing people can afford',
      },
    ])

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(
      (await ranOnRows()).map(({ firstWinSource, focusCitationUrls }) => ({
        firstWinSource,
        focusCitationUrls,
      })),
    ).toEqual([
      { firstWinSource: 'estimate', focusCitationUrls: [DAY_AVENUE_URL] },
      { firstWinSource: 'estimate', focusCitationUrls: [] },
    ])
  })

  it('cites a rated community issue with the sources its own rating named', async () => {
    await createOffice([])
    const unratedIssue = (title: string, rank: number) =>
      service.prisma.communityIssue.create({
        data: {
          organizationSlug: eoOrgSlug,
          list: CommunityIssueList.top_community,
          category: CommunityIssueCategory.health_and_human_services,
          priority: CommunityIssuePriority.medium,
          title,
          summary: `${title} summary.`,
          rank,
          lastRefreshedRunId: 'run-1',
        },
      })
    const issue = await unratedIssue('The nicotine policy', 1)
    const invented = await unratedIssue('The budget vote', 2)
    const nicotineUrl = 'https://news.example.com/nicotine-hearing'
    const unrelatedUrl = 'https://news.example.com/board-agenda'
    vi.mocked(searchSpy()).mockResolvedValue(
      researched([nicotineUrl, unrelatedUrl]),
    )
    ratedWith([
      {
        id: 'c1',
        resident_interest: 'high',
        resident_interest_basis: 'local_sources',
        first_win: 'months',
        first_win_basis: 'local_sources',
        source_urls: [nicotineUrl, unrelatedUrl],
        recap_line: 'the nicotine policy',
      },
      {
        id: 'c2',
        resident_interest: 'low',
        resident_interest_basis: 'estimate',
        first_win: 'weeks',
        first_win_basis: 'local_sources',
        // Claims a page the research never fetched: an estimate, no link.
        source_urls: ['https://news.example.com/never-fetched'],
        recap_line: 'the budget vote',
      },
    ])

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    const rowOf = async (id: string) =>
      service.prisma.communityIssue.findUniqueOrThrow({ where: { id } })
    expect(await rowOf(issue.id)).toMatchObject({
      firstWin: 'months',
      firstWinSource: 'local_sources',
      focusCitationUrls: [nicotineUrl, unrelatedUrl],
    })
    expect(await rowOf(invented.id)).toMatchObject({
      firstWin: 'weeks',
      firstWinSource: 'estimate',
      focusCitationUrls: [],
    })
    const options = (await getFocus()).options
    expect(options[0]).toEqual({
      key: issue.id,
      kind: 'community',
      title: 'The nicotine policy',
      description: 'The nicotine policy summary.',
      residentInterest: 'medium',
      firstWin: 'months',
      recapLine: 'the nicotine policy',
      citations: [
        { url: nicotineUrl, label: 'news.example.com' },
        { url: unrelatedUrl, label: 'news.example.com' },
      ],
    })
    expect(options[1]).toEqual({
      key: invented.id,
      kind: 'community',
      title: 'The budget vote',
      description: 'The budget vote summary.',
      residentInterest: 'medium',
      firstWin: 'weeks',
      recapLine: 'the budget vote',
    })
  })

  it('searches once: a second start finds nothing left to rate', async () => {
    await createOffice(RAN_ON)
    await createRatedIssue()

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()
    await service.prisma.$executeRaw`
      DELETE FROM pgboss.job WHERE name = 'communityIssueOnboarding'`
    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(dispatchSpy()).toHaveBeenCalledTimes(2)
    expect(searchSpy()).toHaveBeenCalledTimes(1)
  })

  it('does not search for an office that did not come from a win', async () => {
    await createOffice(null)
    await createRatedIssue()
    await service.prisma.priority.create({
      data: {
        electedOfficeId: eoId,
        title: 'Library hours',
        description: 'Open on Sundays',
        source: PrioritySource.user_stated,
      },
    })

    await service.client.post(START_PATH, {}, eoHeaders())
    await service.jobs.settle()

    expect(searchSpy()).not.toHaveBeenCalled()
    expect(dispatchSpy()).toHaveBeenCalledTimes(1)
    expect((await getFocus()).options[0]).toMatchObject({
      title: 'Library hours',
      residentInterest: null,
      firstWin: null,
    })
  })
})
