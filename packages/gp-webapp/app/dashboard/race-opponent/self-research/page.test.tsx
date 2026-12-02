import { describe, it, expect, vi, beforeEach } from 'vitest'
import { type ReactNode } from 'react'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import Page from './page'

const {
  mockCandidateAccess,
  mockFetchUserCampaign,
  mockServerRequest,
  mockRedirect,
} = vi.hoisted(() => ({
  mockCandidateAccess: vi.fn(),
  mockFetchUserCampaign: vi.fn(),
  mockServerRequest: vi.fn(),
  mockRedirect: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: (url: string) => mockRedirect(url),
}))

vi.mock('../../shared/candidateAccess', () => ({
  default: () => mockCandidateAccess(),
}))

vi.mock('app/onboarding/shared/getCampaign', () => ({
  fetchUserCampaign: () => mockFetchUserCampaign(),
}))

vi.mock('gpApi/server-request', () => ({
  serverRequest: (...args: unknown[]) => mockServerRequest(...args),
}))

vi.mock('helpers/metadataHelper', () => ({ default: () => ({}) }))

vi.mock('../../shared/DashboardLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

// Exercised by its own suite; stub it so this test isolates the page's isPro
// branch.
vi.mock('../components/SelfResearch', () => ({
  default: () => <div data-testid="self-research" />,
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockCandidateAccess.mockResolvedValue(undefined)
})

describe('dashboard/race-opponent/self-research page', () => {
  it('sends a non-Pro user to the main page, which holds the free preview', async () => {
    mockFetchUserCampaign.mockResolvedValue({ isPro: false, details: {} })
    // next/navigation's redirect throws to end the render.
    mockRedirect.mockImplementationOnce(() => {
      throw new Error('NEXT_REDIRECT')
    })

    await expect(Page()).rejects.toThrow('NEXT_REDIRECT')

    expect(mockRedirect).toHaveBeenCalledWith('/dashboard/race-opponent')
    expect(mockServerRequest).not.toHaveBeenCalled()
  })

  it('renders the research surface for a Pro user', async () => {
    mockFetchUserCampaign.mockResolvedValue({
      isPro: true,
      firstName: 'Ada',
      lastName: 'Lovelace',
      details: { normalizedOffice: 'State House', district: 'District 21' },
    })
    mockServerRequest.mockResolvedValue({ data: { status: 'not_started' } })

    render(await Page())

    expect(screen.getByTestId('self-research')).toBeInTheDocument()
  })
})
