import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { addDays, format, isWeekend, startOfDay } from 'date-fns'
import { MANAGED_PANEL_FIRST_SEND_MAX_DAYS } from '@goodparty_org/contracts'
import type {
  CivicPanelSummary,
  ManagedCivicPanel,
  ManagedCivicPanelPlan,
  OnboardingFocus,
  FocusOption,
  ResidentVoicesResponse,
} from '@goodparty_org/contracts'
import type {
  ElectedOffice,
  ElectedOfficeInput,
  MeetingsListItemDto,
  Organization,
} from 'gpApi/api-endpoints'
import { SnackbarProvider } from '@shared/utils/Snackbar'
import {
  composeManagedInvite,
  managedInviteDraft,
} from 'app/dashboard/outreach/v2/sms/smsCompose.util'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { router } from 'helpers/test-utils/router-mocking'
import { isElectionResultDismissed } from 'app/dashboard/election-result/dismissal'
import { longDay, monthDayTogether } from './firstMeeting'
import {
  anotherDayStart,
  canSendOn,
  earliestSend,
  stepWeekday,
} from './panelDays'
import { FOCUS_VERDICTS } from './warmWelcomeConfig'
import { hideWelcomeBackdrop, showWelcomeBackdrop } from './welcomeBackdrop'

vi.mock('helpers/analyticsHelper', async (importActual) => {
  const actual = await importActual<typeof import('helpers/analyticsHelper')>()
  return { ...actual, trackEvent: vi.fn() }
})

vi.mock('@shared/experiments/serveCitizenPanelsFlag', () => ({
  SERVE_CITIZEN_PANELS_FLAG_KEY: 'serve-citizen-panels',
  useServeCitizenPanelsFlag: () => ({ ready: true, enabled: false }),
}))

const welcomeFlag = vi.hoisted(() => ({ ready: true, enabled: true }))
vi.mock('@shared/experiments/serveWarmWelcomeFlag', () => ({
  SERVE_WARM_WELCOME_FLAG_KEY: 'serve-warm-welcome',
  useServeWarmWelcomeFlag: () => welcomeFlag,
}))

// The canvas and its physics are covered in confetti.test.ts. Here the flow
// only has to ask for the right thing at the right moment.
const confetti = vi.hoisted(() => ({
  pour: vi.fn(),
  burst: vi.fn(),
  addSurface: vi.fn(),
  makeRoom: vi.fn(),
  clear: vi.fn(),
  destroy: vi.fn(),
}))
vi.mock('./confetti', () => ({ createConfetti: () => confetti }))

// The Priorities step waits up to 20 seconds for its cards to be rated and
// asks again every 2. The same rules run here on a shorter clock. The limit
// is long by default, so a slow machine cannot run it out under a test that
// is about waiting, and short only in the tests about the limit itself.
const focusClock = vi.hoisted(() => ({ limitMs: 60_000, pollLimitMs: 120_000 }))
vi.mock('./focusTiming', () => ({
  get FOCUS_WAIT_LIMIT_MS() {
    return focusClock.limitMs
  },
  FOCUS_POLL_MS: 50,
  get FOCUS_POLL_LIMIT_MS() {
    return focusClock.pollLimitMs
  },
}))

const impersonation = vi.hoisted(() => ({ active: false }))
vi.mock('@shared/hooks/useIsImpersonating', () => ({
  useIsImpersonating: () => impersonation.active,
}))

const signedIn = vi.hoisted(() => ({ firstName: 'Anna' }))
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [
    { id: 1, firstName: signedIn.firstName, lastName: 'Whitlock' },
    () => undefined,
    false,
  ],
}))

// jsdom lays nothing out, so the You won headline's measurements are stood
// in for here: the first name runs it to a fourth line, the second has
// nowhere to break and runs off the side.
const NAME_TOO_MANY_LINES = 'Bartholomew-Maximilian'
const NAME_TOO_WIDE = 'Maximilianalexanderjohn'
vi.mock('./lineCount', () => ({
  lineCount: (element: Element) =>
    (element.textContent ?? '').includes('Bartholomew-Maximilian') ? 4 : 2,
  overflowsSideways: (element: Element) =>
    (element.textContent ?? '').includes('Maximilianalexanderjohn'),
}))

import { trackEvent } from 'helpers/analyticsHelper'
import ServeOnboardingFlow from '../ServeOnboardingFlow'

const trackEventMock = vi.mocked(trackEvent)

const eventProps = (name: string): Record<string, unknown>[] =>
  trackEventMock.mock.calls
    .filter(([eventName]) => eventName === name)
    .map(([, props]) => (props ?? {}) as Record<string, unknown>)

const EO_ID = 'eo-uuid-1'
const TODAY = startOfDay(new Date())
const FIRST_MEETING = addDays(TODAY, 12)
const iso = (day: Date): string => format(day, 'yyyy-MM-dd')
// As the flow counts it: gp-api's limit less a day.
const PANEL_MAX_DAYS_OUT = MANAGED_PANEL_FIRST_SEND_MAX_DAYS - 1

// A winner's office as gp-api leaves it: the campaign linked, the stepper's
// own checkpoint, no term dates and nothing finished.
const buildOffice = (
  overrides: Partial<ElectedOffice> = {},
): ElectedOffice => ({
  id: EO_ID,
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
  campaignId: 7,
  votesReceived: 6812,
  briefingTextReminderAt: null,
  ...overrides,
})

const ORG = {
  slug: `eo-${EO_ID}`,
  positionName: 'Northampton City Council',
  position: { brPositionId: 'position-1' },
  district: { l2Name: 'NORTHAMPTON CITY' },
  electedOfficeId: EO_ID,
  campaignId: null,
  status: 'active',
} as Organization

const meetingRow = (
  day: Date,
  overrides: Partial<MeetingsListItemDto> = {},
): MeetingsListItemDto => ({
  meetingDate: iso(day),
  meetingTime: '19:00',
  meetingTimezone: 'America/New_York',
  durationMinutes: 120,
  meetingName: 'City Council',
  location: 'City Hall, 210 Main Street',
  hasBriefing: false,
  ...overrides,
})

const VOICES: ResidentVoicesResponse = {
  voices: [
    {
      id: 'v1',
      quote: 'The crossing by the school needs a guard.',
      lat: 42.3251,
      lon: -72.6412,
      synthetic: false,
    },
    {
      id: 'v2',
      quote: 'Our street floods every time it rains hard.',
      lat: 42.3176,
      lon: -72.6311,
      synthetic: true,
    },
    {
      id: 'v3',
      quote: 'The bus stops running before the late shift ends.',
      lat: 42.3302,
      lon: -72.6255,
      synthetic: true,
    },
  ],
  syntheticCount: 2,
}

const card = (overrides: Partial<FocusOption> = {}): FocusOption => ({
  key: 'c1',
  kind: 'community',
  title: 'The flyering rule downtown',
  description: '',
  residentInterest: 'high',
  firstWin: 'weeks',
  recapLine: 'the flyering rule',
  ...overrides,
})

const CARDS: FocusOption[] = [
  card(),
  card({
    key: 'c2',
    title: 'The downtown street redesign',
    firstWin: 'year_or_more',
    recapLine: 'the downtown street redesign',
  }),
  card({
    key: 'c3',
    title: 'A crossing guard at the school',
    residentInterest: 'low',
    firstWin: 'months',
    recapLine: 'a crossing guard at the school',
  }),
]

interface Calls {
  saves: ElectedOfficeInput[]
  panel: {
    inviteMessage: string
    consentVersion: string
    firstSendDate?: string
  }[]
  plan: {
    inviteMessage: string
    consentVersion: string
    firstSendDate: string
  }[]
  focus: { shownKeys: string[]; ratedKeys: string[]; focusKey: string }[]
  stated: { meetingDate: string; meetingTime: string }[]
  cleared: number
  focusNow: OnboardingFocus
}

const mockLoad = ({
  office = buildOffice(),
  meetings = [meetingRow(FIRST_MEETING), meetingRow(addDays(TODAY, 40))],
  population = 29571 as number | null,
  voices = VOICES,
  goal = 240 as number | null,
  built = null as { firstSendDate: string } | null,
  planned = null as ManagedCivicPanelPlan | null,
  focus = { kind: 'community', options: CARDS } as Pick<
    OnboardingFocus,
    'kind' | 'options'
  >,
}: {
  office?: ElectedOffice
  meetings?: MeetingsListItemDto[]
  population?: number | null
  voices?: ResidentVoicesResponse
  // Null stands for an office that cannot have a Civic Panel.
  goal?: number | null
  built?: { firstSendDate: string } | null
  planned?: ManagedCivicPanelPlan | null
  focus?: Pick<OnboardingFocus, 'kind' | 'options'>
} = {}): Calls => {
  const calls: Calls = {
    saves: [],
    panel: [],
    plan: [],
    focus: [],
    stated: [],
    cleared: 0,
    focusNow: {
      kind: 'community',
      options: [],
      searchPending: false,
      saved: null,
    },
  }
  api.mock('GET /v1/elected-office/current', { status: 200, data: office })
  api.mock('GET /v1/elected-office/mine', {
    status: 200,
    data: [
      {
        ...office,
        hasWinIssues: false,
        campaignWasEverPro: true,
        prepared: false,
      },
    ],
  })
  api.mock('GET /v1/organizations/:slug', { status: 200, data: ORG })
  api.mock('GET /v1/meetings', {
    status: 200,
    data: { scheduleKnown: meetings.length > 0, meetings },
  })
  api.mock('GET /v1/onboarding/contacts/stats', {
    status: 200,
    data: {
      districtId: 'district-1',
      totalConstituents: 21000,
      totalConstituentsWithCellPhone: 15000,
      districtPopulation: population,
      buckets: {
        age: [],
        homeowner: [],
        education: [],
        presenceOfChildren: [],
        estimatedIncomeRange: [],
      },
    },
  })
  api.mock('PUT /v1/elected-office/:id', ({ body }) => {
    calls.saves.push(body)
    return { status: 200, data: { ...office, ...body } as ElectedOffice }
  })
  api.mock('GET /v1/resident-voices', { status: 200, data: voices })
  const panel = built
    ? ({
        status: 'building',
        progress: { firstSendDate: built.firstSendDate },
      } as ManagedCivicPanel)
    : null
  if (goal === null) {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 404,
      data: { message: 'Not Found' },
    })
    api.mock('GET /v1/contacts/civic-panel/managed', {
      status: 404,
      data: { message: 'Not Found' },
    })
  } else {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: { progress: { goal } } as CivicPanelSummary,
    })
    api.mock('GET /v1/contacts/civic-panel/managed', {
      status: 200,
      data: { panel },
    })
  }
  api.mock('GET /v1/contacts/civic-panel/managed/plan', {
    status: goal === null ? 404 : 200,
    data: { plan: planned },
  })
  api.mock('PUT /v1/contacts/civic-panel/managed/plan', ({ body }) => {
    calls.plan.push(body)
    return {
      status: 200,
      data: {
        plan: { ...body, createdAt: new Date('2026-11-30T00:00:00.000Z') },
      },
    }
  })
  api.mock('POST /v1/contacts/civic-panel/managed', ({ body }) => {
    calls.panel.push(body)
    return { status: 200, data: { panel: null } }
  })
  api.mock('POST /v1/community-issues/onboarding', {
    status: 200,
    data: { queued: true },
  })
  // `calls.focusNow` is what gp-api answers with; a test changes it to
  // stand for the search finishing while the welcome is open.
  calls.focusNow = { ...focus, searchPending: false, saved: null }
  api.mock('GET /v1/priorities/onboarding/focus', () => ({
    status: 200,
    data: calls.focusNow,
  }))
  api.mock('PUT /v1/priorities/onboarding/focus', ({ body }) => {
    calls.focus.push(body)
    const picked = focus.options.find((each) => each.key === body.focusKey)
    return {
      status: 200,
      data: {
        priorityId: 'priority-1',
        title: picked?.title ?? '',
        recapLine: picked?.recapLine ?? '',
      },
    }
  })
  api.mock('PUT /v1/meetings/first-meeting', ({ body }) => {
    calls.stated.push(body)
    return { status: 200, data: body }
  })
  api.mock('DELETE /v1/meetings/first-meeting', () => {
    calls.cleared += 1
    return { status: 200, data: undefined }
  })
  return calls
}

const renderFlow = () =>
  render(
    <SnackbarProvider>
      <ServeOnboardingFlow />
    </SnackbarProvider>,
  )

const heading = (name: string | RegExp) =>
  screen.findByRole('heading', { level: 1, name }, { timeout: 4000 })

const press = async (
  user: ReturnType<typeof userEvent.setup>,
  name: string,
): Promise<void> => {
  await user.click(
    await screen.findByRole('button', { name }, { timeout: 4000 }),
  )
}

const crumbs = (): string[] =>
  within(screen.getByRole('navigation', { name: 'Steps' }))
    .getAllByRole('button')
    .map((crumb) => crumb.textContent ?? '')

const paragraph = (text: string) =>
  screen.getByText(
    (_, node) => node?.tagName === 'P' && node.textContent === text,
  )

// The handoffs between screens are timed motion. With reduced motion every
// end state shows at once, so a test can walk the whole flow quickly.
const reduceMotion = (): void => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia
}

const realMatchMedia = window.matchMedia

beforeEach(() => {
  focusClock.limitMs = 60_000
  focusClock.pollLimitMs = 120_000
  welcomeFlag.ready = true
  welcomeFlag.enabled = true
  signedIn.firstName = 'Anna'
  trackEventMock.mockClear()
  Object.values(confetti).forEach((mock) => mock.mockClear())
  testQueryClient.clear()
  window.sessionStorage.clear()
  impersonation.active = false
})

afterEach(() => {
  window.matchMedia = realMatchMedia
})

const swornDay = (): Date => {
  let day = FIRST_MEETING
  while (isWeekend(day)) day = addDays(day, 1)
  return day
}

describe('the warm welcome', () => {
  it('walks a winner through all six steps to Done', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const calls = mockLoad()
    renderFlow()

    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
    expect(crumbs()).toEqual([
      'You won',
      'First meeting',
      'Meeting Briefing',
      'Priorities',
      'Residents',
      'Recap',
    ])
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled()
    expect(
      paragraph(
        'All of Northampton is counting on you now, not just the people who voted. Let’s get you ready for that.',
      ),
    ).toBeInTheDocument()

    await press(user, 'Let’s get ready')
    expect(
      await heading(
        `It looks like your first City Council meeting is ${longDay(FIRST_MEETING)} at 7:00 pm.`,
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('City Hall')).toBeInTheDocument()
    expect(screen.getByText('210 Main Street')).toBeInTheDocument()
    expect(paragraph('Does that sound right?')).toBeInTheDocument()

    await press(user, 'Yes, that’s it')
    expect(
      await heading(`${longDay(FIRST_MEETING)} it is.`),
    ).toBeInTheDocument()
    const google = screen.getByRole('link', { name: 'Google' })
    expect(google).toHaveAttribute(
      'href',
      expect.stringContaining('https://calendar.google.com/calendar/render'),
    )
    expect(screen.getByRole('link', { name: '.ics file' })).toHaveAttribute(
      'download',
      'City Council meeting.ics',
    )
    google.addEventListener('click', (event) => event.preventDefault())
    await user.click(google)
    expect(
      await screen.findByText('Opened in Google Calendar.'),
    ).toBeInTheDocument()

    await press(user, 'Let’s keep going')
    expect(
      await heading(
        'Your first Meeting Briefing should be ready around 2 days before your meeting.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('img', {
        name: 'Documents dropping into a folder called Anna Whitlock’s Meeting Briefing',
      }),
    ).toBeInTheDocument()
    expect(
      paragraph(
        'Your Meeting Briefing will cover everything on the agenda, including constituent research and open questions.',
      ),
    ).toBeInTheDocument()
    expect(
      paragraph('Want a reminder via text when it’s ready?'),
    ).toBeInTheDocument()

    await press(user, 'Remind me')
    expect(
      await screen.findByRole('button', { name: 'You got it' }),
    ).toBeDisabled()
    // Priorities opens straight on its headline: the tease is Residents'.
    expect(
      await heading('Let’s get another win under your belt.'),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(calls.saves).toContainEqual({ briefingTextReminder: true }),
    )
    expect(
      screen.getByText(
        'These issues are important to your community, pick one to start.',
      ),
    ).toBeInTheDocument()
    const cards = screen.getAllByRole('radio')
    expect(cards).toHaveLength(3)
    expect(cards[0]).toHaveTextContent('The flyering rule downtown')
    expect(cards[0]).toHaveTextContent('Resident interestHigh')
    expect(cards[0]).toHaveTextContent('Time to first winWeeks')
    expect(cards[1]).toHaveTextContent('Time to first winA year or more')
    expect(cards[2]).toHaveTextContent('Resident interestLow')
    // Each value carries a meter: bars for interest, dots for the wait. They
    // are decoration, so the word is still what gets read out.
    const filled = (card: HTMLElement, meter: string): number =>
      card.querySelectorAll(`.${meter} i.f`).length
    expect(
      cards.map((card) => [filled(card, 'm-interest'), filled(card, 'm-time')]),
    ).toEqual([
      [3, 1],
      [3, 3],
      [1, 2],
    ])
    for (const meter of cards[0]!.querySelectorAll('.m-interest, .m-time')) {
      expect(meter).toHaveAttribute('aria-hidden', 'true')
      expect(meter.querySelectorAll('i')).toHaveLength(3)
    }
    expect(
      screen.queryByRole('button', { name: 'Start with this' }),
    ).not.toBeInTheDocument()

    await user.click(cards[0]!)
    expect(await screen.findByText('Great choice.')).toBeInTheDocument()
    // The box holds every verdict, unseen, so it is as tall as the longest
    // and a different pick does not move the page.
    const sizers = [...document.querySelectorAll('.verdict .vsize')]
    expect(sizers).toHaveLength(FOCUS_VERDICTS.length)
    expect(sizers.map((sizer) => sizer.getAttribute('data-text'))).toEqual(
      FOCUS_VERDICTS.map((verdict) => verdict.text),
    )
    for (const sizer of sizers) {
      expect(sizer).toHaveAttribute('aria-hidden', 'true')
      expect(sizer).toBeEmptyDOMElement()
    }
    await press(user, 'Start with this')
    expect(
      await heading('Here’s what people in Northampton are saying.'),
    ).toBeInTheDocument()
    expect(calls.focus).toEqual([
      {
        shownKeys: ['c1', 'c2', 'c3'],
        ratedKeys: ['c1', 'c2', 'c3'],
        focusKey: 'c1',
      },
    ])
    // The note speaks for the comment on screen. It keeps its line while
    // it is faded out, so it is in the page from the start.
    const note = screen.getByText(
      '*Comment synthesized from real data in similar locations',
    ).parentElement!
    const card = document.querySelector('.ww .map .msg')!
    expect(note).toHaveClass('mapnote', 'off')
    expect(
      await screen.findByText('The crossing by the school needs a guard.'),
    ).toBeInTheDocument()
    // A real comment is up: no note.
    await waitFor(() => expect(card).toHaveClass('up'))
    expect(note).toHaveClass('off')

    // It comes in with a synthesized comment's card, not before it.
    await user.click(screen.getByRole('button', { name: 'Next message' }))
    expect(card).not.toHaveClass('up')
    expect(note).toHaveClass('off')
    await waitFor(() => expect(card).toHaveClass('up'))
    expect(card).toHaveTextContent(
      'Our street floods every time it rains hard.',
    )
    expect(note).not.toHaveClass('off')

    // From one synthesized comment to the next it never goes away.
    const noteClasses: string[] = []
    const watcher = new MutationObserver(() => noteClasses.push(note.className))
    watcher.observe(note, { attributes: true, attributeFilter: ['class'] })
    await user.click(screen.getByRole('button', { name: 'Next message' }))
    expect(card).not.toHaveClass('up')
    expect(note).not.toHaveClass('off')
    await waitFor(() => expect(card).toHaveClass('up'))
    expect(card).toHaveTextContent(
      'The bus stops running before the late shift ends.',
    )
    watcher.disconnect()
    expect(noteClasses.filter((each) => each.includes('off'))).toEqual([])

    // Back around to the real one: it goes as the card drops.
    await user.click(screen.getByRole('button', { name: 'Next message' }))
    expect(card).not.toHaveClass('up')
    expect(note).toHaveClass('off')
    await waitFor(() => expect(card).toHaveClass('up'))
    expect(card).toHaveTextContent('The crossing by the school needs a guard.')
    expect(note).toHaveClass('off')

    await press(user, 'Next')
    expect(
      await heading('Most officials only hear from the loudest voices.'),
    ).toBeInTheDocument()
    expect(
      paragraph(
        'Let’s change that. In about two weeks we can have 100 Northampton residents from every part of town ready to answer your questions. Your first one could be about the flyering rule. Want to set that up?',
      ),
    ).toBeInTheDocument()

    expect(
      await screen.findByRole('button', { name: 'Skip for now' }),
    ).toHaveClass('btn', 'ol')
    await press(user, 'Yes')
    expect(await heading('Here’s the text we’ll send.')).toBeInTheDocument()
    const editable = screen.getByRole('textbox', {
      name: 'The part of the invitation you can change',
    })
    expect(editable).toHaveTextContent(
      'this is Anna Whitlock, your Northampton City Council Member-elect.',
    )
    expect(
      screen.getByText(/Reply JOIN to share your perspectives\./),
    ).toBeInTheDocument()

    await press(user, 'Pick a day')
    expect(
      await heading('When should the first invites go out?'),
    ).toBeInTheDocument()
    expect(
      paragraph('Texts go out at 11 am Northampton time.'),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Set it up' }),
    ).not.toBeInTheDocument()
    // The footer's Back is the way back to the text.
    expect(
      screen.queryByRole('button', { name: 'Back to the text' }),
    ).not.toBeInTheDocument()
    await press(user, 'Back')
    expect(await heading('Here’s the text we’ll send.')).toBeInTheDocument()
    await press(user, 'Pick a day')
    expect(
      await heading('When should the first invites go out?'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /After I’m sworn in/ }))
    await press(user, 'Set it up')
    expect(
      await heading(`All set. We’ll start texting on ${longDay(swornDay())}.`),
    ).toBeInTheDocument()
    expect(calls.panel).toHaveLength(1)
    expect(calls.panel[0]?.firstSendDate).toBe(iso(swornDay()))
    expect(calls.panel[0]?.consentVersion).toBe(
      'warm-welcome-set-it-up-2026-11-25',
    )
    // Sent once they hold the office, so the invite no longer says "-elect".
    // It is the Civic Panel page's own invite, composed the way that page
    // composes it, with the first name as the merge field.
    expect(calls.panel[0]?.inviteMessage).toBe(
      composeManagedInvite(
        managedInviteDraft({
          name: 'Anna Whitlock',
          office: 'Northampton City Council Member',
          place: 'Northampton',
        }),
      ),
    )
    expect(calls.panel[0]?.inviteMessage).toMatch(
      /^Hi \{\{first_name\}\}, this is Anna Whitlock, your Northampton City Council Member\. I want to hear from people across Northampton,/,
    )
    expect(calls.panel[0]?.inviteMessage).toMatch(
      /Replies only come to me\.\n\nReply JOIN to share your perspectives\.\nReply STOP to opt out\.$/,
    )

    await press(user, 'Let’s keep going')
    expect(await heading('You’re all set, Anna.')).toBeInTheDocument()

    const recap = screen.getByRole('region', { name: 'Recap' })
    expect(
      within(recap).getByText(
        (_, node) =>
          node?.tagName === 'P' &&
          node.textContent ===
            `Your Meeting Briefing for ${monthDayTogether(FIRST_MEETING)} should be readyaround 2 days before.`,
      ),
    ).toBeInTheDocument()
    expect(
      within(recap).getByText(
        (_, node) =>
          node?.tagName === 'P' &&
          node.textContent ===
            'We’ll help you make progress onthe flyering rule.',
      ),
    ).toBeInTheDocument()
    expect(
      within(recap).getByText(`Invites go out ${longDay(swornDay())}.`, {
        exact: false,
      }),
    ).toBeInTheDocument()

    await press(user, 'Done')
    await waitFor(() =>
      expect(calls.saves.at(-1)).toMatchObject({
        party: 'independent',
        onboardingStep: 'warm-recap',
      }),
    )
    // The welcome never sets a term, not even from the meeting they
    // confirmed: the dashboard asks them to confirm it.
    expect(calls.saves.at(-1)).not.toHaveProperty('termStartDate')
    expect(calls.saves.at(-1)).not.toHaveProperty('termEndDate')
    expect(calls.saves.at(-1)?.onboardingCompletedAt).toEqual(
      expect.any(String),
    )
    expect(calls.saves.at(-1)).not.toHaveProperty('pledgedAt')
    expect(
      calls.saves.map((save) => save.onboardingStep).filter(Boolean),
    ).toEqual([
      'warm-meeting',
      'warm-briefing',
      'warm-priorities',
      'warm-residents',
      'warm-recap',
      'warm-recap',
    ])

    expect(eventProps('Serve Onboarding - First Meeting Completed')).toEqual([
      {
        electedOfficeId: EO_ID,
        meetingAnswer: 'confirmed',
        calendar: 'google',
      },
    ])
    expect(eventProps('Serve Onboarding - Meeting Briefing Completed')).toEqual(
      [{ electedOfficeId: EO_ID, textReminder: true }],
    )
    expect(eventProps('Serve Onboarding - Residents Completed')).toEqual([
      {
        electedOfficeId: EO_ID,
        civicPanel: 'set_up',
        sawComments: true,
        editedInvite: false,
        firstSendChoice: 'sworn',
      },
    ])
    expect(eventProps('Serve Onboarding - First Focus Completed')).toEqual([
      {
        electedOfficeId: EO_ID,
        shown: 3,
        kind: 'community',
        focusKind: 'community',
        residentInterest: 'high',
        firstWin: 'weeks',
      },
    ])
    await waitFor(() =>
      expect(eventProps('Serve Onboarding - Net New Completed')).toEqual([
        { electedOfficeId: EO_ID, flow: 'warm_welcome' },
      ]),
    )
    for (const step of [
      'You Won',
      'First Meeting',
      'Meeting Briefing',
      'First Focus',
      'Residents',
      'Recap',
    ]) {
      expect(
        eventProps(`Serve Onboarding - ${step} Viewed`).length,
      ).toBeGreaterThan(0)
    }
  }, 30_000)

  it('counts the people who voted for them first, with confetti', async () => {
    mockLoad()
    renderFlow()

    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
    expect(screen.getByText('People who voted for you')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '6,812' })).toBeInTheDocument()
    await waitFor(() => expect(confetti.pour).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    })
    expect(eventProps('Serve Onboarding - You Won Viewed')).toEqual([
      { electedOfficeId: EO_ID },
    ])
  })

  it.each([
    ['run past three lines', NAME_TOO_MANY_LINES],
    ['run off the side of the screen', NAME_TOO_WIDE],
  ])(
    'leaves a first name out of the headline when it would %s',
    async (_, firstName) => {
      signedIn.firstName = firstName
      mockLoad()
      renderFlow()

      expect(await heading('Well done. You won!')).toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { level: 1, name: /Maximilian/ }),
      ).not.toBeInTheDocument()
    },
  )

  it('shows the one number for a winner with no vote count', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({ office: buildOffice({ votesReceived: null }) })
    renderFlow()

    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
    expect(screen.getByText('People you now serve')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '29,571' }).style.fontSize).toBe('')
    expect(
      screen.queryByText('People who voted for you'),
    ).not.toBeInTheDocument()

    await press(user, 'Let’s get ready')
    await waitFor(() =>
      expect(eventProps('Serve Onboarding - You Won Completed')).toEqual([
        { electedOfficeId: EO_ID, hasPopulation: true, hasVotes: false },
      ]),
    )
  })

  it('shrinks a number too wide for its card to 78% of the room inside it', async () => {
    reduceMotion()
    const sheet = document.createElement('style')
    sheet.textContent =
      '.pcard{padding-left:20px;padding-right:20px}.bignum{font-size:100px}'
    document.head.appendChild(sheet)
    const cardWidth = vi
      .spyOn(Element.prototype, 'clientWidth', 'get')
      .mockReturnValue(520)
    const numberWidth = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockReturnValue(600)
    mockLoad({
      office: buildOffice({ votesReceived: null }),
      population: 2_345_678,
    })
    renderFlow()

    // 480 of room inside the card, 78% of it for a number 600 wide at 100px.
    try {
      const number = await screen.findByRole(
        'img',
        { name: '2,345,678' },
        { timeout: 4000 },
      )
      await waitFor(() => expect(number.style.fontSize).toBe('62px'))
    } finally {
      cardWidth.mockRestore()
      numberWidth.mockRestore()
      sheet.remove()
    }
  })

  it('leaves the card out when there is no number at all', async () => {
    reduceMotion()
    mockLoad({
      office: buildOffice({ votesReceived: null }),
      population: null,
    })
    renderFlow()

    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
    expect(screen.queryByText('People you now serve')).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Let’s get ready' }),
    ).toBeInTheDocument()
  })

  it('saves a date the official corrects, so the briefing follows it', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-meeting' }),
    })
    renderFlow()

    await press(user, 'That’s not right')
    expect(await heading('No problem. When is it?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Time' }))
    await user.click(
      within(screen.getByRole('group', { name: 'Times' })).getByRole('button', {
        name: '6:30 pm',
      }),
    )
    await press(user, 'Use this date')
    expect(
      await heading(`${longDay(FIRST_MEETING)} it is.`),
    ).toBeInTheDocument()
    expect(calls.stated).toEqual([
      { meetingDate: iso(FIRST_MEETING), meetingTime: '18:30' },
    ])
    expect(
      screen.getByText(`${longDay(FIRST_MEETING)}, 6:30 to 8:30 pm`),
    ).toBeInTheDocument()

    await press(user, 'Let’s keep going')
    expect(
      await heading(/Your first Meeting Briefing should be ready/),
    ).toBeInTheDocument()
    expect(eventProps('Serve Onboarding - First Meeting Completed')).toEqual([
      {
        electedOfficeId: EO_ID,
        meetingAnswer: 'corrected',
        calendar: null,
      },
    ])
  })

  it('keeps a date they corrected on an earlier visit when they confirm it', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-meeting' }),
      meetings: [
        meetingRow(FIRST_MEETING, { meetingTime: '18:30', source: 'official' }),
        meetingRow(addDays(TODAY, 40)),
      ],
    })
    renderFlow()

    await press(user, 'Yes, that’s it')
    expect(
      await heading(`${longDay(FIRST_MEETING)} it is.`),
    ).toBeInTheDocument()
    expect(calls.cleared).toBe(0)
    expect(calls.stated).toEqual([])
  })

  it('clears a date they corrected earlier once they no longer know it', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-meeting' }),
      meetings: [
        meetingRow(FIRST_MEETING, { meetingTime: '18:30', source: 'official' }),
      ],
    })
    renderFlow()

    await press(user, 'That’s not right')
    expect(
      await screen.findByRole('button', { name: 'I don’t know yet' }),
    ).toHaveClass('btn', 'ol')
    await press(user, 'I don’t know yet')
    expect(
      await heading('That’s okay. We’ll find it and let you know.'),
    ).toBeInTheDocument()
    expect(calls.cleared).toBe(1)
  })

  it('stays on the date when a correction cannot be saved', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({ office: buildOffice({ onboardingStep: 'warm-meeting' }) })
    api.mock('PUT /v1/meetings/first-meeting', {
      status: 500,
      data: { message: 'boom' },
    })
    renderFlow()

    await press(user, 'That’s not right')
    await user.click(await screen.findByRole('button', { name: 'Time' }))
    await user.click(
      within(screen.getByRole('group', { name: 'Times' })).getByRole('button', {
        name: '6:30 pm',
      }),
    )
    await press(user, 'Use this date')
    expect(
      await screen.findByText('We couldn’t save that date. Please try again.'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'No problem. When is it?',
      }),
    ).toBeInTheDocument()
  })

  it('skips the briefing when they do not know the date yet', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-meeting' }),
    })
    renderFlow()

    await press(user, 'That’s not right')
    await press(user, 'I don’t know yet')
    expect(
      await heading('That’s okay. We’ll find it and let you know.'),
    ).toBeInTheDocument()
    expect(
      paragraph('The city posts its meeting calendar. We check it every day.'),
    ).toBeInTheDocument()
    expect(crumbs()).not.toContain('Meeting Briefing')

    await press(user, 'Keep going')
    expect(
      await heading('Let’s get another win under your belt.'),
    ).toBeInTheDocument()
    expect(calls.stated).toEqual([])
  })

  it('opens Residents on the ask when the district has no comments', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      voices: { voices: [], syntheticCount: 0 },
    })
    renderFlow()

    expect(
      await heading('Most officials only hear from the loudest voices.'),
    ).toBeInTheDocument()
    await press(user, 'Skip for now')
    expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
    expect(eventProps('Serve Onboarding - Residents Completed')).toEqual([
      {
        electedOfficeId: EO_ID,
        civicPanel: 'skipped',
        sawComments: false,
        editedInvite: false,
        firstSendChoice: null,
      },
    ])
  })

  it('shows the comments and moves on when no Civic Panel can be offered', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      goal: null,
    })
    renderFlow()

    expect(
      await heading('Here’s what people in Northampton are saying.'),
    ).toBeInTheDocument()
    await press(user, 'Next')
    expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
  })

  it('leaves Residents out with no comments and no Civic Panel', async () => {
    reduceMotion()
    mockLoad({ voices: { voices: [], syntheticCount: 0 }, goal: null })
    renderFlow()

    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
    expect(crumbs()).toEqual([
      'You won',
      'First meeting',
      'Meeting Briefing',
      'Priorities',
      'Recap',
    ])
  })

  it('does not ask again once a Civic Panel is being built', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const firstSend = addDays(TODAY, 20)
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      built: { firstSendDate: iso(firstSend) },
    })
    renderFlow()

    await press(user, 'Next')
    expect(
      await heading(`All set. We’ll start texting on ${longDay(firstSend)}.`),
    ).toBeInTheDocument()
    expect(calls.panel).toEqual([])
  })

  it('lets them change the invite and start tomorrow as the official-elect', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      voices: { voices: [], syntheticCount: 0 },
    })
    renderFlow()

    await press(user, 'Yes')
    await press(user, 'Edit message')
    const editable = screen.getByRole('textbox', {
      name: 'The part of the invitation you can change',
    })
    await user.type(editable, ' Thank you!')
    await press(user, 'Done editing')
    await press(user, 'Pick a day')
    const [first] = await screen.findAllByRole('radio')
    await user.click(first!)
    await press(user, 'Set it up')
    await waitFor(() => expect(calls.panel).toHaveLength(1))
    expect(calls.panel[0]?.inviteMessage).toContain(
      'your Northampton City Council Member-elect.',
    )
    expect(calls.panel[0]?.inviteMessage).toContain(
      'Replies only come to me. Thank you!\n\nReply JOIN to share your perspectives.',
    )
    expect(calls.panel[0]?.inviteMessage).not.toMatch(
      /David|Maria|James|Priya|nonpartisan/,
    )
  })

  it('shows the first name as a pill that explains itself and never starts editing', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      voices: { voices: [], syntheticCount: 0 },
    })
    renderFlow()

    await press(user, 'Yes')
    const pill = await screen.findByRole('button', { name: 'First name' })
    // With reduced motion the pill reads "First name" and nothing changes.
    expect(pill).toHaveClass('still')
    expect(pill).toHaveAttribute('aria-expanded', 'false')
    expect(pill).toHaveAccessibleDescription(
      'Each resident sees their own first name.',
    )
    expect(pill.closest('.bubble')).toHaveTextContent(
      /^Hi .*First name.*, this is Anna Whitlock, your Northampton City Council Member-elect\. I want to hear from people across Northampton,/,
    )

    await user.click(pill)
    expect(pill).toHaveAttribute('aria-expanded', 'true')
    expect(
      screen.queryByRole('button', { name: 'Done editing' }),
    ).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(pill).toHaveAttribute('aria-expanded', 'false')

    await user.click(pill)
    expect(pill).toHaveAttribute('aria-expanded', 'true')
    await user.click(screen.getByText('Delivered'))
    expect(pill).toHaveAttribute('aria-expanded', 'false')

    // While editing, the pill still opens.
    await press(user, 'Edit message')
    await user.click(pill)
    expect(pill).toHaveAttribute('aria-expanded', 'true')
    expect(
      screen.getByRole('button', { name: 'Done editing' }),
    ).toBeInTheDocument()
  })

  it('changes the sample name in the pill and on the contact, and holds it while the explanation is open', async () => {
    const user = userEvent.setup()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      voices: { voices: [], syntheticCount: 0 },
    })
    renderFlow()

    // The tease holds the stage for about three seconds before the ask.
    await user.click(
      await screen.findByRole('button', { name: 'Yes' }, { timeout: 8000 }),
    )
    const pill = await screen.findByRole(
      'button',
      { name: 'First name' },
      { timeout: 4000 },
    )
    const shown = (): string | null | undefined =>
      pill.querySelector('.n.on')?.textContent
    const head = pill.closest('.imsg')?.querySelector('.ihead')
    const contact = (): string | null | undefined =>
      head?.querySelector('.who')?.textContent
    const letter = (): string | null | undefined =>
      head?.querySelector('.av .on')?.textContent
    expect(pill).not.toHaveClass('still')
    expect(shown()).toBe('David')
    expect(contact()).toBe('David')
    expect(letter()).toBe('D')

    // One slot machine move: the next name comes down as the last one
    // drops away, in the pill and in the contact's circle alike.
    await waitFor(() => expect(shown()).toBe('Maria'), { timeout: 4000 })
    expect(pill.querySelector('.n.out')).toHaveTextContent('David')
    expect(letter()).toBe('M')
    expect(head?.querySelector('.av .out')).toHaveTextContent('D')
    await waitFor(() => expect(contact()).toBe('Maria'), { timeout: 1000 })
    await waitFor(() => expect(pill.querySelector('.n.out')).toBeNull(), {
      timeout: 1500,
    })

    await user.click(pill)
    expect(pill).toHaveAttribute('aria-expanded', 'true')
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(shown()).toBe('Maria')
  }, 20_000)

  it('opens one date with earlier and later arrows for "Another day"', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      voices: { voices: [], syntheticCount: 0 },
    })
    renderFlow()
    const today = startOfDay(new Date())
    const opensOn = anotherDayStart(today, PANEL_MAX_DAYS_OUT)
    const short = (day: Date): string => `${format(day, 'EEE, MMM d')} at 11 am`

    await press(user, 'Yes')
    await press(user, 'Pick a day')
    const card = await screen.findByRole('radio', { name: /Another day/ })
    expect(card).toHaveTextContent('Any weekday at 11 am')
    expect(document.querySelector('input[type="date"]')).toBeNull()
    const fold = document.querySelector('.ww .stepr')?.closest('.fold')
    expect(fold).toHaveClass('off')
    expect(fold).toHaveAttribute('inert')

    await user.click(card)
    expect(fold).not.toHaveClass('off')
    expect(fold).not.toHaveAttribute('inert')
    const shown = (): HTMLElement =>
      document.querySelector('.ww .stepr .sd') as HTMLElement
    expect(shown()).toHaveAttribute('aria-live', 'polite')
    expect(shown()).toHaveTextContent(`${longDay(opensOn)}at 11 am`)
    expect(card).toHaveTextContent(short(opensOn))
    // A day is always showing, so there is nothing more to choose first.
    expect(
      await screen.findByRole('button', { name: 'Set it up' }),
    ).toBeEnabled()

    const later = stepWeekday(opensOn, 1)
    await user.click(screen.getByRole('button', { name: 'Later day' }))
    expect(shown()).toHaveTextContent(longDay(later))
    expect(card).toHaveTextContent(short(later))
    expect(isWeekend(later)).toBe(false)

    // Earlier stops at the first day the invites can start on.
    const earlier = screen.getByRole('button', { name: 'Earlier day' })
    for (
      let presses = 0;
      presses < 12 && !earlier.hasAttribute('disabled');
      presses += 1
    ) {
      await user.click(earlier)
    }
    expect(earlier).toBeDisabled()
    expect(shown()).toHaveTextContent(longDay(earliestSend(today)))

    // Another card takes the day; the fourth goes back to its own line.
    const [first] = screen.getAllByRole('radio')
    await user.click(first!)
    expect(card).toHaveTextContent('Any weekday at 11 am')
    expect(fold).toHaveClass('off')

    // Coming back opens where they left it.
    await user.click(card)
    await user.click(screen.getByRole('button', { name: 'Later day' }))
    const chosen = stepWeekday(earliestSend(today), 1)
    expect(card).toHaveTextContent(short(chosen))
    await press(user, 'Set it up')
    await waitFor(() => expect(calls.panel).toHaveLength(1))
    expect(calls.panel[0]?.firstSendDate).toBe(iso(chosen))
  })

  it('stops the later arrow at the last day the invites can start on', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      voices: { voices: [], syntheticCount: 0 },
    })
    renderFlow()
    const today = startOfDay(new Date())

    await press(user, 'Yes')
    await press(user, 'Pick a day')
    await user.click(await screen.findByRole('radio', { name: /Another day/ }))
    const later = screen.getByRole('button', { name: 'Later day' })
    let last = anotherDayStart(today, PANEL_MAX_DAYS_OUT)
    for (
      let presses = 0;
      presses < 40 && !later.hasAttribute('disabled');
      presses += 1
    ) {
      await user.click(later)
      last = stepWeekday(last, 1)
    }
    expect(later).toBeDisabled()
    expect(canSendOn(last, today, PANEL_MAX_DAYS_OUT)).toBe(true)
    expect(canSendOn(stepWeekday(last, 1), today, PANEL_MAX_DAYS_OUT)).toBe(
      false,
    )
    expect(document.querySelector('.ww .stepr .sd')).toHaveTextContent(
      longDay(last),
    )
  })

  it('starts editing when the editable part of the invite is tapped', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      voices: { voices: [], syntheticCount: 0 },
    })
    renderFlow()

    await press(user, 'Yes')
    expect(
      await screen.findByRole('button', { name: 'Edit message' }),
    ).toBeInTheDocument()
    await user.click(
      screen.getByRole('textbox', {
        name: 'The part of the invitation you can change',
      }),
    )
    expect(
      await screen.findByRole('button', { name: 'Done editing' }),
    ).toBeInTheDocument()
  })

  it.each([
    ['the bubble itself, beside or between its lines', 'bubble'],
    ['a line they cannot change', 'locked'],
  ])('starts editing on the first click on %s', async (_where, target) => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      voices: { voices: [], syntheticCount: 0 },
    })
    renderFlow()

    await press(user, 'Yes')
    const editable = await screen.findByRole('textbox', {
      name: 'The part of the invitation you can change',
    })
    // Only the letters of the editable words used to take the click, so
    // one on the blank line between its paragraphs did nothing.
    const clicked =
      target === 'bubble'
        ? editable.parentElement!
        : screen.getByText(/Reply JOIN to share your perspectives\./)
    await user.click(clicked)

    expect(
      await screen.findByRole('button', { name: 'Done editing' }),
    ).toBeInTheDocument()
    expect(editable).toHaveFocus()
    await user.keyboard(' Thank you!')
    expect(editable).toHaveTextContent(/Replies only come to me\. Thank you!$/)
  })

  it('saves a swearing-in more than 30 days away as a plan, not an approval', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const farMeeting = addDays(TODAY, 45)
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-meeting' }),
      meetings: [meetingRow(farMeeting)],
      voices: { voices: [], syntheticCount: 0 },
    })
    renderFlow()

    await press(user, 'Yes, that’s it')
    await press(user, 'Let’s keep going')
    await press(user, 'That’s okay')
    await user.click(
      await screen.findByRole('radio', { name: /The flyering rule downtown/ }),
    )
    await press(user, 'Start with this')
    await press(user, 'Yes')
    await press(user, 'Pick a day')
    await user.click(
      await screen.findByRole('radio', { name: /After I’m sworn in/ }),
    )
    await press(user, 'Set it up')

    let sworn = farMeeting
    while (isWeekend(sworn)) sworn = addDays(sworn, 1)
    expect(
      await heading(`All set. We’ll start texting on ${longDay(sworn)}.`),
    ).toBeInTheDocument()
    expect(calls.panel).toEqual([])
    expect(calls.plan).toHaveLength(1)
    expect(calls.plan[0]?.firstSendDate).toBe(iso(sworn))
    expect(calls.plan[0]?.inviteMessage).toContain(
      'Reply JOIN to share your perspectives.',
    )

    await press(user, 'Let’s keep going')
    await waitFor(() =>
      expect(eventProps('Serve Onboarding - Residents Completed')).toEqual([
        expect.objectContaining({
          civicPanel: 'planned',
          firstSendChoice: 'sworn',
        }),
      ]),
    )
  })

  it('shows a plan saved on an earlier visit as set', async () => {
    reduceMotion()
    const user = userEvent.setup()
    const planDay = addDays(TODAY, 60)
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      planned: {
        inviteMessage: 'saved',
        consentVersion: 'v',
        firstSendDate: iso(planDay),
        createdAt: new Date('2026-11-30T00:00:00.000Z'),
      },
    })
    renderFlow()

    await press(user, 'Next')
    expect(
      await heading(`All set. We’ll start texting on ${longDay(planDay)}.`),
    ).toBeInTheDocument()
    expect(calls.plan).toEqual([])
    expect(calls.panel).toEqual([])
  })

  it('stays on the day when the Civic Panel cannot be set up', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-residents' }),
      voices: { voices: [], syntheticCount: 0 },
    })
    api.mock('POST /v1/contacts/civic-panel/managed', {
      status: 500,
      data: { message: 'boom' },
    })
    renderFlow()

    await press(user, 'Yes')
    await press(user, 'Pick a day')
    const [first] = await screen.findAllByRole('radio')
    await user.click(first!)
    await press(user, 'Set it up')
    expect(
      await screen.findByText(
        'We couldn’t set up your Civic Panel. Please try again.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'When should the first invites go out?',
      }),
    ).toBeInTheDocument()
  })

  it('names what they ran on, and leaves Priorities out with no issues', async () => {
    reduceMotion()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-priorities' }),
      focus: {
        kind: 'ran_on',
        options: [
          card({ key: 'p1', kind: 'ran_on', title: 'Slow the traffic' }),
        ],
      },
    })
    const first = renderFlow()
    expect(
      await screen.findByText('Here’s what you ran on, pick one to start.'),
    ).toBeInTheDocument()
    first.unmount()

    testQueryClient.clear()
    mockLoad({ focus: { kind: 'community', options: [] } })
    renderFlow()
    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
    expect(crumbs()).not.toContain('Priorities')
  })

  describe('Priorities before the cards are rated', () => {
    const UNRATED = CARDS.map((each) => ({
      ...each,
      residentInterest: null,
      firstWin: null,
    }))
    const pending = (options: FocusOption[]): OnboardingFocus => ({
      kind: 'ran_on',
      options,
      searchPending: true,
      saved: null,
    })
    const rated: OnboardingFocus = {
      kind: 'ran_on',
      options: CARDS,
      searchPending: false,
      saved: null,
    }
    const cardsOnShow = () =>
      screen.findAllByRole('radio', {}, { timeout: 4000 })

    it('reads the cards again when the step comes on show, not as they were when the welcome opened', async () => {
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad({ meetings: [] })
      // Read at the open: not rated, and nothing says a search is running.
      calls.focusNow = { ...pending(UNRATED), searchPending: false }
      renderFlow()
      expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()

      calls.focusNow = rated
      await press(user, 'Let’s get ready')

      expect(
        await heading('Let’s get another win under your belt.'),
      ).toBeInTheDocument()
      const cards = await cardsOnShow()
      expect(cards[0]).toHaveTextContent('Resident interestHigh')
      expect(cards[0]).toHaveTextContent('Time to first winWeeks')
      expect(
        screen.queryByText('Finding issues in your community'),
      ).not.toBeInTheDocument()
    })

    // The wait is on Priorities itself only where no Residents step is
    // there to go first.
    const noResidents = {
      voices: { voices: [], syntheticCount: 0 },
      goal: null,
    }

    it('waits for the rating, then shows the cards with their facts', async () => {
      reduceMotion()
      const calls = mockLoad({
        office: buildOffice({ onboardingStep: 'warm-priorities' }),
        ...noResidents,
      })
      calls.focusNow = pending(UNRATED)
      renderFlow()

      expect(
        await screen.findByText('Finding issues in your community'),
      ).toBeInTheDocument()
      expect(screen.queryByRole('radio')).not.toBeInTheDocument()
      expect(screen.queryByText('Medium')).not.toBeInTheDocument()

      calls.focusNow = rated

      const cards = await cardsOnShow()
      expect(cards).toHaveLength(3)
      expect(cards[0]).toHaveTextContent('Resident interestHigh')
      expect(cards[2]).toHaveTextContent('Time to first winMonths')
      expect(
        screen.queryByText('Finding issues in your community'),
      ).not.toBeInTheDocument()
    })

    it('shows the cards without facts once the wait has run its limit, and claims nothing', async () => {
      focusClock.limitMs = 300
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad({
        office: buildOffice({ onboardingStep: 'warm-priorities' }),
        ...noResidents,
      })
      calls.focusNow = pending(UNRATED)
      renderFlow()

      const cards = await cardsOnShow()
      expect(cards.map((each) => each.textContent)).toEqual([
        'The flyering rule downtown',
        'The downtown street redesign',
        'A crossing guard at the school',
      ])
      expect(screen.queryByText('Resident interest')).not.toBeInTheDocument()
      expect(screen.queryByText('Time to first win')).not.toBeInTheDocument()
      expect(document.querySelector('.m-interest, .m-time')).toBeNull()

      await user.click(cards[0]!)
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Good choice. We’ll help you work toward it.',
      )

      await press(user, 'Start with this')
      expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
      expect(calls.focus).toEqual([
        { shownKeys: ['c1', 'c2', 'c3'], ratedKeys: [], focusKey: 'c1' },
      ])
      expect(eventProps('Serve Onboarding - First Focus Completed')).toEqual([
        expect.objectContaining({
          shown: 3,
          residentInterest: null,
          firstWin: null,
        }),
      ])
    })

    it('adds facts that land late to the cards, and leaves the verdict they are reading alone', async () => {
      focusClock.limitMs = 300
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad({
        office: buildOffice({ onboardingStep: 'warm-priorities' }),
        ...noResidents,
      })
      calls.focusNow = pending(UNRATED)
      renderFlow()

      const cards = await cardsOnShow()
      await user.click(cards[0]!)
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Good choice. We’ll help you work toward it.',
      )

      calls.focusNow = rated

      await waitFor(() =>
        expect(cards[0]).toHaveTextContent('Resident interestHigh'),
      )
      expect(cards[1]).toHaveTextContent('Time to first winA year or more')
      expect(screen.getByRole('status')).toHaveTextContent(
        'Good choice. We’ll help you work toward it.',
      )

      await press(user, 'Start with this')
      expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
      expect(calls.focus[0]?.ratedKeys).toEqual(['c1', 'c2', 'c3'])
    })

    it('moves on by itself once the search has run past its limit with no cards', async () => {
      focusClock.pollLimitMs = 400
      reduceMotion()
      const calls = mockLoad({
        office: buildOffice({ onboardingStep: 'warm-priorities' }),
        meetings: [],
        ...noResidents,
      })
      calls.focusNow = pending([])
      renderFlow()

      expect(
        await screen.findByText('Finding issues in your community'),
      ).toBeInTheDocument()
      expect(crumbs()).toEqual(['You won', 'Priorities', 'Recap'])

      expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
      expect(crumbs()).toEqual(['You won', 'Recap'])
    })
  })

  describe('Residents first when the Priorities cards are not ready', () => {
    const ASK = 'Most officials only hear from the loudest voices.'
    const FOCUS = 'Let’s get another win under your belt.'
    const LEDE =
      'Let’s change that. In about two weeks we can have 100 Northampton residents from every part of town ready to answer your questions.'
    const WAITING = 'Finding issues in your community'
    const UNRATED = CARDS.map((each) => ({
      ...each,
      residentInterest: null,
      firstWin: null,
    }))
    const searching = (options: FocusOption[]): OnboardingFocus => ({
      kind: 'community',
      options,
      searchPending: true,
      saved: null,
    })
    const found: OnboardingFocus = {
      kind: 'community',
      options: CARDS,
      searchPending: false,
      saved: null,
    }
    // You won, then the two steps in question, then the Recap. Residents
    // is the Civic Panel ask.
    const short = {
      meetings: [],
      voices: { voices: [], syntheticCount: 0 },
    }
    const checkpoints = (calls: Calls) =>
      calls.saves.map((save) => save.onboardingStep)
    const readFocus = () =>
      act(() =>
        testQueryClient.refetchQueries({
          queryKey: ['serve-warm-welcome-focus'],
        }),
      )

    it('goes to Residents with no waiting line, then to Priorities once the cards are there', async () => {
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad(short)
      calls.focusNow = searching([])
      renderFlow()
      expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
      expect(crumbs()).toEqual(['You won', 'Priorities', 'Residents', 'Recap'])

      await press(user, 'Let’s get ready')
      expect(await heading(ASK)).toBeInTheDocument()
      expect(screen.queryByText(WAITING)).not.toBeInTheDocument()
      expect(crumbs()).toEqual(['You won', 'Residents', 'Recap'])
      expect(checkpoints(calls)).toEqual(['warm-residents'])
      // Nothing is picked yet, so the ask names no focus.
      expect(paragraph(`${LEDE} Want to set that up?`)).toBeInTheDocument()

      // The cards land while they are on Residents.
      calls.focusNow = found
      await waitFor(() =>
        expect(crumbs()).toEqual([
          'You won',
          'Residents',
          'Priorities',
          'Recap',
        ]),
      )
      expect(paragraph(`${LEDE} Want to set that up?`)).toBeInTheDocument()

      await press(user, 'Skip for now')
      expect(await heading(FOCUS)).toBeInTheDocument()
      expect(screen.queryByText(WAITING)).not.toBeInTheDocument()
      await user.click(
        await screen.findByRole(
          'radio',
          { name: /A crossing guard at the school/ },
          { timeout: 4000 },
        ),
      )
      await press(user, 'Start with this')

      expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
      expect(checkpoints(calls)).toEqual([
        'warm-residents',
        'warm-priorities',
        'warm-recap',
      ])
      expect(eventProps('Serve Onboarding - Residents Completed')).toHaveLength(
        1,
      )
      expect(
        eventProps('Serve Onboarding - First Focus Completed'),
      ).toHaveLength(1)

      // Back follows the order the visit took.
      await press(user, 'Back')
      expect(await heading(FOCUS)).toBeInTheDocument()
      await press(user, 'Back')
      expect(await heading(ASK)).toBeInTheDocument()
      await press(user, 'Back')
      expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
    })

    it('goes on to the Recap when no cards came, and does not bring Priorities back', async () => {
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad(short)
      calls.focusNow = searching([])
      renderFlow()

      await press(user, 'Let’s get ready')
      expect(await heading(ASK)).toBeInTheDocument()
      await press(user, 'Skip for now')

      expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
      expect(screen.queryByText(WAITING)).not.toBeInTheDocument()
      expect(checkpoints(calls)).toEqual(['warm-residents', 'warm-recap'])
      expect(crumbs()).toEqual(['You won', 'Residents', 'Recap'])

      calls.focusNow = found
      await readFocus()
      expect(crumbs()).toEqual(['You won', 'Residents', 'Recap'])
      await press(user, 'Back')
      expect(await heading(ASK)).toBeInTheDocument()
    })

    it('shows cards that are there but not rated as they are, once Residents is behind them', async () => {
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad(short)
      calls.focusNow = { ...searching(UNRATED), kind: 'ran_on' }
      renderFlow()

      await press(user, 'Let’s get ready')
      expect(await heading(ASK)).toBeInTheDocument()
      expect(crumbs()).toEqual(['You won', 'Residents', 'Priorities', 'Recap'])
      await press(user, 'Skip for now')

      expect(await heading(FOCUS)).toBeInTheDocument()
      const cards = await screen.findAllByRole('radio', {}, { timeout: 4000 })
      expect(cards.map((each) => each.textContent)).toEqual([
        'The flyering rule downtown',
        'The downtown street redesign',
        'A crossing guard at the school',
      ])
      expect(screen.queryByText(WAITING)).not.toBeInTheDocument()
    })

    it('keeps reading the cards on Residents after the time limit', async () => {
      focusClock.pollLimitMs = 0
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad(short)
      calls.focusNow = searching([])
      renderFlow()

      await press(user, 'Let’s get ready')
      expect(await heading(ASK)).toBeInTheDocument()
      expect(crumbs()).toEqual(['You won', 'Residents', 'Recap'])

      calls.focusNow = found
      await waitFor(() => expect(crumbs()).toContain('Priorities'))
    })

    it('leaves the order alone when the cards are ready on arrival', async () => {
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad(short)
      renderFlow()

      await press(user, 'Let’s get ready')
      expect(await heading(FOCUS)).toBeInTheDocument()
      expect(crumbs()).toEqual(['You won', 'Priorities', 'Residents', 'Recap'])
      expect(checkpoints(calls)).toEqual(['warm-priorities'])
    })

    it('keeps the order through a reload on Priorities', async () => {
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad(short)
      calls.focusNow = searching(UNRATED)
      const first = renderFlow()
      await press(user, 'Let’s get ready')
      expect(await heading(ASK)).toBeInTheDocument()
      await press(user, 'Skip for now')
      expect(await heading(FOCUS)).toBeInTheDocument()
      first.unmount()

      testQueryClient.clear()
      const again = mockLoad({
        ...short,
        office: buildOffice({ onboardingStep: 'warm-priorities' }),
      })
      renderFlow()
      expect(await heading(FOCUS)).toBeInTheDocument()
      expect(crumbs()).toEqual(['You won', 'Residents', 'Priorities', 'Recap'])
      await user.click(
        (await screen.findAllByRole('radio', {}, { timeout: 4000 }))[0]!,
      )
      await press(user, 'Start with this')
      expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
      expect(checkpoints(again)).toEqual(['warm-recap'])
    })

    it('sends a reload on Priorities to Residents when the cards are still not ready', async () => {
      reduceMotion()
      const calls = mockLoad({
        ...short,
        office: buildOffice({ onboardingStep: 'warm-priorities' }),
      })
      calls.focusNow = searching([])
      renderFlow()

      expect(await heading(ASK)).toBeInTheDocument()
      expect(screen.queryByText(WAITING)).not.toBeInTheDocument()
      expect(crumbs()).toEqual(['You won', 'Residents', 'Recap'])
    })

    it('names the focus when the Recap opens the ask after the pick, and returns to the Recap', async () => {
      reduceMotion()
      const user = userEvent.setup()
      const calls = mockLoad(short)
      calls.focusNow = searching(UNRATED)
      renderFlow()
      await press(user, 'Let’s get ready')
      expect(await heading(ASK)).toBeInTheDocument()
      calls.focusNow = found
      await readFocus()
      await press(user, 'Skip for now')
      await user.click(
        await screen.findByRole(
          'radio',
          { name: /A crossing guard at the school/ },
          { timeout: 4000 },
        ),
      )
      await press(user, 'Start with this')
      expect(await heading('You’re all set, Anna.')).toBeInTheDocument()

      await press(user, 'See how the Civic Panel works')
      expect(await heading(ASK)).toBeInTheDocument()
      expect(
        paragraph(
          `${LEDE} Your first one could be about a crossing guard at the school. Want to set that up?`,
        ),
      ).toBeInTheDocument()
      await press(user, 'Skip for now')
      expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
      expect(calls.focus).toHaveLength(1)
    })

    it('opens Priorities, not Residents, on "One last thing"', async () => {
      const user = userEvent.setup()
      const calls = mockLoad(short)
      calls.focusNow = searching(UNRATED)
      renderFlow()

      const opensOn = async (step: string): Promise<HTMLElement> =>
        within(
          await screen.findByRole('region', { name: step }, { timeout: 8000 }),
        ).findByRole('heading', { level: 1 })

      await user.click(
        await screen.findByRole(
          'button',
          { name: 'Let’s get ready' },
          { timeout: 12_000 },
        ),
      )
      expect(await opensOn('Residents')).toHaveAccessibleName(ASK)

      await user.click(
        await screen.findByRole(
          'button',
          { name: 'Skip for now' },
          { timeout: 8000 },
        ),
      )
      expect(await opensOn('Priorities')).toHaveAccessibleName('One last thing')
      expect(
        await screen.findByRole('heading', { name: FOCUS }, { timeout: 8000 }),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: 'One last thing' }),
      ).not.toBeInTheDocument()
    }, 30_000)
  })

  describe('the focus in the Civic Panel ask', () => {
    const LEDE =
      'Let’s change that. In about two weeks we can have 100 Northampton residents from every part of town ready to answer your questions.'
    const savedPick = (picked: FocusOption): OnboardingFocus => ({
      kind: 'community',
      options: CARDS.map((each) => (each.key === picked.key ? picked : each)),
      searchPending: false,
      saved: {
        focusKey: picked.key,
        priorityId: 'priority-1',
        title: picked.title,
        recapLine: picked.recapLine,
        pickedAt: '2026-12-10T00:00:00.000Z',
        shown: [],
      },
    })

    it('names a focus saved on an earlier visit', async () => {
      reduceMotion()
      const calls = mockLoad({
        office: buildOffice({ onboardingStep: 'warm-residents' }),
        voices: { voices: [], syntheticCount: 0 },
      })
      calls.focusNow = savedPick(CARDS[2]!)
      renderFlow()

      expect(
        await heading('Most officials only hear from the loudest voices.'),
      ).toBeInTheDocument()
      expect(
        paragraph(
          `${LEDE} Your first one could be about a crossing guard at the school. Want to set that up?`,
        ),
      ).toBeInTheDocument()
    })

    it('leaves the sentence out for a focus with no phrase of its own, and never uses its title', async () => {
      reduceMotion()
      const user = userEvent.setup()
      // gp-api answers the title where a card has no phrase.
      const untitled = card({ recapLine: 'The flyering rule downtown' })
      mockLoad({
        office: buildOffice({ onboardingStep: 'warm-priorities' }),
        voices: { voices: [], syntheticCount: 0 },
        focus: { kind: 'community', options: [untitled, ...CARDS.slice(1)] },
      })
      renderFlow()

      await user.click(
        await screen.findByRole(
          'radio',
          { name: /The flyering rule downtown/ },
          { timeout: 4000 },
        ),
      )
      await press(user, 'Start with this')
      expect(
        await heading('Most officials only hear from the loudest voices.'),
      ).toBeInTheDocument()
      expect(paragraph(`${LEDE} Want to set that up?`)).toBeInTheDocument()
    })

    it('never names a title, even where the saved priority carries another one', async () => {
      reduceMotion()
      const user = userEvent.setup()
      const untitled = card({ recapLine: 'The flyering rule downtown' })
      mockLoad({
        office: buildOffice({ onboardingStep: 'warm-priorities' }),
        voices: { voices: [], syntheticCount: 0 },
        focus: { kind: 'community', options: [untitled, ...CARDS.slice(1)] },
      })
      // A priority made on an earlier pick, reused, with the title it had then.
      api.mock('PUT /v1/priorities/onboarding/focus', {
        status: 200,
        data: {
          priorityId: 'priority-1',
          title: 'Flyering downtown',
          recapLine: 'The flyering rule downtown',
        },
      })
      renderFlow()

      await user.click(
        await screen.findByRole(
          'radio',
          { name: /The flyering rule downtown/ },
          { timeout: 4000 },
        ),
      )
      await press(user, 'Start with this')
      expect(
        await heading('Most officials only hear from the loudest voices.'),
      ).toBeInTheDocument()
      expect(paragraph(`${LEDE} Want to set that up?`)).toBeInTheDocument()
    })

    it('keeps the ask as it opened when the phrase is read while they are on it', async () => {
      reduceMotion()
      const calls = mockLoad({
        office: buildOffice({ onboardingStep: 'warm-residents' }),
        voices: { voices: [], syntheticCount: 0 },
      })
      const unrated = card({ recapLine: 'The flyering rule downtown' })
      calls.focusNow = savedPick(unrated)
      renderFlow()

      expect(
        await heading('Most officials only hear from the loudest voices.'),
      ).toBeInTheDocument()
      expect(paragraph(`${LEDE} Want to set that up?`)).toBeInTheDocument()

      calls.focusNow = savedPick(CARDS[0]!)
      const focusKey = { queryKey: ['serve-warm-welcome-focus'] }
      await act(() => testQueryClient.refetchQueries(focusKey))
      expect(testQueryClient.getQueriesData(focusKey)[0]?.[1]).toEqual(
        calls.focusNow,
      )

      expect(paragraph(`${LEDE} Want to set that up?`)).toBeInTheDocument()
      expect(
        screen.queryByText(/Your first one could be about/),
      ).not.toBeInTheDocument()
    })

    it('leaves the sentence out when no focus was picked', async () => {
      reduceMotion()
      mockLoad({
        office: buildOffice({ onboardingStep: 'warm-residents' }),
        voices: { voices: [], syntheticCount: 0 },
      })
      renderFlow()

      expect(
        await heading('Most officials only hear from the loudest voices.'),
      ).toBeInTheDocument()
      expect(paragraph(`${LEDE} Want to set that up?`)).toBeInTheDocument()
    })
  })

  describe('One last thing', () => {
    // The first headline a step shows, whenever it shows it.
    const opensOn = async (step: string): Promise<HTMLElement> =>
      within(
        await screen.findByRole('region', { name: step }, { timeout: 8000 }),
      ).findByRole('heading', { level: 1 })

    it('opens Residents, then gives way to the map', async () => {
      mockLoad({ office: buildOffice({ onboardingStep: 'warm-residents' }) })
      renderFlow()

      expect(
        await screen.findByRole('heading', { name: 'One last thing' }),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('heading', {
          name: 'Here’s what people in Northampton are saying.',
        }),
      ).not.toBeInTheDocument()
      expect(
        await screen.findByRole(
          'heading',
          { name: 'Here’s what people in Northampton are saying.' },
          { timeout: 8000 },
        ),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: 'One last thing' }),
      ).not.toBeInTheDocument()
    }, 15_000)

    it('opens the ask where the district has no comments', async () => {
      mockLoad({
        office: buildOffice({ onboardingStep: 'warm-residents' }),
        voices: { voices: [], syntheticCount: 0 },
      })
      renderFlow()

      expect(
        await screen.findByRole('heading', { name: 'One last thing' }),
      ).toBeInTheDocument()
      expect(
        await screen.findByRole(
          'heading',
          { name: 'Most officials only hear from the loudest voices.' },
          { timeout: 8000 },
        ),
      ).toBeInTheDocument()
    }, 15_000)

    it('does not open Priorities, which starts on its headline', async () => {
      mockLoad({ office: buildOffice({ onboardingStep: 'warm-priorities' }) })
      renderFlow()

      expect(await opensOn('Priorities')).toHaveAccessibleName(
        'Let’s get another win under your belt.',
      )
    })

    it('does not play for someone who arrives from the recap', async () => {
      const user = userEvent.setup()
      mockLoad({
        office: buildOffice({ onboardingStep: 'warm-recap' }),
        meetings: [],
        voices: { voices: [], syntheticCount: 0 },
      })
      renderFlow()

      await user.click(
        await screen.findByRole(
          'button',
          { name: 'See how the Civic Panel works' },
          { timeout: 8000 },
        ),
      )
      expect(await opensOn('Residents')).toHaveAccessibleName(
        'Most officials only hear from the loudest voices.',
      )
    }, 15_000)

    it('does not play again for someone who goes back to Residents', async () => {
      const user = userEvent.setup()
      mockLoad({
        office: buildOffice({ onboardingStep: 'warm-recap' }),
        meetings: [],
      })
      renderFlow()

      await user.click(
        await screen.findByRole('button', { name: 'Back' }, { timeout: 8000 }),
      )
      expect(await opensOn('Residents')).toHaveAccessibleName(
        'Here’s what people in Northampton are saying.',
      )
    }, 15_000)
  })

  it('offers the Civic Panel again from the recap when it was skipped', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({
      office: buildOffice({ onboardingStep: 'warm-recap' }),
      meetings: [],
    })
    renderFlow()

    expect(await heading('You’re all set, Anna.')).toBeInTheDocument()
    const recap = screen.getByRole('region', { name: 'Recap' })
    expect(
      within(recap).getByText('We’ll help you get ready for it.'),
    ).toBeInTheDocument()
    expect(
      within(recap).getByText(
        'prepare for meetings, draft ordinances, and connect with residents.',
      ),
    ).toBeInTheDocument()
    expect(
      within(recap).getByText(
        'We can gather 100 neighbors you can ask anything, by text.',
      ),
    ).toBeInTheDocument()

    await press(user, 'See how the Civic Panel works')
    expect(
      await heading('Most officials only hear from the loudest voices.'),
    ).toBeInTheDocument()
  })

  it('says so and stays when Done cannot be saved', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({ office: buildOffice({ onboardingStep: 'warm-recap' }) })
    api.mock('PUT /v1/elected-office/:id', {
      status: 500,
      data: { message: 'boom' },
    })
    renderFlow()

    await press(user, 'Done')
    expect(
      await screen.findByText(
        'We couldn’t finish setting up your office. Please try again.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Done' })).toBeEnabled()
    expect(eventProps('Serve Onboarding - Net New Completed')).toEqual([])
  })

  it('fades everything out in place on Done, under the stage’s gradient', async () => {
    const user = userEvent.setup()
    const calls = mockLoad({
      office: buildOffice({ onboardingStep: 'warm-recap' }),
    })
    const { container } = renderFlow()

    await press(user, 'Done')
    await waitFor(() =>
      expect(container.querySelector('.ww .shell')).toHaveClass('ending'),
    )
    expect(container.querySelector('.ww .step')).toHaveClass('fadeout')
    await waitFor(() =>
      expect(container.querySelector('.ww .topbar')).not.toHaveClass('off'),
    )
    expect(container.querySelector('.ww .foot')).not.toHaveClass('off')
    expect(container.querySelector('.ww .exit')).toBeNull()
    expect(container.querySelector('.ww .shell.ending > .wash')).not.toBeNull()
    await waitFor(() =>
      expect(calls.saves.at(-1)).toMatchObject({
        onboardingStep: 'warm-recap',
      }),
    )
  })

  it('fades the screen back when Done cannot be saved', async () => {
    const user = userEvent.setup()
    mockLoad({ office: buildOffice({ onboardingStep: 'warm-recap' }) })
    api.mock('PUT /v1/elected-office/:id', {
      status: 500,
      data: { message: 'boom' },
    })
    const { container } = renderFlow()

    await press(user, 'Done')
    expect(
      await screen.findByText(
        'We couldn’t finish setting up your office. Please try again.',
      ),
    ).toBeInTheDocument()
    expect(container.querySelector('.ww .shell')).not.toHaveClass('ending')
    expect(container.querySelector('.ww .step')).toHaveClass('fadeback')
    expect(screen.getByRole('button', { name: 'Done' })).toBeEnabled()
  })

  it('goes back a step from the footer and from the breadcrumb', async () => {
    reduceMotion()
    const user = userEvent.setup()
    mockLoad({ office: buildOffice({ onboardingStep: 'warm-briefing' }) })
    renderFlow()

    expect(
      await heading(/Your first Meeting Briefing should be ready/),
    ).toBeInTheDocument()
    await press(user, 'Back')
    expect(await heading(/It looks like your first/)).toBeInTheDocument()
    await user.click(
      within(screen.getByRole('navigation', { name: 'Steps' })).getByRole(
        'button',
        { name: 'You won' },
      ),
    )
    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
  })

  it('lets an impersonating admin skip out from the top bar', async () => {
    reduceMotion()
    const user = userEvent.setup()
    impersonation.active = true
    const calls = mockLoad()
    router.push?.mockClear()
    renderFlow()

    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
    expect(screen.queryByText(/Impersonation mode/)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Dismiss' }),
    ).not.toBeInTheDocument()

    const skip = screen.getByRole('button', { name: 'Admin: skip' })
    expect(skip.closest('.topbar')).not.toBeNull()
    const steps = screen.getByRole('navigation', { name: 'Steps' })
    expect(steps.compareDocumentPosition(skip)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )

    await user.click(skip)

    expect(isElectionResultDismissed()).toBe(true)
    expect(router.push).toHaveBeenCalledWith('/dashboard')
    expect(calls.saves).toEqual([])
    expect(calls.stated).toEqual([])
    expect(calls.focus).toEqual([])
    expect(calls.plan).toEqual([])
    expect(calls.panel).toEqual([])
  })

  it('shows no skip to the winner themself', async () => {
    reduceMotion()
    mockLoad()
    renderFlow()

    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Admin: skip' }),
    ).not.toBeInTheDocument()
  })
})

describe('who gets the warm welcome', () => {
  const stepperLoads = async (): Promise<void> => {
    await waitFor(
      () =>
        expect(
          screen.queryByRole('navigation', { name: 'Steps' }),
        ).not.toBeInTheDocument(),
      { timeout: 3000 },
    )
  }

  it('is not shown for an office that did not come from a win', async () => {
    reduceMotion()
    mockLoad({ office: buildOffice({ campaignId: null }) })
    renderFlow()
    await stepperLoads()
    expect(
      screen.queryByRole('heading', { name: 'Well done, Anna. You won!' }),
    ).not.toBeInTheDocument()
  })

  it('is not shown to a winner in a major party, who gets the party step', async () => {
    reduceMotion()
    mockLoad({ office: buildOffice({ party: 'democratic' }) })
    renderFlow()
    await stepperLoads()
    expect(
      screen.queryByRole('heading', { name: 'Well done, Anna. You won!' }),
    ).not.toBeInTheDocument()
  })

  it('is shown to a winner whose office has no term dates', async () => {
    reduceMotion()
    mockLoad()
    renderFlow()
    expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
  })

  it('is not shown to anyone while serve-warm-welcome is off, and reads nothing of its own', async () => {
    reduceMotion()
    welcomeFlag.enabled = false
    mockLoad()
    let focusReads = 0
    api.mock('GET /v1/priorities/onboarding/focus', () => {
      focusReads += 1
      return {
        status: 200,
        data: {
          kind: 'community',
          options: [],
          searchPending: false,
          saved: null,
        },
      }
    })
    renderFlow()
    await stepperLoads()
    expect(
      screen.queryByRole('heading', { name: 'Well done, Anna. You won!' }),
    ).not.toBeInTheDocument()
    expect(focusReads).toBe(0)
  })

  it('shows neither flow until the flag is known', async () => {
    reduceMotion()
    welcomeFlag.ready = false
    mockLoad()
    renderFlow()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
  })

  it('waits on its own background, with no spinner, where the welcome is about to open', () => {
    reduceMotion()
    welcomeFlag.ready = false
    mockLoad()
    const { container } = render(
      <SnackbarProvider>
        <ServeOnboardingFlow opensWelcome />
      </SnackbarProvider>,
    )
    expect(screen.getByTestId('welcome-wait')).toBeInTheDocument()
    expect(container.querySelector('.animate-spin')).toBeNull()
  })

  it('keeps the spinner for everyone the welcome does not open for', () => {
    reduceMotion()
    welcomeFlag.ready = false
    mockLoad()
    const { container } = renderFlow()
    expect(screen.queryByTestId('welcome-wait')).not.toBeInTheDocument()
    expect(container.querySelector('.animate-spin')).not.toBeNull()
  })

  describe('the background "I won" put up', () => {
    const backdrop = (): HTMLElement | null =>
      document.getElementById('gp-welcome-backdrop')

    afterEach(() => {
      hideWelcomeBackdrop()
    })

    it('comes down when the welcome opens', async () => {
      reduceMotion()
      mockLoad()
      showWelcomeBackdrop()
      expect(backdrop()).not.toBeNull()
      renderFlow()
      expect(await heading('Well done, Anna. You won!')).toBeInTheDocument()
      expect(backdrop()).toBeNull()
    })

    it('comes down when the stepper opens instead', async () => {
      reduceMotion()
      mockLoad({ office: buildOffice({ party: 'democratic' }) })
      showWelcomeBackdrop()
      renderFlow()
      await stepperLoads()
      await waitFor(() => expect(backdrop()).toBeNull())
    })
  })
})
