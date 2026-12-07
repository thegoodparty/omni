import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import ListsIndex from './ListsIndex'
import { useContactsTable } from '../ContactsTableProvider'
import { useListRowDetail } from './useListRowDetail'
import { useDuplicateList } from './useDuplicateList'

vi.mock('../ContactsTableProvider', () => ({
  useContactsTable: vi.fn(),
}))
vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))
vi.mock('./useListRowDetail', () => ({
  useListRowDetail: vi.fn(),
}))
vi.mock('./useDuplicateList', () => ({
  useDuplicateList: vi.fn(),
}))
const openChannelPicker = vi.fn()
vi.mock('../shared/channelPicker/ChannelPickerProvider', () => ({
  useOpenChannelPicker: () => openChannelPicker,
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'test-org' }),
}))
// Each ListCard mounts DeleteListDialog unconditionally (closed by default)
// — it calls useSnackbar()/useOrganization() on every render regardless of
// `open`, so both need a mock here even though no test in this file exercises
// the dialog's submit path (ListDetailSheet.test.tsx already covers it).
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({
    successSnackbar: vi.fn(),
    errorSnackbar: vi.fn(),
    displaySnackbar: vi.fn(),
  }),
}))

const mockedUseContactsTable = vi.mocked(useContactsTable)
const mockedUseListRowDetail = vi.mocked(useListRowDetail)
const mockedUseDuplicateList = vi.mocked(useDuplicateList)

const selectList = vi.fn()
const editList = vi.fn()

const setContext = (
  overrides: Partial<ReturnType<typeof useContactsTable>> = {},
) => {
  mockedUseContactsTable.mockReturnValue({
    customSegments: [],
    isWinContext: true,
    isWinContextReady: true,
    canUseProFeatures: true,
    selectList,
    editList,
    ...overrides,
  } as unknown as ReturnType<typeof useContactsTable>)
}

beforeEach(() => {
  vi.clearAllMocks()
  api.mock('GET /v1/contacts/stats', {
    status: 200,
    data: {
      districtId: 'district-1',
      updatedAt: '2026-07-17T00:00:00.000Z',
      totalConstituents: 85696,
      totalConstituentsWithCellPhone: 60000,
      districtPopulation: null,
      buckets: {
        age: [],
        homeowner: [],
        education: [],
        presenceOfChildren: [],
        estimatedIncomeRange: [],
      },
    },
  })
  mockedUseListRowDetail.mockReturnValue({
    peopleCount: 250,
    lastOutreach: undefined,
    isLoading: false,
    isError: false,
    isGated: false,
  })
  mockedUseDuplicateList.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof useDuplicateList>)
})

describe('ListsIndex — empty state', () => {
  it('renders a message when there are no saved lists yet', () => {
    setContext({ customSegments: [] })

    render(<ListsIndex />)

    expect(
      screen.getByText(/haven.t created any lists yet/i),
    ).toBeInTheDocument()
  })

  it('reads the Win vs Serve section title/subtitle from contactsLabels', () => {
    setContext({ isWinContext: false })

    render(<ListsIndex />)

    expect(
      screen.getByRole('heading', { name: 'Constituent Lists' }),
    ).toBeInTheDocument()
  })
})

describe('ListsIndex — the "All voters" universe row', () => {
  it('renders the universe row first with the district total and a Details action', async () => {
    setContext({ customSegments: [] })

    render(<ListsIndex />)

    expect(screen.getByText('All voters')).toBeInTheDocument()
    expect(await screen.findByText('85,696')).toBeInTheDocument()
    // ENG-10778 reverses the earlier deviation — the universe row now opens
    // a detail view like any saved list.
    expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument()
  })

  it('reads "All constituents" in Serve mode', () => {
    setContext({ isWinContext: false })

    render(<ListsIndex />)

    expect(screen.getByText('All constituents')).toBeInTheDocument()
  })

  // ENG-11792: a 200 whose body has no voter total used to reach this row's
  // `totalConstituents.toLocaleString()` and throw during render, which the
  // dashboard error boundary turned into a whole-page "Something went wrong".
  // The shared query parses the payload now, so the row takes its existing
  // error branch instead. This fails on the pre-fix head by throwing here.
  it('degrades to Unavailable (not a page-level throw) when the 200 body has no voter total', async () => {
    api.mock('GET /v1/contacts/stats', {
      status: 200,
      data: {
        districtId: 'district-1',
        totalConstituentsWithCellPhone: 9000,
        districtPopulation: null,
        buckets: {
          age: [],
          homeowner: [],
          education: [],
          presenceOfChildren: [],
          estimatedIncomeRange: [],
        },
      } as never,
    })
    setContext({ customSegments: [] })

    render(<ListsIndex />)

    expect(await screen.findByText('Unavailable')).toBeInTheDocument()
    expect(screen.getByText('All voters')).toBeInTheDocument()
  })
})

describe('ListsIndex — new contacts on the universe row', () => {
  const mockStatsWithNewContacts = (
    totalConstituents = 12694,
    newContactsCount = 214,
  ) =>
    api.mock('GET /v1/contacts/stats', {
      status: 200,
      data: {
        districtId: 'district-1',
        updatedAt: '2026-07-17T00:00:00.000Z',
        totalConstituents,
        totalConstituentsWithCellPhone: 9000,
        districtPopulation: null,
        newContactsCount,
        buckets: {
          age: [],
          homeowner: [],
          education: [],
          presenceOfChildren: [],
          estimatedIncomeRange: [],
        },
      },
    })

  it('names voters and new contacts apart on Win', async () => {
    mockStatsWithNewContacts()
    setContext({ customSegments: [] })

    render(<ListsIndex />)

    expect(
      await screen.findByText('12,480 voters, 214 new contacts added'),
    ).toBeInTheDocument()
    expect(screen.getByText('All voters and contacts')).toBeInTheDocument()
  })

  it('drops the voters half when every contact is new', async () => {
    mockStatsWithNewContacts(30, 30)
    setContext({ customSegments: [] })

    render(<ListsIndex />)

    expect(await screen.findByText('30 new contacts added')).toBeInTheDocument()
    expect(screen.queryByText(/0 voters/)).toBeNull()
  })

  it('keeps the total and title on Serve', async () => {
    mockStatsWithNewContacts()
    setContext({ isWinContext: false })

    render(<ListsIndex />)

    expect(await screen.findByText('12,694')).toBeInTheDocument()
    expect(screen.getByText('All constituents')).toBeInTheDocument()
  })
})

// ENG-10778: the universe row's Details CTA.
describe('ListsIndex — universe row Details', () => {
  it('selects the universe sentinel (shallow sheet navigation) when Details is clicked', async () => {
    setContext({ customSegments: [] })
    const user = userEvent.setup()

    render(<ListsIndex />)

    await user.click(screen.getByRole('button', { name: 'Details' }))

    expect(selectList).toHaveBeenCalledWith('all')
  })

  it('does not open the sheet for a non-pro user (upsell gate instead)', async () => {
    setContext({ customSegments: [], canUseProFeatures: false })
    const user = userEvent.setup()

    render(<ListsIndex />)

    await user.click(screen.getByRole('button', { name: 'Details' }))

    expect(selectList).not.toHaveBeenCalled()
  })
})

// ENG-10749: Serve outreach is deferred and /dashboard/outreach dead-ends
// for an eo- org, so the outreach affordance is Win-only across the index.
describe('ListsIndex — ENG-10749 Send outreach is Win-only', () => {
  it('shows Send outreach on the universe row and each list card for Win', () => {
    setContext({ customSegments: [{ id: 42, name: 'GOTV text list' }] })

    render(<ListsIndex />)

    expect(
      screen.getAllByRole('button', { name: 'Send outreach' }),
    ).toHaveLength(2)
  })

  // Send outreach opens the channel picker over the page (the prototype's
  // "Choose a channel" drawer); the universe row has no saved segment, so
  // it opens on the whole district.
  it('opens the channel picker on the universe from the universe row and on the list from a card', async () => {
    setContext({ customSegments: [{ id: 42, name: 'GOTV text list' }] })
    const user = userEvent.setup()

    render(<ListsIndex />)

    const buttons = screen.getAllByRole('button', { name: 'Send outreach' })
    await user.click(buttons[0]!)
    expect(openChannelPicker).toHaveBeenLastCalledWith({ kind: 'universe' })

    await user.click(buttons[1]!)
    expect(openChannelPicker).toHaveBeenLastCalledWith({
      kind: 'list',
      segment: expect.objectContaining({ id: 42 }),
    })
  })

  it('hides Send outreach everywhere for Serve while keeping Details, the count, and the options menu', () => {
    setContext({
      isWinContext: false,
      customSegments: [{ id: 42, name: 'Constituent list' }],
    })

    render(<ListsIndex />)

    expect(
      screen.queryByRole('button', { name: 'Send outreach' }),
    ).not.toBeInTheDocument()
    // The universe row and the list card both carry a Details CTA now
    // (ENG-10778).
    expect(screen.getAllByRole('button', { name: 'Details' })).toHaveLength(2)
    expect(
      screen.getByRole('button', { name: 'List options' }),
    ).toBeInTheDocument()
    expect(screen.getByText('250')).toBeInTheDocument()
  })

  it('renders no Send outreach while the mode is still resolving (no flash for Serve users)', () => {
    setContext({
      isWinContextReady: false,
      customSegments: [{ id: 42, name: 'GOTV text list' }],
    })

    render(<ListsIndex />)

    expect(
      screen.queryByRole('button', { name: 'Send outreach' }),
    ).not.toBeInTheDocument()
  })
})

// ENG-10767: the CRM list → outreach funnel entry event.
describe('ListsIndex — Send Outreach Clicked analytics', () => {
  it('fires with surface universeRow (no listId) from the universe row and surface listCard + listId from a card', async () => {
    setContext({ customSegments: [{ id: 42, name: 'GOTV text list' }] })
    const user = userEvent.setup()

    render(<ListsIndex />)

    const outreachButtons = screen.getAllByRole('button', {
      name: 'Send outreach',
    })
    await user.click(outreachButtons[0]!)
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.VoterData.SendOutreachClicked,
      { surface: 'universeRow' },
    )

    await user.click(outreachButtons[1]!)
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.VoterData.SendOutreachClicked,
      { listId: 42, surface: 'listCard' },
    )
  })
})

describe('ListsIndex — Details opens the detail sheet', () => {
  it('selects the list (shallow sheet navigation) when Details is clicked', async () => {
    setContext({
      customSegments: [{ id: 42, name: 'GOTV text list' }],
    })
    const user = userEvent.setup()

    render(<ListsIndex />)

    // Index 0 is the universe row's own Details button (ENG-10778); the
    // list card's is index 1.
    await user.click(screen.getAllByRole('button', { name: 'Details' })[1]!)

    expect(selectList).toHaveBeenCalledWith(42)
  })
})

describe('ListsIndex — card options menu', () => {
  it('shows Edit/Duplicate/Delete for an unlocked list', async () => {
    setContext({
      customSegments: [{ id: 42, name: 'GOTV text list' }],
    })
    const user = userEvent.setup()

    render(<ListsIndex />)

    await user.click(screen.getByRole('button', { name: 'List options' }))

    expect(screen.getByText('Edit')).toBeInTheDocument()
    expect(screen.getByText('Duplicate')).toBeInTheDocument()
    expect(screen.getByText('Delete')).toBeInTheDocument()
  })

  it('opens the wizard in edit mode on the whole segment, not just its id', async () => {
    const segment = { id: 42, name: 'GOTV text list' }
    setContext({ customSegments: [segment] })
    const user = userEvent.setup()

    render(<ListsIndex />)

    await user.click(screen.getByRole('button', { name: 'List options' }))
    await user.click(screen.getByText('Edit'))

    expect(editList).toHaveBeenCalledWith(segment)
  })

  it('shows "Duplicate to edit" and hides Delete for a locked list', async () => {
    setContext({
      customSegments: [
        {
          id: 43,
          name: 'Locked list',
          firstUsedForOutreachAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    })
    const user = userEvent.setup()

    render(<ListsIndex />)

    await user.click(screen.getByRole('button', { name: 'List options' }))

    expect(screen.getByText('Duplicate to edit')).toBeInTheDocument()
    expect(screen.queryByText('Edit')).not.toBeInTheDocument()
    expect(screen.queryByText('Delete')).not.toBeInTheDocument()
  })
})

describe('ListsIndex — count affordance', () => {
  it('renders the people count', () => {
    mockedUseListRowDetail.mockReturnValue({
      peopleCount: 10000,
      lastOutreach: undefined,
      isLoading: false,
      isError: false,
      isGated: false,
    })
    setContext({ customSegments: [{ id: 47, name: 'Exactly 10k list' }] })

    render(<ListsIndex />)

    expect(screen.getByText('10,000')).toBeInTheDocument()
  })
})

describe('ListsIndex — outreach subtitle', () => {
  it('shows "No outreach yet" when the list has never been used for outreach', () => {
    mockedUseListRowDetail.mockReturnValue({
      peopleCount: 100,
      lastOutreach: undefined,
      isLoading: false,
      isError: false,
      isGated: false,
    })
    setContext({ customSegments: [{ id: 44, name: 'Fresh list' }] })

    render(<ListsIndex />)

    expect(screen.getByText('No outreach yet')).toBeInTheDocument()
  })

  it('shows "Last outreach <date>" from outreachHistory[0] when present', () => {
    mockedUseListRowDetail.mockReturnValue({
      peopleCount: 100,
      lastOutreach: {
        id: 9,
        name: 'GOTV blast',
        outreachType: 'text',
        status: 'completed',
        date: new Date('2026-06-22T00:00:00.000Z'),
        createdAt: new Date('2026-06-22T00:00:00.000Z'),
      },
      isLoading: false,
      isError: false,
      isGated: false,
    })
    setContext({ customSegments: [{ id: 45, name: 'Texted list' }] })

    render(<ListsIndex />)

    expect(screen.getByText(/^Last outreach /)).toBeInTheDocument()
  })
})

// GET /v1/contacts/list-detail is pro-gated server-side, but the row fetched it
// on mount with no gate, so a non-pro user 400d on page load without touching
// anything. That was the whole [contacts] GET /v1/contacts/list-detail alert.
describe('ListsIndex — pro gating on saved-list rows', () => {
  it('does not enable the row detail fetch for a non-pro user', () => {
    setContext({
      customSegments: [{ id: 42, name: 'My list' }],
      canUseProFeatures: false,
    })

    render(<ListsIndex />)

    expect(mockedUseListRowDetail).toHaveBeenCalledWith(42, false)
  })

  it('enables the row detail fetch for a pro user', () => {
    setContext({
      customSegments: [{ id: 42, name: 'My list' }],
      canUseProFeatures: true,
    })

    render(<ListsIndex />)

    expect(mockedUseListRowDetail).toHaveBeenCalledWith(42, true)
  })

  it('does not open the sheet when a non-pro user clicks a row Details', async () => {
    setContext({
      customSegments: [{ id: 42, name: 'My list' }],
      canUseProFeatures: false,
    })
    const user = userEvent.setup()

    render(<ListsIndex />)

    // Two Details buttons render: the universe row first, then the saved list.
    const detailsButtons = screen.getAllByRole('button', { name: 'Details' })
    await user.click(detailsButtons[1]!)

    expect(selectList).not.toHaveBeenCalled()
  })

  it('opens the sheet when a pro user clicks a row Details', async () => {
    setContext({
      customSegments: [{ id: 42, name: 'My list' }],
      canUseProFeatures: true,
    })
    const user = userEvent.setup()

    render(<ListsIndex />)

    const detailsButtons = screen.getAllByRole('button', { name: 'Details' })
    await user.click(detailsButtons[1]!)

    expect(selectList).toHaveBeenCalledWith(42)
  })

  it('shows the Pro lock affordance instead of a bare dash when gated', () => {
    mockedUseListRowDetail.mockReturnValue({
      peopleCount: undefined,
      lastOutreach: undefined,
      isLoading: false,
      isError: false,
      isGated: true,
    })
    setContext({
      customSegments: [{ id: 42, name: 'My list' }],
      canUseProFeatures: false,
    })

    render(<ListsIndex />)

    expect(screen.getByText('Pro')).toBeInTheDocument()
    expect(
      screen.getByText('Upgrade to Pro to see outreach history'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument()
  })
})

// The panel's one list is the built-in Civic panel row. The audiences our
// code saved for its invites stay with the outreach that used them, out of
// the index, while a list the official saved shows as ever.
describe('ListsIndex — civic panel invite audiences', () => {
  it('leaves out the lists saved for a civic panel invite', () => {
    setContext({
      isWinContext: false,
      customSegments: [
        { id: 1, name: 'Civic panel invite', civicPanelInvite: true },
        { id: 2, name: 'Civic panel calls, batch 2', civicPanelInvite: true },
        { id: 3, name: 'Seniors downtown', civicPanelInvite: false },
        { id: 4, name: 'Your civic panel', civicPanelMember: true },
      ],
    })

    render(<ListsIndex />)

    expect(screen.getByText('Seniors downtown')).toBeInTheDocument()
    expect(screen.queryByText('Your civic panel')).not.toBeInTheDocument()
    expect(screen.queryByText('Civic panel invite')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Civic panel calls, batch 2'),
    ).not.toBeInTheDocument()
  })

  it('reads as empty when every saved list is an invite audience', () => {
    setContext({
      isWinContext: false,
      customSegments: [
        { id: 1, name: 'Civic panel invite', civicPanelInvite: true },
      ],
    })

    render(<ListsIndex />)

    expect(
      screen.getByText(/haven.t created any lists yet/i),
    ).toBeInTheDocument()
  })
})
