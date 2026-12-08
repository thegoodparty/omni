import {
  AgentRunStatus,
  CommunityIssueCategory,
  CommunityIssueList,
  CommunityIssuePriority,
  DashboardCardType,
} from '../generated/prisma'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest'
import { EVENTS } from '@/vendors/segment/segment.types'
import { useTestService } from '@/test-service'
// Imported after useTestService: analytics.service sits on a circular import
// chain (analytics -> users -> campaigns -> analytics) and must not be the
// first app-graph module evaluated, or Nest sees an undefined DI token.
import { AnalyticsService } from '@/analytics/analytics.service'
import { CommunityIssueService } from './services/communityIssue.service'

const service = useTestService()

// ── helpers ──────────────────────────────────────────────────────────────────

const ORG = 'test-org-ci'

const seedOrg = async (slug = ORG) => {
  await service.prisma.organization.upsert({
    where: { slug },
    create: { slug, ownerId: service.user.id },
    update: {},
  })
}

const seedRun = async (
  orgSlug: string,
  agentName: 'top_community_issues' | 'trending_issues',
) =>
  service.prisma.agentRun.create({
    data: {
      organizationSlug: orgSlug,
      agentName,
      status: AgentRunStatus.running,
      manifest: {},
      shapeHash: 'fixture',
      input: { organizationSlug: orgSlug },
    },
  })

const makeSource = (id: string) => ({
  id,
  name: 'Test Source',
  retrieved_at: '2026-01-01T00:00:00Z',
  retrieved_text_or_snapshot: 'content',
  source_type: 'news',
})

const makeIssue = (rank: number, overrides: Record<string, unknown> = {}) => ({
  category: 'public_safety',
  rank,
  priority: 'high',
  title: `Issue ${rank}`,
  summary: `Summary for issue ${rank}.`,
  detail: {
    sources: [makeSource('src-1')],
    overview: { source_ids: ['src-1'], summary: 'Overview.' },
  },
  ...overrides,
})

const makeArtifact = (
  orgSlug: string,
  runId: string,
  issues: unknown[] = [makeIssue(1)],
  list: 'top_community' | 'trending' = 'top_community',
) => ({
  schema_version: 1,
  list,
  organization_slug: orgSlug,
  generated_for_run_id: runId,
  data_quality: 'ok',
  issues,
})

const ingest = async (
  type: 'top_community_issues' | 'trending_issues',
  list: 'top_community' | 'trending',
  issues: unknown[],
  options: {
    artifactOrg?: string
    artifactRunId?: string
  } = {},
) => {
  const run = await seedRun(ORG, type)
  await service.app
    .get(CommunityIssueService)
    .ingestAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      makeArtifact(
        options.artifactOrg ?? ORG,
        options.artifactRunId ?? run.id,
        issues,
        list,
      ),
    )
  await service.prisma.agentRun.update({
    where: { id: run.id },
    data: { status: AgentRunStatus.completed },
  })
  return run
}

// ── setup ─────────────────────────────────────────────────────────────────────

beforeEach(async () => {
  await seedOrg()
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ── tests ─────────────────────────────────────────────────────────────────────

describe('CommunityIssueService.ingestAgentArtifact', () => {
  it('creates new issues from a valid artifact', async () => {
    const run = await ingest('top_community_issues', 'top_community', [
      makeIssue(1),
      makeIssue(2),
    ])

    const rows = await service.prisma.communityIssue.findMany({
      where: { organizationSlug: ORG },
      orderBy: { rank: 'asc' },
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]?.rank).toBe(1)
    expect(rows[1]?.rank).toBe(2)
    expect(rows[0]?.lastRefreshedRunId).toBe(run.id)
    expect(rows[0]?.archivedAt).toBeNull()
    expect(rows[0]?.list).toBe(CommunityIssueList.top_community)
    expect(rows[0]?.category).toBe(CommunityIssueCategory.public_safety)
    expect(rows[0]?.priority).toBe(CommunityIssuePriority.high)
  })

  it('persists only the valid issues when some fail validation', async () => {
    await ingest('top_community_issues', 'top_community', [
      makeIssue(1), // valid → persisted
      makeIssue(2, { category: 'bogus_category' }), // invalid → dropped
    ])

    const rows = await service.prisma.communityIssue.findMany({
      where: { organizationSlug: ORG },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.rank).toBe(1)
  })

  it('updates an issue with a matching existing_issue_id', async () => {
    const existing = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.low,
        title: 'Old Title',
        summary: 'Old summary.',
        rank: 5,
      },
    })

    const run = await ingest('top_community_issues', 'top_community', [
      makeIssue(1, {
        existing_issue_id: existing.id,
        title: 'Updated Title',
        priority: 'high',
        category: 'education',
      }),
    ])

    const row = await service.prisma.communityIssue.findUnique({
      where: { id: existing.id },
    })
    expect(row?.title).toBe('Updated Title')
    expect(row?.rank).toBe(1)
    expect(row?.lastRefreshedRunId).toBe(run.id)
    expect(row?.priority).toBe(CommunityIssuePriority.high)
    expect(row?.category).toBe(CommunityIssueCategory.education)
  })

  it('archives active rows absent from the new result', async () => {
    const toKeep = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.high,
        title: 'Kept',
        summary: 'stays.',
      },
    })
    const toArchive = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.education,
        priority: CommunityIssuePriority.low,
        title: 'Gone',
        summary: 'gets archived.',
      },
    })

    await ingest('top_community_issues', 'top_community', [
      makeIssue(1, { existing_issue_id: toKeep.id }),
    ])

    const kept = await service.prisma.communityIssue.findUnique({
      where: { id: toKeep.id },
    })
    expect(kept?.archivedAt).toBeNull()

    const archived = await service.prisma.communityIssue.findUnique({
      where: { id: toArchive.id },
    })
    expect(archived?.archivedAt).not.toBeNull()
  })

  it('resurrects an archived row by clearing archivedAt', async () => {
    const archived = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.low,
        title: 'Archived Issue',
        summary: 'was archived.',
        archivedAt: new Date('2025-01-01'),
      },
    })

    await ingest('top_community_issues', 'top_community', [
      makeIssue(1, {
        existing_issue_id: archived.id,
        title: 'Resurrected Issue',
      }),
    ])

    const row = await service.prisma.communityIssue.findUnique({
      where: { id: archived.id },
    })
    expect(row?.archivedAt).toBeNull()
    expect(row?.title).toBe('Resurrected Issue')
  })

  it('keeps a dismissed row dismissed when a refresh carries it', async () => {
    const dismissedAt = new Date('2026-12-01')
    const dismissed = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.low,
        title: 'Dismissed Issue',
        summary: 'was dismissed.',
        dismissedAt,
      },
    })

    await ingest('top_community_issues', 'top_community', [
      makeIssue(1, { existing_issue_id: dismissed.id }),
    ])

    const row = await service.prisma.communityIssue.findUnique({
      where: { id: dismissed.id },
    })
    expect(row?.dismissedAt).toEqual(dismissedAt)
  })

  it('leaves a dismissed row live and dismissed when a refresh omits it', async () => {
    const dismissedAt = new Date('2026-12-01')
    const dismissed = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.low,
        title: 'Dismissed Issue',
        summary: 'was dismissed.',
        dismissedAt,
      },
    })

    await ingest('top_community_issues', 'top_community', [makeIssue(1)])

    const row = await service.prisma.communityIssue.findUnique({
      where: { id: dismissed.id },
    })
    expect(row).toMatchObject({ archivedAt: null, dismissedAt })
  })

  it('rejects the whole run when existing_issue_id belongs to a different org', async () => {
    const otherOrg = `other-org-${Date.now()}`
    await seedOrg(otherOrg)
    const foreignIssue = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: otherOrg,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.high,
        title: 'Foreign',
        summary: 'belongs to other org.',
      },
    })

    const priorIssue = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.education,
        priority: CommunityIssuePriority.low,
        title: 'Prior',
        summary: 'should be unchanged.',
        rank: 1,
      },
    })

    await ingest('top_community_issues', 'top_community', [
      makeIssue(1, { existing_issue_id: foreignIssue.id }),
    ])

    const unchanged = await service.prisma.communityIssue.findUnique({
      where: { id: priorIssue.id },
    })
    expect(unchanged?.lastRefreshedRunId).toBeNull()
    expect(unchanged?.archivedAt).toBeNull()
    expect(unchanged?.rank).toBe(1)
  })

  it('rejects the whole run when existing_issue_id belongs to the wrong list', async () => {
    const topIssue = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.high,
        title: 'Top Issue',
        summary: 'in top_community list.',
        rank: 1,
      },
    })

    await ingest('trending_issues', 'trending', [
      makeIssue(1, { existing_issue_id: topIssue.id }),
    ])

    const unchanged = await service.prisma.communityIssue.findUnique({
      where: { id: topIssue.id },
    })
    expect(unchanged?.lastRefreshedRunId).toBeNull()
    expect(unchanged?.archivedAt).toBeNull()
  })

  it('skips upsert when artifact org does not match run org', async () => {
    const prior = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.high,
        title: 'Prior',
        summary: 'prior.',
      },
    })

    await ingest('top_community_issues', 'top_community', [makeIssue(1)], {
      artifactOrg: 'different-org',
    })

    const unchanged = await service.prisma.communityIssue.findUnique({
      where: { id: prior.id },
    })
    expect(unchanged?.lastRefreshedRunId).toBeNull()
    expect(unchanged?.archivedAt).toBeNull()
  })

  it('skips upsert when artifact generated_for_run_id does not match run id', async () => {
    const prior = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.high,
        title: 'Prior',
        summary: 'prior.',
      },
    })

    await ingest('top_community_issues', 'top_community', [makeIssue(1)], {
      artifactRunId: 'completely-different-run-id',
    })

    const unchanged = await service.prisma.communityIssue.findUnique({
      where: { id: prior.id },
    })
    expect(unchanged?.lastRefreshedRunId).toBeNull()
    expect(unchanged?.archivedAt).toBeNull()
  })

  it('rejects an artifact with more than 10 issues — nothing changes', async () => {
    const prior = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.high,
        title: 'Prior',
        summary: 'prior.',
      },
    })

    const issues = Array.from({ length: 11 }, (_, i) =>
      makeIssue(i + 1, { title: `Issue ${i + 1}` }),
    )
    await ingest('top_community_issues', 'top_community', issues)

    const allRows = await service.prisma.communityIssue.findMany({
      where: { organizationSlug: ORG },
    })
    expect(allRows).toHaveLength(1)
    expect(allRows[0]?.id).toBe(prior.id)
    expect(allRows[0]?.lastRefreshedRunId).toBeNull()
  })

  it('rejects an artifact with an unknown category — nothing changes', async () => {
    const prior = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.high,
        title: 'Prior',
        summary: 'prior.',
      },
    })

    await ingest('top_community_issues', 'top_community', [
      makeIssue(1, { category: 'bogus_category' }),
    ])

    const row = await service.prisma.communityIssue.findUnique({
      where: { id: prior.id },
    })
    expect(row?.lastRefreshedRunId).toBeNull()
  })

  it('stamps rank and lastRefreshedRunId on all upserted rows', async () => {
    const run = await ingest('trending_issues', 'trending', [
      makeIssue(3),
      makeIssue(7),
    ])

    const rows = await service.prisma.communityIssue.findMany({
      where: { organizationSlug: ORG },
      orderBy: { rank: 'asc' },
    })
    expect(rows[0]?.rank).toBe(3)
    expect(rows[1]?.rank).toBe(7)
    expect(rows.every((r) => r.lastRefreshedRunId === run.id)).toBe(true)
    expect(rows[0]?.list).toBe(CommunityIssueList.trending)
  })

  it('writes nothing on a second delivery of the same run', async () => {
    const run = await seedRun(ORG, 'top_community_issues')
    const artifact = makeArtifact(ORG, run.id, [makeIssue(1)])
    const communityIssues = service.app.get(CommunityIssueService)

    await communityIssues.ingestAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      artifact,
    )
    await communityIssues.ingestAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      makeArtifact(ORG, run.id, [makeIssue(2, { title: 'Second pass' })]),
    )

    const rows = await service.prisma.communityIssue.findMany({
      where: { organizationSlug: ORG },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.title).toBe('Issue 1')
  })
})

describe('CommunityIssueService analytics events', () => {
  let keyCounter = 0
  let trackSpy: MockInstance

  const callsFor = (eventName: string) =>
    trackSpy.mock.calls.filter((c) => c[1] === eventName)

  const generate = async (
    type: 'top_community_issues' | 'trending_issues',
    list: 'top_community' | 'trending',
    issues: unknown[],
  ) => {
    keyCounter += 1
    return ingest(type, list, issues)
  }

  beforeEach(async () => {
    keyCounter = 0
    await service.prisma.electedOffice.create({
      data: { organizationSlug: ORG, userId: service.user.id },
    })
    trackSpy = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue(undefined as never)
  })

  it('fires Initial Issues Generated once, when the second list generates', async () => {
    await generate('top_community_issues', 'top_community', [makeIssue(1)])
    expect(
      callsFor(EVENTS.CommunityIssues.InitialIssuesGenerated),
    ).toHaveLength(0)
    expect(callsFor(EVENTS.CommunityIssues.TopIssuesRefreshed)).toHaveLength(0)

    await generate('trending_issues', 'trending', [makeIssue(1)])
    const initial = callsFor(EVENTS.CommunityIssues.InitialIssuesGenerated)
    expect(initial).toHaveLength(1)
    expect(initial[0]?.[0]).toBe(service.user.id)
    expect(initial[0]?.[2]).toMatchObject({
      topIssueCount: 1,
      trendingIssueCount: 1,
      topIssue1Title: 'Issue 1',
      topIssue1Summary: 'Summary for issue 1.',
      topIssue1Priority: 'high',
      topIssue1ShortTitle: 'Issue 1',
      topIssue1Teaser: 'Summary for issue 1.',
      trendingIssue1ShortTitle: 'Issue 1',
      leadIssueTitle: 'Issue 1',
      leadIssueTeaser: 'Summary for issue 1.',
      trendingIssue1Title: 'Issue 1',
      trendingIssue1Priority: 'high',
    })
    expect(
      callsFor(EVENTS.CommunityIssues.TrendingIssuesRefreshed),
    ).toHaveLength(0)
  })

  it('fires Top Issues Refreshed (not Initial Issues Generated) on a later top refresh', async () => {
    await generate('top_community_issues', 'top_community', [makeIssue(1)])
    await generate('trending_issues', 'trending', [makeIssue(1)])
    trackSpy.mockClear()

    await generate('top_community_issues', 'top_community', [makeIssue(2)])
    expect(
      callsFor(EVENTS.CommunityIssues.InitialIssuesGenerated),
    ).toHaveLength(0)
    const refreshed = callsFor(EVENTS.CommunityIssues.TopIssuesRefreshed)
    expect(refreshed).toHaveLength(1)
    expect(refreshed[0]?.[2]).toMatchObject({
      topIssueCount: 1,
      trendingIssueCount: 1,
      topIssue1Title: 'Issue 2',
      topIssue1Priority: 'high',
      leadIssueTitle: 'Issue 2',
    })
    expect(
      callsFor(EVENTS.CommunityIssues.TrendingIssuesRefreshed),
    ).toHaveLength(0)
  })

  it('leaves a dismissed issue out of the refresh email', async () => {
    await generate('top_community_issues', 'top_community', [makeIssue(1)])
    await generate('trending_issues', 'trending', [makeIssue(1)])
    await service.prisma.communityIssue.updateMany({
      where: { organizationSlug: ORG, list: CommunityIssueList.top_community },
      data: { dismissedAt: new Date() },
    })
    trackSpy.mockClear()

    await generate('top_community_issues', 'top_community', [makeIssue(2)])
    const refreshed = callsFor(EVENTS.CommunityIssues.TopIssuesRefreshed)
    expect(refreshed[0]?.[2]).toMatchObject({
      topIssueCount: 1,
      topIssue1Title: 'Issue 2',
      leadIssueTitle: 'Issue 2',
    })
  })

  it('fires Trending Issues Refreshed (not Top Issues Refreshed) on a later trending refresh', async () => {
    await generate('top_community_issues', 'top_community', [makeIssue(1)])
    await generate('trending_issues', 'trending', [makeIssue(1)])
    trackSpy.mockClear()

    await generate('trending_issues', 'trending', [
      makeIssue(2, { title: 'New Trending Issue' }),
    ])
    const refreshed = callsFor(EVENTS.CommunityIssues.TrendingIssuesRefreshed)
    expect(refreshed).toHaveLength(1)
    expect(refreshed[0]?.[2]).toMatchObject({
      topIssueCount: 1,
      trendingIssueCount: 1,
      trendingIssue1Title: 'New Trending Issue',
    })
    expect(callsFor(EVENTS.CommunityIssues.TopIssuesRefreshed)).toHaveLength(0)
  })

  it('treats the first run after onboarding starter issues as the first generation', async () => {
    const starter = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.high,
        title: 'Starter issue',
        summary: 'From onboarding.',
        rank: 1,
      },
    })

    await generate('trending_issues', 'trending', [makeIssue(1)])
    expect(
      callsFor(EVENTS.CommunityIssues.InitialIssuesGenerated),
    ).toHaveLength(0)

    await generate('top_community_issues', 'top_community', [
      makeIssue(1, { existing_issue_id: starter.id }),
    ])
    expect(
      callsFor(EVENTS.CommunityIssues.InitialIssuesGenerated),
    ).toHaveLength(1)
    expect(callsFor(EVENTS.CommunityIssues.TopIssuesRefreshed)).toHaveLength(0)
  })

  it('does not fire Initial Issues Generated when the other list has no live issues', async () => {
    // Trending generates, then empties (the AI returns no issues, archiving
    // all rows). Top then has its first generation: the org has "ever
    // generated" both lists, but trending currently shows zero live issues —
    // so no event, to avoid an email with an empty section.
    await generate('trending_issues', 'trending', [makeIssue(1)])
    await generate('trending_issues', 'trending', [])
    await generate('top_community_issues', 'top_community', [makeIssue(1)])
    expect(
      callsFor(EVENTS.CommunityIssues.InitialIssuesGenerated),
    ).toHaveLength(0)
  })

  it('refreshes the existing top issue and still fires Top Issues Refreshed', async () => {
    const existing = await service.prisma.communityIssue.create({
      data: {
        organizationSlug: ORG,
        list: CommunityIssueList.top_community,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.low,
        title: 'Pothole backlog',
        summary: 'Crews are behind on road repairs.',
        rank: 1,
        lastRefreshedRunId: 'earlier-run',
      },
    })
    await generate('trending_issues', 'trending', [makeIssue(1)])
    trackSpy.mockClear()

    await generate('top_community_issues', 'top_community', [
      makeIssue(1, {
        existing_issue_id: existing.id,
        priority: 'high',
        title: 'Pothole backlog',
        summary: 'Crews are behind on road repairs.',
      }),
    ])

    const refreshed = callsFor(EVENTS.CommunityIssues.TopIssuesRefreshed)
    expect(refreshed).toHaveLength(1)
    expect(refreshed[0]?.[2]).toMatchObject({
      topIssueCount: 1,
      trendingIssueCount: 1,
      topIssue1Title: 'Pothole backlog',
      topIssue1Priority: 'high',
    })
  })
})

describe('CommunityIssueService dashboard task cards', () => {
  let keyCounter = 0

  const generate = async (
    type: 'top_community_issues' | 'trending_issues',
    list: 'top_community' | 'trending',
    issues: unknown[],
  ) => {
    keyCounter += 1
    return ingest(type, list, issues)
  }

  const cards = () =>
    service.prisma.dashboardCard.findMany({
      where: {
        electedOfficeId: eo.id,
        type: DashboardCardType.community_issue,
      },
    })

  let eo: { id: string }

  beforeEach(async () => {
    keyCounter = 0
    eo = await service.prisma.electedOffice.create({
      data: { organizationSlug: ORG, userId: service.user.id },
    })
  })

  it('creates no cards on a list first-ever generation', async () => {
    await generate('top_community_issues', 'top_community', [
      makeIssue(1),
      makeIssue(2),
    ])
    expect(await cards()).toHaveLength(0)
  })

  it('creates one card per new issue on a later run', async () => {
    await generate('top_community_issues', 'top_community', [makeIssue(1)])

    await generate('top_community_issues', 'top_community', [
      makeIssue(2, { title: 'Broken streetlights' }),
    ])

    const created = await cards()
    expect(created).toHaveLength(1)
    const issue = await service.prisma.communityIssue.findFirstOrThrow({
      where: { organizationSlug: ORG, title: 'Broken streetlights' },
    })
    expect(created[0]).toMatchObject({
      title: 'Broken streetlights',
      summary: 'Summary for issue 2.',
      ctaLabel: 'View issue',
      ctaHref: `/dashboard/community-issues/${issue.id}`,
      sourceExternalId: issue.id,
      sourceItemId: null,
    })
  })

  it('creates no card when a later run only refreshes existing issues', async () => {
    await generate('top_community_issues', 'top_community', [makeIssue(1)])
    const existing = await service.prisma.communityIssue.findFirstOrThrow({
      where: { organizationSlug: ORG },
    })

    await generate('top_community_issues', 'top_community', [
      makeIssue(1, {
        existing_issue_id: existing.id,
        title: 'Refreshed title',
      }),
    ])

    expect(await cards()).toHaveLength(0)
  })
})
