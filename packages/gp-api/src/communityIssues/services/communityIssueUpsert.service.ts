import { Injectable } from '@nestjs/common'
import {
  CommunityIssue,
  CommunityIssueList,
  type Prisma,
} from '../../generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import {
  CommunityIssuesArtifact,
  CommunityIssuesArtifactIssue,
} from '../communityIssueArtifact.validation'

export type CommunityIssueBeforeWrite = (
  tx: Prisma.TransactionClient,
) => Promise<void>

export type CommunityIssueUpsertSummary = {
  list: CommunityIssueList
  // True when no earlier run wrote this list and this run wrote at least one
  // issue — i.e. the list's first-ever generation, even when it carried over
  // starter rows from onboarding.
  wasFirstGenerationForList: boolean
  // The rows this run newly created (the id-less artifact issues). Refreshed
  // rows (those carrying an existing_issue_id) are not included.
  createdIssues: CommunityIssue[]
}

@Injectable()
export class CommunityIssueUpsertService extends createPrismaBase(
  MODELS.CommunityIssue,
) {
  async upsertFromArtifact(
    run: { runId: string; beforeWrite?: CommunityIssueBeforeWrite },
    artifact: CommunityIssuesArtifact,
  ): Promise<CommunityIssueUpsertSummary | null> {
    const list =
      artifact.list === 'top_community'
        ? CommunityIssueList.top_community
        : CommunityIssueList.trending

    // Counts all rows (live + archived) deliberately: this is a monotonic
    // "has this list ever generated" check, so wasFirstGenerationForList is
    // true exactly once per list. Filtering to archivedAt: null would make it
    // true again whenever a list empties and repopulates (trending routinely
    // empties), wrongly re-firing the once-per-org InitialIssuesGenerated.
    // Starter rows written during onboarding have no run, so they are not a
    // generation: the first agent run still counts as the first.
    const existingCount = await this.model.count({
      where: {
        organizationSlug: artifact.organization_slug,
        list,
        lastRefreshedRunId: { not: null },
      },
    })

    const idCarrying = artifact.issues.filter(
      (
        i,
      ): i is CommunityIssuesArtifactIssue & {
        existing_issue_id: string
      } => typeof i.existing_issue_id === 'string',
    )
    const idLess = artifact.issues.filter(
      (i) => typeof i.existing_issue_id !== 'string',
    )

    const existingRows =
      idCarrying.length > 0
        ? await this.model.findMany({
            where: {
              id: { in: idCarrying.map((i) => i.existing_issue_id) },
            },
            select: { id: true, organizationSlug: true, list: true },
          })
        : []
    const existingById = new Map(existingRows.map((r) => [r.id, r]))
    for (const issue of idCarrying) {
      const row = existingById.get(issue.existing_issue_id)
      if (!row) {
        this.logger.error(
          { runId: run.runId, existingIssueId: issue.existing_issue_id },
          'existing_issue_id not found — rejecting run',
        )
        return null
      }
      if (
        row.organizationSlug !== artifact.organization_slug ||
        row.list !== list
      ) {
        this.logger.error(
          {
            runId: run.runId,
            existingIssueId: issue.existing_issue_id,
            rowOrg: row.organizationSlug,
            rowList: row.list,
            artifactOrg: artifact.organization_slug,
            artifactList: list,
          },
          'existing_issue_id belongs to wrong org or list — rejecting run',
        )
        return null
      }
    }

    const createdIssues: CommunityIssue[] = []

    // Assumes at most one in-flight run per (org, list). Concurrent runs for the
    // same org+list could interleave archive-by-omission with the other's creates
    // under READ COMMITTED; the pipeline is agent-triggered so this is rare.
    await this.client.$transaction(async (tx) => {
      await run.beforeWrite?.(tx)
      for (const issue of idCarrying) {
        await tx.communityIssue.update({
          where: { id: issue.existing_issue_id },
          data: {
            title: issue.title,
            summary: issue.summary,
            category: issue.category,
            priority: issue.priority,
            detail: issue.detail as object,
            rank: issue.rank,
            archivedAt: null,
            lastRefreshedRunId: run.runId,
          },
        })
      }

      const updatedIds = new Set(idCarrying.map((i) => i.existing_issue_id))
      for (const issue of idLess) {
        const created = await tx.communityIssue.create({
          data: {
            organizationSlug: artifact.organization_slug,
            list,
            category: issue.category,
            priority: issue.priority,
            title: issue.title,
            summary: issue.summary,
            detail: issue.detail as object,
            rank: issue.rank,
            lastRefreshedRunId: run.runId,
          },
        })
        updatedIds.add(created.id)
        createdIssues.push(created)
      }

      await tx.communityIssue.updateMany({
        where: {
          organizationSlug: artifact.organization_slug,
          list,
          archivedAt: null,
          // A dismissed row stays live so the agent keeps seeing it as
          // dismissed; archived, it would vanish and come back as a new row.
          dismissedAt: null,
          id: { notIn: [...updatedIds] },
        },
        data: { archivedAt: new Date() },
      })
    })

    return {
      list,
      wasFirstGenerationForList:
        existingCount === 0 && artifact.issues.length > 0,
      createdIssues,
    }
  }
}
