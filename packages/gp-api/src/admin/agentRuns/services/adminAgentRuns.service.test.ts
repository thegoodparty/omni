import { NotFoundException } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import {
  AgentRun,
  AgentRunStatus,
  ExperimentRun,
  ExperimentRunStatus,
  Prisma,
} from '../../../generated/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { AdminAgentRunsService } from './adminAgentRuns.service'

const RECORD_ID = 'ckkj2l38s0000xtn9xmfz8bbm'

const makeAgentRun = (overrides: Partial<AgentRun> = {}): AgentRun => ({
  id: 'run-agent-1',
  agentName: 'compliance_setup',
  organizationSlug: 'org-1',
  status: AgentRunStatus.completed,
  dispatchGeneration: 'compat',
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
  dispatchGeneration: 'legacy',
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
    }
    agentMessage: { findMany: ReturnType<typeof vi.fn> }
  }
  const s3 = { getFile: vi.fn() }
  const moduleRef = { get: vi.fn() }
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
      },
      agentMessage: { findMany: vi.fn().mockResolvedValue([]) },
    }
    service = new AdminAgentRunsService(
      s3 as unknown as S3Service,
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
})
