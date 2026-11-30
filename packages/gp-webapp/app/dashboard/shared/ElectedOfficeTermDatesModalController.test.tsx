import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import type { ElectedOffice } from 'gpApi/api-endpoints'

vi.mock('gpApi/typed-request', () => ({
  clientRequest: vi.fn(),
}))

vi.mock('@shared/observability/reportClientError', () => ({
  reportClientError: vi.fn(),
}))

vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({ errorSnackbar: vi.fn(), successSnackbar: vi.fn() }),
}))

let mockUserValue: [{ id: number } | null, () => void, boolean]
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => mockUserValue,
}))

let mockSelectedOrg: { electedOfficeId: string | null } | undefined
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => mockSelectedOrg,
}))

import { clientRequest } from 'gpApi/typed-request'
import { ElectedOfficeTermDatesModalController } from './ElectedOfficeTermDatesModalController'

const mockClientRequest = vi.mocked(clientRequest)
const TITLE = 'Add your term dates'

const office = (overrides: Partial<ElectedOffice>): ElectedOffice =>
  ({
    id: 'eo-1',
    swornInDate: null,
    electedDate: null,
    termStartDate: null,
    termEndDate: null,
    termLengthDays: null,
    isActive: false,
    party: null,
    pledgedAt: null,
    onboardingCompletedAt: null,
    ...overrides,
  }) as ElectedOffice

const mockMine = (offices: ElectedOffice[]): void => {
  mockClientRequest.mockResolvedValue({
    ok: true,
    status: 200,
    data: offices,
  } as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  mockUserValue = [{ id: 1 }, vi.fn(), false]
  // Default to the elected-office org that owns eo-1 being selected.
  mockSelectedOrg = { electedOfficeId: 'eo-1' }
})

describe('ElectedOfficeTermDatesModalController', () => {
  const COMPLETED = '2026-02-01T00:00:00.000Z'

  it('prompts a settled (onboarding-complete) office missing term dates', async () => {
    mockMine([
      office({
        id: 'eo-1',
        onboardingCompletedAt: COMPLETED,
        termStartDate: null,
        termEndDate: null,
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    expect(await screen.findByText(TITLE)).toBeInTheDocument()
  })

  it('prompts a settled office when only one term bound is missing', async () => {
    mockMine([
      office({
        id: 'eo-1',
        onboardingCompletedAt: COMPLETED,
        termStartDate: '2025-01-01',
        termEndDate: null,
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    expect(await screen.findByText(TITLE)).toBeInTheDocument()
  })

  it('does not prompt a genuine serve lead still mid-onboarding (no campaign)', async () => {
    // A net-new serve lead (no campaign) that hasn't completed onboarding has no
    // term dates yet but supplies them via the onboarding term-dates step;
    // prompting here would block the dashboard / double-prompt mid-flow.
    mockMine([
      office({
        id: 'eo-1',
        onboardingCompletedAt: null,
        campaignId: null,
        termStartDate: null,
        termEndDate: null,
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    await waitFor(() => expect(mockClientRequest).toHaveBeenCalled())
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('does not prompt a winner whose office is still mid-onboarding', async () => {
    // A Pro winner's office starts unfinished and gets its dates from Serve
    // onboarding's term step, where the dashboard sends them.
    mockMine([
      office({
        id: 'eo-1',
        onboardingCompletedAt: null,
        campaignId: 7,
        termStartDate: null,
        termEndDate: null,
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    await waitFor(() => expect(mockClientRequest).toHaveBeenCalled())
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('does not prompt a winner the day they finish the welcome', async () => {
    mockMine([
      office({
        id: 'eo-1',
        campaignId: 7,
        onboardingStep: 'warm-recap',
        onboardingCompletedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    await waitFor(() => expect(mockClientRequest).toHaveBeenCalled())
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('asks a winner who finished the welcome to confirm a prefilled term', async () => {
    mockMine([
      office({
        id: 'eo-1',
        campaignId: 7,
        onboardingStep: 'warm-recap',
        termStartDate: '2027-01-04',
        termEndDate: '2031-01-04',
        termConfirmedAt: null,
        onboardingCompletedAt: new Date(
          Date.now() - 25 * 60 * 60 * 1000,
        ).toISOString(),
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    expect(
      await screen.findByText('Confirm your term dates'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Confirm term dates' }),
    ).toBeInTheDocument()
  })

  it('stops asking once the winner has confirmed their term', async () => {
    mockMine([
      office({
        id: 'eo-1',
        campaignId: 7,
        onboardingStep: 'warm-recap',
        termStartDate: '2027-01-04',
        termEndDate: '2031-01-04',
        termConfirmedAt: '2026-12-01T00:00:00.000Z',
        onboardingCompletedAt: COMPLETED,
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    await waitFor(() => expect(mockClientRequest).toHaveBeenCalled())
    expect(
      screen.queryByText('Confirm your term dates'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('does not ask a winner who came through the stepper to confirm full dates', async () => {
    mockMine([
      office({
        id: 'eo-1',
        campaignId: 7,
        onboardingStep: 'pledge',
        termStartDate: '2027-01-04',
        termEndDate: '2031-01-04',
        onboardingCompletedAt: COMPLETED,
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    await waitFor(() => expect(mockClientRequest).toHaveBeenCalled())
    expect(
      screen.queryByText('Confirm your term dates'),
    ).not.toBeInTheDocument()
  })

  it('prompts a winner still missing a term date from the next day on', async () => {
    mockMine([
      office({
        id: 'eo-1',
        campaignId: 7,
        termStartDate: '2027-01-04',
        onboardingCompletedAt: new Date(
          Date.now() - 25 * 60 * 60 * 1000,
        ).toISOString(),
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    expect(await screen.findByText(TITLE)).toBeInTheDocument()
  })

  it('does not prompt when a settled office already has both term dates', async () => {
    mockMine([
      office({
        id: 'eo-1',
        onboardingCompletedAt: COMPLETED,
        termStartDate: '2025-01-01',
        termEndDate: '2029-01-01',
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    await waitFor(() => expect(mockClientRequest).toHaveBeenCalled())
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('does not prompt when the selected org is a campaign (no electedOfficeId)', async () => {
    // The user owns a settled office missing dates, but their currently selected
    // org is a campaign — the term-dates prompt belongs to the elected-office
    // org, so it must stay hidden here.
    mockSelectedOrg = { electedOfficeId: null }
    mockMine([
      office({
        id: 'eo-1',
        onboardingCompletedAt: COMPLETED,
        termStartDate: null,
        termEndDate: null,
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    await waitFor(() => expect(mockClientRequest).toHaveBeenCalled())
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('does not prompt when the selected org is a different office than the one missing dates', async () => {
    mockSelectedOrg = { electedOfficeId: 'eo-2' }
    mockMine([
      office({
        id: 'eo-1',
        onboardingCompletedAt: COMPLETED,
        termStartDate: null,
        termEndDate: null,
      }),
      office({
        id: 'eo-2',
        onboardingCompletedAt: COMPLETED,
        termStartDate: '2025-01-01',
        termEndDate: '2029-01-01',
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    await waitFor(() => expect(mockClientRequest).toHaveBeenCalled())
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('prompts the office matching the selected org when several offices are missing dates', async () => {
    mockSelectedOrg = { electedOfficeId: 'eo-2' }
    mockMine([
      office({
        id: 'eo-1',
        onboardingCompletedAt: COMPLETED,
        termStartDate: null,
        termEndDate: null,
      }),
      office({
        id: 'eo-2',
        onboardingCompletedAt: COMPLETED,
        termStartDate: null,
        termEndDate: null,
      }),
    ])

    render(<ElectedOfficeTermDatesModalController />)

    expect(await screen.findByText(TITLE)).toBeInTheDocument()
  })

  it('does not prompt a non-elected-office user (no offices)', async () => {
    mockMine([])

    render(<ElectedOfficeTermDatesModalController />)

    await waitFor(() => expect(mockClientRequest).toHaveBeenCalled())
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('does not fetch or prompt while the user is still loading', () => {
    mockUserValue = [null, vi.fn(), true]

    render(<ElectedOfficeTermDatesModalController />)

    expect(mockClientRequest).not.toHaveBeenCalled()
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })
})
