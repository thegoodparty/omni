import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  listCampaigns,
  getCampaign,
  updateCampaign,
  overrideCvValidationAndResubmit,
} from './actions'
import { PERMISSIONS } from '@/lib/permissions'

// --- Clerk server auth ---
const mockHas = vi.fn()
const mockAuth = vi.fn()
vi.mock('@clerk/nextjs/server', () => ({
  auth: () => mockAuth(),
}))

// --- GP API client ---
const mockList = vi.fn()
const mockGet = vi.fn()
const mockUpdate = vi.fn()
const mockOverrideCvValidation = vi.fn()
const mockResubmit = vi.fn()
vi.mock('@/shared/util/gpClient.util', () => ({
  gpAction: vi.fn(async (fn: (client: unknown) => unknown) =>
    fn({
      campaigns: {
        list: mockList,
        get: mockGet,
        update: mockUpdate,
        overrideCvValidation: mockOverrideCvValidation,
        resubmitAgenticCompliance: mockResubmit,
      },
    })
  ),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

function makeAuthResult(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'user_admin_123',
    orgId: 'org_dev_123',
    has: mockHas,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockHas.mockReturnValue(true)
  mockAuth.mockReturnValue(makeAuthResult())
  mockList.mockResolvedValue({
    data: [],
    meta: { total: 0, offset: 0, limit: 0 },
  })
  mockGet.mockResolvedValue({ id: 1 })
  mockUpdate.mockResolvedValue({ id: 1 })
})

describe('listCampaigns', () => {
  it('throws when the caller lacks READ_CAMPAIGNS', async () => {
    mockHas.mockReturnValue(false)
    await expect(listCampaigns(1)).rejects.toThrow(
      'Missing read_campaigns permission'
    )
    expect(mockList).not.toHaveBeenCalled()
  })

  it('throws a clean permission error (not a TypeError) when unauthenticated', async () => {
    // Clerk auth() returns has: null for an unauthenticated session; the guard
    // must use has?.() so a direct Next-Action POST without a session fails
    // closed instead of throwing "has is not a function".
    mockAuth.mockReturnValue(makeAuthResult({ has: null }))
    await expect(listCampaigns(1)).rejects.toThrow(
      'Missing read_campaigns permission'
    )
    expect(mockList).not.toHaveBeenCalled()
  })

  it('checks the READ_CAMPAIGNS permission', async () => {
    await listCampaigns(1)
    expect(mockHas).toHaveBeenCalledWith({
      permission: PERMISSIONS.READ_CAMPAIGNS,
    })
  })
})

describe('getCampaign', () => {
  it('throws when the caller lacks READ_CAMPAIGNS', async () => {
    mockHas.mockReturnValue(false)
    await expect(getCampaign(1)).rejects.toThrow(
      'Missing read_campaigns permission'
    )
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('checks the READ_CAMPAIGNS permission', async () => {
    await getCampaign(1)
    expect(mockHas).toHaveBeenCalledWith({
      permission: PERMISSIONS.READ_CAMPAIGNS,
    })
  })
})

describe('updateCampaign', () => {
  it('throws when the caller lacks WRITE_CAMPAIGNS', async () => {
    mockHas.mockReturnValue(false)
    await expect(updateCampaign(1, 2, {})).rejects.toThrow(
      'Missing write_campaigns permission'
    )
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('checks the WRITE_CAMPAIGNS permission and forwards to the SDK', async () => {
    await updateCampaign(1, 2, { name: 'x' } as Parameters<
      typeof updateCampaign
    >[2])
    expect(mockHas).toHaveBeenCalledWith({
      permission: PERMISSIONS.WRITE_CAMPAIGNS,
    })
    expect(mockUpdate).toHaveBeenCalledWith(1, { name: 'x' })
  })
})

describe('overrideCvValidationAndResubmit', () => {
  beforeEach(() => {
    mockOverrideCvValidation.mockResolvedValue(undefined)
    mockResubmit.mockResolvedValue({ status: 'queued', runId: 'native-run' })
  })

  it('throws when the caller lacks WRITE_CAMPAIGNS', async () => {
    mockHas.mockReturnValue(false)
    await expect(overrideCvValidationAndResubmit(7)).rejects.toThrow(
      'Missing write_campaigns permission'
    )
    expect(mockHas).toHaveBeenCalledWith({
      permission: PERMISSIONS.WRITE_CAMPAIGNS,
    })
    expect(mockOverrideCvValidation).not.toHaveBeenCalled()
    expect(mockResubmit).not.toHaveBeenCalled()
  })

  it('overrides, then queues a resubmit for the campaign', async () => {
    const result = await overrideCvValidationAndResubmit(7)

    expect(mockOverrideCvValidation).toHaveBeenCalledWith(7)
    expect(mockResubmit).toHaveBeenCalledWith(7)
    expect(result).toEqual({ retriedRunId: 'native-run', retryError: null })
    // The hold must be cleared before the run re-walks the gate, or the
    // resubmitted run holds again on the same stored failure.
    expect(mockOverrideCvValidation.mock.invocationCallOrder[0]).toBeLessThan(
      mockResubmit.mock.invocationCallOrder[0]
    )
  })

  it('does not mistake an old API response with a filing ID for a run', async () => {
    mockResubmit.mockResolvedValue({ tcrComplianceId: 'filing-only' })

    const result = await overrideCvValidationAndResubmit(7)

    expect(result).toEqual({
      retriedRunId: null,
      retryError: 'No run was confirmed. Check the compliance run list.',
    })
  })

  it('reports a resubmit failure without masking the committed override', async () => {
    mockResubmit.mockRejectedValue(new Error('No compliance record'))

    const result = await overrideCvValidationAndResubmit(7)

    expect(mockOverrideCvValidation).toHaveBeenCalledWith(7)
    expect(result).toEqual({
      retriedRunId: null,
      retryError: 'No compliance record',
    })
  })

  it('propagates an override failure without resubmitting', async () => {
    mockOverrideCvValidation.mockRejectedValue(new Error('SDK error'))

    await expect(overrideCvValidationAndResubmit(7)).rejects.toThrow(
      'SDK error'
    )
    expect(mockResubmit).not.toHaveBeenCalled()
  })
})
