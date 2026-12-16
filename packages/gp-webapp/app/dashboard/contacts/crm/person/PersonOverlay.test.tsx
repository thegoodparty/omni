import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import PersonOverlay, { PersonCardSheet } from './PersonOverlay'
import { usePersonCard } from './usePersonCard'
import { useElectedOffice } from '@shared/hooks/useElectedOffice'
import { useContactsTable } from '../ContactsTableProvider'
import { useFlagOn } from '@shared/experiments/FeatureFlagsProvider'
import { useWinVoterContext } from '../../../shared/useWinVoterContext'
import { makePerson } from '../shared/test-fixtures'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import type {
  ConstituentIssue,
  ConstituentActivity,
} from '../shared/contacts-types'

vi.mock('../ContactsTableProvider', () => ({
  useContactsTable: vi.fn(),
}))

vi.mock('./usePersonCard', () => ({
  usePersonCard: vi.fn(),
}))

vi.mock('@shared/hooks/useElectedOffice', () => ({
  useElectedOffice: vi.fn(),
}))

vi.mock('@shared/experiments/FeatureFlagsProvider', () => ({
  useFlagOn: vi.fn(),
}))

vi.mock('../../../shared/useWinVoterContext', () => ({
  useWinVoterContext: vi.fn(),
}))

vi.mock('helpers/analyticsHelper', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('helpers/analyticsHelper')>()
  return { ...actual, trackEvent: vi.fn() }
})

// Google Maps would otherwise try to attach a Script tag and reference
// `window.google`. Stub it with a marker we can assert on.
vi.mock('@shared/utils/Map', () => ({
  __esModule: true,
  default: () => <div data-testid="mock-map" />,
}))

// NotesSection has its own suite (NotesSection.test.tsx) covering CRUD and
// analytics. Here it would otherwise call the real useOrganization() hook,
// which throws outside an OrganizationProvider — this file only asserts
// PersonOverlay mounts it with the right personId.
vi.mock('./NotesSection', () => ({
  __esModule: true,
  default: ({ personId }: { personId: string }) => (
    <div data-testid="notes-section-stub">{personId}</div>
  ),
}))

// ImportedContactInformation.test.tsx covers the Import contacts card (Email,
// Came from, Change match); here it reads organization context PersonOverlay
// does not provide, so it is stubbed.
vi.mock('./ImportedContactInformation', () => ({
  ImportedContactInformation: ({
    person,
    isWin,
  }: {
    person: { id: string }
    isWin: boolean
  }) => (
    <div
      data-testid="imported-contact-information-stub"
      data-is-win={String(isWin)}
    >
      {person.id}
    </div>
  ),
}))

const mockCampaign = vi.hoisted(() => ({
  current: null as { isPro: boolean } | null,
}))
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [mockCampaign.current],
}))

// StatusRow has its own suite (StatusRow.test.tsx) covering its self-gating,
// the two dropdowns, the opt-in pill, mutations, and analytics. Here it would
// otherwise call the real useOrganization() hook — this file only asserts
// PersonOverlay mounts it (or doesn't) with the right props.
vi.mock('./StatusRow', () => ({
  __esModule: true,
  default: ({
    person,
    hidePoliticalParty,
  }: {
    person: { id: string }
    hidePoliticalParty: boolean
  }) => (
    <div
      data-testid="status-row-stub"
      data-hide-political-party={String(hidePoliticalParty)}
    >
      {person.id}
    </div>
  ),
}))

// CivicPanelRow.test.tsx covers its toggle; here it only has to mount.
vi.mock('./CivicPanelRow', () => ({
  __esModule: true,
  default: () => null,
}))

// Same reasoning as StatusRow above — FollowUpRow.test.tsx covers its
// self-gating, the toggle, its mutation and analytics.
vi.mock('./FollowUpRow', () => ({
  __esModule: true,
  default: ({
    person,
    isServe,
  }: {
    person: { id: string }
    isServe: boolean
  }) => (
    <div data-testid="follow-up-row-stub" data-is-serve={String(isServe)}>
      {person.id}
    </div>
  ),
}))

const mockedUseContactsTable = vi.mocked(useContactsTable)
const mockedUseFlagOn = vi.mocked(useFlagOn)
const mockedUseWinVoterContext = vi.mocked(useWinVoterContext)

type ContextValue = ReturnType<typeof useContactsTable>
type SelectedPerson = ContextValue['currentlySelectedPerson']

function setContext({
  selectedPersonId = 'p_1',
  selectedPerson,
  isElectedOfficial = false,
  isWinContext = false,
  isWinContextReady = true,
  selectPerson = vi.fn(),
}: {
  selectedPersonId?: string | null
  selectedPerson?: Partial<SelectedPerson>
  isElectedOfficial?: boolean
  isWinContext?: boolean
  isWinContextReady?: boolean
  selectPerson?: ContextValue['selectPerson']
} = {}) {
  const currentlySelectedPerson: SelectedPerson = {
    person: makePerson(),
    isLoadingPerson: false,
    isErrorPerson: false,
    issues: [],
    isLoadingIssues: false,
    isErrorIssues: false,
    issuesHasNextPage: false,
    issuesFetchNextPage: vi.fn(),
    isFetchingNextIssues: false,
    activities: [],
    isLoadingActivities: false,
    isErrorActivities: false,
    activitiesHasNextPage: false,
    activitiesFetchNextPage: vi.fn(),
    isFetchingNextActivities: false,
    ...selectedPerson,
  }

  const ctx: ContextValue = {
    filteredContacts: [],
    currentlySelectedPersonId: selectedPersonId,
    currentlySelectedListId: null,
    currentlySelectedPerson,
    segments: [],
    customSegments: [],
    currentSegment: 'all',
    searchTerm: '',
    urlQueryParams: new URLSearchParams(),
    pagination: null,
    isLoading: false,
    isVoterDataUnavailable: false,
    isDistrictUnresolvable: false,
    voterDataUnavailable: false,
    isCustomSegment: false,
    totalSegmentContacts: 0,
    canUseProFeatures: true,
    isElectedOfficial,
    isWinContext,
    isWinContextReady,
    pageUp: vi.fn(),
    pageDown: vi.fn(),
    goToPage: vi.fn(),
    setPageSize: vi.fn(),
    selectPerson,
    selectList: vi.fn(),
    editingSegment: null,
    editList: vi.fn(),
    closeEditList: vi.fn(),
    selectSegment: vi.fn(),
    searchContacts: vi.fn(),
    refreshCustomSegments: vi.fn().mockResolvedValue(undefined),
  }
  mockedUseContactsTable.mockReturnValue(ctx)
  // The provider reads its Win/Serve mode from useWinVoterContext, and the
  // record's feed reads the same hook, so the two always agree.
  mockedUseWinVoterContext.mockReturnValue({
    isWin: isWinContext,
    isReady: isWinContextReady,
  })
  return ctx
}

describe('<PersonOverlay>', () => {
  beforeEach(() => {
    mockCampaign.current = null
    mockedUseContactsTable.mockReset()
    mockedUseFlagOn.mockReset()
    mockedUseFlagOn.mockReturnValue({ ready: true, on: false })
    mockedUseWinVoterContext.mockReset()
    mockedUseWinVoterContext.mockReturnValue({ isWin: false, isReady: true })
    vi.mocked(trackEvent).mockClear()
  })

  it('does not open the overlay when no person is selected', () => {
    setContext({ selectedPersonId: null })

    render(<PersonOverlay />)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('renders the loading skeleton while the person query is loading', () => {
    setContext({
      selectedPerson: { person: null, isLoadingPerson: true },
    })

    render(<PersonOverlay />)

    // Sheet content renders inside a Radix Portal, so query the document
    // instead of the render container.
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0)
    // No real card section headings while loading.
    expect(
      screen.queryByRole('heading', { name: /contact information/i }),
    ).not.toBeInTheDocument()
  })

  it('renders the person details and the standard info sections', () => {
    setContext({ selectedPersonId: 'p_1' })

    render(<PersonOverlay />)

    // Person name renders as a real <h2>; the card titles render as styled
    // <div>s (CardTitle), so query them by text content.
    expect(
      screen.getByRole('heading', { name: /jane doe/i }),
    ).toBeInTheDocument()
    expect(screen.getByText(/female, 42 years old/i)).toBeInTheDocument()
    // CardTitle is a styled <div>; scope to data-slot to avoid colliding
    // with the sr-only SheetTitle that uses the same copy.
    const cardTitles = document.querySelectorAll('[data-slot="card-title"]')
    const titles = Array.from(cardTitles).map((el) => el.textContent?.trim())
    expect(titles).toEqual(
      expect.arrayContaining([
        'Contact Information',
        'Voter Demographics',
        'Demographic Information',
      ]),
    )
  })

  it('mounts NotesSection for the currently selected person', () => {
    setContext({ selectedPersonId: 'p_1' })

    render(<PersonOverlay />)

    expect(screen.getByTestId('notes-section-stub')).toHaveTextContent('p_1')
  })

  it('renders an error message and lets the user close the overlay when the person fetch fails', async () => {
    const user = userEvent.setup()
    const selectPerson = vi.fn()
    setContext({
      selectPerson,
      selectedPerson: { person: null, isErrorPerson: true },
    })

    render(<PersonOverlay />)

    const errorHeading = screen.getByRole('heading', {
      name: /error loading contact/i,
    })
    const errorBlock = errorHeading.parentElement
    if (!errorBlock) throw new Error('error block not rendered')

    // The error UI's Close button is a raw <button> next to the heading;
    // the Sheet renders its own (svg-icon) close button at the top right.
    await user.click(within(errorBlock).getByRole('button', { name: /close/i }))
    expect(selectPerson).toHaveBeenCalledWith(null)
  })

  it('hides the Political Party field for elected officials', () => {
    setContext({ isElectedOfficial: true })

    render(<PersonOverlay />)

    expect(screen.queryByText(/^political party$/i)).not.toBeInTheDocument()
  })

  it('shows the Political Party field with its value in the Win context', () => {
    setContext({ isElectedOfficial: false })

    render(<PersonOverlay />)

    const partyLabel = screen.getByText(/^political party$/i)
    expect(partyLabel).toBeInTheDocument()
    // makePerson() seeds politicalParty: 'Independent'; assert the value
    // renders, not just the label, so a blank field doesn't pass.
    expect(screen.getByText(/^independent$/i)).toBeInTheDocument()
  })

  it('hides Top Issues and Activity Feed when the feature flag is off', () => {
    mockedUseFlagOn.mockReturnValue({ ready: true, on: false })
    setContext()

    render(<PersonOverlay />)

    expect(screen.queryByText('Top Issues')).not.toBeInTheDocument()
    expect(screen.queryByText('Activity Feed')).not.toBeInTheDocument()
  })

  it('shows Top Issues and Activity Feed (with seeded data) when the feature flag is on', () => {
    mockedUseFlagOn.mockReturnValue({ ready: true, on: true })
    const issues: ConstituentIssue[] = [
      {
        issueTitle: 'Better Bike Lanes',
        issueSummary: 'Constituent supports bike-lane expansion',
        pollTitle: 'Transit',
        pollId: 'poll_1',
        date: '2026-05-01',
      },
    ]
    const activities: ConstituentActivity[] = [
      {
        type: 'POLL_INTERACTIONS',
        date: '2026-05-02',
        data: {
          pollId: 'poll_1',
          pollTitle: 'Transit Survey',
          events: [{ type: 'SENT', date: '2026-05-02T00:00:00.000Z' }],
        },
      },
    ]
    setContext({
      selectedPerson: { issues, activities },
    })

    render(<PersonOverlay />)

    expect(screen.getByText('Top Issues')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /better bike lanes/i }),
    ).toBeInTheDocument()
    expect(screen.getByText('Activity Feed')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /transit survey/i }),
    ).toBeInTheDocument()
  })

  it('renders Win outreach activities with per-channel labels and date', () => {
    const activities: ConstituentActivity[] = [
      {
        type: 'OUTREACH',
        date: '2026-05-10T00:00:00.000Z',
        data: {
          activityId: 1,
          outreachType: 'text',
          attributionSource: 'segmentDerived',
        },
      },
      {
        type: 'OUTREACH',
        date: '2026-05-11T00:00:00.000Z',
        data: {
          activityId: 2,
          outreachType: 'doorKnocking',
          attributionSource: 'recipient',
        },
      },
    ]
    setContext({
      isElectedOfficial: false,
      isWinContext: true,
      selectedPersonId: 'p_42',
      selectedPerson: { activities },
    })

    render(<PersonOverlay />)

    expect(screen.getByText('Activity Feed')).toBeInTheDocument()
    // Honest send-time labels, not "Delivered".
    expect(screen.getByText('Texted')).toBeInTheDocument()
    expect(screen.getByText('Knocked')).toBeInTheDocument()
    // segmentDerived is send-time attribution; recipient (door knock) is not.
    expect(screen.getByText('Sent to segment')).toBeInTheDocument()
    // Date rendered for the activity.
    expect(screen.getByText(/May 10, 2026/)).toBeInTheDocument()
    // Poll-only chrome must not appear for outreach rows.
    expect(
      screen.queryByRole('link', { name: /transit survey/i }),
    ).not.toBeInTheDocument()
  })

  it('renders a mixed page of every entry type without falling through into the poll branch', () => {
    // The unified feed (ENG-10695) can return DOOR_KNOCK/TEXT/ROBOCALL
    // entries in the same page as OUTREACH/POLL_INTERACTIONS rows. Each type
    // needs a branch of its own: one reaching the poll branch by accident
    // crashes on activity.data.pollId.
    const activities: ConstituentActivity[] = [
      {
        type: 'DOOR_KNOCK',
        date: '2026-05-11T00:00:00.000Z',
        data: {
          activityId: 'dk_1',
          outcome: 'answered',
          supportAnswer: 'supporter',
          followUp: null,
          note: null,
          manual: true,
          actorName: null,
          actorUserId: null,
        },
      },
      {
        type: 'TEXT',
        date: '2026-05-10T12:00:00.000Z',
        data: {
          activityId: 'tx_1',
          respondedAt: null,
          optedOutAt: null,
          note: null,
          manual: false,
          outreachId: null,
        },
      },
      {
        type: 'ROBOCALL',
        date: '2026-05-10T06:00:00.000Z',
        data: {
          activityId: 'rc_1',
          answeredAt: null,
          voicemailLeftAt: null,
          note: null,
          manual: false,
          outreachId: null,
        },
      },
      {
        type: 'OUTREACH',
        date: '2026-05-10T00:00:00.000Z',
        data: {
          activityId: 1,
          outreachType: 'text',
          attributionSource: 'segmentDerived',
        },
      },
    ]
    setContext({
      isElectedOfficial: false,
      isWinContext: true,
      selectedPersonId: 'p_42',
      selectedPerson: { activities },
    })

    expect(() => render(<PersonOverlay />)).not.toThrow()

    expect(screen.getByText('Activity Feed')).toBeInTheDocument()
    expect(screen.getByText(/door knock: answered/i)).toBeInTheDocument()
    expect(screen.getByText('Text')).toBeInTheDocument()
    expect(screen.getByText('Robocall')).toBeInTheDocument()
    expect(screen.getByText('Texted')).toBeInTheDocument()
  })

  it('shows the activities loading skeleton, not the empty state, on the first fetch', () => {
    // First fetch: hasActivities and hasNextPage both start false, same as
    // the true empty case. Without an isLoading guard, "Data not available."
    // would flash before the skeleton (or the real feed) ever gets a chance
    // to render.
    setContext({
      isElectedOfficial: false,
      isWinContext: true,
      selectedPersonId: 'p_42',
      selectedPerson: { isLoadingActivities: true },
    })

    render(<PersonOverlay />)

    expect(screen.getByText('Activity Feed')).toBeInTheDocument()
    expect(screen.queryByText('Data not available.')).not.toBeInTheDocument()
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0)
  })

  it('shows "View more" instead of the empty state when a page holds no rows but still has a next page', () => {
    // Older rows can still be behind the next page — the empty state must
    // not swallow the pagination affordance and strand them.
    const activities: ConstituentActivity[] = []
    const activitiesFetchNextPage = vi.fn()
    setContext({
      isElectedOfficial: false,
      isWinContext: true,
      selectedPersonId: 'p_42',
      selectedPerson: {
        activities,
        activitiesHasNextPage: true,
        activitiesFetchNextPage,
      },
    })

    render(<PersonOverlay />)

    expect(screen.queryByText('Data not available.')).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /view more/i }),
    ).toBeInTheDocument()
  })

  it('shows the empty state when the Win feed is empty', () => {
    setContext({
      isElectedOfficial: false,
      isWinContext: true,
      selectedPersonId: 'p_42',
      selectedPerson: { activities: [] },
    })

    render(<PersonOverlay />)

    expect(screen.getByText('Data not available.')).toBeInTheDocument()
  })

  it('keeps rendering stale rows (not the empty state) on a failed background refetch', () => {
    // useInfiniteQuery keeps prior successful data on a failed refetch, so
    // activities can be non-empty while isErrorActivities is true. A failed
    // background refetch must not blank an already-populated feed — the
    // renderer keeps showing the stale rows.
    const activities: ConstituentActivity[] = [
      {
        type: 'OUTREACH',
        date: '2026-05-10T00:00:00.000Z',
        data: {
          activityId: 1,
          outreachType: 'text',
          attributionSource: 'segmentDerived',
        },
      },
    ]
    setContext({
      isElectedOfficial: false,
      isWinContext: true,
      selectedPersonId: 'p_42',
      selectedPerson: { activities, isErrorActivities: true },
    })

    render(<PersonOverlay />)

    expect(screen.getByText('Texted')).toBeInTheDocument()
    expect(screen.queryByText('Data not available.')).not.toBeInTheDocument()
  })

  it('hides the Win Activity Feed when not in Win context', () => {
    const activities: ConstituentActivity[] = [
      {
        type: 'OUTREACH',
        date: '2026-05-10T00:00:00.000Z',
        data: {
          activityId: 1,
          outreachType: 'text',
          attributionSource: 'segmentDerived',
        },
      },
    ]
    setContext({
      isElectedOfficial: false,
      isWinContext: false,
      selectedPerson: { activities },
    })

    render(<PersonOverlay />)

    expect(screen.queryByText('Activity Feed')).not.toBeInTheDocument()
    expect(screen.queryByText('Texted')).not.toBeInTheDocument()
  })

  it('paginates the Win outreach timeline via View more', async () => {
    const user = userEvent.setup()
    const activitiesFetchNextPage = vi.fn()
    const activities: ConstituentActivity[] = [
      {
        type: 'OUTREACH',
        date: '2026-05-10T00:00:00.000Z',
        data: {
          activityId: 1,
          outreachType: 'phoneBanking',
          attributionSource: 'segmentDerived',
        },
      },
    ]
    setContext({
      isElectedOfficial: false,
      isWinContext: true,
      selectedPerson: {
        activities,
        activitiesHasNextPage: true,
        activitiesFetchNextPage,
      },
    })

    render(<PersonOverlay />)

    expect(screen.getByText('Called')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /view more/i }))
    expect(activitiesFetchNextPage).toHaveBeenCalledTimes(1)
  })

  describe('the voter-file card is Win-only', () => {
    // The three rows Serve used to carry were a support status it can never
    // set (gp-api rejects the write for an `eo-` org) plus registration and
    // turnout propensity — an official does not ask whether a constituent
    // votes or how reliably. With nothing left to put in it, the card is not
    // rendered at all rather than shown empty.
    it('serve renders no voter-file card, whatever the record carries', () => {
      setContext({
        isElectedOfficial: true,
        selectedPerson: { person: makePerson({ supportStatus: 'supporter' }) },
      })

      render(<PersonOverlay />)

      for (const label of [
        'Voter Demographics',
        'Constituent Demographics',
        'Support Status',
        'Registered Voter',
        'Registered to vote',
        'Voter Status',
        'Turnout likelihood',
        'Political Party',
      ]) {
        expect(screen.queryByText(label)).not.toBeInTheDocument()
      }

      // The personal-profile card below it is untouched on both surfaces.
      expect(screen.getByText('Demographic Information')).toBeInTheDocument()
    })

    it('win keeps the card, its wording, and all three rows', () => {
      setContext({
        isElectedOfficial: false,
        selectedPerson: { person: makePerson({ supportStatus: 'supporter' }) },
      })

      render(<PersonOverlay />)

      expect(screen.getByText('Voter Demographics')).toBeInTheDocument()
      expect(screen.getByText('Registered Voter')).toBeInTheDocument()
      expect(screen.getByText('Voter Status')).toBeInTheDocument()
      expect(screen.getByText('Political Party')).toBeInTheDocument()
      // ENG-10836: the StatusRow carries support on Win, not this card.
      expect(screen.queryByText('Support Status')).not.toBeInTheDocument()
    })

    it('marks both turnout rows when the voter has already voted', () => {
      setContext({
        isElectedOfficial: false,
        selectedPerson: {
          person: makePerson({
            voterStatus: 'Unreliable',
            earlyVoteStatus: null,
            voted: true,
          }),
        },
      })

      render(<PersonOverlay />)

      expect(screen.getByText('Unreliable (Already voted)')).toBeInTheDocument()
      // No score to qualify still says so, rather than dropping the row.
      expect(screen.getByText('Unknown (Already voted)')).toBeInTheDocument()
    })

    it('leaves the turnout rows alone when the voter has not voted', () => {
      setContext({
        isElectedOfficial: false,
        selectedPerson: {
          person: makePerson({
            voterStatus: 'Unreliable',
            earlyVoteStatus: 'Likely',
            voted: false,
          }),
        },
      })

      render(<PersonOverlay />)

      expect(screen.getByText('Unreliable')).toBeInTheDocument()
      expect(screen.getByText('Likely')).toBeInTheDocument()
      expect(screen.queryByText(/Already voted/)).not.toBeInTheDocument()
    })

    it('labels a new contact Not in your voter file, on the record and its Registered Voter row', () => {
      setContext({
        isElectedOfficial: false,
        selectedPerson: {
          person: makePerson({ isNewContact: true, registeredVoter: null }),
        },
      })

      render(<PersonOverlay />)

      expect(screen.getAllByText('Not in your voter file')).toHaveLength(2)
      expect(
        within(screen.getByText('Registered Voter').parentElement!).getByText(
          'Not in your voter file',
        ),
      ).toBeInTheDocument()
    })

    it('reads a voter as before', () => {
      setContext({
        isElectedOfficial: false,
        selectedPerson: { person: makePerson({ registeredVoter: 'Yes' }) },
      })

      render(<PersonOverlay />)

      expect(
        screen.queryByText('Not in your voter file'),
      ).not.toBeInTheDocument()
    })

    it('labels a resident sign-up on either product, next to the new-contact badge', () => {
      // A resident is not a new contact: they are often an L2 voter, so the
      // two badges say different things and neither replaces the other.
      setContext({
        isElectedOfficial: true,
        selectedPerson: {
          person: makePerson({
            source: 'residentSignup',
            isNewContact: false,
          }),
        },
      })

      render(<PersonOverlay />)

      expect(screen.getByText('Signed up themselves')).toBeInTheDocument()
      expect(
        screen.queryByText('Not in your voter file'),
      ).not.toBeInTheDocument()
    })

    it('leaves a voter file record unlabelled', () => {
      setContext({
        isElectedOfficial: true,
        selectedPerson: { person: makePerson({ source: 'l2' }) },
      })

      render(<PersonOverlay />)

      expect(screen.queryByText('Signed up themselves')).not.toBeInTheDocument()
    })

    it('never labels a new contact on Serve', () => {
      setContext({
        isElectedOfficial: true,
        selectedPerson: { person: makePerson({ isNewContact: true }) },
      })

      render(<PersonOverlay />)

      expect(
        screen.queryByText('Not in your voter file'),
      ).not.toBeInTheDocument()
    })
  })

  describe('Import contacts', () => {
    const flagOn = (key: string) => ({
      ready: true,
      on: key === 'serve-import-contacts',
    })

    it('swaps in the imported Contact Information card on Serve with the flag on', () => {
      mockedUseFlagOn.mockImplementation(flagOn)
      setContext({ isElectedOfficial: true })

      render(<PersonOverlay />)

      expect(
        screen.getByTestId('imported-contact-information-stub'),
      ).toHaveTextContent('p_1')
    })

    it('swaps in the imported card on a Pro Win campaign, keeping the voter-file card', () => {
      mockedUseFlagOn.mockImplementation(flagOn)
      mockCampaign.current = { isPro: true }
      setContext({ isElectedOfficial: false, isWinContext: true })

      render(<PersonOverlay />)

      expect(
        screen.getByTestId('imported-contact-information-stub'),
      ).toHaveAttribute('data-is-win', 'true')
      expect(screen.getByText('Voter Demographics')).toBeInTheDocument()
      expect(screen.getByTestId('status-row-stub')).toBeInTheDocument()
    })

    it("keeps today's card on a Win campaign without Pro", () => {
      mockedUseFlagOn.mockImplementation(flagOn)
      setContext({ isElectedOfficial: false, isWinContext: true })

      render(<PersonOverlay />)

      expect(
        screen.queryByTestId('imported-contact-information-stub'),
      ).not.toBeInTheDocument()
      expect(screen.getByText('Cell Phone Number')).toBeInTheDocument()
    })

    it("keeps today's card on Win with the flag off", () => {
      mockCampaign.current = { isPro: true }
      setContext({ isElectedOfficial: false, isWinContext: true })

      render(<PersonOverlay />)

      expect(
        screen.queryByTestId('imported-contact-information-stub'),
      ).not.toBeInTheDocument()
    })

    it("keeps today's card on Serve with the flag off", () => {
      setContext({ isElectedOfficial: true })

      render(<PersonOverlay />)

      expect(
        screen.queryByTestId('imported-contact-information-stub'),
      ).not.toBeInTheDocument()
    })

    it('renders an import entry in the activity feed, linked to its upload', () => {
      mockedUseFlagOn.mockReturnValue({ ready: true, on: true })
      setContext({
        isElectedOfficial: true,
        selectedPerson: {
          activities: [
            {
              type: 'CONTACT_IMPORT',
              date: '2026-10-29T15:41:00.000Z',
              data: {
                activityId: 'row-1',
                uploadId: 'upload-1',
                uploadName: 'Newsletter, Oct 2026',
                isNewPerson: false,
                isFirstImport: true,
                suppliedFields: ['email', 'landline'],
                changedFields: [],
                manual: false,
                actorName: null,
                actorUserId: null,
              },
            },
          ],
        },
      })

      render(<PersonOverlay />)

      expect(screen.getByText('Email and landline added')).toBeInTheDocument()
      expect(
        screen.getByRole('link', {
          name: 'Imported from Newsletter, Oct 2026.',
        }),
      ).toHaveAttribute('href', '/dashboard/contacts/uploads/upload-1')
    })

    it("renders an import entry in a Win campaign's activity feed", () => {
      mockedUseFlagOn.mockImplementation(flagOn)
      mockCampaign.current = { isPro: true }
      mockedUseWinVoterContext.mockReturnValue({ isWin: true, isReady: true })
      setContext({
        isElectedOfficial: false,
        isWinContext: true,
        selectedPerson: {
          activities: [
            {
              type: 'CONTACT_IMPORT',
              date: '2026-10-29T15:41:00.000Z',
              data: {
                activityId: 'row-1',
                uploadId: 'upload-1',
                uploadName: 'Newsletter, Oct 2026',
                isNewPerson: true,
                isFirstImport: true,
                suppliedFields: ['email'],
                changedFields: [],
                manual: false,
                actorName: null,
                actorUserId: null,
              },
            },
          ],
        },
      })

      render(<PersonOverlay />)

      expect(screen.getByText('Email added')).toBeInTheDocument()
      expect(
        screen.getByRole('link', {
          name: 'Added as a new person from Newsletter, Oct 2026.',
        }),
      ).toHaveAttribute('href', '/dashboard/contacts/uploads/upload-1')
    })
  })

  describe('ENG-10836 status row', () => {
    // StatusRow is mocked above (own suite: StatusRow.test.tsx) — this only
    // asserts PersonOverlay mounts it unconditionally (it self-gates) with
    // the right person and hidePoliticalParty.
    it('mounts the status row for the currently selected person', () => {
      setContext({ isElectedOfficial: false, selectedPersonId: 'p_1' })

      render(<PersonOverlay />)

      const stub = screen.getByTestId('status-row-stub')
      expect(stub).toHaveTextContent('p_1')
      expect(stub).toHaveAttribute('data-hide-political-party', 'false')

      const followUpStub = screen.getByTestId('follow-up-row-stub')
      expect(followUpStub).toHaveTextContent('p_1')
      expect(followUpStub).toHaveAttribute('data-is-serve', 'false')
    })

    it('passes hidePoliticalParty=true for Serve (elected official) records', () => {
      setContext({ isElectedOfficial: true })

      render(<PersonOverlay />)

      expect(screen.getByTestId('status-row-stub')).toHaveAttribute(
        'data-hide-political-party',
        'true',
      )
    })
  })

  describe('ENG-10698 Contact Viewed', () => {
    it('fires the Win-mode Contact Viewed event once per person open', () => {
      setContext({ selectedPersonId: 'p_7', isWinContext: true })

      render(<PersonOverlay />)

      expect(trackEvent).toHaveBeenCalledWith(EVENTS.VoterData.ContactViewed)
      expect(
        vi
          .mocked(trackEvent)
          .mock.calls.filter(
            ([event]) => event === EVENTS.VoterData.ContactViewed,
          ),
      ).toHaveLength(1)
    })

    it('fires the Serve-mode Contact Viewed event when not in Win context', () => {
      setContext({ selectedPersonId: 'p_8', isWinContext: false })

      render(<PersonOverlay />)

      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.ConstituentData.ContactViewed,
        { onCivicPanel: false },
      )
    })

    it('does not fire Contact Viewed until the win context is ready', () => {
      setContext({ isWinContext: true, isWinContextReady: false })

      render(<PersonOverlay />)

      expect(trackEvent).not.toHaveBeenCalledWith(
        EVENTS.VoterData.ContactViewed,
      )
    })
  })

  describe('ENG-10698 new feed entry types', () => {
    const newTypeActivities: ConstituentActivity[] = [
      {
        type: 'DOOR_KNOCK',
        date: '2026-05-11T00:00:00.000Z',
        data: {
          activityId: 'dk_1',
          outcome: 'answered',
          supportAnswer: 'supporter',
          followUp: null,
          note: 'Left a flyer',
          manual: true,
          actorName: null,
          actorUserId: null,
        },
      },
      {
        type: 'TEXT',
        date: '2026-05-10T12:00:00.000Z',
        data: {
          activityId: 'tx_1',
          respondedAt: '2026-05-10T13:00:00.000Z',
          optedOutAt: null,
          note: null,
          manual: false,
          outreachId: 5,
        },
      },
      {
        type: 'ROBOCALL',
        date: '2026-05-10T06:00:00.000Z',
        data: {
          activityId: 'rc_1',
          answeredAt: null,
          voicemailLeftAt: '2026-05-10T06:05:00.000Z',
          note: null,
          manual: false,
          outreachId: null,
        },
      },
    ]

    it('renders DOOR_KNOCK/TEXT/ROBOCALL entries (with a manual badge)', () => {
      setContext({
        isElectedOfficial: false,
        isWinContext: true,
        selectedPersonId: 'p_42',
        selectedPerson: { activities: newTypeActivities },
      })

      render(<PersonOverlay />)

      expect(screen.getByText(/door knock: answered/i)).toBeInTheDocument()
      expect(screen.getByText(/support: supporter/i)).toBeInTheDocument()
      expect(screen.getByText('Left a flyer')).toBeInTheDocument()
      expect(screen.getByText('Text')).toBeInTheDocument()
      expect(screen.getByText('Robocall')).toBeInTheDocument()
      // Manual badge only on the hand-logged door knock, not the
      // system-recorded text/robocall rows.
      expect(screen.getAllByText('Manual')).toHaveLength(1)
      expect(
        screen.getByRole('link', { name: /view outreach/i }),
      ).toBeInTheDocument()
    })

    it('shows real feed content (not the empty state) for a page containing only new entry types', () => {
      const doorKnockOnly: ConstituentActivity[] = [newTypeActivities[0]!]
      setContext({
        isElectedOfficial: false,
        isWinContext: true,
        selectedPersonId: 'p_42',
        selectedPerson: { activities: doorKnockOnly },
      })

      render(<PersonOverlay />)

      expect(screen.queryByText('Data not available.')).not.toBeInTheDocument()
      expect(screen.getByText('Left a flyer')).toBeInTheDocument()
    })
  })

  describe('ENG-10835 STATUS_CHANGE entries', () => {
    const statusChangeActivities: ConstituentActivity[] = [
      {
        type: 'STATUS_CHANGE',
        date: '2026-07-20T10:00:00.000Z',
        data: {
          activityId: 'sce_1',
          field: 'support_status',
          fromLabel: 'Support unknown',
          toLabel: 'Supporter',
          actorName: 'Jane Staffer',
          actorUserId: 7,
          source: 'manual',
        },
      },
    ]

    it('renders a STATUS_CHANGE entry in the Win context', () => {
      setContext({
        isElectedOfficial: false,
        isWinContext: true,
        selectedPersonId: 'p_42',
        selectedPerson: { activities: statusChangeActivities },
      })

      render(<PersonOverlay />)

      expect(screen.getByText('Support Status updated')).toBeInTheDocument()
      expect(
        screen.getByText(
          "Jane Staffer changed Support Status from 'Support unknown' to 'Supporter'",
        ),
      ).toBeInTheDocument()
    })

    const followUpActivities: ConstituentActivity[] = [
      {
        type: 'STATUS_CHANGE',
        date: '2026-09-18T15:30:00.000Z',
        data: {
          activityId: 'sce_2',
          field: 'follow_up',
          fromLabel: 'No',
          toLabel: 'Yes',
          actorName: 'Jane Staffer',
          actorUserId: 7,
          source: 'phone_banking',
        },
      },
    ]

    it('renders a follow-up STATUS_CHANGE entry in the Serve context', () => {
      // Serve's feed is behind its own flag; the Win branch needs no flag.
      mockedUseFlagOn.mockReturnValue({ ready: true, on: true })
      setContext({
        isElectedOfficial: true,
        isWinContext: false,
        selectedPersonId: 'p_42',
        selectedPerson: { activities: followUpActivities },
      })

      render(<PersonOverlay />)

      expect(screen.getByText('Follow-up updated')).toBeInTheDocument()
      expect(
        screen.getByText("Jane Staffer changed Follow-up from 'No' to 'Yes'"),
      ).toBeInTheDocument()
    })

    it('never renders a follow-up entry in the Win context', () => {
      setContext({
        isElectedOfficial: false,
        isWinContext: true,
        selectedPersonId: 'p_42',
        selectedPerson: { activities: followUpActivities },
      })

      render(<PersonOverlay />)

      expect(screen.queryByText('Follow-up updated')).not.toBeInTheDocument()
    })

    it('never renders a STATUS_CHANGE entry outside the Win context, even if the feed returned one', () => {
      setContext({
        isElectedOfficial: true,
        isWinContext: false,
        selectedPersonId: 'p_42',
        selectedPerson: { activities: statusChangeActivities },
      })

      render(<PersonOverlay />)

      expect(
        screen.queryByText('Support Status updated'),
      ).not.toBeInTheDocument()
    })
  })

  // What a voter told a Win canvasser shows on their record, behind Win's
  // own capture flag, the way a constituent's does behind Serve's.
  describe('what they told us, on Win', () => {
    beforeEach(() => {
      testQueryClient.clear()
      api.mock('GET /v1/constituent-feedback', {
        status: 200,
        data: {
          feedback: [
            {
              id: 'feedback-1',
              personId: 'p_1',
              occurredAt: new Date('2026-09-25T00:00:00.000Z'),
              channel: 'door_knock',
              transcript: 'She wants the bond spent on the roads.',
              issues: [
                {
                  id: 'issue-road-bond',
                  position: 0,
                  issueLabel: 'Road bond',
                  stance: 'supports',
                  desiredOutcome: 'Spend it on the roads',
                },
              ],
              extractionStatus: 'extracted',
              confirmedAt: new Date('2026-09-25T00:00:01.000Z'),
              outreachId: 7,
              actorName: 'Kamal Al Sawafi',
              tags: [],
            },
          ],
        },
      })
      mockedUseWinVoterContext.mockReturnValue({ isWin: true, isReady: true })
      setContext({
        isElectedOfficial: false,
        isWinContext: true,
        selectedPersonId: 'p_1',
      })
    })

    it('shows the section when issue-capture is on', async () => {
      mockedUseFlagOn.mockImplementation((key) => ({
        ready: true,
        on: key === 'issue-capture',
      }))

      render(<PersonOverlay />)

      expect(await screen.findByText('What they told us')).toBeInTheDocument()
      expect(screen.getByText('Road bond')).toBeInTheDocument()
    })

    // One conversation can name several issues, each with where the person
    // stands on it and what they want.
    it('lists each issue a conversation named', async () => {
      mockedUseFlagOn.mockImplementation((key) => ({
        ready: true,
        on: key === 'issue-capture',
      }))
      api.mock('GET /v1/constituent-feedback', {
        status: 200,
        data: {
          feedback: [
            {
              id: 'feedback-1',
              personId: 'p_1',
              occurredAt: new Date('2026-09-25T00:00:00.000Z'),
              channel: 'door_knock',
              transcript: 'Wants the bond spent on roads, and the park lit.',
              issues: [
                {
                  id: 'issue-road-bond',
                  position: 0,
                  issueLabel: 'Road bond',
                  stance: 'supports',
                  desiredOutcome: 'Spend it on the roads',
                },
                {
                  id: 'issue-park-lighting',
                  position: 1,
                  issueLabel: 'Park lighting',
                  stance: 'opposes',
                  desiredOutcome: null,
                },
              ],
              extractionStatus: 'extracted',
              confirmedAt: new Date('2026-09-25T00:00:01.000Z'),
              outreachId: 7,
              actorName: 'Kamal Al Sawafi',
              tags: [],
            },
          ],
        },
      })

      render(<PersonOverlay />)

      const issues = await screen.findByRole('list', { name: 'Issues' })
      const items = within(issues).getAllByRole('listitem')
      expect(items.map((item) => item.textContent)).toEqual([
        'Road bond· For itWants: Spend it on the roads',
        'Park lighting· Against it',
      ])
    })

    it('lists the tags a memo carries', async () => {
      mockedUseFlagOn.mockImplementation((key) => ({
        ready: true,
        on: key === 'issue-capture',
      }))
      api.mock('GET /v1/constituent-feedback', {
        status: 200,
        data: {
          feedback: [
            {
              id: 'feedback-1',
              personId: 'p_1',
              occurredAt: new Date('2026-09-25T00:00:00.000Z'),
              channel: 'door_knock',
              transcript: 'She wants the bond spent on the roads.',
              issues: [
                {
                  id: 'issue-road-bond',
                  position: 0,
                  issueLabel: 'Road bond',
                  stance: 'supports',
                  desiredOutcome: 'Spend it on the roads',
                },
              ],
              extractionStatus: 'extracted',
              confirmedAt: new Date('2026-09-25T00:00:01.000Z'),
              outreachId: 7,
              actorName: 'Kamal Al Sawafi',
              tags: [
                { id: 'tag-1', name: 'Road repair', status: 'accepted' },
                { id: 'tag-2', name: 'Taxes', status: 'accepted' },
              ],
            },
          ],
        },
      })

      render(<PersonOverlay />)

      const tags = await screen.findByRole('list', { name: 'Tags' })
      expect(
        within(tags)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['Road repair', 'Taxes'])
    })

    it('shows nothing when issue-capture is off', async () => {
      mockedUseFlagOn.mockReturnValue({ ready: true, on: false })

      render(<PersonOverlay />)

      // Long enough for the memo request to land had the section mounted.
      await expect(
        screen.findByText('What they told us', {}, { timeout: 500 }),
      ).rejects.toThrow()
      expect(screen.queryByText('Road bond')).not.toBeInTheDocument()
    })
  })
  describe('what they have told the office, on Serve', () => {
    const flagsOn = (...keys: string[]) =>
      mockedUseFlagOn.mockImplementation((key: string) => ({
        ready: true,
        on: keys.includes(key),
      }))
    const answers = {
      results: [
        {
          id: 'a1',
          source: 'text' as const,
          answer: 'yes' as const,
          priorityId: 'pri_1',
          priorityTitle: 'Safer streets near schools',
        },
        {
          id: 'a2',
          source: 'door_knocking' as const,
          answer: 'mixed' as const,
          priorityId: 'pri_2',
          priorityTitle: 'Pool hours',
        },
      ],
    }

    it('lists each priority they answered, with its answer and channel', async () => {
      flagsOn('serve-citizen-panels')
      api.mock('GET /v1/contact-engagement/:id/priority-answers', {
        status: 200,
        data: answers,
      })
      setContext({ isElectedOfficial: true })

      render(<PersonOverlay />)

      expect(await screen.findByText('Their answers')).toBeVisible()
      expect(
        screen.getByRole('link', { name: 'Safer streets near schools' }),
      ).toHaveAttribute('href', '/dashboard/priorities/pri_1')
      expect(screen.getByText(/^For it/)).toBeInTheDocument()
      expect(screen.queryByText(/^Yes/)).not.toBeInTheDocument()
      expect(screen.getByText(/By text/)).toBeInTheDocument()
      expect(screen.getByText(/At the door/)).toBeInTheDocument()
    })

    it('stays out of the card until they have answered something', async () => {
      flagsOn('serve-citizen-panels')
      let asked = false
      api.mock('GET /v1/contact-engagement/:id/priority-answers', () => {
        asked = true
        return { status: 200, data: { results: [] } }
      })
      setContext({ isElectedOfficial: true })

      render(<PersonOverlay />)
      await waitFor(() => expect(asked).toBe(true))

      await screen.findByText('Address')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(screen.queryByText('Their answers')).not.toBeInTheDocument()
    })

    it('never asks on a Win contact card', async () => {
      flagsOn('serve-citizen-panels')
      let asked = false
      api.mock('GET /v1/contact-engagement/:id/priority-answers', () => {
        asked = true
        return { status: 200, data: answers }
      })
      setContext({ isElectedOfficial: false })

      render(<PersonOverlay />)

      await screen.findByText('Address')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(asked).toBe(false)
      expect(screen.queryByText('Their answers')).not.toBeInTheDocument()
    })

    it('stays out of the card with the civic panel flag off', async () => {
      flagsOn()
      let asked = false
      api.mock('GET /v1/contact-engagement/:id/priority-answers', () => {
        asked = true
        return { status: 200, data: answers }
      })
      setContext({ isElectedOfficial: true })

      render(<PersonOverlay />)

      await screen.findByText('Address')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(asked).toBe(false)
    })

    it('says plainly that no poll issues have come in', () => {
      flagsOn('serve-contacts-activities-and-issues')
      setContext({ isElectedOfficial: true })

      render(<PersonOverlay />)

      expect(screen.getByText('Top Issues')).toBeInTheDocument()
      expect(screen.getByText('No issues from your polls yet.')).toBeVisible()
      expect(screen.queryAllByText('Data not available.')).toHaveLength(1)
    })
  })
})

describe('<PersonCardSheet>', () => {
  beforeEach(() => {
    mockCampaign.current = null
    mockedUseContactsTable.mockReset()
    // Opened by personId, the sheet must never reach for the contacts table.
    mockedUseContactsTable.mockImplementation(() => {
      throw new Error(
        'useContactsTable must be used within ContactsTableProvider',
      )
    })
    mockedUseFlagOn.mockReset()
    mockedUseFlagOn.mockReturnValue({ ready: true, on: false })
    vi.mocked(useElectedOffice).mockReset()
    vi.mocked(useElectedOffice).mockReturnValue({
      data: null,
    } as unknown as ReturnType<typeof useElectedOffice>)
    vi.mocked(trackEvent).mockClear()
  })

  const setCard = (personId: string) => {
    const card = setContext({
      selectedPersonId: personId,
    }).currentlySelectedPerson
    vi.mocked(usePersonCard).mockReturnValue({
      ...card,
      person: makePerson({ id: personId }),
    })
    mockedUseContactsTable.mockImplementation(() => {
      throw new Error(
        'useContactsTable must be used within ContactsTableProvider',
      )
    })
  }

  it('opens the full record for a personId on Win, with the status row and the activity feed', () => {
    vi.mocked(useElectedOffice).mockReturnValue({
      data: null,
    } as unknown as ReturnType<typeof useElectedOffice>)
    setCard('p_9')
    mockedUseWinVoterContext.mockReturnValue({ isWin: true, isReady: true })

    render(<PersonCardSheet personId="p_9" onClose={vi.fn()} />)

    expect(vi.mocked(usePersonCard)).toHaveBeenCalledWith('p_9')
    expect(screen.getByTestId('status-row-stub')).toHaveAttribute(
      'data-hide-political-party',
      'false',
    )
    expect(screen.getByText('Activity Feed')).toBeInTheDocument()
  })

  it('hides the status row on Serve, as the contacts page does', () => {
    vi.mocked(useElectedOffice).mockReturnValue({
      data: { id: 'eo_1' },
    } as unknown as ReturnType<typeof useElectedOffice>)
    setCard('p_10')
    mockedUseWinVoterContext.mockReturnValue({ isWin: false, isReady: true })

    render(<PersonCardSheet personId="p_10" onClose={vi.fn()} />)

    expect(screen.getByTestId('status-row-stub')).toHaveAttribute(
      'data-hide-political-party',
      'true',
    )
  })

  it('is closed without a personId', () => {
    setCard('p_11')
    mockedUseWinVoterContext.mockReturnValue({ isWin: true, isReady: true })

    render(<PersonCardSheet personId={null} onClose={vi.fn()} />)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
