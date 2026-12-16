import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import VoterFileStep from './VoterFileStep'
import {
  RESIDENT_SOURCE_OPTIONS,
  SOURCE_OPTIONS,
} from '../shared/activityConditionOptions'
import type { SupportStatusRollup } from '../shared/contacts-types'

// ENG-10837: the Support status section shows all five SupportStatusRollup
// values (product decision 2026-07-28) — the prototype's 3-pill section is
// deliberately superseded, not "fixed back".
describe('VoterFileStep — Support status pills', () => {
  it('renders Supporter, Non-supporter, Undecided, Refused, and Support Unknown', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={vi.fn()}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={vi.fn()}
        isElectedOfficial={false}
      />,
    )

    for (const label of [
      'Supporter',
      'Non-supporter',
      'Undecided',
      'Refused',
      'Support Unknown',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
  })

  it('toggling Undecided reports it via onSupportStatusChange', async () => {
    const user = userEvent.setup()
    const onSupportStatusChange = vi.fn()

    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={vi.fn()}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={onSupportStatusChange}
        isElectedOfficial={false}
      />,
    )

    await user.click(screen.getByText('Undecided'))

    expect(onSupportStatusChange).toHaveBeenCalledWith([
      'undecided',
    ] as SupportStatusRollup[])
  })
})

// ENG-10838: Voter Likelihood moves to render directly below Support status
// in the wizard (a wizard-only rendering change — filters.config.ts's
// section/field order is untouched, so door-knocking's WhoStep, which
// renders that same config directly, is unaffected).
describe('VoterFileStep — Voter Likelihood section position', () => {
  const noop = vi.fn()

  it('renders the Voter Likelihood group heading directly below Support status', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial={false}
      />,
    )

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)

    const supportStatusIndex = headings.indexOf('Support status')
    const voterLikelihoodIndex = headings.indexOf('Voter likelihood')

    expect(supportStatusIndex).toBeGreaterThan(-1)
    expect(voterLikelihoodIndex).toBe(supportStatusIndex + 1)
  })

  it('still renders every Voter Likelihood option', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial={false}
      />,
    )

    const voterLikelihoodGroup = screen.getByRole('toolbar', {
      name: 'Voter Likelihood',
    })
    expect(voterLikelihoodGroup).toBeInTheDocument()
    ;['Unknown', 'Unlikely', 'Unreliable', 'Likely', 'Super'].forEach(
      (label) => {
        expect(
          within(voterLikelihoodGroup).getByRole('button', { name: label }),
        ).toBeInTheDocument()
      },
    )
  })

  it('does not render the section for an elected official (Win-only)', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial
      />,
    )

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)

    expect(headings).not.toContain('Voter likelihood')
    expect(headings).not.toContain('Political party')
    expect(
      screen.queryByRole('toolbar', { name: 'Voter Likelihood' }),
    ).not.toBeInTheDocument()
  })
})

// ENG-10847: the full filter list renders in the Lovable prototype's order —
// Contacts made, Support status, Voter likelihood first, demographics after,
// with the product-only fields the prototype doesn't have (Gender, Cell
// phone, Landline) trailing at the end.
describe('VoterFileStep — prototype filter order', () => {
  const noop = vi.fn()

  it('renders every filter group in the Lovable order for Win', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial={false}
      />,
    )

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)

    expect(headings).toEqual([
      'Prior contacts made',
      'Support status',
      'Voter likelihood',
      'Early vote likelihood',
      'Political party',
      'Age',
      'Marital status',
      'Children',
      'Veteran status',
      'Homeownership',
      'Business owner',
      'Level of education',
      'Household income range',
      'Language',
      'Ethnicity',
      'Gender',
      'Cell phone',
      'Landline',
    ])
  })

  it('renders the same order minus the Win-only groups for Serve', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial
        showCitizenPanelFilters
      />,
    )

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)

    // Ethnicity is absent here and present in the Win list above: #1933
    // barred subsetting by it for both products, and only the Win half was
    // reverted. The civic panel is Serve's own group, where Win's prior
    // contacts made sit.
    expect(headings).toEqual([
      'Civic panel',
      'How they joined',
      'When they joined',
      'Last asked',
      'Support status',
      'Age',
      'Marital status',
      'Children',
      'Veteran status',
      'Homeownership',
      'Business owner',
      'Level of education',
      'Household income range',
      'Language',
      'Gender',
      'Cell phone',
      'Landline',
    ])
  })

  it('leaves out the civic panel groups with serve-citizen-panels off', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial
      />,
    )

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)

    expect(headings).not.toContain('Civic panel')
    expect(headings).not.toContain('How they joined')
    expect(headings).not.toContain('When they joined')
    expect(headings).not.toContain('Last asked')
    expect(headings).not.toContain('Contact history')
    expect(screen.queryByLabelText('When they joined from')).toBeNull()
  })
})

// The civic panel's history as filters: status, how and when members
// joined, and when the office last asked anyone.
describe('VoterFileStep — civic panel history groups', () => {
  const renderServe = (
    filters: Record<string, boolean | string>,
    onFiltersChange = vi.fn(),
  ) =>
    render(
      <VoterFileStep
        filters={filters}
        onFiltersChange={onFiltersChange}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={vi.fn()}
        isElectedOfficial
        showCitizenPanelFilters
      />,
    )

  it('offers member and left, which select together', async () => {
    const onFiltersChange = vi.fn()
    const user = userEvent.setup()
    renderServe({ civicPanelMember: true }, onFiltersChange)

    expect(screen.queryByText('Never invited')).toBeNull()
    await user.click(screen.getByText('Left'))

    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({
        civicPanelMember: true,
        civicPanelLeft: true,
      }),
    )
  })

  it('offers how they joined', async () => {
    const onFiltersChange = vi.fn()
    const user = userEvent.setup()
    renderServe({}, onFiltersChange)

    await user.click(screen.getByText('At the door'))

    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({ civicPanelJoinedByDoor: true }),
    )
  })

  it('writes a picked day into the joined range', () => {
    const onFiltersChange = vi.fn()
    renderServe({}, onFiltersChange)

    fireEvent.change(screen.getByLabelText('When they joined from'), {
      target: { value: '2026-10-01' },
    })

    expect(onFiltersChange).toHaveBeenCalledWith({
      civicPanelJoinedFrom: '2026-10-01',
    })
  })

  it('puts the 30-day window and a range under Last asked', () => {
    renderServe({ lastReachedTo: '2026-09-30' })

    expect(screen.getByText('Not in the last 30 days')).toBeInTheDocument()
    expect(screen.getByLabelText('Last asked to')).toHaveValue('2026-09-30')
  })
})

// ENG-10839: Contacts Made moves to render directly ABOVE Support status in
// the wizard (prototype order) — the opposite side from Voter Likelihood,
// which renders below. Win-only, stripped for Serve like Political Party.
describe('VoterFileStep — Contacts Made section', () => {
  const noop = vi.fn()

  it('renders the Contacts Made group heading directly above Support status', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial={false}
      />,
    )

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)

    const contactsMadeIndex = headings.indexOf('Prior contacts made')
    const supportStatusIndex = headings.indexOf('Support status')

    expect(contactsMadeIndex).toBeGreaterThan(-1)
    expect(contactsMadeIndex).toBe(supportStatusIndex - 1)
  })

  it('renders every Contacts Made option (0 through 5+)', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial={false}
      />,
    )

    const contactsMadeGroup = screen.getByRole('toolbar', {
      name: 'Prior Contacts Made',
    })
    expect(contactsMadeGroup).toBeInTheDocument()
    ;['0', '1', '2', '3', '4', '5+'].forEach((label) => {
      expect(
        within(contactsMadeGroup).getByRole('button', { name: label }),
      ).toBeInTheDocument()
    })
  })

  it('toggling a pill reports it via onFiltersChange', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()

    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={onFiltersChange}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial={false}
      />,
    )

    const contactsMadeGroup = screen.getByRole('toolbar', {
      name: 'Prior Contacts Made',
    })
    await user.click(
      within(contactsMadeGroup).getByRole('button', { name: '0' }),
    )

    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({ contactsMade0: true }),
    )
  })

  it('does not render the section for an elected official (Win-only)', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        onSupportStatusChange={noop}
        isElectedOfficial
      />,
    )

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)
    expect(headings).not.toContain('Prior contacts made')
    expect(
      screen.queryByRole('toolbar', { name: 'Prior Contacts Made' }),
    ).not.toBeInTheDocument()
  })
})

// ENG-10948: per-group "Select all" — every multi-option group header gets a
// Select all / Clear affordance; single-option groups (cell_phone, landline)
// don't, since there's nothing to bulk-toggle.
describe('VoterFileStep — per-group Select all', () => {
  const noop = vi.fn()

  // Finds the field's own header row (heading + the optional Select
  // all/Clear button) so assertions don't collide with the same option
  // labels ("Unknown", etc.) repeated across other groups.
  const headerRowFor = (fieldLabel: string) => {
    const heading = screen.getByRole('heading', {
      name: new RegExp(`^${fieldLabel}$`, 'i'),
    })
    const headerRow = heading.parentElement
    if (!headerRow) throw new Error(`${fieldLabel} header row not rendered`)
    return headerRow
  }

  it('selects every option of a multi-option group and reports them all via onFiltersChange', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()

    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={onFiltersChange}
        supportStatus={[]}
        onSupportStatusChange={noop}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        isElectedOfficial={false}
      />,
    )

    await user.click(
      within(headerRowFor('Ethnicity')).getByRole('button', {
        name: /select all/i,
      }),
    )

    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({
        ethnicityAfricanAmerican: true,
        ethnicityAsian: true,
        ethnicityEuropean: true,
        ethnicityHispanic: true,
        ethnicityOther: true,
        ethnicityUnknown: true,
      }),
    )
  })

  it('toggles to Clear once every option is selected, and Clear deselects them all', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()

    render(
      <VoterFileStep
        filters={{
          ethnicityAfricanAmerican: true,
          ethnicityAsian: true,
          ethnicityEuropean: true,
          ethnicityHispanic: true,
          ethnicityOther: true,
          ethnicityUnknown: true,
        }}
        onFiltersChange={onFiltersChange}
        supportStatus={[]}
        onSupportStatusChange={noop}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        isElectedOfficial={false}
      />,
    )

    const clearButton = within(headerRowFor('Ethnicity')).getByRole('button', {
      name: 'Clear',
    })
    await user.click(clearButton)

    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({
        ethnicityAfricanAmerican: false,
        ethnicityAsian: false,
        ethnicityEuropean: false,
        ethnicityHispanic: false,
        ethnicityOther: false,
        ethnicityUnknown: false,
      }),
    )
  })

  it('shows no Select all button for a single-option group (Cell phone, Landline)', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        onSupportStatusChange={noop}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        isElectedOfficial={false}
      />,
    )

    expect(
      within(headerRowFor('Cell phone')).queryByRole('button', {
        name: /select all/i,
      }),
    ).not.toBeInTheDocument()
    expect(
      within(headerRowFor('Landline')).queryByRole('button', {
        name: /select all/i,
      }),
    ).not.toBeInTheDocument()
  })

  it('Support status also gets Select all / Clear', async () => {
    const user = userEvent.setup()
    const onSupportStatusChange = vi.fn()

    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={[]}
        onSupportStatusChange={onSupportStatusChange}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        isElectedOfficial={false}
      />,
    )

    await user.click(
      within(headerRowFor('Support status')).getByRole('button', {
        name: /select all/i,
      }),
    )

    expect(onSupportStatusChange).toHaveBeenCalledWith([
      'supporter',
      'non_supporter',
      'undecided',
      'refused',
      'unknown',
    ] as SupportStatusRollup[])
  })

  it('toggles Support status to Clear once every pill is selected', async () => {
    const user = userEvent.setup()
    const onSupportStatusChange = vi.fn()

    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={noop}
        supportStatus={
          [
            'supporter',
            'non_supporter',
            'undecided',
            'refused',
            'unknown',
          ] as SupportStatusRollup[]
        }
        onSupportStatusChange={onSupportStatusChange}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        isElectedOfficial={false}
      />,
    )

    await user.click(
      within(headerRowFor('Support status')).getByRole('button', {
        name: 'Clear',
      }),
    )

    expect(onSupportStatusChange).toHaveBeenCalledWith([])
  })
})
// The recommended-list dimensions, rendered only when the caller passes
// showRecommendedListFilters. The default-off path is what the callers that
// must NOT gain these groups (door-knocking's WhoStep, TurfDetailsSheet)
// keep rendering.
describe('VoterFileStep — recommended-list filter groups', () => {
  const renderStep = (
    props: Partial<{
      filters: Record<string, boolean | string>
      onFiltersChange: (filters: Record<string, boolean | string>) => void
      isElectedOfficial: boolean
      showRecommendedListFilters: boolean
    }> = {},
  ) =>
    render(
      <VoterFileStep
        filters={props.filters ?? {}}
        onFiltersChange={props.onFiltersChange ?? vi.fn()}
        supportStatus={[]}
        onSupportStatusChange={vi.fn()}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        isElectedOfficial={props.isElectedOfficial ?? false}
        showRecommendedListFilters={props.showRecommendedListFilters ?? false}
      />,
    )

  const headings = () =>
    screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)

  it('hides all three groups when the flag is off', () => {
    renderStep()

    expect(headings()).not.toContain('Independent affinity')
    expect(headings()).not.toContain('Ideology')
    expect(screen.queryByText('Has Any Phone')).not.toBeInTheDocument()
  })

  it('renders all three groups when the flag is on', () => {
    renderStep({ showRecommendedListFilters: true })

    expect(headings()).toContain('Independent affinity')
    expect(headings()).toContain('Ideology')
    expect(screen.getByText('Open to Independents')).toBeInTheDocument()
    expect(screen.getByText('Has Any Phone')).toBeInTheDocument()
  })

  // The mart column says Liberal; house copy says Progressive. The pill
  // shows the copy and the persisted key follows the data.
  it('labels the Liberal bucket Progressive and offers Unknown', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()
    renderStep({ showRecommendedListFilters: true, onFiltersChange })

    expect(screen.queryByText('Liberal')).not.toBeInTheDocument()
    await user.click(screen.getByText('Progressive'))

    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({ ideologyLiberal: true }),
    )

    const ideologyGroup = screen.getByLabelText('Ideology')
    expect(within(ideologyGroup).getByText('Unknown')).toBeInTheDocument()
  })

  // Win-only for the same reason political party is: gp-api 400s both an
  // affinity and an ideology filter for an eo- org. Any-phone survives —
  // plain contactability, and Serve runs phone banking and robocall.
  it('hides affinity and ideology for a Serve organization', () => {
    renderStep({ showRecommendedListFilters: true, isElectedOfficial: true })

    expect(headings()).not.toContain('Independent affinity')
    expect(headings()).not.toContain('Ideology')
    expect(screen.getByText('Has Any Phone')).toBeInTheDocument()
  })

  it('clears the cell/landline picks when Has Any Phone is selected', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()
    renderStep({
      showRecommendedListFilters: true,
      filters: { hasCellPhone: true, hasLandline: true },
      onFiltersChange,
    })

    await user.click(screen.getByText('Has Any Phone'))

    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({
        hasAnyPhone: true,
        hasCellPhone: false,
        hasLandline: false,
      }),
    )
  })

  it('clears Has Any Phone when a specific phone type is selected', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()
    renderStep({
      showRecommendedListFilters: true,
      filters: { hasAnyPhone: true },
      onFiltersChange,
    })

    await user.click(screen.getByText('Has Cell Phone'))

    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({ hasAnyPhone: false, hasCellPhone: true }),
    )
  })
})

// Precinct is offered to Win and Serve alike: unlike party, contacts made and
// voter likelihood, a precinct is a subdivision of the district an elected
// official already serves. The Serve case is the one that regressed, so it is
// the one asserted.
describe('VoterFileStep — Precinct group', () => {
  const precinctOptions = {
    options: [{ county: 'LARAMIE', precinct: '14', voters: 900 }],
    truncated: false,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }

  it.each([
    ['a campaign', false],
    ['an elected official', true],
  ])('renders the Precinct pills for %s', async (_who, isElectedOfficial) => {
    const onPrecinctsChange = vi.fn()
    const user = userEvent.setup()

    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={vi.fn()}
        supportStatus={[]}
        precincts={[]}
        onPrecinctsChange={onPrecinctsChange}
        precinctOptions={precinctOptions}
        onSupportStatusChange={vi.fn()}
        isElectedOfficial={isElectedOfficial}
      />,
    )

    expect(screen.getByText('Precinct')).toBeInTheDocument()
    await user.click(screen.getByText('Laramie — 14'))

    expect(onPrecinctsChange).toHaveBeenCalledWith(['LARAMIE|14'])
  })
})

// renderField takes an optional `below` node, so passing it straight to
// .map() rendered each group's array index ("0", "1", ...) under its pills.
describe('VoterFileStep — no stray text under filter groups', () => {
  it('renders nothing but the header and pills in each group below Support status', () => {
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={vi.fn()}
        supportStatus={[]}
        onSupportStatusChange={vi.fn()}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={{
          options: [],
          truncated: false,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        isElectedOfficial={false}
      />,
    )

    for (const label of ['Voter likelihood', 'Political party', 'Age']) {
      const group = screen.getByRole('heading', {
        name: new RegExp(`^${label}$`, 'i'),
      }).parentElement?.parentElement
      if (!group) throw new Error(`${label} group not rendered`)

      const strayText = Array.from(group.childNodes).filter(
        (node) => node.nodeType === Node.TEXT_NODE,
      )
      expect(strayText).toEqual([])
    }
  })
})

describe('VoterFileStep — Voted in election', () => {
  const precinctOptions = {
    options: [],
    truncated: false,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }
  const renderStep = (
    props: Partial<Parameters<typeof VoterFileStep>[0]> = {},
  ) =>
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={vi.fn()}
        supportStatus={[]}
        onSupportStatusChange={vi.fn()}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={precinctOptions}
        isElectedOfficial={false}
        {...props}
      />,
    )

  it('renders directly below Support status when Create a list passes it', () => {
    renderStep({ votedStatus: [], onVotedStatusChange: vi.fn() })

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)
    expect(headings.indexOf('Voted in election')).toBe(
      headings.indexOf('Support status') + 1,
    )
    const pills = screen.getByLabelText('Voted in election')
    expect(within(pills).getByText('Yes')).toBeInTheDocument()
    expect(within(pills).getByText('No/Unknown')).toBeInTheDocument()
  })

  it('stays off the surfaces that do not pass it', () => {
    renderStep()

    expect(screen.queryByText('Voted in election')).toBeNull()
  })

  it('stays off Serve', () => {
    renderStep({
      votedStatus: [],
      onVotedStatusChange: vi.fn(),
      isElectedOfficial: true,
    })

    expect(screen.queryByText('Voted in election')).toBeNull()
  })

  it('Select all picks both options', async () => {
    const user = userEvent.setup()
    const onVotedStatusChange = vi.fn()
    renderStep({ votedStatus: [], onVotedStatusChange })

    const group = screen.getByText('Voted in election').parentElement!
    await user.click(within(group).getByRole('button', { name: 'Select all' }))

    expect(onVotedStatusChange).toHaveBeenCalledWith([
      'already_voted',
      'unknown',
    ])
  })

  it('reports a single pick', async () => {
    const user = userEvent.setup()
    const onVotedStatusChange = vi.fn()
    renderStep({ votedStatus: [], onVotedStatusChange })

    await user.click(
      within(screen.getByLabelText('Voted in election')).getByText(
        'No/Unknown',
      ),
    )

    expect(onVotedStatusChange).toHaveBeenCalledWith(['unknown'])
  })
})

describe('VoterFileStep — Source', () => {
  const precinctOptions = {
    options: [],
    truncated: false,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }
  const renderStep = (
    props: Partial<Parameters<typeof VoterFileStep>[0]> = {},
  ) =>
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={vi.fn()}
        supportStatus={[]}
        onSupportStatusChange={vi.fn()}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={precinctOptions}
        isElectedOfficial={false}
        {...props}
      />,
    )

  it('renders first, with its own options, when Create a list passes it', () => {
    renderStep({
      source: [],
      onSourceChange: vi.fn(),
      sourceOptions: SOURCE_OPTIONS,
    })

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)
    expect(headings[0]).toBe('Source')
    const pills = screen.getByLabelText('Source')
    expect(within(pills).getByText('Voter file')).toBeInTheDocument()
    expect(within(pills).getByText('Imported')).toBeInTheDocument()
  })

  it('renders Serve its one value', () => {
    renderStep({
      source: [],
      onSourceChange: vi.fn(),
      sourceOptions: RESIDENT_SOURCE_OPTIONS,
      isElectedOfficial: true,
    })

    const pills = screen.getByLabelText('Source')
    expect(within(pills).getByText('Signed up themselves')).toBeInTheDocument()
    expect(within(pills).queryByText('Imported')).toBeNull()
  })

  it('stays off the surfaces that do not pass it', () => {
    renderStep()

    expect(screen.queryByText('Source')).toBeNull()
  })

  it('stays off where no value can be true', () => {
    renderStep({
      source: [],
      onSourceChange: vi.fn(),
      sourceOptions: [],
      isElectedOfficial: true,
    })

    expect(screen.queryByText('Source')).toBeNull()
  })

  it('reports a single pick', async () => {
    const user = userEvent.setup()
    const onSourceChange = vi.fn()
    renderStep({ source: [], onSourceChange, sourceOptions: SOURCE_OPTIONS })

    await user.click(
      within(screen.getByLabelText('Source')).getByText('Imported'),
    )

    expect(onSourceChange).toHaveBeenCalledWith(['imported'])
  })

  it('counts as a selection for Clear filters, which clears it', async () => {
    const user = userEvent.setup()
    const onSourceChange = vi.fn()
    renderStep({
      source: ['imported'],
      onSourceChange,
      sourceOptions: SOURCE_OPTIONS,
    })

    await user.click(screen.getByRole('button', { name: 'Clear filters' }))

    expect(onSourceChange).toHaveBeenCalledWith([])
  })
})

describe('VoterFileStep — Imported in', () => {
  const precinctOptions = {
    options: [],
    truncated: false,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }
  const importedIn = {
    options: [
      { id: 'upload-1', name: 'Town hall sign-in' },
      { id: 'upload-2', name: 'Newsletter list' },
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }
  const renderStep = (
    props: Partial<Parameters<typeof VoterFileStep>[0]> = {},
  ) =>
    render(
      <VoterFileStep
        filters={{}}
        onFiltersChange={vi.fn()}
        supportStatus={[]}
        onSupportStatusChange={vi.fn()}
        precincts={[]}
        onPrecinctsChange={vi.fn()}
        precinctOptions={precinctOptions}
        isElectedOfficial
        {...props}
      />,
    )

  it('renders first on Serve, with each import by name', () => {
    renderStep({
      contactUploadIds: [],
      onContactUploadIdsChange: vi.fn(),
      importedIn,
    })

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)
    expect(headings[0]).toBe('Imported in')
    const pills = screen.getByLabelText('Imported in')
    expect(within(pills).getByText('Town hall sign-in')).toBeInTheDocument()
    expect(within(pills).getByText('Newsletter list')).toBeInTheDocument()
  })

  it('renders right after Source on Win', () => {
    renderStep({
      isElectedOfficial: false,
      source: [],
      onSourceChange: vi.fn(),
      sourceOptions: SOURCE_OPTIONS,
      contactUploadIds: [],
      onContactUploadIdsChange: vi.fn(),
      importedIn,
    })

    const headings = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)
    expect(headings.slice(0, 2)).toEqual(['Source', 'Imported in'])
  })

  it('stays off the surfaces that do not pass it', () => {
    renderStep()

    expect(screen.queryByText('Imported in')).toBeNull()
  })

  it('stays off while the org has no import', () => {
    renderStep({
      contactUploadIds: [],
      onContactUploadIdsChange: vi.fn(),
      importedIn: { ...importedIn, options: [] },
    })

    expect(screen.queryByText('Imported in')).toBeNull()
  })

  it('counts as a selection for Clear filters, which clears it', async () => {
    const user = userEvent.setup()
    const onContactUploadIdsChange = vi.fn()
    renderStep({
      contactUploadIds: ['upload-1'],
      onContactUploadIdsChange,
      importedIn,
    })

    await user.click(screen.getByRole('button', { name: 'Clear filters' }))

    expect(onContactUploadIdsChange).toHaveBeenCalledWith([])
  })
})
