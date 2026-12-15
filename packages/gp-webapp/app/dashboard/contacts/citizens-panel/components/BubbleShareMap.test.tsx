import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import type { PlaceBubble } from '@goodparty_org/contracts'
import { render } from 'helpers/test-utils/render'
import { BubbleShareMap, placeMapItems } from './BubbleShareMap'
import type { BloomItem } from './panelCharts'

// The basemap and deck.gl are stood in for, and record what they were given:
// what this file protects is what is drawn, the list, the legend and what a
// browser with no WebGL gets, and maplibre refuses one from its constructor.
interface DrawnBubble {
  bubble: PlaceBubble
  petal: { bucket: string }
  radius: number
}
interface RecordedLayer {
  data: DrawnBubble[]
  getPosition: (bubble: DrawnBubble) => number[]
  getFillColor: (bubble: DrawnBubble) => number[]
}
const construction = vi.hoisted(() => ({
  failure: null as Error | null,
  built: 0,
  options: [] as Array<{ bounds?: [[number, number], [number, number]] }>,
  layers: [] as RecordedLayer[],
}))

vi.mock('maplibre-gl', () => ({
  default: {
    Map: class {
      constructor(options: { bounds?: [[number, number], [number, number]] }) {
        if (construction.failure) throw construction.failure
        construction.built += 1
        construction.options.push(options)
      }
      on() {
        return undefined
      }
      addControl() {
        return undefined
      }
      remove() {
        return undefined
      }
      getContainer() {
        return document.createElement('div')
      }
    },
    AttributionControl: class {},
    NavigationControl: class {},
  },
}))

vi.mock('@deck.gl/mapbox', () => ({
  MapboxOverlay: class {
    setProps({ layers }: { layers: RecordedLayer[] }) {
      construction.layers = layers
    }
  },
}))

vi.mock('@deck.gl/layers', () => ({
  ScatterplotLayer: class {
    data: DrawnBubble[]
    getPosition: (bubble: DrawnBubble) => number[]
    getFillColor: (bubble: DrawnBubble) => number[]
    constructor(props: RecordedLayer) {
      this.data = props.data
      this.getPosition = props.getPosition
      this.getFillColor = props.getFillColor
    }
  },
}))

vi.mock('appEnv', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  NEXT_PUBLIC_GEOAPIFY_TILES_KEY: 'test-key',
}))

const ITEMS: BloomItem[] = [
  {
    key: '48157673101',
    label: 'Around Main St',
    districtShare: 0.5,
    memberShare: 0.75,
  },
  {
    key: '48157673102',
    label: 'West Fulshear',
    districtShare: 0.5,
    memberShare: 0.25,
  },
]

const BUBBLES: PlaceBubble[] = [
  { lat: 29.692, lng: -95.9, people: 12, share: 0.6, districtShare: 0.3 },
  { lat: 29.7, lng: -95.908, people: 3, share: 0.15, districtShare: 0.4 },
]

const props = {
  captions: { map: 'Bigger bubbles.', list: 'Each tract.' },
  label: 'Map of your district by share of members',
  peopleText: (people: number) => `${people} members`,
  testId: 'bubble-map',
}

beforeEach(() => {
  construction.failure = null
  construction.built = 0
  construction.options = []
  construction.layers = []
})

describe('BubbleShareMap', () => {
  it('draws the bubbles and lists every place by name, furthest under first', async () => {
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)

    await waitFor(() => expect(construction.built).toBe(1))
    expect(screen.getByText('Bigger bubbles.')).toBeInTheDocument()
    const list = screen.getByRole('list', { name: props.label })
    const rows = within(list).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('West Fulshear50% of its share')
    expect(rows[1]).toHaveTextContent('Around Main St150% of its share')
    expect(screen.getByText('More than their share')).toBeInTheDocument()
    expect(screen.getByText('Fewer than their share')).toBeInTheDocument()
  })

  it('puts each bubble at its square, sized by people, blue over and orange under', async () => {
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)

    await waitFor(() => expect(construction.layers).toHaveLength(1))
    const [layer] = construction.layers
    const drawn = layer?.data ?? []
    expect(drawn.map((d) => layer?.getPosition(d))).toEqual([
      [-95.9, 29.692],
      [-95.908, 29.7],
    ])
    expect(drawn[0]!.radius).toBeGreaterThan(drawn[1]!.radius)
    const [over, under] = drawn.map((d) => layer?.getFillColor(d))
    expect(over?.slice(0, 3)).toEqual([30, 99, 236])
    expect(under?.slice(0, 3)).toEqual([234, 88, 12])
    const [[west, south] = [], [east, north] = []] =
      construction.options[0]?.bounds ?? []
    expect(west).toBeCloseTo(-95.912)
    expect(south).toBeCloseTo(29.688)
    expect(east).toBeCloseTo(-95.896)
    expect(north).toBeCloseTo(29.704)
  })

  it('never draws a square with fewer than three people', async () => {
    render(
      <BubbleShareMap
        items={ITEMS}
        bubbles={[
          ...BUBBLES,
          { lat: 29.71, lng: -95.9, people: 2, share: 0.1, districtShare: 0.1 },
        ]}
        {...props}
      />,
    )

    await waitFor(() => expect(construction.layers).toHaveLength(1))
    expect(construction.layers[0]?.data).toHaveLength(2)
  })

  it('keeps the map across a re-render with the same bubbles', async () => {
    const { rerender } = render(
      <BubbleShareMap
        items={ITEMS}
        bubbles={BUBBLES.map((b) => ({ ...b }))}
        {...props}
      />,
    )
    await waitFor(() => expect(construction.built).toBe(1))

    rerender(
      <BubbleShareMap
        items={ITEMS}
        bubbles={BUBBLES.map((b) => ({ ...b }))}
        {...props}
      />,
    )

    expect(construction.built).toBe(1)
  })

  it('says the map could not be drawn instead of throwing', async () => {
    construction.failure = new Error('Failed to initialize WebGL')
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)

    expect(
      await screen.findByText(/could not be drawn on this device/),
    ).toBeInTheDocument()
    expect(screen.getByText('West Fulshear')).toBeInTheDocument()
  })

  it('lists the places alone while there are no bubbles', () => {
    render(<BubbleShareMap items={ITEMS} bubbles={[]} {...props} />)

    expect(screen.getByText('Each tract.')).toBeInTheDocument()
    expect(screen.getByText('West Fulshear')).toBeInTheDocument()
    expect(construction.built).toBe(0)
  })
})

describe('placeMapItems', () => {
  it('draws nothing while no member has a known place', () => {
    const items = placeMapItems(
      {
        placeKind: 'tract',
        groups: [],
        places: [
          { key: 'a', name: '1.01', districtShare: 0.5, members: 0 },
          { key: 'b', name: '1.02', districtShare: 0.5, members: 0 },
        ],
      },
      'Fulshear',
    )
    expect(items).toEqual([])
  })

  it('keeps only the places that hold a major share of the district', () => {
    const items = placeMapItems(
      {
        placeKind: 'tract',
        groups: [],
        places: [
          { key: 'a', name: '1.01', districtShare: 0.98, members: 30 },
          { key: 'b', name: '1.02', districtShare: 0.02, members: 10 },
        ],
      },
      'Fulshear',
    )
    expect(items.map((item) => item.key)).toEqual(['a'])
    expect(items[0]?.memberShare).toBe(0.75)
  })

  it("compares each tract's share of members with its share of the district, naming an unnamed one in words", () => {
    const items = placeMapItems(
      {
        placeKind: 'tract',
        groups: [],
        places: [
          { key: 'a', name: '1.01', districtShare: 0.5, members: 30 },
          {
            key: 'b',
            name: '1.02',
            label: 'west Asheville',
            districtShare: 0.5,
            members: 10,
          },
        ],
      },
      'Fulshear',
    )
    expect(items).toEqual([
      {
        key: 'a',
        label: 'A part of Fulshear',
        districtShare: 0.5,
        memberShare: 0.75,
      },
      {
        key: 'b',
        label: 'West Asheville',
        districtShare: 0.5,
        memberShare: 0.25,
      },
    ])
  })

  it('names a precinct as filed', () => {
    const [item, empty] = placeMapItems(
      {
        placeKind: 'precinct',
        groups: [],
        places: [
          { key: 'p', name: '01.1', districtShare: 0.5, members: 4 },
          { key: 'q', name: '01.2', districtShare: 0.5, members: 0 },
        ],
      },
      'Fulshear',
    )
    expect(item).toMatchObject({
      label: 'Precinct 01.1',
      memberShare: 1,
    })
    expect(empty).toMatchObject({ label: 'Precinct 01.2', memberShare: 0 })
  })
})
