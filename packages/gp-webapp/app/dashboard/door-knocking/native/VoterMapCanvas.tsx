'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { ScatterplotLayer } from '@deck.gl/layers'
import 'maplibre-gl/dist/maplibre-gl.css'
import { PathLayer, PolygonLayer, TextLayer } from '@deck.gl/layers'
import {
  PathStyleExtension,
  type PathStyleExtensionProps,
} from '@deck.gl/extensions'
import {
  DOOR_KNOCK_STATUSES,
  DoorKnockingTurf,
  DoorKnockStatus,
  RoutePathGeometry,
} from '@goodparty_org/contracts'
import {
  IconButton,
  LocateFixedIcon,
  LocateOffIcon,
  Button,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Undo2Icon,
  MinusIcon,
  PlusIcon,
} from '@styleguide'
import { NEXT_PUBLIC_GEOAPIFY_TILES_KEY } from 'appEnv'
import {
  ringInsertIndex,
  type PolygonRing,
} from 'app/dashboard/shared/ringGeometry'
import {
  createMap,
  MAP_UNAVAILABLE_MESSAGE,
} from 'app/dashboard/shared/mapCanvas'
import { reportClientInterruption } from '@shared/observability/reportClientError'
import { STATUS_RGB } from './statusPresentation'
import { DecodedPack } from './packDecoder'
import { FilterResult } from './filterEngine'
import {
  LiveLocation,
  LiveLocationFix,
  liveLocationMessage,
} from './useLiveLocation'

// Dots and legend chips share one palette (statusPresentation.ts) so they
// cannot disagree; indexes match DOOR_KNOCK_STATUSES order (the status
// bytes in the filter result are array indexes).
const STATUS_COLORS: Array<[number, number, number, number]> =
  DOOR_KNOCK_STATUSES.map((status) => [...STATUS_RGB[status], 210])
const UNMATCHED_COLOR: [number, number, number, number] = [190, 195, 200, 60]
// The in-progress boundary's hue is the confirm step's pick; its strengths are
// this canvas's, so a tinted ring can never come out stronger or weaker than
// the saved rings it is being cut alongside.
const DRAW_LINE_ALPHA = 255
const DRAW_FILL_ALPHA = 40
// The unclosed edge's dashes, as multiples of the path's own width — which is
// what the extension measures them in. The width is in pixels, so the dashes
// are too, and they hold their size as the canvasser zooms rather than
// stretching and collapsing the way a world-unit dash would.
// Instantiated once at module scope: a new extension object every render makes
// deck.gl treat the layer as a different one and rebuild its model each time.
const DRAW_DASH: [number, number] = [6, 4]
const DASH_EXTENSION = new PathStyleExtension({ dash: true })
// Breathing room around a framed shape, in pixels — a ring flush against the
// edge of the band reads as a shape running off the map.
const FRAME_MARGIN = 24
// However much of the map a step claims to cover, a fit needs something left to
// land in.
const MAX_FRAME_COVERAGE_PCT = 90
// Breathing room around a framed route, in pixels, and the clearance the
// persistent bottom pad holds above the walk sheet. The two are one arithmetic:
// what the fit subtracts from the canvas is the sheet plus this clearance plus
// these margins, and maplibre divides by what is left (ENG-11804).
const ROUTE_FIT_MARGIN_PX = 80
const ROUTE_FIT_SHEET_CLEARANCE_PX = 16
// However much of the canvas the sheet covers, a route fit needs a band to land
// in. Below this the margins give way rather than the band collapsing: a band of
// exactly zero pixels is a division by zero inside the fit, which throws
// "Invalid LngLat object: (NaN, NaN)" and leaves the route unframed.
const ROUTE_FIT_MIN_BAND_PX = 24
// "You are here": the same action blue, muted when the fix is too coarse to
// trust, so a bad fix reads as a guess rather than a claim.
const LOCATION_BLUE: [number, number, number, number] = [19, 81, 216, 255]
const LOCATION_BLUE_APPROX: [number, number, number, number] = [
  19, 81, 216, 120,
]
const LOCATION_HALO: [number, number, number, number] = [19, 81, 216, 38]
// How far the location notice clears the control cluster it belongs to. The
// stack is three ~40px buttons + two 8px gaps (~136px, plus a bit of
// breathing room = 152). Overshooting stacks the notice on top of the top
// button — the very case this line exists to avoid.
const LOCATION_NOTICE_GAP_PX = 152
// Slop in pixels around a route pin's own 11-14px radius. The whole feature is
// used one-handed on a phone in the street, so the tap target has to clear the
// ~44px a thumb needs rather than the ~24px the pin is drawn at.
const PIN_TAP_RADIUS = 12
// The design system's primary blue, as channels deck.gl can take. `--primary`
// resolves `--theme-primary` -> `--color-brand-blue-500` -> `--goodparty-blue-500`,
// which is `#1e63ec` in `packages/styleguide/src/design-tokens.css`; that chain
// is where this number comes from and `pins the token` in the test file is what
// keeps it honest. Written out rather than read at runtime because nothing on
// this canvas can reach a CSS variable — the pin fills and the numerals beside
// them are fixed hex for the same reason.
//
// It is ONE constant because two things on this canvas wear this exact blue and
// they must not drift apart, or be mistaken for each other. See the note on
// `MATCH_BLUE` for why they can never share a screen.
const PRIMARY_BLUE: [number, number, number] = [30, 99, 236]
// The selected stop's halo, in `--primary` because it has to match the
// `ring-primary` the walk list draws on the same stop's numeral: one selection
// has one colour on both halves, and a near-miss would read as two different
// marks. Deliberately NOT the draw blue above, which is a different shade and
// belongs to a mode this one can never be on screen with.
const SELECTION_BLUE: [number, number, number, number] = [...PRIMARY_BLUE, 255]
// A dot whose stop has somebody matching the filter the list is being cut
// around — but only while that list is being drawn. Off the create flow this
// canvas colours a matched dot by its KNOCK STATUS, which is the vocabulary the
// rail's legend chips print beside their counts, so a flat blue there would
// leave seven chips describing colours no longer on the map.
//
// Inside the flow neither of those is true: the page renders the manage rail as
// `null` for the whole flow, so there is no legend to contradict, and there are
// no route pins, so `SELECTION_BLUE` — the same blue, by the same token — is
// not on screen to be confused with it. That is what makes one token safe for
// both, and it is a claim about WHEN each is drawn rather than a coincidence,
// so `drawing` below is what has to stay true for it.
//
// The alpha is `STATUS_COLORS`', so entering the flow restates which dots
// matter without the whole plane changing weight underfoot.
const MATCH_BLUE: [number, number, number, number] = [...PRIMARY_BLUE, 210]
// Destructive red for the in-progress boundary when the shape is over the
// 150-stop cap. Resolved from the styleguide's destructive token chain
// (`--theme-destructive` → `--tw-red-600`, `#dc2626`), written out for the
// same reason PRIMARY_BLUE is: nothing on this canvas can reach a CSS
// variable. Matches the pill's border/text-destructive class on the surface
// above, so the two error states cannot drift.
const DESTRUCTIVE_HEX = '#dc2626'
// Drawn as a ring OUTSIDE the pin rather than a change to the pin itself: the
// fill already carries the stop's status and the stroke already carries whether
// anyone there is knockable, so those are both spoken for. Same reasoning as the
// list row, where selection is a ring on the numbered circle rather than a fill.
const SELECTION_RING_PADDING = 6
const SELECTION_RING_WIDTH = 3
// How far the outlines of an archived list are pulled back. Not zero: an
// archived list is context the candidate can still recognise, and the rail
// keeps listing it. See the archived-dimming note in this directory's
// AGENTS.md for why this is a strength change and not a filter.
const ARCHIVED_RING_ALPHA = 0.28
// Same idea for the walk. During a walk the numbered pins are the action
// and the ring is orientation — muting it lets the pins carry the visual
// weight without removing the "these are the doors in your list" boundary.
// If both apply (a walk on an archived list, rare), the two multiply.
const WALK_ACTIVE_RING_ALPHA = 0.3

// Re-exported rather than moved out of every caller: the shape and the
// tap-placement maths now belong to the constituent-list map too, so they
// live in app/dashboard/shared/ringGeometry.ts.
export { ringInsertIndex, type PolygonRing }

export interface RoutePin {
  // Which stop this pin is, so a tap can be turned back into a door to open.
  // `seq` orders the route and is not the route payload's identity for a stop.
  stopId: number
  seq: number
  lat: number
  lng: number
  status: DoorKnockStatus
  // Whether anyone at this stop is still a target (`stopIsKnockable`). A stop
  // where every resident is flagged rolls up over an empty list, so `status` is
  // the same `unknown` grey as a stop nobody has been to — and the pin is what
  // a canvasser is actually standing in front of, so this is the surface where
  // that ambiguity costs a walk to a door they were told to skip.
  knockable: boolean
}

interface VoterMapCanvasProps {
  // Null for the volunteer walk (ENG-11055): a volunteer never reads
  // GET /v1/door-knocking/pack (403 server-side), so there is no district
  // plane to draw. Null omits the `voter-dots` layer entirely rather than
  // rendering it empty, and the opening camera falls back to the route-fit
  // effect below instead of `packOpeningCenter`.
  pack: DecodedPack | null
  filterResult: FilterResult | null
  turfs: DoorKnockingTurf[]
  // Numbered stop pins for the open route's walk view.
  routePins: RoutePin[]
  // The stop the walk is currently on, ringed so the map and the list agree
  // about where the canvasser is. Matched on `stopId`, which is the route
  // payload's identity for a stop — `seq` is what both surfaces DRAW on it, and
  // selecting on the label rather than the identity is how the two would come
  // to disagree. Null off a walk, and on the landing map, which has no pins.
  selectedStopId: number | null
  // Closed-loop routes draw the return leg back to stop 1.
  routeLoop: boolean
  // Road-following path frozen at knock; straight legs are the fallback.
  routeGeometry: RoutePathGeometry | null
  focusTurf: DoorKnockingTurf | null
  // Street-level opening view; without it the map frames the whole pack.
  initialZoom?: number
  // Bump to enter polygon-draw mode (the page owns the Draw button), and to
  // restart it: emptying the ring while staying in draw mode is exactly what
  // the draw step's Clear does.
  startDrawToken: number
  // Bump to enter polygon-draw mode WITHOUT emptying the ring. Separate from
  // `startDrawToken` because the two are asked for by different gestures that
  // reach the draw step by the same transition: arriving for the first time
  // wants a blank session, while going Back to re-read the audience and then
  // Continue must keep the boundary that is already drawn. Only the caller
  // knows which it is.
  resumeDrawToken: number
  // Bump to enter polygon-draw mode on a ring that is already finished —
  // `loadDrawRing` below becomes the in-progress shape, vertices and all.
  //
  // The third way into drawing mode, and the only one that puts a shape the
  // canvas did not draw onto the canvas. `startDrawToken` empties the ring
  // and `resumeDrawToken` leaves whatever is there alone; both assume the
  // in-progress shape is the only shape there has ever been. The multi-turf
  // drawing surface breaks that assumption: a candidate cuts several turfs in
  // one sitting, and picking an earlier one out of the toolbar has to put its
  // boundary back under the cursor so its corners can be moved again.
  loadDrawToken: number
  // The ring `loadDrawToken` installs. Read at the bump only, never watched:
  // the ring changes on every vertex the candidate then moves, and a canvas
  // that reinstalled it on each change would fight the drag that produced it.
  loadDrawRing: PolygonRing | null
  // Bump to clear the in-progress drawing AND leave draw mode (e.g. after a
  // turf is saved, or when the flow closes).
  clearDrawToken: number
  // Bump to drop the most recently added vertex. Add-only by design: a drag
  // corrects itself by dragging again, so the ring stays the whole history
  // instead of becoming an edit stack.
  undoDrawToken: number
  // What the in-progress boundary is drawn in. A prop because the confirm step
  // picks it: a candidate choosing the colour their list will be drawn in has
  // nothing to judge it by unless the shape on screen is already wearing it.
  drawColor: string
  // Whether the drawn shape is over the 150-stop cap. When true the ring
  // (and its vertex handles) render in destructive red, overriding
  // `drawColor` — matching the pill's error state on the surface above so
  // the map itself communicates that this boundary won't route.
  drawOverCap?: boolean
  // Bump to fit the camera around the drawn ring. A request rather than a
  // reaction to the ring, because the ring changes on every tap and drag while
  // the canvasser is the one framing it — this is only ever pressed by a step
  // that has just covered part of the map and needs the shape back in view.
  frameDrawToken: number
  // How much of the map's own height that step is covering, so the fit lands in
  // the band that is left rather than centring the ring behind the chrome. Read
  // when the token bumps, not on its own: dragging the sheet further open must
  // uncover more map, not re-aim the camera mid-gesture.
  frameDrawBottomPct: number
  // Whether the control cluster is worth offering. A step that shows a band of
  // the map as a picture shields it from taps, and a shielded "+" is a control
  // that answers nothing — so the step that puts the shield up takes the
  // buttons down with it.
  controlsHidden?: boolean
  // How far off the bottom edge the cluster sits, in pixels. The phone's
  // manage sheet and the walk's sheet both rise from the bottom over the map,
  // so the cluster has to be told where the uncovered map ends; every other
  // surface leaves it at the design's 16px edge.
  controlsBottomPx?: number
  // Drop the most recently placed corner. Only supplied while a boundary is
  // being drawn and there is something to take back, so the button's
  // presence IS the "there is a point to undo" state and it needs no
  // disabled form. It joins the cluster below rather than floating
  // somewhere of its own — see the comment on that cluster.
  onUndoDrawPoint?: () => void
  // What the shape under the cursor is worth, and whether it is over the
  // 150-stop cap. Printed on a pill immediately left of Undo, so the count
  // and the control that changes it are one group that moves together.
  drawStopCount?: number
  drawStopsOverCap?: boolean
  // Bottom padding to reserve when framing the route with fitBounds — the
  // canvas re-fits the pins to keep them visible above the walk sheet,
  // Google Maps pattern for a persistent bottom sheet over a route map.
  // `null` or absent = use default padding (no sheet, or `full` snap where
  // the map is covered anyway).
  routeFrameBottomPx?: number | null
  // Where the canvasser is, when they have asked to be shown. A reading and not
  // a switch: this canvas draws the dot, and the page holds the watch because
  // it is the one thing that outlives every surface. The SWITCH is the third
  // button of the cluster below, which is why the pair beneath it is here too.
  location: LiveLocation
  liveLocationEnabled?: boolean
  onToggleLiveLocation?: (next: boolean) => void
  // Whether this canvas is the one that has to report the watch's state in
  // words. Off by default: the walk sets it false because its sheet already
  // carries the line, and two copies of "Location is blocked" on one screen is
  // worse than none.
  locationNotice?: boolean
  onPolygonChange: (ring: PolygonRing | null) => void
  // Fires with the vertex count as points are placed (0 on start/clear) —
  // the page uses it to dismiss the draw instructions on the first click.
  onDrawPointCount?: (count: number) => void
  // A tap on a numbered stop pin, which is the canvasser's way into that
  // door's log from the map. Never fires while drawing: a tap is a vertex
  // there, and the two are different modes.
  onRoutePinClick?: (pin: RoutePin) => void
  // The campaign drawer's sibling map draws every turf in the campaign and
  // needs bidirectional select/hover with its own turf list. All four are
  // optional: every existing caller — the create flow, the walk, the
  // volunteer page, the print previews — passes none, so `saved-turfs` stays
  // `pickable: false` and reads no selection, matching the pre-change layer
  // byte-for-byte. When any handler is provided the layer flips pickable and
  // the fill/stroke bump the selected/hovered rings.
  //
  // Matched on `id` rather than the turf object, so a re-fetched turf list
  // (a rename, an archive) does not clear selection just because the row
  // is a new reference. `null` on the selection means "no turf selected"
  // and the whole campaign draws at rest strength.
  selectedTurfId?: number | null
  hoveredTurfId?: number | null
  onTurfClick?: (turf: DoorKnockingTurf) => void
  onTurfHover?: (turf: DoorKnockingTurf | null) => void
}

// An archived list keeps its own colour and loses most of its strength. It is
// still drawn, because archiving is a rail decision about which lists a
// candidate is working through and not a claim that the streets stopped
// existing — a ring that vanished on archive would leave the shelf looking
// exactly like a delete, on the one surface where nothing else tells them
// apart.
//
// This composes with the per-list eye rather than competing with it, and the
// two are different kinds of answer: the eye REMOVES a ring from the map (the
// orchestrator filters it out of `turfs` before this layer ever sees it), while
// the archive only quiets one. So hiding an archived list still hides it, and
// nothing here can put back an outline the eye took away — the strength is only
// ever applied to what is already being drawn.
//
// Read off `archivedAt` directly, the same field `turfStage` reads: importing
// the rail's lifecycle module would pull its mutations, its snackbars and its
// fetch client into the maplibre/deck.gl chunk to answer a one-field question.
const archivedAlpha = (turf: DoorKnockingTurf, alpha: number): number =>
  turf.archivedAt ? Math.round(alpha * ARCHIVED_RING_ALPHA) : alpha

// The walk-active counterpart of `archivedAlpha`, but a scalar op — the
// mute isn't per-turf (during a walk visibleTurfs is already scoped to the
// walked list by the orchestrator), so this only asks "are we in a walk
// right now" and takes the alpha down by the same strength-only pattern.
const walkActiveAlpha = (alpha: number, walkActive: boolean): number =>
  walkActive ? Math.round(alpha * WALK_ACTIVE_RING_ALPHA) : alpha

// A selected turf swaps its resting alpha for one of these two; siblings
// (every other turf while a selection is live) get pulled by the multiplier
// so the choice reads as a foreground against a receded backdrop. Numbers
// are strength-only, matching the archived and walk-active pullbacks above,
// so a selection composes with them rather than fighting them — a selected
// archived turf, or a selected turf during a walk, still dims by its own
// factor and just picks its foreground alpha from these constants instead of
// the resting one. Nothing here recolours the ring: an override on hue would
// break the one thing tying the map's polygon to the sidebar row that names
// it, exactly the same argument `archivedAlpha` makes.
const SELECTED_FILL_ALPHA = 78
const SELECTED_LINE_ALPHA = 255
const SIBLING_ALPHA_MULT = 0.42
// Line widths on the campaign sibling layer. `pixels` units keep the ring
// the same weight as the canvasser zooms, matching everything else on this
// canvas whose width is written in pixels.
const REST_TURF_LINE_WIDTH = 2
const HOVER_TURF_LINE_WIDTH = 2.5
const SELECTED_TURF_LINE_WIDTH = 3.5

// Selection is applied additively per turf: the picked one takes the
// foreground alpha, every sibling gets pulled by the multiplier, and a
// campaign with no selection at all reads at rest (no siblings, no
// foreground). Returns the resting `base` unchanged for the no-selection
// case so the layer's byte output matches the pre-interactive era exactly
// when the drawer is not driving this canvas.
const turfInteractiveAlpha = (
  turfId: number,
  base: number,
  selectedId: number | null,
  selectedAlpha: number,
): number => {
  if (selectedId === null) return base
  if (turfId === selectedId) return selectedAlpha
  return Math.round(base * SIBLING_ALPHA_MULT)
}

// Selection outranks hover: a hover ring on the already-selected turf would
// double-hint the same row, and a hover ring on a sibling next to a heavy
// selected fill would out-shout the choice. Off any selection, hover is the
// only signal, so it uses the same bump the selected ring does.
const turfLineWidth = (
  turfId: number,
  selectedId: number | null,
  hoveredId: number | null,
): number => {
  if (turfId === selectedId) return SELECTED_TURF_LINE_WIDTH
  if (turfId === hoveredId && selectedId === null) {
    return HOVER_TURF_LINE_WIDTH
  }
  return REST_TURF_LINE_WIDTH
}

const hexToRgba = (
  hex: string,
  alpha: number,
): [number, number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
  alpha,
]

// `drawing` is the create flow, and it changes what a MATCHED dot means. Off
// the flow a matched dot is a door with a knock history, so it carries its
// status; the question on screen is how the walking is going. Inside the flow
// nothing has been knocked yet — the filter was picked two steps ago and the
// only question is whether this boundary encloses the people it selected, which
// a seven-colour status plane answers by making the matched dots look like
// seven different kinds of thing. So the flow flattens them to one.
//
// Unmatched stays the same grey either way: "not who you asked for" is the one
// reading both surfaces share.
const buildColors = (
  filterResult: FilterResult,
  dotCount: number,
  drawing: boolean,
): Uint8Array => {
  const colors = new Uint8Array(dotCount * 4)
  for (let i = 0; i < dotCount; i++) {
    const matched = (filterResult.matchedPerDot[i] ?? 0) > 0
    const status = filterResult.statusPerDot[i] ?? 255
    const color = matched
      ? drawing
        ? MATCH_BLUE
        : (STATUS_COLORS[status] ?? STATUS_COLORS[0])
      : UNMATCHED_COLOR
    const offset = i * 4
    colors[offset] = color?.[0] ?? 0
    colors[offset + 1] = color?.[1] ?? 0
    colors[offset + 2] = color?.[2] ?? 0
    colors[offset + 3] = color?.[3] ?? 0
  }
  return colors
}

export const packBounds = (
  positions: Float32Array,
): [[number, number], [number, number]] | null => {
  if (positions.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < positions.length; i += 2) {
    const x = positions[i] ?? 0
    const y = positions[i + 1] ?? 0
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return [
    [minX, minY],
    [maxX, maxY],
  ]
}

// Where the map opens when the page names a zoom instead of a framing. The
// bounding box's midpoint is a geometric artifact rather than a place: an
// L-shaped or crescent district, one split by a lake or a park, or two towns
// with farmland between them all put it where nobody lives — and at street
// zoom an empty midpoint is the entire screen, which is how the opening view
// was reported as having no dots in it at all. The bbox is also the statistic
// a single bad coordinate moves furthest, since it reads only the four
// extremes and the pack's coordinates are unvalidated vendor data (gp-api's
// voterPack service gates on rooftop accuracy and a numeric-text regex, never
// on a range or on the district's own shape).
//
// So the anchor is a component-wise median and the answer is the real dot
// nearest it. The median holds up where a mean would not: a cluster holding
// more than half the dots brackets the median rank on both axes, so a
// two-town district opens in the larger town rather than the fields between,
// and one mis-keyed row moves the anchor by one rank instead of by its own
// distance. Snapping to a real dot is what makes the guarantee unconditional
// — the center is a coordinate someone lives at for any shape, including the
// even two-way split where the median itself lands in the gap.
export const packOpeningCenter = (
  positions: Float32Array,
): [number, number] | null => {
  const dots = positions.length >> 1
  if (dots === 0) return null
  const lngs = new Float32Array(dots)
  const lats = new Float32Array(dots)
  for (let i = 0; i < dots; i++) {
    lngs[i] = positions[i * 2] ?? 0
    lats[i] = positions[i * 2 + 1] ?? 0
  }
  // TypedArray sort is numeric without a comparator. O(n log n) once at
  // mount, in place of the O(n) sweep `packBounds` did on this branch.
  lngs.sort()
  lats.sort()
  const mid = dots >> 1
  const anchorLng = lngs[mid] ?? 0
  const anchorLat = lats[mid] ?? 0
  // Scaled for the reason ringGeometry's distanceToSegment scales: in bare
  // degrees a district's east-west spread reads wider than it is on the
  // ground, and the wrong dot wins.
  const lngScale = Math.cos((anchorLat * Math.PI) / 180)
  let best = 0
  let bestDistance = Infinity
  for (let i = 0; i < dots; i++) {
    const dx = ((positions[i * 2] ?? 0) - anchorLng) * lngScale
    const dy = (positions[i * 2 + 1] ?? 0) - anchorLat
    const distance = dx * dx + dy * dy
    if (distance < bestDistance) {
      bestDistance = distance
      best = i
    }
  }
  return [positions[best * 2] ?? 0, positions[best * 2 + 1] ?? 0]
}

// The box around a ring, for the two things this canvas frames: a saved list's
// outline and the shape someone has just drawn. One helper because a fit is a
// fit — the difference between them is the padding it is given, not the box.
const ringBounds = (
  ring: PolygonRing | ReadonlyArray<readonly number[]>,
): [[number, number], [number, number]] | null => {
  if (ring.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of ring) {
    const x = point[0] ?? 0
    const y = point[1] ?? 0
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return [
    [minX, minY],
    [maxX, maxY],
  ]
}

export default function VoterMapCanvas({
  pack,
  filterResult,
  turfs,
  routePins,
  selectedStopId,
  routeLoop,
  routeGeometry,
  focusTurf,
  initialZoom,
  startDrawToken,
  resumeDrawToken,
  loadDrawToken,
  loadDrawRing,
  clearDrawToken,
  undoDrawToken,
  drawColor,
  drawOverCap = false,
  frameDrawToken,
  frameDrawBottomPct,
  controlsHidden = false,
  controlsBottomPx = 16,
  onUndoDrawPoint,
  drawStopCount = 0,
  drawStopsOverCap = false,
  routeFrameBottomPx = null,
  location,
  liveLocationEnabled = false,
  onToggleLiveLocation,
  locationNotice = false,
  onPolygonChange,
  onDrawPointCount,
  onRoutePinClick,
  selectedTurfId = null,
  hoveredTurfId = null,
  onTurfClick,
  onTurfHover,
}: VoterMapCanvasProps) {
  // Shake on every change that lands the count over cap, in either
  // direction — 165→160 is still over the limit, and the point of the shake
  // is to keep saying so with every tap until the shape gets under it.
  const stopPillRef = useRef<HTMLSpanElement>(null)
  const prevStopsRef = useRef(drawStopCount)
  useEffect(() => {
    const previous = prevStopsRef.current
    prevStopsRef.current = drawStopCount
    if (!drawStopsOverCap || drawStopCount === previous) return
    const el = stopPillRef.current
    if (!el) return
    el.classList.remove('animate-shake')
    // Reflow: React seeing the same class on re-render will not restart the
    // CSS animation, so the class has to go away and come back with a
    // layout between the two writes.
    void el.offsetWidth
    el.classList.add('animate-shake')
  }, [drawStopCount, drawStopsOverCap])

  const containerRef = useRef<HTMLDivElement>(null)
  const hasTilesKey = NEXT_PUBLIC_GEOAPIFY_TILES_KEY.length > 0
  const [mapUnavailable, setMapUnavailable] = useState(false)
  const overlayRef = useRef<MapboxOverlay | null>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  // The basemap's first symbol layer, resolved from the style once it loads.
  // State rather than a ref because the layers below have to be rebuilt with
  // it — until it arrives they carry no `beforeId` and draw on top, which is
  // the pre-existing behaviour and so is a safe thing to be doing for the one
  // frame before the style is in.
  const [labelBeforeId, setLabelBeforeId] = useState<string | undefined>()
  // The mount effect's one read of the pack is the opening view, which — like
  // initialZoom beside it — is a mount-time fact and not a controlled camera.
  // Depending on the object instead tied the map's lifetime to the pack's
  // identity: a refetch after a walk destroyed the MapLibre instance through
  // map.remove() and re-framed the district, throwing away wherever the
  // canvasser had panned to. The overlay effect below still depends on `pack`,
  // which is what repaints the dots.
  const packRef = useRef(pack)
  packRef.current = pack
  // Click-to-add-vertex drawing (mapbox-gl-draw's finish gesture is
  // unreliable on maplibre): every click appends a point and the shape
  // closes itself from whatever points exist — there is no finish gesture.
  const drawActiveRef = useRef(false)
  // The same fact as `drawActiveRef`, kept a second time as state on purpose.
  // The ref is what the map's own event handlers read: they are registered once
  // at mount and close over their scope forever, so they need a box to look
  // inside rather than a value. The dot colours are the other kind of consumer
  // — the overlay effect has to RE-RUN when this flips, and a ref cannot ask it
  // to. Both are written in the same two effects below, so they cannot disagree.
  const [drawing, setDrawing] = useState(false)
  const [drawPoints, setDrawPoints] = useState<PolygonRing>([])
  const drawPointsRef = useRef<PolygonRing>([])
  // A stack of every user-made change to the boundary — both placed vertices
  // AND moved ones — in the order they happened. Undo pops the last entry:
  // an add is reversed by removing the vertex, a move by restoring the
  // vertex's previous position. Repeated undos walk back through the whole
  // history, including three drags of one vertex undone in reverse.
  //
  // Indexes on this stack refer to positions inside `drawPoints`. Because
  // adds/undos shift the ring, every op push/pop rewrites subsequent
  // entries' indexes so a move recorded before a later add still points at
  // the same physical vertex when it gets undone.
  const undoStackRef = useRef<
    Array<
      | { type: 'add'; index: number }
      | { type: 'move'; index: number; from: [number, number] }
    >
  >([])
  const dragIndexRef = useRef<number | null>(null)
  // The vertex's position at the moment the drag started, captured so a
  // completed drag can be pushed onto the undo stack with its "restore to"
  // coordinate. Null when no drag is in flight.
  const dragFromRef = useRef<[number, number] | null>(null)
  const justDraggedRef = useRef(false)
  const endDragRef = useRef<(() => void) | null>(null)
  const onPolygonChangeRef = useRef(onPolygonChange)
  onPolygonChangeRef.current = onPolygonChange
  const onDrawPointCountRef = useRef(onDrawPointCount)
  onDrawPointCountRef.current = onDrawPointCount
  // Read at the token bump, never depended on — see `loadDrawRing` on the
  // props above for why watching it would fight the candidate's own drag.
  const loadDrawRingRef = useRef(loadDrawRing)
  loadDrawRingRef.current = loadDrawRing
  const onRoutePinClickRef = useRef(onRoutePinClick)
  onRoutePinClickRef.current = onRoutePinClick
  // Read when a framing is asked for, never depended on: dragging the sheet
  // further open changes how much is covered, and re-aiming the camera in the
  // middle of that gesture would fight the hand doing it.
  const frameBottomPctRef = useRef(frameDrawBottomPct)
  frameBottomPctRef.current = frameDrawBottomPct
  const locationFix = location.fix
  const locationMessage = locationNotice ? liveLocationMessage(location) : null

  useEffect(() => {
    if (!containerRef.current || !hasTilesKey) return

    const map = createMap(
      {
        container: containerRef.current,
        style: `https://maps.geoapify.com/v1/styles/osm-liberty/style.json?apiKey=${NEXT_PUBLIC_GEOAPIFY_TILES_KEY}`,
        center: [-98, 39],
        zoom: 4,
        // Added by hand below so it can be placed; maplibre's default is the
        // bottom-RIGHT corner, which on this page is under the rail.
        attributionControl: false,
      },
      'voter-map-canvas',
    )
    if (!map) {
      setMapUnavailable(true)
      return
    }
    mapRef.current = map
    // The camera, written onto the container for end-to-end specs. A spec
    // that draws a boundary has to turn a longitude and latitude into a pixel,
    // and the map is the only thing that knows where it is looking; reading it
    // back from the DOM keeps the spec off maplibre's internals. Attributes
    // rather than state so a camera move costs no render.
    const host = containerRef.current
    const publishCamera = () => {
      // The middle of the container, not `getCenter()`: a camera padding
      // moves the one without moving the other, and a spec measuring pixels
      // from the container's box needs the point that box is centred on.
      const center = map.unproject([
        host.clientWidth / 2,
        host.clientHeight / 2,
      ])
      // Ready is the camera being framed, not the style having loaded: the
      // basemap's `load` waits on tiles, and a spec running where the tile CDN
      // is unreachable would never see it though the map takes clicks fine.
      host.dataset.mapReady = 'true'
      host.dataset.mapCenter = `${center.lng},${center.lat}`
      host.dataset.mapZoom = String(map.getZoom())
    }
    // No `NavigationControl`. The cluster is a three-button stack whose
    // third button is a location toggle maplibre's own has no equivalent of,
    // so it is rendered below in React and maplibre's would only be a
    // second, differently-styled pair of zoom buttons beside it.
    //
    // Attribution takes whichever bottom corner the cluster does not. It is
    // bottom-LEFT now because the cluster moved to the right — see the
    // cluster's own comment for why that corner came free.
    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      'bottom-left',
    )
    // A compact attribution opens expanded and collapses only on the first
    // drag, so until then it covers the corner of the map.
    map.on('load', () => {
      map
        .getContainer()
        .querySelector('.maplibregl-ctrl-attrib')
        ?.classList.remove('maplibregl-compact-show')
      publishCamera()
    })
    map.on('moveend', publishCamera)

    // osm-liberty ships transit overlays and 3D building extrusions we
    // don't want on a canvassing map. Transit hides entirely; buildings
    // keep their footprints but flatten (height 0) — canvassers want to see
    // building outlines when zoomed in, just not in 3D.
    map.on('style.load', () => {
      let firstSymbol: string | undefined
      for (const layer of map.getStyle().layers ?? []) {
        // Read off the loaded style rather than hard-coded: the id is the
        // basemap's, and a style change would silently put the dots back on
        // top of the labels if this named one.
        if (layer.type === 'symbol' && firstSymbol === undefined) {
          firstSymbol = layer.id
        }
        if (layer.type === 'fill-extrusion') {
          map.setPaintProperty(layer.id, 'fill-extrusion-height', 0)
          map.setPaintProperty(layer.id, 'fill-extrusion-base', 0)
          continue
        }
        if (/transit|railway|rail|ferry|aeroway/i.test(layer.id)) {
          map.setLayoutProperty(layer.id, 'visibility', 'none')
        }
      }
      // A style with no symbol layer at all leaves this undefined, and the
      // data plane goes back on top of everything — which is where it was.
      setLabelBeforeId(firstSymbol)
    })

    // Interleaved, so the dots render INTO the basemap's layer stack instead of
    // as one canvas over the whole of it. Overlaid, every deck layer sits above
    // every maplibre layer, which is what was burying the city and street names
    // under a whole-district pack. See `labelBeforeId` below for which layers
    // then go under the labels and which stay above them.
    const overlay = new MapboxOverlay({ layers: [], interleaved: true })
    map.addControl(overlay as unknown as maplibregl.IControl)
    overlayRef.current = overlay

    // Same picking idiom as pickVertex below. The radius is slop on top of the
    // pin's own drawn radius, because this is tapped with a thumb in the street.
    const pickRoutePin = (x: number, y: number): RoutePin | null => {
      const info = overlayRef.current?.pickObject({
        x,
        y,
        radius: PIN_TAP_RADIUS,
        layerIds: ['route-pins'],
      })
      return (info?.object as RoutePin | undefined) ?? null
    }

    map.on('click', (event) => {
      if (!drawActiveRef.current) {
        // Knock mode: the pin under the thumb is the door to log. Gated on the
        // same flag the vertex path is, so a pin tap can never become a vertex
        // and a drawing tap can never open a door. On the landing map the pin
        // layer has no data, so nothing is picked.
        const pin = pickRoutePin(event.point.x, event.point.y)
        if (pin) onRoutePinClickRef.current?.(pin)
        return
      }
      // A vertex drag that ends within click tolerance still fires a click —
      // don't turn it into a new point.
      if (justDraggedRef.current) {
        justDraggedRef.current = false
        return
      }
      const point: [number, number] = [event.lngLat.lng, event.lngLat.lat]
      // A double-click lands as two clicks at the same spot — one vertex.
      // Checked against every vertex rather than the last one: the second click
      // now lands ON the vertex the first placed and splices beside it, so
      // "twice in the same spot" stopped meaning "twice at the end of the ring".
      if (
        drawPointsRef.current.some(
          (vertex) => vertex[0] === point[0] && vertex[1] === point[1],
        )
      ) {
        return
      }
      const index = ringInsertIndex(drawPointsRef.current, point)
      const next = [...drawPointsRef.current]
      next.splice(index, 0, point)
      // Shift every stored index at or past the insertion point (both add
      // and move entries), then push this add — the physical vertices a
      // move entry points at have to survive later insertions in front of
      // them.
      undoStackRef.current = [
        ...undoStackRef.current.map((entry) =>
          entry.index >= index ? { ...entry, index: entry.index + 1 } : entry,
        ),
        { type: 'add', index },
      ]
      drawPointsRef.current = next
      setDrawPoints(next)
      onDrawPointCountRef.current?.(next.length)
      onPolygonChangeRef.current(next.length >= 3 ? next : null)
    })

    // Vertex dragging: grab a boundary point and move it. The shape updates
    // live; the page's counts settle on release (a 180k-dot ray-cast per
    // mousemove is wasted work mid-drag).
    const pickVertex = (x: number, y: number): number | null => {
      const info = overlayRef.current?.pickObject({
        x,
        y,
        radius: 8,
        layerIds: ['draw-vertices'],
      })
      return info && info.index >= 0 ? info.index : null
    }
    const beginDrag = (point: { x: number; y: number }): boolean => {
      if (!drawActiveRef.current) return false
      const index = pickVertex(point.x, point.y)
      if (index === null) return false
      dragIndexRef.current = index
      // Snapshot where the vertex started, so a completed drag can be
      // pushed onto the undo stack with a coordinate to restore to.
      const original = drawPointsRef.current[index]
      dragFromRef.current = original ? [original[0], original[1]] : null
      map.dragPan.disable()
      // Closed-hand cursor while the vertex is under the pointer being
      // moved. The mousemove branch below flips to 'move' when merely
      // hovering a vertex; this overrides it as soon as a drag starts,
      // and endDrag clears it back to the default.
      map.getCanvas().style.cursor = 'grabbing'
      return true
    }
    const moveDrag = (lngLat: { lng: number; lat: number }) => {
      if (dragIndexRef.current === null) return false
      const next = [...drawPointsRef.current]
      next[dragIndexRef.current] = [lngLat.lng, lngLat.lat]
      drawPointsRef.current = next
      setDrawPoints(next)
      // Reassert the closed-hand cursor every frame — maplibre's own
      // handlers reset it back to 'grab' on mousemove even with dragPan
      // disabled, so a single set in beginDrag doesn't survive.
      map.getCanvas().style.cursor = 'grabbing'
      return true
    }
    const endDrag = () => {
      if (dragIndexRef.current === null) return
      const index = dragIndexRef.current
      const from = dragFromRef.current
      dragIndexRef.current = null
      dragFromRef.current = null
      map.dragPan.enable()
      map.getCanvas().style.cursor = ''
      const points = drawPointsRef.current
      const landed = points[index]
      // A drag that ends at the same coordinate is either a tap that
      // grabbed a vertex without moving it, or a round-trip that cancels
      // itself out — either way there is nothing to undo, so no entry.
      if (from && landed && (from[0] !== landed[0] || from[1] !== landed[1])) {
        undoStackRef.current.push({ type: 'move', index, from })
      }
      onPolygonChangeRef.current(points.length >= 3 ? points : null)
    }
    endDragRef.current = endDrag

    map.on('mousedown', (event) => {
      // Any new gesture voids a leftover justDraggedRef. The flag is set
      // by endDrag to eat the browser-synthesized click that follows a
      // short mouse drag; a real drag (motion > browser click tolerance)
      // fires no such click, and the flag would then survive to eat the
      // user's next intentional click — the "sometimes needs two taps"
      // bug. Clearing here bounds the flag's life to its actual window.
      justDraggedRef.current = false
      if (beginDrag(event.point)) event.preventDefault()
    })
    map.on('mousemove', (event) => {
      if (!drawActiveRef.current) return
      if (moveDrag(event.lngLat)) return
      map.getCanvas().style.cursor =
        pickVertex(event.point.x, event.point.y) !== null ? 'move' : ''
    })
    // The synthetic click that follows a mouse drag on canvas would land as
    // a phantom vertex — this is the one path that needs `justDraggedRef`
    // to eat the next click. Touch drags, mouseleave, and window-fallback
    // mouseups produce no such click, so their endDrag calls skip it.
    map.on('mouseup', () => {
      const wasDragging = dragIndexRef.current !== null
      endDrag()
      if (wasDragging) justDraggedRef.current = true
    })
    // Releasing outside the canvas (or the window) never fires the map's
    // mouseup — without this, dragPan stays disabled for the session.
    const canvas = map.getCanvas()
    canvas.addEventListener('mouseleave', endDrag)
    const onWindowMouseUp = () => {
      // Only cleans up drag state for a release that landed outside the
      // canvas — dragPan would otherwise stay disabled for the session.
      // Never touches justDraggedRef: the flag is set exclusively by the
      // map's own mouseup handler above (the only path where a synthetic
      // click will follow), so a window-fallback release never has one to
      // clear.
      endDrag()
    }
    window.addEventListener('mouseup', onWindowMouseUp)
    // MapLibre does not synthesize mouse events from touch drags — mirror
    // the drag handlers so vertices are repositionable on phones.
    map.on('touchstart', (event) => {
      if (event.points.length !== 1) return
      // Same bound as the mousedown clear above — a touch tap after a
      // touch drag would otherwise be eaten by a stale flag. Kept behind
      // the single-touch guard so a two-finger pinch that lands in the
      // ~300ms window between touchend and the browser-synthesized click
      // does not prematurely clear the flag the phantom click needs to
      // reach.
      justDraggedRef.current = false
      if (beginDrag(event.point)) event.preventDefault()
    })
    map.on('touchmove', (event) => {
      // dragPan is disabled mid-drag, so maplibre's TouchPanHandler is no
      // longer suppressing the native scroll. MapTouchEvent.preventDefault
      // only sets maplibre's internal flag; the page keeps scrolling unless
      // the underlying touchmove (registered non-passive) is prevented.
      if (moveDrag(event.lngLat)) event.originalEvent.preventDefault()
    })
    // Same rule as `mouseup` above — a completed touch drag (or a tap that
    // began as a drag) is followed by a synthetic click, and left un-eaten
    // it lands near enough to the just-grabbed vertex to defeat the
    // exact-coordinate duplicate-point guard and place a second point next
    // to the one under the thumb. `touchstart` clears the flag on the next
    // gesture, so setting it here still bounds its life to the one click
    // it exists to catch.
    map.on('touchend', () => {
      const wasDragging = dragIndexRef.current !== null
      endDrag()
      if (wasDragging) justDraggedRef.current = true
    })
    map.on('touchcancel', endDrag)

    // Read at mount only: this names the opening view, not a controlled
    // zoom — reacting to it later would fight the canvasser's own panning.
    // A null pack (the volunteer walk) leaves both branches with nothing to
    // frame; the map opens at its bare default and the route-fit effect below
    // reframes it onto the pins the moment the served route lands.
    if (initialZoom === undefined) {
      const bounds = packRef.current && packBounds(packRef.current.positions)
      if (bounds) map.fitBounds(bounds, { padding: 48, animate: false })
    } else {
      const center =
        packRef.current && packOpeningCenter(packRef.current.positions)
      if (center) map.jumpTo({ center, zoom: initialZoom })
    }

    return () => {
      canvas.removeEventListener('mouseleave', endDrag)
      window.removeEventListener('mouseup', onWindowMouseUp)
      endDragRef.current = null
      overlayRef.current = null
      mapRef.current = null
      delete host.dataset.mapReady
      map.remove()
    }
    // The map lives as long as its container — everything dynamic, the pack
    // included, flows through the overlay effect below.
  }, [hasTilesKey])

  useEffect(() => {
    const overlay = overlayRef.current
    if (!overlay) return
    const dotCount = pack?.manifest.counts.dots ?? 0
    // Only the hue crosses the seam. The strengths stay this canvas's, so the
    // ring being cut can't come out bolder or fainter than the saved ones it
    // is being compared against. When over cap the hue swaps to destructive
    // red — the map says the same thing the pill above it is saying.
    const rawColor = drawOverCap ? DESTRUCTIVE_HEX : drawColor
    const drawLine = hexToRgba(rawColor, DRAW_LINE_ALPHA)
    const drawFill = hexToRgba(rawColor, DRAW_FILL_ALPHA)
    // `beforeId` is @deck.gl/mapbox's `LayerOverlayProps`, which the package
    // neither exports from its entry point nor merges into deck's own
    // `LayerProps` — so it is spread in rather than written as a key, and
    // named here rather than deep-imported out of the package's dist.
    const underLabels: { beforeId?: string } = { beforeId: labelBeforeId }
    overlay.setProps({
      layers: [
        // The two layers below the labels, and they are contiguous on purpose:
        // deck.gl buckets consecutive layers sharing a `beforeId` into one
        // maplibre custom layer, so keeping them adjacent is what preserves
        // "turf fill under dots" inside the basemap stack.
        //
        // A saved list's fill is 40/255 wash and its outline is district
        // context, both of which are the same kind of thing as the dots: the
        // ambient plane a canvasser reads a street name ACROSS. Everything
        // after these two — the ring being drawn, the route, the pins, their
        // numerals and the live-location dot — deliberately keeps no
        // `beforeId` and stays above the labels, because each is either being
        // manipulated right now or is the thing the canvasser is navigating
        // by, and a place name is never worth covering one of those.
        new PolygonLayer<DoorKnockingTurf>({
          id: 'saved-turfs',
          ...underLabels,
          data: turfs,
          getPolygon: (turf) => turf.geoPoly.coordinates[0] ?? [],
          // An archived list draws at a fraction of its own strength rather
          // than in a colour of its own: the ring's colour is the rail card's
          // accent bar, so recolouring it would break the one thing that ties
          // an outline to a row. This is the same treatment the archived card
          // gets in the rail (`dimmed`), on the other half of the screen.
          //
          // During a walk (routePins non-empty), the ring gets the same
          // strength-only pullback so the numbered pins carry the visual
          // weight and the boundary reads as ambient context. Composes with
          // the archived treatment above — a walk on an archived list gets
          // both multiplications and reads as nearly invisible, which is
          // the right answer for that rare state.
          //
          // The campaign drawer's own overrides sit on top of both: a
          // selection bumps the picked turf's fill and every sibling gets
          // pulled to `SIBLING_ALPHA_MULT` so the choice reads as a foreground
          // against a receded backdrop. Hover is a thinner ring on the
          // pre-selection turf and never touches the fill, because a hover on
          // a sibling should not out-shout the selected fill next to it.
          getFillColor: (turf) => {
            const base = walkActiveAlpha(
              archivedAlpha(turf, 40),
              routePins.length > 0,
            )
            const alpha = turfInteractiveAlpha(
              turf.id,
              base,
              selectedTurfId,
              SELECTED_FILL_ALPHA,
            )
            return hexToRgba(turf.color, alpha)
          },
          getLineColor: (turf) => {
            const base = walkActiveAlpha(
              archivedAlpha(turf, 220),
              routePins.length > 0,
            )
            const alpha = turfInteractiveAlpha(
              turf.id,
              base,
              selectedTurfId,
              SELECTED_LINE_ALPHA,
            )
            return hexToRgba(turf.color, alpha)
          },
          getLineWidth: (turf) =>
            turfLineWidth(turf.id, selectedTurfId, hoveredTurfId),
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 2,
          pickable: Boolean(onTurfClick || onTurfHover),
          onClick: onTurfClick
            ? (info) => {
                if (info.object) onTurfClick(info.object as DoorKnockingTurf)
              }
            : undefined,
          onHover: onTurfHover
            ? (info) =>
                onTurfHover((info.object as DoorKnockingTurf | null) ?? null)
            : undefined,
          updateTriggers: {
            getFillColor: [routePins.length > 0, selectedTurfId],
            getLineColor: [routePins.length > 0, selectedTurfId],
            getLineWidth: [selectedTurfId, hoveredTurfId],
          },
        }),
        // Null on the volunteer walk (ENG-11055), which never reads the pack —
        // omitted rather than drawn empty, so there is no district plane
        // underneath a route that has no pack to be scoped against.
        pack && filterResult
          ? new ScatterplotLayer({
              id: 'voter-dots',
              ...underLabels,
              data: {
                length: dotCount,
                attributes: {
                  getPosition: { value: pack.positions, size: 2 },
                  getFillColor: {
                    value: buildColors(filterResult, dotCount, drawing),
                    size: 4,
                  },
                },
              },
              radiusMinPixels: 1.5,
              radiusMaxPixels: 6,
              getRadius: 5,
              pickable: false,
            })
          : null,
        // Two points are not a polygon yet, so the shape in progress is a bare
        // segment and the PolygonLayer below has nothing to draw. The design
        // still draws the edge, dashed — an unclosed boundary that shows
        // nothing between its first two corners reads as a tap that missed.
        // From the third point the solid polygon takes over, which is the same
        // switch the design makes.
        new PathLayer<PolygonRing, PathStyleExtensionProps<PolygonRing>>({
          id: 'draw-draft-edge',
          data: drawPoints.length === 2 ? [drawPoints] : [],
          getPath: (ring) => ring,
          getColor: drawLine,
          widthUnits: 'pixels',
          getWidth: 2.5,
          widthMinPixels: 2.5,
          getDashArray: DRAW_DASH,
          dashJustified: true,
          extensions: [DASH_EXTENSION],
          pickable: false,
        }),
        new PolygonLayer<PolygonRing>({
          id: 'draw-preview',
          data: drawPoints.length >= 3 ? [drawPoints] : [],
          getPolygon: (ring) => ring,
          getFillColor: drawFill,
          getLineColor: drawLine,
          lineWidthMinPixels: 2.5,
          pickable: false,
        }),
        new ScatterplotLayer<[number, number]>({
          id: 'draw-vertices',
          data: drawPoints,
          getPosition: (point) => point,
          // A ring of the boundary's colour around a hollow centre, which is
          // the design's handle. The filled disc this replaced read as a
          // placed dot rather than a grab point, and at the density a street
          // is drawn at it was indistinguishable from the voter pins under it.
          // The hue is still the ring's, so a handle can't belong to a
          // different shape than the line it corners.
          getFillColor: [255, 255, 255, 255],
          getLineColor: drawLine,
          stroked: true,
          filled: true,
          lineWidthMinPixels: 2.5,
          radiusMinPixels: 5,
          radiusMaxPixels: 8,
          getRadius: 6,
          pickable: true,
        }),
        new PathLayer<[number, number][]>({
          id: 'route-path',
          // Straight seq-order legs: the road-following polylines are
          // deliberately not stored (Geoapify caching terms) — this is the
          // designed fallback geometry.
          data: (() => {
            // Prefer the frozen road-following geometry; straight seq-order
            // legs only when a route shipped without one.
            if (routeGeometry) {
              return routeGeometry.type === 'MultiLineString'
                ? routeGeometry.coordinates
                : [routeGeometry.coordinates]
            }
            if (routePins.length < 2) return []
            const ordered = [...routePins].sort((a, b) => a.seq - b.seq)
            const path = ordered.map(
              (pin) => [pin.lng, pin.lat] as [number, number],
            )
            if (routeLoop && path[0]) path.push(path[0])
            return [path]
          })(),
          getPath: (path) => path,
          getColor: [19, 81, 216, 200],
          widthMinPixels: 3,
          capRounded: true,
          jointRounded: true,
          pickable: false,
        }),
        // The stop the walk is on, as a halo the pin then sits inside. Drawn
        // before `route-pins` so only the part that clears the pin is visible,
        // and after `route-path` so the leg running through the stop cannot
        // cover it — a ring the same blue as the path would otherwise read as
        // a kink in the route.
        //
        // A layer of its own rather than another accessor on the pin: the pin's
        // fill is the stop's status and its stroke is whether anyone there is
        // knockable, so both of the pin's own channels are already saying
        // something, and taking either back for selection would cost a fact the
        // canvasser is standing in front of the house to read. It is the same
        // decision the list row makes one surface over, where selection is a
        // ring around the numbered circle rather than a change to its fill.
        new ScatterplotLayer<RoutePin>({
          id: 'route-pin-selection',
          data: routePins.filter((pin) => pin.stopId === selectedStopId),
          getPosition: (pin) => [pin.lng, pin.lat],
          filled: false,
          stroked: true,
          getLineColor: SELECTION_BLUE,
          getLineWidth: SELECTION_RING_WIDTH,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: SELECTION_RING_WIDTH,
          radiusMinPixels: 11 + SELECTION_RING_PADDING,
          radiusMaxPixels: 14 + SELECTION_RING_PADDING,
          getRadius: 12 + SELECTION_RING_PADDING,
          // Not pickable: a tap here has to reach the pin underneath, which is
          // the thing that opens the door. The halo is a mark, not a control.
          pickable: false,
        }),
        new ScatterplotLayer<RoutePin>({
          id: 'route-pins',
          data: routePins,
          getPosition: (pin) => [pin.lng, pin.lat],
          // A stop with nobody left to knock draws hollow: the fill drops to
          // near-transparent and its own status color moves to the ring. An
          // eighth fill color would read as another outcome and would owe the
          // legend an entry, but "not a target" is a different question from
          // "which status" — an outline answers it without joining the seven
          // colors a canvasser is still learning.
          getFillColor: (pin) =>
            pin.knockable
              ? [...STATUS_RGB[pin.status], 235]
              : [255, 255, 255, 220],
          getLineColor: (pin) =>
            pin.knockable
              ? [255, 255, 255, 255]
              : [...STATUS_RGB[pin.status], 235],
          // Thicker ring on a hollow pin, so at street zoom the outline is the
          // thing that reads rather than a hairline around a white dot.
          getLineWidth: (pin) => (pin.knockable ? 2 : 3),
          lineWidthUnits: 'pixels',
          updateTriggers: {
            getFillColor: routePins,
            getLineColor: routePins,
            getLineWidth: routePins,
          },
          lineWidthMinPixels: 2,
          stroked: true,
          radiusMinPixels: 11,
          radiusMaxPixels: 14,
          getRadius: 12,
          // The map's click handler picks this layer to turn a tap into a door.
          pickable: true,
        }),
        new TextLayer<RoutePin>({
          id: 'route-pin-numbers',
          data: routePins,
          getPosition: (pin) => [pin.lng, pin.lat],
          getText: (pin) => String(pin.seq),
          // The numeral sits on the fill, so it has to invert with it — white
          // on a hollow pin is a number nobody can read.
          getColor: (pin) =>
            pin.knockable
              ? [255, 255, 255, 255]
              : [...STATUS_RGB[pin.status], 255],
          updateTriggers: { getColor: routePins },
          getSize: 12,
          fontWeight: 700,
          pickable: false,
        }),
        // The canvasser's own position, drawn last so it stays readable on
        // top of the route it is being compared against.
        new ScatterplotLayer<LiveLocationFix>({
          id: 'live-location-accuracy',
          data: locationFix ? [locationFix] : [],
          getPosition: (fix) => [fix.lng, fix.lat],
          // Real metres, so the halo means something on the street. Capped
          // in pixels because a fallback wifi/IP fix can be kilometres wide
          // and would otherwise wash out the whole viewport.
          radiusUnits: 'meters',
          getRadius: (fix) => fix.accuracyMeters,
          radiusMaxPixels: 140,
          getFillColor: LOCATION_HALO,
          stroked: false,
          pickable: false,
          updateTriggers: { getPosition: locationFix, getRadius: locationFix },
        }),
        new ScatterplotLayer<LiveLocationFix>({
          id: 'live-location-dot',
          data: locationFix ? [locationFix] : [],
          getPosition: (fix) => [fix.lng, fix.lat],
          getFillColor: location.approximate
            ? LOCATION_BLUE_APPROX
            : LOCATION_BLUE,
          getLineColor: [255, 255, 255, 255],
          stroked: true,
          lineWidthMinPixels: 2.5,
          radiusMinPixels: 7,
          radiusMaxPixels: 9,
          getRadius: 8,
          pickable: false,
          updateTriggers: {
            getPosition: locationFix,
            getFillColor: location.approximate,
          },
        }),
      ],
    })
  }, [
    pack,
    filterResult,
    turfs,
    routePins,
    selectedStopId,
    routeLoop,
    routeGeometry,
    drawPoints,
    drawColor,
    drawOverCap,
    locationFix,
    location.approximate,
    labelBeforeId,
    drawing,
    selectedTurfId,
    hoveredTurfId,
    onTurfClick,
    onTurfHover,
  ])

  // One recenter per time the canvasser turns location on: they asked where
  // they are, so show them — but only on that first fix, so the camera is
  // never yanked away from the route mid-walk as fixes keep arriving.
  //
  // "Turned on" is read off the status rather than off the switch, because the
  // switch now lives on another surface: `off` is exactly the state the hook
  // returns to when it is flipped back, so the arming and the disarming are the
  // same one line they were when this component held the boolean.
  const recenteredRef = useRef(false)
  const locationOff = location.status === 'off'
  useEffect(() => {
    if (locationOff) {
      recenteredRef.current = false
      return
    }
    if (!locationFix || recenteredRef.current || !mapRef.current) return
    recenteredRef.current = true
    mapRef.current.easeTo({
      center: [locationFix.lng, locationFix.lat],
      duration: 600,
    })
  }, [locationOff, locationFix])

  useEffect(() => {
    if (!focusTurf || !mapRef.current) return
    const bounds = ringBounds(focusTurf.geoPoly.coordinates[0] ?? [])
    if (bounds) mapRef.current.fitBounds(bounds, { padding: 64 })
  }, [focusTurf])

  // Persist a bottom padding on the map itself so every camera op — the
  // route fit below, but also panTo, easeTo, and the live-location
  // recenter — respects the sheet's covered area. maplibre's setPadding is
  // more reliable than passing padding via fitBounds options: the latter
  // is per-call and sometimes silently ignores object-form padding
  // depending on version; setPadding is a persistent camera property that
  // any subsequent fit re-centers against.
  useEffect(() => {
    const map = mapRef.current
    // Guarded: test mocks don't stub `setPadding`, and older maplibre
    // versions may lack it. Skip cleanly when unavailable.
    if (!map || typeof map.setPadding !== 'function') return
    map.setPadding({
      top: 0,
      bottom: routeFrameBottomPx
        ? routeFrameBottomPx + ROUTE_FIT_SHEET_CLEARANCE_PX
        : 0,
      left: 0,
      right: 0,
    })
  }, [routeFrameBottomPx])

  // Fit the camera around the route. Refits whenever the pin set actually
  // changes AND whenever the walk sheet snaps (routeFrameBottomPx changes),
  // so the pins stay visible in the band above the sheet as it opens —
  // Google Maps pattern. Signature includes the padding source so a re-snap
  // with the same route still refits; otherwise the ref short-circuits.
  //
  // The band the fit lands in is the canvas less the sheet (which setPadding
  // above holds as persistent camera padding) and the margins below, and
  // maplibre divides by it. A band of exactly zero pixels is therefore a
  // division by zero: the fit throws "Invalid LngLat object: (NaN, NaN)" and
  // the route is never framed, because its signature was recorded first
  // (ENG-11804). A sheet tall enough to take all but the margins is enough to
  // get there, so the margins shrink to keep a floor, and the fit is skipped
  // outright when even that leaves nothing to land in.
  const fittedRouteRef = useRef<string | null>(null)
  const routeFitGuardRef = useRef(false)
  useEffect(() => {
    if (routePins.length === 0) {
      fittedRouteRef.current = null
      return
    }
    const map = mapRef.current
    const first = routePins[0]
    const last = routePins[routePins.length - 1]
    const signature = `${routePins.length}:${first?.lat},${first?.lng}:${last?.lat},${last?.lng}:${routeFrameBottomPx ?? 'none'}`
    if (fittedRouteRef.current === signature || !map) return

    const canvasHeight = map.getCanvas().clientHeight
    const sheetHeight = routeFrameBottomPx ?? 0
    const uncovered = canvasHeight - sheetHeight - ROUTE_FIT_SHEET_CLEARANCE_PX
    const margin = Math.min(
      ROUTE_FIT_MARGIN_PX,
      Math.max(0, (uncovered - ROUTE_FIT_MIN_BAND_PX) / 2),
    )
    const band = uncovered - margin * 2
    const fittedPins = routePins.filter(
      (pin) => Number.isFinite(pin.lat) && Number.isFinite(pin.lng),
    )
    const bounds = ringBounds(fittedPins.map((pin) => [pin.lng, pin.lat]))
    const squeezed = margin < ROUTE_FIT_MARGIN_PX
    const unfittable = !bounds || !Number.isFinite(band) || band <= 0

    // Once per session, on the first fit a device had to narrow or skip: the
    // two heights behind the band are the numbers no log carried, so the next
    // report of this alert finally has them.
    const report = () => {
      if (routeFitGuardRef.current) return
      routeFitGuardRef.current = true
      reportClientInterruption('door knocking route fit guard', {
        canvasHeight,
        sheetHeight,
        routeStops: routePins.length,
        nonFinitePins: routePins.length - fittedPins.length,
        band,
      })
    }

    if (squeezed || fittedPins.length !== routePins.length) report()
    if (unfittable) {
      report()
      return
    }

    map.fitBounds(bounds, {
      padding: {
        top: margin,
        bottom: margin,
        left: ROUTE_FIT_MARGIN_PX,
        right: ROUTE_FIT_MARGIN_PX,
      },
    })
    // Recorded last, so a fit this device could not take is left unframed for
    // the next pin or sheet change rather than remembered as done.
    fittedRouteRef.current = signature
  }, [routePins, routeFrameBottomPx])

  // Putting the map into drawing mode, without any opinion about the shape
  // already on it. Both tokens below do this much; only one of them also
  // empties the ring.
  const armDrawing = useCallback(() => {
    endDragRef.current?.()
    drawActiveRef.current = true
    setDrawing(true)
    // Adding vertices shouldn't fight the zoom gesture.
    mapRef.current?.doubleClickZoom.disable()
  }, [])

  useEffect(() => {
    if (startDrawToken === 0) return
    armDrawing()
    drawPointsRef.current = []
    undoStackRef.current = []
    setDrawPoints([])
    onDrawPointCountRef.current?.(0)
    onPolygonChangeRef.current(null)
  }, [startDrawToken, armDrawing])

  // Nothing to rehydrate: leaving the draw step never took the canvas out of
  // drawing mode, so the handlers and `drawPointsRef` are still live and the
  // vertices are still on screen. This re-arms the mode and deliberately
  // touches neither the points nor the undo stack.
  useEffect(() => {
    if (resumeDrawToken === 0) return
    armDrawing()
  }, [resumeDrawToken, armDrawing])

  // Putting a finished boundary back under the cursor: the multi-turf surface
  // hands back a turf the candidate cut earlier so its corners can be moved
  // again.
  //
  // The undo stack is emptied rather than carried, and that is the point
  // rather than a shortcut. Its entries are indexes into `drawPoints` from a
  // DIFFERENT shape's history, so replaying one would drop or move a vertex
  // of this ring at an index that meant something else — and undoing past the
  // load would silently unbuild a turf the candidate has already committed.
  // The loaded ring is the floor: undo can walk back to it and no further.
  useEffect(() => {
    if (loadDrawToken === 0) return
    armDrawing()
    const ring = loadDrawRingRef.current ?? []
    drawPointsRef.current = ring
    undoStackRef.current = []
    setDrawPoints(ring)
    onDrawPointCountRef.current?.(ring.length)
    onPolygonChangeRef.current(ring.length >= 3 ? ring : null)
  }, [loadDrawToken, armDrawing])

  useEffect(() => {
    if (undoDrawToken === 0) return
    // Settle any in-flight drag first, or it would keep writing to an index
    // this undo is about to remove — and would leak a move entry recorded
    // against the vertex we're about to drop.
    endDragRef.current?.()
    const stack = [...undoStackRef.current]
    const op = stack.pop()
    if (!op) return
    undoStackRef.current = stack
    if (op.type === 'add') {
      // Every stored index past the removed vertex shifts down by one, so
      // moves recorded before this add still point at the same physical
      // vertex on the next undo.
      undoStackRef.current = stack.map((entry) =>
        entry.index > op.index ? { ...entry, index: entry.index - 1 } : entry,
      )
      const next = drawPointsRef.current.filter(
        (_, index) => index !== op.index,
      )
      drawPointsRef.current = next
      setDrawPoints(next)
      onDrawPointCountRef.current?.(next.length)
      // Same gate the click handler uses: undoing from 3 points to 2 drops
      // the polygon (and with it the counts) rather than leaving stale
      // ones up.
      onPolygonChangeRef.current(next.length >= 3 ? next : null)
      return
    }
    // Move: restore the vertex to where it was before this drag. The point
    // count doesn't change, but the geometry does — emit so the page's
    // stats recompute.
    const next = drawPointsRef.current.map((point, index) =>
      index === op.index ? op.from : point,
    )
    drawPointsRef.current = next
    setDrawPoints(next)
    onPolygonChangeRef.current(next.length >= 3 ? next : null)
  }, [undoDrawToken])

  // Put the shape back in view for a step that has just covered part of the
  // map. The map fills its container, so uncovering a strip of it reveals
  // whatever streets happen to be up there while the ring stays centred behind
  // the chrome — the covered band has to reach the camera, and maplibre already
  // takes one as padding. An offset centre would mean redoing the zoom
  // arithmetic `fitBounds` does anyway, and getting it wrong on any ring wider
  // than it is tall.
  useEffect(() => {
    if (frameDrawToken === 0) return
    const map = mapRef.current
    const bounds = ringBounds(drawPointsRef.current)
    if (!map || !bounds) return
    const height = map.getCanvas().clientHeight
    const covered = Math.round(
      (height *
        Math.max(
          0,
          Math.min(MAX_FRAME_COVERAGE_PCT, frameBottomPctRef.current),
        )) /
        100,
    )
    map.fitBounds(bounds, {
      padding: {
        top: FRAME_MARGIN,
        // Never more than the canvas can spare: a container that has not been
        // measured yet (or a percentage against a short one) would otherwise
        // ask for padding taller than the map and get no fit at all.
        bottom: Math.min(
          FRAME_MARGIN + covered,
          Math.max(FRAME_MARGIN, height - FRAME_MARGIN * 3),
        ),
        left: FRAME_MARGIN,
        right: FRAME_MARGIN,
      },
    })
  }, [frameDrawToken])

  useEffect(() => {
    if (clearDrawToken === 0) return
    // Finish any in-flight vertex drag first — nulling the index without
    // ending the drag would leave dragPan disabled for the session.
    endDragRef.current?.()
    drawActiveRef.current = false
    setDrawing(false)
    drawPointsRef.current = []
    undoStackRef.current = []
    setDrawPoints([])
    onDrawPointCountRef.current?.(0)
    onPolygonChangeRef.current(null)
    mapRef.current?.doubleClickZoom.enable()
  }, [clearDrawToken])

  // A missing key would otherwise render a silent blank map (401s from the
  // tile CDN) — fail loudly for developers instead.
  if (!hasTilesKey) {
    return (
      <div className="flex h-full w-full items-center justify-center p-8 text-center text-sm text-muted-foreground">
        Set NEXT_PUBLIC_GEOAPIFY_TILES_KEY (a domain-restricted Geoapify tiles
        key) to render the map.
      </div>
    )
  }

  // Without a map there is nothing to zoom, pan or centre on, so the control
  // cluster goes with it rather than sitting over a message it cannot act on.
  if (mapUnavailable) {
    return (
      <div className="flex h-full w-full items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {MAP_UNAVAILABLE_MESSAGE}
      </div>
    )
  }

  return (
    <div className="relative h-full w-full">
      <div
        ref={containerRef}
        data-testid="voter-map"
        className="h-full w-full"
      />
      {/* The cluster: bottom right, vertical, 8px apart, each an outline
          icon button on a card background so it reads against both the pale
          street fill and the dark park fill it can sit over. Rendered here
          rather than by each surface because it drives the map and the map
          is this component's.
          
          It sat bottom-LEFT for a while, and the reason is worth knowing
          before moving it back: the create flow's landing surface used to be
          an inset card (`lg:right-4 lg:w-96`) floating OVER the map's right
          edge, which left all three of these buttons drawn, looking
          pressable and unclickable at 1440px. What makes the right corner
          safe again is that the panel beside the map now RESERVES its width
          instead of floating over it, so the map's own right edge is inside
          the map at every width — and below `lg` the panel is a bottom sheet
          the cluster already clears by measurement. If anything is ever put
          back over the map's right half, this moves again. */}
      {!controlsHidden && (
        <div
          className="absolute right-8 z-20 flex flex-col items-end gap-2 transition-[bottom] duration-200 ease-out"
          style={{ bottom: controlsBottomPx }}
        >
          <IconButton
            type="button"
            variant="outline"
            aria-label="Zoom in"
            className="bg-card hover:bg-card"
            onClick={() => mapRef.current?.zoomIn()}
          >
            <PlusIcon className="size-[18px]" />
          </IconButton>
          <IconButton
            type="button"
            variant="outline"
            aria-label="Zoom out"
            className="bg-card hover:bg-card"
            onClick={() => mapRef.current?.zoomOut()}
          >
            <MinusIcon className="size-[18px]" />
          </IconButton>
          {/* Only where something can act on it. Turning the watch on is what
              asks the browser for permission, so a surface with no handler
              would offer a button that could only produce a prompt and then
              nothing to show for it. */}
          {onToggleLiveLocation && (
            <IconButton
              type="button"
              variant="outline"
              aria-label={
                liveLocationEnabled ? 'Hide my location' : 'Show my location'
              }
              aria-pressed={liveLocationEnabled}
              className="bg-card hover:bg-card"
              onClick={() => onToggleLiveLocation(!liveLocationEnabled)}
            >
              {liveLocationEnabled ? (
                <LocateFixedIcon className="size-[18px]" />
              ) : (
                <LocateOffIcon className="size-[18px]" />
              )}
            </IconButton>
          )}
          {/* Below the locate button, last in the stack. Undo is a
              direct-manipulation gesture and belongs on the map, but every
              free-floating position was worse: following the last point put
              a 44px target over the 12px vertex handle you grab to drag,
              bottom-centre ate the taps meant for the shape, and top-left
              was out of reach of the thumb doing the drawing. The cluster
              is the one place on this map that is already understood to
              hold controls, already clears the sheet by measurement, and
              already sits under the hand. */}
          {onUndoDrawPoint && (
            <div className="flex items-center gap-2">
              {/* Left of Undo and inside the same row, so the count and the
                  control that changes it are one object: the cluster moves
                  with the sheet, and a pill anchored anywhere else would
                  drift away from its own button. */}
              <Tooltip open={drawStopsOverCap ? true : undefined}>
                <TooltipTrigger asChild>
                  <span
                    ref={stopPillRef}
                    onAnimationEnd={(e) =>
                      e.currentTarget.classList.remove('animate-shake')
                    }
                    className={`inline-flex h-10 shrink-0 items-center rounded-full border px-3.5 text-sm font-semibold ${
                      drawStopsOverCap
                        ? 'border-destructive bg-brand-red-100 text-destructive-dark'
                        : 'border-border bg-card text-foreground'
                    }`}
                  >
                    {drawStopCount.toLocaleString()} selected
                  </span>
                </TooltipTrigger>
                <TooltipContent side="left">
                  Limit is 150 per list
                </TooltipContent>
              </Tooltip>
              {/* Labelled, not an icon button. The other three controls in
                  this stack are universal map glyphs; an undo arrow beside
                  them reads as a third map control rather than as the way
                  back from the tap just made. */}
              <Button
                type="button"
                variant="outline"
                className="bg-card hover:bg-card"
                onClick={onUndoDrawPoint}
              >
                <Undo2Icon className="size-[18px]" />
                Undo
              </Button>
            </div>
          )}
        </div>
      )}
      {/* The switch is an icon, and the two ways it can fail look exactly like
          the two ways it can succeed: a refused permission and a fix that never
          arrives both leave a pressed button and an empty map. The walk says so
          on its sheet, so this is for the surfaces that have no sheet — without
          it the drawing step answers a tap by asking the browser for permission
          and then showing nothing, with no way to tell "still looking" from
          "macOS is not going to give this to you". Live, because the states it
          reports arrive seconds after the tap. */}
      {locationNotice && locationMessage && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute left-4 right-4 z-20 mx-auto max-w-xs rounded-md bg-card/95 px-3 py-2 text-center text-sm shadow-md transition-[bottom] duration-200 ease-out"
          style={{ bottom: controlsBottomPx + LOCATION_NOTICE_GAP_PX }}
        >
          {locationMessage}
        </div>
      )}
    </div>
  )
}
