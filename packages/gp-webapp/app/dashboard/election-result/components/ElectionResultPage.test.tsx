import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { router } from 'helpers/test-utils/router-mocking'
import ElectionResultPage from './ElectionResultPage'
import { updateCampaign } from 'app/onboarding/shared/ajaxActions'

type MockCampaign = {
  id: number
  isPro?: boolean
  details: {
    electionDate: string
    subscriptionId?: string
    party?: string
    isProUpdatedAt?: number
  }
}

const {
  mockErrorSnackbar,
  mockIsImpersonating,
  mockDismissElectionResult,
  mockSnoozeElectionResult,
  mockMarkElectionResultShown,
  mockCampaign,
} = vi.hoisted(() => ({
  mockErrorSnackbar: vi.fn(),
  mockIsImpersonating: vi.fn(() => false),
  mockDismissElectionResult: vi.fn(),
  mockSnoozeElectionResult: vi.fn(),
  mockMarkElectionResultShown: vi.fn(),
  mockCampaign: {
    current: { id: 1, details: { electionDate: '2025-05-20' } } as {
      id: number
      isPro?: boolean
      details: {
        electionDate: string
        subscriptionId?: string
        party?: string
        isProUpdatedAt?: number
      }
    },
  },
}))

const welcomeFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock('@shared/experiments/serveWarmWelcomeFlag', () => ({
  SERVE_WARM_WELCOME_FLAG_KEY: 'serve-warm-welcome',
  useServeWarmWelcomeFlag: () => welcomeFlag,
}))

vi.mock('app/onboarding/shared/ajaxActions', () => ({
  updateCampaign: vi.fn(),
}))

vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [mockCampaign.current],
}))

vi.mock('@shared/hooks/usePositionName', () => ({
  usePositionName: () => 'Mayor',
}))

vi.mock('@shared/hooks/useIsImpersonating', () => ({
  useIsImpersonating: () => mockIsImpersonating(),
}))

vi.mock('../dismissal', () => ({
  dismissElectionResult: mockDismissElectionResult,
  snoozeElectionResult: mockSnoozeElectionResult,
  markElectionResultShown: mockMarkElectionResultShown,
}))

vi.mock('@shared/hooks/CampaignProvider', () => ({
  CAMPAIGN_QUERY_KEY: ['campaign'],
}))

const mockSetSelectedSlug = vi.fn()
vi.mock('@shared/organization-picker', () => ({
  ORGANIZATIONS_QUERY_KEY: ['organizations'],
  useSetOrganizationSlug: () => mockSetSelectedSlug,
  useOrganization: () => null,
}))

vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({ errorSnackbar: mockErrorSnackbar }),
}))

vi.mock('helpers/analyticsHelper', () => ({
  EVENTS: {
    Candidacy: {
      DidYouWinModalCompleted: 'did_you_win_completed',
      DidYouWinModalViewed: 'did_you_win_viewed',
    },
  },
  trackEvent: vi.fn(),
}))

const mockUpdateCampaign = vi.mocked(updateCampaign)

const electedOfficeOrg = {
  slug: 'eo-1',
  name: null,
  positionName: null,
  position: null,
  district: null,
  electedOfficeId: 'eo-1',
  campaignId: null,
  status: 'active' as const,
}

const eoFixture = {
  id: 'eo-1',
  swornInDate: null,
  electedDate: null,
  termStartDate: null,
  termEndDate: null,
  termLengthDays: null,
  isActive: false,
  party: 'independent',
  pledgedAt: null,
  onboardingCompletedAt: null,
  selfReported: false,
  onboardingStep: 'confirm',
  campaignId: 1,
}

const answerWon = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'I won' }))
}

const startServing = async (): Promise<void> => {
  answerWon()
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
  fireEvent.click(
    await screen.findByRole('button', { name: 'Start preparing to serve' }),
  )
}

const logoHeader = (): HTMLElement => {
  const header = screen.getByRole('banner')
  expect(
    header.querySelector('[data-slot="good-party-org-logo-wordmark"]'),
  ).not.toBeNull()
  return header
}

// The welcome's background, laid over the whole screen on the way to it.
const backdrop = (): HTMLElement | null =>
  document.getElementById('gp-welcome-backdrop')

const proCampaign = (party?: string): MockCampaign => ({
  id: 1,
  isPro: true,
  details: { electionDate: '2025-05-20', ...(party ? { party } : {}) },
})

describe('ElectionResultPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    backdrop()?.remove()
    mockIsImpersonating.mockReturnValue(false)
    mockCampaign.current = { id: 1, details: { electionDate: '2025-05-20' } }
    welcomeFlag.ready = true
    welcomeFlag.enabled = false
  })

  it('surfaces the billing portal for a Pro campaign with an active subscription', () => {
    mockCampaign.current = {
      id: 1,
      isPro: true,
      details: { electionDate: '2025-05-20', subscriptionId: 'sub_123' },
    }

    render(<ElectionResultPage />)

    expect(
      screen.getByText(/Pro subscription is still active/i),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Manage subscription' }),
    ).toBeInTheDocument()
  })

  it('asks about the race by office and election day', () => {
    render(<ElectionResultPage />)

    expect(
      screen.getByRole('heading', { name: 'Did you win your race for Mayor?' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Your election was on May 20. Tell us how it went.'),
    ).toBeInTheDocument()
  })

  it('hides the question for 3 days when results are not final', () => {
    render(<ElectionResultPage />)
    fireEvent.click(
      screen.getByRole('button', { name: "Results aren't final yet" }),
    )

    expect(mockSnoozeElectionResult).toHaveBeenCalledWith(1)
    expect(router.replace).toHaveBeenCalledWith('/dashboard')
    expect(mockUpdateCampaign).not.toHaveBeenCalled()
  })

  it('closes to Home without saving or snoozing an answer', () => {
    render(<ElectionResultPage />)
    fireEvent.click(within(logoHeader()).getByRole('button', { name: 'Close' }))

    expect(router.push).toHaveBeenCalledWith('/dashboard')
    expect(mockUpdateCampaign).not.toHaveBeenCalled()
    expect(mockSnoozeElectionResult).not.toHaveBeenCalled()
    expect(mockDismissElectionResult).not.toHaveBeenCalled()
  })

  it('counts as shown for the session when it opens', () => {
    render(<ElectionResultPage />)

    expect(mockMarkElectionResultShown).toHaveBeenCalledWith(1)
  })

  it('opens on the congratulations when the chat answered "I won"', async () => {
    mockCampaign.current = proCampaign()
    render(<ElectionResultPage startWithWin />)

    expect(
      await screen.findByRole('heading', { name: 'Congratulations, you won!' }),
    ).toBeInTheDocument()
    expect(mockUpdateCampaign).not.toHaveBeenCalled()
  })

  it('saves the win and congratulates a winner without Pro who answered in chat', async () => {
    mockUpdateCampaign.mockResolvedValue({ id: 1 } as never)
    render(<ElectionResultPage startWithWin />)

    expect(
      await screen.findByRole('heading', { name: 'Congratulations, you won!' }),
    ).toBeInTheDocument()
    expect(mockUpdateCampaign).toHaveBeenCalledWith([
      { key: 'details.wonGeneral', value: true },
    ])
  })

  it('starts the confetti only once the congratulations has painted', async () => {
    const frames: FrameRequestCallback[] = []
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb) => frames.push(cb))
    const flushFrame = (): void => {
      act(() => {
        frames.splice(0).forEach((cb) => cb(performance.now()))
      })
    }
    let finishSave: ((value: never) => void) | undefined
    mockUpdateCampaign.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve
      }),
    )
    render(<ElectionResultPage startWithWin />)

    flushFrame()
    flushFrame()
    expect(
      screen.queryByRole('heading', { name: 'Congratulations, you won!' }),
    ).toBeNull()
    expect(screen.queryAllByTestId('confetti-piece')).toHaveLength(0)

    await act(async () => finishSave?.({ id: 1 } as never))
    expect(
      screen.getByRole('heading', { name: 'Congratulations, you won!' }),
    ).toBeInTheDocument()
    expect(screen.queryAllByTestId('confetti-piece')).toHaveLength(0)

    flushFrame()
    expect(screen.queryAllByTestId('confetti-piece')).toHaveLength(0)
    flushFrame()
    expect(screen.queryAllByTestId('confetti-piece')).toHaveLength(26)
    raf.mockRestore()
  })

  it('shows no subscription alert for a non-Pro campaign', () => {
    render(<ElectionResultPage />)

    expect(screen.queryByText(/Pro subscription is still active/i)).toBeNull()
  })

  it('lets an impersonating admin dismiss the gate without saving a result', () => {
    mockIsImpersonating.mockReturnValue(true)

    render(<ElectionResultPage />)

    expect(screen.getByText(/Impersonation mode/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(mockDismissElectionResult).toHaveBeenCalled()
    expect(router.push).toHaveBeenCalledWith('/dashboard')
    expect(mockUpdateCampaign).not.toHaveBeenCalled()
  })

  it('saves the loss result and routes to the loss flow without creating an office', async () => {
    mockUpdateCampaign.mockResolvedValue({ id: 1 } as never)

    let electedOfficeCreated = false
    api.mock('POST /v1/elected-office', () => {
      electedOfficeCreated = true
      return { status: 200, data: eoFixture }
    })

    render(<ElectionResultPage />)
    fireEvent.click(
      screen.getByRole('button', { name: "I didn't win this time" }),
    )

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(
        '/dashboard/election-result/loss',
      )
    })
    expect(mockUpdateCampaign).toHaveBeenCalledWith([
      { key: 'details.wonGeneral', value: false },
    ])
    expect(electedOfficeCreated).toBe(false)
  })

  it('saves only the result for a winner whose campaign was never Pro', async () => {
    mockUpdateCampaign.mockResolvedValue({ id: 1 } as never)
    let electedOfficeCreated = false
    api.mock('POST /v1/elected-office', () => {
      electedOfficeCreated = true
      return { status: 200, data: eoFixture }
    })

    render(<ElectionResultPage />)
    answerWon()

    expect(
      await screen.findByRole('heading', { name: 'Congratulations, you won!' }),
    ).toBeInTheDocument()
    expect(mockUpdateCampaign).toHaveBeenCalledWith([
      { key: 'details.wonGeneral', value: true },
    ])
    expect(electedOfficeCreated).toBe(false)
    expect(
      screen.getByText(
        'All your work paid off. Thank you for using GoodParty.org for your campaign.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'One ask before you take office' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'We need your feedback on your campaign experience: What worked, what didn’t, and how you ran your campaign.',
      ),
    ).toBeInTheDocument()
    const survey = screen.getByRole('link', {
      name: /Take the 5-minute survey/,
    })
    expect(survey).toHaveAttribute(
      'href',
      'https://survey.hsforms.com/2J3kJCYcaQK-KlQw4qyl7Zgcuqn1',
    )
    expect(survey).toHaveAttribute('target', '_blank')
    expect(survey).toHaveAttribute('rel', 'noopener noreferrer')
    expect(
      screen.queryByRole('button', { name: 'Start preparing to serve' }),
    ).toBeNull()
    expect(document.querySelector('video')).toBeNull()
    expect(
      within(logoHeader()).getByRole('button', { name: 'Close' }),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back to dashboard' }))
    expect(router.replace).toHaveBeenCalledWith('/dashboard')
  })

  it('congratulates a Pro winner before saving anything', async () => {
    mockCampaign.current = proCampaign()
    api.mock('GET /v1/campaigns/:id/positions', {
      status: 200,
      data: [
        {
          id: 1,
          description: null,
          order: 1,
          topIssue: { id: 5, name: 'Public Safety' },
          position: null,
        },
      ],
    })
    render(<ElectionResultPage />)
    answerWon()

    // Step 1 celebrates the win and names the office, with nothing to do
    // but move on.
    expect(
      await screen.findByRole('heading', { name: 'Congratulations, you won!' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Mayor')).toBeInTheDocument()
    expect(document.querySelector('video')).toBeNull()
    expect(
      within(logoHeader()).queryByRole('button', { name: 'Close' }),
    ).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Start preparing to serve' }),
    ).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    // Step 2 says what's next, and takes focus so it is read first.
    const heading = await screen.findByRole('heading', {
      name: 'Get ready to serve your district',
    })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(
      within(logoHeader()).queryByRole('button', { name: 'Close' }),
    ).toBeNull()
    expect(
      screen.getByText(
        'Serving starts with staying connected to your district.',
      ),
    ).toBeInTheDocument()
    // Three points, the last on the issue the campaign ran on first.
    expect(
      await screen.findByText(
        'Learn where residents stand on public safety before you take office.',
      ),
    ).toBeInTheDocument()
    const points = screen.getAllByRole('listitem')
    expect(points.map((point) => point.textContent)).toEqual([
      "You'll represent all of your districtYou'll speak for everyone who lives there.",
      'Hear from more than the loudest voicesA few residents from every group tell you where your district stands.',
      'Ask about what you ran onLearn where residents stand on public safety before you take office.',
    ])
    expect(
      screen.getByText(
        "Once you're sworn in, your chief of staff adds a briefing before every meeting.",
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Start preparing to serve' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: /Take the 5-minute survey/ }),
    ).toBeNull()
    expect(mockUpdateCampaign).not.toHaveBeenCalled()

    // One video per frame (landscape from md up, square below), never
    // playing on its own, each named and described for screen readers.
    const videos = document.querySelectorAll('video')
    expect(videos).toHaveLength(2)
    videos.forEach((video) => {
      expect(video).toHaveAttribute('controls')
      expect(video).toHaveAttribute('preload', 'metadata')
      expect(video).not.toHaveAttribute('autoplay')
      expect(video).toHaveAccessibleName('Who gets the mic, a 1 minute video')
      expect(video).toHaveAccessibleDescription(/You represent every resident/)
    })
    expect(
      [...videos].map((video) => video.querySelector('source')?.src),
    ).toEqual([
      expect.stringContaining('/videos/who-gets-the-mic-landscape.mp4'),
      expect.stringContaining('/videos/who-gets-the-mic-square.mp4'),
    ])
    // The page itself never names the civic panel; only the video does.
    const visibleText = document.body.textContent?.replace(
      document.getElementById('who-gets-the-mic-text')?.textContent ?? '',
      '',
    )
    expect(visibleText).not.toMatch(/civic panel/i)
  })

  it('moves from the celebration to what comes next on its own after 3 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      mockCampaign.current = proCampaign()
      render(<ElectionResultPage />)
      answerWon()
      await screen.findByRole('heading', { name: 'Congratulations, you won!' })

      act(() => {
        vi.advanceTimersByTime(3_000)
      })

      expect(
        await screen.findByRole('heading', {
          name: 'Get ready to serve your district',
        }),
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('creates an unfinished office for a Pro winner and hands off to Serve onboarding', async () => {
    mockCampaign.current = proCampaign('independent')
    mockUpdateCampaign.mockResolvedValue({ id: 1 } as never)

    let createBody: Record<string, unknown> | null = null
    let createOrgSlug: string | undefined
    api.mock('POST /v1/elected-office', ({ body, headers }) => {
      createBody = body as Record<string, unknown>
      createOrgSlug = headers['x-organization-slug']
      return { status: 200, data: eoFixture }
    })
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [electedOfficeOrg] },
    })

    const invalidate = vi.spyOn(testQueryClient, 'invalidateQueries')
    render(<ElectionResultPage />)
    await startServing()

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith('/serve/onboarding')
    })
    // The dashboard's unfinished-winner redirect reads this list.
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['elected-office', 'mine'],
    })
    // Onboarding's pledge finishes the office, so it starts with no completion
    // stamp and no guessed term, checkpointed on the prefilled confirm step.
    expect(createBody).toEqual({
      party: 'independent',
      onboardingStep: 'confirm',
    })
    expect(createOrgSlug).toBe('campaign-1')
    expect(mockUpdateCampaign).toHaveBeenCalledWith([
      { key: 'details.wonGeneral', value: true },
    ])
    expect(mockSetSelectedSlug).toHaveBeenCalledWith('eo-1')
  })

  it('hands a winner who cancelled Pro off to Serve onboarding like a Pro winner', async () => {
    mockCampaign.current = {
      id: 1,
      isPro: false,
      details: {
        electionDate: '2025-05-20',
        isProUpdatedAt: 1_700_000_000_000,
      },
    }
    mockUpdateCampaign.mockResolvedValue({ id: 1 } as never)
    let electedOfficeCreated = false
    api.mock('POST /v1/elected-office', () => {
      electedOfficeCreated = true
      return { status: 200, data: eoFixture }
    })
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [electedOfficeOrg] },
    })

    render(<ElectionResultPage />)
    answerWon()
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByRole('heading', {
        name: 'Get ready to serve your district',
      }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: /Take the 5-minute survey/ }),
    ).toBeNull()
    expect(mockUpdateCampaign).not.toHaveBeenCalled()

    fireEvent.click(
      screen.getByRole('button', { name: 'Start preparing to serve' }),
    )
    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith('/serve/onboarding')
    })
    expect(electedOfficeCreated).toBe(true)
    expect(mockUpdateCampaign).toHaveBeenCalledWith([
      { key: 'details.wonGeneral', value: true },
    ])
  })

  it('does not mark the campaign won when office creation fails', async () => {
    mockCampaign.current = proCampaign()
    mockUpdateCampaign.mockResolvedValue({ id: 1 } as never)
    api.mock('POST /v1/elected-office', () => ({
      status: 500,
      data: { message: 'boom' },
    }))

    render(<ElectionResultPage />)
    await startServing()

    await waitFor(() => {
      expect(mockErrorSnackbar).toHaveBeenCalled()
    })
    expect(mockUpdateCampaign).not.toHaveBeenCalled()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('shows an error and does not navigate when saving the win fails after the office is created', async () => {
    mockCampaign.current = proCampaign()
    mockUpdateCampaign.mockResolvedValue(false)
    api.mock('POST /v1/elected-office', () => ({
      status: 200,
      data: eoFixture,
    }))

    render(<ElectionResultPage />)
    await startServing()

    await waitFor(() => {
      expect(mockErrorSnackbar).toHaveBeenCalled()
    })
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('still hands off when the org refresh fails after the office is created', async () => {
    mockCampaign.current = proCampaign()
    mockUpdateCampaign.mockResolvedValue({ id: 1 } as never)
    api.mock('POST /v1/elected-office', () => ({
      status: 200,
      data: eoFixture,
    }))
    api.mock('GET /v1/organizations', {
      status: 500,
      data: { message: 'boom' },
    })

    render(<ElectionResultPage />)
    await startServing()

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith('/serve/onboarding')
    })
    expect(mockErrorSnackbar).not.toHaveBeenCalled()
  })

  describe('with serve-warm-welcome on', () => {
    const mockOfficeCreated = (): { bodies: Record<string, unknown>[] } => {
      const created = { bodies: [] as Record<string, unknown>[] }
      api.mock('POST /v1/elected-office', ({ body }) => {
        created.bodies.push(body as Record<string, unknown>)
        return { status: 200, data: eoFixture }
      })
      api.mock('GET /v1/organizations', {
        status: 200,
        data: { organizations: [electedOfficeOrg] },
      })
      return created
    }

    beforeEach(() => {
      welcomeFlag.enabled = true
      mockUpdateCampaign.mockResolvedValue({ id: 1 } as never)
    })

    it('takes a winner the welcome opens for straight to it, with the office created and the win saved', async () => {
      mockCampaign.current = proCampaign('independent')
      const created = mockOfficeCreated()
      render(<ElectionResultPage />)

      answerWon()

      // The welcome congratulates them itself, so neither old step shows.
      // Its background goes over the screen on the press, and the answer
      // they pressed shows no spinner under it.
      const pressed = screen.getByRole('button', { name: 'I won' })
      expect(backdrop()).not.toBeNull()
      await waitFor(() => expect(pressed).toBeDisabled())
      expect(document.querySelector('.animate-spin')).toBeNull()
      await waitFor(() => {
        expect(router.replace).toHaveBeenCalledWith('/serve/onboarding')
      })
      expect(
        screen.queryByRole('heading', { name: 'Congratulations, you won!' }),
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Start preparing to serve' }),
      ).not.toBeInTheDocument()
      expect(created.bodies).toEqual([
        { party: 'independent', onboardingStep: 'confirm' },
      ])
      expect(mockUpdateCampaign).toHaveBeenCalledWith([
        { key: 'details.wonGeneral', value: true },
      ])
      expect(mockSetSelectedSlug).toHaveBeenCalledWith('eo-1')
      // Still waiting when the page changes, so the question never flashes back.
      expect(pressed).toBeDisabled()
      expect(backdrop()).not.toBeNull()
    })

    it('does the same when the chat or the Home card answered "I won"', async () => {
      mockCampaign.current = proCampaign('nonpartisan')
      const created = mockOfficeCreated()
      render(<ElectionResultPage startWithWin />)

      // Already answered, so the wait is the welcome's own background and
      // nothing else: no spinner, no skeleton, no header.
      expect(screen.getByTestId('welcome-wait')).toBeInTheDocument()
      expect(backdrop()).not.toBeNull()
      expect(document.querySelector('.animate-spin')).toBeNull()
      expect(
        screen.queryByTestId('election-result-loading'),
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Close' }),
      ).not.toBeInTheDocument()

      await waitFor(() => {
        expect(router.replace).toHaveBeenCalledWith('/serve/onboarding')
      })
      expect(created.bodies).toHaveLength(1)
      expect(
        screen.queryByRole('heading', { name: 'Congratulations, you won!' }),
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: /Did you win/ }),
      ).not.toBeInTheDocument()
      // The background holds until the welcome takes it down.
      expect(screen.getByTestId('welcome-wait')).toBeInTheDocument()
      expect(backdrop()).not.toBeNull()
      expect(document.querySelector('.animate-spin')).toBeNull()
    })

    it('waits for the flag before it acts on an "I won" from the chat', async () => {
      welcomeFlag.ready = false
      mockCampaign.current = proCampaign('independent')
      const created = mockOfficeCreated()
      render(<ElectionResultPage startWithWin />)

      await new Promise((resolve) => setTimeout(resolve, 200))

      expect(created.bodies).toEqual([])
      expect(router.replace).not.toHaveBeenCalled()
      expect(
        screen.queryByRole('heading', { name: 'Congratulations, you won!' }),
      ).not.toBeInTheDocument()
    })

    it('holds the answers back from an ever-Pro candidate until the flag has loaded', async () => {
      welcomeFlag.ready = false
      mockCampaign.current = proCampaign('independent')
      const created = mockOfficeCreated()
      const { rerender } = render(<ElectionResultPage />)

      expect(
        screen.queryByRole('button', { name: 'I won' }),
      ).not.toBeInTheDocument()
      expect(screen.getByTestId('election-result-loading')).toBeInTheDocument()

      welcomeFlag.ready = true
      rerender(<ElectionResultPage />)
      answerWon()

      await waitFor(() => {
        expect(router.replace).toHaveBeenCalledWith('/serve/onboarding')
      })
      expect(created.bodies).toHaveLength(1)
      expect(
        screen.queryByRole('heading', { name: 'Congratulations, you won!' }),
      ).not.toBeInTheDocument()
    })

    it('does not hold the answers back from a candidate who was never Pro', () => {
      welcomeFlag.ready = false
      render(<ElectionResultPage />)

      expect(screen.getByRole('button', { name: 'I won' })).toBeInTheDocument()
    })

    it.each([
      ['in a major party', 'Democratic Party'],
      ['with no party on the campaign', undefined],
    ])(
      'keeps both old steps for a winner %s, who gets the stepper',
      async (_who, party) => {
        mockCampaign.current = proCampaign(party)
        const created = mockOfficeCreated()
        render(<ElectionResultPage />)

        answerWon()

        expect(
          await screen.findByRole('heading', {
            name: 'Congratulations, you won!',
          }),
        ).toBeInTheDocument()
        expect(created.bodies).toEqual([])
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
        fireEvent.click(
          await screen.findByRole('button', {
            name: 'Start preparing to serve',
          }),
        )
        await waitFor(() => {
          expect(router.replace).toHaveBeenCalledWith('/serve/onboarding')
        })
        expect(created.bodies).toHaveLength(1)
      },
    )

    it('saves only the result for a winner whose campaign was never Pro', async () => {
      const created = mockOfficeCreated()
      render(<ElectionResultPage />)

      answerWon()

      expect(
        await screen.findByRole('heading', {
          name: 'Congratulations, you won!',
        }),
      ).toBeInTheDocument()
      expect(created.bodies).toEqual([])
      expect(router.replace).not.toHaveBeenCalled()
    })

    it('leaves them on the question, able to try again, when the office cannot be created', async () => {
      mockCampaign.current = proCampaign('independent')
      api.mock('POST /v1/elected-office', () => ({
        status: 500,
        data: { message: 'boom' },
      }))
      render(<ElectionResultPage />)

      answerWon()

      await waitFor(() => {
        expect(mockErrorSnackbar).toHaveBeenCalledWith(
          'Failed to submit election result.',
        )
      })
      expect(mockUpdateCampaign).not.toHaveBeenCalled()
      expect(router.replace).not.toHaveBeenCalled()
      expect(
        screen.getByRole('heading', { name: /Did you win/ }),
      ).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'I won' })).toBeEnabled()
      await waitFor(() => expect(backdrop()).toBeNull())
    })

    it.each([
      ['in a major party', 'Democratic Party'],
      ['with no party on the campaign', undefined],
    ])('puts no welcome background up for a winner %s', async (_who, party) => {
      mockCampaign.current = proCampaign(party)
      mockOfficeCreated()
      render(<ElectionResultPage />)

      answerWon()

      expect(
        await screen.findByRole('heading', {
          name: 'Congratulations, you won!',
        }),
      ).toBeInTheDocument()
      expect(backdrop()).toBeNull()
    })
  })
})
