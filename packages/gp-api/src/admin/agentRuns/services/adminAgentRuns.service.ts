import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { AgentRunStatus, Prisma } from '@/generated/prisma'
import { PrismaService } from '@/prisma/prisma.service'
import { PinoLogger } from 'nestjs-pino'
import {
  AgentRunCandidateSummary,
  AgentRunListItem,
  AgentRunsListQuery,
  PaginatedList,
} from '@goodparty_org/contracts'
import {
  archivedRunColumns,
  findArchivedAgentRun,
  type StaffAgentRun,
} from '@/shared/util/archivedAgentRuns.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { isJsonObject } from '@/shared/util/objects.util'
import {
  DEFAULT_PAGINATION_LIMIT,
  DEFAULT_PAGINATION_OFFSET,
} from '@/shared/constants/paginationOptions.consts'
import {
  COMPLIANCE_SETUP_AGENT,
  agentStatusesFor,
  findComplianceRun,
  toStaffAgentRun,
} from '@/shared/util/complianceRuns.util'

const parseArtifact = (raw: string): Record<string, unknown> =>
  // JSON.parse returns any; the artifact is opaque at this boundary and is
  // validated against AgentRunDetailSchema by the response interceptor.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  JSON.parse(raw) as Record<string, unknown>

// compliance_setup is the only experiment whose params carry a candidate; for
// every other experiment type the fields are absent and this returns null.
// params is an opaque Json column (typed `unknown`), so narrow before reading.
const deriveCandidate = (params: unknown): AgentRunCandidateSummary | null => {
  if (!isJsonObject(params)) return null
  const firstName = params['candidate_first_name'] ?? ''
  const lastName = params['candidate_last_name'] ?? params['candidateLastName']
  if (typeof firstName !== 'string' || typeof lastName !== 'string') {
    return null
  }
  const campaignId = params['campaign_id'] ?? params['campaignId']
  return {
    firstName,
    lastName,
    campaignId: typeof campaignId === 'number' ? campaignId : null,
  }
}

const toListItem = (run: StaffAgentRun): AgentRunListItem => ({
  runId: run.runId,
  experimentType: run.experimentType,
  status: run.status,
  organizationSlug: run.organizationSlug,
  candidate: deriveCandidate(run.params),
  durationSeconds: run.durationSeconds,
  costUsd: run.costUsd,
  createdAt: run.createdAt,
  stage: run.stage,
  dataQuality: run.dataQuality,
  resumeScheduledFor: run.resumeScheduledFor,
  resumeAttempts: run.resumeAttempts,
})

// A gp-api agent run keeps no conversation.log; its transcript is the run's
// AgentMessage rows. Only roles and text are rendered — a staff reader wants
// what happened, not a raw model or tool payload dump.
const transcriptOf = (messages: { role: string; parts: unknown }[]): string =>
  messages
    .flatMap((message) => {
      const parts = Array.isArray(message.parts) ? message.parts : []
      const text = parts
        .flatMap((part) =>
          isJsonObject(part) && typeof part['text'] === 'string'
            ? [part['text']]
            : [],
        )
        .join('\n')
      return text ? [`${message.role}: ${text}`] : []
    })
    .join('\n\n')

@Injectable()
export class AdminAgentRunsService {
  constructor(
    private readonly client: PrismaService,
    private readonly s3: S3Service,
    private readonly moduleRef: ModuleRef,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AdminAgentRunsService.name)
  }

  async list({
    offset = DEFAULT_PAGINATION_OFFSET,
    limit = DEFAULT_PAGINATION_LIMIT,
    experimentType,
    status,
    organizationSlug,
    createdAfter,
    createdBefore,
  }: AgentRunsListQuery): Promise<PaginatedList<AgentRunListItem>> {
    const filters = [
      ...(experimentType
        ? [Prisma.sql`experiment_type = ${experimentType}`]
        : []),
      ...(status ? [Prisma.sql`status = ${status}`] : []),
      ...(organizationSlug
        ? [Prisma.sql`organization_slug = ${organizationSlug}`]
        : []),
      ...(createdAfter
        ? [Prisma.sql`created_at >= ${createdAfter.toISOString()}::timestamp`]
        : []),
      ...(createdBefore
        ? [Prisma.sql`created_at <= ${createdBefore.toISOString()}::timestamp`]
        : []),
    ]
    const where = filters.length
      ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}`
      : Prisma.empty

    // The staff list merges native compliance runs with the private archive.
    // Both tables are read over the same window so the merged page keeps its
    // offset; other type filters keep their archive-only behavior.
    const includeGpApiRuns =
      !experimentType || experimentType === COMPLIANCE_SETUP_AGENT
    const window = offset + limit
    const agentRunWhere: Prisma.AgentRunWhereInput = {
      agentName: COMPLIANCE_SETUP_AGENT,
      ...(status ? { status: { in: agentStatusesFor(status) } } : {}),
      ...(organizationSlug ? { organizationSlug } : {}),
      ...(createdAfter || createdBefore
        ? {
            createdAt: {
              ...(createdAfter ? { gte: createdAfter } : {}),
              ...(createdBefore ? { lte: createdBefore } : {}),
            },
          }
        : {}),
    }

    const [runs, counts, agentRuns, agentTotal] = await Promise.all([
      this.client.$queryRaw<StaffAgentRun[]>`
        SELECT ${archivedRunColumns}
        FROM staff_agent_history.archived_run ${where}
        ORDER BY created_at DESC
        LIMIT ${includeGpApiRuns ? window : limit}
        OFFSET ${includeGpApiRuns ? 0 : offset}
      `,
      this.client.$queryRaw<{ total: bigint }[]>`
        SELECT count(*) AS total FROM staff_agent_history.archived_run ${where}
      `,
      includeGpApiRuns
        ? this.client.agentRun.findMany({
            where: agentRunWhere,
            orderBy: { createdAt: Prisma.SortOrder.desc },
            take: window,
          })
        : [],
      includeGpApiRuns
        ? this.client.agentRun.count({ where: agentRunWhere })
        : 0,
    ])

    const merged = [...runs, ...agentRuns.map(toStaffAgentRun)].toSorted(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    )

    return {
      data: (includeGpApiRuns ? merged.slice(offset, window) : runs).map(
        toListItem,
      ),
      meta: {
        total: Number(counts[0]?.total ?? 0n) + agentTotal,
        offset,
        limit,
      },
    }
  }

  async retry(runId: string): Promise<StaffAgentRun> {
    const native = await this.client.agentRun.findUnique({
      where: { id: runId },
    })
    const historical = native
      ? null
      : await findArchivedAgentRun(this.client, runId)
    if (!native && !historical) {
      throw new NotFoundException(`no agent run found with id "${runId}"`)
    }
    const retryable = native
      ? native.agentName === COMPLIANCE_SETUP_AGENT &&
        native.status === AgentRunStatus.failed
      : historical?.experimentType === COMPLIANCE_SETUP_AGENT &&
        historical.status === 'FAILED'
    if (!retryable) {
      throw new ConflictException('Only failed compliance runs can be retried.')
    }

    const params = native?.input ?? historical?.params
    const campaignId = isJsonObject(params)
      ? native
        ? params['campaignId']
        : (params['campaign_id'] ?? params['campaignId'])
      : null
    if (typeof campaignId !== 'number' || !Number.isSafeInteger(campaignId)) {
      throw new ConflictException('The run does not name a campaign.')
    }
    if (historical) {
      const campaign = await this.client.campaign.findUnique({
        where: {
          id: campaignId,
          organizationSlug: historical.organizationSlug,
        },
        select: { id: true },
      })
      if (!campaign) {
        throw new ConflictException('The run no longer belongs to a campaign.')
      }
    }

    const { CampaignTcrComplianceService } =
      await import('@/campaigns/tcrCompliance/services/campaignTcrCompliance.service.js')
    const compliance = this.moduleRef.get(CampaignTcrComplianceService, {
      strict: false,
    })
    const queued = await compliance.resubmitAgenticCompliance(
      campaignId,
      historical ? { historicalRun: historical } : { runId },
    )
    return toStaffAgentRun(
      await this.client.agentRun.findUniqueOrThrow({
        where: { id: queued.runId },
      }),
    )
  }

  async detail(runId: string): Promise<{
    run: StaffAgentRun
    artifact: Record<string, unknown> | null
    conversationLog: string | null
  }> {
    const found = await findComplianceRun(this.client, runId)
    if (!found) {
      throw new NotFoundException(`no agent run found with id "${runId}"`)
    }

    if (found.engine === 'gp-api') {
      const messages = await this.client.agentMessage.findMany({
        where: { agentRunId: found.run.id },
        orderBy: { index: Prisma.SortOrder.asc },
        select: { role: true, parts: true },
      })
      return {
        run: toStaffAgentRun(found.run),
        artifact: isJsonObject(found.run.artifact) ? found.run.artifact : null,
        conversationLog: transcriptOf(messages),
      }
    }

    const run = found.run
    const artifact =
      run.artifactBucket && run.artifactKey
        ? await this.loadArtifact(run.artifactBucket, run.artifactKey, runId)
        : null

    const conversationLog = run.artifactBucket
      ? await this.loadConversationLog(
          run.artifactBucket,
          run.experimentType,
          runId,
        )
      : null

    return { run, artifact, conversationLog }
  }

  // getFile returns undefined on a missing key (NoSuchKey is swallowed there),
  // so a still-RUNNING run or an absent artifact maps to null, not a 500.
  private async loadArtifact(
    bucket: string,
    key: string,
    runId: string,
  ): Promise<Record<string, unknown> | null> {
    const raw = await this.s3.getFile(bucket, key)
    if (!raw) return null
    try {
      return parseArtifact(raw)
    } catch {
      this.logger.error({ runId }, 'agent-run artifact is not valid JSON')
      return null
    }
  }

  private async loadConversationLog(
    bucket: string,
    experimentType: string,
    runId: string,
  ): Promise<string | null> {
    const key = `${experimentType}/${runId}/logs/workspace/conversation.log`
    return (await this.s3.getFile(bucket, key)) ?? null
  }
}
