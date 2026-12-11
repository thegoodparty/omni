import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import PlanSections from './PlanSections'
import {
  buildPlanData,
  type ApiPressOutlet,
  type PlanInput,
} from './planContent'

const SECTION_STATE = { isGenerating: false, isError: false }

const makeInput = (
  pressOutletsFromApi: ApiPressOutlet[] | undefined,
): PlanInput => ({
  candidateName: 'Test Candidate',
  race: 'Test Office',
  district: '',
  city: '',
  state: 'CA',
  partisanType: 'nonpartisan',
  electionDateIso: '2026-11-03',
  filingDateStartIso: '2026-07-01',
  filingDateEndIso: '2026-08-07',
  winNumber: 1000,
  projectedTurnout: 2000,
  voterContactGoal: 5000,
  runningAgainst: [],
  customIssues: [],
  stances: [],
  hubspotIncumbent: null,
  filingFee: null,
  filingRequirementsText: null,
  registeredVoters: null,
  uniqueCellphones: null,
  uniqueLandlines: null,
  projectedTurnoutLower: null,
  projectedTurnoutUpper: null,
  winNumberLower: null,
  winNumberUpper: null,
  numberOfSeats: null,
  raceCandidates: [],
  milestones: null,
  pressOutletsFromApi,
})

const renderPlan = (
  pressOutletsFromApi: ApiPressOutlet[] | undefined,
  pressOutletsState = SECTION_STATE,
) =>
  render(
    <PlanSections
      plan={buildPlanData(makeInput(pressOutletsFromApi))}
      strategyState={SECTION_STATE}
      pressOutletsState={pressOutletsState}
    />,
  )

const LEDGER: ApiPressOutlet = {
  name: 'The Springfield Ledger',
  type: 'print',
  description: 'Covers city hall.',
  citations: [
    { url: 'https://example.com/shared', label: 'Springfield desk' },
    { url: 'https://example.com/ledger', label: 'Ledger masthead' },
  ],
}

const WZPX: ApiPressOutlet = {
  name: 'WZPX',
  type: 'TV',
  description: 'Local news at six.',
  citations: [{ url: 'https://example.com/shared', label: 'Springfield desk' }],
}

describe('PlanSections press outlets', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe = (): void => undefined
        unobserve = (): void => undefined
        disconnect = (): void => undefined
      },
    )
  })

  it('puts one source mark on the outlets heading, not one per outlet', () => {
    renderPlan([LEDGER, WZPX])

    expect(
      screen.getAllByRole('button', {
        name: 'Sources for Press & Media Outlets',
      }),
    ).toHaveLength(1)
    expect(
      screen.queryByRole('button', { name: /^Sources for The Springfield/ }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /^Sources for WZPX/ }),
    ).not.toBeInTheDocument()

    const outletsCell = screen.getByText('The Springfield Ledger')
    expect(outletsCell).toBeInTheDocument()
    expect(
      within(outletsCell.parentElement as HTMLElement).queryByRole('button'),
    ).not.toBeInTheDocument()
  })

  it('lists every shown outlet’s sources once per URL', async () => {
    const user = userEvent.setup()
    renderPlan([LEDGER, WZPX])

    const sources = screen.getByRole('button', {
      name: 'Sources for Press & Media Outlets',
    })
    await user.hover(sources)

    const links = await screen.findAllByRole('link')
    expect(links).toHaveLength(2)
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://example.com/shared',
      'https://example.com/ledger',
    ])
  })

  it.each([
    { isGenerating: true, isError: false },
    { isGenerating: false, isError: true },
  ])('shows no sources while the outlet list is hidden (%j)', (state) => {
    renderPlan([LEDGER], state)

    expect(
      screen.queryByRole('button', { name: /^Sources for/ }),
    ).not.toBeInTheDocument()
  })

  it('shows no source mark when no outlet was cited', () => {
    renderPlan([{ ...WZPX, citations: undefined }])

    expect(
      screen.queryByRole('button', { name: /^Sources for/ }),
    ).not.toBeInTheDocument()
  })
})
