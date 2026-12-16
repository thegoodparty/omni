import { useEffect, useMemo, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import {
  MAJOR_GROUP_SHARE,
  PLACE_BUBBLE_CELL_DEGREES,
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
  type ShareChartCopy,
} from '../citizensPanelCopy'
import {
  ABOUT_RIGHT_WITHIN,
  BIT_LESS_UNDER,
  buildBloom,
  EVEN_WITHIN,
  FEW_EXPECTED,
  HALF_SHARE,
  sharePercent,
  type AnswerReach,
  type BloomItem,
  type Petal,
} from './panelCharts'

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

// The contact map's style, so every map in the product reads as one.
const STYLE_URL = `https://maps.geoapify.com/v1/styles/osm-liberty/style.json?apiKey=${NEXT_PUBLIC_GEOAPIFY_TILES_KEY}`
const EMPTY_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [],
}
// `--primary`, `--warning` and `--color-grayscale-700` written out: a map
// canvas cannot read a CSS variable. About even is the darker gray so it
// reads against the streets as well as the other two.
export const BUCKET_COLOR: Record<Petal['bucket'], string> = {
  over: 'rgb(30, 99, 236)',
  under: 'rgb(234, 88, 12)',
  even: 'rgb(89, 92, 95)',
}
const FIT_PADDING_PX = 40
const SOURCE_ID = 'bubble-share'
export const BUBBLE_LAYER_ID = 'bubble-share-circles'
const COUNT_LAYER_ID = 'bubble-share-counts'
const MIN_RADIUS_PX = 7
const MAX_RADIUS_PX = 26
// Bubbles closer than this on screen fold into one.
const CLUSTER_RADIUS_PX = 44
// At zoom 15 a PLACE_BUBBLE_CELL_DEGREES cell is about 35px across, wider
// than the smallest bubble, so the map stops there: zoomed further, a
// bubble of one person would look pinned to a few houses, and the cell
// never says which. Every cell is apart by then, so clusters end a step
// before.
export const BUBBLE_MAX_ZOOM = 15
const CLUSTER_MAX_ZOOM = BUBBLE_MAX_ZOOM - 1

// What a bubble carries, a cell's own or summed over a cluster's cells:
// the shares divide by the same totals, so their sums compare the
// cluster's people with its residents. Cells with no people carry the
// residents around them into those sums and are never drawn.
interface BubbleProps {
  people: number
  share: number
  districtShare: number
  areaShare?: number
  areaDistrictShare?: number
}

// The shares a bubble is judged by: a cluster's sums; a cell standing
// alone, the half-mile square around it, since a tenth of a mile holds too
// few residents to expect even one person and any one would read as over.
export const judgedShares = (
  props: BubbleProps,
  clustered: boolean,
): Pick<BubbleProps, 'share' | 'districtShare'> =>
  !clustered &&
  props.areaShare !== undefined &&
  props.areaDistrictShare !== undefined
    ? { share: props.areaShare, districtShare: props.areaDistrictShare }
    : { share: props.share, districtShare: props.districtShare }

const LONE_OR_SUMMED = (
  area: 'areaShare' | 'areaDistrictShare',
  sum: 'share' | 'districtShare',
): maplibregl.ExpressionSpecification => [
  'case',
  ['has', 'point_count'],
  ['get', sum],
  ['coalesce', ['get', area], ['get', sum]],
]
const SHARE = LONE_OR_SUMMED('areaShare', 'share')
const DISTRICT_SHARE = LONE_OR_SUMMED('areaDistrictShare', 'districtShare')

// The same rule as petalBucket over judgedShares, in the map's own
// expression language, so a cluster is colored from its summed shares as
// it forms.
const RATIO: maplibregl.ExpressionSpecification = [
  'case',
  ['>', DISTRICT_SHARE, 0],
  ['/', SHARE, DISTRICT_SHARE],
  1,
]
// The petals' red, yellow and green and the muted gray, written out like
// BUCKET_COLOR.
export const REACH_COLOR: Record<AnswerReach, string> = {
  low: 'rgb(220, 38, 38)',
  short: 'rgb(234, 179, 8)',
  met: 'rgb(22, 163, 74)',
  few: 'rgb(115, 115, 115)',
}

// answerReach over judgedShares, in the map's expression language: a
// bubble's answers and expected answers out of `total`.
export const answerReachColor = (
  total: number,
): maplibregl.ExpressionSpecification => {
  const answers: maplibregl.ExpressionSpecification = ['*', SHARE, total]
  const expected: maplibregl.ExpressionSpecification = [
    '*',
    DISTRICT_SHARE,
    total,
  ]
  return [
    'case',
    ['<', expected, FEW_EXPECTED],
    REACH_COLOR.few,
    ['<', ['abs', ['-', answers, expected]], ABOUT_RIGHT_WITHIN],
    REACH_COLOR.met,
    ['<', ['/', answers, expected], HALF_SHARE],
    REACH_COLOR.low,
    ['<', ['/', answers, expected], BIT_LESS_UNDER],
    REACH_COLOR.short,
    REACH_COLOR.met,
  ]
}

export const bubbleColor: maplibregl.ExpressionSpecification = [
  'case',
  ['<', ['abs', ['-', RATIO, 1]], EVEN_WITHIN],
  BUCKET_COLOR.even,
  ['>', RATIO, 1],
  BUCKET_COLOR.over,
  BUCKET_COLOR.under,
]

// Area grows with people, up to the biggest a bubble can be: everyone. A
// bubble of two is already wide enough to hold its count.
const COUNTED_RADIUS_PX = 10
export const bubbleRadius = (
  everyone: number,
): maplibregl.ExpressionSpecification =>
  everyone > 2
    ? [
        'interpolate',
        ['linear'],
        ['sqrt', ['get', 'people']],
        1,
        MIN_RADIUS_PX,
        Math.SQRT2,
        COUNTED_RADIUS_PX,
        Math.sqrt(everyone),
        MAX_RADIUS_PX,
      ]
    : ['step', ['get', 'people'], MIN_RADIUS_PX, 2, COUNTED_RADIUS_PX]

const featuresOf = (
  bubbles: PlaceBubble[],
): GeoJSON.FeatureCollection<GeoJSON.Point, BubbleProps> => ({
  type: 'FeatureCollection',
  features: bubbles.map(
    ({
      lat,
      lng,
      people,
      share,
      districtShare,
      areaShare,
      areaDistrictShare,
    }) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lng, lat] },
      properties: {
        people,
        share,
        districtShare,
        ...(areaShare !== undefined && areaDistrictShare !== undefined
          ? { areaShare, areaDistrictShare }
          : {}),
      },
    }),
  ),
})

const HALF_CELL = PLACE_BUBBLE_CELL_DEGREES / 2

const boundsOf = (
  bubbles: PlaceBubble[],
): [[number, number], [number, number]] | null => {
  if (bubbles.length === 0) return null
  const lats = bubbles.map(({ lat }) => lat)
  const lngs = bubbles.map(({ lng }) => lng)
  return [
    [Math.min(...lngs) - HALF_CELL, Math.min(...lats) - HALF_CELL],
    [Math.max(...lngs) + HALF_CELL, Math.max(...lats) + HALF_CELL],
  ]
}

const sharesText = (
  copy: ShareChartCopy,
  districtShare: number,
  counted: number,
): string => copy.shares(sharePercent(districtShare), sharePercent(counted))

const Swatch = ({ className }: { className: string }) => (
  <span aria-hidden className={cn('size-2.5 rounded-full', className)} />
)

// An upright font the basemap already draws its labels in, so a count
// needs no glyphs of its own. None on a style with no labels: the counts
// are left off.
const labelFontOf = (map: maplibregl.Map): string[] | null => {
  for (const layer of map.getStyle()?.layers ?? []) {
    if (layer.type !== 'symbol') continue
    const font = layer.layout?.['text-font']
    if (
      Array.isArray(font) &&
      font.length > 0 &&
      font.every((f) => typeof f === 'string' && !/italic/i.test(f))
    ) {
      return font as string[]
    }
  }
  return null
}

// The basemap's first place name layer (towns, cities), from the
// OpenMapTiles `place` source layer the contact map's style draws them
// from. The bubbles go under it, so a cluster never hides the name of the
// town it sits on. Undefined on a style with none: the bubbles go on top.
const placeLabelLayerOf = (map: maplibregl.Map): string | undefined =>
  map
    .getStyle()
    ?.layers?.find(
      (layer) =>
        layer.type === 'symbol' &&
        'source-layer' in layer &&
        layer['source-layer'] === 'place',
    )?.id

// The office's district boundary, once there is one to draw (DATA-2663).
export type DistrictOutline = GeoJSON.Polygon | GeoJSON.MultiPolygon

interface Drawn {
  data: GeoJSON.FeatureCollection<GeoJSON.Point, BubbleProps>
  everyone: number
  color: maplibregl.ExpressionSpecification
  outline?: DistrictOutline
}

// A cell or cluster with no people is residents only: summed, never drawn.
const HEARD: maplibregl.FilterSpecification = ['>', ['get', 'people'], 0]

const OUTLINE_SOURCE_ID = 'bubble-share-outline'

// The district boundary can arrive after the map has loaded, change, or go.
const syncOutline = (
  map: maplibregl.Map,
  outline: DistrictOutline | undefined,
) => {
  const source = map.getSource<maplibregl.GeoJSONSource>(OUTLINE_SOURCE_ID)
  if (!outline) {
    if (source) {
      map.removeLayer(OUTLINE_SOURCE_ID)
      map.removeSource(OUTLINE_SOURCE_ID)
    }
    return
  }
  if (source) {
    source.setData(outline)
    return
  }
  map.addSource(OUTLINE_SOURCE_ID, { type: 'geojson', data: outline })
  map.addLayer(
    {
      id: OUTLINE_SOURCE_ID,
      type: 'line',
      source: OUTLINE_SOURCE_ID,
      paint: { 'line-color': 'rgb(24, 24, 27)', 'line-width': 2.5 },
    },
    map.getLayer(BUBBLE_LAYER_ID) ? BUBBLE_LAYER_ID : placeLabelLayerOf(map),
  )
}

const install = (
  map: maplibregl.Map,
  { data, everyone, color, outline }: Drawn,
) => {
  if (map.getSource(SOURCE_ID)) return
  map.addSource(SOURCE_ID, {
    type: 'geojson',
    data,
    cluster: true,
    clusterRadius: CLUSTER_RADIUS_PX,
    clusterMaxZoom: CLUSTER_MAX_ZOOM,
    clusterProperties: {
      people: ['+', ['get', 'people']],
      share: ['+', ['get', 'share']],
      districtShare: ['+', ['get', 'districtShare']],
    },
  })
  const beforeId = placeLabelLayerOf(map)
  syncOutline(map, outline)
  map.addLayer(
    {
      id: BUBBLE_LAYER_ID,
      type: 'circle',
      source: SOURCE_ID,
      filter: HEARD,
      paint: {
        'circle-color': color,
        'circle-radius': bubbleRadius(everyone),
        'circle-opacity': 1,
        'circle-stroke-color': 'rgb(255, 255, 255)',
        'circle-stroke-width': 1.5,
      },
    },
    beforeId,
  )
  const font = labelFontOf(map)
  if (!font) return
  map.addLayer(
    {
      id: COUNT_LAYER_ID,
      type: 'symbol',
      source: SOURCE_ID,
      filter: ['>', ['get', 'people'], 1],
      layout: {
        'text-field': ['to-string', ['get', 'people']],
        'text-font': font,
        'text-size': 12,
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: { 'text-color': 'rgb(255, 255, 255)' },
    },
    beforeId,
  )
}

// `answersTotal` colors the bubbles as the results page's rows are
// (answerReach) and leaves the legend to the page; without it, over, under
// and about even.
export const BubbleCanvas = ({
  bubbles,
  label,
  peopleText,
  copy,
  answersTotal,
  outline,
  className,
}: {
  bubbles: PlaceBubble[]
  label: string
  peopleText: (people: number) => string
  copy: ShareChartCopy
  answersTotal?: number
  outline?: DistrictOutline
  className?: string
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const [mapUnavailable, setMapUnavailable] = useState(false)
  const drawn = useMemo<Drawn>(
    () => ({
      data: featuresOf(bubbles),
      everyone: bubbles.reduce((sum, { people }) => sum + people, 0),
      color:
        answersTotal === undefined
          ? bubbleColor
          : answerReachColor(answersTotal),
      outline,
    }),
    [bubbles, answersTotal, outline],
  )
  const drawnRef = useRef(drawn)
  const peopleTextRef = useRef(peopleText)
  const copyRef = useRef(copy)
  // Declared before the map's effect, so a new map installs these.
  useEffect(() => {
    drawnRef.current = drawn
    peopleTextRef.current = peopleText
    copyRef.current = copy
  }, [drawn, peopleText, copy])
  // Keyed by value, not identity: callers rebuild their bubbles every
  // render, and a new map instance would reset the official's pan and zoom.
  const boundsKey = JSON.stringify(
    boundsOf(bubbles.filter(({ people }) => people > 0)),
  )

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const bounds = JSON.parse(boundsKey) as ReturnType<typeof boundsOf>
    const map = createMap(
      {
        container,
        style: STYLE_URL,
        attributionControl: false,
        maxZoom: BUBBLE_MAX_ZOOM,
        ...(bounds
          ? {
              bounds,
              fitBoundsOptions: {
                padding: FIT_PADDING_PX,
                maxZoom: BUBBLE_MAX_ZOOM,
              },
            }
          : { center: [-98.5, 39.8], zoom: 3 }),
      },
      'bubble-share-map',
    )
    if (!map) {
      setMapUnavailable(true)
      return
    }
    mapRef.current = map
    let swapped = false
    map.on('error', (event) => {
      const status = (event.error as { status?: number } | undefined)?.status
      if ((status !== 401 && status !== 403) || swapped) return
      swapped = true
      map.setStyle(EMPTY_STYLE, { diff: false })
    })
    // Fires again after the style swap above, which drops every layer.
    map.on('style.load', () => install(map, drawnRef.current))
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

    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 12,
    })
    const show = (event: maplibregl.MapLayerMouseEvent) => {
      const feature = event.features?.[0]
      if (!feature || feature.geometry.type !== 'Point') return
      const props = feature.properties as BubbleProps
      const judged = judgedShares(
        props,
        feature.properties?.cluster_id !== undefined,
      )
      popup
        .setLngLat(feature.geometry.coordinates as [number, number])
        .setText(
          `${peopleTextRef.current(props.people)}: ${sharesText(copyRef.current, judged.districtShare, judged.share)}`,
        )
        .addTo(map)
    }
    map.on('mousemove', BUBBLE_LAYER_ID, (event) => {
      map.getCanvas().style.cursor = 'pointer'
      show(event)
    })
    map.on('mouseleave', BUBBLE_LAYER_ID, () => {
      map.getCanvas().style.cursor = ''
      popup.remove()
    })
    // A cluster unfolds: the map zooms to where its bubbles split apart.
    // A cell says what it holds, for a finger that cannot hover.
    map.on('click', BUBBLE_LAYER_ID, (event) => {
      const feature = event.features?.[0]
      if (!feature || feature.geometry.type !== 'Point') return
      const center = feature.geometry.coordinates as [number, number]
      const clusterId = feature.properties?.cluster_id as number | undefined
      if (clusterId === undefined) {
        show(event)
        return
      }
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE_ID)
      void source
        ?.getClusterExpansionZoom(clusterId)
        .then((zoom) => {
          popup.remove()
          map.easeTo({ center, zoom: Math.min(zoom, BUBBLE_MAX_ZOOM) })
        })
        .catch(() => undefined)
    })
    return () => {
      mapRef.current = null
      popup.remove()
      map.remove()
    }
  }, [boundsKey])

  useEffect(() => {
    const map = mapRef.current
    const source = map?.getSource<maplibregl.GeoJSONSource>(SOURCE_ID)
    if (!map || !source) return
    source.setData(drawn.data)
    map.setPaintProperty(
      BUBBLE_LAYER_ID,
      'circle-radius',
      bubbleRadius(drawn.everyone),
    )
    map.setPaintProperty(BUBBLE_LAYER_ID, 'circle-color', drawn.color)
    syncOutline(map, drawn.outline)
  }, [drawn])

  if (mapUnavailable) {
    return (
      <div
        className={cn(
          'flex h-80 w-full items-center justify-center rounded-lg border border-border p-8 text-center text-sm text-muted-foreground',
          className,
        )}
      >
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
        className={cn(
          'h-80 w-full overflow-hidden rounded-lg border border-border',
          className,
        )}
      />
      {answersTotal === undefined ? (
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-foreground">
          <span className="flex items-center gap-1.5">
            <Swatch className="bg-primary" />
            {copy.mapLegend.over}
          </span>
          <span className="flex items-center gap-1.5">
            <Swatch className="bg-warning" />
            {copy.mapLegend.under}
          </span>
          <span className="flex items-center gap-1.5">
            <Swatch className="bg-grayscale-700" />
            {copy.mapLegend.even}
          </span>
        </div>
      ) : null}
    </>
  )
}

// Where people live as bubbles on cells of the district, each at its
// cell's center and never at anyone's home: bigger for more people,
// colored by the cell's share of them against its share of residents.
// Close bubbles fold into one that sums them and unfolds as the map zooms
// in. Below it, the major places by name. With no bubbles, the list alone.
export const BubbleShareMap = ({
  items,
  bubbles,
  caption,
  copy,
  label,
  peopleText,
  testId,
}: {
  items: BloomItem[]
  bubbles: PlaceBubble[]
  caption: string
  copy: ShareChartCopy
  label: string
  peopleText: (people: number) => string
  testId: string
}) => {
  const listed = useMemo(
    () => [...buildBloom(items).petals].sort((a, b) => a.ratio - b.ratio),
    [items],
  )
  const shown = useMemo(
    () => bubbles.filter(({ people }) => people > 0),
    [bubbles],
  )

  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      <p className="text-sm text-muted-foreground">{caption}</p>
      {shown.length > 0 ? (
        <BubbleCanvas
          bubbles={bubbles}
          label={label}
          peopleText={peopleText}
          copy={copy}
        />
      ) : null}
      <ul className="flex flex-col gap-1" aria-label={label}>
        {listed.map((petal) => (
          <li key={petal.key} className="flex flex-col text-sm text-foreground">
            <span className={cn(petal.bucket === 'under' && 'font-semibold')}>
              {petal.label}
            </span>
            <span>
              {sharesText(copy, petal.districtShare, petal.memberShare)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
