import { useTestService } from '@/test-service'
import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it } from 'vitest'
import { v7 as uuidv7 } from 'uuid'
import type { OnboardingPriorityOptions } from '@goodparty_org/contracts'
import { CommunityIssueDispatchService } from '@/communityIssues/services/communityIssueDispatch.service'
import {
  CommunityIssueCategory,
  CommunityIssueList,
  CommunityIssuePriority,
  PrioritySource,
} from '@/generated/prisma'

const service = useTestService()

const PATH = '/v1/priorities/onboarding'

let eoId: string
let eoOrgSlug: string

const eoHeaders = () => ({ headers: { 'x-organization-slug': eoOrgSlug } })

const createIssue = (title: string, rank: number) =>
  service.prisma.communityIssue.create({
    data: {
      organizationSlug: eoOrgSlug,
      list: CommunityIssueList.top_community,
      category: CommunityIssueCategory.housing_and_development,
      priority: CommunityIssuePriority.high,
      title,
      summary: `${title} summary`,
      rank,
    },
  })

const activeTitles = async () =>
  (
    await service.prisma.priority.findMany({
      where: { electedOfficeId: eoId, archivedAt: null },
      orderBy: { title: 'asc' },
    })
  ).map((row) => row.title)

beforeEach(async () => {
  eoId = uuidv7()
  eoOrgSlug = `eo-${eoId}`
  await service.prisma.organization.create({
    data: { slug: eoOrgSlug, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: { id: eoId, userId: service.user.id, organizationSlug: eoOrgSlug },
  })
})

describe('serve onboarding priorities', () => {
  it('offers campaign issues and the top 3 community issues', async () => {
    await service.prisma.priority.create({
      data: {
        electedOfficeId: eoId,
        title: 'Fix the roads',
        description: 'Repave Main St',
        source: PrioritySource.win_import,
      },
    })
    await createIssue('Housing costs', 1)
    await createIssue('Traffic', 2)
    await createIssue('Parks', 3)
    await createIssue('Noise', 4)

    const res = await service.client.get<OnboardingPriorityOptions>(
      PATH,
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(
      res.data.options.map(({ kind, title, selected }) => ({
        kind,
        title,
        selected,
      })),
    ).toEqual([
      { kind: 'ran_on', title: 'Fix the roads', selected: true },
      { kind: 'community', title: 'Housing costs', selected: false },
      { kind: 'community', title: 'Traffic', selected: false },
      { kind: 'community', title: 'Parks', selected: false },
    ])
  })

  it('cites a starter community issue and leaves a full run detail uncited', async () => {
    await service.prisma.communityIssue.create({
      data: {
        organizationSlug: eoOrgSlug,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.housing_and_development,
        priority: CommunityIssuePriority.high,
        title: 'Starter issue',
        summary: 'Starter summary.',
        rank: 1,
        detail: {
          sources: [
            {
              id: 's1',
              name: 'Starter source',
              url: 'https://news.example.com/starter',
              retrieved_at: '2026-12-10T00:00:00Z',
              retrieved_text_or_snapshot: 'Starter summary.',
              source_type: 'news',
            },
          ],
          overview: { source_ids: ['s1'], summary: 'Starter summary.' },
        },
      },
    })
    await service.prisma.communityIssue.create({
      data: {
        organizationSlug: eoOrgSlug,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.housing_and_development,
        priority: CommunityIssuePriority.high,
        title: 'Full run issue',
        summary: 'Full run summary.',
        rank: 2,
        lastRefreshedRunId: 'run-1',
        detail: {
          sources: [
            {
              id: 's1',
              name: 'Full run source',
              url: 'https://news.example.com/full-run',
              retrieved_at: '2026-12-10T00:00:00Z',
              retrieved_text_or_snapshot: 'Full run summary.',
              source_type: 'news',
            },
          ],
          overview: { source_ids: ['s1'], summary: 'Full run summary.' },
        },
      },
    })

    const res = await service.client.get<OnboardingPriorityOptions>(
      PATH,
      eoHeaders(),
    )

    expect(
      res.data.options.map(({ title, citations }) => ({ title, citations })),
    ).toEqual([
      {
        title: 'Starter issue',
        citations: [
          {
            url: 'https://news.example.com/starter',
            label: 'news.example.com',
          },
        ],
      },
      { title: 'Full run issue', citations: undefined },
    ])
  })

  it('does not offer a community issue the official dismissed', async () => {
    const dismissed = await createIssue('Not mine', 1)
    await service.prisma.communityIssue.update({
      where: { id: dismissed.id },
      data: { dismissedAt: new Date() },
    })
    await createIssue('Housing costs', 1)

    const res = await service.client.get<OnboardingPriorityOptions>(
      PATH,
      eoHeaders(),
    )

    expect(res.data.options.map(({ title }) => title)).toEqual([
      'Housing costs',
    ])
  })

  it('reports the queued onboarding search until the queue lets the job go', async () => {
    const electedOffice = await service.prisma.electedOffice.findFirstOrThrow({
      where: { id: eoId },
    })
    // This app runs no workers, so the job stays where the start put it.
    await service.app
      .get(CommunityIssueDispatchService)
      .queueOnboardingStart(electedOffice)

    const queued = await service.client.get<OnboardingPriorityOptions>(
      PATH,
      eoHeaders(),
    )
    expect(queued.status).toBe(HttpStatus.OK)
    expect(queued.data).toMatchObject({ options: [], searchPending: true })

    // What pg-boss's maintenance pass does a minute after a job settles.
    await service.prisma.$executeRaw`
      DELETE FROM pgboss.job WHERE name = 'communityIssueOnboarding'`

    const over = await service.client.get<OnboardingPriorityOptions>(
      PATH,
      eoHeaders(),
    )
    expect(over.data.searchPending).toBe(false)
  })

  it.each([
    ['created', true],
    ['retry', true],
    ['active', true],
    ['completed', false],
    ['failed', false],
    ['cancelled', false],
  ])('reads a %s search as pending=%s', async (state, pending) => {
    const electedOffice = await service.prisma.electedOffice.findFirstOrThrow({
      where: { id: eoId },
    })
    await service.app
      .get(CommunityIssueDispatchService)
      .queueOnboardingStart(electedOffice)
    await service.prisma.$executeRawUnsafe(
      `UPDATE pgboss.job SET state = '${state}'::pgboss.job_state WHERE name = 'communityIssueOnboarding'`,
    )

    const res = await service.client.get<OnboardingPriorityOptions>(
      PATH,
      eoHeaders(),
    )

    expect(res.data.searchPending).toBe(pending)
  })

  it('saves the picked issues and keeps every campaign issue', async () => {
    await service.prisma.priority.create({
      data: {
        electedOfficeId: eoId,
        title: 'Fix the roads',
        description: 'Repave Main St',
        source: PrioritySource.win_import,
      },
    })
    await service.prisma.priority.create({
      data: {
        electedOfficeId: eoId,
        title: 'Lower taxes',
        description: '',
        source: PrioritySource.win_import,
      },
    })
    const housing = await createIssue('Housing costs', 1)
    await createIssue('Traffic', 2)

    const res = await service.client.put(
      PATH,
      {
        shownKeys: [housing.id],
        selectedKeys: [housing.id],
        other: [{ title: 'Library hours', description: 'Open on Sundays' }],
      },
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect(await activeTitles()).toEqual([
      'Fix the roads',
      'Housing costs',
      'Library hours',
      'Lower taxes',
    ])
    const fromIssue = await service.prisma.priority.findFirst({
      where: { sourceCommunityIssueId: housing.id },
    })
    expect(fromIssue?.source).toBe(PrioritySource.community_issue)
  })

  it('reconciles a second save after the official goes back', async () => {
    await service.prisma.priority.create({
      data: {
        electedOfficeId: eoId,
        title: 'Fix the roads',
        description: '',
        source: PrioritySource.win_import,
      },
    })
    const housing = await createIssue('Housing costs', 1)

    await service.client.put(
      PATH,
      {
        shownKeys: [housing.id],
        selectedKeys: [housing.id],
        other: [{ title: 'Library hours', description: 'Open on Sundays' }],
      },
      eoHeaders(),
    )
    const after = await service.client.get<OnboardingPriorityOptions>(
      PATH,
      eoHeaders(),
    )
    const library = after.data.options.find((o) => o.kind === 'other')
    expect(library).toMatchObject({
      title: 'Library hours',
      description: 'Open on Sundays',
    })

    await service.client.put(
      PATH,
      {
        shownKeys: after.data.options.map((o) => o.key),
        selectedKeys: [library?.key ?? ''],
        other: [],
      },
      eoHeaders(),
    )

    expect(await activeTitles()).toEqual(['Fix the roads', 'Library hours'])
  })

  it('does not offer a campaign issue removed from the Priorities page', async () => {
    await service.prisma.priority.create({
      data: {
        electedOfficeId: eoId,
        title: 'Fix the roads',
        description: '',
        source: PrioritySource.win_import,
        archivedAt: new Date(),
      },
    })

    const res = await service.client.get<OnboardingPriorityOptions>(
      PATH,
      eoHeaders(),
    )

    expect(res.data.options).toEqual([])
  })

  it('rejects a typed issue without a reason', async () => {
    const res = await service.client.put(
      PATH,
      {
        shownKeys: [],
        selectedKeys: [],
        other: [{ title: 'Library hours', description: ' ' }],
      },
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(await activeTitles()).toEqual([])
  })

  it('does not duplicate a typed issue that is already a priority', async () => {
    await service.client.put(
      PATH,
      {
        shownKeys: [],
        selectedKeys: [],
        other: [
          { title: 'Library hours', description: 'Open on Sundays' },
          { title: 'library hours ', description: 'Again' },
        ],
      },
      eoHeaders(),
    )

    expect(await activeTitles()).toEqual(['Library hours'])
  })

  it('archives nothing the official was not shown', async () => {
    const housing = await createIssue('Housing costs', 1)
    await service.client.put(
      PATH,
      {
        shownKeys: [housing.id],
        selectedKeys: [housing.id],
        other: [{ title: 'Library hours', description: 'Open on Sundays' }],
      },
      eoHeaders(),
    )

    const res = await service.client.put(
      PATH,
      {
        shownKeys: [],
        selectedKeys: [],
        other: [{ title: 'Park lighting', description: 'Safer at night' }],
      },
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect(await activeTitles()).toEqual([
      'Housing costs',
      'Library hours',
      'Park lighting',
    ])
  })
})
