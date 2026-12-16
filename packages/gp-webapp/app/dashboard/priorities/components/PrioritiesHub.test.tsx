import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'helpers/test-utils/render'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import type { Priority } from '@goodparty_org/contracts'
import type { CommunityIssueCard } from 'gpApi/api-endpoints'
import { router } from 'helpers/test-utils/router-mocking'
import PrioritiesHub from './PrioritiesHub'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  archivePriority,
  createPriority,
  dismissCommunityIssue,
  listPriorities,
  prioritizeCommunityIssue,
} from '../data/priorities-api'

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

vi.mock('../data/priorities-api', () => ({
  listPriorities: vi.fn(),
  archivePriority: vi.fn(),
  prioritizeCommunityIssue: vi.fn(),
  dismissCommunityIssue: vi.fn(),
  createPriority: vi.fn(),
}))

const priority = (overrides: Partial<Priority> = {}): Priority => ({
  id: 'p1',
  electedOfficeId: 'eo1',
  title: 'Fix the flooding on Oak Street',
  description: 'Two blocks flood every heavy rain.',
  source: 'user_stated',
  sourceCampaignPositionId: null,
  currentStep: 'define',
  nextAction: null,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  ...overrides,
})

const issue = (
  overrides: Partial<CommunityIssueCard> = {},
): CommunityIssueCard => ({
  id: 'i1',
  list: 'top_community',
  category: 'infrastructure',
  priority: 'high',
  title: 'Sidewalk gaps near the school',
  summary: 'Parents raise this at every meeting.',
  rank: 1,
  prioritized: false,
  dismissed: false,
  ...overrides,
})

describe('PrioritiesHub', () => {
  beforeEach(() => {
    vi.mocked(router.refresh).mockClear()
    router.push?.mockClear()
    vi.mocked(listPriorities).mockReturnValue(
      new Promise<Priority[]>(() => undefined),
    )
  })

  it('replaces a list restored from cache with the current one', async () => {
    vi.mocked(listPriorities).mockResolvedValue([
      priority({ currentStep: 'evidence' }),
      priority({ id: 'p2', title: 'Added since' }),
    ])
    render(<PrioritiesHub priorities={[priority()]} seedIssues={[]} />)
    expect(await screen.findByText('Added since')).toBeInTheDocument()
    expect(screen.getByText('What we know')).toBeInTheDocument()
  })

  it('does not add a priority twice when the re-read already has it', async () => {
    const added = priority({ id: 'p2', title: 'Sidewalk gaps' })
    vi.mocked(listPriorities).mockResolvedValue([priority(), added])
    vi.mocked(prioritizeCommunityIssue).mockResolvedValue(added)
    render(<PrioritiesHub priorities={[priority()]} seedIssues={[issue()]} />)
    await screen.findByText('Sidewalk gaps')
    fireEvent.click(screen.getByText('Make this a priority'))
    await waitFor(() =>
      expect(prioritizeCommunityIssue).toHaveBeenCalledWith('i1'),
    )
    await waitFor(() =>
      expect(screen.getAllByText('Sidewalk gaps')).toHaveLength(1),
    )
  })

  it('moves an issue into the list without opening it', async () => {
    const added = priority({ id: 'p2', title: 'Sidewalk gaps' })
    vi.mocked(prioritizeCommunityIssue).mockResolvedValue(added)
    render(
      <PrioritiesHub
        priorities={[priority()]}
        seedIssues={[issue({ title: 'Broken sidewalks' })]}
      />,
    )
    fireEvent.click(screen.getByText('Make this a priority'))
    expect(await screen.findByText('Sidewalk gaps')).toBeInTheDocument()
    expect(screen.queryByText('Broken sidewalks')).not.toBeInTheDocument()
    expect(router.push).not.toHaveBeenCalled()
    expect(router.refresh).toHaveBeenCalled()
  })

  it('offers an issue again once its priority is archived', async () => {
    vi.mocked(prioritizeCommunityIssue).mockResolvedValue(
      priority({ id: 'p2', title: 'Sidewalk gaps' }),
    )
    vi.mocked(archivePriority).mockResolvedValue(undefined)
    render(
      <PrioritiesHub
        priorities={[]}
        seedIssues={[issue({ title: 'Broken sidewalks' })]}
      />,
    )
    fireEvent.click(screen.getByText('Make this a priority'))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Archive Sidewalk gaps' }),
    )
    expect(await screen.findByText('Broken sidewalks')).toBeInTheDocument()
  })

  it('opens the conversation of a priority added through the form', async () => {
    vi.mocked(createPriority).mockResolvedValue(
      priority({ id: 'p2', title: 'Speed humps' }),
    )
    render(<PrioritiesHub priorities={[]} seedIssues={[]} />)
    fireEvent.click(screen.getByText('Add a priority'))
    fireEvent.change(screen.getByLabelText('What do you want to get done?'), {
      target: { value: 'Speed humps' },
    })
    fireEvent.change(screen.getByLabelText('Why does it matter?'), {
      target: { value: 'Cars speed past the school.' },
    })
    fireEvent.click(screen.getByText('Save it'))
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/dashboard/priorities/p2'),
    )
  })

  it('tells the user what to do when they hold no priorities', () => {
    render(<PrioritiesHub priorities={[]} seedIssues={[]} />)
    expect(
      screen.getByText(/Add what you want to get done/),
    ).toBeInTheDocument()
  })

  it('ranks the priorities it was given', () => {
    render(
      <PrioritiesHub
        priorities={[priority(), priority({ id: 'p2', title: 'Speed humps' })]}
        seedIssues={[]}
      />,
    )
    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByText('Speed humps')).toBeInTheDocument()
  })

  it('offers only the issues the user has not already picked up', () => {
    render(
      <PrioritiesHub
        priorities={[]}
        seedIssues={[
          issue(),
          issue({ id: 'i2', title: 'Already mine', prioritized: true }),
          issue({ id: 'i3', title: 'Not for me', dismissed: true }),
        ]}
      />,
    )
    expect(
      screen.getByText('Sidewalk gaps near the school'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Already mine')).not.toBeInTheDocument()
    expect(screen.queryByText('Not for me')).not.toBeInTheDocument()
  })

  it('takes a dismissed issue out of the lane and lets the next one in', async () => {
    vi.mocked(dismissCommunityIssue).mockResolvedValue(undefined)
    const issues = ['i1', 'i2', 'i3', 'i4', 'i5'].map((id) =>
      issue({ id, title: `Issue ${id}` }),
    )
    render(<PrioritiesHub priorities={[]} seedIssues={issues} />)
    expect(screen.queryByText('Issue i5')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Issue i1' }))

    await waitFor(() =>
      expect(screen.queryByText('Issue i1')).not.toBeInTheDocument(),
    )
    expect(dismissCommunityIssue).toHaveBeenCalledWith('i1')
    expect(screen.getByText('Issue i5')).toBeInTheDocument()
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.CommunityIssues.IssueDismissed,
      { communityIssueId: 'i1', rank: 1, source: 'priorities' },
    )
    expect(router.refresh).toHaveBeenCalled()
  })

  it('keeps the issue and says so when dismissing fails', async () => {
    vi.mocked(dismissCommunityIssue).mockRejectedValue(new Error('nope'))
    render(<PrioritiesHub priorities={[]} seedIssues={[issue()]} />)

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Dismiss Sidewalk gaps near the school',
      }),
    )

    expect(
      await screen.findByText(
        'Could not dismiss that issue. Please try again.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Sidewalk gaps near the school'),
    ).toBeInTheDocument()
  })

  it('names the lane only in the filter chips, not on each row', () => {
    render(
      <PrioritiesHub
        priorities={[
          priority({ source: 'community_issue' }),
          priority({ id: 'p2', title: 'Speed humps', source: 'user_stated' }),
        ]}
        seedIssues={[]}
      />,
    )
    expect(screen.getByText('From your community (1)')).toBeInTheDocument()
    expect(screen.getByText('Yours (1)')).toBeInTheDocument()
    expect(screen.queryByText('From your community')).not.toBeInTheDocument()
    expect(screen.queryByText('Yours')).not.toBeInTheDocument()
  })

  it('filters to one lane and empties honestly when it holds nothing', () => {
    render(
      <PrioritiesHub
        priorities={[priority({ source: 'user_stated' })]}
        seedIssues={[]}
      />,
    )
    fireEvent.click(screen.getByText('From your community (0)'))
    expect(screen.getByText('Nothing in this lane yet.')).toBeInTheDocument()
    expect(
      screen.queryByText('Fix the flooding on Oak Street'),
    ).not.toBeInTheDocument()
  })

  it('shows the next action on a row that has one', () => {
    render(
      <PrioritiesHub
        priorities={[
          priority({ nextAction: 'Ask the county engineer for the survey.' }),
        ]}
        seedIssues={[]}
      />,
    )
    expect(
      screen.getByText('Ask the county engineer for the survey.'),
    ).toBeInTheDocument()
  })

  it('shows nothing in place of a next action a priority does not have', () => {
    render(
      <PrioritiesHub
        priorities={[priority({ nextAction: null })]}
        seedIssues={[]}
      />,
    )
    expect(
      screen.getByText('Fix the flooding on Oak Street'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/next action/i)).not.toBeInTheDocument()
  })

  it('names the step a priority is on, and says the plan is ready when there is none', () => {
    render(
      <PrioritiesHub
        priorities={[
          priority({ currentStep: 'evidence' }),
          priority({ id: 'p2', title: 'Speed humps', currentStep: null }),
        ]}
        seedIssues={[]}
      />,
    )
    expect(screen.getByText('What we know')).toBeInTheDocument()
    expect(screen.getByText('Plan ready')).toBeInTheDocument()
  })

  it('says results are in once people answered, until a path is picked', () => {
    render(
      <PrioritiesHub
        priorities={[
          priority({ currentStep: 'listen_problem', answers: 122 }),
          priority({
            id: 'p2',
            title: 'Speed humps',
            currentStep: 'method',
            answers: 40,
          }),
          priority({
            id: 'p3',
            title: 'Library hours',
            currentStep: 'listen_options',
            answers: 0,
          }),
        ]}
        seedIssues={[]}
      />,
    )
    expect(screen.getByText('Results in')).toBeInTheDocument()
    expect(screen.queryByText('Who to hear from')).not.toBeInTheDocument()
    expect(screen.getByText('The path')).toBeInTheDocument()
    expect(screen.getByText('What residents said')).toBeInTheDocument()
  })

  it('gives the title two lines on a phone and puts the step chip under it', () => {
    render(
      <PrioritiesHub
        priorities={[
          priority({
            title: 'One-Year Moratorium on Data Center Construction',
            source: 'community_issue',
            currentStep: 'define',
          }),
        ]}
        seedIssues={[]}
      />,
    )
    const title = screen.getByText(
      'One-Year Moratorium on Data Center Construction',
    )
    expect(title).toHaveClass('line-clamp-2', 'sm:line-clamp-1')
    expect(title).not.toHaveClass('truncate')

    const step = screen.getByText('The problem')
    const stack = step.parentElement?.parentElement
    expect(stack).toContainElement(title)
    expect(stack).toHaveClass('flex-col', 'sm:flex-row')
    expect(step).not.toHaveClass('hidden')
  })

  it('gives every row its own archive control', () => {
    render(
      <PrioritiesHub
        priorities={[priority(), priority({ id: 'p2', title: 'Speed humps' })]}
        seedIssues={[]}
      />,
    )
    expect(
      screen.getByRole('button', {
        name: 'Archive Fix the flooding on Oak Street',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Archive Speed humps' }),
    ).toBeInTheDocument()
  })
})
