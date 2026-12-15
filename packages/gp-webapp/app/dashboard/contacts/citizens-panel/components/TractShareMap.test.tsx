import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import {
  placeMapItems,
  TractShareMap,
  type TractShareItem,
} from './TractShareMap'

// The basemap and deck.gl are stood in for, and record what they were given:
// what this file protects is what is drawn, the list, the legend and what a
// browser with no WebGL gets, and maplibre refuses one from its constructor.
interface DrawnTract {
  petal: { key: string; bucket: string }
  polygon: number[][][]
}
interface RecordedLayer {
  data: DrawnTract[]
  getFillColor: (tract: DrawnTract) => number[]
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
  PolygonLayer: class {
    data: DrawnTract[]
    getFillColor: (tract: DrawnTract) => number[]
    constructor(props: RecordedLayer) {
      this.data = props.data
      this.getFillColor = props.getFillColor
    }
  },
}))

vi.mock('appEnv', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  NEXT_PUBLIC_GEOAPIFY_TILES_KEY: 'test-key',
}))

const square = (
  west: number,
  south: number,
): { type: 'Polygon'; coordinates: [number, number][][] } => ({
  type: 'Polygon',
  coordinates: [
    [
      [west, south],
      [west + 0.01, south],
      [west + 0.01, south + 0.01],
      [west, south + 0.01],
      [west, south],
    ],
  ],
})

const ITEMS: TractShareItem[] = [
  {
    key: '48157673101',
    label: 'Around Main St',
    districtShare: 0.5,
    memberShare: 0.75,
    tracts: ['48157673101'],
  },
  {
    key: '48157673102',
    label: 'West Fulshear',
    districtShare: 0.5,
    memberShare: 0.25,
    tracts: ['48157673102'],
  },
]

const mockShapes = () =>
  api.mock('GET /v1/contacts/civic-panel/tract-shapes', {
    status: 200,
    data: {
      shapes: [
        { tract: '48157673101', shape: square(-95.9, 29.69) },
        { tract: '48157673102', shape: square(-95.91, 29.69) },
      ],
    },
  })

beforeEach(() => {
  construction.failure = null
  construction.built = 0
  construction.options = []
  construction.layers = []
})

describe('TractShareMap', () => {
  it('draws the map from the outlines and lists every place, furthest under first', async () => {
    mockShapes()
    render(
      <TractShareMap
        items={ITEMS}
        caption="Each tract is shaded."
        label="Map of your district by share of members"
        testId="tract-map"
      />,
    )

    await waitFor(() => expect(construction.built).toBe(1))
    const list = screen.getByRole('list', {
      name: 'Map of your district by share of members',
    })
    const rows = within(list).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('West Fulshear50% of its share')
    expect(rows[1]).toHaveTextContent('Around Main St150% of its share')
    expect(screen.getByText('More than their share')).toBeInTheDocument()
    expect(screen.getByText('Fewer than their share')).toBeInTheDocument()
  })

  it('shades each tract by its place, blue over its share and orange under', async () => {
    mockShapes()
    render(
      <TractShareMap
        items={ITEMS}
        caption="Each tract is shaded."
        label="Map"
        testId="tract-map"
      />,
    )

    await waitFor(() => expect(construction.layers).toHaveLength(1))
    const [layer] = construction.layers
    const drawn = layer?.data ?? []
    expect(drawn.map((tract) => [tract.petal.key, tract.petal.bucket])).toEqual(
      [
        ['48157673101', 'over'],
        ['48157673102', 'under'],
      ],
    )
    const [over, under] = drawn.map((tract) => layer?.getFillColor(tract))
    expect(over?.slice(0, 3)).toEqual([30, 99, 236])
    expect(under?.slice(0, 3)).toEqual([234, 88, 12])
    const [[west, south] = [], [east, north] = []] =
      construction.options[0]?.bounds ?? []
    expect(west).toBeCloseTo(-95.91)
    expect(south).toBeCloseTo(29.69)
    expect(east).toBeCloseTo(-95.89)
    expect(north).toBeCloseTo(29.7)
  })

  it('keeps the map across a re-render with the same places', async () => {
    mockShapes()
    const props = {
      caption: 'Each tract is shaded.',
      label: 'Map',
      testId: 'tract-map',
    }
    const { rerender } = render(
      <TractShareMap items={ITEMS.map((item) => ({ ...item }))} {...props} />,
    )
    await waitFor(() => expect(construction.built).toBe(1))

    rerender(
      <TractShareMap items={ITEMS.map((item) => ({ ...item }))} {...props} />,
    )

    expect(construction.built).toBe(1)
  })

  it('asks for every tract of a large area, a request at a time', async () => {
    const tracts = Array.from(
      { length: 450 },
      (_, i) => `48157${String(i).padStart(6, '0')}`,
    )
    const asked: string[][] = []
    api.mock('GET /v1/contacts/civic-panel/tract-shapes', ({ query }) => {
      const batch = query.tracts.split(',')
      asked.push(batch)
      return {
        status: 200,
        data: {
          shapes: batch.map((tract, i) => ({
            tract,
            shape: square(-95.9 + i * 0.01, 29.69),
          })),
        },
      }
    })
    render(
      <TractShareMap
        items={[{ ...ITEMS[0]!, tracts }]}
        caption="Each part is shaded."
        label="Map"
        testId="tract-map"
      />,
    )

    await waitFor(() => expect(construction.built).toBe(1))
    expect(asked.map((batch) => batch.length)).toEqual([400, 50])
    expect(new Set(asked.flat()).size).toBe(450)
  })

  it('says the map could not be drawn instead of throwing', async () => {
    construction.failure = new Error('Failed to initialize WebGL')
    mockShapes()
    render(
      <TractShareMap
        items={ITEMS}
        caption="Each tract is shaded."
        label="Map"
        testId="tract-map"
      />,
    )

    expect(
      await screen.findByText(/could not be drawn on this device/),
    ).toBeInTheDocument()
    expect(screen.getByText('West Fulshear')).toBeInTheDocument()
  })

  it('keeps the list when the outlines cannot be read', async () => {
    api.mock('GET /v1/contacts/civic-panel/tract-shapes', {
      status: 502,
      data: { message: 'Census tract outlines are unavailable' },
    })
    render(
      <TractShareMap
        items={ITEMS}
        caption="Each tract is shaded."
        label="Map"
        testId="tract-map"
      />,
    )

    expect(await screen.findByText(/map couldn't load/)).toBeInTheDocument()
    expect(screen.getByText('West Fulshear')).toBeInTheDocument()
    expect(construction.built).toBe(0)
  })

  it('lists precincts with no map, since they have no outline', () => {
    render(
      <TractShareMap
        items={ITEMS.map((item) => ({ ...item, tracts: [] }))}
        caption="Each precinct's share."
        label="Map"
        testId="tract-map"
      />,
    )

    expect(screen.getByText('West Fulshear')).toBeInTheDocument()
    expect(construction.built).toBe(0)
  })
})

describe('placeMapItems', () => {
  it('draws nothing while no member has a known place', () => {
    const items = placeMapItems({
      placeKind: 'tract',
      groups: [],
      places: [
        { key: 'a', name: '1.01', districtShare: 0.5, members: 0 },
        { key: 'b', name: '1.02', districtShare: 0.5, members: 0 },
      ],
    })
    expect(items).toEqual([])
  })

  it('keeps only the places that hold a major share of the district', () => {
    const items = placeMapItems({
      placeKind: 'tract',
      groups: [],
      places: [
        { key: 'a', name: '1.01', districtShare: 0.98, members: 30 },
        { key: 'b', name: '1.02', districtShare: 0.02, members: 10 },
      ],
    })
    expect(items.map((item) => item.key)).toEqual(['a'])
    expect(items[0]?.memberShare).toBe(0.75)
  })

  it("compares each tract's share of members with its share of the district", () => {
    const items = placeMapItems({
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
    })
    expect(items).toEqual([
      {
        key: 'a',
        label: 'Tract 1.01',
        districtShare: 0.5,
        memberShare: 0.75,
        tracts: ['a'],
      },
      {
        key: 'b',
        label: 'West Asheville',
        districtShare: 0.5,
        memberShare: 0.25,
        tracts: ['b'],
      },
    ])
  })

  it('names a precinct as filed, with no tracts to draw', () => {
    const [item, empty] = placeMapItems({
      placeKind: 'precinct',
      groups: [],
      places: [
        { key: 'p', name: '01.1', districtShare: 0.5, members: 4 },
        { key: 'q', name: '01.2', districtShare: 0.5, members: 0 },
      ],
    })
    expect(item).toMatchObject({
      label: 'Precinct 01.1',
      memberShare: 1,
      tracts: [],
    })
    expect(empty).toMatchObject({ label: 'Precinct 01.2', memberShare: 0 })
  })
})
