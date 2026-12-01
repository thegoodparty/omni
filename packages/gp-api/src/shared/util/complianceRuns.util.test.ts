import { describe, expect, it, vi } from 'vitest'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  type AgentRun,
  type ExperimentRun,
  type Prisma,
} from '../../generated/prisma'
import {
  agentStatusesFor,
  findComplianceRun,
  findComplianceRunStatuses,
  findLaterFinishedComplianceRun,
  isFinishedRunStatus,
  toExperimentRun,
  type ComplianceRunReads,
} from './complianceRuns.util'

const pmfRun = (overrides: Partial<ExperimentRun> = {}): ExperimentRun => ({
  runId: 'run-pmf',
  organizationSlug: 'campaign-42',
  experimentType: 'compliance_setup',
  status: ExperimentRunStatus.FAILED,
  priority: 'DEFAULT',
  params: { campaign_id: 42 } as Prisma.JsonValue,
  artifactBucket: null,
  artifactKey: null,
  durationSeconds: null,
  costUsd: null,
  error: null,
  stage: null,
  dataQuality: null,
  resumeScheduledFor: null,
  resumeAttempts: 0,
  createdAt: new Date('2026-05-01T00:00:00Z'),
  updatedAt: new Date('2026-05-01T00:00:00Z'),
  ...overrides,
})

const agentRun = (overrides: Partial<AgentRun> = {}): AgentRun => ({
  id: 'run-agent',
  agentName: 'compliance_setup',
  organizationSlug: 'campaign-42',
  status: AgentRunStatus.running,
  manifest: {} as Prisma.JsonValue,
  shapeHash: 'hash',
  input: { campaign_id: 42 } as Prisma.JsonValue,
  artifact: null,
  error: null,
  startedAt: new Date('2026-05-02T00:00:00Z'),
  finishedAt: new Date('2026-05-02T00:01:40Z'),
  createdAt: new Date('2026-05-02T00:00:00Z'),
  updatedAt: new Date('2026-05-02T00:01:40Z'),
  ...overrides,
})

const reads = (overrides: {
  experimentRun?: Record<string, ReturnType<typeof vi.fn>>
  agentRun?: Record<string, ReturnType<typeof vi.fn>>
}): ComplianceRunReads =>
  ({
    experimentRun: {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      ...overrides.experimentRun,
    },
    agentRun: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      ...overrides.agentRun,
    },
  }) as unknown as ComplianceRunReads

describe('complianceRuns.util', () => {
  describe('findComplianceRun', () => {
    it('reads the PMF Engine table first and never touches the other', async () => {
      const client = reads({
        experimentRun: {
          findUnique: vi.fn().mockResolvedValue(pmfRun()),
        },
      })

      const found = await findComplianceRun(client, 'run-pmf')

      expect(found?.engine).toBe('pmf')
      expect(client.agentRun.findFirst).not.toHaveBeenCalled()
    })

    it('falls through to the gp-api table for a run only it holds', async () => {
      const client = reads({
        agentRun: { findFirst: vi.fn().mockResolvedValue(agentRun()) },
      })

      const found = await findComplianceRun(client, 'run-agent')

      expect(found?.engine).toBe('gp-api')
      expect(client.agentRun.findFirst).toHaveBeenCalledWith({
        where: { id: 'run-agent', agentName: 'compliance_setup' },
      })
    })

    it('returns null when neither table holds the id', async () => {
      expect(await findComplianceRun(reads({}), 'nope')).toBeNull()
    })
  })

  describe('findComplianceRunStatuses', () => {
    it('answers for ids on either table and normalizes the gp-api status', async () => {
      const client = reads({
        experimentRun: {
          findMany: vi
            .fn()
            .mockResolvedValue([
              { runId: 'run-pmf', status: ExperimentRunStatus.COMPLETED },
            ]),
        },
        agentRun: {
          findMany: vi
            .fn()
            .mockResolvedValue([
              { id: 'run-agent', status: AgentRunStatus.superseded },
            ]),
        },
      })

      const statuses = await findComplianceRunStatuses(client, [
        'run-pmf',
        'run-agent',
      ])

      expect(statuses.get('run-pmf')).toBe(ExperimentRunStatus.COMPLETED)
      expect(statuses.get('run-agent')).toBe(ExperimentRunStatus.SUPERSEDED)
    })

    it('skips both queries for an empty id list', async () => {
      const client = reads({})

      expect((await findComplianceRunStatuses(client, [])).size).toBe(0)
      expect(client.experimentRun.findMany).not.toHaveBeenCalled()
      expect(client.agentRun.findMany).not.toHaveBeenCalled()
    })
  })

  describe('findLaterFinishedComplianceRun', () => {
    it('chooses the newest completion across both engines', async () => {
      const client = reads({
        experimentRun: {
          findFirst: vi.fn().mockResolvedValue(pmfRun({ runId: 'run-newer' })),
        },
        agentRun: { findFirst: vi.fn().mockResolvedValue(agentRun()) },
      })

      const later = await findLaterFinishedComplianceRun(
        client,
        'campaign-42',
        42,
        new Date('2026-05-01T00:00:00Z'),
      )

      expect(later).toBe('run-agent')
    })

    it('reports a gp-api run when that is the only later completion', async () => {
      const client = reads({
        agentRun: { findFirst: vi.fn().mockResolvedValue(agentRun()) },
      })

      const later = await findLaterFinishedComplianceRun(
        client,
        'campaign-42',
        42,
        new Date('2026-05-01T00:00:00Z'),
      )

      expect(later).toBe('run-agent')
    })
  })

  describe('toExperimentRun', () => {
    it('normalizes a gp-api run into the staff surface shape', () => {
      const normalized = toExperimentRun(
        agentRun({
          input: {
            campaign_id: 42,
            resumeAttempts: 4,
          } as Prisma.JsonValue,
        }),
      )

      expect(normalized.runId).toBe('run-agent')
      expect(normalized.experimentType).toBe('compliance_setup')
      expect(normalized.status).toBe(ExperimentRunStatus.RUNNING)
      expect(normalized.resumeAttempts).toBe(4)
      expect(normalized.durationSeconds).toBe(100)
      // The gp-api engine stores no cost on the run row.
      expect(normalized.costUsd).toBeNull()
      expect(normalized.params).toEqual({ campaign_id: 42, resumeAttempts: 4 })
    })

    it('reads a snake_case resume_attempts and tolerates a non-object input', () => {
      expect(
        toExperimentRun(
          agentRun({ input: { resume_attempts: 2 } as Prisma.JsonValue }),
        ).resumeAttempts,
      ).toBe(2)
      expect(
        toExperimentRun(agentRun({ input: 'oops' as Prisma.JsonValue }))
          .resumeAttempts,
      ).toBe(0)
    })
  })

  describe('status maps', () => {
    it('maps every PMF status that has a gp-api equivalent', () => {
      expect(agentStatusesFor(ExperimentRunStatus.QUEUED)).toEqual([
        AgentRunStatus.queued,
      ])
      expect(agentStatusesFor(ExperimentRunStatus.SUPERSEDED)).toEqual([
        AgentRunStatus.superseded,
      ])
    })

    it('maps AWAITING_RESUME to no gp-api status at all', () => {
      expect(agentStatusesFor(ExperimentRunStatus.AWAITING_RESUME)).toEqual([])
    })

    it('treats only the terminal statuses as finished', () => {
      expect(isFinishedRunStatus(ExperimentRunStatus.FAILED)).toBe(true)
      expect(isFinishedRunStatus(ExperimentRunStatus.AWAITING_RESUME)).toBe(
        false,
      )
      expect(isFinishedRunStatus(ExperimentRunStatus.RUNNING)).toBe(false)
    })
  })
})
