import { FetchError } from 'ofetch'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { OfficeSelectionStep } from './OfficeSelectionStep'
import { clientFetch } from 'gpApi/clientFetch'
import { clientRequest } from 'gpApi/typed-request'
import { useSnackbar } from 'helpers/useSnackbar'

vi.mock('gpApi/clientFetch', () => ({
  clientFetch: vi.fn(),
}))

vi.mock('gpApi/typed-request', () => ({
  clientRequest: vi.fn(),
}))

const mockReportClientError = vi.hoisted(() => vi.fn())
vi.mock('@shared/observability/reportClientError', () => ({
  reportClientError: mockReportClientError,
}))
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: vi.fn(),
}))

const mockClientFetch = vi.mocked(clientFetch)
const mockClientRequest = vi.mocked(clientRequest)
const mockErrorSnackbar = vi.fn()

const sampleRace = (overrides: Record<string, unknown> = {}) => ({
  id: 'race-1',
  brPositionId: 'br-pos-1',
  position: {
    id: 'pos-1',
    name: /city council election date/i,
    level: 'local',
    state: 'WY',
    electionFrequencies: [{ frequency: 4 }],
  },
  election: {
    id: 'elec-1',
    electionDay: '2026-11-03',
    state: 'WY',
  },
  filingPeriods: [{ startOn: '2026-01-01', endOn: '2026-06-01' }],
  city: 'Cheyenne',
  ...overrides,
})

// A filter chip is labelled "<bucket> (<count>)". Anchoring on that shape keeps
// the match off the race rows, which are radios too and repeat the office name.
const chip = (label: string) => new RegExp(`^${label} \\(\\d+\\)$`, 'i')

const renderStep = (
  props: Partial<React.ComponentProps<typeof OfficeSelectionStep>> = {},
) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const merged = {
    zip: undefined,
    selected: undefined,
    onZipChange: vi.fn(),
    onSelect: vi.fn(),
    onCantFindOffice: vi.fn(),
    ...props,
  }
  return {
    ...merged,
    ...render(
      <QueryClientProvider client={queryClient}>
        <OfficeSelectionStep {...merged} />
      </QueryClientProvider>,
    ),
  }
}

describe('OfficeSelectionStep', () => {
  beforeEach(() => {
    mockClientFetch.mockReset()
    mockClientRequest.mockReset()
    mockErrorSnackbar.mockReset()
    vi.mocked(useSnackbar).mockReturnValue({
      errorSnackbar: mockErrorSnackbar,
      successSnackbar: vi.fn(),
      displaySnackbar: vi.fn(),
    })
  })

  it('keeps the search disabled until a 5-digit zip is entered', () => {
    renderStep()

    const searchButton = screen.getByRole('button', { name: /search/i })
    expect(searchButton).toBeDisabled()

    const zipInput = screen.getByLabelText(/zip code/i)
    fireEvent.change(zipInput, { target: { value: '8200' } })
    expect(searchButton).toBeDisabled()

    fireEvent.change(zipInput, { target: { value: '82001' } })
    expect(searchButton).toBeEnabled()
  })

  it('strips non-digits from the zip input', () => {
    renderStep()
    const zipInput = screen.getByLabelText(/zip code/i) as HTMLInputElement
    fireEvent.change(zipInput, { target: { value: '8a2b0c0d1' } })
    expect(zipInput.value).toBe('82001')
  })

  it('fetches and renders races for the submitted zip', async () => {
    mockClientFetch.mockResolvedValueOnce({
      data: [sampleRace()],
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)

    const { onZipChange } = renderStep()

    fireEvent.change(screen.getByLabelText(/zip code/i), {
      target: { value: '82001' },
    })
    fireEvent.click(screen.getByRole('button', { name: /search/i }))

    await waitFor(() => {
      expect(mockClientFetch).toHaveBeenCalledTimes(1)
    })
    expect(onZipChange).toHaveBeenCalledWith('82001')

    await waitFor(() => {
      expect(
        screen.getByRole('radio', { name: /city council election date/i }),
      ).toBeInTheDocument()
    })
  })

  // A lower-chamber race used to match no bucket and land in `Other`, which is
  // deprioritized, so state-house candidates could not filter to their own seat.
  it.each([
    ['California State Assembly - District 15', 'State Assembly'],
    ['Texas House of Representatives - District 3', 'State House'],
    ['Virginia House of Delegates - District 7', 'House of Delegates'],
    ['New Jersey General Assembly - District 2', 'State Assembly'],
  ])('files %s under its own chamber filter', async (positionName, label) => {
    mockClientFetch.mockResolvedValueOnce({
      data: [
        sampleRace({
          id: 'race-lower',
          position: {
            id: 'pos-lower',
            name: positionName,
            level: 'state',
            state: 'CA',
            electionFrequencies: [{ frequency: 2 }],
          },
        }),
      ],
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)

    renderStep()

    fireEvent.change(screen.getByLabelText(/zip code/i), {
      target: { value: '94523' },
    })
    fireEvent.click(screen.getByRole('button', { name: /search/i }))

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: chip(label) })).toBeVisible()
    })
    expect(
      screen.queryByRole('radio', { name: chip('Other') }),
    ).not.toBeInTheDocument()
  })

  // The state-chamber buckets match on position name, and a congressional seat
  // is named "U.S. House of Representatives - …", so it must not be swept into
  // a state-chamber filter.
  it.each([
    'U.S. House of Representatives - Wyoming At-Large Congressional District',
    'Aleutians East Borough Assembly - Seat A',
  ])('keeps %s out of the state-chamber filters', async (positionName) => {
    mockClientFetch.mockResolvedValueOnce({
      data: [
        sampleRace({
          id: 'race-not-lower',
          position: {
            id: 'pos-not-lower',
            name: positionName,
            level: 'federal',
            state: 'WY',
            electionFrequencies: [{ frequency: 2 }],
          },
        }),
      ],
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)

    renderStep()

    fireEvent.change(screen.getByLabelText(/zip code/i), {
      target: { value: '82001' },
    })
    fireEvent.click(screen.getByRole('button', { name: /search/i }))

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: chip('Other') })).toBeVisible()
    })
    for (const label of ['State House', 'State Assembly', 'House of Delegates'])
      expect(
        screen.queryByRole('radio', { name: chip(label) }),
      ).not.toBeInTheDocument()
  })

  it('selects the race optimistically and forwards full details after loading details', async () => {
    mockClientFetch.mockResolvedValueOnce({
      data: [sampleRace()],
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)

    mockClientRequest.mockResolvedValueOnce({
      data: {
        id: 'race-server',
        brPositionId: 'br-pos-1',
        position: {
          id: 'pos-1',
          name: 'City Council',
          level: 'local',
          state: 'WY',
          partisanType: 'partisan',
          hasPrimary: true,
          electionFrequencies: [{ frequency: 4 }],
        },
        election: {
          id: 'elec-1',
          electionDay: '2026-11-03',
          state: 'WY',
          primaryElectionDate: '2026-08-04',
          primaryElectionId: 'prim-elec-1',
        },
        filingPeriods: [{ startOn: '2026-01-01', endOn: '2026-06-01' }],
        city: 'Cheyenne',
      },
      ok: true,
      status: 200,
      headers: new Headers(),
    } as unknown as Awaited<ReturnType<typeof clientRequest>>)

    const { onSelect } = renderStep()
    fireEvent.change(screen.getByLabelText(/zip code/i), {
      target: { value: '82001' },
    })
    fireEvent.click(screen.getByRole('button', { name: /search/i }))

    const raceButton = await screen.findByRole('radio', {
      name: /city council election date/i,
    })
    fireEvent.click(raceButton)

    // Optimistic select fires synchronously with the click — no await.
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ raceId: 'race-1' }),
    )

    await waitFor(() => {
      expect(mockClientRequest).toHaveBeenCalledWith(
        'GET /v1/elections/race-by-position',
        {
          brPositionId: 'br-pos-1',
          zip: '82001',
          electionDate: '2026-11-03',
        },
      )
    })

    await waitFor(() => {
      expect(onSelect).toHaveBeenLastCalledWith(
        expect.objectContaining({
          // After loading details, raceId is the BallotReady race hash returned by
          // /race-by-position (no longer overridden by the lean search row's id).
          // positionId prefers brPositionId to stay aligned with `rowKey` so the
          // radio's selected key matches the row's key after loading details.
          raceId: 'race-server',
          positionId: 'br-pos-1',
          positionName: 'City Council',
          officeTermLength: '4 years',
          electionDay: '2026-11-03',
          electionId: 'elec-1',
          partisanType: 'partisan',
          hasPrimary: true,
          primaryElectionDate: '2026-08-04',
          primaryElectionId: 'prim-elec-1',
          filingPeriodsStart: '2026-01-01',
          filingPeriodsEnd: '2026-06-01',
        }),
      )
    })
  })

  it('signals loading details via onLoadingDetailsChange across the request lifecycle', async () => {
    mockClientFetch.mockResolvedValueOnce({
      data: [sampleRace()],
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)

    let resolveDetails: (value: unknown) => void = () => undefined
    mockClientRequest.mockImplementationOnce(
      () =>
        new Promise<unknown>((resolve) => {
          resolveDetails = resolve
        }) as ReturnType<typeof clientRequest>,
    )

    const onLoadingDetailsChange = vi.fn()
    renderStep({ onLoadingDetailsChange })
    fireEvent.change(screen.getByLabelText(/zip code/i), {
      target: { value: '82001' },
    })
    fireEvent.click(screen.getByRole('button', { name: /search/i }))

    const raceButton = await screen.findByRole('radio', {
      name: /city council election date/i,
    })
    fireEvent.click(raceButton)

    await waitFor(() => {
      expect(onLoadingDetailsChange).toHaveBeenCalledWith(true)
    })

    resolveDetails({
      data: {
        id: 'race-server',
        brPositionId: 'br-pos-1',
        position: {
          id: 'pos-1',
          name: 'City Council',
          electionFrequencies: [{ frequency: 4 }],
        },
        election: { id: 'elec-1', electionDay: '2026-11-03' },
      },
      ok: true,
      status: 200,
      headers: new Headers(),
    })

    await waitFor(() => {
      expect(onLoadingDetailsChange).toHaveBeenLastCalledWith(false)
    })
  })

  it('reverts the optimistic selection and signals an error when loading details fails', async () => {
    mockClientFetch.mockResolvedValueOnce({
      data: [sampleRace()],
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)

    mockClientRequest.mockRejectedValueOnce(new Error('boom'))

    const onSelect = vi.fn()
    renderStep({ onSelect })
    fireEvent.change(screen.getByLabelText(/zip code/i), {
      target: { value: '82001' },
    })
    fireEvent.click(screen.getByRole('button', { name: /search/i }))

    const raceButton = await screen.findByRole('radio', {
      name: /city council election date/i,
    })
    onSelect.mockClear()
    fireEvent.click(raceButton)

    // Optimistic select fires immediately so the radio reflects the click.
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ raceId: 'race-1' }),
    )

    await waitFor(() => {
      expect(mockErrorSnackbar).toHaveBeenCalledWith(
        'Could not load office details. Please try again.',
      )
    })
    // A transient failure keeps the retry message and is reported as not stale.
    expect(mockReportClientError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        context: 'onboarding.officeSelection.fetchRaceDetails',
        stale: false,
      }),
    )

    // A details failure rolls the selection back.
    expect(onSelect).toHaveBeenLastCalledWith(undefined)
  })
  it('reverts the optimistic selection and signals an error when loading details fails (404: the race left BallotReady)', async () => {
    mockClientFetch.mockResolvedValueOnce({
      data: [sampleRace()],
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)

    mockClientRequest.mockRejectedValueOnce(
      Object.assign(new FetchError('Not Found'), { status: 404 }),
    )

    const onSelect = vi.fn()
    renderStep({ onSelect })
    fireEvent.change(screen.getByLabelText(/zip code/i), {
      target: { value: '82001' },
    })
    fireEvent.click(screen.getByRole('button', { name: /search/i }))

    const raceButton = await screen.findByRole('radio', {
      name: /city council election date/i,
    })
    onSelect.mockClear()
    fireEvent.click(raceButton)

    // Optimistic select fires immediately so the radio reflects the click.
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ raceId: 'race-1' }),
    )

    await waitFor(() => {
      expect(mockErrorSnackbar).toHaveBeenCalledWith(
        'This office isn\'t available right now. Pick another, or choose "I don\'t see my office".',
      )
    })
    // The failure reaches Faro with what is needed to find the stale row.
    expect(mockReportClientError).toHaveBeenCalledWith(
      expect.any(FetchError),
      expect.objectContaining({
        context: 'onboarding.officeSelection.fetchRaceDetails',
        stale: true,
      }),
    )

    // A details failure rolls the selection back.
    expect(onSelect).toHaveBeenLastCalledWith(undefined)
  })

  it('hides "I don\'t see my office" until results are showing', async () => {
    mockClientFetch.mockResolvedValueOnce({
      data: [sampleRace()],
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)

    const { onCantFindOffice } = renderStep()
    expect(
      screen.queryByRole('button', { name: /i don't see my office/i }),
    ).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/zip code/i), {
      target: { value: '82001' },
    })
    fireEvent.click(screen.getByRole('button', { name: /search/i }))

    const cantFindButton = await screen.findByRole('button', {
      name: /i don't see my office/i,
    })
    fireEvent.click(cantFindButton)
    expect(onCantFindOffice).toHaveBeenCalledTimes(1)
  })

  it('shows an empty state until a search has been run', () => {
    renderStep()
    expect(screen.getByText(/enter your zip code/i)).toBeInTheDocument()
  })

  it('pre-highlights the matching radio when mounted with a persisted selected office', async () => {
    // selectedRowKey(selected) must equal rowKey(race) for the lean list row
    // to render checked on first render — covers the page-reload restore path
    // for campaigns saved in the new BR-hash format.
    mockClientFetch.mockResolvedValueOnce({
      data: [
        sampleRace(),
        sampleRace({
          id: 'race-2',
          brPositionId: 'br-pos-2',
          position: {
            id: 'pos-2',
            name: /mayor election date/i,
            level: 'local',
            state: 'WY',
            electionFrequencies: [{ frequency: 4 }],
            partisanType: 'nonpartisan',
          },
        }),
      ],
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)

    renderStep({
      zip: '82001',
      selected: {
        raceId: 'persisted-br-hash',
        positionId: 'br-pos-2',
        positionName: 'Mayor',
        electionDay: '2026-11-03',
        partisanType: 'nonpartisan',
      },
    })

    const mayorRadio = await screen.findByRole('radio', {
      name: /mayor election date/i,
    })
    const councilRadio = await screen.findByRole('radio', {
      name: /city council election date/i,
    })

    expect(mayorRadio).toBeChecked()
    expect(councilRadio).not.toBeChecked()
  })
})

// Regression: election-api returns duplicate Race rows for a single position on
// the same election date (a stale + fresh BallotReady PositionElection, only one
// disabled upstream). They differ ONLY by `race.id`. The picker must key rows by
// that unique id so both display, the role pills still filter, and selecting one
// duplicate highlights exactly that row. Real example: zip 28806, Asheville.
describe('OfficeSelectionStep — duplicate races on the same date (zip 28806)', () => {
  const duplicatedRace = (id: string, brPositionId: string, name: string) => ({
    id,
    brPositionId,
    position: { id: brPositionId, name, level: 'City', state: 'NC' },
    election: { id: 'elec-general', electionDay: '2026-11-03', state: 'NC' },
    filingPeriods: [{ startOn: '2026-01-01', endOn: '2026-06-01' }],
    city: 'Asheville',
    isPrimary: false,
    isRunoff: false,
  })

  // Two Mayor rows share (brPositionId, electionDay); they differ only by id.
  const RACES_28806 = [
    duplicatedRace('race-council', 'br-council', 'Asheville City Council'),
    duplicatedRace('race-mayor-a', 'br-mayor', 'Asheville City Mayor'),
    duplicatedRace('race-mayor-b', 'br-mayor', 'Asheville City Mayor'),
    duplicatedRace('race-sheriff', 'br-sheriff', 'Buncombe County Sheriff'),
  ]

  // The office list is a RadioGroup labelled "Available offices"; the filter
  // pills are a SEPARATE radiogroup. Scope office queries to the list so the
  // "Mayor (1)"/"Sheriff (1)" pills aren't mistaken for office rows.
  const officeList = () =>
    within(screen.getByRole('radiogroup', { name: /available offices/i }))

  const searchZip = () => {
    fireEvent.change(screen.getByLabelText(/zip code/i), {
      target: { value: '28806' },
    })
    fireEvent.click(screen.getByRole('button', { name: /search/i }))
  }

  beforeEach(() => {
    mockClientFetch.mockResolvedValue({
      data: RACES_28806,
      ok: true,
    } as unknown as Awaited<ReturnType<typeof clientFetch>>)
  })

  it('renders both duplicate rows for the same office and date', async () => {
    renderStep()
    searchZip()
    await screen.findByRole('radio', {
      name: /Asheville City Council/i,
    })
    expect(
      officeList().getAllByRole('radio', { name: /Asheville City Mayor/i }),
    ).toHaveLength(2)
    expect(officeList().getAllByRole('radio')).toHaveLength(4)
  })

  it('filters the office list down when a role pill is selected', async () => {
    renderStep()
    searchZip()
    await screen.findByRole('radio', {
      name: /Asheville City Council/i,
    })

    fireEvent.click(
      screen.getByRole('radio', { name: /^City Council \(\s*1\s*\)/i }),
    )

    await waitFor(() => {
      expect(officeList().getAllByRole('radio')).toHaveLength(1)
    })
    expect(
      officeList().getByRole('radio', { name: /Asheville City Council/i }),
    ).toBeInTheDocument()
    expect(
      officeList().queryByRole('radio', { name: /Mayor/i }),
    ).not.toBeInTheDocument()
  })

  it('highlights only the clicked duplicate row, not its twin', async () => {
    mockClientRequest.mockResolvedValueOnce({
      data: {
        id: 'race-server-hash',
        brPositionId: 'br-mayor',
        position: { id: 'br-mayor', name: 'Asheville City Mayor' },
        election: { id: 'elec-general', electionDay: '2026-11-03' },
      },
      ok: true,
      status: 200,
      headers: new Headers(),
    } as unknown as Awaited<ReturnType<typeof clientRequest>>)

    renderStep()
    searchZip()
    await screen.findByRole('radio', {
      name: /Asheville City Council/i,
    })

    const mayorRows = officeList().getAllByRole('radio', {
      name: /Asheville City Mayor/i,
    })
    expect(mayorRows).toHaveLength(2)
    const [firstMayor, secondMayor] = mayorRows as [HTMLElement, HTMLElement]
    fireEvent.click(firstMayor)

    await waitFor(() => expect(firstMayor).toBeChecked())
    expect(secondMayor).not.toBeChecked()
  })
})
