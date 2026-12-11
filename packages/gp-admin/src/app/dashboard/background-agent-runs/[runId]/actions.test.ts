import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/permissions'
import { SdkError } from '@/shared/gpApi'
import { retryComplianceRun } from './actions'

const mockHas = vi.fn()
const mockAuth = vi.fn()
vi.mock('@clerk/nextjs/server', () => ({
  auth: () => mockAuth(),
}))

const mockRetryComplianceRun = vi.fn()
vi.mock('@/shared/util/gpClient.util', () => ({
  gpAction: vi.fn(async (fn: (client: unknown) => unknown) =>
    fn({ campaigns: { retryComplianceRun: mockRetryComplianceRun } })
  ),
}))

const makeAuthResult = (overrides: Record<string, unknown> = {}) => ({
  userId: 'user_admin_123',
  orgId: 'org_dev_123',
  has: mockHas,
  ...overrides,
})

const apiError = (status: number, message: string) =>
  new SdkError(status, message, new Response(null, { status }), {
    statusCode: status,
    message,
  })

describe('retryComplianceRun', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockHas.mockReturnValue(true)
    mockAuth.mockReturnValue(makeAuthResult())
    mockRetryComplianceRun.mockResolvedValue({
      status: 'queued',
      runId: 'run_new',
    })
  })

  it('does not call the API without WRITE_AGENT_RUNS', async () => {
    mockHas.mockReturnValue(false)
    await expect(retryComplianceRun(7, 'run_1')).resolves.toEqual({
      error: 'Missing write_agent_runs permission',
    })
    expect(mockHas).toHaveBeenCalledWith({
      permission: PERMISSIONS.WRITE_AGENT_RUNS,
    })
    expect(mockRetryComplianceRun).not.toHaveBeenCalled()
  })

  it('fails closed when the session is unauthenticated', async () => {
    mockAuth.mockReturnValue(makeAuthResult({ has: null }))
    await expect(retryComplianceRun(7, 'run_1')).resolves.toEqual({
      error: 'Missing write_agent_runs permission',
    })
    expect(mockRetryComplianceRun).not.toHaveBeenCalled()
  })

  it('returns the new run id for a confirmed queued run', async () => {
    await expect(retryComplianceRun(7, 'run_1')).resolves.toEqual({
      runId: 'run_new',
    })
    expect(mockRetryComplianceRun).toHaveBeenCalledWith(7, 'run_1')
  })

  it('reports an unconfirmed run instead of a run id', async () => {
    mockRetryComplianceRun.mockResolvedValue({ runId: 'run_new' })
    await expect(retryComplianceRun(7, 'run_1')).resolves.toEqual({
      error: 'No run was confirmed. Check the agent run list.',
    })
  })

  it('returns the API refusal message rather than throwing', async () => {
    mockRetryComplianceRun.mockRejectedValue(
      apiError(409, 'Compliance run is already active')
    )
    await expect(retryComplianceRun(7, 'run_1')).resolves.toEqual({
      error: 'Compliance run is already active',
    })
  })
})
