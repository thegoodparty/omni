import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { MyElectedOffice } from 'gpApi/api-endpoints'
import ServeOnboardingPage from './page'

const { mockServerRequest, mockRedirect, mockOrganizations, mockFlags } =
  vi.hoisted(() => ({
    mockServerRequest: vi.fn(),
    mockRedirect: vi.fn(),
    mockOrganizations: vi.fn(),
    mockFlags: vi.fn(),
  }))

vi.mock('@shared/experiments/getFlagVariants', () => ({
  getFlagVariants: () => mockFlags(),
}))

vi.mock('gpApi/server-request', () => ({
  serverRequest: (...args: unknown[]) => mockServerRequest(...args),
}))

vi.mock('next/navigation', () => ({
  redirect: (path: string) => mockRedirect(path),
}))

vi.mock('next/headers', () => ({
  cookies: () => ({ get: () => ({ value: 'campaign-7' }) }),
}))

vi.mock('helpers/authHelper', () => ({ requireAuth: () => undefined }))

vi.mock('helpers/getCurrentUserOrganizations', () => ({
  getCurrentUserOrganizations: () => mockOrganizations(),
}))

vi.mock('./ServeOnboardingFlow', () => ({
  default: ({ opensWelcome }: { opensWelcome?: boolean }) => (
    <div data-testid="serve-onboarding-flow" data-welcome={opensWelcome} />
  ),
}))

const office = (overrides: Partial<MyElectedOffice> = {}): MyElectedOffice => ({
  id: 'eo-1',
  electedDate: null,
  swornInDate: null,
  termStartDate: null,
  termEndDate: null,
  termLengthDays: null,
  isActive: false,
  party: null,
  pledgedAt: null,
  onboardingCompletedAt: null,
  selfReported: false,
  onboardingStep: 'confirm',
  campaignId: 7,
  hasWinIssues: false,
  campaignWasEverPro: true,
  prepared: false,
  ...overrides,
})

// A prepared office has no result yet, so onboarding must not adopt it: the
// pledge refuses it, and reporting the result is what claims it.
describe('ServeOnboardingPage with an office prepared ahead of a result', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFlags.mockResolvedValue(null)
    mockOrganizations.mockResolvedValue([])
    mockRedirect.mockImplementation((path: string) => {
      throw new Error(`redirect:${path}`)
    })
  })

  const mockResponses = (
    mine: MyElectedOffice[],
    current: MyElectedOffice | null = null,
  ) => {
    mockServerRequest.mockImplementation((endpoint: string) =>
      endpoint === 'GET /v1/elected-office/mine'
        ? { ok: true, data: mine }
        : { ok: current !== null, data: current },
    )
  }

  it('sends the holder to report the result when their only unfinished office is prepared', async () => {
    mockResponses([office({ prepared: true })])

    await expect(ServeOnboardingPage()).rejects.toThrow(
      'redirect:/dashboard/election-result',
    )
    expect(mockRedirect).toHaveBeenCalledExactlyOnceWith(
      '/dashboard/election-result',
    )
  })

  it('does not send the holder to report a result once the win claimed it', async () => {
    mockResponses([office({ prepared: false })])

    await expect(ServeOnboardingPage()).rejects.toThrow(
      'redirect:/post-auth-redirect',
    )
  })

  it('onboards a lead office alongside a prepared one', async () => {
    mockResponses([
      office({ id: 'eo-lead', campaignId: null }),
      office({ prepared: true }),
    ])

    await ServeOnboardingPage()

    expect(mockRedirect).not.toHaveBeenCalledWith('/dashboard/election-result')
  })

  // What the wait looks like before either onboarding is up: the welcome's
  // own background for a winner it opens for, the spinner for everyone else.
  describe('the wait before onboarding shows', () => {
    const winner = office({ party: 'independent' })
    const waitFor = async (
      current: MyElectedOffice,
      flag: 'on' | 'off',
    ): Promise<void> => {
      mockFlags.mockResolvedValue({ 'serve-warm-welcome': { value: flag } })
      mockResponses([current], current)
      const page = await ServeOnboardingPage()
      const fallback = (page.props as { fallback: React.ReactNode }).fallback
      render(<>{fallback}</>)
    }

    it('is the welcome background for a winner the welcome opens for', async () => {
      await waitFor(winner, 'on')

      expect(screen.getByTestId('welcome-wait')).toBeInTheDocument()
      expect(document.querySelector('.animate-spin')).toBeNull()
    })

    it.each([
      ['the flag is off', winner, 'off' as const],
      [
        'the party is a major one',
        office({ party: 'democratic' }),
        'on' as const,
      ],
      ['the office has no party yet', office(), 'on' as const],
      [
        'the office did not come from a win',
        office({ party: 'independent', campaignId: null }),
        'on' as const,
      ],
    ])('stays the spinner when %s', async (_, current, flag) => {
      await waitFor(current, flag)

      expect(screen.queryByTestId('welcome-wait')).not.toBeInTheDocument()
      expect(document.querySelector('.animate-spin')).not.toBeNull()
    })

    it('tells the flow which wait it chose', async () => {
      mockFlags.mockResolvedValue({ 'serve-warm-welcome': { value: 'on' } })
      mockResponses([winner], winner)

      render(await ServeOnboardingPage())

      expect(screen.getByTestId('serve-onboarding-flow')).toHaveAttribute(
        'data-welcome',
        'true',
      )
    })
  })
})
