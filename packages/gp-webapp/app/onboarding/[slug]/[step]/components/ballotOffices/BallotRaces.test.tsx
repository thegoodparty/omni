import { FetchError } from 'ofetch'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import BallotRaces, { findMissingSavedOffice } from './BallotRaces'
import type { Campaign } from 'helpers/types'
import { clientRequest } from 'gpApi/typed-request'
import { useSnackbar } from 'helpers/useSnackbar'
import type { Race } from './types'

const mockUpdateCampaign = vi.fn().mockResolvedValue({})
const mockErrorSnackbar = vi.fn()

vi.mock('app/onboarding/shared/ajaxActions', () => ({
  createCampaignWithOffice: vi.fn(),
  onboardingStep: vi.fn(),
  updateCampaign: (...args: unknown[]) => mockUpdateCampaign(...args),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

const useQueryMock = vi.fn(() => ({
  isPending: false,
  data: {
    sortedRaces: [] as Race[],
    fuse: { search: () => [] as { item: Race }[] },
  },
}))

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => useQueryMock(),
}))

vi.mock('gpApi/typed-request', () => ({
  clientRequest: vi.fn().mockResolvedValue({ data: {}, ok: true }),
}))

const mockReportClientError = vi.hoisted(() => vi.fn())
vi.mock('@shared/observability/reportClientError', () => ({
  reportClientError: mockReportClientError,
}))
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: vi.fn(),
}))

vi.mock('./CantFindRaceModal', () => ({
  default: ({
    onSaveCustomOffice,
  }: {
    onSaveCustomOffice: (campaign: Campaign, customPositionName: string) => void
  }) => (
    <button
      data-testid="save-custom-office"
      onClick={() =>
        onSaveCustomOffice(
          {
            details: {
              city: 'Austin',
              district: '2',
              electionDate: '2026-11-03',
              officeTermLength: '4 years',
              state: 'TX',
            },
          } as unknown as Campaign,
          'School Board',
        )
      }
    >
      Save custom office
    </button>
  ),
}))

const campaign = {
  id: 1,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
  slug: 'test-campaign',
  isActive: true,
  isDemo: false,
  data: {},
  details: {
    zip: '78701',
    raceId: 'race-1',
    electionId: 'elec-1',
  },
  vendorTsData: {},
  userId: 1,
  canDownloadFederal: false,
  completedTaskIds: [],
  hasFreeTextsOffer: false,
} as Campaign

beforeEach(() => {
  mockUpdateCampaign.mockClear()
  mockErrorSnackbar.mockReset()
  vi.mocked(clientRequest).mockReset()
  vi.mocked(clientRequest).mockResolvedValue({
    data: {},
    ok: true,
    status: 200,
    headers: new Headers(),
  } as any)
  vi.mocked(useSnackbar).mockReturnValue({
    errorSnackbar: mockErrorSnackbar,
    successSnackbar: vi.fn(),
    displaySnackbar: vi.fn(),
  } as any)
  useQueryMock.mockReturnValue({
    isPending: false,
    data: {
      sortedRaces: [] as Race[],
      fuse: { search: () => [] as { item: Race }[] },
    },
  })
})

describe('BallotRaces', () => {
  it('sends campaign details and patches org with customPositionName when saving custom office', async () => {
    vi.doMock('./RaceCard', () => ({
      default: () => null,
    }))

    render(
      <BallotRaces
        campaign={campaign}
        onSelect={vi.fn()}
        zip="78701"
        selectedOffice={false}
      />,
    )

    fireEvent.click(screen.getByText("I don't see my office"))
    fireEvent.click(screen.getByTestId('save-custom-office'))

    await waitFor(() => {
      expect(mockUpdateCampaign).toHaveBeenCalledWith(
        expect.arrayContaining([
          { key: 'details.raceId', value: null },
          { key: 'details.electionId', value: null },
          { key: 'details.city', value: 'Austin' },
          { key: 'details.state', value: 'TX' },
        ]),
      )
    })

    await waitFor(() => {
      expect(clientRequest).toHaveBeenCalledWith(
        'PATCH /v1/organizations/:slug',
        {
          slug: 'campaign-1',
          customPositionName: 'School Board',
        },
      )
    })
  })

  it('loads the selected race details via /race-by-position and calls onSelect with full shape', async () => {
    const leanRace: Race = {
      id: 'race-1',
      brPositionId: 'br-pos-123',
      position: { id: 'pos-1', name: 'Mayor' },
      election: { id: 'elec-1', electionDay: '2026-11-03' },
    }

    const fullRace: Race = {
      id: 'br-original-id',
      brPositionId: 'br-pos-123',
      position: {
        id: 'pos-1',
        name: 'Mayor',
        partisanType: 'partisan',
        electionFrequencies: [{ frequency: 4 }],
      },
      election: {
        id: 'elec-1',
        electionDay: '2026-11-03',
        primaryElectionDate: '2026-03-03',
      },
      filingPeriods: [{ startOn: '2026-01-01', endOn: '2026-02-01' }],
    }

    useQueryMock.mockReturnValue({
      isPending: false,
      data: {
        sortedRaces: [leanRace],
        fuse: { search: () => [{ item: leanRace }] },
      },
    })

    vi.mocked(clientRequest).mockResolvedValueOnce({
      data: fullRace,
      ok: true,
      status: 200,
      headers: new Headers(),
    } as any)

    const onSelect = vi.fn()

    render(
      <BallotRaces
        campaign={campaign}
        onSelect={onSelect}
        zip="78701"
        selectedOffice={false}
      />,
    )

    fireEvent.click(screen.getByText('Mayor'))

    await waitFor(() => {
      expect(clientRequest).toHaveBeenCalledWith(
        'GET /v1/elections/race-by-position',
        {
          brPositionId: 'br-pos-123',
          zip: '78701',
          electionDate: '2026-11-03',
        },
      )
    })

    await waitFor(() => {
      expect(onSelect).toHaveBeenCalledWith(
        expect.objectContaining({
          // After loading details, id is the BallotReady race hash from
          // /race-by-position (no longer overridden by the lean row's id).
          id: 'br-original-id',
          brPositionId: 'br-pos-123',
          filingPeriods: [{ startOn: '2026-01-01', endOn: '2026-02-01' }],
          position: expect.objectContaining({ partisanType: 'partisan' }),
        }),
      )
    })
  })

  it('shows an error snackbar and does not call onSelect when loading details errors', async () => {
    const leanRace: Race = {
      id: 'race-1',
      brPositionId: 'br-pos-123',
      position: { id: 'pos-1', name: 'Mayor' },
      election: { id: 'elec-1', electionDay: '2026-11-03' },
    }

    useQueryMock.mockReturnValue({
      isPending: false,
      data: {
        sortedRaces: [leanRace],
        fuse: { search: () => [{ item: leanRace }] },
      },
    })

    vi.mocked(clientRequest).mockRejectedValueOnce(new Error('boom'))

    const onSelect = vi.fn()

    render(
      <BallotRaces
        campaign={campaign}
        onSelect={onSelect}
        zip="78701"
        selectedOffice={false}
      />,
    )

    fireEvent.click(screen.getByText('Mayor'))

    await waitFor(() => {
      expect(mockErrorSnackbar).toHaveBeenCalledWith(
        'Could not load office details. Please try again.',
      )
    })
    // A transient failure keeps the retry message and is reported as not stale.
    expect(mockReportClientError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        context: 'onboarding.ballotRaces.fetchRaceDetails',
        stale: false,
      }),
    )

    expect(onSelect).not.toHaveBeenCalled()
  })
  it('shows an error snackbar and does not call onSelect when loading details errors (404: the race left BallotReady)', async () => {
    const leanRace: Race = {
      id: 'race-1',
      brPositionId: 'br-pos-123',
      position: { id: 'pos-1', name: 'Mayor' },
      election: { id: 'elec-1', electionDay: '2026-11-03' },
    }

    useQueryMock.mockReturnValue({
      isPending: false,
      data: {
        sortedRaces: [leanRace],
        fuse: { search: () => [{ item: leanRace }] },
      },
    })

    vi.mocked(clientRequest).mockRejectedValueOnce(
      Object.assign(new FetchError('Not Found'), { status: 404 }),
    )

    const onSelect = vi.fn()

    render(
      <BallotRaces
        campaign={campaign}
        onSelect={onSelect}
        zip="78701"
        selectedOffice={false}
      />,
    )

    fireEvent.click(screen.getByText('Mayor'))

    await waitFor(() => {
      expect(mockErrorSnackbar).toHaveBeenCalledWith(
        'This office isn\'t available right now. Pick another, or choose "I don\'t see my office".',
      )
    })
    // The failure reaches Faro with what is needed to find the stale row.
    expect(mockReportClientError).toHaveBeenCalledWith(
      expect.any(FetchError),
      expect.objectContaining({
        context: 'onboarding.ballotRaces.fetchRaceDetails',
        stale: true,
      }),
    )

    expect(onSelect).not.toHaveBeenCalled()
  })

  it('pre-highlights the matching card via the (brPositionId, electionDay) composite when selectedOffice has only the persisted enrichment', async () => {
    // OfficeStep now hands a "lean persisted" selectedOffice (no `position`,
    // no top-level Race shape — just `id`, `election.electionDay`, and
    // `brPositionId`). matchesSelected has to use the composite path; the
    // id-fallback would miss because lean list rows carry the ZipToPosition
    // UUID on `id` while the persisted shape carries the BR race hash there.
    const mayor: Race = {
      id: 'zip-to-pos-uuid-1',
      brPositionId: 'br-pos-mayor',
      position: { id: 'pos-1', name: 'Mayor' },
      election: { id: 'elec-1', electionDay: '2026-11-03' },
    }
    const councilSeat1: Race = {
      id: 'zip-to-pos-uuid-2',
      brPositionId: 'br-pos-council',
      position: { id: 'pos-2', name: 'Council Seat 1' },
      election: { id: 'elec-1', electionDay: '2026-11-03' },
    }

    useQueryMock.mockReturnValue({
      isPending: false,
      data: {
        sortedRaces: [mayor, councilSeat1],
        fuse: {
          search: () => [{ item: mayor }, { item: councilSeat1 }],
        },
      },
    })

    render(
      <BallotRaces
        campaign={campaign}
        onSelect={vi.fn()}
        zip="78701"
        selectedOffice={{
          id: 'br-race-hash-1',
          election: { id: 'elec-1', electionDay: '2026-11-03' },
          brPositionId: 'br-pos-mayor',
        }}
      />,
    )

    const mayorCard = screen.getByText('Mayor').closest('div[class*="border"]')
    const councilCard = screen
      .getByText('Council Seat 1')
      .closest('div[class*="border"]')

    expect(mayorCard?.className).toContain('border-black')
    expect(councilCard?.className).not.toContain('border-black')
  })

  describe('a saved office the list no longer offers', () => {
    // Pinned, since the saved race's date is judged against today.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    // As in production, each side carries its own kind of position id: the
    // list has BallotReady's (`brPositionId`) and the elections-db one
    // (`positionId`); the campaign stores only the elections-db one.
    const council2028: Race = {
      id: 'zip-to-pos-uuid-2028',
      brPositionId: 'Z2lkOi8vYmFsbG90LWZhY3RvcnkvUG9zaXRpb24vMTIz',
      brHashId: 'br-race-hash-2028',
      positionId: 'elections-db-position-council-4',
      position: { id: 'pos-4', name: 'City Council - District 4' },
      election: { id: 'elec-2028', electionDay: '2028-11-07' },
    }
    const mayor: Race = {
      id: 'zip-to-pos-uuid-mayor',
      brPositionId: 'Z2lkOi8vYmFsbG90LWZhY3RvcnkvUG9zaXRpb24vOTk5',
      brHashId: 'br-race-hash-mayor',
      positionId: 'elections-db-position-mayor',
      position: { id: 'pos-1', name: 'Mayor' },
      election: { id: 'elec-1', electionDay: '2026-11-03' },
    }

    // A campaign on the 2027 race, which BallotReady moved to 2028.
    const savedCampaign = (
      overrides: { raceId?: string; electionDate?: string } = {},
    ) =>
      ({
        ...campaign,
        details: {
          ...campaign.details,
          raceId: 'br-race-hash-2027',
          electionDate: '2027-11-02',
          ...overrides,
        },
        organization: { positionId: 'elections-db-position-council-4' },
      }) as unknown as Campaign
    const selectedFrom = (c: Campaign) => ({
      id: c.details?.raceId ?? undefined,
      election: { id: 'elec', electionDay: c.details?.electionDate },
      brPositionId:
        (c as { organization?: { positionId?: string } }).organization
          ?.positionId ?? undefined,
    })

    const listRaces = (races: Race[]) =>
      useQueryMock.mockReturnValue({
        isPending: false,
        data: {
          sortedRaces: races,
          fuse: { search: () => races.map((item) => ({ item })) },
        },
      })

    const renderPicker = (
      c: Campaign,
      props: { zip?: string; level?: string } = {},
    ) =>
      render(
        <BallotRaces
          campaign={c}
          onSelect={vi.fn()}
          zip={props.zip ?? '78701'}
          level={props.level}
          selectedOffice={selectedFrom(c)}
        />,
      )

    it('only judges saved races inside the list window', () => {
      const now = new Date('2026-12-16T12:00:00Z')
      const at = (electionDay: string) =>
        findMissingSavedOffice(
          [mayor],
          { raceId: 'br-race-hash-2027', electionDay, positionId: 'x' },
          now,
        )
      expect(at('2026-12-15')).toBeNull()
      expect(at('2026-12-16')).toEqual({ replacement: null })
      expect(at('2029-12-16')).toEqual({ replacement: null })
      expect(at('2029-12-17')).toBeNull()
    })

    it('stays quiet when the saved race is listed, though its position ids differ', () => {
      listRaces([mayor, council2028])

      renderPicker(
        savedCampaign({
          raceId: 'br-race-hash-2028',
          electionDate: '2028-11-07',
        }),
      )

      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    it('stays quiet for a legacy raceId that is the listed row id', () => {
      listRaces([mayor, council2028])

      renderPicker(
        savedCampaign({
          raceId: council2028.id,
          electionDate: '2028-11-07',
        }),
      )

      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    it('says so and offers the same office on its new date', async () => {
      listRaces([mayor, council2028])
      vi.mocked(clientRequest).mockResolvedValueOnce({
        data: { ...council2028, id: 'br-race-hash-2028' },
        ok: true,
        status: 200,
        headers: new Headers(),
      } as any)
      const onSelect = vi.fn()
      const c = savedCampaign()

      render(
        <BallotRaces
          campaign={c}
          onSelect={onSelect}
          zip="78701"
          selectedOffice={selectedFrom(c)}
        />,
      )

      expect(
        screen.getByText(/your saved office is no longer listed/i),
      ).toBeInTheDocument()
      const notice = screen.getByRole('status')
      expect(notice.textContent).toContain('City Council - District 4')
      expect(notice.textContent).toContain('2028')

      fireEvent.click(screen.getByRole('button', { name: /select it/i }))

      await waitFor(() => {
        expect(onSelect).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'br-race-hash-2028' }),
        )
      })
    })

    it('still says so when no race for the same office is listed', () => {
      listRaces([mayor])

      renderPicker(savedCampaign())

      expect(
        screen.getByText(/your saved office is no longer listed/i),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: /select it/i }),
      ).not.toBeInTheDocument()
    })

    it('stays quiet for a saved race whose election has already passed', () => {
      // The list only offers future races, so a past one is never in it: the
      // election took place, it was not moved or cancelled.
      listRaces([mayor, council2028])

      renderPicker(savedCampaign({ electionDate: '2024-11-05' }))

      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    it('stays quiet when the list predates brHashId', () => {
      const { brHashId: _a, ...mayorOld } = mayor
      const { brHashId: _b, ...councilOld } = council2028
      listRaces([mayorOld as Race, councilOld as Race])

      renderPicker(savedCampaign())

      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    it('stays quiet for a search outside the campaign ZIP or level', () => {
      listRaces([mayor])

      const { unmount } = renderPicker(savedCampaign(), { zip: '10001' })
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      unmount()

      renderPicker(savedCampaign(), { level: 'CITY' })
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })
  })
})
