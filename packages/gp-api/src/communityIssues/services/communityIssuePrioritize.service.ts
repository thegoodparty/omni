import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { Prisma, PrioritySource } from '../../generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { trackForOffice } from '@/priorities/util/priorityAnalytics.util'

@Injectable()
export class CommunityIssuePrioritizeService extends createPrismaBase(
  MODELS.CommunityIssue,
) {
  constructor(private readonly analytics: AnalyticsService) {
    super()
  }

  async prioritize(
    issueId: string,
    organizationSlug: string,
    electedOfficeId: string,
  ) {
    const issue = await this.model.findFirst({
      where: { id: issueId, organizationSlug },
    })
    if (!issue) throw new NotFoundException('Community issue not found')
    // Deliberate (design §3): the fetch above does NOT filter archivedAt, so an
    // archived issue resolves here and returns 400 (not a 404) — you cannot
    // prioritize a resolved/archived issue. Active issues fall through.
    if (issue.archivedAt !== null)
      throw new BadRequestException('Cannot prioritize an archived issue')

    try {
      const created = await this.client.priority.create({
        data: {
          electedOfficeId,
          title: issue.title,
          description: issue.summary,
          source: PrioritySource.community_issue,
          sourceCommunityIssueId: issueId,
        },
      })
      await trackForOffice(
        this.client,
        this.analytics,
        { id: electedOfficeId },
        [
          [
            EVENTS.Priorities.PriorityCreated,
            {
              priorityId: created.id,
              source: PrioritySource.community_issue,
              communityIssueId: issueId,
            },
          ],
        ],
      )
      return created
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        const existing = await this.client.priority.findFirstOrThrow({
          where: { sourceCommunityIssueId: issueId, electedOfficeId },
        })
        // An archived priority frees its issue for the seed lane again, so
        // picking it there brings the same priority back.
        if (existing.archivedAt === null) return existing
        return this.client.priority.update({
          where: { id: existing.id },
          data: { archivedAt: null },
        })
      }
      throw e
    }
  }

  // Hides the issue from the Priorities page's seed lane. A refresh that
  // carries the issue's id leaves `dismissedAt` alone, so it stays hidden.
  async dismiss(issueId: string, organizationSlug: string) {
    const { count } = await this.model.updateMany({
      where: { id: issueId, organizationSlug, dismissedAt: null },
      data: { dismissedAt: new Date() },
    })
    if (count > 0) return
    const exists = await this.model.count({
      where: { id: issueId, organizationSlug },
    })
    if (!exists) throw new NotFoundException('Community issue not found')
  }
}
