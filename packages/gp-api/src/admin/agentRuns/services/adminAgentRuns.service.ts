import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { ExperimentRun, Prisma } from '../../../generated/prisma'
import {
  AgentRunCandidateSummary,
  AgentRunListItem,
  AgentRunsListQuery,
  ComplianceStage,
  PaginatedList,
} from '@goodparty_org/contracts'
import { AgentsService } from '@/agents/agents.service'
import { runsOnGpApi } from '@/agents/agents.registry'
import { CampaignTcrComplianceService } from '@/campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import { ComplianceSetupInputSchema } from '@/campaigns/tcrCompliance/complianceSetupAgent/complianceSetup.schema'
import { isTestUser } from '@/users/util/users.util'
import { ComplianceStateService } from '@/campaigns/tcrCompliance/services/complianceState.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { AgentJobContracts } from '@/generated/agent-job-contracts'
import { isJsonObject } from '@/shared/util/objects.util'
import {
  DEFAULT_PAGINATION_LIMIT,
  DEFAULT_PAGINATION_OFFSET,
} from '@/shared/constants/paginationOptions.consts'
import {
  COMPLIANCE_SETUP_AGENT,
  agentStatusesFor,
  findComplianceRun,
  findLaterFinishedComplianceRun,
  isFinishedRunStatus,
  toExperimentRun,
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

const campaignIdFromParams = (params: unknown): number | null => {
  if (!isJsonObject(params)) return null
  const campaignId = params['campaign_id'] ?? params['campaignId']
  return typeof campaignId === 'number' ? campaignId : null
}

// Retry re-dispatches as the run's candidate, so only experiments whose params
// carry a clerk_user_id are retryable. Today that is compliance_setup; the
// `satisfies` keeps this list honest against the generated contract keys.
const DISPATCHABLE_EXPERIMENT_TYPES = [
  'compliance_setup',
] as const satisfies readonly (keyof AgentJobContracts)[]

type DispatchableExperimentType = (typeof DISPATCHABLE_EXPERIMENT_TYPES)[number]

type DispatchParams = AgentJobContracts[DispatchableExperimentType]['Input']

const isDispatchableExperimentType = (
  type: string,
): type is DispatchableExperimentType =>
  DISPATCHABLE_EXPERIMENT_TYPES.some((known) => known === type)

const clerkUserIdFromParams = (params: unknown): string | null => {
  if (!isJsonObject(params)) return null
  const clerkUserId = params['clerk_user_id']
  return typeof clerkUserId === 'string' ? clerkUserId : null
}

const toListItem = (run: ExperimentRun): AgentRunListItem => ({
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
export class AdminAgentRunsService extends createPrismaBase(
  MODELS.ExperimentRun,
) {
  constructor(
    private readonly s3: S3Service,
    private readonly experimentRuns: ExperimentRunsService,
    private readonly complianceState: ComplianceStateService,
    private readonly moduleRef: ModuleRef,
  ) {
    super()
  }

  // Resolved lazily rather than injected: AdminModule sits outside
  // CampaignsModule's import graph, and CampaignsModule's own edges are already
  // forwardRef'd around payments and websites.
  private get complianceDispatch() {
    return this.moduleRef.get(CampaignTcrComplianceService, { strict: false })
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
    const where: Prisma.ExperimentRunWhereInput = {
      ...(experimentType ? { experimentType } : {}),
      ...(status ? { status } : {}),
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

    // Only compliance_setup can live on gp-api's engine, so every other query
    // is answered by the PMF Engine's table alone. Both tables are read over
    // the same window so the merged page keeps its offset.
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

    const [runs, total, agentRuns, agentTotal] = await Promise.all([
      this.model.findMany({
        where,
        orderBy: { createdAt: Prisma.SortOrder.desc },
        ...(includeGpApiRuns
          ? { take: window }
          : { skip: offset, take: limit }),
      }),
      this.model.count({ where }),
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

    const merged = [...runs, ...agentRuns.map(toExperimentRun)].toSorted(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    )

    return {
      data: (includeGpApiRuns ? merged.slice(offset, window) : runs).map(
        toListItem,
      ),
      meta: { total: total + agentTotal, offset, limit },
    }
  }

  // Re-dispatches a finished run as the same candidate. The original is
  // untouched: a fresh experiment_run + SQS message on the PMF Engine, or a
  // fresh AgentRun + agentRun job on gp-api's own engine.
  async retry(runId: string): Promise<ExperimentRun> {
    const found = await findComplianceRun(this.client, runId)
    if (!found) {
      throw new NotFoundException(`no agent run found with id "${runId}"`)
    }
    // Both engines' rows are normalized into the staff surface shape before the
    // guards run, so the retry rules below are written once.
    const run = found.engine === 'pmf' ? found.run : toExperimentRun(found.run)

    // A live run is still in flight; re-dispatching it would spawn a second
    // parallel worker on the same params (duplicate domain buy / TCR submit).
    // AWAITING_RESUME (the resume sweep will re-dispatch it) and SUPERSEDED (a
    // resume successor was already dispatched and may still be running) are also
    // in-flight from this record's perspective — retrying them races that
    // successor. To recover a dead resume chain, retry its FAILED successor (the
    // latest run), not the SUPERSEDED predecessor.
    if (!isFinishedRunStatus(run.status)) {
      throw new ConflictException(
        'run is still in flight (QUEUED, RUNNING, AWAITING_RESUME, or ' +
          'SUPERSEDED); only finished runs can be retried',
      )
    }

    if (!isDispatchableExperimentType(run.experimentType)) {
      throw new BadRequestException(
        `experiment type "${run.experimentType}" cannot be re-dispatched`,
      )
    }

    const sdkInput =
      found.engine === 'gp-api'
        ? ComplianceSetupInputSchema.parse(found.run.input)
        : null
    const campaignId = sdkInput?.campaignId ?? campaignIdFromParams(run.params)
    const clerkUserId = clerkUserIdFromParams(run.params)
    if (!sdkInput && !clerkUserId) {
      throw new BadRequestException(
        'run params carry no clerk_user_id; cannot re-dispatch as the ' +
          'candidate',
      )
    }

    // The compliance_setup agent refuses to resubmit while the campaign carries
    // an unresolved rejection (instruction.md, `tcr_rejected`), so a retry here
    // queues a run that reads state, fails identically, and still bills. Gate on
    // the DERIVED stage, not `status === 'rejected'`: `error` derives the same
    // stage and is an equally guaranteed no-op, but its recovery differs
    // (`kickoff_sent_at = NULL` rather than a status reset).
    if (campaignId !== null) {
      const stage = await this.complianceState.getStageForCampaign(campaignId)
      if (stage === ComplianceStage.tcr_rejected) {
        throw new ConflictException(
          'This campaign has an unresolved CampaignVerify rejection, so ' +
            'retrying will not resubmit to Peerly. Correct the underlying ' +
            'data and clear the rejection first — see ' +
            'recover-rejected-10dlc-compliance.',
        )
      }
    }

    const tcrCompliance =
      campaignId === null
        ? null
        : await this.client.tcrCompliance.findUnique({
            where: { campaignId },
            select: { id: true },
          })
    if (sdkInput && sdkInput.tcrComplianceId !== tcrCompliance?.id) {
      throw new ConflictException('The compliance filing has been replaced')
    }

    if (!tcrCompliance || campaignId === null) {
      return this.dispatch(run, null, clerkUserId)
    }

    const seam = this.complianceDispatch
    const claim = await seam.claimComplianceSetupDispatch(tcrCompliance.id, {
      requireNoRun: false,
    })
    if (!claim.claimed) {
      throw new ConflictException(
        'a compliance dispatch is already in progress for this campaign',
      )
    }

    try {
      const live = await seam.findLiveComplianceSetupRun({
        organizationSlug: run.organizationSlug,
        campaignId,
        exceptRunId: run.runId,
      })
      if (live) {
        throw new ConflictException(
          `Compliance run ${live} is active. Wait for it to finish.`,
        )
      }
      const laterFinished = await findLaterFinishedComplianceRun(
        this.client,
        run.organizationSlug,
        campaignId,
        run.createdAt,
      )
      if (laterFinished) {
        throw new ConflictException(
          `A newer compliance run (${laterFinished}) already completed.`,
        )
      }

      return await this.dispatch(
        run,
        { campaignId, id: tcrCompliance.id, timestamp: claim.claimTimestamp },
        clerkUserId,
      )
    } finally {
      await seam.releaseComplianceSetupDispatch(
        tcrCompliance.id,
        claim.claimTimestamp,
        { requireNoRun: false },
      )
    }
  }

  // The engine comes from the same per-agent switch every other product
  // dispatch reads, never from which table the old run happens to live in: a
  // revert of the switch has to send retries back where they came from.
  private async dispatch(
    run: ExperimentRun,
    claim: { campaignId: number; id: string; timestamp: Date } | null,
    clerkUserId: string | null,
  ): Promise<ExperimentRun> {
    const runsOnSdk = runsOnGpApi(COMPLIANCE_SETUP_AGENT)
    if (!runsOnSdk) {
      const params = clerkUserId
        ? this.reDispatchParams(run.params)
        : await this.pmfParamsForSdkRun(run)
      const dispatched = await this.experimentRuns.dispatchRun({
        type: COMPLIANCE_SETUP_AGENT,
        organizationSlug: run.organizationSlug,
        clerkUserId: params.clerk_user_id,
        params,
      })
      if (!dispatched) {
        throw new BadGatewayException(
          'agent dispatch is not configured for this environment',
        )
      }
      if (claim) {
        await this.client.tcrCompliance.updateMany({
          where: { id: claim.id, agenticDispatchAttemptedAt: claim.timestamp },
          data: { agenticRunId: dispatched.runId },
        })
      }
      return dispatched
    }

    if (!claim) {
      throw new BadRequestException('The campaign has no compliance filing')
    }
    const campaign = await this.client.campaign.findFirst({
      where: { id: claim.campaignId, organizationSlug: run.organizationSlug },
      include: { user: true, organization: true },
    })
    if (!campaign?.user || !campaign.isPro) {
      throw new ConflictException('The campaign is not eligible for setup')
    }
    if (isTestUser(campaign.user) || campaign.organization?.testModeCreatedAt) {
      throw new ConflictException('Test campaigns do not start compliance runs')
    }
    const params = isJsonObject(run.params) ? run.params : {}
    const input = ComplianceSetupInputSchema.safeParse({
      organizationSlug: run.organizationSlug,
      campaignId: campaign.id,
      tcrComplianceId: claim.id,
      candidateLastName: campaign.user.lastName,
      electionDate: campaign.details.electionDate,
      domainBudgetCapUsd:
        params['domainBudgetCapUsd'] ?? params['domain_budget_cap_usd'],
    })
    if (!input.success) {
      const fields = input.error.issues.map(({ path }) => {
        switch (path[0]) {
          case 'candidateLastName':
            return 'candidate last name'
          case 'electionDate':
            return 'election date (YYYY-MM-DD)'
          case 'domainBudgetCapUsd':
            return 'domain budget ($1–$30)'
          default:
            return 'saved compliance setup data'
        }
      })
      throw new BadRequestException(
        `Fix the ${fields.join(' and ')} before retrying compliance setup.`,
      )
    }
    const agents = this.moduleRef.get(AgentsService, { strict: false })
    return this.client.$transaction(async (tx) => {
      const { runId } = await agents.run(COMPLIANCE_SETUP_AGENT, input.data, {
        tx,
      })
      const stamped = await tx.tcrCompliance.updateMany({
        where: { id: claim.id, agenticDispatchAttemptedAt: claim.timestamp },
        data: { agenticRunId: runId },
      })
      if (stamped.count === 0) {
        throw new ConflictException('The compliance dispatch claim expired')
      }
      return toExperimentRun(
        await tx.agentRun.findUniqueOrThrow({ where: { id: runId } }),
      )
    })
  }

  // params were validated against this experiment's Input at the original
  // dispatch and persisted unchanged, so re-forward them as that Input. Override
  // trigger to recovery_resume so the agent treats this as a re-dispatch (consult
  // durable gp-api state), not a first-time dispatch that would re-run paid side
  // effects (domain purchase, TCR submission). Drop a stale run_id so the agent
  // falls back to the fresh dispatch's run id rather than filing the artifact
  // under the original run.
  private reDispatchParams(params: unknown): DispatchParams {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const storedParams = params as DispatchParams
    return {
      ...storedParams,
      trigger: 'recovery_resume',
      run_id: undefined,
    }
  }

  private async pmfParamsForSdkRun(
    run: ExperimentRun,
  ): Promise<DispatchParams> {
    const input = ComplianceSetupInputSchema.parse(run.params)
    const campaign = await this.client.campaign.findFirst({
      where: { id: input.campaignId, organizationSlug: run.organizationSlug },
      include: { user: true },
    })
    if (!campaign?.user?.clerkId) {
      throw new BadRequestException('The campaign owner has no Clerk user')
    }
    return {
      campaign_id: input.campaignId,
      clerk_user_id: campaign.user.clerkId,
      candidate_first_name: campaign.user.firstName ?? '',
      candidate_last_name: input.candidateLastName,
      election_date: input.electionDate,
      domain_budget_cap_usd: input.domainBudgetCapUsd,
      trigger: 'recovery_resume',
    }
  }

  async detail(runId: string): Promise<{
    run: ExperimentRun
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
        run: toExperimentRun(found.run),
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
