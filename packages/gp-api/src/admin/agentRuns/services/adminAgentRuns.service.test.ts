import {
  BadGatewayException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { AgentsService } from '@/agents/agents.service'
import {
  AgentRun,
  AgentRunStatus,
  ExperimentRun,
  ExperimentRunStatus,
  Prisma,
} from '../../../generated/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ComplianceStage } from '@goodparty_org/contracts'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { ComplianceStateService } from '@/campaigns/tcrCompliance/services/complianceState.service'
import { AdminAgentRunsService } from './adminAgentRuns.service'

const RECORD_ID = 'ckkj2l38s0000xtn9xmfz8bbm'

const makeAgentRun = (overrides: Partial<AgentRun> = {}): AgentRun => ({
  id: 'run-agent-1',
  agentName: 'compliance_setup',
  organizationSlug: 'org-1',
  status: AgentRunStatus.completed,
  manifest: {} as Prisma.JsonValue,
  shapeHash: 'hash',
  input: {
    organizationSlug: 'org-1',
    campaignId: 42,
    tcrComplianceId: RECORD_ID,
    candidateLastName: 'Lovelace',
    electionDate: '2026-11-03',
    resumeAttempts: 2,
  } as Prisma.JsonValue,
  artifact: null,
  error: null,
  startedAt: null,
  finishedAt: null,
  createdAt: new Date('2026-05-02T00:00:00Z'),
  updatedAt: new Date('2026-05-02T00:00:00Z'),
  ...overrides,
})

const makeRun = (overrides: Partial<ExperimentRun> = {}): ExperimentRun => ({
  runId: 'run-1',
  organizationSlug: 'org-1',
  experimentType: 'compliance_setup',
  status: ExperimentRunStatus.COMPLETED,
  priority: 'DEFAULT',
  params: {
    campaign_id: 42,
    candidate_first_name: 'Ada',
    candidate_last_name: 'Lovelace',
    clerk_user_id: 'user_abc',
    election_date: '2026-11-03',
    trigger: 'initial',
  } as Prisma.JsonValue,
  artifactBucket: 'agent-artifacts',
  artifactKey: 'compliance_setup/run-1/artifact.json',
  durationSeconds: 12.5,
  costUsd: 0.42,
  error: null,
  stage: null,
  dataQuality: null,
  resumeScheduledFor: null,
  resumeAttempts: 0,
  createdAt: new Date('2026-05-01T00:00:00Z'),
  updatedAt: new Date('2026-05-01T00:10:00Z'),
  ...overrides,
})

describe('AdminAgentRunsService', () => {
  let service: AdminAgentRunsService
  let mockModel: {
    findMany: ReturnType<typeof vi.fn>
    count: ReturnType<typeof vi.fn>
    findUniqueOrThrow: ReturnType<typeof vi.fn>
  }
  let mockClient: {
    experimentRun: {
      findUnique: ReturnType<typeof vi.fn>
      findFirst: ReturnType<typeof vi.fn>
      findMany: ReturnType<typeof vi.fn>
    }
    agentRun: {
      findFirst: ReturnType<typeof vi.fn>
      findMany: ReturnType<typeof vi.fn>
      count: ReturnType<typeof vi.fn>
      findUniqueOrThrow: ReturnType<typeof vi.fn>
    }
    agentMessage: { findMany: ReturnType<typeof vi.fn> }
    campaign: { findFirst: ReturnType<typeof vi.fn> }
    tcrCompliance: {
      findUnique: ReturnType<typeof vi.fn>
      updateMany: ReturnType<typeof vi.fn>
    }
    $transaction: ReturnType<typeof vi.fn>
  }
  const s3 = { getFile: vi.fn() }
  const experimentRuns = { dispatchRun: vi.fn() }
  const complianceState = { getStageForCampaign: vi.fn() }
  const dispatchSeam = {
    findLiveComplianceSetupRun: vi.fn(),
    claimComplianceSetupDispatch: vi.fn(),
    releaseComplianceSetupDispatch: vi.fn(),
  }
  const agents = { run: vi.fn() }
  const moduleRef = {
    get: vi.fn((token: unknown) =>
      token === AgentsService ? agents : dispatchSeam,
    ),
  }
  const logger = createMockLogger()

  beforeEach(() => {
    vi.clearAllMocks()

    mockModel = {
      findMany: vi.fn(),
      count: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    }

    // Default: every run lives on the PMF Engine's table, so the pre-existing
    // cases keep exercising the pmf path.
    mockClient = {
      experimentRun: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
      agentRun: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUniqueOrThrow: vi.fn().mockResolvedValue(null),
      },
      agentMessage: { findMany: vi.fn().mockResolvedValue([]) },
      campaign: {
        findFirst: vi.fn().mockResolvedValue({
          id: 42,
          isPro: true,
          user: {
            email: 'candidate@example.com',
            clerkId: 'user_abc',
            lastName: 'Lovelace',
          },
          details: { electionDate: '2026-11-03' },
        }),
      },
      tcrCompliance: {
        findUnique: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: vi.fn(
        async (work: (tx: typeof mockClient) => Promise<ExperimentRun>) =>
          work(mockClient),
      ),
    }
    dispatchSeam.claimComplianceSetupDispatch.mockResolvedValue({
      claimed: true,
      claimTimestamp: new Date('2026-05-02T00:00:00Z'),
    })
    agents.run.mockResolvedValue({ runId: 'run-successor' })
    dispatchSeam.releaseComplianceSetupDispatch.mockResolvedValue(undefined)
    dispatchSeam.findLiveComplianceSetupRun.mockResolvedValue(null)

    complianceState.getStageForCampaign.mockResolvedValue(
      ComplianceStage.awaiting_pin,
    )

    service = new AdminAgentRunsService(
      s3 as unknown as S3Service,
      experimentRuns as unknown as ExperimentRunsService,
      complianceState as unknown as ComplianceStateService,
      moduleRef as unknown as ModuleRef,
    )
    Object.defineProperty(service, 'model', {
      get: () => mockModel,
      configurable: true,
    })
    Object.defineProperty(service, 'client', {
      get: () => mockClient,
      configurable: true,
    })
    Object.defineProperty(service, 'logger', {
      get: () => logger,
      configurable: true,
    })
  })

  describe('list', () => {
    it('maps rows with a candidate summary and returns the meta envelope', async () => {
      mockModel.findMany.mockResolvedValue([makeRun()])
      mockModel.count.mockResolvedValue(1)

      const result = await service.list({ offset: 0, limit: 20 })

      expect(result).toEqual({
        data: [
          {
            runId: 'run-1',
            experimentType: 'compliance_setup',
            status: ExperimentRunStatus.COMPLETED,
            organizationSlug: 'org-1',
            candidate: {
              firstName: 'Ada',
              lastName: 'Lovelace',
              campaignId: 42,
            },
            durationSeconds: 12.5,
            costUsd: 0.42,
            createdAt: new Date('2026-05-01T00:00:00Z'),
            stage: null,
            dataQuality: null,
            resumeScheduledFor: null,
            resumeAttempts: 0,
          },
        ],
        meta: { total: 1, offset: 0, limit: 20 },
      })
    })

    it('returns a null candidate when params carry no candidate fields', async () => {
      mockModel.findMany.mockResolvedValue([
        makeRun({
          experimentType: 'meeting_briefing',
          params: { officialName: 'Some Mayor' } as Prisma.JsonValue,
        }),
      ])
      mockModel.count.mockResolvedValue(1)

      const { data } = await service.list({})

      expect(data[0]?.candidate).toBeNull()
    })

    it('narrows the query by every supplied filter, ordered createdAt desc', async () => {
      mockModel.findMany.mockResolvedValue([])
      mockModel.count.mockResolvedValue(0)

      const createdAfter = new Date('2026-05-01T00:00:00Z')
      const createdBefore = new Date('2026-05-31T00:00:00Z')
      await service.list({
        offset: 10,
        limit: 5,
        experimentType: 'compliance_setup',
        status: ExperimentRunStatus.FAILED,
        organizationSlug: 'org-9',
        createdAfter,
        createdBefore,
      })

      const expectedWhere = {
        experimentType: 'compliance_setup',
        status: ExperimentRunStatus.FAILED,
        organizationSlug: 'org-9',
        createdAt: { gte: createdAfter, lte: createdBefore },
      }
      expect(mockModel.findMany).toHaveBeenCalledWith({
        where: expectedWhere,
        orderBy: { createdAt: Prisma.SortOrder.desc },
        take: 15,
      })
      expect(mockModel.count).toHaveBeenCalledWith({ where: expectedWhere })
    })

    it('builds an empty where clause when no filters are supplied', async () => {
      mockModel.findMany.mockResolvedValue([])
      mockModel.count.mockResolvedValue(0)

      await service.list({})

      expect(mockModel.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      )
      expect(mockClient.agentRun.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { agentName: 'compliance_setup' } }),
      )
    })

    it("merges compliance_setup runs from gp-api's engine into one newest-first page", async () => {
      mockModel.findMany.mockResolvedValue([makeRun()])
      mockModel.count.mockResolvedValue(1)
      mockClient.agentRun.findMany.mockResolvedValue([
        makeAgentRun({
          id: 'run-sdk',
          status: AgentRunStatus.completed,
          createdAt: new Date('2026-05-02T00:00:00Z'),
        }),
      ])
      mockClient.agentRun.count.mockResolvedValue(1)

      const result = await service.list({
        experimentType: 'compliance_setup',
        limit: 1,
        offset: 0,
      })

      expect(mockClient.agentRun.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { agentName: 'compliance_setup' },
        }),
      )
      // The page holds the newest run overall, and its status speaks the PMF
      // Engine's vocabulary so gp-admin's badge map still applies.
      expect(result.data.map((run) => run.runId)).toEqual(['run-sdk'])
      expect(result.data[0]?.status).toBe(ExperimentRunStatus.COMPLETED)
      expect(result.meta.total).toBe(2)
    })

    it('maps an AWAITING_RESUME filter to a status no gp-api run can hold', async () => {
      mockModel.findMany.mockResolvedValue([])
      mockModel.count.mockResolvedValue(0)

      await service.list({
        experimentType: 'compliance_setup',
        status: ExperimentRunStatus.AWAITING_RESUME,
      })

      expect(mockClient.agentRun.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { agentName: 'compliance_setup', status: { in: [] } },
        }),
      )
    })
  })

  describe('detail', () => {
    it('composes the run, parsed artifact, and conversation log from S3', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(makeRun())
      s3.getFile.mockImplementation(async (_bucket: string, key: string) =>
        key.endsWith('artifact.json')
          ? JSON.stringify({
              stage: 'tcr_submitted',
              domain: { name: 'x.org' },
            })
          : 'tool: search_domain\ntool: purchase_domain\n',
      )

      const result = await service.detail('run-1')

      expect(s3.getFile).toHaveBeenCalledWith(
        'agent-artifacts',
        'compliance_setup/run-1/artifact.json',
      )
      expect(s3.getFile).toHaveBeenCalledWith(
        'agent-artifacts',
        'compliance_setup/run-1/logs/workspace/conversation.log',
      )
      expect(result.run.runId).toBe('run-1')
      expect(result.artifact).toEqual({
        stage: 'tcr_submitted',
        domain: { name: 'x.org' },
      })
      expect(result.conversationLog).toBe(
        'tool: search_domain\ntool: purchase_domain\n',
      )
    })

    it('returns conversationLog null without throwing when the log object is missing', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(makeRun())
      s3.getFile.mockImplementation(async (_bucket: string, key: string) =>
        key.endsWith('artifact.json')
          ? JSON.stringify({ stage: 'done' })
          : undefined,
      )

      const result = await service.detail('run-1')

      expect(result.conversationLog).toBeNull()
      expect(result.artifact).toEqual({ stage: 'done' })
    })

    it('returns null artifact and conversation log without touching S3 for a RUNNING run', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({
          status: ExperimentRunStatus.RUNNING,
          artifactBucket: null,
          artifactKey: null,
        }),
      )

      const result = await service.detail('run-1')

      expect(result.artifact).toBeNull()
      expect(result.conversationLog).toBeNull()
      expect(s3.getFile).not.toHaveBeenCalled()
    })

    it('returns null artifact (logged) when the artifact JSON is malformed', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(makeRun())
      s3.getFile.mockImplementation(async (_bucket: string, key: string) =>
        key.endsWith('artifact.json') ? '{not json' : undefined,
      )

      const result = await service.detail('run-1')

      expect(result.artifact).toBeNull()
      expect(logger.error).toHaveBeenCalled()
    })

    it('returns not found when neither engine has the run', async () => {
      await expect(service.detail('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      )
      expect(s3.getFile).not.toHaveBeenCalled()
    })

    it('reads a gp-api run from its own table with the artifact and transcript', async () => {
      mockClient.agentRun.findFirst.mockResolvedValue(
        makeAgentRun({
          id: 'run-sdk',
          artifact: { outcome: 'wait', reason: 'dns' } as Prisma.JsonValue,
        }),
      )
      mockClient.agentMessage.findMany.mockResolvedValue([
        { role: 'assistant', parts: [{ type: 'text', text: 'hello' }] },
        { role: 'tool', parts: [{ type: 'tool-result' }] },
      ])

      const result = await service.detail('run-sdk')

      expect(mockClient.experimentRun.findUnique).toHaveBeenCalledWith({
        where: { runId: 'run-sdk' },
      })
      expect(mockClient.agentRun.findFirst).toHaveBeenCalledWith({
        where: { id: 'run-sdk', agentName: 'compliance_setup' },
      })
      expect(result.run.runId).toBe('run-sdk')
      expect(result.run.status).toBe(ExperimentRunStatus.COMPLETED)
      expect(result.run.resumeAttempts).toBe(2)
      expect(result.artifact).toEqual({ outcome: 'wait', reason: 'dns' })
      expect(result.conversationLog).toBe('assistant: hello')
      expect(s3.getFile).not.toHaveBeenCalled()
    })

    it('rejects with not-found when neither table holds the run', async () => {
      await expect(service.detail('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      )
      expect(s3.getFile).not.toHaveBeenCalled()
    })
  })

  describe('retry', () => {
    it('re-dispatches with the stored type, org, params, and clerk_user_id, and returns the new run', async () => {
      const run = makeRun()
      const newRun = makeRun({
        runId: 'run-2',
        status: ExperimentRunStatus.RUNNING,
        artifactBucket: null,
        artifactKey: null,
        durationSeconds: null,
        costUsd: null,
      })
      mockClient.experimentRun.findUnique.mockResolvedValue(run)
      experimentRuns.dispatchRun.mockResolvedValue(newRun)

      const result = await service.retry('run-1')

      expect(experimentRuns.dispatchRun).toHaveBeenCalledWith({
        type: 'compliance_setup',
        organizationSlug: 'org-1',
        clerkUserId: 'user_abc',
        // trigger flips initial -> recovery_resume so the re-dispatch resumes
        // from durable state instead of re-running paid side effects.
        params: {
          campaign_id: 42,
          candidate_first_name: 'Ada',
          candidate_last_name: 'Lovelace',
          clerk_user_id: 'user_abc',
          election_date: '2026-11-03',
          trigger: 'recovery_resume',
        },
      })
      expect(result).toBe(newRun)
    })

    it('drops a stale run_id so the agent uses the fresh dispatch run id', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({
          params: {
            campaign_id: 42,
            candidate_first_name: 'Ada',
            candidate_last_name: 'Lovelace',
            clerk_user_id: 'user_abc',
            election_date: '2026-11-03',
            trigger: 'initial',
            run_id: 'stale-run-id',
          } as Prisma.JsonValue,
        }),
      )
      experimentRuns.dispatchRun.mockResolvedValue(makeRun({ runId: 'run-2' }))

      await service.retry('run-1')

      const dispatchCall = experimentRuns.dispatchRun.mock.calls[0]
      if (!dispatchCall) throw new Error('expected dispatchRun to be called')
      const dispatchedParams = dispatchCall[0].params
      expect(dispatchedParams.run_id).toBeUndefined()
      expect(dispatchedParams.trigger).toBe('recovery_resume')
    })

    it('rejects with 409 and never dispatches when the run is still RUNNING', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.RUNNING }),
      )

      await expect(service.retry('run-1')).rejects.toBeInstanceOf(
        ConflictException,
      )
      expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
    })

    it('rejects with 409 and never dispatches when the run is still QUEUED', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.QUEUED }),
      )

      await expect(service.retry('run-1')).rejects.toBeInstanceOf(
        ConflictException,
      )
      expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
    })

    it.each([
      ExperimentRunStatus.AWAITING_RESUME,
      ExperimentRunStatus.SUPERSEDED,
    ])(
      'rejects with 409 and never dispatches when the run is %s (a ' +
        'resume successor may be in flight)',
      async (status) => {
        mockClient.experimentRun.findUnique.mockResolvedValue(
          makeRun({ status }),
        )

        await expect(service.retry('run-1')).rejects.toBeInstanceOf(
          ConflictException,
        )
        expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
      },
    )

    it('rejects with 409 and never dispatches when the campaign is at tcr_rejected', async () => {
      // The agent refuses to resubmit at this stage, so dispatching would burn
      // a paid run that fails identically. FAILED is the realistic status here:
      // the operator is looking at the failed run and clicking Retry.
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.FAILED }),
      )
      complianceState.getStageForCampaign.mockResolvedValue(
        ComplianceStage.tcr_rejected,
      )

      await expect(service.retry('run-1')).rejects.toBeInstanceOf(
        ConflictException,
      )
      expect(complianceState.getStageForCampaign).toHaveBeenCalledWith(42)
      expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
    })

    it('names the recovery runbook in the tcr_rejected refusal so the operator knows the next step', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.FAILED }),
      )
      complianceState.getStageForCampaign.mockResolvedValue(
        ComplianceStage.tcr_rejected,
      )

      await expect(service.retry('run-1')).rejects.toThrow(
        'recover-rejected-10dlc-compliance',
      )
    })

    it('still re-dispatches a FAILED run whose campaign is not rejected', async () => {
      const newRun = makeRun({ runId: 'run-2' })
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.FAILED }),
      )
      complianceState.getStageForCampaign.mockResolvedValue(
        ComplianceStage.pending_website_live,
      )
      experimentRuns.dispatchRun.mockResolvedValue(newRun)

      const result = await service.retry('run-1')

      expect(experimentRuns.dispatchRun).toHaveBeenCalledTimes(1)
      expect(result).toBe(newRun)
    })

    it('dispatches without a compliance read when params carry no campaign_id', async () => {
      // Nothing to derive a stage from, so the guard deliberately abstains
      // rather than blocking a retry it cannot evaluate.
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({
          params: {
            candidate_first_name: 'Ada',
            candidate_last_name: 'Lovelace',
            clerk_user_id: 'user_abc',
            trigger: 'initial',
          } as Prisma.JsonValue,
        }),
      )
      experimentRuns.dispatchRun.mockResolvedValue(makeRun({ runId: 'run-2' }))

      await service.retry('run-1')

      expect(complianceState.getStageForCampaign).not.toHaveBeenCalled()
      expect(experimentRuns.dispatchRun).toHaveBeenCalledTimes(1)
    })

    it('rejects with 400 (wrong-type message) for a realistic non-retryable run, never dispatching', async () => {
      // A real meeting_briefing run carries no clerk_user_id; the type guard
      // must fire first so the message names the actual reason. Asserting the
      // message (not just the 400) keeps the type guard from being shadowed by
      // the clerk_user_id guard.
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({
          experimentType: 'meeting_briefing',
          params: {
            officialName: 'Some Mayor',
            state: 'NY',
          } as Prisma.JsonValue,
        }),
      )

      await expect(service.retry('run-1')).rejects.toThrow(
        'cannot be re-dispatched',
      )
      expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
    })

    it('rejects with 400 (missing-clerk message) when a retryable run lacks clerk_user_id, never dispatching', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({
          params: {
            campaign_id: 42,
            candidate_first_name: 'Ada',
            candidate_last_name: 'Lovelace',
          } as Prisma.JsonValue,
        }),
      )

      await expect(service.retry('run-1')).rejects.toThrow('clerk_user_id')
      expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
    })

    it('propagates the not-found error for an unknown runId, never dispatching', async () => {
      mockClient.experimentRun.findUnique.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('No ExperimentRun found', {
          code: 'P2025',
          clientVersion: 'test',
        }),
      )

      await expect(service.retry('missing')).rejects.toThrow()
      expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
    })

    it('surfaces 502 when dispatch is not configured (dispatchRun returns nothing)', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(makeRun())
      experimentRuns.dispatchRun.mockResolvedValue(undefined)

      await expect(service.retry('run-1')).rejects.toBeInstanceOf(
        BadGatewayException,
      )
    })

    it('claims and re-gates through the shared dispatch seam before dispatching', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.FAILED }),
      )
      mockClient.tcrCompliance.findUnique.mockResolvedValue({ id: RECORD_ID })
      experimentRuns.dispatchRun.mockResolvedValue(makeRun({ runId: 'run-2' }))

      const result = await service.retry('run-1')

      expect(dispatchSeam.claimComplianceSetupDispatch).toHaveBeenCalledWith(
        RECORD_ID,
        { requireNoRun: false },
      )
      expect(dispatchSeam.findLiveComplianceSetupRun).toHaveBeenCalledWith({
        organizationSlug: 'org-1',
        campaignId: 42,
        exceptRunId: 'run-1',
      })
      expect(dispatchSeam.releaseComplianceSetupDispatch).toHaveBeenCalledTimes(
        1,
      )
      expect(result.runId).toBe('run-2')
    })

    it('refuses with 409 and never dispatches while either engine has a live run', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.FAILED }),
      )
      mockClient.tcrCompliance.findUnique.mockResolvedValue({ id: RECORD_ID })
      dispatchSeam.findLiveComplianceSetupRun.mockResolvedValue('run-live')

      await expect(service.retry('run-1')).rejects.toBeInstanceOf(
        ConflictException,
      )
      expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
      expect(dispatchSeam.releaseComplianceSetupDispatch).toHaveBeenCalledWith(
        RECORD_ID,
        new Date('2026-05-02T00:00:00Z'),
        { requireNoRun: false },
      )
    })

    it('refuses with 409 and never dispatches while another dispatch holds the claim', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.FAILED }),
      )
      mockClient.tcrCompliance.findUnique.mockResolvedValue({ id: RECORD_ID })
      dispatchSeam.claimComplianceSetupDispatch.mockResolvedValue({
        claimed: false,
        claimTimestamp: null,
      })

      await expect(service.retry('run-1')).rejects.toBeInstanceOf(
        ConflictException,
      )
      expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
    })

    it('releases the claim when dispatch is not configured', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.FAILED }),
      )
      mockClient.tcrCompliance.findUnique.mockResolvedValue({ id: RECORD_ID })
      experimentRuns.dispatchRun.mockResolvedValue(undefined)

      await expect(service.retry('run-1')).rejects.toBeInstanceOf(
        BadGatewayException,
      )
      expect(dispatchSeam.releaseComplianceSetupDispatch).toHaveBeenCalledWith(
        RECORD_ID,
        new Date('2026-05-02T00:00:00Z'),
        { requireNoRun: false },
      )
    })

    it(
      "re-dispatches on gp-api's engine when the agent switch routes there, " +
        'carrying the campaign identity and a fresh retry budget',
      async () => {
        vi.stubEnv('AGENTS_ON_GP_API', 'compliance_setup')
        mockClient.experimentRun.findUnique.mockResolvedValue(
          makeRun({ status: ExperimentRunStatus.FAILED }),
        )
        mockClient.tcrCompliance.findUnique.mockResolvedValue({ id: RECORD_ID })
        mockClient.agentRun.findUniqueOrThrow.mockResolvedValue(
          makeAgentRun({ id: 'run-successor', status: AgentRunStatus.queued }),
        )

        const result = await service.retry('run-1')

        expect(agents.run).toHaveBeenCalledWith(
          'compliance_setup',
          {
            organizationSlug: 'org-1',
            campaignId: 42,
            tcrComplianceId: RECORD_ID,
            candidateLastName: 'Lovelace',
            electionDate: '2026-11-03',
            domainBudgetCapUsd: 10,
            resumeAttempts: 0,
          },
          { tx: mockClient },
        )
        expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
        expect(result.runId).toBe('run-successor')
        expect(
          dispatchSeam.releaseComplianceSetupDispatch,
        ).toHaveBeenCalledTimes(1)
      },
    )

    it('releases the claim when the gp-api dispatch throws', async () => {
      vi.stubEnv('AGENTS_ON_GP_API', 'compliance_setup')
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.FAILED }),
      )
      mockClient.tcrCompliance.findUnique.mockResolvedValue({ id: RECORD_ID })
      agents.run.mockRejectedValue(new Error('model provider down'))

      await expect(service.retry('run-1')).rejects.toThrow(
        'model provider down',
      )
      expect(dispatchSeam.releaseComplianceSetupDispatch).toHaveBeenCalledTimes(
        1,
      )
    })

    it('refuses with 409 when a later run already finished this campaign', async () => {
      mockClient.experimentRun.findUnique.mockResolvedValue(
        makeRun({ status: ExperimentRunStatus.FAILED }),
      )
      mockClient.tcrCompliance.findUnique.mockResolvedValue({ id: RECORD_ID })
      mockClient.experimentRun.findFirst.mockResolvedValue(
        makeRun({
          runId: 'run-newer',
          status: ExperimentRunStatus.COMPLETED,
          createdAt: new Date('2026-06-01T00:00:00Z'),
        }),
      )

      await expect(service.retry('run-1')).rejects.toThrow('run-newer')
      expect(experimentRuns.dispatchRun).not.toHaveBeenCalled()
    })
  })
})
