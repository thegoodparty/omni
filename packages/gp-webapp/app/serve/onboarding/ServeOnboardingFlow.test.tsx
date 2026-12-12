import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { ElectedOffice, Organization } from 'gpApi/api-endpoints'
import { SnackbarProvider } from '@shared/utils/Snackbar'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api, mswServer } from 'helpers/test-utils/api-mocking'

// Analytics fans out to Segment on a real window; stub it so the flow's
// trackServeOnboarding calls are inert in jsdom.
vi.mock('helpers/analyticsHelper', async (importActual) => {
  const actual = await importActual<typeof import('helpers/analyticsHelper')>()
  return { ...actual, trackEvent: vi.fn() }
})

// Off by default so every pre-flag expectation keeps asserting the flow as it
// ships without serve-citizen-panels; the flag-on block flips it per test.
const citizenPanelsFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock('@shared/experiments/serveCitizenPanelsFlag', () => ({
  SERVE_CITIZEN_PANELS_FLAG_KEY: 'serve-citizen-panels',
  useServeCitizenPanelsFlag: () => citizenPanelsFlag,
}))
// The warm welcome has its own tests (warmWelcome/WarmWelcomeFlow.test.tsx);
// everything here is the stepper onboarding, so the gate hands straight to it.
vi.mock('./warmWelcome/WarmWelcomeFlow', () => ({
  WarmWelcomeGate: ({ fallback }: { fallback: React.ReactNode }) => fallback,
}))

const impersonation = vi.hoisted(() => ({ active: false }))
vi.mock('@shared/hooks/useIsImpersonating', () => ({
  useIsImpersonating: () => impersonation.active,
}))

import { trackEvent } from 'helpers/analyticsHelper'
import ServeOnboardingFlow from './ServeOnboardingFlow'

const trackEventMock = vi.mocked(trackEvent)

// Properties passed to a given event name across all trackEvent calls (the flow
// fires through trackServeOnboarding → trackEvent).
const eventProps = (name: string): Record<string, unknown>[] =>
  trackEventMock.mock.calls
    .filter(([eventName]) => eventName === name)
    .map(([, props]) => (props ?? {}) as Record<string, unknown>)

const EO_ID = 'eo-uuid-1'

const buildEO = (overrides: Partial<ElectedOffice> = {}): ElectedOffice => ({
  id: EO_ID,
  swornInDate: null,
  electedDate: null,
  termStartDate: null,
  termEndDate: null,
  termLengthDays: null,
  isActive: false,
  party: null,
  pledgedAt: null,
  onboardingCompletedAt: null,
  selfReported: false,
  onboardingStep: null,
  campaignId: null,
  ...overrides,
})

const buildOrg = (overrides: Partial<Organization> = {}): Organization =>
  ({
    slug: `eo-${EO_ID}`,
    positionName: null,
    position: null,
    district: null,
    electedOfficeId: EO_ID,
    campaignId: null,
    status: 'active',
    ...overrides,
  }) as Organization

const renderFlow = () =>
  render(
    <SnackbarProvider>
      <ServeOnboardingFlow />
    </SnackbarProvider>,
  )

// The term-date fields are popover date pickers (a labelled trigger button that
// opens a calendar with month/year dropdowns), not free-text inputs. Drive one
// the way a user would: open its popover, navigate via the dropdowns, then click
// the day cell. Day buttons carry `data-day` (the locale date string), so we
// match the exact day directly instead of an ambiguous "1".
const pickTermDate = async (
  user: ReturnType<typeof userEvent.setup>,
  fieldLabel: string,
  date: Date,
) => {
  await user.click(screen.getByLabelText(fieldLabel))
  const dialog = await screen.findByRole('dialog')
  // The month/year dropdowns each re-render the calendar (and replace the
  // <select> nodes) on change, so re-query before driving each one. Set the
  // year first, then the month, to land on the target month grid.
  const yearSelect = within(dialog).getAllByRole('combobox')[1]
  await user.selectOptions(yearSelect!, String(date.getFullYear()))
  const monthSelect = within(dialog).getAllByRole('combobox')[0]
  await user.selectOptions(
    monthSelect!,
    date.toLocaleString('default', { month: 'short' }),
  )
  // Day buttons carry the locale date string in data-day; the day cell uses the
  // ISO form, so scope to the button to pick the exact day unambiguously.
  const dayButton = dialog.querySelector(
    `button[data-day="${date.toLocaleDateString()}"]`,
  )
  await user.click(dayButton as HTMLElement)
  // The popover closes once a day is picked.
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
  )
}

// Fills both term-date pickers with the canonical 2026-01-01 → 2030-01-01 range
// the term-dates tests assert on.
const fillTermDates = async (
  user: ReturnType<typeof userEvent.setup>,
  start = new Date(2026, 0, 1),
  end = new Date(2030, 0, 1),
) => {
  await pickTermDate(user, 'Term start date', start)
  await pickTermDate(user, 'Term end date', end)
}

// Mocks the three GETs the load effect fires. `eo` is returned for both
// `current` and `mine` so the flow adopts it (rather than treating the user as
// net-new with no record).
const mockLoad = (
  eo: ElectedOffice,
  org: Organization,
  { hasWinIssues = false }: { hasWinIssues?: boolean } = {},
) => {
  api.mock('GET /v1/elected-office/current', { status: 200, data: eo })
  api.mock('GET /v1/elected-office/mine', {
    status: 200,
    data: [{ ...eo, hasWinIssues, campaignWasEverPro: false, prepared: false }],
  })
  api.mock('GET /v1/organizations/:slug', { status: 200, data: org })
}

const mockPriorities = () => {
  api.mock('GET /v1/priorities/onboarding', {
    status: 200,
    data: {
      searchPending: false,
      options: [
        {
          key: 'issue-1',
          kind: 'community',
          title: 'Housing costs',
          description: 'Rents are rising fast.',
          selected: false,
        },
      ],
    },
  })
  api.mock('PUT /v1/priorities/onboarding', { status: 200, data: undefined })
  api.mock('POST /v1/community-issues/onboarding', {
    status: 200,
    data: { queued: true },
  })
}

const DISTRICT_STATS = {
  districtId: 'district-1',
  updatedAt: '2026-08-01T00:00:00.000Z',
  totalConstituents: 21000,
  totalConstituentsWithCellPhone: 15000,
  districtPopulation: 32000,
  buckets: {
    age: [],
    homeowner: [],
    education: [],
    presenceOfChildren: [],
    estimatedIncomeRange: [],
  },
}

// A grid of coordinates around a town center.
const districtPoints = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `person-${index}`,
    lat: 41.1 + (index % 25) * 0.002,
    lng: -104.8 + Math.floor(index / 25) * 0.002,
  }))

// Defaults to no location data, so the story draws its stand-in map.
const mockDistrict = ({
  population = 32000 as number | null,
  points = null as ReturnType<typeof districtPoints> | null,
} = {}) => {
  api.mock('GET /v1/onboarding/contacts/stats', {
    status: 200,
    data: { ...DISTRICT_STATS, districtPopulation: population },
  })
  api.mock(
    'POST /v1/contacts/points',
    points
      ? { status: 200, data: { points, truncated: false } }
      : { status: 400, data: {} },
  )
}

const PRIORITIES_VIEWED = 'Serve Onboarding - Priorities Viewed'
const PRIORITIES_ERRORED = 'Serve Onboarding - Priorities Errored'

const storyHeading = {
  represent: /You were elected to represent the 32,000 people living in/,
  loudest: 'Most of what officials hear comes from the loudest voices',
  sample: 'Hear from every part of your community',
  grow: "We'll help you hear from more of your community over time",
}

const findStoryHeading = (name: string | RegExp) =>
  screen.findByRole('heading', { level: 1, name })

const PRIORITIES_TITLE = 'Turn what you ran on into what you work on'

const resumedAt = (onboardingStep: string) =>
  mockLoad(
    buildEO({
      party: 'independent',
      termStartDate: '2026-01-01',
      termEndDate: '2030-01-01',
      selfReported: true,
      onboardingStep,
    }),
    buildOrg({
      positionName: 'Mayor',
      position: { id: 'p1', brPositionId: 'br-1', state: 'CA' },
    }),
  )

describe('ServeOnboardingFlow with serve-citizen-panels on', () => {
  beforeEach(() => {
    testQueryClient.clear()
    trackEventMock.mockClear()
    citizenPanelsFlag.ready = true
    citizenPanelsFlag.enabled = true
    mockPriorities()
    mockDistrict()
  })

  afterEach(() => {
    citizenPanelsFlag.enabled = false
  })

  it('shows the reframed welcome without panel jargon or a subscribe promise', async () => {
    mockLoad(buildEO(), buildOrg())
    renderFlow()

    expect(
      await screen.findByText('Meet your chief of staff'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('More time with constituents, less busywork'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Let residents opt in to hear from you'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('Meet your virtual chief of staff in 5 minutes'),
    ).not.toBeInTheDocument()
  })

  it('walks the district story into priorities, with Back across it, and starts community issues once', async () => {
    resumedAt('story-represent')
    let communityStarts = 0
    api.mock('POST /v1/community-issues/onboarding', () => {
      communityStarts += 1
      return { status: 200, data: { queued: true } }
    })
    const checkpoints: unknown[] = []
    api.mock('PUT /v1/elected-office/:id', (req) => {
      checkpoints.push(
        (req.body as unknown as { onboardingStep?: string }).onboardingStep,
      )
      return {
        status: 200,
        data: buildEO({ party: 'independent', selfReported: true }),
      }
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await findStoryHeading(storyHeading.represent)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await findStoryHeading(storyHeading.loudest)
    expect(screen.getByText('Heard from')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await findStoryHeading(storyHeading.sample)
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await findStoryHeading(storyHeading.loudest)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await findStoryHeading(storyHeading.sample)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await findStoryHeading(storyHeading.grow)
    expect(screen.getByText('Tell them what you did')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await screen.findByText(PRIORITIES_TITLE)
    await screen.findByLabelText(/Housing costs/)
    expect(communityStarts).toBe(1)
    await waitFor(() =>
      expect(checkpoints).toEqual([
        'story-loudest',
        'story-sample',
        'story-sample',
        'story-grow',
        'priorities',
      ]),
    )

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await findStoryHeading(storyHeading.grow)
  })

  it('keeps one map across the story steps', async () => {
    resumedAt('story-represent')
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent', selfReported: true }),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await findStoryHeading(storyHeading.represent)
    const map = screen.getByTestId('district-story-map')
    expect(map).toHaveAttribute('data-mode', 'all')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await findStoryHeading(storyHeading.loudest)
    expect(screen.getByTestId('district-story-map')).toBe(map)
    expect(map).toHaveAttribute('data-mode', 'dim')
  })

  it('counts the steps of the story in the one progress bar', async () => {
    resumedAt('story-sample')
    renderFlow()

    await findStoryHeading(storyHeading.sample)
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      'Step 8 of 11',
    )
  })

  it('says what it aims for in every group', async () => {
    resumedAt('story-sample')
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await findStoryHeading(storyHeading.sample)
    await user.click(
      screen.getByRole('button', { name: 'How we aim for this' }),
    )
    expect(
      await screen.findByText(
        'We aim to hear from every age group, neighborhood, race and gender in your district.',
      ),
    ).toBeInTheDocument()
  })

  it('says the same in a small district', async () => {
    mockDistrict({ population: 500 })
    resumedAt('story-sample')
    renderFlow()

    await findStoryHeading(storyHeading.sample)
  })

  it('resumes on a story step', async () => {
    resumedAt('story-grow')
    renderFlow()

    await findStoryHeading(storyHeading.grow)
    expect(screen.getByTestId('district-story-map')).toHaveAttribute(
      'data-mode',
      'grow',
    )
    expect(
      screen.getByText(
        'Ask residents, see what matters, act on it, and tell them what you did.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('listitem').map((item) => item.textContent),
    ).toEqual([
      '1Ask residents',
      '2See what matters most',
      '3Vote with what you learned',
      '4Tell them what you did',
    ])
    // One column at every width, so the loop reads 1 to 4 top to bottom
    // rather than left to right and wrapping.
    expect(screen.getByRole('list').className).not.toMatch(/grid-cols/)
    expect(screen.getByRole('list')).toHaveClass('flex-col')
    expect(
      screen.getByText('Each time you ask, you hear from more people.'),
    ).toBeInTheDocument()
  })

  it("starts a winner's district read before the story, so its real map is ready", async () => {
    // A winner lands on the term step with the office already on the org.
    // The story gives up on slow data and keeps the stand-in, so the read
    // starts now rather than when the story mounts.
    let pointsRequests = 0
    api.mock('POST /v1/contacts/points', () => {
      pointsRequests += 1
      return {
        status: 200,
        data: { points: districtPoints(400), truncated: false },
      }
    })
    mockLoad(
      buildEO({
        party: 'independent',
        onboardingStep: 'confirm',
        campaignId: 7,
      }),
      buildOrg({
        positionName: 'Mayor',
        position: { id: 'p1', brPositionId: 'br-1', state: 'NC' },
      }),
    )
    api.mock('PUT /v1/elected-office/:id', { status: 200, data: buildEO() })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    expect(
      await screen.findByText('When does your term run?'),
    ).toBeInTheDocument()
    await waitFor(() => expect(pointsRequests).toBe(1))

    await fillTermDates(user)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('Does this look right?')
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await findStoryHeading(storyHeading.represent)
    expect(screen.getByTestId('district-story-map')).toHaveAttribute(
      'data-abstract',
      'false',
    )
    // The story reuses the read already in hand.
    expect(pointsRequests).toBe(1)
  })

  it("draws the official's district from its locations", async () => {
    mockDistrict({ points: districtPoints(400) })
    resumedAt('story-represent')
    renderFlow()

    await findStoryHeading(storyHeading.represent)
    const map = screen.getByTestId('district-story-map')
    expect(map).toHaveAttribute('data-abstract', 'false')
    expect(map.querySelectorAll('circle')).toHaveLength(400)
    expect(map.querySelector('path')).toBeNull()
    expect(screen.getByTestId('district-story-basemap')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Each dot is about 80 people in your district, and you speak for all of them.',
      ),
    ).toBeInTheDocument()
  })

  it('tells the story on a stand-in map when the office has no location data', async () => {
    resumedAt('story-represent')
    renderFlow()

    await findStoryHeading(
      'You were elected to represent the 32,000 people living in your district',
    )
    expect(screen.getByTestId('district-story-map')).toHaveAttribute(
      'data-abstract',
      'true',
    )
  })

  it('names the city from the district when the office has no city', async () => {
    mockLoad(
      buildEO({
        party: 'independent',
        termStartDate: '2026-01-01',
        termEndDate: '2030-01-01',
        selfReported: true,
        onboardingStep: 'story-represent',
      }),
      buildOrg({
        positionName: 'Asheville City Council',
        position: { id: 'p1', brPositionId: 'br-1', state: 'NC' },
        district: { id: 'd1', l2Type: 'City', l2Name: 'ASHEVILLE CITY' },
      }),
    )
    renderFlow()

    await findStoryHeading(
      'You were elected to represent the 32,000 people living in Asheville',
    )
  })

  it('holds the number while it starts counting, never showing 0 people', async () => {
    const frame = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation(() => 0)
    try {
      resumedAt('story-represent')
      renderFlow()

      const heading = await findStoryHeading(storyHeading.represent)
      expect(
        within(heading).getByTestId('district-population-loading'),
      ).toBeInTheDocument()
      expect(heading.textContent).not.toMatch(/\b0 people/)
    } finally {
      frame.mockRestore()
    }
  })

  it('drops the number when the district population is unknown', async () => {
    mockDistrict({ population: null })
    resumedAt('story-represent')
    renderFlow()

    await findStoryHeading(
      'You were elected to represent the people living in your district',
    )
  })

  it('shows the end state of each step when motion is reduced', async () => {
    const matchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({
      ...matchMedia(query),
      matches: query === '(prefers-reduced-motion: reduce)',
    })) as typeof window.matchMedia
    try {
      resumedAt('story-represent')
      renderFlow()

      const heading = await findStoryHeading(storyHeading.represent)
      expect(
        within(heading).getByText('32,000', { ignore: '.sr-only' }),
      ).toBeInTheDocument()
      const dots = screen
        .getByTestId('district-story-map')
        .querySelectorAll('circle')
      for (const dot of dots) {
        // jsdom reads an SVG transform back as 'none', so check what was set.
        expect(dot.getAttribute('style')).toContain('transform: scale(0.65)')
        expect(dot.getAttribute('style')).toContain('transition-duration: 0ms')
      }
    } finally {
      window.matchMedia = matchMedia
    }
  })

  it('sends a checkpoint from a step that is gone to the start of the story', async () => {
    resumedAt('constituents')
    renderFlow()

    await findStoryHeading(storyHeading.represent)
  })

  it('ends the pledge on a button to meet the Chief of Staff', async () => {
    resumedAt('pledge')
    renderFlow()

    await screen.findByText('Take the People First Pledge to get started')
    expect(
      screen.getByRole('button', { name: 'Meet your Chief of Staff' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Agree & Continue' }),
    ).not.toBeInTheDocument()
  })

  it('saves the picked issues and a typed one as priorities', async () => {
    resumedAt('priorities')
    let savedBody: Record<string, unknown> | undefined
    api.mock('PUT /v1/priorities/onboarding', (req) => {
      savedBody = req.body as unknown as Record<string, unknown>
      return { status: 200, data: undefined }
    })
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent', selfReported: true }),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText(PRIORITIES_TITLE)
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    await user.click(await screen.findByLabelText(/Housing costs/))
    await user.click(screen.getByLabelText(/Other/))
    await user.type(
      screen.getByLabelText('What do you want to get done?'),
      'Library hours',
    )
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    await user.type(
      screen.getByLabelText('Why does it matter?'),
      'Open on Sundays',
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await screen.findByText('Take the People First Pledge to get started')
    expect(savedBody).toEqual({
      shownKeys: ['issue-1'],
      selectedKeys: ['issue-1'],
      other: [{ title: 'Library hours', description: 'Open on Sundays' }],
    })
  })

  it('shows a sourced community issue sources at the top right of its card, outside its own selection control', async () => {
    resumedAt('priorities')
    const sourced = {
      key: 'issue-1',
      kind: 'community' as const,
      title: 'Housing costs',
      description: 'Rents are rising fast.',
      selected: false,
      citations: [{ url: 'https://example.com/rents', label: 'Rents rising' }],
    }
    api.mock('GET /v1/priorities/onboarding', {
      status: 200,
      data: { searchPending: false, options: [sourced] },
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText(PRIORITIES_TITLE)
    const sources = await screen.findByRole('button', {
      name: 'Sources for Housing costs',
    })
    // The choice stays one label around its checkbox: the source mark is not
    // inside a selection control that would swallow its click.
    const choice = screen.getByRole('checkbox', { name: /Housing costs/ })
    expect(choice.closest('label')).not.toContainElement(sources)
    // The card is the selection label's box, and the mark is pinned to its top
    // right corner, so a long title can wrap under it instead of colliding.
    const card = choice.closest('div.relative')
    expect(card).toContainElement(sources)
    expect(sources.parentElement).toHaveClass('absolute', 'top-4', 'right-4')
    expect(choice.closest('label')).toHaveClass('pr-14')

    await user.click(sources)
    expect(screen.getByRole('link', { name: /Rents rising/ })).toHaveAttribute(
      'href',
      'https://example.com/rents',
    )
    // Opening the sources never picks the issue.
    expect(choice).not.toBeChecked()
  })

  it('starts community issues on landing for an official resumed past the office step', async () => {
    resumedAt('story-represent')
    let communityStarts = 0
    api.mock('POST /v1/community-issues/onboarding', () => {
      communityStarts += 1
      return { status: 200, data: { queued: true } }
    })
    renderFlow()

    await findStoryHeading(storyHeading.represent)
    await waitFor(() => expect(communityStarts).toBe(1))
  })

  it('starts community issues on the welcome step when the office is already on the org', async () => {
    mockLoad(
      buildEO(),
      buildOrg({
        positionName: 'Mayor',
        position: { id: 'p1', brPositionId: 'br-1', state: 'CA' },
      }),
    )
    let communityStarts = 0
    api.mock('POST /v1/community-issues/onboarding', () => {
      communityStarts += 1
      return { status: 200, data: { queued: true } }
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your chief of staff')
    await waitFor(() => expect(communityStarts).toBe(1))

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('Are you already in office?')
    expect(communityStarts).toBe(1)
  })

  describe('for an official with issues they ran on', () => {
    let communityStarts = 0

    beforeEach(() => {
      communityStarts = 0
      mockLoad(
        buildEO({ campaignId: 7 }),
        buildOrg({
          positionName: 'Mayor',
          position: { id: 'p1', brPositionId: 'br-1', state: 'CA' },
        }),
        { hasWinIssues: true },
      )
      api.mock('POST /v1/community-issues/onboarding', () => {
        communityStarts += 1
        return { status: 200, data: { queued: true } }
      })
      api.mock('PUT /v1/elected-office/:id', {
        status: 200,
        data: buildEO({ campaignId: 7 }),
      })
    })

    const answerInOffice = async (
      user: ReturnType<typeof userEvent.setup>,
      answer: RegExp,
    ) => {
      await screen.findByText('Meet your chief of staff')
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(await screen.findByRole('radio', { name: answer }))
      expect(communityStarts).toBe(0)
      await user.click(screen.getByRole('button', { name: 'Continue' }))
    }

    it('waits past the welcome step and starts once they confirm they are in office', async () => {
      const user = userEvent.setup({ skipHover: true })
      renderFlow()

      await answerInOffice(user, /I'm an elected official/)
      await screen.findByText("What's your party designation?")
      await waitFor(() => expect(communityStarts).toBe(1))
    })

    it('never starts for an official who is still campaigning', async () => {
      const user = userEvent.setup({ skipHover: true })
      renderFlow()

      await answerInOffice(user, /I'm still campaigning/)
      await screen.findByText("Let's get you set up for your campaign")
      expect(communityStarts).toBe(0)
    })

    it('never starts for someone just testing the product', async () => {
      const user = userEvent.setup({ skipHover: true })
      renderFlow()

      await answerInOffice(user, /I'm just testing out the product/)
      await screen.findByText("What's your party designation?")
      expect(communityStarts).toBe(0)
    })
  })

  it('starts community issues for a net-new official right after the office is saved, and only once', async () => {
    const calls: string[] = []
    api.mock('GET /v1/elected-office/current', { status: 404, data: {} })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] })
    api.mock('POST /v1/elected-office', {
      status: 200,
      data: buildEO({ id: 'eo-new' }),
    })
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ id: 'eo-new' }),
    })
    api.mock('PATCH /v1/organizations/:slug', () => {
      calls.push('patch office')
      return { status: 200, data: buildOrg() }
    })
    api.mock('POST /v1/community-issues/onboarding', () => {
      calls.push('start issues')
      return { status: 200, data: { queued: true } }
    })
    const positionsKey = ['serve-onboarding-positions', '90001']
    testQueryClient.setQueryData(positionsKey, [
      {
        brPositionId: 'br-pos-1',
        position: { id: 'p1', name: 'Mayor', level: 'City', state: 'CA' },
        city: 'Springfield',
      },
    ])

    try {
      const user = userEvent.setup({ skipHover: true })
      renderFlow()

      await screen.findByText('Meet your chief of staff')
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(
        await screen.findByRole('radio', { name: /I'm an elected official/ }),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(
        await screen.findByRole('radio', {
          name: /Independent \/ Non-major party/,
        }),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await screen.findByText('What office were you elected to?')
      await user.type(
        screen.getByPlaceholderText('Enter 5 digit zip code'),
        '90001',
      )
      await user.click(screen.getByRole('button', { name: 'Search' }))
      await user.click(
        await within(
          await screen.findByRole('radiogroup', { name: 'Available offices' }),
        ).findByRole('radio', { name: /Mayor/ }),
      )
      expect(calls).toEqual([])

      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await waitFor(() =>
        expect(calls).toEqual(['patch office', 'start issues']),
      )

      await screen.findByText('When does your term run?')
      await fillTermDates(user)
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await findStoryHeading(
        /You were elected to represent the [\d,]+ people living in Springfield/,
      )
      expect(calls.filter((call) => call === 'start issues')).toHaveLength(1)
    } finally {
      testQueryClient.removeQueries({ queryKey: positionsKey })
    }
  })

  it('adds issues that land after the list loads, past a failed check, without resetting picks', async () => {
    resumedAt('priorities')
    let loads = 0
    api.mock('GET /v1/priorities/onboarding', () => {
      loads += 1
      const typed = {
        key: 'typed-1',
        kind: 'other' as const,
        title: 'Library hours',
        description: 'Open on Sundays.',
        selected: true,
      }
      const community = {
        key: 'issue-1',
        kind: 'community' as const,
        title: 'Housing costs',
        description: 'Rents are rising fast.',
        selected: false,
      }
      if (loads === 2) return { status: 500, data: {} }
      return {
        status: 200,
        data: {
          searchPending: true,
          options: loads < 3 ? [typed] : [typed, community],
        },
      }
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({
        skipHover: true,
        advanceTimers: vi.advanceTimersByTime,
      })
      renderFlow()

      const typed = await screen.findByLabelText(/Library hours/)
      expect(typed).toBeChecked()
      expect(screen.queryByLabelText(/Housing costs/)).not.toBeInTheDocument()
      await user.click(typed)
      expect(typed).not.toBeChecked()

      await act(() => vi.advanceTimersByTimeAsync(4_000))
      await act(() => vi.advanceTimersByTimeAsync(4_000))
      expect(await screen.findByLabelText(/Housing costs/)).not.toBeChecked()
      expect(screen.getByLabelText(/Library hours/)).not.toBeChecked()
      expect(
        screen.queryByText('Finding issues in your community'),
      ).not.toBeInTheDocument()
      const loadsWhenFound = loads
      await act(() => vi.advanceTimersByTimeAsync(4_500))
      expect(loads).toBe(loadsWhenFound)
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers a retry and never saves when the issues fail to load', async () => {
    resumedAt('priorities')
    let failing = true
    let saves = 0
    api.mock('GET /v1/priorities/onboarding', () => {
      return failing
        ? { status: 500, data: {} }
        : {
            status: 200,
            data: {
              searchPending: false,
              options: [
                {
                  key: 'issue-1',
                  kind: 'community',
                  title: 'Housing costs',
                  description: 'Rents are rising fast.',
                  selected: false,
                },
              ],
            },
          }
    })
    api.mock('PUT /v1/priorities/onboarding', () => {
      saves += 1
      return { status: 200, data: undefined }
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('We couldn’t load issues for your community.')
    expect(screen.queryByLabelText(/Other/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    expect(saves).toBe(0)
    // Both events fire from effects that run after the error renders, so a
    // slow runner can reach these before the effects have.
    await waitFor(() =>
      expect(eventProps(PRIORITIES_ERRORED)).toEqual([
        expect.objectContaining({ reason: 'search_failed', retried: false }),
      ]),
    )
    await waitFor(() =>
      expect(eventProps(PRIORITIES_VIEWED)).toEqual([
        expect.objectContaining({ loadMs: expect.any(Number) }),
      ]),
    )

    failing = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByLabelText(/Housing costs/)).toBeInTheDocument()
    expect(eventProps(PRIORITIES_ERRORED)).toHaveLength(1)
    expect(eventProps(PRIORITIES_VIEWED)).toHaveLength(1)
  })

  it('keeps the list on screen while saving and shows the saved picks on Back', async () => {
    resumedAt('priorities')
    let loads = 0
    api.mock('GET /v1/priorities/onboarding', () => {
      loads += 1
      return {
        status: 200,
        data: {
          searchPending: false,
          options: [
            {
              key: 'issue-1',
              kind: 'community',
              title: 'Housing costs',
              description: 'Rents are rising fast.',
              selected: loads > 1,
            },
          ],
        },
      }
    })
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent', selfReported: true }),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await user.click(await screen.findByLabelText(/Housing costs/))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      screen.queryByText('Finding issues in your community'),
    ).not.toBeInTheDocument()

    await screen.findByText('Take the People First Pledge to get started')
    expect(loads).toBe(1)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(await screen.findByLabelText(/Housing costs/)).toBeChecked()
    expect(loads).toBe(2)
  })

  it('keeps the step searching, and the record empty, until the queued search lands', async () => {
    resumedAt('priorities')
    let loads = 0
    api.mock('GET /v1/priorities/onboarding', () => {
      loads += 1
      return {
        status: 200,
        data: {
          searchPending: loads < 3,
          options:
            loads < 3
              ? []
              : [
                  {
                    key: 'issue-1',
                    kind: 'community',
                    title: 'Housing costs',
                    description: 'Rents are rising fast.',
                    selected: false,
                  },
                ],
        },
      }
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderFlow()

      // The queued start answered at once and the first read found nothing yet:
      // that is the search still running, not a search that came back empty.
      expect(
        await screen.findByText('Finding issues in your community'),
      ).toBeInTheDocument()
      expect(
        screen.queryByText(/We couldn’t find issues for your area yet/),
      ).not.toBeInTheDocument()
      expect(eventProps(PRIORITIES_ERRORED)).toHaveLength(0)
      expect(eventProps(PRIORITIES_VIEWED)).toHaveLength(0)
      // The official is not held on the step while the search runs.
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      expect(loads).toBe(1)
      expect(
        screen.getByText('Finding issues in your community'),
      ).toBeInTheDocument()

      await act(() => vi.advanceTimersByTimeAsync(4_000))
      await act(() => vi.advanceTimersByTimeAsync(4_000))

      expect(await screen.findByLabelText(/Housing costs/)).toBeInTheDocument()
      expect(
        screen.queryByText(/We couldn’t find issues for your area yet/),
      ).not.toBeInTheDocument()
      expect(eventProps(PRIORITIES_ERRORED)).toHaveLength(0)
      await waitFor(() =>
        expect(eventProps(PRIORITIES_VIEWED)).toEqual([
          expect.objectContaining({ loadMs: expect.any(Number) }),
        ]),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps searching while the queue still has the job, and stops when it lets go', async () => {
    // The job is queued as soon as the office is saved, several steps before
    // priorities, and can sit behind others for as long as its burst takes. A
    // window counted on the client would call that "nothing found".
    resumedAt('story-grow')
    let searchPending = true
    let loads = 0
    api.mock('GET /v1/priorities/onboarding', () => {
      loads += 1
      return { status: 200, data: { options: [], searchPending } }
    })
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent', selfReported: true }),
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({
        skipHover: true,
        advanceTimers: vi.advanceTimersByTime,
      })
      renderFlow()

      await findStoryHeading(storyHeading.grow)
      await act(() => vi.advanceTimersByTimeAsync(120_000))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      expect(
        await screen.findByText('Finding issues in your community'),
      ).toBeInTheDocument()

      // Past any wait this step used to allow, the queue still has the job, so
      // an empty list is not called empty.
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      expect(
        screen.getByText('Finding issues in your community'),
      ).toBeInTheDocument()
      expect(
        screen.queryByText(/We couldn’t find issues for your area yet/),
      ).not.toBeInTheDocument()
      expect(eventProps(PRIORITIES_ERRORED)).toHaveLength(0)
      expect(loads).toBeGreaterThan(1)

      // The next check hears the job is over with nothing: that is what says
      // so, and the only thing that records it.
      searchPending = false
      await act(() => vi.advanceTimersByTimeAsync(4_000))
      await screen.findByText(/We couldn’t find issues for your area yet/)
      expect(eventProps(PRIORITIES_ERRORED)).toEqual([
        expect.objectContaining({ reason: 'none_found', retried: false }),
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps checking past the usual poll window while the queue still has the job', async () => {
    resumedAt('priorities')
    let searchPending = true
    api.mock('GET /v1/priorities/onboarding', () => ({
      status: 200,
      data: { options: [], searchPending },
    }))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderFlow()

      expect(
        await screen.findByText('Finding issues in your community'),
      ).toBeInTheDocument()

      await act(() => vi.advanceTimersByTimeAsync(180_000))
      expect(
        screen.getByText('Finding issues in your community'),
      ).toBeInTheDocument()

      searchPending = false
      await act(() => vi.advanceTimersByTimeAsync(4_000))
      await screen.findByText(/We couldn’t find issues for your area yet/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps searching after a Try again while the queue still has the job', async () => {
    resumedAt('priorities')
    let starts = 0
    api.mock('POST /v1/community-issues/onboarding', () => {
      starts += 1
      return starts <= 2
        ? { status: 500, data: {} }
        : { status: 200, data: { queued: true } }
    })
    let loadFails = true
    api.mock('GET /v1/priorities/onboarding', () =>
      loadFails
        ? { status: 500, data: {} }
        : { status: 200, data: { options: [], searchPending: true } },
    )
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent', selfReported: true }),
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({
        skipHover: true,
        advanceTimers: vi.advanceTimersByTime,
      })
      renderFlow()

      await screen.findByText('We couldn’t load issues for your community.')
      // Long after any old window would have closed: the retried start is
      // queued, and the queue still has it.
      await act(() => vi.advanceTimersByTimeAsync(90_000))
      loadFails = false
      await user.click(screen.getByRole('button', { name: 'Try again' }))
      await act(() => vi.advanceTimersByTimeAsync(4_000))

      expect(
        screen.getByText('Finding issues in your community'),
      ).toBeInTheDocument()
      expect(
        screen.queryByText(/We couldn’t find issues for your area yet/),
      ).not.toBeInTheDocument()
      expect(starts).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets the official skip the step when there are no issues to pick', async () => {
    resumedAt('priorities')
    let saves = 0
    api.mock('GET /v1/priorities/onboarding', {
      status: 200,
      data: { options: [], searchPending: false },
    })
    api.mock('PUT /v1/priorities/onboarding', () => {
      saves += 1
      return { status: 200, data: undefined }
    })
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent', selfReported: true }),
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({
        skipHover: true,
        advanceTimers: vi.advanceTimersByTime,
      })
      renderFlow()

      // The queue says the search is over, so the empty list is the honest
      // reading straight away, without waiting out a window.
      await screen.findByText(/We couldn’t find issues for your area yet/)
      expect(
        screen.queryByText('Finding issues in your community'),
      ).not.toBeInTheDocument()
      expect(screen.getByLabelText(/Other/)).not.toBeChecked()
      expect(eventProps(PRIORITIES_ERRORED)).toEqual([
        expect.objectContaining({ reason: 'none_found', retried: false }),
      ])
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await screen.findByText('Take the People First Pledge to get started')
      expect(saves).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not refire a failed community issues start on later steps, only on Try again', async () => {
    resumedAt('term-dates')
    let communityStarts = 0
    let loadFails = true
    api.mock('POST /v1/community-issues/onboarding', () => {
      communityStarts += 1
      return communityStarts <= 2
        ? { status: 500, data: {} }
        : { status: 200, data: { queued: true } }
    })
    api.mock('GET /v1/priorities/onboarding', () =>
      loadFails
        ? { status: 500, data: {} }
        : { status: 200, data: { options: [], searchPending: true } },
    )
    api.mock('PATCH /v1/organizations/:slug', { status: 200, data: buildOrg() })
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent', selfReported: true }),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('When does your term run?')
    await waitFor(() => expect(communityStarts).toBe(2))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    for (const heading of [
      storyHeading.represent,
      storyHeading.loudest,
      storyHeading.sample,
      storyHeading.grow,
    ]) {
      await findStoryHeading(heading)
      await user.click(screen.getByRole('button', { name: 'Continue' }))
    }
    await screen.findByText('We couldn’t load issues for your community.')
    expect(communityStarts).toBe(2)

    loadFails = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    // The retried start is queued too, so the list waits on it instead of
    // calling the empty result "nothing found".
    await screen.findByText('Finding issues in your community')
    expect(communityStarts).toBe(3)
  })

  it('retries a failed issue search once on its own', async () => {
    resumedAt('priorities')
    let communityStarts = 0
    api.mock('POST /v1/community-issues/onboarding', () => {
      communityStarts += 1
      return communityStarts === 1
        ? { status: 401, data: {} }
        : { status: 200, data: { queued: true } }
    })
    api.mock('GET /v1/priorities/onboarding', () =>
      communityStarts < 2
        ? { status: 200, data: { options: [], searchPending: true } }
        : {
            status: 200,
            data: {
              searchPending: false,
              options: [
                {
                  key: 'issue-1',
                  kind: 'community',
                  title: 'Housing costs',
                  description: 'Rents are rising fast.',
                  selected: false,
                },
              ],
            },
          },
    )
    renderFlow()

    expect(await screen.findByLabelText(/Housing costs/)).toBeInTheDocument()
    expect(communityStarts).toBe(2)
    expect(
      screen.queryByText('We couldn’t load issues for your area.'),
    ).not.toBeInTheDocument()
  })

  it('says the search failed, not that nothing was found, and lets the official skip or try again', async () => {
    resumedAt('priorities')
    let communityStarts = 0
    let searchFails = true
    let saves = 0
    api.mock('POST /v1/community-issues/onboarding', () => {
      communityStarts += 1
      return searchFails
        ? { status: 401, data: {} }
        : { status: 200, data: { queued: true } }
    })
    api.mock('GET /v1/priorities/onboarding', () =>
      searchFails
        ? { status: 200, data: { options: [], searchPending: false } }
        : {
            status: 200,
            data: {
              searchPending: false,
              options: [
                {
                  key: 'issue-1',
                  kind: 'community',
                  title: 'Housing costs',
                  description: 'Rents are rising fast.',
                  selected: false,
                },
              ],
            },
          },
    )
    api.mock('PUT /v1/priorities/onboarding', () => {
      saves += 1
      return { status: 200, data: undefined }
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('We couldn’t load issues for your area.')
    expect(communityStarts).toBe(2)
    expect(
      screen.queryByText(/We couldn’t find issues for your area yet/),
    ).not.toBeInTheDocument()
    expect(screen.getByLabelText(/Other/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()

    searchFails = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByLabelText(/Housing costs/)).toBeInTheDocument()
    expect(communityStarts).toBe(3)
    expect(
      screen.queryByText('We couldn’t load issues for your area.'),
    ).not.toBeInTheDocument()
    expect(saves).toBe(0)
  })
})

describe('ServeOnboardingFlow with serve-citizen-panels off', () => {
  beforeEach(() => {
    testQueryClient.clear()
    trackEventMock.mockClear()
    citizenPanelsFlag.ready = true
    citizenPanelsFlag.enabled = false
  })

  afterEach(() => {
    citizenPanelsFlag.ready = true
  })

  it('shows nothing from either welcome until the flag resolves', async () => {
    citizenPanelsFlag.ready = false
    mockLoad(buildEO(), buildOrg())
    renderFlow()

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(
      screen.queryByText('Meet your virtual chief of staff in 5 minutes'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('Meet your chief of staff'),
    ).not.toBeInTheDocument()
  })

  it('goes from the term to the pledge, never starts community issues, and ignores a priorities checkpoint', async () => {
    resumedAt('priorities')
    let communityStarts = 0
    let prioritiesLoads = 0
    api.mock('POST /v1/community-issues/onboarding', () => {
      communityStarts += 1
      return { status: 200, data: { queued: true } }
    })
    api.mock('GET /v1/priorities/onboarding', () => {
      prioritiesLoads += 1
      return { status: 200, data: { options: [], searchPending: false } }
    })
    api.mock('PATCH /v1/organizations/:slug', { status: 200, data: buildOrg() })
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent', selfReported: true }),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText(
      'Take the People First Pledge to get your chief of staff',
    )
    expect(
      screen.queryByText('What issues are you prioritizing solving right now?'),
    ).not.toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByText('When does your term run?')
    expect(communityStarts).toBe(0)
    expect(prioritiesLoads).toBe(0)
  })
})

describe('ServeOnboardingFlow', () => {
  beforeEach(() => {
    api.reset()
    trackEventMock.mockClear()
  })

  it('starts a net-new lead (no saved answers) at the welcome step', async () => {
    mockLoad(buildEO(), buildOrg())
    renderFlow()

    expect(
      await screen.findByText('Meet your virtual chief of staff in 5 minutes'),
    ).toBeInTheDocument()
  })

  it('selects a choice card with one click on its text', async () => {
    mockLoad(buildEO(), buildOrg())
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(await screen.findByText("I'm an elected official"))

    expect(
      screen.getByRole('radio', { name: /I'm an elected official/ }),
    ).toBeChecked()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('resumes a returning lead with a saved party past the welcome/inOffice intro', async () => {
    // Genuine prefill (BR term dates present) + party answered, but the office
    // is still missing. Prompt-first gating routes the user to fill the office
    // FIRST (not the confirm hub, and not welcome) so confirm is never shown
    // with a missing piece.
    mockLoad(
      buildEO({
        party: 'independent',
        termStartDate: '2026-01-01',
        termEndDate: '2030-01-01',
      }),
      buildOrg(),
    )
    renderFlow()

    expect(
      await screen.findByText('What office were you elected to?'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Does this look right?')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Meet your virtual chief of staff in 5 minutes'),
    ).not.toBeInTheDocument()
  })

  it('seeds inOffice on resume so backing up to the inOffice step is not a dead end', async () => {
    mockLoad(
      buildEO({
        party: 'independent',
        termStartDate: '2026-01-01',
        termEndDate: '2030-01-01',
      }),
      buildOrg(),
    )
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    // Prompt-first routing lands on the office step (office still missing).
    // Backing out of a prompt-first detour returns to the prior real step:
    // office → party → inOffice.
    await screen.findByText('What office were you elected to?')
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByText("What's your party designation?")
    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(
      await screen.findByText('Are you already in office?'),
    ).toBeInTheDocument()
    // Continue is enabled because inOffice was seeded from the persisted party,
    // rather than left null (which would trap forward progress).
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('persists the party answer (and stamps selfReported) with a partial PUT when leaving the party step', async () => {
    let putBody: Record<string, unknown> | undefined
    mockLoad(buildEO(), buildOrg())
    api.mock('PUT /v1/elected-office/:id', (req) => {
      putBody = req.body as unknown as Record<string, unknown>
      return { status: 200, data: buildEO({ party: 'independent' }) }
    })

    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', { name: /I'm an elected official/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', {
        name: /Independent \/ Non-major party/,
      }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // The partial PUT carries party plus the net-new `selfReported` marker (the
    // record started net-new, so the first user-driven write stamps it) and the
    // `office` step checkpoint, and no onboardingCompletedAt — the completion
    // guard stays untouched. Then it advances to the office step.
    await waitFor(() => expect(putBody).toBeDefined())
    expect(putBody).toEqual({
      party: 'independent',
      selfReported: true,
      onboardingStep: 'office',
    })
    expect(putBody).not.toHaveProperty('onboardingCompletedAt')
    expect(
      await screen.findByText('What office were you elected to?'),
    ).toBeInTheDocument()
  })

  // Resume directly onto the net-new office step (party saved, no office /
  // term dates yet), then pick an office and reach the term-dates step. Shared
  // setup for the two term-dates Continue-path tests below.
  const reachTermDatesStep = async () => {
    mockLoad(buildEO({ party: 'independent' }), buildOrg())
    api.mock('PATCH /v1/organizations/:slug', {
      status: 200,
      data: buildOrg(),
    })
    // ServeOfficePicker fetches positions via the legacy clientFetch route
    // (not a typed clientRequest), so match it with a raw msw handler.
    mswServer.use(
      http.get('*/elections/races-by-year', () =>
        HttpResponse.json([
          {
            brPositionId: 'br-pos-1',
            position: { id: 'p1', name: 'Mayor', level: 'City', state: 'CA' },
            city: 'Springfield',
          },
        ]),
      ),
    )

    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    // Net-new resume with a saved party lands on the office step.
    await screen.findByText('What office were you elected to?')
    await user.type(
      screen.getByPlaceholderText('Enter 5 digit zip code'),
      '90001',
    )
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await user.click(
      await within(
        await screen.findByRole('radiogroup', { name: 'Available offices' }),
      ).findByRole('radio', { name: /Mayor/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await screen.findByText('When does your term run?')
    await fillTermDates(user)
    return user
  }

  it('persists term dates and advances to the pledge on the term-dates step', async () => {
    let putBody: Record<string, unknown> | undefined
    mockLoad(buildEO({ party: 'independent' }), buildOrg())
    api.mock('PATCH /v1/organizations/:slug', {
      status: 200,
      data: buildOrg(),
    })
    api.mock('PUT /v1/elected-office/:id', (req) => {
      putBody = req.body as unknown as Record<string, unknown>
      return { status: 200, data: buildEO({ party: 'independent' }) }
    })

    const user = await reachTermDatesStep()
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(putBody).toBeDefined())
    expect(putBody).toEqual({
      termStartDate: '2026-01-01',
      termEndDate: '2030-01-01',
      onboardingStep: 'pledge',
    })
    expect(putBody).not.toHaveProperty('onboardingCompletedAt')
    expect(
      await screen.findByText(
        'Take the People First Pledge to get your chief of staff',
      ),
    ).toBeInTheDocument()
  })

  it('opens the pledge scrolled to the top', async () => {
    mockLoad(buildEO({ party: 'independent' }), buildOrg())
    api.mock('PATCH /v1/organizations/:slug', {
      status: 200,
      data: buildOrg(),
    })
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent' }),
    })
    const scrollTo = vi
      .spyOn(window, 'scrollTo')
      .mockImplementation(() => undefined)

    const user = await reachTermDatesStep()
    scrollTo.mockClear()
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await screen.findByText(
      'Take the People First Pledge to get your chief of staff',
    )
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
    scrollTo.mockRestore()
  })

  it('still advances to the pledge when the term-dates save fails', async () => {
    mockLoad(buildEO({ party: 'independent' }), buildOrg())
    api.mock('PATCH /v1/organizations/:slug', {
      status: 200,
      data: buildOrg(),
    })
    api.mock('PUT /v1/elected-office/:id', {
      status: 500,
      data: { message: 'boom' },
    })

    const user = await reachTermDatesStep()
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // saveThenAdvance swallows the failed PUT; the chained advance still runs,
    // so the user reaches the pledge.
    expect(
      await screen.findByText(
        'Take the People First Pledge to get your chief of staff',
      ),
    ).toBeInTheDocument()
  })

  it('keeps a self-reported net-new user (marker set) in the net-new branch on resume', async () => {
    // selfReported marks the office as the user's own net-new pick, so even
    // though it now sits on the org with no term dates, resume stays net-new:
    // it lands on the term-dates step, NOT the prefill confirm hub (whose
    // "pulled from public records" copy would be wrong for self-entered data).
    mockLoad(
      buildEO({ party: 'independent', selfReported: true }),
      buildOrg({
        positionName: 'Mayor',
        position: { id: 'p1', brPositionId: 'br-1', state: 'CA' },
      }),
    )
    renderFlow()

    expect(
      await screen.findByText('When does your term run?'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Does this look right?')).not.toBeInTheDocument()
  })

  it('treats a partial prefill (office present, no marker, no dates) as prefill so the snapshot fires', async () => {
    // Same field shape as the net-new case above — office on the org, party
    // answered, no term dates — but WITHOUT the selfReported marker. This is a
    // genuine sales/BR prefill. Prompt-first gating routes to the term-dates
    // step FIRST (instead of the confirm hub with a red error), but it stays in
    // the prefill branch — proven by the term-dates Continue returning to the
    // confirm hub (a net-new user would advance to the pledge) — so the BR
    // suggestion-accuracy snapshot is still armed.
    mockLoad(
      buildEO({ party: 'independent', selfReported: false }),
      buildOrg({
        positionName: 'Mayor',
        position: { id: 'p1', brPositionId: 'br-1', state: 'CA' },
      }),
    )
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent' }),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    expect(
      await screen.findByText('When does your term run?'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Does this look right?')).not.toBeInTheDocument()

    await fillTermDates(user)
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // The prefill detour returns to the confirm hub once dates are valid.
    expect(await screen.findByText('Does this look right?')).toBeInTheDocument()
  })

  it('shows the confirm hub with its "Why this matters" explainer once office and dates are valid', async () => {
    // Complete prefill resumed via the confirm checkpoint: both office and valid
    // term dates are present, so the confirm hub renders directly (no detour, no
    // red error) alongside its right-rail explainer.
    mockLoad(
      buildEO({
        party: 'independent',
        termStartDate: '2026-01-01',
        termEndDate: '2030-01-01',
        onboardingStep: 'confirm',
      }),
      buildOrg({
        positionName: 'Mayor',
        position: { id: 'p1', brPositionId: 'br-1', state: 'CA' },
      }),
    )
    renderFlow()

    expect(await screen.findByText('Does this look right?')).toBeInTheDocument()
    // Item 3: the confirm step's right-rail "Why this matters" box.
    expect(
      screen.getByText('This keeps your briefings and meetings accurate.'),
    ).toBeInTheDocument()
    // The confirmed office renders as a plain value (the old red error state is
    // gone now that confirm is only shown when complete).
    expect(screen.getByText('Mayor')).toBeInTheDocument()
  })

  describe('for a Pro winner handed off from the election result', () => {
    // What the "I won" handoff creates: the campaign's office and party, a
    // `confirm` checkpoint, no term dates and no completion stamp.
    const winnerEO = () =>
      buildEO({
        party: 'independent',
        onboardingStep: 'confirm',
        campaignId: 7,
      })
    const winnerOrg = () =>
      buildOrg({
        positionName: 'Maplewood City Council',
        position: { id: 'p1', brPositionId: 'br-1', state: 'NJ' },
      })

    afterEach(() => {
      impersonation.active = false
    })

    it("preselects the campaign's party when the office has none", async () => {
      mockLoad(buildEO({ ...winnerEO(), party: null }), winnerOrg())
      let campaignHeader: string | undefined
      api.mock('GET /v1/campaigns/mine', ({ headers }) => {
        campaignHeader = headers['x-organization-slug']
        return {
          status: 200,
          data: { details: { otherParty: 'Independent' } } as never,
        }
      })
      renderFlow()

      expect(
        await screen.findByText("What's your party designation?"),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('radio', { name: /Independent \/ Non-major party/ }),
      ).toBeChecked()
      expect(campaignHeader).toBe('campaign-7')
    })

    it('shows a major party preselected and blocked, never skipping its step', async () => {
      mockLoad(buildEO({ ...winnerEO(), party: 'democratic' }), winnerOrg())
      renderFlow()

      expect(
        await screen.findByText("What's your party designation?"),
      ).toBeInTheDocument()
      expect(screen.getByRole('radio', { name: /Democrat/ })).toBeChecked()
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    })

    it('prefills the term when the office already has one', async () => {
      mockLoad(
        buildEO({
          ...winnerEO(),
          termStartDate: '2026-12-01',
          termEndDate: '2030-12-01',
        }),
        winnerOrg(),
      )
      renderFlow()

      expect(
        await screen.findByText('Does this look right?'),
      ).toBeInTheDocument()
      expect(screen.queryByText('When does your term run?')).toBeNull()
    })

    it('asks for the term first, then lands on the prefilled confirm step', async () => {
      mockLoad(winnerEO(), winnerOrg())
      api.mock('PUT /v1/elected-office/:id', {
        status: 200,
        data: winnerEO(),
      })
      const user = userEvent.setup({ skipHover: true })
      renderFlow()

      expect(
        await screen.findByText('When does your term run?'),
      ).toBeInTheDocument()
      expect(
        screen.queryByText('Meet your virtual chief of staff in 5 minutes'),
      ).not.toBeInTheDocument()

      await fillTermDates(user)
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      expect(
        await screen.findByText('Does this look right?'),
      ).toBeInTheDocument()
      expect(screen.getByText('Maplewood City Council')).toBeInTheDocument()
    })

    it('lands straight on the confirm step when the term is already known', async () => {
      mockLoad(
        buildEO({
          party: 'independent',
          onboardingStep: 'confirm',
          campaignId: 7,
          termStartDate: '2027-01-01',
          termEndDate: '2031-01-01',
        }),
        winnerOrg(),
      )
      renderFlow()

      expect(
        await screen.findByText('Does this look right?'),
      ).toBeInTheDocument()
    })

    it('lets an impersonating admin leave without finishing', async () => {
      impersonation.active = true
      mockLoad(winnerEO(), winnerOrg())
      const user = userEvent.setup({ skipHover: true })
      renderFlow()

      await user.click(await screen.findByRole('button', { name: 'Dismiss' }))

      expect(
        window.sessionStorage.getItem(
          'gp:electionResultDismissedDuringImpersonation',
        ),
      ).toBe('true')
      window.sessionStorage.clear()
    })
  })

  it('does not stamp selfReported when answering party in the prefill branch', async () => {
    // A prefill lead (office + dates present, party not yet answered) starts at
    // welcome and reaches the party step in the prefill branch. Its party PUT
    // must NOT carry selfReported, so the record stays classified as prefill.
    let putBody: Record<string, unknown> | undefined
    mockLoad(
      buildEO({
        termStartDate: '2026-01-01',
        termEndDate: '2030-01-01',
      }),
      buildOrg({
        positionName: 'Mayor',
        position: { id: 'p1', brPositionId: 'br-1', state: 'CA' },
      }),
    )
    api.mock('PUT /v1/elected-office/:id', (req) => {
      putBody = req.body as unknown as Record<string, unknown>
      return { status: 200, data: buildEO({ party: 'independent' }) }
    })

    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', { name: /I'm an elected official/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', {
        name: /Independent \/ Non-major party/,
      }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(putBody).toBeDefined())
    // Prefill party PUT carries the party + the confirm-hub checkpoint, but NOT
    // the selfReported marker (the record stays classified as a prefill).
    expect(putBody).toEqual({ party: 'independent', onboardingStep: 'confirm' })
    expect(putBody).not.toHaveProperty('selfReported')
  })

  it('advances from the prefill confirm hub to the pledge without re-patching the org', async () => {
    // Prefill EO with party + office + term dates all saved resumes at
    // the pledge (the confirm review was already passed). Navigate back to
    // the confirm hub, then Continue, to exercise confirm → pledge:
    // the office was never re-picked, so persistOfficeProgress is a no-op and
    // no PATCH should fire.
    const patchRequests: unknown[] = []
    mockLoad(
      buildEO({
        party: 'independent',
        termStartDate: '2026-01-01',
        termEndDate: '2030-01-01',
      }),
      buildOrg({
        positionName: 'Mayor',
        position: { id: 'p1', brPositionId: 'br-1', state: 'CA' },
      }),
    )
    api.mock('PATCH /v1/organizations/:slug', (req) => {
      patchRequests.push(req)
      return { status: 200, data: buildOrg() }
    })
    // The confirm → pledge Continue still writes the step checkpoint.
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent' }),
    })

    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText(
      'Take the People First Pledge to get your chief of staff',
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByText('Does this look right?')
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByText(
        'Take the People First Pledge to get your chief of staff',
      ),
    ).toBeInTheDocument()
    // Office was already on the org and never re-picked — no PATCH fires.
    expect(patchRequests).toHaveLength(0)
  })

  it('create-on-first-answer: a net-new user with no EO is created on the inOffice Continue, then checkpoints + completes via PUT', async () => {
    // No existing EO: `/current` 404s and `/mine` is empty, so `currentEO`
    // starts null. The welcome Continue is navigation-only (no EO yet — the user
    // could still pick "campaigning"); the inOffice Continue is the first real
    // answer and must mint the EO (one POST) so every subsequent step has an id
    // to PUT against. Completion is then a PUT (not a duplicate POST) carrying
    // the selfReported marker + onboardingCompletedAt.
    let postCount = 0
    let postBody: Record<string, unknown> | undefined
    const putBodies: Record<string, unknown>[] = []
    api.mock('GET /v1/elected-office/current', { status: 404, data: {} })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] })
    api.mock('POST /v1/elected-office', (req) => {
      postCount += 1
      postBody = req.body as unknown as Record<string, unknown>
      return { status: 200, data: buildEO({ id: 'eo-new' }) }
    })
    api.mock('PUT /v1/elected-office/:id', (req) => {
      putBodies.push(req.body as unknown as Record<string, unknown>)
      return { status: 200, data: buildEO({ id: 'eo-new' }) }
    })
    api.mock('PATCH /v1/organizations/:slug', { status: 200, data: buildOrg() })

    // The office picker fetches positions through the legacy clientFetch path,
    // which only resolves in this fresh-navigate (no-EO) harness when its
    // react-query entry is pre-seeded; seed the result for the ZIP we type so
    // the picker shows the office synchronously.
    const positionsKey = ['serve-onboarding-positions', '90001']
    testQueryClient.setQueryData(positionsKey, [
      {
        brPositionId: 'br-pos-1',
        position: { id: 'p1', name: 'Mayor', level: 'City', state: 'CA' },
        city: 'Springfield',
      },
    ])

    try {
      const user = userEvent.setup({ skipHover: true })
      renderFlow()

      // Welcome Continue is navigation-only: no EO is created before the user
      // commits to the serve flow.
      await screen.findByText('Meet your virtual chief of staff in 5 minutes')
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await screen.findByText('Are you already in office?')
      expect(postCount).toBe(0)
      // The inOffice Continue is the first real answer — it mints the EO.
      await user.click(
        await screen.findByRole('radio', { name: /I'm an elected official/ }),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await waitFor(() => expect(postCount).toBe(1))
      await user.click(
        await screen.findByRole('radio', {
          name: /Independent \/ Non-major party/,
        }),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await screen.findByText('What office were you elected to?')
      await user.type(
        screen.getByPlaceholderText('Enter 5 digit zip code'),
        '90001',
      )
      await user.click(screen.getByRole('button', { name: 'Search' }))
      await user.click(
        await within(
          await screen.findByRole('radiogroup', { name: 'Available offices' }),
        ).findByRole('radio', { name: /Mayor/ }),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await screen.findByText('When does your term run?')
      await fillTermDates(user)
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await screen.findByText(
        'Take the People First Pledge to get your chief of staff',
      )
      await user.click(screen.getByRole('button', { name: 'Agree & Continue' }))

      // Exactly one create across the whole flow (no duplicate at completion).
      await waitFor(() => expect(putBodies.length).toBeGreaterThan(0))
      expect(postCount).toBe(1)
      // The create-on-first-answer POST is a bare stub (no completion fields).
      expect(postBody).not.toHaveProperty('onboardingCompletedAt')

      // Every post-create Continue wrote a step checkpoint.
      const steps = putBodies.map((b) => b.onboardingStep)
      expect(steps).toContain('party')
      expect(steps).toContain('term-dates')

      // Completion is a PUT carrying the marker + onboardingCompletedAt so a
      // net-new user is never misclassified as a prefill on resume.
      const completion = putBodies.find((b) => 'onboardingCompletedAt' in b)
      expect(completion).toBeDefined()
      expect(completion).toMatchObject({
        selfReported: true,
        onboardingStep: 'pledge',
      })
    } finally {
      testQueryClient.removeQueries({ queryKey: positionsKey })
    }
  })

  it('full restart: routes to a persisted inOffice checkpoint when present', async () => {
    // A record carrying an `inOffice` checkpoint with no other data (e.g. a
    // legacy/edge record) must still route there: pure data-derived resume can
    // only ever say `welcome`, so this proves the persisted checkpoint — not the
    // data — drives routing for a no-data-field step.
    mockLoad(buildEO({ onboardingStep: 'inOffice' }), buildOrg())
    renderFlow()

    expect(
      await screen.findByText('Are you already in office?'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Meet your virtual chief of staff in 5 minutes'),
    ).not.toBeInTheDocument()
  })

  it('advances even when the incremental save fails (best-effort, non-blocking)', async () => {
    mockLoad(buildEO(), buildOrg())
    api.mock('PUT /v1/elected-office/:id', {
      status: 500,
      data: { message: 'boom' },
    })

    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', { name: /I'm an elected official/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', {
        name: /Independent \/ Non-major party/,
      }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // A failed PUT must not strand the user on the party step.
    expect(
      await screen.findByText('What office were you elected to?'),
    ).toBeInTheDocument()
  })
})

const WELCOME_VIEWED = 'Serve Onboarding - Welcome Viewed'
const OFFICE_STATUS_VIEWED = 'Serve Onboarding - Office Status Viewed'
const PARTY_VIEWED = 'Serve Onboarding - Party Designation Viewed'
const OFFICE_VIEWED = 'Serve Onboarding - Office Viewed'
const OFFICE_COMPLETED = 'Serve Onboarding - Office Completed'
const TERM_DATES_VIEWED = 'Serve Onboarding - Term Dates Viewed'
const PLEDGE_COMPLETED = 'Serve Onboarding - Pledge Completed'
const WELCOME_COMPLETED = 'Serve Onboarding - Welcome Completed'
const OFFICE_STATUS_COMPLETED = 'Serve Onboarding - Office Status Completed'
const PARTY_COMPLETED = 'Serve Onboarding - Party Designation Completed'
const TERM_DATES_COMPLETED = 'Serve Onboarding - Term Dates Completed'
const COMPLETED = 'Serve Onboarding - Net New Completed'
// Events removed in the per-screen rework — asserted absent below.
const STEP_VIEWED = 'Serve Onboarding - Step Viewed'
const SWITCHED = 'Serve Onboarding - Switched to Campaign'

// A net-new lead resumed onto the office step (party saved, no office/dates),
// with the office-picker race lookup and the persistence routes mocked. Returns
// the userEvent once the office step is on screen — shared by the office-step
// analytics tests so they can drive the picker without re-stubbing.
const reachOfficeStepNetNew = async () => {
  mockLoad(buildEO({ party: 'independent' }), buildOrg())
  api.mock('PATCH /v1/organizations/:slug', { status: 200, data: buildOrg() })
  api.mock('PUT /v1/elected-office/:id', {
    status: 200,
    data: buildEO({ party: 'independent' }),
  })
  mswServer.use(
    http.get('*/elections/races-by-year', () =>
      HttpResponse.json([
        {
          brPositionId: 'br-pos-1',
          position: { id: 'p1', name: 'Mayor', level: 'City', state: 'CA' },
          city: 'Springfield',
        },
      ]),
    ),
  )
  const user = userEvent.setup({ skipHover: true })
  renderFlow()
  await screen.findByText('What office were you elected to?')
  return user
}

describe('ServeOnboardingFlow analytics instrumentation', () => {
  beforeEach(() => {
    api.reset()
    trackEventMock.mockClear()
  })

  it('fires the Welcome Viewed event once (with branch), deduped across back-and-forth', async () => {
    mockLoad(buildEO(), buildOrg())
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO(),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    // Welcome view fires on view (net-new branch resolved at load).
    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await waitFor(() =>
      expect(eventProps(WELCOME_VIEWED)).toContainEqual(
        expect.objectContaining({ branch: 'net-new' }),
      ),
    )

    // welcome → inOffice → back to welcome → forward to inOffice again.
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('Are you already in office?')
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('Are you already in office?')

    // Welcome is logged exactly once despite the re-visit (Set-ref dedupe).
    expect(eventProps(WELCOME_VIEWED)).toHaveLength(1)
    // The legacy generic "Step Viewed" event is gone.
    expect(eventProps(STEP_VIEWED)).toHaveLength(0)
  })

  it('fires Office Status Viewed on Continue with the selected card title (elected official)', async () => {
    mockLoad(buildEO(), buildOrg())
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO(),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', { name: /I'm an elected official/ }),
    )
    // No event yet — Office Status Viewed fires on Continue, not on selection.
    expect(eventProps(OFFICE_STATUS_VIEWED)).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() =>
      expect(eventProps(OFFICE_STATUS_VIEWED)).toHaveLength(1),
    )
    expect(eventProps(OFFICE_STATUS_VIEWED)[0]).toEqual(
      expect.objectContaining({
        branch: 'net-new',
        selection: "I'm an elected official",
      }),
    )
  })

  it('captures the "still campaigning" hand-off as the Office Status Viewed selection', async () => {
    mockLoad(buildEO(), buildOrg())
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', { name: /I'm still campaigning/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // The hand-off screen renders, and the office-status selection records the
    // drop-off — the standalone "Switched to Campaign" event is gone.
    await screen.findByText("Let's get you set up for your campaign")
    expect(eventProps(OFFICE_STATUS_VIEWED)).toEqual([
      expect.objectContaining({ selection: "I'm still campaigning" }),
    ])
    expect(eventProps(SWITCHED)).toHaveLength(0)
  })

  it('fires Party Designation Viewed on Continue with the selected party title', async () => {
    mockLoad(buildEO(), buildOrg())
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent' }),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', { name: /I'm an elected official/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', {
        name: /Independent \/ Non-major party/,
      }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(eventProps(PARTY_VIEWED)).toHaveLength(1))
    expect(eventProps(PARTY_VIEWED)[0]).toEqual(
      expect.objectContaining({
        branch: 'net-new',
        selection: 'Independent / Non-major party',
      }),
    )
  })

  it('fires Office Viewed on view and Office Completed on Continue with the chosen office title', async () => {
    const user = await reachOfficeStepNetNew()

    // Office Viewed fires once on view; Office Completed only after a pick.
    await waitFor(() =>
      expect(eventProps(OFFICE_VIEWED)).toContainEqual(
        expect.objectContaining({ branch: 'net-new' }),
      ),
    )
    expect(eventProps(OFFICE_COMPLETED)).toHaveLength(0)

    await user.type(
      screen.getByPlaceholderText('Enter 5 digit zip code'),
      '90001',
    )
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await user.click(
      await within(
        await screen.findByRole('radiogroup', { name: 'Available offices' }),
      ).findByRole('radio', { name: /Mayor/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await screen.findByText('When does your term run?')
    expect(eventProps(OFFICE_COMPLETED)).toEqual([
      expect.objectContaining({
        branch: 'net-new',
        selection: 'Mayor',
        officesFound: 1,
        officeLevel: 'city',
        usedFilter: false,
      }),
    ])
    // Term Dates Viewed then fires on view of the next screen.
    expect(eventProps(TERM_DATES_VIEWED)).toHaveLength(1)
  })

  it('completes welcome, office status and party with what was picked', async () => {
    mockLoad(buildEO(), buildOrg())
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'nonpartisan' }),
    })
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', { name: /I'm an elected official/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(await screen.findByRole('radio', { name: /^Nonpartisan/ }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(eventProps(PARTY_COMPLETED)).toHaveLength(1))
    expect(eventProps(WELCOME_COMPLETED)).toEqual([
      expect.objectContaining({ branch: 'net_new' }),
    ])
    expect(eventProps(OFFICE_STATUS_COMPLETED)).toEqual([
      expect.objectContaining({ officeStatus: 'elected' }),
    ])
    expect(eventProps(PARTY_COMPLETED)).toEqual([
      expect.objectContaining({ party: 'nonpartisan' }),
    ])
  })

  it('completes office status for someone still campaigning', async () => {
    mockLoad(buildEO(), buildOrg())
    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText('Meet your virtual chief of staff in 5 minutes')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('radio', { name: /I'm still campaigning/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await screen.findByText("Let's get you set up for your campaign")
    expect(eventProps(OFFICE_STATUS_COMPLETED)).toEqual([
      expect.objectContaining({ officeStatus: 'campaigning' }),
    ])
  })

  it('completes the term with its length in years', async () => {
    const user = await reachOfficeStepNetNew()
    await user.type(
      screen.getByPlaceholderText('Enter 5 digit zip code'),
      '90001',
    )
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await user.click(
      await within(
        await screen.findByRole('radiogroup', { name: 'Available offices' }),
      ).findByRole('radio', { name: /Mayor/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('When does your term run?')
    await fillTermDates(user)
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() =>
      expect(eventProps(TERM_DATES_COMPLETED)).toEqual([
        expect.objectContaining({ termYears: 4 }),
      ]),
    )
  })

  it('fires Pledge Completed and the Net New Completed metric (without a branch prop) at completion', async () => {
    mockLoad(
      buildEO({
        party: 'independent',
        termStartDate: '2026-01-01',
        termEndDate: '2030-01-01',
        selfReported: true,
        onboardingStep: 'pledge',
      }),
      buildOrg({
        positionName: 'Mayor',
        position: { id: 'p1', brPositionId: 'br-1', state: 'CA' },
      }),
    )
    api.mock('PATCH /v1/organizations/:slug', { status: 200, data: buildOrg() })
    api.mock('PUT /v1/elected-office/:id', {
      status: 200,
      data: buildEO({ party: 'independent', selfReported: true }),
    })

    const user = userEvent.setup({ skipHover: true })
    renderFlow()

    await screen.findByText(
      'Take the People First Pledge to get your chief of staff',
    )
    await user.click(screen.getByRole('button', { name: 'Agree & Continue' }))

    await waitFor(() => expect(eventProps(COMPLETED).length).toBeGreaterThan(0))
    // Pledge Completed carries the branch for funnel slicing.
    expect(eventProps(PLEDGE_COMPLETED)).toEqual([
      expect.objectContaining({ branch: 'net-new', electedOfficeId: EO_ID }),
    ])
    // The established Net New Completed metric fires WITHOUT a branch prop (the
    // per-screen rework reverted that addition).
    expect(eventProps(COMPLETED)).toEqual([{ electedOfficeId: EO_ID }])
  })
})
