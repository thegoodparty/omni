import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockCandidateAccess, mockServerFetch, mockRedirect, mockCampaign } =
  vi.hoisted(() => ({
    mockCandidateAccess: vi.fn(),
    mockServerFetch: vi.fn(),
    mockRedirect: vi.fn(),
    mockCampaign: vi.fn(),
  }))

vi.mock('../../shared/candidateAccess', () => ({
  default: () => mockCandidateAccess(),
}))
vi.mock('gpApi/serverFetch', () => ({
  serverFetch: (...args: unknown[]) => mockServerFetch(...args),
}))
vi.mock('app/onboarding/shared/getCampaign', () => ({
  fetchUserCampaign: () => mockCampaign(),
}))
vi.mock('helpers/metadataHelper', () => ({ default: () => ({}) }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => mockRedirect(url),
}))
vi.mock('./TextOptOutListPage', () => ({
  TextOptOutListPage: () => null,
}))

import Page from './page'

describe('/dashboard/account/opt-out-list page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCandidateAccess.mockResolvedValue(undefined)
    mockServerFetch.mockResolvedValue({ ok: false, status: 404 })
  })

  it('sends an elected official to the Chief of Staff', async () => {
    mockServerFetch.mockResolvedValue({ ok: true, data: { id: 'eo-1' } })
    mockCampaign.mockResolvedValue(null)

    await Page()

    expect(mockRedirect).toHaveBeenCalledWith('/dashboard/chief-of-staff')
    expect(mockRedirect).not.toHaveBeenCalledWith('/dashboard/account')
  })

  it('sends a candidate without Pro to Account settings', async () => {
    mockCampaign.mockResolvedValue({ isPro: false })

    await Page()

    expect(mockRedirect).toHaveBeenCalledWith('/dashboard/account')
  })

  it('shows the list to a Pro candidate', async () => {
    mockCampaign.mockResolvedValue({ isPro: true })

    await Page()

    expect(mockRedirect).not.toHaveBeenCalled()
  })
})
