import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import maplibregl from 'maplibre-gl'
import { DOOR_KNOCK_STATUSES } from '@goodparty_org/contracts'
import type {
  DoorKnockingPackManifest,
  DoorKnockingTurf,
} from '@goodparty_org/contracts'
import VoterMapCanvas, {
  ringInsertIndex,
  type PolygonRing,
  type RoutePin,
} from './VoterMapCanvas'
import { STATUS_RGB } from './statusPresentation'
import type { LiveLocation } from './useLiveLocation'
import type { DecodedPack } from './packDecoder'
import type { FilterResult } from './filterEngine'

const LOCATION_OFF: LiveLocation = {
  status: 'off',
  fix: null,
  approximate: false,
}

vi.mock('appEnv', () => ({ NEXT_PUBLIC_GEOAPIFY_TILES_KEY: 'test-tiles-key' }))

const { reportClientError, reportClientInterruption } = vi.hoisted(() => ({
  reportClientError: vi.fn(),
  reportClientInterruption: vi.fn(),
}))

vi.mock('@shared/observability/reportClientError', () => ({
  reportClientError,
  reportClientInterruption,
}))

interface MapEvent {
  lngLat: { lng: number; lat: number }
  point: { x: number; y: number }
  // maplibre's real MapMouseEvent carries this; the mousedown handler calls
  // it when beginDrag succeeds, so the fixture has to provide it or the
  // drag path throws before it can be exercised.
  preventDefault?: () => void
}

interface MockLayerProps {
  id: string
  data: unknown
  pickable?: boolean
  radiusMinPixels?: number
  // Which basemap layer this one is drawn beneath, in interleaved mode.
  // Undefined means "on top of the basemap", which is where every layer was
  // before the labels were lifted over the dots.
  beforeId?: string
  // Accessors the layers derive per row, so a test can ask what a given pin or
  // a given saved list would actually be drawn as. `unknown` because the mock
  // stands in for every layer on the canvas and each one has its own datum.
  getFillColor?: (datum: unknown) => number[]
  getLineColor?: (datum: unknown) => number[]
  getLineWidth?: (datum: unknown) => number
  getColor?: (datum: unknown) => number[]
}

interface PickParams {
  x: number
  y: number
  radius: number
  layerIds: string[]
}

const gl = vi.hoisted(() => {
  const handlers = new Map<string, (event?: MapEvent) => void>()
  let canvas: HTMLCanvasElement | null = null
  // The basemap's own layers, as `style.load` finds them. Empty by default so
  // the existing tests exercise the no-symbol-layer fallback; a test that
  // cares about label ordering sets its own.
  const style = { layers: [] as Array<{ id: string; type: string }> }
  const map = {
    addControl: vi.fn(),
    on: vi.fn((event: string, handler: (event?: MapEvent) => void) => {
      handlers.set(event, handler)
    }),
    getStyle: () => style,
    setPaintProperty: vi.fn(),
    setLayoutProperty: vi.fn(),
    getCanvas: () => (canvas ??= document.createElement('canvas')),
    getContainer: () => document.createElement('div'),
    unproject: vi.fn(() => ({ lng: -104.82, lat: 41.134 })),
    getZoom: () => 15,
    fitBounds: vi.fn(),
    jumpTo: vi.fn(),
    easeTo: vi.fn(),
    remove: vi.fn(),
    dragPan: { enable: vi.fn(), disable: vi.fn() },
    doubleClickZoom: { enable: vi.fn(), disable: vi.fn() },
  }
  const overlay = {
    layers: [] as MockLayerProps[],
    // How the overlay was constructed. `interleaved` is what decides whether
    // deck draws into the basemap's layer stack or as one canvas over all of
    // it, and it is a constructor-only option.
    options: null as { interleaved?: boolean } | null,
    // Stands a pin under the tap, so a test can knock on a door the way a
    // canvasser does. Keyed by layer so the vertex picking the drag handlers
    // do is unaffected.
    pickedPin: null as { object: RoutePin } | null,
    // Stands a vertex under the pointer for the drag handlers — `pickVertex`
    // reads `info.index` (not `.object`), so this shape matches.
    pickedVertex: null as { index: number } | null,
    lastPick: null as PickParams | null,
    // Real deck.gl's `LayersList` allows `null`/`false`/`undefined` entries
    // (a layer that opts itself out for this render) — `voter-dots` is one of
    // those now that `pack` can be null (ENG-11055), so the mock has to
    // tolerate it the same way.
    setProps: (props: {
      layers: Array<{ props: MockLayerProps } | null | undefined | false>
    }) => {
      overlay.layers = props.layers
        .filter(
          (layer): layer is { props: MockLayerProps } =>
            layer != null && layer !== false,
        )
        .map((layer) => layer.props)
    },
    pickObject: (params: PickParams) => {
      overlay.lastPick = params
      if (params.layerIds.includes('route-pins')) return overlay.pickedPin
      if (params.layerIds.includes('draw-vertices')) return overlay.pickedVertex
      return null
    },
  }
  return {
    handlers,
    map,
    overlay,
    style,
    mapOptions: null as { attributionControl?: unknown } | null,
    // What a browser with no WebGL does to maplibre: the constructor throws.
    constructionFailure: null as Error | null,
  }
})

vi.mock('maplibre-gl', () => ({
  default: {
    Map: class {
      constructor(options: { attributionControl?: unknown }) {
        if (gl.constructionFailure) throw gl.constructionFailure
        gl.mapOptions = options
        return gl.map
      }
    },
    NavigationControl: class {},
    AttributionControl: class {},
  },
}))

vi.mock('@deck.gl/mapbox', () => ({
  MapboxOverlay: class {
    constructor(options: { interleaved?: boolean }) {
      gl.overlay.options = options
      return gl.overlay
    }
  },
}))

vi.mock('@deck.gl/layers', () => {
  class MockLayer {
    props: MockLayerProps
    constructor(props: MockLayerProps) {
      this.props = props
    }
  }
  return {
    ScatterplotLayer: MockLayer,
    PolygonLayer: MockLayer,
    PathLayer: MockLayer,
    TextLayer: MockLayer,
  }
})

const manifest: DoorKnockingPackManifest = {
  version: 1,
  generatedAt: '2026-08-14T00:00:00.000Z',
  counts: { people: 2, households: 2, dots: 2 },
  dims: [{ key: 'canvassStatus', values: ['unknown'] }],
  arrays: [
    { name: 'positions', type: 'f32', byteOffset: 0, elementCount: 4 },
    { name: 'personToHousehold', type: 'u32', byteOffset: 16, elementCount: 2 },
    { name: 'householdToDot', type: 'u32', byteOffset: 24, elementCount: 2 },
    { name: 'dim:canvassStatus', type: 'u8', byteOffset: 32, elementCount: 2 },
  ],
}

const pack: DecodedPack = {
  manifest,
  positions: new Float32Array([-87.66, 41.92, -87.64, 41.94]),
  personToHousehold: new Uint32Array([0, 1]),
  householdToDot: new Uint32Array([0, 1]),
  dimPlanes: new Map([['canvassStatus', new Uint8Array([0, 0])]]),
}

const filterResult: FilterResult = {
  people: 2,
  households: 2,
  matchedPerDot: new Uint32Array([1, 1]),
  statusPerDot: new Uint8Array([0, 0]),
}

// A saved list as the rail hands it over. Only the ring, the colour and the
// archive stamp matter to the canvas; the rest is the row's own shape.
const turfFixture: DoorKnockingTurf = {
  id: 1,
  outreachId: 900,
  voterFileFilterId: 7,
  name: 'Elm St & 5th',
  color: '#2563eb',
  geoPoly: {
    type: 'Polygon',
    coordinates: [
      [
        [-87.66, 41.92],
        [-87.65, 41.92],
        [-87.65, 41.93],
        [-87.66, 41.92],
      ],
    ],
  },
  stopCount: 12,
  doorCount: 12,
  peopleCount: 18,
  loggedCount: 0,
  knockedDoorCount: 0,
  routeSeconds: 1_800,
  priorityId: null,
  purpose: null,
  completed: false,
  archivedAt: null,
  createdAt: new Date('2026-07-21T00:00:00Z'),
  updatedAt: new Date('2026-07-21T00:00:00Z'),
}

const POINTS: PolygonRing = [
  [-87.66, 41.92],
  [-87.65, 41.92],
  [-87.65, 41.93],
  [-87.66, 41.93],
]

const clickMap = (point: [number, number]) => {
  act(() => {
    gl.handlers.get('click')?.({
      lngLat: { lng: point[0], lat: point[1] },
      point: { x: 0, y: 0 },
    })
  })
}

const layerData = (id: string) =>
  gl.overlay.layers.find((layer) => layer.id === id)?.data

const layer = (id: string) => gl.overlay.layers.find((entry) => entry.id === id)

describe('ringInsertIndex', () => {
  // Clockwise from the south-west corner: edge 0 is the south side, edge 1 the
  // east side, edge 2 the north side, edge 3 the closing west side.
  const SQUARE: PolygonRing = [
    [-87.66, 41.92],
    [-87.65, 41.92],
    [-87.65, 41.93],
    [-87.66, 41.93],
  ]

  it('appends until there is an edge to insert into', () => {
    expect(ringInsertIndex([], [-87.66, 41.92])).toBe(0)
    expect(ringInsertIndex(SQUARE.slice(0, 2), [-87.65, 41.93])).toBe(2)
  })

  it('splices a point between the two vertices it was tapped between', () => {
    expect(ringInsertIndex(SQUARE, [-87.6501, 41.925])).toBe(2)
  })

  it('picks the nearest edge for a point tapped outside the ring', () => {
    expect(ringInsertIndex(SQUARE, [-87.655, 41.918])).toBe(1)
  })

  // A degree of longitude is ~0.74 of a degree of latitude at Chicago's
  // latitude, so on a tall narrow ring raw degrees rank a long side as nearer
  // than it is on the ground. Here the east edge is ~994m away and the south
  // edge ~1113m, but in bare degrees the south edge reads as closer.
  it('measures on the ground, not in degrees, on a tall narrow ring', () => {
    const tall: PolygonRing = [
      [-87.7, 41.9],
      [-87.66, 41.9],
      [-87.66, 42.0],
      [-87.7, 42.0],
    ]

    expect(ringInsertIndex(tall, [-87.672, 41.91])).toBe(2)
  })
})

describe('VoterMapCanvas drawing', () => {
  const baseProps = {
    pack,
    filterResult,
    turfs: [],
    routePins: [],
    selectedStopId: null,
    routeLoop: false,
    routeGeometry: null,
    focusTurf: null,
    startDrawToken: 1,
    resumeDrawToken: 0,
    loadDrawToken: 0,
    loadDrawRing: null,
    clearDrawToken: 0,
    undoDrawToken: 0,
    drawColor: '#2563eb',
    frameDrawToken: 0,
    frameDrawBottomPct: 0,
    // A reading handed down from the page, not a watch this canvas starts:
    // "off" is what it gets on every surface until the walk's own pill is
    // pressed.
    location: LOCATION_OFF,
  }

  // The draw layers take their colours as flat values rather than per-datum
  // accessors, so they are read off the layer instead of called.
  const staticColor = (
    id: string,
    channel: 'getFillColor' | 'getLineColor',
  ): number[] => layer(id)?.[channel] as unknown as number[]

  beforeEach(() => {
    gl.handlers.clear()
    gl.overlay.layers = []
    gl.overlay.pickedPin = null
    gl.overlay.pickedVertex = null
    gl.overlay.lastPick = null
    gl.overlay.options = null
    gl.style.layers = []
    gl.constructionFailure = null
    vi.clearAllMocks()
  })

  const packOfDots = (dots: Array<[number, number]>): DecodedPack => ({
    manifest: {
      ...manifest,
      counts: {
        people: dots.length,
        households: dots.length,
        dots: dots.length,
      },
      arrays: manifest.arrays.map((array) => ({
        ...array,
        elementCount:
          array.name === 'positions' ? dots.length * 2 : dots.length,
      })),
    },
    positions: new Float32Array(dots.flat()),
    personToHousehold: new Uint32Array(dots.map((_, index) => index)),
    householdToDot: new Uint32Array(dots.map((_, index) => index)),
    dimPlanes: new Map([['canvassStatus', new Uint8Array(dots.length)]]),
  })

  // Mounts the canvas over a district shaped by `dots` and reports where it
  // put the camera. Goes through the real mount effect rather than calling the
  // helper directly, since the wiring is half of what regressed.
  const openingCenterOf = (dots: Array<[number, number]>): [number, number] => {
    render(
      <VoterMapCanvas
        {...baseProps}
        pack={packOfDots(dots)}
        initialZoom={16}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    const jump = gl.map.jumpTo.mock.calls.at(-1)?.[0] as
      | { center: [number, number]; zoom: number }
      | undefined
    expect(jump?.zoom).toBe(16)
    return jump!.center
  }

  // The pack's coordinates are f32, so a dot only round-trips to about a
  // metre — identity is proximity, not equality.
  const expectIsOneOf = (
    center: [number, number],
    dots: Array<[number, number]>,
  ) => {
    const match = dots.find(
      ([lng, lat]) =>
        Math.abs(lng - center[0]) < 1e-5 && Math.abs(lat - center[1]) < 1e-5,
    )
    expect(
      match,
      `opened at ${center.join(', ')}, where there is no dot`,
    ).toBeDefined()
  }

  // Without a map there is nothing to zoom, pan or centre on, so the map's
  // place says why instead of the canvas taking the page down with it
  // (ENG-11720: a GPU path that is off or sandboxed throws out of maplibre's
  // constructor, and from an effect React gives that to the error boundary).
  it('says the map could not be drawn instead of throwing', () => {
    gl.constructionFailure = new Error('Failed to initialize WebGL')

    render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(
      screen.getByText(/could not be drawn on this device/),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('voter-map')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Zoom in')).not.toBeInTheDocument()
  })

  it('undoes the most recently placed point', () => {
    const onPolygonChange = vi.fn()
    const onDrawPointCount = vi.fn()
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={onDrawPointCount}
      />,
    )
    POINTS.forEach(clickMap)
    expect(onPolygonChange).toHaveBeenLastCalledWith(POINTS)

    rerender(
      <VoterMapCanvas
        {...baseProps}
        undoDrawToken={1}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={onDrawPointCount}
      />,
    )

    expect(onDrawPointCount).toHaveBeenLastCalledWith(3)
    expect(onPolygonChange).toHaveBeenLastCalledWith(POINTS.slice(0, 3))
    expect(layerData('draw-vertices')).toEqual(POINTS.slice(0, 3))
  })

  // The third way into drawing mode, and the only one that puts a shape the
  // canvas did not draw onto the canvas. It is how the multi-turf toolbar
  // hands an earlier turf back for its corners to be moved again.
  it('installs a finished ring as the shape being drawn', () => {
    const onPolygonChange = vi.fn()
    const onDrawPointCount = vi.fn()
    const loaded = POINTS.slice(0, 3)
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        startDrawToken={0}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={onDrawPointCount}
      />,
    )

    rerender(
      <VoterMapCanvas
        {...baseProps}
        startDrawToken={0}
        loadDrawToken={1}
        loadDrawRing={loaded}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={onDrawPointCount}
      />,
    )

    // On screen with grabbable handles, and reported up as the ring — so the
    // page's counts and its Save gate read the loaded turf immediately.
    expect(layerData('draw-vertices')).toEqual(loaded)
    expect(onPolygonChange).toHaveBeenLastCalledWith(loaded)
    expect(onDrawPointCount).toHaveBeenLastCalledWith(3)

    // And it is live: a further tap edits the loaded shape rather than
    // starting a new one beside it.
    clickMap(POINTS[3] as [number, number])
    expect(layerData('draw-vertices')).toHaveLength(4)
  })

  // Undo's entries are indexes into the shape the canvas was drawing before
  // the load. Replaying one against a different ring would move a vertex at
  // an index that meant something else — and walking back past the load
  // would unbuild a turf the candidate has already committed.
  it('makes the loaded ring the floor that undo cannot go under', () => {
    const onPolygonChange = vi.fn()
    const loaded = POINTS.slice(0, 3)
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )
    // Four taps of history on the shape being replaced.
    POINTS.slice(0, 4).forEach(clickMap)
    expect(layerData('draw-vertices')).toHaveLength(4)

    rerender(
      <VoterMapCanvas
        {...baseProps}
        loadDrawToken={1}
        loadDrawRing={loaded}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )
    rerender(
      <VoterMapCanvas
        {...baseProps}
        loadDrawToken={1}
        loadDrawRing={loaded}
        undoDrawToken={1}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )

    // Nothing to undo: the stack was emptied with the load, so the ring is
    // exactly what was handed in.
    expect(layerData('draw-vertices')).toEqual(loaded)
  })

  // Appending every tap meant a point placed between two existing vertices sent
  // the boundary across the shape and back — a criss-crossed outline from a
  // gesture that looks like "put a corner here".
  it('splices a tap between two vertices into that edge', () => {
    const onPolygonChange = vi.fn()
    render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )
    POINTS.slice(0, 3).forEach(clickMap)

    // Just outside the edge running between vertices 1 and 2.
    const between: [number, number] = [-87.6495, 41.925]
    clickMap(between)

    expect(layerData('draw-vertices')).toEqual([
      POINTS[0],
      POINTS[1],
      between,
      POINTS[2],
    ])
    expect(onPolygonChange).toHaveBeenLastCalledWith([
      POINTS[0],
      POINTS[1],
      between,
      POINTS[2],
    ])
  })

  // Undo is still last-add only, but the ring stopped being the add history the
  // moment a tap could land in the middle of it — dropping the last element
  // would take a vertex the canvasser placed three taps ago.
  it('undoes the vertex just placed, not the last one in the ring', () => {
    const onPolygonChange = vi.fn()
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )
    POINTS.slice(0, 3).forEach(clickMap)
    const between: [number, number] = [-87.6495, 41.925]
    clickMap(between)

    rerender(
      <VoterMapCanvas
        {...baseProps}
        undoDrawToken={1}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(layerData('draw-vertices')).toEqual(POINTS.slice(0, 3))
    expect(onPolygonChange).toHaveBeenLastCalledWith(POINTS.slice(0, 3))
  })

  // A double-click arrives as two clicks at one spot. Under append semantics
  // the guard could look at the end of the ring; under insertion the second
  // click lands ON the vertex the first placed and would splice beside it.
  it('takes one vertex from a double-click on an inserted point', () => {
    const onDrawPointCount = vi.fn()
    render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={onDrawPointCount}
      />,
    )
    POINTS.slice(0, 3).forEach(clickMap)
    const between: [number, number] = [-87.6495, 41.925]
    clickMap(between)
    clickMap(between)

    expect(onDrawPointCount).toHaveBeenLastCalledWith(4)
    expect(layerData('draw-vertices')).toHaveLength(4)
  })

  // Three points is where a ring starts existing, so undoing across that line
  // has to retract the shape too — otherwise the stats bar keeps reporting
  // doors for an area that is no longer drawn.
  it('drops the polygon when undo takes it from three points to two', () => {
    const onPolygonChange = vi.fn()
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )
    POINTS.slice(0, 3).forEach(clickMap)
    expect(onPolygonChange).toHaveBeenLastCalledWith(POINTS.slice(0, 3))
    expect(layerData('draw-preview')).toEqual([POINTS.slice(0, 3)])

    rerender(
      <VoterMapCanvas
        {...baseProps}
        undoDrawToken={1}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(onPolygonChange).toHaveBeenLastCalledWith(null)
    expect(layerData('draw-preview')).toEqual([])
    expect(layerData('draw-vertices')).toEqual(POINTS.slice(0, 2))
  })

  it('undoes one point per bump, down to an empty shape', () => {
    const onDrawPointCount = vi.fn()
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={onDrawPointCount}
      />,
    )
    POINTS.slice(0, 2).forEach(clickMap)

    for (const token of [1, 2, 3]) {
      rerender(
        <VoterMapCanvas
          {...baseProps}
          undoDrawToken={token}
          onPolygonChange={vi.fn()}
          onDrawPointCount={onDrawPointCount}
        />,
      )
    }

    // The third bump has nothing left to drop rather than throwing.
    expect(onDrawPointCount).toHaveBeenLastCalledWith(0)
    expect(layerData('draw-vertices')).toEqual([])
  })

  // Undo covers vertex drags on the same stack as placements, so a canvasser
  // who corrected a vertex by moving it can walk that move back rather than
  // re-dragging. This exercises the `type: 'move'` branch of the undo
  // effect: beginDrag → moveDrag → endDrag → undoDrawToken, and expects the
  // vertex to land at its pre-drag coordinate.
  it('undoes a vertex drag, restoring the pre-drag coordinate', () => {
    const onPolygonChange = vi.fn()
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )
    POINTS.slice(0, 3).forEach(clickMap)
    const original = POINTS[1] as [number, number]
    const moved: [number, number] = [-87.6, 41.94]

    // Stand a vertex under the pointer for beginDrag, then walk the drag
    // through the same event names maplibre would fire.
    gl.overlay.pickedVertex = { index: 1 }
    const preventDefault = vi.fn()
    act(() => {
      gl.handlers.get('mousedown')?.({
        lngLat: { lng: original[0], lat: original[1] },
        point: { x: 0, y: 0 },
        preventDefault,
      })
      gl.handlers.get('mousemove')?.({
        lngLat: { lng: moved[0], lat: moved[1] },
        point: { x: 0, y: 0 },
        preventDefault,
      })
      gl.handlers.get('mouseup')?.({
        lngLat: { lng: moved[0], lat: moved[1] },
        point: { x: 0, y: 0 },
        preventDefault,
      })
    })

    expect((layerData('draw-vertices') as PolygonRing)[1]).toEqual(moved)
    // The drag lands on the polygon-change callback in its new position, so
    // the page can recompute stats.
    expect(onPolygonChange).toHaveBeenLastCalledWith([
      POINTS[0],
      moved,
      POINTS[2],
    ])

    rerender(
      <VoterMapCanvas
        {...baseProps}
        undoDrawToken={1}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={vi.fn()}
      />,
    )

    // Vertex back at its pre-drag coordinate, and the polygon-change
    // callback carries the restored ring.
    expect((layerData('draw-vertices') as PolygonRing)[1]).toEqual(original)
    expect(onPolygonChange).toHaveBeenLastCalledWith([
      POINTS[0],
      original,
      POINTS[2],
    ])
  })

  // Clear is a restarted drawing session, not an exit from one: the canvasser
  // asked for a blank map to redraw on, not to leave the draw step.
  it('clears the shape and keeps taking new points', () => {
    const onPolygonChange = vi.fn()
    const onDrawPointCount = vi.fn()
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={onDrawPointCount}
      />,
    )
    POINTS.forEach(clickMap)

    rerender(
      <VoterMapCanvas
        {...baseProps}
        startDrawToken={2}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={onDrawPointCount}
      />,
    )

    expect(onPolygonChange).toHaveBeenLastCalledWith(null)
    expect(onDrawPointCount).toHaveBeenLastCalledWith(0)
    expect(layerData('draw-vertices')).toEqual([])
    expect(layerData('draw-preview')).toEqual([])

    clickMap(POINTS[0] as [number, number])
    expect(onDrawPointCount).toHaveBeenLastCalledWith(1)
  })

  // The other token, and the whole of the difference between them: resuming
  // re-arms drawing mode and leaves the shape where it is. Bumping
  // `startDrawToken` for this — which is what the create flow used to do on
  // every trip back into the draw step — is what QA reported as the shapefile
  // not persisting.
  it('re-enters drawing mode on resume without touching the shape', () => {
    const onPolygonChange = vi.fn()
    const onDrawPointCount = vi.fn()
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={onDrawPointCount}
      />,
    )
    POINTS.forEach(clickMap)
    const drawn = layerData('draw-vertices')

    rerender(
      <VoterMapCanvas
        {...baseProps}
        resumeDrawToken={1}
        onPolygonChange={onPolygonChange}
        onDrawPointCount={onDrawPointCount}
      />,
    )

    expect(layerData('draw-vertices')).toEqual(drawn)
    expect(onPolygonChange).not.toHaveBeenLastCalledWith(null)
    expect(onDrawPointCount).not.toHaveBeenLastCalledWith(0)

    // And still taking points, which is the part that makes it a resume
    // rather than merely a no-op.
    clickMap([-87.66, 41.87])
    expect(onDrawPointCount).toHaveBeenLastCalledWith(POINTS.length + 1)
  })

  // Ending a walk used to invalidate the pack so the landing dots weren't
  // stale, and the refetch handed down a fresh object. Keyed on that identity,
  // the mount effect tore the MapLibre instance down through map.remove() and
  // re-framed the district — the canvasser was looking at one block and landed
  // back at district scale. A pack can still arrive fresh for other reasons,
  // and the dots still have to recolour: that is the overlay effect's job and
  // it keeps its own dependency on the pack.
  it('repaints on a new pack without rebuilding the map', () => {
    const props = {
      ...baseProps,
      startDrawToken: 0,
      onPolygonChange: vi.fn(),
      onDrawPointCount: vi.fn(),
    }
    const { rerender } = render(<VoterMapCanvas {...props} />)
    expect(gl.map.fitBounds).toHaveBeenCalledTimes(1)

    // A refetched pack: same coordinates, new object identity, and one dot's
    // status changed by the knocks logged during the walk.
    const repainted: DecodedPack = {
      ...pack,
      dimPlanes: new Map([['canvassStatus', new Uint8Array([0, 0])]]),
    }
    const recoloured: FilterResult = {
      ...filterResult,
      statusPerDot: new Uint8Array([0, 1]),
    }
    rerender(
      <VoterMapCanvas {...props} pack={repainted} filterResult={recoloured} />,
    )

    expect(gl.map.remove).not.toHaveBeenCalled()
    // No second framing, so whatever the canvasser had panned to survives.
    expect(gl.map.fitBounds).toHaveBeenCalledTimes(1)
    expect(gl.map.jumpTo).not.toHaveBeenCalled()
    // And the dots did repaint: the overlay effect ran for the new pack.
    expect(layerData('voter-dots')).toEqual(
      expect.objectContaining({ length: repainted.manifest.counts.dots }),
    )
  })

  // ENG-11055: the volunteer walk never reads GET /v1/door-knocking/pack
  // (403'd server-side for a volunteer), so it mounts this canvas with
  // `pack` and `filterResult` both null. The district plane has to come off
  // the map entirely rather than render as zero dots, and the route pins and
  // path — which read off `routePins`/`routeGeometry` alone — must still draw.
  it('omits the district dot layer and still draws the route with no pack', () => {
    const first: RoutePin = {
      stopId: 11,
      seq: 1,
      lat: 41.92,
      lng: -87.66,
      status: 'unknown',
      knockable: true,
    }
    const second: RoutePin = { ...first, stopId: 12, seq: 2 }
    render(
      <VoterMapCanvas
        {...baseProps}
        pack={null}
        filterResult={null}
        startDrawToken={0}
        routePins={[first, second]}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(layer('voter-dots')).toBeUndefined()
    expect(layerData('route-pins')).toEqual([first, second])
    expect(layerData('route-path')).toHaveLength(1)
    // No pack means nothing to frame at mount — the map opens at its bare
    // default rather than throwing on a null `positions` array.
    expect(gl.map.remove).not.toHaveBeenCalled()
  })

  // A stop where every resident is flagged rolls up over an empty list, so its
  // status is the same `unknown` grey as a stop nobody has been to. The pin is
  // what a canvasser is standing in front of, so it draws hollow — an outline
  // says "not a target" where an eighth fill colour would say "another status".
  it('draws a stop with nobody knockable hollow, not in a new colour', () => {
    const knockable: RoutePin = {
      stopId: 11,
      seq: 1,
      lat: 41.92,
      lng: -87.66,
      status: 'unknown',
      knockable: true,
    }
    // Same status, so nothing but knockability can tell these two apart.
    const flagged: RoutePin = {
      ...knockable,
      stopId: 12,
      seq: 2,
      knockable: false,
    }

    render(
      <VoterMapCanvas
        {...baseProps}
        startDrawToken={0}
        routePins={[knockable, flagged]}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    const pins = layer('route-pins')
    const status = [...STATUS_RGB.unknown]
    // The normal pin: status fill, white ring.
    expect(pins?.getFillColor?.(knockable)).toEqual([...status, 235])
    expect(pins?.getLineColor?.(knockable)).toEqual([255, 255, 255, 255])
    // The flagged pin inverts — and its ring is the status colour rather than
    // any new one, so no eighth colour enters the legend's vocabulary.
    expect(pins?.getFillColor?.(flagged)).toEqual([255, 255, 255, 220])
    expect(pins?.getLineColor?.(flagged)).toEqual([...status, 235])
    expect(pins?.getLineWidth?.(flagged)).toBeGreaterThan(
      pins?.getLineWidth?.(knockable) ?? 0,
    )
    // The numeral rides the fill, so it has to invert with it or it reads as a
    // blank pin.
    const numbers = layer('route-pin-numbers')
    expect(numbers?.getColor?.(knockable)).toEqual([255, 255, 255, 255])
    expect(numbers?.getColor?.(flagged)).toEqual([...status, 255])
  })

  // The list has always marked the stop the walk is on; the map drew nothing
  // for it, so the two surfaces described the same street in two vocabularies.
  // The ring goes OUTSIDE the pin because the pin's own fill and stroke are
  // already saying which status it is and whether anyone there is knockable.
  it('rings the marked stop without taking a channel off its pin', () => {
    const marked: RoutePin = {
      stopId: 11,
      seq: 1,
      lat: 41.92,
      lng: -87.66,
      status: 'unknown',
      knockable: true,
    }
    const other: RoutePin = { ...marked, stopId: 12, seq: 2 }

    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        startDrawToken={0}
        routePins={[marked, other]}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    // Nothing marked: the halo layer exists but has nothing in it, so the walk
    // map opens with no claim about where the canvasser is.
    expect(layerData('route-pin-selection')).toEqual([])

    rerender(
      <VoterMapCanvas
        {...baseProps}
        startDrawToken={0}
        routePins={[marked, other]}
        selectedStopId={11}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    // Matched on the stop's identity, not on the numeral both surfaces draw.
    expect(layerData('route-pin-selection')).toEqual([marked])
    const halo = layer('route-pin-selection')
    // Outside the pin, so the status fill and the hollow-pin ring survive it.
    expect(halo?.radiusMinPixels ?? 0).toBeGreaterThan(
      layer('route-pins')?.radiusMinPixels ?? 0,
    )
    // A mark and not a control: the tap has to reach the pin underneath, which
    // is the thing that opens the door.
    expect(halo?.pickable).toBe(false)
    expect(layer('route-pins')?.getFillColor?.(marked)).toEqual([
      ...STATUS_RGB.unknown,
      235,
    ])
  })

  // Archiving is a rail decision about which lists a candidate is working
  // through, so the outline stays — quiet, in its own colour, because that
  // colour is what ties a ring to the card that names it.
  it('draws an archived list’s ring at a fraction of its own strength', () => {
    const active = {
      ...turfFixture,
      id: 1,
      color: '#2563eb',
      archivedAt: null,
    }
    const archived = {
      ...turfFixture,
      id: 2,
      color: '#2563eb',
      archivedAt: new Date('2026-08-20T00:00:00Z'),
    }

    render(
      <VoterMapCanvas
        {...baseProps}
        startDrawToken={0}
        turfs={[active, archived]}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    const turfLayer = layer('saved-turfs')
    const activeLine = turfLayer?.getLineColor?.(active) ?? []
    const archivedLine = turfLayer?.getLineColor?.(archived) ?? []
    // Same hue, less of it — a recoloured ring would stop matching the card.
    expect(archivedLine.slice(0, 3)).toEqual(activeLine.slice(0, 3))
    expect(archivedLine[3]).toBeLessThan(activeLine[3] ?? 0)
    // Still drawn: the shelf is not a delete, and on the map that is the only
    // thing telling the two apart.
    expect(archivedLine[3]).toBeGreaterThan(0)
    expect(turfLayer?.getFillColor?.(archived)?.[3] ?? 0).toBeLessThan(
      turfLayer?.getFillColor?.(active)?.[3] ?? 0,
    )
  })

  // A canvasser standing in front of a house taps its pin — that was inert,
  // because the layer was unpickable and had no handler at all.
  it('opens the tapped stop, with a target a thumb can hit', () => {
    const onRoutePinClick = vi.fn()
    const pin: RoutePin = {
      stopId: 11,
      seq: 1,
      lat: 41.92,
      lng: -87.66,
      status: 'unknown',
      knockable: true,
    }
    gl.overlay.pickedPin = { object: pin }

    render(
      <VoterMapCanvas
        {...baseProps}
        startDrawToken={0}
        routePins={[pin]}
        onRoutePinClick={onRoutePinClick}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    clickMap([-87.66, 41.92])

    expect(layer('route-pins')?.pickable).toBe(true)
    expect(onRoutePinClick).toHaveBeenCalledWith(pin)
    // This is used one-handed in the street, so the drawn pin plus the pick
    // slop has to clear the ~44px diameter a thumb needs.
    expect(
      (layer('route-pins')?.radiusMinPixels ?? 0) +
        (gl.overlay.lastPick?.radius ?? 0),
    ).toBeGreaterThanOrEqual(22)
  })

  // Drawing and knocking are different modes, and the create flow's map has no
  // pins on it — but a tap that became both a vertex and a door would be the
  // worst of the two.
  it('does not open a door with a tap placed while drawing', () => {
    const onRoutePinClick = vi.fn()
    const onDrawPointCount = vi.fn()
    gl.overlay.pickedPin = {
      object: {
        stopId: 11,
        seq: 1,
        lat: 41.92,
        lng: -87.66,
        status: 'unknown',
        knockable: true,
      },
    }

    render(
      <VoterMapCanvas
        {...baseProps}
        onRoutePinClick={onRoutePinClick}
        onPolygonChange={vi.fn()}
        onDrawPointCount={onDrawPointCount}
      />,
    )
    clickMap([-87.66, 41.92])

    expect(onRoutePinClick).not.toHaveBeenCalled()
    expect(onDrawPointCount).toHaveBeenLastCalledWith(1)
  })

  // The confirm step asks a candidate to pick the colour their list will be
  // drawn in. The ring was a fixed blue, so the pick was made against nothing
  // that could show it — now the boundary wears it while it is being chosen.
  it('draws the in-progress boundary in the colour being picked', () => {
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    POINTS.slice(0, 3).forEach(clickMap)
    expect(staticColor('draw-preview', 'getLineColor')).toEqual([
      37, 99, 235, 255,
    ])

    rerender(
      <VoterMapCanvas
        {...baseProps}
        drawColor="#16a34a"
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    const line = staticColor('draw-preview', 'getLineColor')
    const fill = staticColor('draw-preview', 'getFillColor')
    expect(line).toEqual([22, 163, 74, 255])
    // Same hue behind the outline and much weaker, so the streets the shape is
    // being cut around stay readable through it.
    expect(fill.slice(0, 3)).toEqual(line.slice(0, 3))
    expect(fill[3]).toBeLessThan(line[3] ?? 0)
    // The corners belong to the same boundary, so their OUTLINE moves with it
    // — a blue handle on a green ring reads as two shapes. The centre stays
    // white at every hue: the design's handle is a ring around a hollow, which
    // is what tells it apart from the voter pins underneath it.
    expect(staticColor('draw-vertices', 'getLineColor')).toEqual(line)
    expect(staticColor('draw-vertices', 'getFillColor')).toEqual([
      255, 255, 255, 255,
    ])
  })

  // Two points are not a polygon, so the fill-and-outline layer has nothing to
  // draw and the shape in progress would be a pair of unconnected handles. The
  // design draws the edge between them dashed, and switches to the solid ring
  // on the third point.
  it('joins the first two points with a dashed edge, then closes the ring', () => {
    render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    POINTS.slice(0, 2).forEach(clickMap)
    expect(layerData('draw-draft-edge')).toHaveLength(1)
    expect(layerData('draw-preview')).toHaveLength(0)

    clickMap(POINTS[2] as [number, number])
    expect(layerData('draw-draft-edge')).toHaveLength(0)
    expect(layerData('draw-preview')).toHaveLength(1)
  })

  // `--primary` -> `--theme-primary` -> `--color-brand-blue-500` ->
  // `--goodparty-blue-500`, which is `#1e63ec` in the styleguide's
  // `design-tokens.css`. Pinned as channels because deck.gl takes tuples and
  // nothing on this canvas can reach a CSS variable: if the design system moves
  // its primary, this is the test that has to be the one to notice.
  const PRIMARY = [30, 99, 236]

  // The dots take their colours as one packed RGBA buffer rather than a
  // per-datum accessor — deck.gl reads them as a binary attribute — so a test
  // asks for a single dot's four bytes by index.
  const dotColor = (index: number): number[] => {
    const data = layerData('voter-dots') as {
      attributes: { getFillColor: { value: Uint8Array } }
    }
    return [
      ...data.attributes.getFillColor.value.slice(index * 4, index * 4 + 4),
    ]
  }

  // One matched dot and one unmatched, both carrying a knock status — the
  // status is what the blue has to win over inside the flow and go back to
  // outside it, so a fixture without one couldn't tell the branches apart.
  const mixed: FilterResult = {
    people: 2,
    households: 2,
    matchedPerDot: new Uint32Array([1, 0]),
    statusPerDot: new Uint8Array([
      DOOR_KNOCK_STATUSES.indexOf('supporter'),
      DOOR_KNOCK_STATUSES.indexOf('supporter'),
    ]),
  }

  // What a candidate cutting a list is actually asking: does this boundary
  // enclose the people I filtered for? A seven-colour status plane answers it
  // by making the matched dots look like seven different kinds of thing, so the
  // flow flattens them to the blue the rest of the product says "yes, these"
  // in.
  it('paints matching dots the design system’s primary blue while drawing', () => {
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        filterResult={mixed}
        startDrawToken={1}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(dotColor(0).slice(0, 3)).toEqual(PRIMARY)
    // The status plane's own strength, so entering the flow restates which dots
    // matter without the whole map changing weight underfoot.
    expect(dotColor(0)[3]).toBe(210)
    // "Not who you asked for" is untouched — the blue answers one question and
    // the grey still answers the other.
    const unmatched = dotColor(1)
    expect(unmatched.slice(0, 3)).not.toEqual(PRIMARY)
    expect(unmatched[3]).toBeLessThan(dotColor(0)[3] ?? 0)

    // Leaving the flow puts the status vocabulary back, and it has to: the rail
    // returns with a legend chip per status, so a blue that outlived the flow
    // would leave seven chips describing colours no longer on the map.
    rerender(
      <VoterMapCanvas
        {...baseProps}
        filterResult={mixed}
        startDrawToken={1}
        clearDrawToken={1}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(dotColor(0)).toEqual([...STATUS_RGB.supporter, 210])
  })

  // Two things on this canvas wear `--primary`: the matching dots above and the
  // selected stop's halo. That is safe only because they can never share a
  // screen — the create flow draws no route pins, and a walk is not the create
  // flow. Were a whole district of dots ever blue underneath it, the halo would
  // stop being findable as the mark for THIS stop, and this is the test that
  // should fail before anyone sees that.
  it('leaves the selection halo the only primary blue once a walk starts', () => {
    const pin: RoutePin = {
      stopId: 11,
      seq: 1,
      lat: 41.92,
      lng: -87.66,
      status: 'supporter',
      knockable: true,
    }

    render(
      <VoterMapCanvas
        {...baseProps}
        filterResult={mixed}
        startDrawToken={0}
        routePins={[pin]}
        selectedStopId={11}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(
      staticColor('route-pin-selection', 'getLineColor').slice(0, 3),
    ).toEqual(PRIMARY)
    expect(dotColor(0).slice(0, 3)).not.toEqual(PRIMARY)
  })

  // The map fills its container, so a step that covers the bottom of it and
  // uncovers the top strip reveals empty streets while the shape stays centred
  // behind the chrome. The covered band has to reach the camera as padding, or
  // the reveal is a picture of somewhere else.
  const framePadding = (): Record<string, number> =>
    (
      gl.map.fitBounds.mock.calls.at(-1) as
        | [unknown, { padding: Record<string, number> }]
        | undefined
    )?.[1].padding ?? {}

  it('frames the drawing into the band the chrome leaves uncovered', () => {
    Object.defineProperty(gl.map.getCanvas(), 'clientHeight', {
      value: 800,
      configurable: true,
    })
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    POINTS.forEach(clickMap)

    rerender(
      <VoterMapCanvas
        {...baseProps}
        frameDrawToken={1}
        frameDrawBottomPct={70}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    // The shape's own box, not the pack's — this is a fit around what was
    // drawn.
    expect(gl.map.fitBounds.mock.calls.at(-1)?.[0]).toEqual([
      [-87.66, 41.92],
      [-87.65, 41.93],
    ])
    const covered = framePadding()
    expect(covered.bottom).toBeGreaterThan(covered.top ?? 0)
    // What is left is the band above the sheet: roughly the 30% it uncovers,
    // and never nothing.
    const band = 800 - (covered.top ?? 0) - (covered.bottom ?? 0)
    expect(band).toBeGreaterThan(0)
    expect(band).toBeLessThan(800 * 0.31)

    // Nothing covering the map pads it evenly, so the same request on a full
    // -height map centres the shape rather than pushing it up.
    rerender(
      <VoterMapCanvas
        {...baseProps}
        frameDrawToken={2}
        frameDrawBottomPct={0}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    expect(framePadding().bottom).toBe(framePadding().top)
  })

  // ENG-11804: framing the route asks maplibre to fit the pins into the band
  // the walk sheet leaves, and the library divides by that band. A band of
  // exactly zero pixels throws "Invalid LngLat object: (NaN, NaN)" out of the
  // fit, and the walk never frames its route. The phone on the alert had a
  // sheet tall enough to leave the 80px margins a band in the teens.
  describe('the walk route fit', () => {
    const routePin = (lat: number, lng: number, stopId: number): RoutePin => ({
      stopId,
      seq: stopId,
      lat,
      lng,
      status: 'unknown',
      knockable: true,
    })

    const STOPS = [routePin(41.92, -87.66, 1), routePin(41.94, -87.64, 2)]

    const setCanvasHeight = (value: number) =>
      Object.defineProperty(gl.map.getCanvas(), 'clientHeight', {
        value,
        configurable: true,
      })

    // No pack, the way a volunteer's walk mounts this canvas: with nothing to
    // frame at the district scale, every fitBounds call below is the route's.
    const renderWalk = (routeFrameBottomPx?: number) =>
      render(
        <VoterMapCanvas
          {...baseProps}
          pack={null}
          filterResult={null}
          routePins={STOPS}
          routeFrameBottomPx={routeFrameBottomPx}
          onPolygonChange={vi.fn()}
          onDrawPointCount={vi.fn()}
        />,
      )

    const routePadding = () =>
      (
        gl.map.fitBounds.mock.calls.at(-1) as
          | [unknown, { padding: Record<string, number> }]
          | undefined
      )?.[1].padding

    it('frames the pins into the band above the sheet', () => {
      setCanvasHeight(800)
      renderWalk(240)

      expect(gl.map.fitBounds.mock.calls.at(-1)?.[0]).toEqual([
        [-87.66, 41.92],
        [-87.64, 41.94],
      ])
      // The sheet is persistent camera padding (setPadding), so the fit only
      // adds its own breathing room — the design's 80px on every side while
      // the band can afford it.
      expect(routePadding()).toEqual({
        top: 80,
        bottom: 80,
        left: 80,
        right: 80,
      })
      expect(reportClientInterruption).not.toHaveBeenCalled()
    })

    it('shrinks the margins rather than the band when the sheet leaves little', () => {
      // 400px of canvas, a 300px sheet and its 16px clearance leave 84px for
      // both margins and the band. 80px of margin each side would leave 76px
      // of band; the floor wins, and the fit still happens.
      setCanvasHeight(400)
      renderWalk(300)

      const padding = routePadding()
      expect(gl.map.fitBounds.mock.calls.at(-1)?.[0]).toEqual([
        [-87.66, 41.92],
        [-87.64, 41.94],
      ])
      expect(padding?.top).toBe(30)
      expect(
        400 - 300 - 16 - (padding?.top ?? 0) - (padding?.bottom ?? 0),
      ).toBe(24)
      // The two heights the analysis could not measure are the point of the log.
      expect(reportClientInterruption).toHaveBeenCalledWith(
        'door knocking route fit guard',
        {
          canvasHeight: 400,
          sheetHeight: 300,
          routeStops: 2,
          nonFinitePins: 0,
          band: 24,
        },
      )
    })

    it('skips the fit, without throwing, when the sheet covers the canvas', () => {
      setCanvasHeight(300)
      const { rerender } = renderWalk(300)

      expect(gl.map.fitBounds).not.toHaveBeenCalled()
      expect(reportClientInterruption).toHaveBeenCalledTimes(1)

      // Once per session: the next snap on the same device says nothing more.
      rerender(
        <VoterMapCanvas
          {...baseProps}
          pack={null}
          filterResult={null}
          routePins={STOPS}
          routeFrameBottomPx={310}
          onPolygonChange={vi.fn()}
          onDrawPointCount={vi.fn()}
        />,
      )
      expect(gl.map.fitBounds).not.toHaveBeenCalled()
      expect(reportClientInterruption).toHaveBeenCalledTimes(1)
    })

    it('drops a pin with no real coordinate and frames the rest', () => {
      setCanvasHeight(800)
      render(
        <VoterMapCanvas
          {...baseProps}
          pack={null}
          filterResult={null}
          routePins={[STOPS[0]!, routePin(Number.NaN, -87.65, 2), STOPS[1]!]}
          routeFrameBottomPx={240}
          onPolygonChange={vi.fn()}
          onDrawPointCount={vi.fn()}
        />,
      )

      // The box is the two real pins, not a NaN corner that the library would
      // turn into an unfittable camera.
      expect(gl.map.fitBounds.mock.calls.at(-1)?.[0]).toEqual([
        [-87.66, 41.92],
        [-87.64, 41.94],
      ])
      expect(reportClientInterruption).toHaveBeenCalledWith(
        'door knocking route fit guard',
        expect.objectContaining({ routeStops: 3, nonFinitePins: 1 }),
      )
    })
  })

  // The cluster is ours, not maplibre's. Its third button is a location toggle
  // maplibre's navigation stack has no equivalent of, so adopting that stack
  // would put a second, differently-styled pair of zoom buttons on the map
  it('groups the stop count and Undo at the foot of the control cluster', () => {
    // They travel together on purpose: the cluster is the one place on this
    // map already understood to hold controls, it already clears the sheet
    // by measurement, and it is already under the thumb. Every free-floating
    // position was worse — following the last point put a touch target over
    // the vertex handle you grab to drag, and bottom-centre ate the taps
    // meant for the shape.
    const onUndoDrawPoint = vi.fn()
    render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
        onUndoDrawPoint={onUndoDrawPoint}
        drawStopCount={41}
      />,
    )

    expect(screen.getByText('41 selected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Undo/ }))
    expect(onUndoDrawPoint).toHaveBeenCalled()
  })

  it('draws neither with no corner to take back', () => {
    // The handler's absence IS the "nothing to undo" state, so the control
    // needs no disabled form.
    render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull()
    expect(screen.queryByText(/selected/)).toBeNull()
  })

  // beside the three the design draws.
  it('builds the control cluster itself rather than adopting maplibre’s', () => {
    render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Zoom out' })).toBeInTheDocument()
    const added = gl.map.addControl.mock.calls.map((call) => call[0])
    expect(
      added.some((control) => control instanceof maplibregl.NavigationControl),
    ).toBe(false)
  })

  // The credit takes whichever bottom corner the control cluster does not.
  // The cluster is bottom-RIGHT now — the turf panel reserves its width
  // rather than floating over the map, so that corner came free — which
  // puts the credit bottom-LEFT. It is placed rather than defaulted, and
  // maplibre only allows placing it if its own default is switched off
  // first; leaving the option on would draw a second credit under the
  // cluster.
  it('puts the credit in the corner the cluster does not take', () => {
    render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    const attribution = gl.map.addControl.mock.calls.find(
      ([control]) => control instanceof maplibregl.AttributionControl,
    )
    expect(attribution?.[1]).toBe('bottom-left')
    expect(gl.mapOptions?.attributionControl).toBe(false)
  })

  // End-to-end specs turn a longitude and latitude into a pixel from these
  // attributes, so they are a contract with `drawPolygon`.
  it('publishes its readiness and camera on the container for specs', () => {
    const { getByTestId } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    const container = getByTestId('voter-map')
    expect(container).not.toHaveAttribute('data-map-ready')

    act(() => gl.handlers.get('moveend')?.())

    expect(container).toHaveAttribute('data-map-ready', 'true')
    expect(container).toHaveAttribute('data-map-center', '-104.82,41.134')
    expect(container).toHaveAttribute('data-map-zoom', '15')
  })

  // The sheets rise over the map's bottom edge, so the cluster is told where
  // the uncovered map ends rather than sitting at a fixed inset underneath one.
  it('lifts the cluster clear of a sheet standing over the map', () => {
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    const cluster = () =>
      screen.getByRole('button', { name: 'Zoom in' }).parentElement

    // The design's 16px edge on a surface with nothing over it.
    expect(cluster()).toHaveStyle({ bottom: '16px' })

    rerender(
      <VoterMapCanvas
        {...baseProps}
        controlsBottomPx={320}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(cluster()).toHaveStyle({ bottom: '320px' })
  })

  // The band the confirm step uncovers is a picture: it is shielded from taps,
  // so every button standing in it is one that answers nothing when pressed.
  it('takes the map controls down for a step showing the map as a picture', () => {
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument()

    rerender(
      <VoterMapCanvas
        {...baseProps}
        controlsHidden
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    // Unmounted rather than hidden. The cluster is React's own DOM now, so a
    // shielded step takes it out of the tree entirely and leaves nothing behind
    // for a thumb to find.
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Zoom out' })).toBeNull()
    expect(screen.queryByRole('button', { name: /my location/i })).toBeNull()
  })

  // The reading is the page's; the drawing is this component's. Nothing here
  // watches the device — a fix arrives as a prop or the dot is simply absent.
  it('draws the fix it is handed, and nothing until it has one', () => {
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    expect(layer('live-location-dot')?.data).toEqual([])

    const fix = { lng: -86.78, lat: 36.16, accuracyMeters: 9 }
    rerender(
      <VoterMapCanvas
        {...baseProps}
        location={{ status: 'tracking', fix, approximate: false }}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(layer('live-location-dot')?.data).toEqual([fix])
    expect(layer('live-location-accuracy')?.data).toEqual([fix])
  })

  // The switch sits in the map's own cluster in 2.0 rather than in the walk
  // sheet, because it aims the map and the sheet can be dragged down over it.
  // But turning the watch on is what asks the browser for permission, so a
  // surface with nothing to do with the answer must not be able to ask: the
  // button exists only where a handler does.
  it('offers the location switch only where something can act on it', async () => {
    const onToggleLiveLocation = vi.fn()
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: /my location/i })).toBeNull()

    rerender(
      <VoterMapCanvas
        {...baseProps}
        onToggleLiveLocation={onToggleLiveLocation}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    // Off, and saying what pressing it would do rather than what it is.
    const show = screen.getByRole('button', { name: 'Show my location' })
    expect(show).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(show)
    expect(onToggleLiveLocation).toHaveBeenCalledWith(true)

    rerender(
      <VoterMapCanvas
        {...baseProps}
        liveLocationEnabled
        onToggleLiveLocation={onToggleLiveLocation}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    const hide = screen.getByRole('button', { name: 'Hide my location' })
    expect(hide).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(hide)
    expect(onToggleLiveLocation).toHaveBeenLastCalledWith(false)
  })

  // The reason this exists: a pressed switch with no dot is what a blocked OS
  // permission looks like, and it is also what a working switch looks like a
  // second after the tap. On the walk the sheet tells them apart; the drawing
  // surface has no sheet, so without this the button answers a tap with a
  // permission prompt and then silence.
  it('reports a watch that cannot produce a fix where no sheet does', () => {
    const denied: LiveLocation = {
      status: 'denied',
      fix: null,
      approximate: false,
    }
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        location={denied}
        liveLocationEnabled
        onToggleLiveLocation={vi.fn()}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    // Off by default, because the walk's sheet is already saying it.
    expect(screen.queryByRole('status')).toBeNull()

    rerender(
      <VoterMapCanvas
        {...baseProps}
        location={denied}
        liveLocationEnabled
        locationNotice
        onToggleLiveLocation={vi.fn()}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(screen.getByRole('status')).toHaveTextContent(/Location is blocked/)
  })

  // "Still looking" is a state worth drawing, since a desktop fix can take
  // seconds — but a working watch must not leave a pill sitting over the map.
  it('says nothing once the fix is good', () => {
    render(
      <VoterMapCanvas
        {...baseProps}
        location={{
          status: 'tracking',
          fix: { lng: -86.78, lat: 36.16, accuracyMeters: 9 },
          approximate: false,
        }}
        liveLocationEnabled
        locationNotice
        onToggleLiveLocation={vi.fn()}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(screen.queryByRole('status')).toBeNull()
  })

  // A wifi or IP fix can sit a canvasser a block from the dot, so a coarse one
  // is drawn as a guess rather than as a claim — and that judgement rides the
  // reading from the page, not a boolean this component keeps.
  it('mutes the dot when the fix is too coarse to trust', () => {
    const fix = { lng: -86.78, lat: 36.16, accuracyMeters: 400 }
    const { rerender } = render(
      <VoterMapCanvas
        {...baseProps}
        location={{ status: 'tracking', fix, approximate: false }}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    const confident = staticColor('live-location-dot', 'getFillColor')

    rerender(
      <VoterMapCanvas
        {...baseProps}
        location={{ status: 'tracking', fix, approximate: true }}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )

    expect(staticColor('live-location-dot', 'getFillColor')).not.toEqual(
      confident,
    )
  })

  it('opens at street level when given an initial zoom', () => {
    const { unmount } = render(
      <VoterMapCanvas
        {...baseProps}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    expect(gl.map.fitBounds).toHaveBeenCalled()
    expect(gl.map.jumpTo).not.toHaveBeenCalled()
    unmount()

    render(
      <VoterMapCanvas
        {...baseProps}
        initialZoom={16}
        onPolygonChange={vi.fn()}
        onDrawPointCount={vi.fn()}
      />,
    )
    expect(gl.map.jumpTo).toHaveBeenCalledWith({
      center: expect.anything(),
      zoom: 16,
    })
  })

  // The reported bug: correctly zoomed, wrongly centered. The map opened on
  // the midpoint of the pack's bounding box, which on a district that isn't a
  // rectangle is a spot nobody lives at — and at zoom 16 that spot is the
  // whole screen.
  it('opens on a real dot for a district whose bbox midpoint is empty', () => {
    // An L: a bar along the south edge and a bar up the west edge. The bbox
    // spans lng -87.70..-87.60 and lat 41.90..41.98, so its midpoint is
    // (-87.65, 41.94) — the empty north-east quadrant the L wraps around.
    const dots: Array<[number, number]> = [
      [-87.7, 41.9],
      [-87.68, 41.9],
      [-87.66, 41.9],
      [-87.64, 41.9],
      [-87.62, 41.9],
      [-87.6, 41.9],
      [-87.7, 41.92],
      [-87.7, 41.94],
      [-87.7, 41.96],
      [-87.7, 41.98],
    ]

    const center = openingCenterOf(dots)

    expect(center).not.toEqual([-87.65, 41.94])
    expectIsOneOf(center, dots)
  })

  // The case that breaks a mean as badly as it breaks the bbox midpoint: two
  // population centers with nothing between them. Both put the camera in the
  // farmland; the median lands in the larger town, because a cluster holding
  // more than half the dots brackets the median rank on both axes.
  it('opens in the larger town of a two-cluster district', () => {
    const town: Array<[number, number]> = [
      [-87.7, 41.9],
      [-87.69, 41.9],
      [-87.7, 41.91],
      [-87.69, 41.91],
      [-87.695, 41.905],
      [-87.68, 41.9],
      [-87.68, 41.91],
    ]
    const village: Array<[number, number]> = [
      [-87.4, 42.2],
      [-87.39, 42.2],
      [-87.4, 42.21],
    ]

    const center = openingCenterOf([...town, ...village])

    expectIsOneOf(center, town)
  })

  // One voter record geocoded hundreds of miles away drags min/max — and so
  // the bbox midpoint — most of the way to it, because the box reads only the
  // four extremes. Nothing in the pack's read path bounds a coordinate, so
  // this is a shape the data can take.
  it('is not moved by a single far-away coordinate', () => {
    const neighborhood: Array<[number, number]> = [
      [-87.7, 41.9],
      [-87.69, 41.9],
      [-87.7, 41.91],
      [-87.69, 41.91],
      [-87.695, 41.905],
    ]
    const strays: Array<[number, number]> = [[-74.0, 40.71]]

    const center = openingCenterOf([...neighborhood, ...strays])

    expectIsOneOf(center, neighborhood)
  })
})

// Which layers sit under the basemap's labels and which stay over them. The
// dots used to cover every city and street name on the map, because an
// overlaid deck.gl canvas composites above the WHOLE basemap.
describe('VoterMapCanvas label ordering', () => {
  // A basemap in osm-liberty's shape: fills and lines, then the symbol plane
  // that carries the one-way arrows, the road names and the place names.
  const BASEMAP = [
    { id: 'background', type: 'background' },
    { id: 'water', type: 'fill' },
    { id: 'building', type: 'fill-extrusion' },
    { id: 'highway-motorway', type: 'line' },
    { id: 'road_one_way_arrow', type: 'symbol' },
    { id: 'highway-name-major', type: 'symbol' },
    { id: 'label_city', type: 'symbol' },
  ]

  const baseProps = {
    pack,
    filterResult,
    turfs: [turfFixture],
    routePins: [],
    selectedStopId: null,
    routeLoop: false,
    routeGeometry: null,
    focusTurf: null,
    startDrawToken: 0,
    resumeDrawToken: 0,
    loadDrawToken: 0,
    loadDrawRing: null,
    clearDrawToken: 0,
    undoDrawToken: 0,
    drawColor: '#2563eb',
    frameDrawToken: 0,
    frameDrawBottomPct: 0,
    location: LOCATION_OFF,
    onPolygonChange: vi.fn(),
  }

  beforeEach(() => {
    gl.handlers.clear()
    gl.overlay.layers = []
    gl.overlay.options = null
    gl.style.layers = []
    gl.constructionFailure = null
    vi.clearAllMocks()
  })

  const renderWithStyle = (layers: Array<{ id: string; type: string }>) => {
    gl.style.layers = layers
    render(<VoterMapCanvas {...baseProps} />)
    act(() => {
      gl.handlers.get('style.load')?.()
    })
  }

  const beforeIdOf = (id: string) => layer(id)?.beforeId

  it('draws into the basemap stack rather than over all of it', () => {
    renderWithStyle(BASEMAP)

    expect(gl.overlay.options?.interleaved).toBe(true)
  })

  it('puts the dots and the saved rings under the basemap symbol plane', () => {
    renderWithStyle(BASEMAP)

    // The FIRST symbol layer, so the dots land under every label the basemap
    // draws and not merely under the place names.
    expect(beforeIdOf('voter-dots')).toBe('road_one_way_arrow')
    expect(beforeIdOf('saved-turfs')).toBe('road_one_way_arrow')
  })

  // Everything a canvasser is manipulating or navigating by. A place name is
  // never worth covering the ring being cut or the stop being walked to.
  it.each([
    'draw-preview',
    'draw-vertices',
    'route-path',
    'route-pin-selection',
    'route-pins',
    'route-pin-numbers',
    'live-location-accuracy',
    'live-location-dot',
  ])('keeps %s above the labels', (id) => {
    renderWithStyle(BASEMAP)

    expect(beforeIdOf(id)).toBeUndefined()
  })

  // The two that go under the labels have to stay adjacent in the array:
  // deck.gl buckets CONSECUTIVE layers sharing a beforeId into one basemap
  // layer, so a third layer spliced between them would split the bucket and
  // put the turf fill over the dots.
  it('keeps the two under-label layers adjacent, rings under dots', () => {
    renderWithStyle(BASEMAP)

    const ids = gl.overlay.layers.map((entry) => entry.id)

    expect(ids.indexOf('voter-dots')).toBe(ids.indexOf('saved-turfs') + 1)
  })

  // A basemap that ships no symbol layer at all, or a style that renames
  // every one of them: the dots go back on top of everything, which is where
  // they were. Naming a layer id that does not exist would drop them from the
  // map entirely.
  it('falls back to drawing on top when the style has no symbol layer', () => {
    renderWithStyle([
      { id: 'background', type: 'background' },
      { id: 'water', type: 'fill' },
    ])

    expect(beforeIdOf('voter-dots')).toBeUndefined()
    expect(beforeIdOf('saved-turfs')).toBeUndefined()
  })

  // Before the style resolves there is no symbol layer to name yet.
  it('draws on top until the style has loaded', () => {
    gl.style.layers = BASEMAP
    render(<VoterMapCanvas {...baseProps} />)

    expect(beforeIdOf('voter-dots')).toBeUndefined()
  })
})
