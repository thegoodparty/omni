import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import maplibregl from 'maplibre-gl'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { PolygonLayer } from '@deck.gl/layers'
import 'maplibre-gl/dist/maplibre-gl.css'
import {
  MAJOR_GROUP_SHARE,
  MAX_CENSUS_TRACT_SHAPES,
  shapePolygons,
  type CivicPanelComposition,
  type GeoJsonShape,
} from '@goodparty_org/contracts'
import { cn } from '@styleguide/lib/utils'
import { NEXT_PUBLIC_GEOAPIFY_TILES_KEY } from 'appEnv'
import { clientRequest } from 'gpApi/typed-request'
import {
  createMap,
  MAP_UNAVAILABLE_MESSAGE,
} from 'app/dashboard/shared/mapCanvas'
import {
  capitalizeFirst,
  SERVE_CITIZENS_PANEL_COPY as COPY,
} from '../citizensPanelCopy'
import { buildBloom, type BloomItem, type Petal } from './panelCharts'

// A place on the map: a tract, or an area of a large district, which is
// the tracts it is made of.
export interface TractShareItem extends BloomItem {
  tracts: string[]
}

// The composition's places: each place's share of the members whose place
// is known beside its share of the district. A tract goes by its human name
// where it has one; a precinct has no outline, so it is listed only.
export const placeMapItems = ({
  placeKind,
  places,
}: CivicPanelComposition): TractShareItem[] => {
  const placed = places.reduce((sum, place) => sum + place.members, 0)
  // With no member's place known there is nothing to compare: every place
  // would read as none of its share.
  if (placed === 0) return []
  const words = COPY.seatPlaces[placeKind]
  // Only the places the read counts as major, as the priority results page
  // draws them: a district can hold hundreds of tracts, and a list of every
  // one is too long for a phone.
  return places
    .filter((place) => place.districtShare >= MAJOR_GROUP_SHARE)
    .map((place) => ({
      key: place.key,
      label: place.label
        ? capitalizeFirst(place.label)
        : words.name(place.name),
      districtShare: place.districtShare,
      memberShare: place.members / placed,
      tracts: placeKind === 'tract' ? [place.key] : [],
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

// Hue says which way a place leans, opacity how far, so the places furthest
// from their share stand out over the streets.
const fillFor = (petal: Petal): Rgba => [
  ...BUCKET_RGB[petal.bucket],
  petal.bucket === 'even'
    ? 70
    : Math.round(90 + Math.min(Math.abs(petal.ratio - 1), 1) * 130),
]

interface TractPolygon {
  petal: Petal
  polygon: number[][][]
}

const boundsOf = (
  polygons: TractPolygon[],
): [[number, number], [number, number]] | null => {
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity
  for (const { polygon } of polygons) {
    for (const [lng, lat] of polygon[0] ?? []) {
      if (lng === undefined || lat === undefined) continue
      west = Math.min(west, lng)
      east = Math.max(east, lng)
      south = Math.min(south, lat)
      north = Math.max(north, lat)
    }
  }
  return Number.isFinite(west)
    ? [
        [west, south],
        [east, north],
      ]
    : null
}

const petalText = (petal: Petal) =>
  petal.bucket === 'even' ? COPY.aboutShare : COPY.percentOfShare(petal.percent)

const Swatch = ({ className }: { className: string }) => (
  <span aria-hidden className={cn('size-2.5 rounded-sm', className)} />
)

const TractCanvas = ({
  polygons,
  label,
}: {
  polygons: TractPolygon[]
  label: string
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const overlayRef = useRef<MapboxOverlay | null>(null)
  const [mapUnavailable, setMapUnavailable] = useState(false)
  // Keyed by value, not identity: callers rebuild their items every render,
  // and a new map instance would reset the official's pan and zoom.
  const boundsKey = JSON.stringify(boundsOf(polygons))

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
      'tract-share-map',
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
        new PolygonLayer<TractPolygon>({
          id: 'tract-share',
          data: polygons,
          getPolygon: (tract) => tract.polygon,
          getFillColor: (tract) => fillFor(tract.petal),
          getLineColor: [255, 255, 255, 200],
          lineWidthMinPixels: 1,
          stroked: true,
          filled: true,
          pickable: true,
        }),
      ],
      getTooltip: ({ object }: { object?: TractPolygon | null }) =>
        object ? `${object.petal.label}: ${petalText(object.petal)}` : null,
    })
    // boundsKey: a new map instance has a fresh overlay with no layers on it.
  }, [polygons, boundsKey])

  if (mapUnavailable) {
    return (
      <div className="flex h-80 w-full items-center justify-center rounded-lg border border-border p-8 text-center text-sm text-muted-foreground">
        {MAP_UNAVAILABLE_MESSAGE}
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={label}
      className="h-80 w-full overflow-hidden rounded-lg border border-border"
    />
  )
}

// Each place shaded by its share of the members (or a priority's answers)
// against its share of the district, from the census tract outlines it is
// made of. Only shares are drawn, never a home. Places with no tracts
// (precincts) get the list alone.
export const TractShareMap = ({
  items,
  caption,
  label,
  testId,
}: {
  items: TractShareItem[]
  caption: string
  label: string
  testId: string
}) => {
  const bloom = useMemo(() => buildBloom(items), [items])
  const tracts = useMemo(
    () => [...new Set(items.flatMap((item) => item.tracts))].sort(),
    [items],
  )
  const { data: shapes, isError } = useQuery({
    queryKey: ['census-tract-shapes', tracts],
    // A district read by areas can hold more tracts than one request
    // takes, and every one of them is shaded.
    queryFn: async () => {
      const batches = Array.from(
        { length: Math.ceil(tracts.length / MAX_CENSUS_TRACT_SHAPES) },
        (_, i) =>
          tracts.slice(
            i * MAX_CENSUS_TRACT_SHAPES,
            (i + 1) * MAX_CENSUS_TRACT_SHAPES,
          ),
      )
      const responses = await Promise.all(
        batches.map((batch) =>
          clientRequest('GET /v1/contacts/civic-panel/tract-shapes', {
            tracts: batch.join(','),
          }),
        ),
      )
      return responses.flatMap(({ data }) => data.shapes)
    },
    enabled: tracts.length > 0,
    staleTime: Infinity,
  })
  const polygons = useMemo(() => {
    if (!shapes) return []
    const shapeOf = new Map<string, GeoJsonShape>(
      shapes.map(({ tract, shape }) => [tract, shape]),
    )
    return items.flatMap((item, index) => {
      const petal = bloom.petals[index]
      if (!petal) return []
      return item.tracts.flatMap((tract) => {
        const shape = shapeOf.get(tract)
        return shape
          ? shapePolygons(shape).map(({ coordinates }) => ({
              petal,
              polygon: coordinates,
            }))
          : []
      })
    })
  }, [shapes, items, bloom])
  const listed = [...bloom.petals].sort((a, b) => a.ratio - b.ratio)

  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      <p className="text-sm text-muted-foreground">{caption}</p>
      {tracts.length === 0 ? null : isError ? (
        <p className="text-sm text-muted-foreground">{COPY.tractMapError}</p>
      ) : shapes ? (
        <TractCanvas polygons={polygons} label={label} />
      ) : (
        <div
          aria-hidden
          className="h-80 w-full animate-pulse rounded-lg bg-muted"
        />
      )}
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
