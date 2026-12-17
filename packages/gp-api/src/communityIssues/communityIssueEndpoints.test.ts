import { AgentsService } from '@/agents/agents.service'
import { useTestService } from '@/test-service'
import { BadGatewayException, HttpStatus } from '@nestjs/common'
import { subDays } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { v7 as uuidv7 } from 'uuid'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import {
  AgentRunStatus,
  CommunityIssueCategory,
  CommunityIssueList,
  CommunityIssuePriority,
} from '../generated/prisma'

const service = useTestService()

const BASE = '/v1/community-issues'

let eoId: string
let eoOrgSlug: string

const eoHeaders = () => ({
  headers: { 'x-organization-slug': eoOrgSlug },
})

const seedElectedOffice = async () => {
  eoId = uuidv7()
  eoOrgSlug = `eo-ci-${eoId}`
  await service.prisma.organization.create({
    data: { slug: eoOrgSlug, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: { id: eoId, userId: service.user.id, organizationSlug: eoOrgSlug },
  })
}

const seedIssue = (
  overrides: Partial<{
    list: CommunityIssueList
    rank: number | null
    archivedAt: Date | null
    organizationSlug: string
    lastRefreshedRunId: string
  }> = {},
) =>
  service.prisma.communityIssue.create({
    data: {
      organizationSlug: overrides.organizationSlug ?? eoOrgSlug,
      list: overrides.list ?? CommunityIssueList.top_community,
      category: CommunityIssueCategory.public_safety,
      priority: CommunityIssuePriority.high,
      title: 'Road Maintenance',
      summary: 'Roads need fixing.',
      detail: { overview: { summary: 'ok' }, sources: [] },
      rank: overrides.rank ?? 1,
      archivedAt: overrides.archivedAt ?? null,
      lastRefreshedRunId: overrides.lastRefreshedRunId ?? null,
    },
  })

const seedAgentRun = (
  agentName: 'top_community_issues' | 'trending_issues',
  status: AgentRunStatus,
) =>
  service.prisma.agentRun.create({
    data: {
      organizationSlug: eoOrgSlug,
      agentName,
      status,
      manifest: {},
      shapeHash: 'fixture',
      input: { organizationSlug: eoOrgSlug },
    },
  })

beforeEach(async () => {
  await seedElectedOffice()
})

describe('GET /v1/community-issues', () => {
  it('cites starter issue URLs and does not expose full run detail URLs', async () => {
    const starter = await seedIssue()
    await service.prisma.communityIssue.update({
      where: { id: starter.id },
      data: {
        detail: {
          overview: { summary: 'ok', source_ids: ['s1'] },
          sources: [
            {
              id: 's1',
              name: 'Starter source',
              url: 'https://news.example.com/starter',
              retrieved_at: '2026-12-10T00:00:00Z',
              retrieved_text_or_snapshot: 'ok',
              source_type: 'news',
            },
          ],
        },
      },
    })
    const full = await seedIssue({ rank: 2, lastRefreshedRunId: 'run-1' })
    await service.prisma.communityIssue.update({
      where: { id: full.id },
      data: {
        detail: {
          overview: { summary: 'ok', source_ids: ['s1'] },
          sources: [
            {
              id: 's1',
              name: 'Full run source',
              url: 'https://news.example.com/full-run',
              retrieved_at: '2026-12-10T00:00:00Z',
              retrieved_text_or_snapshot: 'ok',
              source_type: 'news',
            },
          ],
        },
      },
    })

    const res = await service.client.get<{
      issues: { id: string; citations?: { url: string }[] }[]
    }>(`${BASE}?list=top_community`, eoHeaders())

    expect(
      res.data.issues.map(({ id, citations }) => ({ id, citations })),
    ).toEqual([
      {
        id: starter.id,
        citations: [
          {
            url: 'https://news.example.com/starter',
            label: 'news.example.com',
          },
        ],
      },
      { id: full.id, citations: undefined },
    ])
  })

  it(
    'returns only active issues for the caller org + list, ordered by rank ASC' +
      ' with correct prioritized flag',
    async () => {
      const issue1 = await seedIssue({ rank: 2 })
      const issue2 = await seedIssue({ rank: 1 })
      const archived = await seedIssue({
        rank: 3,
        archivedAt: new Date('2025-01-01'),
      })

      await service.prisma.priority.create({
        data: {
          electedOfficeId: eoId,
          title: 'prio',
          description: 'desc',
          source: 'community_issue',
          sourceCommunityIssueId: issue1.id,
        },
      })

      await seedAgentRun('top_community_issues', AgentRunStatus.completed)

      const res = await service.client.get<{
        issues: {
          id: string
          rank: number
          prioritized: boolean
        }[]
        refresh: {
          status: string
          lastCompletedAt: string | null
        }
      }>(`${BASE}?list=top_community`, eoHeaders())

      expect(res.status).toBe(HttpStatus.OK)
      const ids = res.data.issues.map((i) => i.id)
      expect(ids).not.toContain(archived.id)
      expect(ids[0]).toBe(issue2.id)
      expect(ids[1]).toBe(issue1.id)

      const p1 = res.data.issues.find((i) => i.id === issue1.id)
      const p2 = res.data.issues.find((i) => i.id === issue2.id)
      expect(p1?.prioritized).toBe(true)
      expect(p2?.prioritized).toBe(false)

      expect(res.data.refresh.status).toBe('completed')
      expect(typeof res.data.refresh.lastCompletedAt).toBe('string')
    },
  )

  it('returns refresh.status=running when no AgentRun exists yet', async () => {
    await seedIssue()

    const res = await service.client.get<{
      refresh: { status: string; lastCompletedAt: string | null }
    }>(`${BASE}?list=top_community`, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.refresh.status).toBe('running')
    expect(res.data.refresh.lastCompletedAt).toBeNull()
  })

  it(
    'refresh.status reflects the latest AgentRun status;' +
      ' lastCompletedAt is ISO string from completed run updatedAt',
    async () => {
      await seedIssue()

      const completed = await seedAgentRun(
        'top_community_issues',
        AgentRunStatus.completed,
      )
      await seedAgentRun('top_community_issues', AgentRunStatus.running)

      const res = await service.client.get<{
        refresh: { status: string; lastCompletedAt: string | null }
      }>(`${BASE}?list=top_community`, eoHeaders())

      expect(res.status).toBe(HttpStatus.OK)
      expect(res.data.refresh.status).toBe('running')
      expect(res.data.refresh.lastCompletedAt).toBe(
        completed.updatedAt.toISOString(),
      )
    },
  )

  it('reports a stale non-terminal run as failed, not running', async () => {
    await seedIssue()

    await service.prisma.agentRun.create({
      data: {
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: eoOrgSlug,
        agentName: 'top_community_issues',
        status: AgentRunStatus.running,
        createdAt: new Date('2020-01-01'),
      },
    })

    const res = await service.client.get<{
      refresh: { status: string; lastCompletedAt: string | null }
    }>(`${BASE}?list=top_community`, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.refresh.status).toBe('failed')
  })
})

describe('GET /v1/community-issues — trending refresh on the gp-api engine', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const seedAgentRun = (status: AgentRunStatus) =>
    service.prisma.agentRun.create({
      data: {
        agentName: 'trending_issues',
        organizationSlug: eoOrgSlug,
        status,
        manifest: {},
        shapeHash: 'a-shape',
        input: { organizationSlug: eoOrgSlug },
      },
    })

  const seedTrendingIssueRefreshedDaysAgo = async (daysAgo: number) => {
    const issue = await seedIssue({
      list: CommunityIssueList.trending,
      lastRefreshedRunId: 'an-earlier-run',
    })
    // @updatedAt is Prisma-managed, so backdate the ingest via raw SQL.
    await service.prisma.$executeRaw`
      UPDATE community_issue
      SET updated_at = ${subDays(new Date(), daysAgo)}
      WHERE id = ${issue.id}
    `
    return service.prisma.communityIssue.findFirstOrThrow({
      where: { id: issue.id },
    })
  }

  it('reports completed at the newest trending row when the org has no AgentRun', async () => {
    const refreshed = await seedTrendingIssueRefreshedDaysAgo(1)

    const res = await service.client.get<{
      refresh: { status: string; lastCompletedAt: string | null }
    }>(`${BASE}?list=trending`, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.refresh.status).toBe('completed')
    expect(res.data.refresh.lastCompletedAt).toBe(
      refreshed.updatedAt.toISOString(),
    )
  })

  it('reports running when the org has no trending rows and no AgentRun', async () => {
    const res = await service.client.get<{
      refresh: { status: string; lastCompletedAt: string | null }
    }>(`${BASE}?list=trending`, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.refresh.status).toBe('running')
    expect(res.data.refresh.lastCompletedAt).toBeNull()
  })

  it('lets a completed AgentRun decide lastCompletedAt once the org has one', async () => {
    await seedTrendingIssueRefreshedDaysAgo(10)
    const run = await seedAgentRun(AgentRunStatus.completed)
    await service.prisma.$executeRaw`
      UPDATE agent_run
      SET updated_at = ${subDays(new Date(), 1)}
      WHERE id = ${run.id}
    `
    const completedRun = await service.prisma.agentRun.findFirstOrThrow({
      where: { id: run.id },
    })

    const res = await service.client.get<{
      refresh: { status: string; lastCompletedAt: string | null }
    }>(`${BASE}?list=trending`, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.refresh.status).toBe('completed')
    expect(res.data.refresh.lastCompletedAt).toBe(
      completedRun.updatedAt.toISOString(),
    )
  })

  it('lets the AgentRun decide once the org has one, ignoring the rows', async () => {
    await seedTrendingIssueRefreshedDaysAgo(1)
    await seedAgentRun(AgentRunStatus.running)

    const res = await service.client.get<{
      refresh: { status: string; lastCompletedAt: string | null }
    }>(`${BASE}?list=trending`, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.refresh.status).toBe('running')
    expect(res.data.refresh.lastCompletedAt).toBeNull()
  })
})

describe('GET /v1/community-issues — top_community refresh on the gp-api engine', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reports completed at the newest top_community row when the org has no AgentRun', async () => {
    const issue = await seedIssue({
      list: CommunityIssueList.top_community,
      lastRefreshedRunId: 'an-earlier-run',
    })
    await seedIssue({
      list: CommunityIssueList.trending,
      lastRefreshedRunId: 'an-earlier-run',
    })
    await service.prisma.$executeRaw`
      UPDATE community_issue
      SET updated_at = ${subDays(new Date(), 1)}
      WHERE id = ${issue.id}
    `
    const refreshed = await service.prisma.communityIssue.findFirstOrThrow({
      where: { id: issue.id },
    })

    const res = await service.client.get<{
      refresh: { status: string; lastCompletedAt: string | null }
    }>(`${BASE}?list=top_community`, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.refresh).toEqual({
      status: 'completed',
      lastCompletedAt: refreshed.updatedAt.toISOString(),
    })
  })

  it('reports running when the only top_community rows are starter rows', async () => {
    await seedIssue({ list: CommunityIssueList.top_community })

    const res = await service.client.get<{
      refresh: { status: string; lastCompletedAt: string | null }
    }>(`${BASE}?list=top_community`, eoHeaders())

    expect(res.data.refresh).toEqual({
      status: 'running',
      lastCompletedAt: null,
    })
  })

  it('lets the top_community_issues AgentRun decide once the org has one', async () => {
    await seedIssue({ list: CommunityIssueList.top_community })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'top_community_issues',
        organizationSlug: eoOrgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'a-shape',
        input: { organizationSlug: eoOrgSlug },
      },
    })

    const res = await service.client.get<{
      refresh: { status: string; lastCompletedAt: string | null }
    }>(`${BASE}?list=top_community`, eoHeaders())

    expect(res.data.refresh).toEqual({
      status: 'running',
      lastCompletedAt: null,
    })
  })
})

describe('GET /v1/community-issues — archived priority', () => {
  it('returns prioritized:false when the matching Priority has archivedAt set', async () => {
    const issue = await seedIssue()
    await service.prisma.priority.create({
      data: {
        electedOfficeId: eoId,
        title: 'archived-prio',
        description: 'desc',
        source: 'community_issue',
        sourceCommunityIssueId: issue.id,
        archivedAt: new Date(),
      },
    })
    await seedAgentRun('top_community_issues', AgentRunStatus.completed)

    const res = await service.client.get<{
      issues: { id: string; prioritized: boolean }[]
    }>(`${BASE}?list=top_community`, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    const found = res.data.issues.find((i) => i.id === issue.id)
    expect(found?.prioritized).toBe(false)
  })
})

describe('GET /v1/community-issues/:id — archived', () => {
  it('returns 200 with archived:true for an archived issue', async () => {
    const issue = await seedIssue({
      archivedAt: new Date('2025-01-01'),
    })

    const res = await service.client.get<{ archived: boolean }>(
      `${BASE}/${issue.id}`,
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.archived).toBe(true)
  })

  it('returns archived:false for an active issue', async () => {
    const issue = await seedIssue()

    const res = await service.client.get<{ archived: boolean }>(
      `${BASE}/${issue.id}`,
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.archived).toBe(false)
  })
})

describe('GET /v1/community-issues/:id — cross-org security', () => {
  it('returns 404 when the issue belongs to a different org', async () => {
    const otherSlug = `other-org-${uuidv7()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })
    const otherIssue = await seedIssue({ organizationSlug: otherSlug })

    const res = await service.client.get(
      `${BASE}/${otherIssue.id}`,
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })

  it(
    'returns prioritized:false and priorityId:null when the matching' +
      ' Priority has archivedAt set',
    async () => {
      const issue = await seedIssue()
      await service.prisma.priority.create({
        data: {
          electedOfficeId: eoId,
          title: 'archived-prio',
          description: 'desc',
          source: 'community_issue',
          sourceCommunityIssueId: issue.id,
          archivedAt: new Date(),
        },
      })

      const res = await service.client.get<{
        prioritized: boolean
        priorityId: string | null
      }>(`${BASE}/${issue.id}`, eoHeaders())

      expect(res.status).toBe(HttpStatus.OK)
      expect(res.data.prioritized).toBe(false)
      expect(res.data.priorityId).toBeNull()
    },
  )
})

describe('GET /v1/community-issues/:id', () => {
  it(
    'resolves relatedBriefings via BOTH direct path (communityIssueId)' +
      ' and indirect path (priority.sourceCommunityIssueId -> priorityId)',
    async () => {
      const issue = await seedIssue()

      const briefing = await service.prisma.meetingBriefing.create({
        data: {
          electedOfficeId: eoId,
          meetingDate: new Date('2026-07-01'),
          meetingTime: '18:00',
          meetingTimezone: 'America/New_York',
          agentRunId: (
            await seedAgentRun('top_community_issues', AgentRunStatus.completed)
          ).id,
          artifactBucket: 'bucket',
          artifactKey: 'key.json',
          artifact: {
            executive_summary: {
              items: [
                { item_id: 'direct-item', content: 'Direct item content' },
                { item_id: 'indirect-item', content: 'Indirect item content' },
              ],
            },
          },
        },
      })

      await service.prisma.meetingBriefingItemLink.create({
        data: {
          meetingBriefingId: briefing.id,
          briefingItemId: 'direct-item',
          communityIssueId: issue.id,
        },
      })

      const priority = await service.prisma.priority.create({
        data: {
          electedOfficeId: eoId,
          title: 'prio',
          description: 'desc',
          source: 'community_issue',
          sourceCommunityIssueId: issue.id,
        },
      })

      await service.prisma.meetingBriefingItemLink.create({
        data: {
          meetingBriefingId: briefing.id,
          briefingItemId: 'indirect-item',
          priorityId: priority.id,
        },
      })

      const res = await service.client.get<{
        id: string
        prioritized: boolean
        priorityId: string | null
        relatedBriefings: {
          meetingBriefingId: string
          briefingItemId: string
          meetingDate: string
        }[]
      }>(`${BASE}/${issue.id}`, eoHeaders())

      expect(res.status).toBe(HttpStatus.OK)
      expect(res.data.id).toBe(issue.id)
      expect(res.data.prioritized).toBe(true)
      expect(res.data.priorityId).toBe(priority.id)

      const itemIds = res.data.relatedBriefings.map((b) => b.briefingItemId)
      expect(itemIds).toContain('direct-item')
      expect(itemIds).toContain('indirect-item')
      expect(
        res.data.relatedBriefings.every(
          (b) => b.meetingBriefingId === briefing.id,
        ),
      ).toBe(true)
    },
  )

  it(
    'drops relatedBriefing links whose briefingItemId is NOT in the' +
      ' current artifact',
    async () => {
      const issue = await seedIssue()

      const briefing = await service.prisma.meetingBriefing.create({
        data: {
          electedOfficeId: eoId,
          meetingDate: new Date('2026-08-01'),
          meetingTime: '18:00',
          meetingTimezone: 'America/New_York',
          agentRunId: (
            await seedAgentRun('top_community_issues', AgentRunStatus.completed)
          ).id,
          artifactBucket: 'bucket',
          artifactKey: 'key2.json',
          artifact: {
            executive_summary: {
              items: [{ item_id: 'valid-item', content: 'Valid item content' }],
            },
          },
        },
      })

      await service.prisma.meetingBriefingItemLink.create({
        data: {
          meetingBriefingId: briefing.id,
          briefingItemId: 'valid-item',
          communityIssueId: issue.id,
        },
      })

      await service.prisma.meetingBriefingItemLink.create({
        data: {
          meetingBriefingId: briefing.id,
          briefingItemId: 'stale-item',
          communityIssueId: issue.id,
        },
      })

      const res = await service.client.get<{
        relatedBriefings: { briefingItemId: string }[]
      }>(`${BASE}/${issue.id}`, eoHeaders())

      expect(res.status).toBe(HttpStatus.OK)
      const itemIds = res.data.relatedBriefings.map((b) => b.briefingItemId)
      expect(itemIds).toContain('valid-item')
      expect(itemIds).not.toContain('stale-item')
    },
  )
})

describe('POST /v1/community-issues/:id/prioritize — archived', () => {
  it('returns 400 when prioritizing an archived issue', async () => {
    const issue = await seedIssue({
      archivedAt: new Date('2025-01-01'),
    })

    const res = await service.client.post(
      `${BASE}/${issue.id}/prioritize`,
      {},
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('still creates a Priority for an active issue after archived check', async () => {
    const issue = await seedIssue()

    const res = await service.client.post<{ id: string }>(
      `${BASE}/${issue.id}/prioritize`,
      {},
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.CREATED)

    const second = await service.client.post<{ id: string }>(
      `${BASE}/${issue.id}/prioritize`,
      {},
      eoHeaders(),
    )
    expect(second.status).toBe(HttpStatus.CREATED)
    expect(second.data.id).toBe(res.data.id)
  })
})

describe('POST /v1/community-issues/self-dispatch', () => {
  const mockServeContext = () =>
    vi
      .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
      .mockResolvedValue({
        state: 'TX',
        positionName: 'City Council',
      })

  const mockDispatchRun = () =>
    vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })

  it('dispatches a single run for an org owned by a goodparty user', async () => {
    const serveSpy = mockServeContext()
    const dispatchSpy = mockDispatchRun()

    const res = await service.client.post<{
      dispatched: number
      skipped: number
    }>(`${BASE}/self-dispatch`, { type: 'top_community_issues' }, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.dispatched).toBe(1)
    expect(res.data.skipped).toBe(0)

    const types = dispatchSpy.mock.calls.map((c) => c[0])
    expect(types).toEqual(['top_community_issues'])

    serveSpy.mockRestore()
    dispatchSpy.mockRestore()
  })

  it('returns 403 when the caller email is not @goodparty.org', async () => {
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { email: 'candidate@example.com' },
    })
    const dispatchSpy = mockDispatchRun()

    const res = await service.client.post(
      `${BASE}/self-dispatch`,
      { type: 'top_community_issues' },
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.FORBIDDEN)
    expect(dispatchSpy).not.toHaveBeenCalled()

    dispatchSpy.mockRestore()
  })

  it('returns 404 when the caller has no elected office for the org', async () => {
    const res = await service.client.post(
      `${BASE}/self-dispatch`,
      { type: 'trending_issues' },
      { headers: { 'x-organization-slug': `no-eo-${uuidv7()}` } },
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('dispatches when the org position is not serve-ICP', async () => {
    const serveSpy = vi
      .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
      .mockResolvedValue({
        state: 'TX',
        positionName: 'City Council',
        isServeIcp: false,
      })
    const dispatchSpy = mockDispatchRun()

    const res = await service.client.post<{
      dispatched: number
      skipped: number
    }>(`${BASE}/self-dispatch`, { type: 'trending_issues' }, eoHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.dispatched).toBe(1)
    expect(res.data.skipped).toBe(0)
    expect(dispatchSpy.mock.calls.map((c) => c[0])).toEqual(['trending_issues'])

    serveSpy.mockRestore()
    dispatchSpy.mockRestore()
  })
})

describe('POST /v1/community-issues/seed', () => {
  const detail = () => ({
    sources: [
      {
        id: 's1',
        name: 'City Herald',
        retrieved_at: '2026-06-01',
        retrieved_text_or_snapshot: 'snapshot',
        source_type: 'news' as const,
      },
    ],
    overview: { source_ids: ['s1'], summary: 'Overview summary text.' },
  })

  const seedBody = () => ({
    issues: [
      {
        list: 'top_community' as const,
        category: CommunityIssueCategory.housing_and_development,
        priority: CommunityIssuePriority.high,
        title: 'Housing affordability',
        summary: 'Rents are rising.',
        rank: 1,
        detail: detail(),
        relatedBriefing: {
          meetingDate: '2026-07-01',
          briefingItemId: 'item-housing',
          content: 'Council discussed housing.',
        },
      },
      {
        list: 'top_community' as const,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.medium,
        title: 'Street lighting',
        summary: 'Dark intersections.',
        rank: 2,
        detail: detail(),
      },
      {
        list: 'trending' as const,
        category: CommunityIssueCategory.quality_of_life,
        priority: CommunityIssuePriority.low,
        title: 'Park cleanup',
        summary: 'Litter in the park.',
        rank: 1,
        detail: detail(),
      },
    ],
  })

  // The seed lands its stub briefing artifact in S3 before writing the row
  // that points at it, so the double has to behave like a bucket keyed on
  // (bucket, key). One that only swallowed the PUT could not tell a pointer
  // the seed can actually answer from the ("seed", "seed") pair it used to
  // write, which no upload had ever populated.
  const stubS3 = () => {
    const objects = new Map<string, string>()
    const s3 = service.app.get(S3Service)
    vi.spyOn(s3, 'uploadFile').mockImplementation(async (bucket, body, key) => {
      objects.set(`${bucket}/${key}`, String(body))
      return `https://${bucket}.s3.amazonaws.com/${key}`
    })
    vi.spyOn(s3, 'getFile').mockImplementation(async (bucket, key) =>
      objects.get(`${bucket}/${key}`),
    )
    return objects
  }

  it('seeds issues for the caller org, readable via the list + detail reads', async () => {
    stubS3()

    const seedRes = await service.client.post<{
      issues: { id: string; list: string; rank: number | null; title: string }[]
    }>(`${BASE}/seed`, seedBody(), eoHeaders())

    expect(seedRes.status).toBe(HttpStatus.CREATED)
    expect(seedRes.data.issues).toHaveLength(3)
    expect(seedRes.data.issues.every((i) => i.id.length > 0)).toBe(true)

    const top = await service.client.get<{
      issues: { id: string; rank: number; title: string }[]
      refresh: { status: string }
    }>(`${BASE}?list=top_community`, eoHeaders())
    expect(top.data.issues.map((i) => i.title)).toEqual([
      'Housing affordability',
      'Street lighting',
    ])
    expect(top.data.refresh.status).toBe('completed')

    const trending = await service.client.get<{
      issues: { title: string }[]
    }>(`${BASE}?list=trending`, eoHeaders())
    expect(trending.data.issues.map((i) => i.title)).toEqual(['Park cleanup'])

    const housingId = seedRes.data.issues.find(
      (i) => i.title === 'Housing affordability',
    )!.id
    const detailRes = await service.client.get<{
      detail: { overview: { summary: string } } | null
      relatedBriefings: { briefingItemId: string; meetingDate: string }[]
    }>(`${BASE}/${housingId}`, eoHeaders())

    expect(detailRes.data.detail?.overview.summary).toBe(
      'Overview summary text.',
    )
    expect(detailRes.data.relatedBriefings).toHaveLength(1)
    expect(detailRes.data.relatedBriefings[0]?.briefingItemId).toBe(
      'item-housing',
    )
    expect(detailRes.data.relatedBriefings[0]?.meetingDate).toBe('2026-07-01')
  })

  it('leaves the related briefing readable at GET /meetings/:date/briefing', async () => {
    stubS3()
    await service.client.post(`${BASE}/seed`, seedBody(), eoHeaders())

    // The exact request that failed 768 times in seven days on dev. The seed's
    // related-briefing row is an ordinary briefing pointer, and this endpoint
    // fetches artifactBucket/artifactKey from S3 on every call — so a row
    // naming a bucket nobody had uploaded to could only ever fail, for as long
    // as the row existed. The e2e suite that drives this endpoint navigates to
    // /dashboard/briefings/2026-07-01 at the end of its run, which is how a
    // seeded row and an open browser tab found each other in the first place.
    const briefing = await service.client.get<{
      briefing_id: string
      executive_summary: { items: { item_id: string; content: string }[] }
    }>('/v1/meetings/2026-07-01/briefing', eoHeaders())

    expect(briefing.status).toBe(HttpStatus.OK)
    expect(briefing.data.executive_summary.items).toEqual([
      { item_id: 'item-housing', content: 'Council discussed housing.' },
    ])

    // The seeded community-issue runs publish nothing to S3 — their issues go
    // straight through ingestAgentArtifact — so a briefing row points at the
    // run, never at an object.
    const runs = await service.prisma.agentRun.findMany({
      where: { organizationSlug: eoOrgSlug },
    })
    expect(runs.length).toBeGreaterThan(0)
    const row = await service.prisma.meetingBriefing.findFirstOrThrow({
      where: { electedOfficeId: eoId },
    })
    expect(row.agentRunId).not.toBeNull()
    expect(row.experimentRunId).toBeNull()
  })

  it('puts every issue sharing a meeting date into the one artifact', async () => {
    stubS3()
    const base = seedBody()
    const body = {
      issues: [
        base.issues[0]!,
        {
          ...base.issues[1]!,
          relatedBriefing: {
            meetingDate: '2026-07-01',
            briefingItemId: 'item-lighting',
            content: 'Council discussed street lighting.',
          },
        },
        base.issues[2]!,
      ],
    }

    const { data: seeded } = await service.client.post<{
      issues: { id: string; title: string }[]
    }>(`${BASE}/seed`, body, eoHeaders())

    // One (office, date) is one artifact object and one row. Uploading per
    // issue meant the second issue found the row the first had created,
    // skipped the upload, and left the object listing only item-housing.
    const briefing = await service.client.get<{
      executive_summary: { items: { item_id: string; content: string }[] }
    }>('/v1/meetings/2026-07-01/briefing', eoHeaders())
    expect(briefing.status).toBe(HttpStatus.OK)
    expect(briefing.data.executive_summary.items).toEqual([
      { item_id: 'item-housing', content: 'Council discussed housing.' },
      {
        item_id: 'item-lighting',
        content: 'Council discussed street lighting.',
      },
    ])

    // The link row alone was never the problem — it was written before too.
    // CommunityIssueService drops links whose briefingItemId is absent from
    // the artifact, so the second issue's related briefing disappeared from
    // the reader with nothing logged. This is the assertion that catches it.
    const lightingId = seeded.issues.find(
      (i) => i.title === 'Street lighting',
    )?.id
    expect(lightingId).toBeTruthy()
    const detailRes = await service.client.get<{
      relatedBriefings: { briefingItemId: string; meetingDate: string }[]
    }>(`${BASE}/${lightingId}`, eoHeaders())
    expect(detailRes.data.relatedBriefings).toHaveLength(1)
    expect(detailRes.data.relatedBriefings[0]?.briefingItemId).toBe(
      'item-lighting',
    )

    const rows = await service.prisma.meetingBriefing.findMany({
      where: { electedOfficeId: eoId },
    })
    expect(rows).toHaveLength(1)
  })

  // Both cases below start from a briefing row that already exists for the
  // date the seed body targets, which is the branch that decides whether this
  // endpoint may overwrite someone else's pointer.
  const seedExistingBriefing = async (
    artifactBucket: string,
    artifactKey: string,
  ) => {
    return service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eoId,
        meetingDate: new Date('2026-07-01'),
        meetingTime: '18:00',
        meetingTimezone: 'America/New_York',
        experimentRunId: `historical-briefing-${eoOrgSlug}`,
        artifactBucket,
        artifactKey,
        artifact: { executive_summary: { items: [] } },
      },
    })
  }

  it('repairs a briefing still carrying the pre-fix seed pointer', async () => {
    stubS3()
    // The exact row shape this service used to write, and the one sitting in
    // the dev database answering every poll with an S3 PermanentRedirect.
    const broken = await seedExistingBriefing('seed', 'seed')

    await service.client.post(`${BASE}/seed`, seedBody(), eoHeaders())

    const repaired = await service.prisma.meetingBriefing.findFirstOrThrow({
      where: { electedOfficeId: eoId },
    })
    expect(repaired.artifactBucket).not.toBe('seed')
    expect(repaired.artifactKey).toBe(
      `community-issue-seed/${eoId}/2026-07-01.json`,
    )

    // The run pointer has to move with the columns. The run this row arrived
    // pointing at carries the same ('seed', 'seed') pair on its own copies, so
    // a repaired row still attached to it names a run that never published
    // anything and keeps AdminAgentRunsService.detail failing for that run.
    expect(repaired.agentRunId).not.toBe(broken.agentRunId)
    const attached = await service.prisma.agentRun.findFirstOrThrow({
      where: { id: repaired.agentRunId ?? undefined },
    })
    expect(attached.artifact).toBeNull()

    // The point of the repair is the endpoint, not the columns: a post-merge
    // e2e run on dev has to be enough to make this request start answering.
    const briefing = await service.client.get<{
      executive_summary: { items: { item_id: string; content: string }[] }
    }>('/v1/meetings/2026-07-01/briefing', eoHeaders())
    expect(briefing.status).toBe(HttpStatus.OK)
    expect(briefing.data.executive_summary.items).toEqual([
      { item_id: 'item-housing', content: 'Council discussed housing.' },
    ])
  })

  it('leaves a briefing written by a real agent run untouched', async () => {
    stubS3()
    // A plausible agent-path pointer: the bucket the broker reports and the
    // key shape it publishes under. Repointing this at the seed's stub would
    // strand the real artifact and serve dummy data for the meeting, so the
    // repair above has to be keyed on the bug's exact signature rather than on
    // the bucket merely not being ours.
    const before = await seedExistingBriefing(
      'gp-agent-artifacts-dev',
      'meeting_briefing/019826f4-0000-7000-8000-00000000000a/artifact.json',
    )

    await service.client.post(`${BASE}/seed`, seedBody(), eoHeaders())

    const after = await service.prisma.meetingBriefing.findUniqueOrThrow({
      where: { id: before.id },
    })
    expect(after.artifactBucket).toBe('gp-agent-artifacts-dev')
    expect(after.artifactKey).toBe(
      'meeting_briefing/019826f4-0000-7000-8000-00000000000a/artifact.json',
    )
    expect(after.artifact).toEqual({ executive_summary: { items: [] } })

    // Leaving the row alone is only half of it. A link row naming
    // item-housing against the agent's artifact is a row no reader can
    // resolve — CommunityIssueReadService filters links through the artifact's
    // item ids — so the seeded issue would come back with relatedBriefings: []
    // and nothing would say why.
    const links = await service.prisma.meetingBriefingItemLink.findMany({
      where: { meetingBriefing: { electedOfficeId: eoId } },
    })
    expect(links).toEqual([])

    const housingId = (
      await service.prisma.communityIssue.findFirstOrThrow({
        where: { organizationSlug: eoOrgSlug, title: 'Housing affordability' },
      })
    ).id
    const detailRes = await service.client.get<{
      relatedBriefings: { briefingItemId: string }[]
    }>(`${BASE}/${housingId}`, eoHeaders())
    expect(detailRes.data.relatedBriefings).toEqual([])
  })

  it('refuses a date the briefing seed already owns', async () => {
    stubS3()
    // The row BriefingSeedService writes, identified by its deterministic key.
    await seedExistingBriefing(
      'meeting-pipeline-dev',
      `briefing-seed/${eoId}/2026-07-01.json`,
    )

    const res = await service.client.post(
      `${BASE}/seed`,
      seedBody(),
      eoHeaders(),
    )
    expect(res.status).toBe(HttpStatus.CONFLICT)

    // Without the guard this returned 200 and wrote a link row whose
    // briefingItemId appears nowhere in the briefing seed's artifact, and
    // CommunityIssueService drops every such link — so the issue's related
    // briefing was gone from every reader with nothing logged. The link rows
    // must not be written at all.
    const links = await service.prisma.meetingBriefingItemLink.findMany({
      where: { meetingBriefing: { electedOfficeId: eoId } },
    })
    expect(links).toEqual([])
  })

  it('refreshes the artifact when re-seeding a date it already owns', async () => {
    stubS3()
    await service.client.post(`${BASE}/seed`, seedBody(), eoHeaders())

    const base = seedBody()
    const second = {
      issues: [
        {
          ...base.issues[0]!,
          relatedBriefing: {
            meetingDate: '2026-07-01',
            briefingItemId: 'item-housing-revised',
            content: 'Council revisited housing.',
          },
        },
        base.issues[1]!,
        base.issues[2]!,
      ],
    }
    const { data: seeded } = await service.client.post<{
      issues: { id: string; title: string }[]
    }>(`${BASE}/seed`, second, eoHeaders())

    // The row is this service's own, so a second call has to rewrite it. Under
    // `update: {}` the object and the JSONB copy both kept listing
    // item-housing while the link row for item-housing-revised was written
    // anyway, and the reader filters links through the artifact's item ids —
    // so the re-seeded issue came back with no related briefing at all.
    const briefing = await service.client.get<{
      executive_summary: { items: { item_id: string; content: string }[] }
    }>('/v1/meetings/2026-07-01/briefing', eoHeaders())
    expect(briefing.status).toBe(HttpStatus.OK)
    expect(briefing.data.executive_summary.items).toEqual([
      {
        item_id: 'item-housing-revised',
        content: 'Council revisited housing.',
      },
    ])

    const housingId = seeded.issues.find(
      (i) => i.title === 'Housing affordability',
    )?.id
    const detailRes = await service.client.get<{
      relatedBriefings: { briefingItemId: string }[]
    }>(`${BASE}/${housingId}`, eoHeaders())
    expect(
      detailRes.data.relatedBriefings.map((b) => b.briefingItemId),
    ).toEqual(['item-housing-revised'])

    const rows = await service.prisma.meetingBriefing.findMany({
      where: { electedOfficeId: eoId },
    })
    expect(rows).toHaveLength(1)
  })

  it('commits no briefing row when the stub artifact upload fails', async () => {
    const s3 = service.app.get(S3Service)
    vi.spyOn(s3, 'uploadFile').mockRejectedValue(
      new BadGatewayException('Error communicating with AWS service'),
    )

    const res = await service.client.post(
      `${BASE}/seed`,
      seedBody(),
      eoHeaders(),
    )
    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)

    // Pins the write order, which is the whole point of this branch: a
    // MeetingBriefing row is a promise that an object exists at
    // (artifactBucket, artifactKey), and both read paths GET it
    // unconditionally. Committing the row first turned one failed PUT into a
    // briefing that 502s on every read forever with no code path able to
    // repair it — 768 times in seven days on dev.
    const briefings = await service.prisma.meetingBriefing.findMany({
      where: { electedOfficeId: eoId },
    })
    expect(briefings).toEqual([])
  })

  it('returns 403 when OTEL_SERVICE_ENVIRONMENT is a customer env (prod)', async () => {
    const prev = process.env.OTEL_SERVICE_ENVIRONMENT
    process.env.OTEL_SERVICE_ENVIRONMENT = 'prod'
    try {
      const res = await service.client.post(
        `${BASE}/seed`,
        seedBody(),
        eoHeaders(),
      )
      expect(res.status).toBe(HttpStatus.FORBIDDEN)
    } finally {
      if (prev === undefined) delete process.env.OTEL_SERVICE_ENVIRONMENT
      else process.env.OTEL_SERVICE_ENVIRONMENT = prev
    }
  })

  it('returns 403 when OTEL_SERVICE_ENVIRONMENT is unknown (fails closed)', async () => {
    const prev = process.env.OTEL_SERVICE_ENVIRONMENT
    process.env.OTEL_SERVICE_ENVIRONMENT = 'staging'
    try {
      const res = await service.client.post(
        `${BASE}/seed`,
        seedBody(),
        eoHeaders(),
      )
      expect(res.status).toBe(HttpStatus.FORBIDDEN)
    } finally {
      if (prev === undefined) delete process.env.OTEL_SERVICE_ENVIRONMENT
      else process.env.OTEL_SERVICE_ENVIRONMENT = prev
    }
  })

  it('rejects more than 10 issues for one list', async () => {
    const base = seedBody().issues[0]!
    const res = await service.client.post(
      `${BASE}/seed`,
      {
        issues: Array.from({ length: 11 }, (_, i) => ({
          ...base,
          relatedBriefing: undefined,
          title: `Issue ${i + 1}`,
          rank: i + 1,
        })),
      },
      eoHeaders(),
    )
    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })
})

describe('POST /v1/community-issues/:id/prioritize — cross-org security', () => {
  it('returns 404 when the issue belongs to a different org', async () => {
    const otherSlug = `other-org-${uuidv7()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })
    const otherIssue = await seedIssue({ organizationSlug: otherSlug })

    const res = await service.client.post(
      `${BASE}/${otherIssue.id}/prioritize`,
      {},
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})

describe('POST /v1/community-issues/:id/dismiss', () => {
  it('marks the issue dismissed on the list', async () => {
    const issue = await seedIssue()
    const other = await seedIssue({ rank: 2 })

    const res = await service.client.post(
      `${BASE}/${issue.id}/dismiss`,
      {},
      eoHeaders(),
    )
    expect(res.status).toBe(HttpStatus.NO_CONTENT)

    const list = await service.client.get<{
      issues: { id: string; dismissed: boolean }[]
    }>(`${BASE}?list=top_community`, eoHeaders())
    const byId = new Map(list.data.issues.map((i) => [i.id, i.dismissed]))
    expect(byId.get(issue.id)).toBe(true)
    expect(byId.get(other.id)).toBe(false)
  })

  it('is idempotent and keeps the first dismissal time', async () => {
    const issue = await seedIssue()
    await service.client.post(`${BASE}/${issue.id}/dismiss`, {}, eoHeaders())
    const first = await service.prisma.communityIssue.findUniqueOrThrow({
      where: { id: issue.id },
    })

    const res = await service.client.post(
      `${BASE}/${issue.id}/dismiss`,
      {},
      eoHeaders(),
    )
    const second = await service.prisma.communityIssue.findUniqueOrThrow({
      where: { id: issue.id },
    })

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect(second.dismissedAt).toEqual(first.dismissedAt)
  })

  it('returns 404 when the issue belongs to a different org', async () => {
    const otherSlug = `other-org-${uuidv7()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })
    const otherIssue = await seedIssue({ organizationSlug: otherSlug })

    const res = await service.client.post(
      `${BASE}/${otherIssue.id}/dismiss`,
      {},
      eoHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    const row = await service.prisma.communityIssue.findUniqueOrThrow({
      where: { id: otherIssue.id },
    })
    expect(row.dismissedAt).toBeNull()
  })
})

describe('POST /v1/community-issues/:id/prioritize', () => {
  it('creates a Priority with correct snapshot fields', async () => {
    const issue = await seedIssue()

    const res = await service.client.post<{
      id: string
      title: string
      description: string
      source: string
      electedOfficeId: string
    }>(`${BASE}/${issue.id}/prioritize`, {}, eoHeaders())

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.title).toBe(issue.title)
    expect(res.data.description).toBe(issue.summary)
    expect(res.data.source).toBe('community_issue')
    expect(res.data.electedOfficeId).toBe(eoId)

    const dbPriority = await service.prisma.priority.findFirst({
      where: { sourceCommunityIssueId: issue.id },
    })
    expect(dbPriority).not.toBeNull()
  })

  it('is idempotent - second call returns existing Priority', async () => {
    const issue = await seedIssue()

    const first = await service.client.post<{ id: string }>(
      `${BASE}/${issue.id}/prioritize`,
      {},
      eoHeaders(),
    )
    const second = await service.client.post<{ id: string }>(
      `${BASE}/${issue.id}/prioritize`,
      {},
      eoHeaders(),
    )

    expect(first.status).toBe(HttpStatus.CREATED)
    expect(second.status).toBe(HttpStatus.CREATED)
    expect(first.data.id).toBe(second.data.id)

    const count = await service.prisma.priority.count({
      where: { sourceCommunityIssueId: issue.id },
    })
    expect(count).toBe(1)
  })

  it('brings back an archived Priority for the same issue', async () => {
    const issue = await seedIssue()
    const first = await service.client.post<{ id: string }>(
      `${BASE}/${issue.id}/prioritize`,
      {},
      eoHeaders(),
    )
    await service.prisma.priority.update({
      where: { id: first.data.id },
      data: { archivedAt: new Date() },
    })

    const second = await service.client.post<{ id: string }>(
      `${BASE}/${issue.id}/prioritize`,
      {},
      eoHeaders(),
    )

    expect(second.data.id).toBe(first.data.id)
    const dbPriority = await service.prisma.priority.findUniqueOrThrow({
      where: { id: first.data.id },
    })
    expect(dbPriority.archivedAt).toBeNull()
  })
})
