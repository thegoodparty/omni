import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type {
  PriorityResults,
  PriorityResultsOverview,
} from '@goodparty_org/contracts'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  PriorityResultsLoader,
  PriorityResultsView,
} from './PriorityResultsView'

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

const place = vi.hoisted(() => ({ current: 'Asheville' as string | null }))

vi.mock('app/dashboard/contacts/citizens-panel/managedPanelCopy', () => ({
  useServePlace: () => place.current,
}))

const results = (
  overrides: Partial<PriorityResults> = {},
): PriorityResults => ({
  priorityId: 'p1',
  points: [],
  readStatus: {
    answers: 25,
    needed: 20,
    groupsHeard: 12,
    groupsTotal: 12,
    good: true,
    status: 'representative',
    underrepresented: [],
  },
  sends: [
    {
      outreachId: 4,
      name: 'Oak Street flooding: homeowners',
      channel: 'text',
      date: '2026-10-12T15:00:00.000Z',
      reached: 60,
      responded: 25,
    },
  ],
  respondents: {
    total: 25,
    byChannel: { text: 25, phoneBanking: 0, doorKnocking: 0 },
    joinedCivicPanel: 6,
  },
  themes: [
    {
      id: 't1',
      title: 'Drains back up into homes',
      summary: 'Most said the storm drains overflow in every heavy rain.',
      people: 14,
    },
  ],
  summarizing: false,
  places: [
    {
      key: '37021000100',
      label: 'West Asheville',
      districtShare: 0.6,
      answerShare: 0.3,
    },
    {
      key: '37021000200',
      districtShare: 0.4,
      answerShare: 0.7,
    },
  ],
  groups: [
    { group: 'age65plus', districtShare: 0.2, answerShare: 0.1 },
    { group: 'women', districtShare: 0.5, answerShare: 0.5 },
    { group: 'men', districtShare: 0.5, answerShare: 0.5 },
  ],
  ...overrides,
})

const renderView = (data: PriorityResults) =>
  render(
    <PriorityResultsView priorityId="p1" title="Flooding" results={data} />,
  )

describe('PriorityResultsView', () => {
  beforeEach(() => {
    place.current = 'Asheville'
  })

  describe('before a good read', () => {
    const early = () =>
      results({
        readStatus: {
          answers: 25,
          needed: 96,
          groupsHeard: 9,
          groupsTotal: 12,
          representativeAnswers: 18,
          representativeNeeded: 96,
          good: false,
          status: 'tooEarly',
          underrepresented: ['men', 'age65plus'],
          groupsNext: 2,
          unheard: ['men'],
          checkOut: true,
        },
      })

    it('shows what people said so far under what the read is short of', () => {
      renderView(early())

      const read = screen.getByTestId('results-read-quality')
      expect(read).not.toHaveTextContent('good read')
      expect(read).toHaveTextContent(
        'Still need to hear from men, and a few more answers from people 65 and over.',
      )
      expect(read).toHaveTextContent(
        'What people said so far may not reflect all of Asheville.',
      )
      expect(screen.getByText('Top themes')).toBeInTheDocument()
      expect(screen.getByText('Drains back up into homes')).toBeInTheDocument()
      expect(screen.getByTestId('who-answered-area')).toBeInTheDocument()
      expect(
        screen.getByText('Who answered, by age, gender and race'),
      ).toBeInTheDocument()
    })

    it('counts people, never the answers a read still needs', () => {
      renderView(early())

      expect(
        screen.getByText('25 people have answered so far (25 by text).'),
      ).toBeInTheDocument()
      expect(screen.queryByText(/answers we need/)).not.toBeInTheDocument()
      expect(
        screen.queryByRole('img', { name: /answers we need/ }),
      ).not.toBeInTheDocument()
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
      expect(
        screen.queryByText('Joined your civic panel'),
      ).not.toBeInTheDocument()
    })

    it('says your district when the place is not known', () => {
      place.current = null
      renderView(early())

      expect(screen.getByTestId('results-read-quality')).toHaveTextContent(
        'What people said so far may not reflect all of your district.',
      )
    })

    it('offers Get answers beside the label, below Download', () => {
      renderView(early())

      expect(screen.getByRole('link', { name: 'Get answers' })).toHaveAttribute(
        'href',
        '/dashboard/priorities/p1?getAnswers=1',
      )
    })
  })

  it('shows what a civic panel short of its goal heard, with the warning and Get answers', () => {
    renderView(
      results({
        readStatus: {
          answers: 25,
          needed: 96,
          groupsHeard: 9,
          groupsTotal: 12,
          good: false,
          status: 'notYetRepresentative',
          underrepresented: ['men'],
          checkOut: true,
          shortCivicPanel: true,
        },
      }),
    )

    expect(screen.queryByTestId('results-read-quality')).not.toBeInTheDocument()
    const warning = screen.getByTestId('results-short-civic-panel')
    expect(warning).toHaveTextContent('Your civic panel is short of its goal')
    expect(warning).toHaveTextContent(
      'What you hear may not reflect all of Asheville.',
    )
    expect(
      within(warning).getByRole('link', { name: 'Get answers' }),
    ).toHaveAttribute('href', '/dashboard/priorities/p1?getAnswers=1')
    expect(screen.getByText('Top themes')).toBeInTheDocument()
  })

  it('shows everything once there is a good read', () => {
    renderView(results())

    const read = screen.getByTestId('results-read-quality')
    expect(read).not.toHaveTextContent('good read')
    expect(read).toHaveTextContent("You've heard from every group.")
    expect(read).not.toHaveTextContent('may not reflect')
    expect(
      screen.queryByRole('link', { name: 'Get answers' }),
    ).not.toBeInTheDocument()
    expect(screen.getByText('Top themes')).toBeInTheDocument()
    expect(
      screen.getByText('Who answered, by age, gender and race'),
    ).toBeInTheDocument()
    expect(screen.getByTestId('who-answered-area')).toBeInTheDocument()
  })

  it('leads with who answered and Download all responses', () => {
    renderView(results())

    expect(screen.getByText('What we heard on Flooding')).toBeInTheDocument()
    expect(
      screen.getByText('25 people have answered so far (25 by text).'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Download all responses' }),
    ).toHaveAttribute('href', '/api/v1/priorities/p1/results/comments/download')
  })

  it('lists each area by how well it was heard from, with counts', () => {
    renderView(results())

    const card = screen.getByTestId('who-answered-area')
    expect(
      within(card).getByRole('heading', { name: 'Who answered, by area' }),
    ).toBeInTheDocument()
    // 0.3 of 25 is 8 answers against 15 expected: a bit under.
    const bit = within(card).getByTestId('who-answered-area-short')
    expect(bit).toHaveTextContent('Heard from a bit less1 area')
    expect(bit).toHaveTextContent('West Asheville8 of 2560% of residents')
    // A place with no name yet is named in words, never by its number.
    const met = within(card).getByTestId('who-answered-area-met')
    expect(met).toHaveTextContent('A part of Asheville18 of 2540% of residents')
    expect(within(card).queryByText(/Tract/)).toBeNull()
    expect(
      within(card).getByText('West Asheville answered a bit under its share.', {
        exact: false,
      }),
    ).toBeInTheDocument()
    expect(
      within(card).getByText(
        'Residents: registered voters in Asheville by area (L2). Answers: everyone who answered on this priority.',
      ),
    ).toBeInTheDocument()
  })

  it('says where answers came from shows up as people reply', () => {
    renderView(
      results({
        places: [],
        respondents: {
          total: 0,
          byChannel: { text: 0, phoneBanking: 0, doorKnocking: 0 },
          joinedCivicPanel: 0,
        },
      }),
    )

    expect(
      screen.getByText(
        'Where answers came from shows up here as people reply.',
      ),
    ).toBeInTheDocument()
  })

  it('never says people have yet to reply once they have', () => {
    renderView(results({ places: [] }))

    expect(
      screen.getByText("Where answers came from isn't available yet."),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(
        'Where answers came from shows up here as people reply.',
      ),
    ).not.toBeInTheDocument()
  })

  it('offers no download before anyone has answered', () => {
    renderView(
      results({
        respondents: {
          total: 0,
          byChannel: { text: 0, phoneBanking: 0, doorKnocking: 0 },
          joinedCivicPanel: 0,
        },
        themes: [],
      }),
    )

    expect(
      screen.queryByRole('link', { name: 'Download all responses' }),
    ).not.toBeInTheDocument()
  })

  it('shows the themes across every send, with how many people each covers', () => {
    renderView(results())

    expect(screen.getByText('Top themes')).toBeInTheDocument()
    expect(screen.getByText('Drains back up into homes')).toBeInTheDocument()
    expect(screen.getByText('14 people')).toBeInTheDocument()
    expect(
      screen.queryByText('Updating with the latest answers.'),
    ).not.toBeInTheDocument()
  })

  it('numbers the themes in the order they come, first as #1', () => {
    renderView(
      results({
        themes: [
          { id: 't1', title: 'Drains', summary: 'Overflow.', people: 14 },
          { id: 't2', title: 'Insurance', summary: 'Premiums.', people: 9 },
        ],
      }),
    )

    const items = screen.getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('#1')
    expect(items[0]).toHaveTextContent('Drains')
    expect(items[1]).toHaveTextContent('#2')
    expect(items[1]).toHaveTextContent('Insurance')
    expect(screen.getByLabelText('Rank 1')).toHaveTextContent('#1')
    expect(screen.getByLabelText('Rank 2')).toHaveTextContent('#2')
  })

  const signalThemes = results({
    themes: [
      {
        id: 't1',
        title: 'Drains',
        summary: 'Overflow.',
        people: 14,
        voices: 'strong',
      },
      {
        id: 't2',
        title: 'Insurance',
        summary: 'Premiums.',
        people: 9,
        voices: 'fair',
      },
      {
        id: 't3',
        title: 'Parking',
        summary: 'Too few spots.',
        people: 4,
        voices: 'thin',
      },
    ],
  })

  it('labels each theme by how strong a signal it is, in color', () => {
    renderView(signalThemes)

    expect(screen.getByText('Strong signal')).toHaveClass(
      'bg-success-background',
      'text-success-dark',
    )
    expect(screen.getByText('Solid signal')).toHaveClass(
      'bg-warning-background',
      'text-warning-dark',
    )
    expect(screen.getByText('Low signal')).toHaveClass(
      'bg-error-background',
      'text-error-dark',
    )
    expect(screen.queryByText(/Enough voices/)).not.toBeInTheDocument()
  })

  it.each([
    [
      'strong signal',
      'Every group in Asheville had enough people weigh in on this.',
    ],
    [
      'solid signal',
      'At least half the groups in Asheville had enough people weigh in on this.',
    ],
    [
      'low signal',
      'Fewer than half the groups in Asheville had enough people weigh in on this.',
    ],
  ])('explains %s one tap away', async (label, meaning) => {
    // A touch tap, the phone case openOnClick exists for: a mouse click
    // would hover-open the tooltip and then toggle it shut.
    const user = userEvent.setup()
    renderView(signalThemes)

    expect(screen.queryByText(meaning)).not.toBeInTheDocument()

    await user.pointer({
      keys: '[TouchA]',
      target: screen.getByRole('button', { name: `What does ${label} mean?` }),
    })

    expect((await screen.findAllByText(meaning)).length).toBeGreaterThan(0)
    // The info button sits on the clickable theme card; a tap on it must
    // not open the theme's responses.
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'What we heard on Flooding',
      }),
    ).toBeInTheDocument()
  })

  it('opens the meaning from the keyboard', async () => {
    const user = userEvent.setup()
    renderView(signalThemes)

    await user.tab()
    while (
      document.activeElement !==
      screen.getByRole('button', { name: 'What does strong signal mean?' })
    ) {
      await user.tab()
    }

    expect(
      (
        await screen.findAllByText(
          'Every group in Asheville had enough people weigh in on this.',
        )
      ).length,
    ).toBeGreaterThan(0)
  })

  it('says your district when the place is not known', async () => {
    place.current = null
    const user = userEvent.setup()
    renderView(signalThemes)

    await user.pointer({
      keys: '[TouchA]',
      target: screen.getByRole('button', {
        name: 'What does strong signal mean?',
      }),
    })

    expect(
      (
        await screen.findAllByText(
          'Every group in your district had enough people weigh in on this.',
        )
      ).length,
    ).toBeGreaterThan(0)
  })

  it('shows no label when the district could not be read', () => {
    renderView(results())

    expect(screen.queryByText(/signal/)).not.toBeInTheDocument()
  })

  it('says there are no themes yet when too few people have answered', () => {
    renderView(results({ themes: [], summarizing: false }))

    expect(
      screen.getByText('Themes show up once at least 5 people have answered.'),
    ).toBeInTheDocument()
  })

  it('says the themes are on their way while the first summary runs', () => {
    renderView(results({ themes: [], summarizing: true }))

    expect(
      screen.getByText(
        "We're reading what people said. Themes show up here soon.",
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(
        'Themes show up once at least 5 people have answered.',
      ),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('Updating with the latest answers.'),
    ).not.toBeInTheDocument()
  })

  it('keeps the themes up while new answers are being added', () => {
    renderView(results({ summarizing: true }))

    expect(screen.getByText('Drains back up into homes')).toBeInTheDocument()
    expect(
      screen.getByText('Updating with the latest answers.'),
    ).toBeInTheDocument()
  })

  it("draws the read's groups as petals against the district", () => {
    renderView(results())

    const card = screen.getByTestId('who-answered-group')
    expect(within(card).getByTestId('who-answered-petals')).toBeInTheDocument()
    expect(
      within(card).getAllByRole('img', {
        name: 'Petal chart of 25 answers compared with residents, across 3 groups by age, gender and race',
      }).length,
    ).toBeGreaterThan(0)
    for (const entry of [
      'Heard from much less',
      'Heard from a bit less',
      'About right or more',
      'Too few answers to tell',
      "Your district's share",
      'Age',
      'Gender',
    ]) {
      expect(within(card).getByText(entry)).toBeInTheDocument()
    }
    expect(within(card).queryByText(/about right$/)).not.toBeInTheDocument()
    expect(within(card).queryByText(/Invite more/)).not.toBeInTheDocument()
  })

  it('says when the district census figures are unavailable', () => {
    renderView(results({ groups: [] }))

    expect(
      screen.getByText(
        'Census figures for your district are not available yet. Email support@goodparty.org so we can look into it.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('who-answered-petals')).not.toBeInTheDocument()
  })

  it('records the view with the read status', () => {
    renderView(results())

    expect(trackEvent).toHaveBeenCalledWith(EVENTS.Priorities.ResultsViewed, {
      priorityId: 'p1',
      heldBack: false,
      readStatus: 'every_group_heard',
      answers: 25,
      answersFloor: 20,
      groupsHeard: 12,
      groupsTotal: 12,
      respondentCount: 25,
      joinedCivicPanel: 6,
      representationShown: true,
      themes: 1,
    })
  })

  it('counts the themes shown before a good read too', () => {
    renderView(
      results({
        readStatus: {
          answers: 5,
          needed: 20,
          groupsHeard: 2,
          groupsTotal: 12,
          good: false,
          status: 'tooEarly',
          underrepresented: [],
        },
      }),
    )

    const [, properties] =
      vi
        .mocked(trackEvent)
        .mock.calls.find(
          ([event]) => event === EVENTS.Priorities.ResultsViewed,
        ) ?? []
    expect(properties).toMatchObject({ heldBack: false, themes: 1 })
  })
})

describe('PriorityResultsView page top', () => {
  const omar = (
    overview: Partial<PriorityResultsOverview> = {},
  ): PriorityResults =>
    results({
      overview: {
        question: 'Should Fulshear keep its current waste provider or switch?',
        questionType: 'choice',
        counts: { sentTo: 234, responded: 122, optedOut: null },
        answers: [
          { label: 'Keep current provider', people: 80, share: 0.71 },
          { label: 'Switch providers', people: 33, share: 0.29 },
        ],
        outcome: {
          kind: 'clear',
          headline: 'Most people want to keep the current provider',
        },
        signal: 'some',
        gaps: {
          areas: ['Cross Creek Ranch', 'Fulshear Run'],
          unnamedAreas: 0,
          groups: ['people 18 to 24'],
        },
        ...overview,
      },
    })

  const outcome = () => screen.getByTestId('results-outcome')

  it('leads with the question asked under the title', () => {
    renderView(omar())

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'What we heard on Flooding',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Should Fulshear keep its current waste provider or switch?',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/have answered so far/)).not.toBeInTheDocument()
  })

  it('leaves the question out when there is none', () => {
    renderView(omar({ question: null }))

    expect(screen.queryByText(/Should Fulshear/)).not.toBeInTheDocument()
    expect(outcome()).toBeInTheDocument()
  })

  it('counts who was asked, who responded and who opted out', () => {
    renderView(omar({ counts: { sentTo: 312, responded: 148, optedOut: 6 } }))

    const stats = screen.getByTestId('results-asked')
    expect(stats).toHaveTextContent('Based on 312 people asked')
    expect(stats).toHaveTextContent('Responded14847%')
    expect(stats).toHaveTextContent('Opted out62%')
  })

  it('leaves opted out off when no send could carry one', () => {
    renderView(omar())

    const stats = screen.getByTestId('results-asked')
    expect(stats).toHaveTextContent('Responded12252%')
    expect(stats).not.toHaveTextContent('Opted out')
  })

  it('states a clear result with its signal and the answers', () => {
    renderView(omar())

    expect(
      within(outcome()).getByRole('heading', {
        name: 'Most people want to keep the current provider',
      }),
    ).toBeInTheDocument()
    expect(within(outcome()).getByText('Solid signal')).toHaveClass(
      'bg-warning-background',
    )
    expect(
      within(outcome()).getByRole('button', {
        name: 'What does solid signal mean?',
      }),
    ).toBeInTheDocument()
    expect(outcome()).toHaveTextContent('Keep current provider71% (80)')
    expect(outcome()).toHaveTextContent('Switch providers29% (33)')
  })

  it('says people are split, with the answers', () => {
    renderView(
      omar({
        outcome: { kind: 'split' },
        signal: 'strong',
        answers: [
          { label: 'Add speed humps', people: 80, share: 0.54 },
          { label: 'Leave Maple Ave as it is', people: 68, share: 0.46 },
        ],
      }),
    )

    expect(
      within(outcome()).getByRole('heading', { name: 'People are split' }),
    ).toBeInTheDocument()
    expect(within(outcome()).getByText('Strong signal')).toBeInTheDocument()
    expect(outcome()).toHaveTextContent('Add speed humps54% (80)')
    expect(outcome()).toHaveTextContent('Leave Maple Ave as it is46% (68)')
  })

  it('says there are not enough answers yet, with no numbers', () => {
    renderView(omar({ outcome: { kind: 'not_enough' }, signal: null }))

    expect(
      within(outcome()).getByRole('heading', {
        name: 'Not enough answers yet to call it',
      }),
    ).toBeInTheDocument()
    expect(outcome()).not.toHaveTextContent('%')
    expect(within(outcome()).queryByText(/signal/)).not.toBeInTheDocument()
  })

  it('shows no signal badge when there is no signal', () => {
    renderView(omar({ signal: null }))

    expect(within(outcome()).queryByText(/signal/)).not.toBeInTheDocument()
    expect(
      within(outcome()).getByRole('heading', {
        name: 'Most people want to keep the current provider',
      }),
    ).toBeInTheDocument()
  })

  it('shows no bars on an open-ended question', () => {
    renderView(
      omar({
        questionType: 'open_ended',
        answers: [],
        outcome: {
          kind: 'clear',
          headline: 'Most often, people asked to slow e-bikes on shared paths',
        },
      }),
    )

    expect(outcome()).not.toHaveTextContent('%')
  })

  it('says a solid signal is enough to act on, and who to hear from', () => {
    renderView(omar())

    expect(outcome()).toHaveTextContent(
      'This is enough to act on. To be more sure, hear from people 18 to 24, and from Cross Creek Ranch and Fulshear Run.',
    )
  })

  it('joins the areas of one street, with an Oxford comma', () => {
    renderView(
      omar({
        gaps: {
          areas: [
            'around Fulshear Lake Trce, to the southwest',
            'around Fulshear Lake Trce, to the northeast',
            'around Redbird Ln',
            'around Egret View Ln',
          ],
          areaNames: [
            { name: 'Fulshear Lake Trce', direction: 'southwest' },
            { name: 'Fulshear Lake Trce', direction: 'northeast' },
            { name: 'Redbird Ln' },
            { name: 'Egret View Ln' },
          ],
          unnamedAreas: 0,
          groups: ['people 18 to 24', 'Asian residents', 'Black residents'],
        },
      }),
    )

    expect(outcome()).toHaveTextContent(
      'hear from people 18 to 24, Asian residents, and Black residents, and from Fulshear Lake Trce (southwest and northeast), Redbird Ln, and Egret View Ln.',
    )
    expect(outcome()).not.toHaveTextContent('around')
  })

  it('puts the street of an area beside its neighborhood', () => {
    renderView(
      omar({
        gaps: {
          areas: ['West Asheville, around Haywood Rd, to the north'],
          areaNames: [
            {
              name: 'West Asheville',
              street: 'Haywood Rd',
              direction: 'north',
            },
          ],
          unnamedAreas: 0,
          groups: [],
        },
      }),
    )

    expect(outcome()).toHaveTextContent(
      'hear from West Asheville (Haywood Rd, north).',
    )
  })

  it('counts the areas with no name yet', () => {
    renderView(
      omar({
        gaps: { areas: ['Polo Ranch'], unnamedAreas: 2, groups: ['men'] },
      }),
    )

    expect(outcome()).toHaveTextContent(
      'hear from men, and from Polo Ranch and 2 other areas.',
    )
  })

  it('says a solid signal is enough when no one is missing', () => {
    renderView(omar({ gaps: { areas: [], unnamedAreas: 0, groups: [] } }))

    expect(outcome()).toHaveTextContent('This is enough to act on.')
    expect(outcome()).not.toHaveTextContent('hear from')
  })

  it('says a strong signal can be acted on with confidence', () => {
    renderView(omar({ signal: 'strong' }))

    expect(outcome()).toHaveTextContent(
      "You've heard from your whole community. Act on it with confidence.",
    )
  })

  it.each([
    ['on a low signal', { signal: 'low' as const }],
    [
      'with not enough answers',
      { outcome: { kind: 'not_enough' as const }, signal: null },
    ],
  ])('calls it real feedback worth weighing %s', (_, overview) => {
    renderView(omar(overview))

    expect(outcome()).toHaveTextContent(
      'Real feedback from 122 residents, worth weighing. To hear from all of Asheville, grow your civic panel.',
    )
    expect(
      within(outcome()).getByRole('link', { name: 'Grow your civic panel' }),
    ).toHaveAttribute('href', '/dashboard/contacts/citizens-panel?priority=p1')
  })

  it('gives no guidance before there is a result', () => {
    renderView(omar({ outcome: null }))

    expect(outcome()).not.toHaveTextContent('act on')
    expect(outcome()).not.toHaveTextContent('worth weighing')
    expect(
      within(outcome()).queryByRole('link', { name: 'Grow your civic panel' }),
    ).not.toBeInTheDocument()
  })

  it('claims no feedback before anyone has answered', () => {
    renderView(
      omar({
        outcome: { kind: 'not_enough' },
        signal: null,
        counts: { sentTo: 236, responded: 0, optedOut: null },
      }),
    )

    expect(outcome()).not.toHaveTextContent('Real feedback')
    expect(
      within(outcome()).getByRole('link', { name: 'Grow your civic panel' }),
    ).toBeInTheDocument()
  })

  it.each([
    ['on a solid signal', {}],
    ['on a strong signal', { signal: 'strong' as const }],
  ])('keeps the top free of Grow your civic panel %s', (_, overview) => {
    renderView(omar(overview))

    expect(
      within(outcome()).queryByRole('link', { name: 'Grow your civic panel' }),
    ).not.toBeInTheDocument()
  })

  it.each([
    [
      'solid',
      'some' as const,
      'A bigger civic panel means a stronger signal next time.',
    ],
    [
      'strong',
      'strong' as const,
      'Keep your civic panel growing to hear from everyone next time.',
    ],
  ])('closes a %s signal with Grow your civic panel', (_, signal, line) => {
    renderView(omar({ signal }))

    const grow = screen.getByTestId('results-grow')
    expect(grow).toHaveTextContent(line)
    expect(
      within(grow).getByRole('link', { name: 'Grow your civic panel' }),
    ).toHaveAttribute('href', '/dashboard/contacts/citizens-panel?priority=p1')
    expect(
      screen.queryByRole('link', { name: 'Get answers' }),
    ).not.toBeInTheDocument()
  })

  it('shows the summary above the stats', () => {
    renderView(
      omar({
        summary:
          'We asked 236 residents and 122 answered. Most want to keep the current provider.',
      }),
    )

    const summary = screen.getByText(/We asked 236 residents/)
    expect(screen.getByRole('heading', { name: 'Summary' })).toBeInTheDocument()
    expect(
      summary.compareDocumentPosition(screen.getByTestId('results-asked')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('shows no summary before one is written', () => {
    renderView(omar())

    expect(
      screen.queryByRole('heading', { name: 'Summary' }),
    ).not.toBeInTheDocument()
  })

  it('shows each answer with its count', () => {
    renderView(omar())

    expect(outcome()).toHaveTextContent('71% (80)')
  })

  it('drops the good read line and the read label', () => {
    renderView(omar())

    expect(screen.queryByText(/good read/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('results-read-quality')).not.toBeInTheDocument()
  })

  it('keeps everything below the top', () => {
    renderView(omar())

    expect(screen.getByText('Top themes')).toBeInTheDocument()
    expect(screen.getByTestId('who-answered-area')).toBeInTheDocument()
    expect(
      screen.getByText('Who answered, by age, gender and race'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Download all responses' }),
    ).toBeInTheDocument()
  })

  it('falls back to who answered and the read without an overview', () => {
    renderView(results())

    expect(screen.queryByTestId('results-outcome')).not.toBeInTheDocument()
    expect(screen.queryByTestId('results-asked')).not.toBeInTheDocument()
    expect(
      screen.getByText('25 people have answered so far (25 by text).'),
    ).toBeInTheDocument()
    expect(screen.getByTestId('results-read-quality')).toBeInTheDocument()
    expect(screen.queryByText(/good read/)).not.toBeInTheDocument()
  })
})

describe('PriorityResultsView theme responses', () => {
  beforeEach(() => {
    place.current = 'Asheville'
    api.reset()
  })

  it('opens a theme to read what people said, words only, and goes back', async () => {
    let asked: { id: string; themeId: string } | null = null
    api.mock(
      'GET /v1/priorities/:id/results/themes/:themeId/comments',
      ({ params }) => {
        asked = { id: params.id, themeId: params.themeId }
        return {
          status: 200,
          data: {
            themeId: 't1',
            comments: [
              { text: 'Water comes up through my floor drain.', kind: 'reply' },
              { text: 'She says the corner floods every storm.', kind: 'note' },
            ],
          },
        }
      },
    )
    const user = userEvent.setup()
    renderView(results())

    await user.click(
      screen.getByRole('button', {
        name: 'View responses for Drains back up into homes',
      }),
    )

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Drains back up into homes',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('14 people')).toBeInTheDocument()
    expect(
      await screen.findByText('Water comes up through my floor drain.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('She says the corner floods every storm.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Notes from a conversation')).toBeInTheDocument()
    expect(asked).toEqual({ id: 'p1', themeId: 't1' })
    // The poll reader's per-person controls stay off: nothing names or
    // opens a person.
    expect(
      screen.queryByRole('button', { name: /favorite/i }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /show details/i }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Top themes' }))

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'What we heard on Flooding',
      }),
    ).toBeInTheDocument()
  })

  it("downloads one theme's responses from the theme, and all of them from the top", async () => {
    api.mock('GET /v1/priorities/:id/results/themes/:themeId/comments', {
      status: 200,
      data: { themeId: 't1', comments: [] },
    })
    const user = userEvent.setup()
    renderView(results())

    expect(
      screen.getByRole('link', { name: 'Download all responses' }),
    ).toHaveAttribute('href', '/api/v1/priorities/p1/results/comments/download')

    await user.click(
      screen.getByRole('button', {
        name: 'View responses for Drains back up into homes',
      }),
    )

    const link = screen.getByRole('link', { name: 'Download responses' })
    expect(link).toHaveAttribute(
      'href',
      '/api/v1/priorities/p1/results/comments/download?themeId=t1',
    )
    expect(link).toHaveAttribute('download')
    expect(
      await screen.findByText('No responses to show for this theme.'),
    ).toBeInTheDocument()
  })

  it('says so when the responses cannot be read', async () => {
    api.mock('GET /v1/priorities/:id/results/themes/:themeId/comments', {
      status: 500,
      data: {},
    })
    const user = userEvent.setup()
    renderView(results())

    await user.click(
      screen.getByRole('button', {
        name: 'View responses for Drains back up into homes',
      }),
    )

    expect(
      await screen.findByText("We couldn't load the responses. Try again."),
    ).toBeInTheDocument()
  })

  it('opens a theme before the read is good', () => {
    renderView(
      results({
        readStatus: {
          answers: 5,
          needed: 20,
          groupsHeard: 2,
          groupsTotal: 12,
          good: false,
          status: 'tooEarly',
          underrepresented: [],
        },
      }),
    )

    expect(
      screen.getByRole('button', {
        name: 'View responses for Drains back up into homes',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Download all responses' }),
    ).toBeInTheDocument()
  })
})

describe('PriorityResultsLoader', () => {
  beforeEach(() => {
    testQueryClient.clear()
  })

  it('loads the results in the browser and shows them', async () => {
    let asked: string | undefined
    api.mock('GET /v1/priorities/:id/results', ({ params }) => {
      asked = params.id
      return { status: 200, data: results() }
    })

    render(<PriorityResultsLoader priorityId="p1" title="Flooding" />)

    expect(screen.getByText('Loading what we heard…')).toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { name: 'What we heard on Flooding' }),
    ).toBeInTheDocument()
    expect(asked).toBe('p1')
  })

  it('says so when the results could not be loaded', async () => {
    api.mock('GET /v1/priorities/:id/results', {
      status: 500,
      data: { message: 'down' },
    })

    render(<PriorityResultsLoader priorityId="p1" title="Flooding" />)

    expect(
      await screen.findByText(
        "We couldn't load what we heard. Refresh the page to try again.",
      ),
    ).toBeInTheDocument()
  })
})
