import { describe, expect, it, vi } from 'vitest'
import { AgentRunStatus } from '../../generated/prisma'
import {
  findComplianceRunStatuses,
  findComplianceRunStores,
  type ComplianceRunReads,
} from './complianceRuns.util'

const reads = (overrides: {
  queryRaw?: ReturnType<typeof vi.fn>
  agentRun?: Record<string, ReturnType<typeof vi.fn>>
}): ComplianceRunReads =>
  ({
    $queryRaw: overrides.queryRaw ?? vi.fn().mockResolvedValue([]),
    agentRun: {
      findMany: vi.fn().mockResolvedValue([]),
      ...overrides.agentRun,
    },
  }) as unknown as ComplianceRunReads

describe('findComplianceRunStatuses', () => {
  it('answers the archived status when only the archive holds the id', async () => {
    const client = reads({
      queryRaw: vi.fn().mockResolvedValue([
        { runId: 'run-archived', status: 'COMPLETED' },
        { runId: 'run-failed', status: 'FAILED' },
      ]),
    })

    const statuses = await findComplianceRunStatuses(client, [
      'run-archived',
      'run-failed',
    ])

    expect(statuses.get('run-archived')).toBe('COMPLETED')
    expect(statuses.get('run-failed')).toBe('FAILED')
  })

  it('normalizes the gp-api status, which wins when both stores hold the id', async () => {
    const client = reads({
      queryRaw: vi.fn().mockResolvedValue([
        { runId: 'run-archived', status: 'COMPLETED' },
        { runId: 'run-agent', status: 'COMPLETED' },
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
      'run-archived',
      'run-agent',
    ])

    expect(statuses.get('run-archived')).toBe('COMPLETED')
    expect(statuses.get('run-agent')).toBe('SUPERSEDED')
  })

  it('records which store holds each id so callers can tell what is linkable', async () => {
    const client = reads({
      queryRaw: vi
        .fn()
        .mockResolvedValue([{ runId: 'run-archived', status: 'FAILED' }]),
      agentRun: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: 'run-agent', status: AgentRunStatus.failed },
          ]),
      },
    })

    const stores = await findComplianceRunStores(client, [
      'run-archived',
      'run-agent',
      'run-missing',
    ])

    expect(stores.get('run-archived')).toEqual({
      status: 'FAILED',
      native: false,
    })
    expect(stores.get('run-agent')).toEqual({ status: 'FAILED', native: true })
    expect(stores.get('run-missing')).toBeUndefined()
  })

  it('skips both queries for an empty id list', async () => {
    const client = reads({})

    expect((await findComplianceRunStatuses(client, [])).size).toBe(0)
    expect(client.$queryRaw).not.toHaveBeenCalled()
    expect(client.agentRun.findMany).not.toHaveBeenCalled()
  })
})
