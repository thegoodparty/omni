import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { Color, expression, latest } from '@maplibre/maplibre-gl-style-spec'
import type { PlaceBubble } from '@goodparty_org/contracts'
import { render } from 'helpers/test-utils/render'
import {
  BUBBLE_LAYER_ID,
  BUBBLE_MAX_ZOOM,
  BUCKET_COLOR,
  BubbleCanvas,
  BubbleShareMap,
  REACH_COLOR,
  answerReachColor,
  bubbleColor,
  judgedShares,
  placeMapItems,
} from './BubbleShareMap'
import { answerReach, type BloomItem } from './panelCharts'
import { MEMBER_SHARE_COPY } from '../citizensPanelCopy'

// The basemap is stood in for, and records what it was given: what this
// file protects is what is drawn and how, the list, the legend and what a
// browser with no WebGL gets, and maplibre refuses one from its
// constructor.
interface RecordedSource {
  data: {
    features: Array<{
      geometry: { coordinates: number[] }
      properties: Record<string, number>
    }>
  }
  cluster: boolean
  clusterMaxZoom: number
  clusterProperties: Record<string, unknown>
}
interface RecordedLayer {
  id: string
  before?: string
  type: string
  filter?: unknown
  layout?: Record<string, unknown>
  paint?: Record<string, unknown>
}
type Handler = (event: unknown) => void
const construction = vi.hoisted(() => ({
  failure: null as Error | null,
  built: 0,
  fonts: ['Noto Sans Regular'] as string[] | null,
  options: [] as Array<{
    bounds?: [[number, number], [number, number]]
    maxZoom?: number
  }>,
  sources: {} as Record<string, RecordedSource>,
  layers: [] as RecordedLayer[],
  handlers: {} as Record<string, Handler>,
  eased: [] as Array<{ center: number[]; zoom: number }>,
  popup: null as string | null,
}))

vi.mock('maplibre-gl', () => ({
  default: {
    Map: class {
      constructor(options: { bounds?: [[number, number], [number, number]] }) {
        if (construction.failure) throw construction.failure
        construction.built += 1
        construction.options.push(options)
      }
      on(event: string, layerOrHandler: string | Handler, handler?: Handler) {
        const key =
          typeof layerOrHandler === 'string'
            ? `${event}:${layerOrHandler}`
            : event
        construction.handlers[key] = handler ?? (layerOrHandler as Handler)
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
      getCanvas() {
        return document.createElement('canvas')
      }
      getStyle() {
        return {
          layers: construction.fonts
            ? [
                {
                  type: 'symbol',
                  layout: { 'text-font': ['Noto Sans Italic'] },
                },
                { type: 'symbol', layout: { 'text-font': construction.fonts } },
                {
                  id: 'label_town',
                  type: 'symbol',
                  'source-layer': 'place',
                  layout: { 'text-font': construction.fonts },
                },
              ]
            : [],
        }
      }
      getSource(id: string) {
        const source = construction.sources[id]
        return source
          ? {
              ...source,
              getClusterExpansionZoom: async () => 22,
              setData: (data: RecordedSource['data']) => {
                source.data = data
              },
            }
          : undefined
      }
      addSource(id: string, source: RecordedSource) {
        construction.sources[id] = source
      }
      addLayer(layer: RecordedLayer, before?: string) {
        construction.layers.push({ ...layer, before })
      }
      getLayer(id: string) {
        return construction.layers.find((layer) => layer.id === id)
      }
      removeLayer(id: string) {
        construction.layers = construction.layers.filter(
          (layer) => layer.id !== id,
        )
      }
      removeSource(id: string) {
        delete construction.sources[id]
      }
      setPaintProperty() {
        return undefined
      }
      easeTo(to: { center: number[]; zoom: number }) {
        construction.eased.push(to)
      }
    },
    AttributionControl: class {},
    NavigationControl: class {},
    Popup: class {
      setLngLat() {
        return this
      }
      setText(text: string) {
        construction.popup = text
        return this
      }
      addTo() {
        return this
      }
      remove() {
        return this
      }
    },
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
  { lat: 29.69175, lng: -95.90025, people: 12, share: 0.8, districtShare: 0.3 },
  { lat: 29.70075, lng: -95.90775, people: 1, share: 0.2, districtShare: 0.4 },
]

const props = {
  caption: 'Each area compares.',
  copy: MEMBER_SHARE_COPY,
  label: 'Map of where members live, compared with residents',
  peopleText: (people: number) => `${people} members`,
  testId: 'bubble-map',
}

const loaded = async () => {
  await waitFor(() => expect(construction.handlers['style.load']).toBeDefined())
  construction.handlers['style.load']?.({})
}

beforeEach(() => {
  construction.failure = null
  construction.built = 0
  construction.fonts = ['Noto Sans Regular']
  construction.options = []
  construction.sources = {}
  construction.layers = []
  construction.handlers = {}
  construction.eased = []
  construction.popup = null
})

describe('BubbleShareMap', () => {
  it('lists every place by name in one text color, furthest under first', async () => {
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)

    await waitFor(() => expect(construction.built).toBe(1))
    expect(screen.getByText('Each area compares.')).toBeInTheDocument()
    const list = screen.getByRole('list', { name: props.label })
    const rows = within(list).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent(
      'West Fulshear50% of residents, 25% of members',
    )
    expect(rows[1]).toHaveTextContent(
      'Around Main St50% of residents, 75% of members',
    )
    expect(list).not.toHaveTextContent(/share/)
    for (const row of rows) {
      expect(row).toHaveClass('text-foreground')
      expect(row.innerHTML).not.toMatch(/text-warning|text-muted/)
    }
    const legend = screen.getByText('Joined more').parentElement
    expect(legend).toHaveClass('text-foreground')
    expect(screen.getByText('Joined less')).toBeInTheDocument()
    expect(screen.getByText('About right')).toBeInTheDocument()
  })

  it('puts each cell at its center, a cell of one included, clustered by summed people and shares', async () => {
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)
    await loaded()

    const source = construction.sources['bubble-share']
    expect(source?.cluster).toBe(true)
    expect(source?.clusterMaxZoom).toBeLessThan(BUBBLE_MAX_ZOOM)
    expect(Object.keys(source?.clusterProperties ?? {}).sort()).toEqual([
      'districtShare',
      'people',
      'share',
    ])
    expect(
      source?.data.features.map(({ geometry, properties }) => [
        geometry.coordinates,
        properties.people,
      ]),
    ).toEqual([
      [[-95.90025, 29.69175], 12],
      [[-95.90775, 29.70075], 1],
    ])
    expect(Object.keys(source?.data.features[0]?.properties ?? {})).toEqual([
      'people',
      'share',
      'districtShare',
    ])
    const [options] = construction.options
    expect(options?.maxZoom).toBe(BUBBLE_MAX_ZOOM)
    const [[west, south] = [], [east, north] = []] = options?.bounds ?? []
    expect(west).toBeCloseTo(-95.9085)
    expect(south).toBeCloseTo(29.691)
    expect(east).toBeCloseTo(-95.8995)
    expect(north).toBeCloseTo(29.7015)
  })

  it('draws every bubble fully opaque, about even in the darker gray', async () => {
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)
    await loaded()

    const circles = construction.layers.find(({ id }) => id === BUBBLE_LAYER_ID)
    expect(circles?.paint?.['circle-opacity']).toBe(1)
    expect(circles?.paint?.['circle-color']).toEqual(bubbleColor)
    expect(BUCKET_COLOR).toEqual({
      over: 'rgb(30, 99, 236)',
      under: 'rgb(234, 88, 12)',
      even: 'rgb(89, 92, 95)',
    })
  })

  it('says what a bubble holds and both of its shares, summed over a cluster', async () => {
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)
    await loaded()

    construction.handlers[`mousemove:${BUBBLE_LAYER_ID}`]?.({
      features: [
        {
          geometry: { type: 'Point', coordinates: [-95.9, 29.69] },
          properties: { people: 13, share: 0.8 + 0.2, districtShare: 0.7 },
        },
      ],
    })
    expect(construction.popup).toBe(
      '13 members: 70% of residents, 100% of members',
    )
  })

  it("counts a bubble of more than one in the basemap's upright font, and leaves counts off a style with none", async () => {
    const { unmount } = render(
      <BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />,
    )
    await loaded()
    const counts = construction.layers.find(({ type }) => type === 'symbol')
    expect(counts?.filter).toEqual(['>', ['get', 'people'], 1])
    expect(counts?.layout?.['text-font']).toEqual(['Noto Sans Regular'])
    unmount()

    construction.layers = []
    construction.sources = {}
    construction.handlers = {}
    construction.fonts = null
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)
    await loaded()
    expect(construction.layers.map(({ type }) => type)).toEqual(['circle'])
  })

  it("draws the bubbles and counts under the basemap's place names, so a cluster never hides a town", async () => {
    const { unmount } = render(
      <BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />,
    )
    await loaded()
    expect(construction.layers.map(({ before }) => before)).toEqual([
      'label_town',
      'label_town',
    ])
    unmount()

    // A style with no place names: the bubbles go on top.
    construction.layers = []
    construction.sources = {}
    construction.handlers = {}
    construction.fonts = null
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)
    await loaded()
    expect(construction.layers.map(({ before }) => before)).toEqual([undefined])
  })

  it("puts a place row's numbers on their own line under its name, so a long name never squeezes them", () => {
    render(<BubbleShareMap items={ITEMS} bubbles={[]} {...props} />)
    const list = screen.getByRole('list', { name: props.label })
    const [row] = within(list).getAllByRole('listitem')
    expect(row).toHaveClass('flex-col')
    const [name, value] = [...(row?.children ?? [])]
    expect(name).toHaveTextContent('West Fulshear')
    expect(value).toHaveTextContent('50% of residents, 25% of members')
  })

  it('unfolds a cluster when it is clicked, never past the cap', async () => {
    render(<BubbleShareMap items={ITEMS} bubbles={BUBBLES} {...props} />)
    await loaded()

    construction.handlers[`click:${BUBBLE_LAYER_ID}`]?.({
      features: [
        {
          geometry: { type: 'Point', coordinates: [-95.9, 29.69] },
          properties: { cluster_id: 7, people: 13 },
        },
      ],
    })

    await waitFor(() =>
      expect(construction.eased).toEqual([
        { center: [-95.9, 29.69], zoom: BUBBLE_MAX_ZOOM },
      ]),
    )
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

    expect(screen.getByText('Each area compares.')).toBeInTheDocument()
    expect(screen.getByText('West Fulshear')).toBeInTheDocument()
    expect(construction.built).toBe(0)
  })
})

// A cell with people beside the residents nobody mapped lives among, as
// in a small Texas city: three people where 1% of the district lives, in
// a half-mile square holding a fifth of it.
const HEARD_CELL: PlaceBubble = {
  lat: 29.69175,
  lng: -95.90025,
  people: 3,
  share: 0.1,
  districtShare: 0.01,
  areaShare: 0.1,
  areaDistrictShare: 0.2,
}
const UNHEARD: PlaceBubble[] = [
  { lat: 29.69625, lng: -95.90625, people: 0, share: 0, districtShare: 0.1 },
  { lat: 29.68875, lng: -95.89875, people: 0, share: 0, districtShare: 0.09 },
]

// What maplibre's clustered source hands the paint: the sums of the
// clusterProperties, and a point_count.
const clusterOf = (bubbles: PlaceBubble[]) => ({
  cluster: true,
  cluster_id: 1,
  point_count: bubbles.length,
  people: bubbles.reduce((sum, b) => sum + b.people, 0),
  share: bubbles.reduce((sum, b) => sum + b.share, 0),
  districtShare: bubbles.reduce((sum, b) => sum + b.districtShare, 0),
})

const paintOf = (properties: Record<string, number | boolean>) => {
  const compiled = expression.createExpression(
    bubbleColor,
    latest.paint_circle['circle-color'],
  )
  if (compiled.result !== 'success') throw new Error('bad expression')
  return compiled.value.evaluate({ zoom: 12 }, { type: 'Point', properties })
}

describe('BubbleShareMap residents nobody answered from', () => {
  it('clusters them with the cells but never draws or counts them', async () => {
    render(
      <BubbleShareMap
        items={ITEMS}
        bubbles={[HEARD_CELL, ...UNHEARD]}
        {...props}
      />,
    )
    await loaded()

    const source = construction.sources['bubble-share']
    expect(
      source?.data.features.map(({ properties }) => properties.people),
    ).toEqual([3, 0, 0])
    const circles = construction.layers.find(({ id }) => id === BUBBLE_LAYER_ID)
    expect(circles?.filter).toEqual(['>', ['get', 'people'], 0])
    const counts = construction.layers.find(({ type }) => type === 'symbol')
    expect(counts?.filter).toEqual(['>', ['get', 'people'], 1])
    const [options] = construction.options
    const [[west, south] = [], [east, north] = []] = options?.bounds ?? []
    expect(west).toBeCloseTo(-95.901)
    expect(east).toBeCloseTo(-95.8995)
    expect(south).toBeCloseTo(29.691)
    expect(north).toBeCloseTo(29.6925)
  })

  it('colors a cluster around them orange, where its cells alone read blue', () => {
    expect(paintOf(clusterOf([HEARD_CELL, ...UNHEARD]))).toEqual(
      Color.parse(BUCKET_COLOR.under),
    )
    expect(judgedShares(clusterOf([HEARD_CELL, ...UNHEARD]), true)).toEqual({
      share: 0.1,
      districtShare: 0.2,
    })
    expect(paintOf(clusterOf([HEARD_CELL, HEARD_CELL]))).toEqual(
      Color.parse(BUCKET_COLOR.over),
    )
  })

  it('colors a cell standing alone by its half-mile square, not its own few homes', () => {
    const lone = {
      people: 3,
      share: 0.1,
      districtShare: 0.01,
      areaShare: 0.1,
      areaDistrictShare: 0.2,
    }
    expect(paintOf(lone)).toEqual(Color.parse(BUCKET_COLOR.under))
    expect(paintOf({ ...lone, areaShare: 0.2 })).toEqual(
      Color.parse(BUCKET_COLOR.even),
    )
    expect(judgedShares(lone, false)).toEqual({
      share: 0.1,
      districtShare: 0.2,
    })
    // Stored before cells carried their square: their own shares.
    const stored = { people: 3, share: 0.1, districtShare: 0.01 }
    expect(paintOf(stored)).toEqual(Color.parse(BUCKET_COLOR.over))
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

describe('the Who answered map', () => {
  const reachPaint = (
    total: number,
    properties: Record<string, number | boolean>,
  ) => {
    const compiled = expression.createExpression(
      answerReachColor(total),
      latest.paint_circle['circle-color'],
    )
    if (compiled.result !== 'success') throw new Error('bad expression')
    return compiled.value.evaluate({ zoom: 12 }, { type: 'Point', properties })
  }

  // share and districtShare out of 48 answers: few, about right by count,
  // much less, a bit less, and well over.
  const CASES = [
    { share: 0, districtShare: 0.02 },
    { share: 0.1, districtShare: 0.125 },
    { share: 0.02, districtShare: 0.2 },
    { share: 0.15, districtShare: 0.25 },
    { share: 0.4, districtShare: 0.1 },
  ]

  it('colors a lone cell and a cluster in the same bucket as the rows', () => {
    const reaches = CASES.map(({ share, districtShare }) =>
      answerReach({ districtShare, answers: share * 48, total: 48 }),
    )
    expect(reaches).toEqual(['few', 'met', 'low', 'short', 'met'])
    CASES.forEach(({ share, districtShare }, i) => {
      const expected = Color.parse(REACH_COLOR[reaches[i]!])
      const lone = {
        people: 3,
        share: 0.01,
        districtShare: 0.01,
        areaShare: share,
        areaDistrictShare: districtShare,
      }
      expect(reachPaint(48, lone)).toEqual(expected)
      expect(
        reachPaint(48, {
          cluster: true,
          cluster_id: 1,
          point_count: 2,
          people: 3,
          share,
          districtShare,
        }),
      ).toEqual(expected)
    })
  })

  it('draws the district outline when it arrives after the map, and drops it', async () => {
    const outline = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [-95.91, 29.68],
          [-95.89, 29.68],
          [-95.89, 29.7],
          [-95.91, 29.68],
        ],
      ],
    }
    const canvas = (withOutline: boolean) => (
      <BubbleCanvas
        bubbles={BUBBLES}
        label={props.label}
        peopleText={props.peopleText}
        copy={MEMBER_SHARE_COPY}
        answersTotal={48}
        outline={withOutline ? outline : undefined}
      />
    )
    const { rerender } = render(canvas(false))
    await loaded()
    expect(construction.sources['bubble-share-outline']).toBeUndefined()

    rerender(canvas(true))
    await waitFor(() =>
      expect(construction.sources['bubble-share-outline']).toBeDefined(),
    )
    expect(
      construction.layers.find(({ id }) => id === 'bubble-share-outline')
        ?.before,
    ).toBe(BUBBLE_LAYER_ID)

    rerender(canvas(false))
    await waitFor(() =>
      expect(construction.sources['bubble-share-outline']).toBeUndefined(),
    )
    expect(
      construction.layers.some(({ id }) => id === 'bubble-share-outline'),
    ).toBe(false)
  })
})
