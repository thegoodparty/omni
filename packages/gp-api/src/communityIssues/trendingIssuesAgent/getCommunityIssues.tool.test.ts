import {
  CommunityIssueCategory,
  CommunityIssueList,
  CommunityIssuePriority,
} from '@/generated/prisma'
import { v7 as uuidv7 } from 'uuid'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ToolContext } from '@/agents/tools/tool'
import { useTestService } from '@/test-service'
import {
  getCommunityIssues,
  getLiveCommunityIssues,
} from './getCommunityIssues.tool'

const service = useTestService()

let orgSlug: string

const ctx = (): ToolContext => ({
  runId: 'run-1',
  stepKey: '0:getCommunityIssues:0',
  organizationSlug: orgSlug,
  signal: new AbortController().signal,
  get: (token) => service.app.get(token),
})

const createIssue = (title: string, dismissedAt: Date | null) =>
  service.prisma.communityIssue.create({
    data: {
      organizationSlug: orgSlug,
      list: CommunityIssueList.top_community,
      category: CommunityIssueCategory.public_safety,
      priority: CommunityIssuePriority.high,
      title,
      summary: `${title} summary.`,
      dismissedAt,
    },
  })

beforeEach(async () => {
  orgSlug = `org-${uuidv7()}`
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug: orgSlug },
  })
  await createIssue('Not mine', new Date())
  await createIssue('Potholes', null)
})

describe('community issue tools', () => {
  it('shows the issue agents a dismissed issue as dismissed', async () => {
    const { issues } = z
      .object({
        issues: z.array(
          z.object({ title: z.string(), dismissed: z.boolean() }),
        ),
      })
      .parse(await getCommunityIssues.execute({ list: 'top_community' }, ctx()))
    expect(
      issues.map(({ title, dismissed }) => ({ title, dismissed })),
    ).toEqual(
      expect.arrayContaining([
        { title: 'Not mine', dismissed: true },
        { title: 'Potholes', dismissed: false },
      ]),
    )
  })

  it('leaves a dismissed issue out for the meeting briefing', async () => {
    const { issues } = z
      .object({ issues: z.array(z.object({ title: z.string() })) })
      .parse(
        await getLiveCommunityIssues.execute({ list: 'top_community' }, ctx()),
      )
    expect(issues.map(({ title }) => title)).toEqual(['Potholes'])
  })
})
