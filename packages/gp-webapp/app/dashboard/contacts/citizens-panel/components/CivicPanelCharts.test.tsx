import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { CivicPanelCompositionGroup } from '@goodparty_org/contracts'
import { CivicPanelBloom, groupBloomItems } from './CivicPanelBloom'
import { CivicPanelHero } from './CivicPanelHero'

const GOAL = 240

const GROUPS: CivicPanelCompositionGroup[] = [
  { group: 'age18to24', districtShare: 0.11, memberShare: 0.03 },
  { group: 'age25to34', districtShare: 0.18, memberShare: 0.11 },
  { group: 'age35to44', districtShare: 0.17, memberShare: 0.18 },
  { group: 'age45to54', districtShare: 0.16, memberShare: 0.19 },
  { group: 'age55to64', districtShare: 0.17, memberShare: 0.22 },
  { group: 'age65plus', districtShare: 0.21, memberShare: 0.27 },
  { group: 'women', districtShare: 0.52, memberShare: 0.57 },
  { group: 'men', districtShare: 0.48, memberShare: 0.43 },
  { group: 'white', districtShare: 0.78, memberShare: 0.84 },
  { group: 'black', districtShare: 0.1, memberShare: 0.06 },
  { group: 'hispanic', districtShare: 0.07, memberShare: 0.06 },
  { group: 'asian', districtShare: 0.04, memberShare: 0.04 },
]

const viewBoxOf = (svg: Element) => {
  const [x = 0, y = 0, width = 0, height = 0] = (
    svg.getAttribute('viewBox') ?? ''
  )
    .split(' ')
    .map(Number)
  return { x, y, width, height }
}

// The widest a 12px label could run, at about 7px a character.
const labelLines = (text: Element): string[] => {
  const spans = [...text.querySelectorAll('tspan')]
  if (spans.length > 0) return spans.map((span) => span.textContent ?? '')
  // A one-line label is the text itself, less its hover title.
  const title = text.querySelector('title')?.textContent ?? ''
  return [(text.textContent ?? '').slice(title.length)]
}

const labelWidth = (text: Element) =>
  Math.max(...labelLines(text).map((line) => line.length * 7))

// Every label must sit inside its chart's frame: the chart scales to the
// card, so a label past the frame would clip or push the page sideways.
const expectLabelsInside = (svg: Element, offsetX = 0) => {
  const box = viewBoxOf(svg)
  for (const text of svg.querySelectorAll('text')) {
    if (!text.classList.contains('text-xs')) continue
    const x = Number(text.getAttribute('x')) + offsetX
    const width = labelWidth(text)
    const anchor = text.getAttribute('text-anchor')
    const left =
      anchor === 'end' ? x - width : anchor === 'middle' ? x - width / 2 : x
    expect(left).toBeGreaterThanOrEqual(box.x)
    expect(left + width).toBeLessThanOrEqual(box.x + box.width)
  }
}

describe('CivicPanelBloom', () => {
  it('counts the groups about right and labels each petal with both shares', () => {
    const { container } = render(
      <CivicPanelBloom items={groupBloomItems(GROUPS)} showNext />,
    )
    expect(
      screen.getAllByRole('img', {
        name: '9 of 12 groups are about right or more on your civic panel.',
        hidden: true,
      }),
    ).toHaveLength(2)
    expect(screen.getAllByText('9 of 12')).toHaveLength(2)
    // Both shares list under the flower at every width; around it, only
    // the names.
    const list = screen.getByRole('list')
    expect(list).not.toHaveClass('sm:hidden')
    const [around] = container.querySelectorAll('svg')
    expect(around?.textContent).not.toMatch(/%/)
    expect(within(list).getByText('18 to 24')).toBeInTheDocument()
    expect(
      within(list).getByText('11% of residents, 3% of members'),
    ).toBeInTheDocument()
    expect(screen.getAllByText('about right')).toHaveLength(2)
    expect(screen.queryByText(/share/)).not.toBeInTheDocument()
    // Who to invite is the API's call, so the petals never name one.
    expect(screen.queryByText(/^Invite more/)).not.toBeInTheDocument()
    expect(
      screen.queryByText('Every group is about right or more.'),
    ).not.toBeInTheDocument()
    const [labeled] = container.querySelectorAll('svg')
    if (labeled) expectLabelsInside(labeled)
  })

  it('colors the petals red, yellow and green by how well each group joined', () => {
    const { container } = render(
      <CivicPanelBloom items={groupBloomItems(GROUPS)} showNext={false} />,
    )
    const [labeled] = container.querySelectorAll('svg')
    const fills = [...(labeled?.querySelectorAll('path') ?? [])]
      .slice(1)
      .map((path) => path.getAttribute('class'))
    expect(fills).toEqual([
      'fill-destructive',
      'fill-yellow-500',
      'fill-success',
    ])

    // Only the petals carry color: every name and share reads as foreground.
    const list = screen.getByRole('list')
    for (const label of ['18 to 24', '25 to 34', '35 to 44']) {
      expect(within(list).getByText(label)).toHaveClass('text-foreground')
    }
    const names = labeled?.querySelectorAll('text.text-xs') ?? []
    expect(names.length).toBe(GROUPS.length)
    for (const name of names) {
      expect(name).toHaveClass('fill-foreground')
    }

    for (const entry of [
      'Joined much less',
      'Joined a bit less',
      'About right or more',
      'Your district',
    ]) {
      expect(screen.getByText(entry)).toBeInTheDocument()
    }
    expect(screen.queryByText('Joined more')).not.toBeInTheDocument()
  })

  it('draws no fill for a group with no answers, only its empty track, and still labels it 0%', () => {
    const none = GROUPS.map((g) =>
      g.group === 'age18to24' ? { ...g, memberShare: 0 } : g,
    )
    const { container } = render(
      <CivicPanelBloom items={groupBloomItems(none)} showNext={false} />,
    )
    const [labeled] = container.querySelectorAll('svg')
    const paths = [...(labeled?.querySelectorAll('path') ?? [])]
    const track = paths[0]?.getAttribute('d') ?? ''
    const red = paths.find(
      (path) => path.getAttribute('class') === 'fill-destructive',
    )
    // The track keeps one sector per group; the red fill holds none, since
    // 18 to 24 was the only group under half its share.
    expect(track.match(/M/g)).toHaveLength(GROUPS.length)
    expect(red?.getAttribute('d')).toBe('')
    expect(
      within(screen.getByRole('list')).getByText(
        '11% of residents, 0% of members',
      ),
    ).toBeInTheDocument()
  })

  it('says every group is about right, or nothing when the status names one', () => {
    const even = GROUPS.map((g) => ({ ...g, memberShare: g.districtShare }))
    const { unmount } = render(
      <CivicPanelBloom items={groupBloomItems(even)} showNext />,
    )
    expect(
      screen.getByText('Every group is about right or more.'),
    ).toBeInTheDocument()
    unmount()

    render(<CivicPanelBloom items={groupBloomItems(GROUPS)} showNext={false} />)
    expect(screen.queryByText(/^Invite more/)).not.toBeInTheDocument()
  })
})

describe('CivicPanelHero', () => {
  const filledSeats = (container: HTMLElement) =>
    container.querySelectorAll('circle[data-source]').length

  it('starts with every seat empty and no milestone done', () => {
    const { container } = render(
      <CivicPanelHero stage="start" members={0} goal={GOAL} />,
    )
    expect(
      screen.getByRole('heading', { name: 'Your civic panel starts here' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Every resident who says yes joins your civic panel.'),
    ).toBeInTheDocument()
    expect(filledSeats(container)).toBe(0)
    expect(screen.getByText('First yes')).toHaveTextContent('Next')
  })

  it('fills the seats as a share of the goal', () => {
    const { container } = render(
      <CivicPanelHero stage="building" members={120} goal={GOAL} />,
    )
    expect(
      screen.getByText(
        '120 residents are ready to share their views, on the way to 240.',
      ),
    ).toBeInTheDocument()
    expect(filledSeats(container)).toBe(50)
    expect(screen.getByText('Halfway')).toHaveTextContent('Done')
    expect(screen.getByText('Full civic panel')).toHaveTextContent('Next')
  })

  it('says how many joined over the bar only at the start, where the line does not', () => {
    render(<CivicPanelHero stage="start" members={0} goal={GOAL} />)
    expect(
      within(screen.getByTestId('civic-panel-hero-bar')).getByText(
        '0 of 240 residents have joined',
      ),
    ).toBeInTheDocument()
  })

  it('draws the seats from lg and a bar below it, the milestones under both', () => {
    const { container } = render(
      <CivicPanelHero stage="building" members={60} goal={GOAL} />,
    )
    const arc = container.querySelector('svg')?.parentElement
    expect(arc).toHaveClass('hidden', 'lg:flex')
    const bar = screen.getByTestId('civic-panel-hero-bar')
    expect(bar).toHaveClass('lg:hidden')
    // The line above already says how many joined, so the bar does not.
    expect(
      screen.getByText(
        '60 residents are ready to share their views, on the way to 240.',
      ),
    ).toBeInTheDocument()
    expect(
      within(bar).queryByText('60 of 240 residents have joined'),
    ).not.toBeInTheDocument()
    expect(
      within(bar).getByRole('img', {
        name: '60 of 240 residents have joined',
      }),
    ).toBeInTheDocument()
    expect(bar.querySelector('[data-source="text"]')).toHaveStyle({
      width: '25%',
    })
    const steps = screen.getByRole('list', {
      name: "Your civic panel's milestones",
    })
    expect(
      bar.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('names a precinct district by precinct, never by tract', () => {
    render(<CivicPanelHero stage="building" members={60} goal={GOAL} />)
    const arc = screen.getByTestId('civic-panel-hero-seats')
    expect(arc).toHaveAttribute(
      'aria-label',
      'Your district as 100 seats. 25 of 100 seats filled.',
    )
    expect(arc.getAttribute('aria-label')).not.toMatch(/tract/)
  })

  it('splits the bar and the seats by how members joined', () => {
    const { container } = render(
      <CivicPanelHero
        stage="exhausted"
        members={120}
        goal={GOAL}
        joinedBy={{ text: 90, door: 18, phone: 0, hand: 12 }}
      />,
    )
    const bar = screen.getByTestId('civic-panel-hero-bar')
    expect(bar.querySelector('[data-source="text"]')).toHaveStyle({
      width: '37.5%',
    })
    // Added by hand counts with the door.
    expect(bar.querySelector('[data-source="door"]')).toHaveStyle({
      width: '12.5%',
    })
    expect(bar.querySelector('[data-source="phone"]')).toBeNull()
    const legend = screen.getByTestId('civic-panel-hero-bar-legend')
    expect(within(legend).getByText('90 by text')).toBeInTheDocument()
    expect(within(legend).getByText('30 at the door')).toBeInTheDocument()
    expect(within(legend).queryByText(/by phone/)).not.toBeInTheDocument()
    expect(within(legend).queryByText('Empty seat')).not.toBeInTheDocument()

    expect(
      container.querySelectorAll('circle[data-source="text"]').length,
    ).toBe(38)
    expect(
      container.querySelectorAll('circle[data-source="door"]').length,
    ).toBe(12)
    expect(
      within(screen.getByTestId('civic-panel-hero-seats-legend')).getByText(
        'Empty seat',
      ),
    ).toBeInTheDocument()
  })

  it('shows no legend before anyone joins', () => {
    render(<CivicPanelHero stage="start" members={0} goal={GOAL} />)
    expect(
      screen.queryByTestId('civic-panel-hero-bar-legend'),
    ).not.toBeInTheDocument()
  })

  it('never claims seats a ready panel lost', () => {
    render(<CivicPanelHero stage="ready" members={230} goal={GOAL} />)
    expect(
      screen.getByText(
        '230 residents are on your civic panel. Ask them what they think whenever you want to hear from your whole district.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/seats are filled/)).not.toBeInTheDocument()
  })

  it('counts the members, not the goal, once it is ready', () => {
    const { container } = render(
      <CivicPanelHero
        stage="ready"
        members={260}
        goal={GOAL}
        joinedBy={{ text: 260, door: 0, phone: 0, hand: 0 }}
      />,
    )
    expect(
      screen.getByRole('heading', { name: 'Your civic panel is ready' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        '260 residents are on your civic panel. Ask them what they think whenever you want to hear from your whole district.',
      ),
    ).toBeInTheDocument()
    expect(filledSeats(container)).toBe(100)
    expect(
      within(screen.getByTestId('civic-panel-hero-seats-legend')).getByText(
        '260 by text',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText('Empty seat')).not.toBeInTheDocument()
  })

  it('names the place when asking the full civic panel', () => {
    render(
      <CivicPanelHero
        stage="ready"
        members={GOAL}
        goal={GOAL}
        place="Asheville"
      />,
    )
    expect(
      screen.getByText(
        '240 Asheville residents are on your civic panel. Ask them what they think whenever you want to hear from all of Asheville.',
      ),
    ).toBeInTheDocument()
  })

  it('says every resident we can text has an invite', () => {
    render(<CivicPanelHero stage="exhausted" members={90} goal={GOAL} />)
    expect(
      screen.getByRole('heading', {
        name: 'Every resident we can text has an invite',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('90 of 240 residents have joined your civic panel.'),
    ).toBeInTheDocument()
  })
})

// Server and client can print a float's last digit differently, which React
// reports as a hydration mismatch, so every drawn coordinate is rounded.
describe('chart coordinates', () => {
  const COORDS = ['x', 'y', 'cx', 'cy']
  const expectRounded = (container: HTMLElement) => {
    const values = [...container.querySelectorAll('svg *')].flatMap((node) =>
      COORDS.map((name) => node.getAttribute(name)).filter(
        (value): value is string => value !== null,
      ),
    )
    const paths = [...container.querySelectorAll('svg path')].flatMap(
      (node) => (node.getAttribute('d') ?? '').match(/-?[\d.]+/g) ?? [],
    )
    expect(values.length).toBeGreaterThan(0)
    for (const value of [...values, ...paths]) {
      expect(value).toMatch(/^-?\d+(\.\d{1,2})?$/)
    }
  }

  it('rounds the hero seats', () => {
    const { container } = render(
      <CivicPanelHero stage="building" members={77} goal={GOAL} />,
    )
    expectRounded(container)
  })

  it('rounds the petals and their labels', () => {
    const { container } = render(
      <CivicPanelBloom items={groupBloomItems(GROUPS)} showNext={false} />,
    )
    expectRounded(container)
  })
})
