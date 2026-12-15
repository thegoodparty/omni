import { useEffect, useMemo, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { ScatterplotLayer } from '@deck.gl/layers'
import 'maplibre-gl/dist/maplibre-gl.css'
import {
  MAJOR_GROUP_SHARE,
  PLACE_BUBBLE_CELL_DEGREES,
  PLACE_BUBBLE_MIN_PEOPLE,
  type CivicPanelComposition,
  type PlaceBubble,
} from '@goodparty_org/contracts'
import { cn } from '@styleguide/lib/utils'
import { NEXT_PUBLIC_GEOAPIFY_TILES_KEY } from 'appEnv'
import {
  createMap,
  MAP_UNAVAILABLE_MESSAGE,
} from 'app/dashboard/shared/mapCanvas'
import {
  capitalizeFirst,
  SERVE_CITIZENS_PANEL_COPY as COPY,
} from '../citizensPanelCopy'
import { buildBloom, type BloomItem, type Petal } from './panelCharts'

// The composition's places: each place's share of the members whose place
// is known beside its share of the district, named the way the list names
// them. A tract with no name yet is a part of `place`, never its number.
export const placeMapItems = (
  { placeKind, places }: CivicPanelComposition,
  place: string,
): BloomItem[] => {
  const placed = places.reduce((sum, place) => sum + place.members, 0)
  // With no member's place known there is nothing to compare: every place
  // would read as none of its share.
  if (placed === 0) return []
  // Only the places the read counts as major, as the priority results page
  // lists them: a district can hold hundreds of tracts, and a list of every
  // one is too long for a phone.
  return places
    .filter((row) => row.districtShare >= MAJOR_GROUP_SHARE)
    .map((row) => ({
      key: row.key,
      label: row.label
        ? capitalizeFirst(row.label)
        : placeKind === 'precinct'
          ? COPY.precinctName(row.name)
          : COPY.unnamedTract(place),
      districtShare: row.districtShare,
      memberShare: row.members / placed,
    }))
}

type Rgb = [number, number, number]
type Rgba = [number, number, number, number]

// The contact map's style, so every map in the product reads as one.
const STYLE_URL = `https://maps.geoapify.com/v1/styles/osm-liberty/style.json?apiKey=${NEXT_PUBLIC_GEOAPIFY_TILES_KEY}`
const EMPTY_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [],
}
// `--primary`, `--warning` and the muted gray written out: a deck.gl canvas
// cannot read a CSS variable.
const BUCKET_RGB: Record<Petal['bucket'], Rgb> = {
  over: [30, 99, 236],
  under: [234, 88, 12],
  even: [115, 115, 115],
}
const FIT_PADDING_PX = 40
// The biggest bubble fills about its square, so neighbors touch but the
// map still reads as squares of the district.
const MAX_RADIUS_METERS = 420
const MIN_RADIUS_PX = 5

// Hue says which way a square leans, opacity how far, so the squares
// furthest from their share stand out over the streets.
const fillFor = (petal: Petal): Rgba => [
  ...BUCKET_RGB[petal.bucket],
  petal.bucket === 'even'
    ? 120
    : Math.round(130 + Math.min(Math.abs(petal.ratio - 1), 1) * 110),
]

interface DrawnBubble {
  bubble: PlaceBubble
  petal: Petal
  radius: number
}

const HALF_CELL = PLACE_BUBBLE_CELL_DEGREES / 2

const boundsOf = (
  bubbles: DrawnBubble[],
): [[number, number], [number, number]] | null => {
  if (bubbles.length === 0) return null
  const lats = bubbles.map(({ bubble }) => bubble.lat)
  const lngs = bubbles.map(({ bubble }) => bubble.lng)
  return [
    [Math.min(...lngs) - HALF_CELL, Math.min(...lats) - HALF_CELL],
    [Math.max(...lngs) + HALF_CELL, Math.max(...lats) + HALF_CELL],
  ]
}

const petalText = (petal: Petal) =>
  petal.bucket === 'even' ? COPY.aboutShare : COPY.percentOfShare(petal.percent)

const Swatch = ({ className }: { className: string }) => (
  <span aria-hidden className={cn('size-2.5 rounded-full', className)} />
)

const BubbleCanvas = ({
  bubbles,
  label,
  peopleText,
}: {
  bubbles: DrawnBubble[]
  label: string
  peopleText: (people: number) => string
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const overlayRef = useRef<MapboxOverlay | null>(null)
  const [mapUnavailable, setMapUnavailable] = useState(false)
  // Keyed by value, not identity: callers rebuild their bubbles every
  // render, and a new map instance would reset the official's pan and zoom.
  const boundsKey = JSON.stringify(boundsOf(bubbles))

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const bounds = JSON.parse(boundsKey) as ReturnType<typeof boundsOf>
    const map = createMap(
      {
        container,
        style: STYLE_URL,
        attributionControl: false,
        ...(bounds
          ? { bounds, fitBoundsOptions: { padding: FIT_PADDING_PX } }
          : { center: [-98.5, 39.8], zoom: 3 }),
      },
      'bubble-share-map',
    )
    if (!map) {
      setMapUnavailable(true)
      return
    }
    let swapped = false
    map.on('error', (event) => {
      const status = (event.error as { status?: number } | undefined)?.status
      if ((status !== 401 && status !== 403) || swapped) return
      swapped = true
      map.setStyle(EMPTY_STYLE)
    })
    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      'bottom-right',
    )
    // A compact attribution opens expanded and collapses only on the first
    // drag, and this map is often only looked at.
    map.on('load', () => {
      map
        .getContainer()
        .querySelector('.maplibregl-ctrl-attrib')
        ?.classList.remove('maplibregl-compact-show')
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }))
    const overlay = new MapboxOverlay({ interleaved: false, layers: [] })
    map.addControl(overlay)
    overlayRef.current = overlay
    return () => {
      overlayRef.current = null
      map.remove()
    }
  }, [boundsKey])

  useEffect(() => {
    overlayRef.current?.setProps({
      layers: [
        new ScatterplotLayer<DrawnBubble>({
          id: 'bubble-share',
          data: bubbles,
          getPosition: ({ bubble }) => [bubble.lng, bubble.lat],
          getRadius: ({ radius }) => radius,
          radiusUnits: 'meters',
          radiusMinPixels: MIN_RADIUS_PX,
          getFillColor: ({ petal }) => fillFor(petal),
          getLineColor: [255, 255, 255, 220],
          lineWidthMinPixels: 1,
          stroked: true,
          filled: true,
          pickable: true,
        }),
      ],
      getTooltip: ({ object }: { object?: DrawnBubble | null }) =>
        object
          ? `${peopleText(object.bubble.people)}: ${petalText(object.petal)}`
          : null,
    })
    // boundsKey: a new map instance has a fresh overlay with no layers on it.
  }, [bubbles, boundsKey, peopleText])

  if (mapUnavailable) {
    return (
      <div className="flex h-80 w-full items-center justify-center rounded-lg border border-border p-8 text-center text-sm text-muted-foreground">
        {MAP_UNAVAILABLE_MESSAGE}
      </div>
    )
  }

  return (
    <>
      <div
        ref={containerRef}
        role="img"
        aria-label={label}
        className="h-80 w-full overflow-hidden rounded-lg border border-border"
      />
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Swatch className="bg-primary" />
          {COPY.legendOver}
        </span>
        <span className="flex items-center gap-1.5">
          <Swatch className="bg-warning" />
          {COPY.legendUnder}
        </span>
        <span className="flex items-center gap-1.5">
          <Swatch className="bg-muted-foreground/50" />
          {COPY.legendEven}
        </span>
      </div>
    </>
  )
}

// Where people live as bubbles on squares of the district, each at its
// square's center and never at anyone's home: bigger for more people,
// colored by the square's share of them against its share of residents.
// Below it, the major places by name. With no bubbles, the list alone.
export const BubbleShareMap = ({
  items,
  bubbles,
  captions,
  label,
  peopleText,
  testId,
}: {
  items: BloomItem[]
  bubbles: PlaceBubble[]
  captions: { map: string; list: string }
  label: string
  peopleText: (people: number) => string
  testId: string
}) => {
  const listed = useMemo(
    () => [...buildBloom(items).petals].sort((a, b) => a.ratio - b.ratio),
    [items],
  )
  const drawn = useMemo(() => {
    const shown = bubbles.filter(
      ({ people }) => people >= PLACE_BUBBLE_MIN_PEOPLE,
    )
    const most = Math.max(0, ...shown.map(({ people }) => people))
    const { petals } = buildBloom(
      shown.map((bubble, index) => ({
        key: String(index),
        label: '',
        districtShare: bubble.districtShare,
        memberShare: bubble.share,
      })),
    )
    return shown.flatMap((bubble, index) => {
      const petal = petals[index]
      return petal
        ? [
            {
              bubble,
              petal,
              radius: MAX_RADIUS_METERS * Math.sqrt(bubble.people / most),
            },
          ]
        : []
    })
  }, [bubbles])

  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      <p className="text-sm text-muted-foreground">
        {drawn.length > 0 ? captions.map : captions.list}
      </p>
      {drawn.length > 0 ? (
        <BubbleCanvas bubbles={drawn} label={label} peopleText={peopleText} />
      ) : null}
      <ul className="flex flex-col gap-1" aria-label={label}>
        {listed.map((petal) => {
          const short = petal.bucket === 'under'
          return (
            <li
              key={petal.key}
              className="flex items-center justify-between gap-3 text-sm"
            >
              <span
                className={
                  short ? 'font-semibold text-warning-dark' : 'text-foreground'
                }
              >
                {petal.label}
              </span>
              <span
                className={
                  short ? 'text-warning-dark' : 'text-muted-foreground'
                }
              >
                {petalText(petal)}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
