import { ExperimentRunStatusSchema } from '@goodparty_org/contracts'
import { describe, expect, it, vi } from 'vitest'
import {
  AgentRunStatus,
  type AgentRun,
  type Prisma,
} from '../../generated/prisma'
import {
  agentStatusesFor,
  findComplianceRun,
  findComplianceRunStatuses,
  toStaffAgentRun,
  type ComplianceRunReads,
} from './complianceRuns.util'

const archivedStatus = ExperimentRunStatusSchema.enum

const agentRun = (overrides: Partial<AgentRun> = {}): AgentRun => ({
  id: 'run-agent',
  agentName: 'compliance_setup',
  organizationSlug: 'campaign-42',
  status: AgentRunStatus.running,
  dispatchGeneration: 'compat',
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
  queryRaw?: ReturnType<typeof vi.fn>
  agentRun?: Record<string, ReturnType<typeof vi.fn>>
}): ComplianceRunReads =>
  ({
    $queryRaw: overrides.queryRaw ?? vi.fn().mockResolvedValue([]),
    agentRun: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      ...overrides.agentRun,
    },
  }) as unknown as ComplianceRunReads

describe('complianceRuns.util', () => {
  describe('findComplianceRun', () => {
    it('reads the archive first and never touches native runs if found', async () => {
      const client = reads({
        queryRaw: vi.fn().mockResolvedValue([{ runId: 'run-pmf' }]),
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
        queryRaw: vi.fn().mockResolvedValue([
          { runId: 'run-pmf', status: archivedStatus.COMPLETED },
          { runId: 'run-agent', status: archivedStatus.FAILED },
        ]),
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

      expect(statuses.get('run-pmf')).toBe(archivedStatus.COMPLETED)
      expect(statuses.get('run-agent')).toBe(archivedStatus.SUPERSEDED)
    })

    it('skips both queries for an empty id list', async () => {
      const client = reads({})

      expect((await findComplianceRunStatuses(client, [])).size).toBe(0)
      expect(client.$queryRaw).not.toHaveBeenCalled()
      expect(client.agentRun.findMany).not.toHaveBeenCalled()
    })
  })

  describe('toStaffAgentRun', () => {
    it('normalizes a gp-api run into the staff surface shape', () => {
      const normalized = toStaffAgentRun(
        agentRun({
          input: {
            campaign_id: 42,
            resumeAttempts: 4,
          } as Prisma.JsonValue,
        }),
      )

      expect(normalized.runId).toBe('run-agent')
      expect(normalized.experimentType).toBe('compliance_setup')
      expect(normalized.status).toBe(archivedStatus.RUNNING)
      expect(normalized.resumeAttempts).toBe(4)
      expect(normalized.durationSeconds).toBe(100)
      // The gp-api engine stores no cost on the run row.
      expect(normalized.costUsd).toBeNull()
      expect(normalized.params).toEqual({ campaign_id: 42, resumeAttempts: 4 })
    })

    it('reads a snake_case resume_attempts and tolerates a non-object input', () => {
      expect(
        toStaffAgentRun(
          agentRun({ input: { resume_attempts: 2 } as Prisma.JsonValue }),
        ).resumeAttempts,
      ).toBe(2)
      expect(
        toStaffAgentRun(agentRun({ input: 'oops' as Prisma.JsonValue }))
          .resumeAttempts,
      ).toBe(0)
    })
  })

  describe('status maps', () => {
    it('maps every PMF status that has a gp-api equivalent', () => {
      expect(agentStatusesFor(archivedStatus.QUEUED)).toEqual([
        AgentRunStatus.queued,
      ])
      expect(agentStatusesFor(archivedStatus.SUPERSEDED)).toEqual([
        AgentRunStatus.superseded,
      ])
    })

    it('maps AWAITING_RESUME to no gp-api status at all', () => {
      expect(agentStatusesFor(archivedStatus.AWAITING_RESUME)).toEqual([])
    })
  })
})
