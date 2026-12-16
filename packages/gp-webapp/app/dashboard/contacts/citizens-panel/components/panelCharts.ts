import {
  allocateSeats,
  CIVIC_PANEL_MILESTONES,
  civicPanelMilestoneAt,
  civicPanelShortGroups,
  PANEL_MIN_MEMBERS_FOR_BALANCE,
  type CivicPanelMilestone,
  type CivicPanelShortGroup,
  type CivicPanelJoinedBy,
  type CivicPanelCompositionPlace,
} from '@goodparty_org/contracts'

// The district as a 100-seat half circle, and the panel's groups as petals:
// pure geometry and allocation, drawn by CivicPanelHero and
// CivicPanelBloom.

export const SEAT_COUNT = 100
const SEAT_ROWS = 6
export const SEAT_R_OUT = 200
const SEAT_R_IN = SEAT_R_OUT * 0.5
export const SEAT_SIZE = 14
// A place is behind when it has filled less than half as much of its share
// as the panel has of the whole.
export const BEHIND_AT = 0.5
export const LIST_SIZE = 5
// Past this many places there is no room to name them around the arc, so
// the ones with the most empty seats are listed under it instead.
export const LABEL_ALL_UP_TO = 12
// Near its goal the chart turns from who is behind to where seats are empty.
export const NEAR_FULL_AT = 0.8

// The seat split the civic panel page and the Chief of Staff share
// (contracts' CivicPanelShortGroups).
export const allocate = allocateSeats

// Server and client can differ in a coordinate's last float digit, which
// React reports as a hydration mismatch, so every drawn coordinate is
// rounded to hundredths.
export const roundCoord = (value: number): number =>
  Math.round(value * 100) / 100

// A point `r` out from (cx, cy) at angle `a`, y pointing down.
export const polar = (
  cx: number,
  cy: number,
  r: number,
  a: number,
): { x: number; y: number } => ({
  x: roundCoord(cx + r * Math.cos(a)),
  y: roundCoord(cy + r * Math.sin(a)),
})

export interface Spot {
  x: number
  y: number
  angle: number
}

// Seat centers on SEAT_ROWS arcs, outer rows holding more, ordered left to
// right so consecutive seats sit together.
export const seatSpots = (cx: number, cy: number): Spot[] => {
  const radii = Array.from(
    { length: SEAT_ROWS },
    (_, k) => SEAT_R_IN + (k * (SEAT_R_OUT - SEAT_R_IN)) / (SEAT_ROWS - 1),
  )
  const sumR = radii.reduce((a, b) => a + b, 0)
  const perRow = radii.map((r) => Math.round((SEAT_COUNT * r) / sumR))
  perRow[SEAT_ROWS - 1] =
    (perRow[SEAT_ROWS - 1] ?? 0) +
    SEAT_COUNT -
    perRow.reduce((a, b) => a + b, 0)
  const spots: Array<Spot & { r: number }> = []
  radii.forEach((r, k) => {
    const n = perRow[k] ?? 0
    for (let j = 0; j < n; j++) {
      const angle = Math.PI - (j * Math.PI) / (n - 1)
      spots.push({
        r,
        angle,
        x: roundCoord(cx + r * Math.cos(angle)),
        y: roundCoord(cy - r * Math.sin(angle)),
      })
    }
  })
  return spots
    .sort((p, q) => q.angle - p.angle || p.r - q.r)
    .map(({ x, y, angle }) => ({ x, y, angle }))
}

export type LabelAnchor = 'start' | 'middle' | 'end'

// Which side of its point a label reads from, by where it sits around a
// circle: right of center reads outward to the right, left to the left.
export const labelAnchor = (cos: number): LabelAnchor =>
  cos > 0.25 ? 'start' : cos < -0.25 ? 'end' : 'middle'

// Two-line labels down one side of the arc, moved up as needed so no two
// overlap. Moving up keeps a label outside the arc, since the arc narrows
// faster than the labels' circle. Labels are matched by index.
export const LABEL_SPACING = 34
export const spreadLabels = (ys: number[]): number[] => {
  const out = [...ys]
  const order = ys.map((_, i) => i).sort((a, b) => (ys[b] ?? 0) - (ys[a] ?? 0))
  let floor = Infinity
  for (const i of order) {
    const y = roundCoord(Math.min(out[i] ?? 0, floor - LABEL_SPACING))
    out[i] = y
    floor = y
  }
  return out
}

// Filled seats in the brand's red, blue and lavender, so the panel reads as
// many voices. Each place takes one family, cycled in arc order so
// neighbors never share one, and its seats cycle three tints of it, darkest
// first. Fixed by position, never random, so server and client agree.
export const SEAT_HUES = ['red', 'blue', 'lavender'] as const
export type SeatHue = (typeof SEAT_HUES)[number]
export type SeatTint = 0 | 1 | 2

export const seatHue = (placeIndex: number): SeatHue =>
  SEAT_HUES[placeIndex % SEAT_HUES.length] ?? 'red'

export const seatTint = (seatIndex: number): SeatTint =>
  (seatIndex % 3) as SeatTint

export interface SeatPlace {
  key: string
  name: string
  // A tract's human name, once it has one.
  label?: string
  count: number
  filled: number
  empty: number
  progress: number
  behind: boolean
  hue: SeatHue
  // Middle of the place's seats, for its label.
  angle: number
}

export interface Seat {
  x: number
  y: number
  place: number
  filled: boolean
  tint: SeatTint
}

export type SeatsStage = 'tooEarly' | 'building' | 'nearFull' | 'full'

export interface SeatChart {
  seats: Seat[]
  // Only places holding at least one seat.
  places: SeatPlace[]
  filled: number
  stage: SeatsStage
  // Behind places, furthest first.
  behind: SeatPlace[]
  // Places with an empty seat, the most empty first.
  mostEmpty: SeatPlace[]
}

// The goal as 100 seats, split by each place's share of the district. A
// place's members fill seats only up to its share of the goal, and before
// PANEL_MIN_MEMBERS_FOR_BALANCE members nothing is called behind.
export const buildSeats = ({
  places,
  members,
  goal,
  cx,
  cy,
}: {
  places: CivicPanelCompositionPlace[]
  members: number
  goal: number
  cx: number
  cy: number
}): SeatChart => {
  const target = Math.max(1, goal)
  const shareSum = places.reduce((a, p) => a + p.districtShare, 0) || 1
  const shares = places.map((p) => p.districtShare / shareSum)
  const seatsFor = allocate(shares, SEAT_COUNT)
  // A place with no seat fills none, so its members never count toward the
  // seats others show.
  const counted = places.map((p, i) =>
    (seatsFor[i] ?? 0) > 0 ? Math.min(p.members, (shares[i] ?? 0) * target) : 0,
  )
  const filledTotal = Math.min(
    SEAT_COUNT,
    Math.round((counted.reduce((a, b) => a + b, 0) / target) * SEAT_COUNT),
  )
  // Never more seats than a place's own members earn, nor than it has.
  const earned = counted.map((c, i) =>
    Math.min(seatsFor[i] ?? 0, Math.ceil((c / target) * SEAT_COUNT)),
  )
  const filledFor = allocate(counted, filledTotal, earned)
  const placed = places.reduce((a, p) => a + p.members, 0)
  const overall = placed / target
  const canTell = members >= PANEL_MIN_MEMBERS_FOR_BALANCE

  const spots = seatSpots(cx, cy)
  const seats: Seat[] = []
  const rows: SeatPlace[] = []
  let cursor = 0
  places.forEach((p, i) => {
    const count = seatsFor[i] ?? 0
    if (count === 0) return
    const filled = filledFor[i] ?? 0
    const share = shares[i] ?? 0
    const progress = share > 0 ? p.members / (share * target) : 1
    const mine = spots.slice(cursor, cursor + count)
    cursor += count
    const index = rows.length
    mine.forEach((spot, k) =>
      seats.push({
        x: spot.x,
        y: spot.y,
        place: index,
        filled: k < filled,
        tint: seatTint(k),
      }),
    )
    const first = mine[0]?.angle ?? 0
    const last = mine[mine.length - 1]?.angle ?? first
    rows.push({
      key: p.key,
      name: p.name,
      label: p.label,
      count,
      filled,
      empty: count - filled,
      progress,
      behind: canTell && progress < overall * BEHIND_AT,
      hue: seatHue(index),
      angle: (first + last) / 2,
    })
  })

  const full = rows.every((r) => r.empty === 0)
  const stage: SeatsStage = !canTell
    ? 'tooEarly'
    : full
      ? 'full'
      : members >= target * NEAR_FULL_AT
        ? 'nearFull'
        : 'building'
  return {
    seats,
    places: rows,
    filled: filledTotal,
    stage,
    behind: rows
      .filter((r) => r.behind)
      .sort((a, b) => a.progress - b.progress),
    mostEmpty: rows
      .filter((r) => r.empty > 0)
      .sort((a, b) => b.empty - a.empty || a.progress - b.progress),
  }
}

// Petals: one per group, growing with members share over district share,
// capped at twice it. The ring is a ratio of 1.
export const BLOOM_R0 = 46
export const BLOOM_RMAX = 150
export const MAX_RATIO = 2
// Within a fifth of its share either way, a group is about even.
export const EVEN_WITHIN = 0.2

export const bloomRadius = (ratio: number): number =>
  BLOOM_R0 +
  (Math.min(Math.max(ratio, 0), MAX_RATIO) / MAX_RATIO) *
    (BLOOM_RMAX - BLOOM_R0)

export type PetalBucket = 'over' | 'under' | 'even'

export const petalBucket = (ratio: number): PetalBucket =>
  Math.abs(ratio - 1) < EVEN_WITHIN ? 'even' : ratio > 1 ? 'over' : 'under'

// The petals' color: under half its share, short of about even, or about
// even and more. The bubble map keeps `bucket`'s over, under and even.
export const HALF_SHARE = 0.5

export type PetalReach = 'low' | 'short' | 'met'

export const petalReach = (ratio: number): PetalReach =>
  petalBucket(ratio) !== 'under' ? 'met' : ratio < HALF_SHARE ? 'low' : 'short'

// Who answered, judged on counts rather than shares, so a few answers never
// read as a gap: too few expected to tell, within a person and a half of
// expected, then under half or under 85% of it. The results page's map,
// list and petals all color by it.
export const FEW_EXPECTED = 2
export const ABOUT_RIGHT_WITHIN = 1.5
export const BIT_LESS_UNDER = 0.85

export type AnswerReach = PetalReach | 'few'

export const answerReach = ({
  districtShare,
  answers,
  total,
}: {
  districtShare: number
  answers: number
  total: number
}): AnswerReach => {
  const expected = districtShare * total
  if (expected < FEW_EXPECTED) return 'few'
  if (Math.abs(answers - expected) < ABOUT_RIGHT_WITHIN) return 'met'
  const ratio = answers / expected
  return ratio < HALF_SHARE ? 'low' : ratio < BIT_LESS_UNDER ? 'short' : 'met'
}

// A share as a whole percent. Under 1% but above none reads "<1%", so a
// small group never reads as none.
export const sharePercent = (share: number): string => {
  const percent = share * 100
  if (percent <= 0) return '0%'
  if (percent < 1) return '<1%'
  return `${Math.round(percent)}%`
}

// One petal's input: a group or a place, its share of the district and of
// who it is drawn from (members, or a priority's answers).
export interface BloomItem {
  key: string
  label: string
  districtShare: number
  memberShare: number
  // Judged on counts (answerReach) in place of the share ratio.
  reach?: AnswerReach
}

export interface Petal {
  key: string
  label: string
  ratio: number
  bucket: PetalBucket
  reach: AnswerReach
  districtShare: number
  memberShare: number
  radius: number
  a0: number
  a1: number
  mid: number
}

export interface Bloom {
  petals: Petal[]
  atShare: number
  ringRadius: number
  // The key of the petal furthest under its share, null when none is.
  furthestUnder: string | null
}

export const buildBloom = (groups: BloomItem[]): Bloom => {
  const n = groups.length
  const step = n > 0 ? (Math.PI * 2) / n : 0
  const gap = Math.min(0.05, step * 0.2)
  const petals = groups.map((g, i) => {
    const ratio = g.districtShare > 0 ? g.memberShare / g.districtShare : 1
    const a0 = -Math.PI / 2 - step / 2 + i * step + gap / 2
    const a1 = a0 + step - gap
    return {
      key: g.key,
      label: g.label,
      ratio,
      bucket: petalBucket(ratio),
      reach: g.reach ?? petalReach(ratio),
      districtShare: g.districtShare,
      memberShare: g.memberShare,
      // A sliver keeps a small share visible; none at all draws no fill,
      // so it never reads as a few.
      radius: ratio > 0 ? Math.max(bloomRadius(ratio), BLOOM_R0 + 4) : BLOOM_R0,
      a0,
      a1,
      mid: (a0 + a1) / 2,
    }
  })
  const under = petals
    .filter((p) => p.bucket === 'under')
    .sort((a, b) => a.ratio - b.ratio)
  return {
    petals,
    atShare: petals.filter((p) => p.reach === 'met').length,
    ringRadius: bloomRadius(1),
    furthestUnder: under[0]?.key ?? null,
  }
}

const point = (cx: number, cy: number, r: number, a: number) => {
  const { x, y } = polar(cx, cy, r, a)
  return `${x} ${y}`
}

// A ring sector from r0 to r1 between two angles, clockwise.
export const sectorPath = (
  cx: number,
  cy: number,
  r0: number,
  r1: number,
  a0: number,
  a1: number,
): string => {
  const large = a1 - a0 > Math.PI ? 1 : 0
  const outer = roundCoord(r1)
  const inner = roundCoord(r0)
  return [
    `M ${point(cx, cy, r0, a0)}`,
    `L ${point(cx, cy, r1, a0)}`,
    `A ${outer} ${outer} 0 ${large} 1 ${point(cx, cy, r1, a1)}`,
    `L ${point(cx, cy, r0, a1)}`,
    `A ${inner} ${inner} 0 ${large} 0 ${point(cx, cy, r0, a0)}`,
    'Z',
  ].join(' ')
}

export type ShortGroup = CivicPanelShortGroup

// Every group with fewer seats than its share of the district, furthest
// behind first, in the hero's seats. The Chief of Staff offers the same
// groups (contracts' civicPanelShortGroups).
export const shortGroups = civicPanelShortGroups

// The arc with no places to split it by: the seats filled in order, in
// bands of the brand's three families so neighbors differ.
const PLAIN_BAND = 9
export const plainSeats = (members: number, goal: number): SeatChart => {
  const filled = Math.min(
    SEAT_COUNT,
    Math.round((members / Math.max(1, goal)) * SEAT_COUNT),
  )
  const places: SeatPlace[] = SEAT_HUES.map((hue) => ({
    key: hue,
    name: hue,
    count: 0,
    filled: 0,
    empty: 0,
    progress: 0,
    behind: false,
    hue,
    angle: 0,
  }))
  const seats = seatSpots(0, 0).map((spot, i) => ({
    x: spot.x,
    y: spot.y,
    place: Math.floor(i / PLAIN_BAND) % SEAT_HUES.length,
    filled: i < filled,
    tint: seatTint(i),
  }))
  return {
    seats,
    places,
    filled,
    stage: filled >= SEAT_COUNT ? 'full' : 'building',
    behind: [],
    mostEmpty: [],
  }
}

// The three ways the page shows members joining. Members the office added
// by hand count with the door.
export const JOIN_SOURCES = ['text', 'door', 'phone'] as const
export type JoinSource = (typeof JOIN_SOURCES)[number]

export const joinedBySources = (
  joinedBy: CivicPanelJoinedBy,
): Record<JoinSource, number> => ({
  text: joinedBy.text,
  door: joinedBy.door + joinedBy.hand,
  phone: joinedBy.phone,
})

export interface SourceSeat {
  x: number
  y: number
  // Null for an empty seat.
  source: JoinSource | null
}

// The plain seats filled as plainSeats fills them, split by how the members
// joined: text first, then the door, then the phone, so each source sits
// together. With no join sources to split by, every filled seat is text.
export const sourceSeats = (
  members: number,
  goal: number,
  joinedBy: CivicPanelJoinedBy,
): { seats: SourceSeat[]; filled: number } => {
  const { filled } = plainSeats(members, goal)
  const bySource = joinedBySources(joinedBy)
  const weights = JOIN_SOURCES.map((source) => bySource[source])
  const counts = weights.some((w) => w > 0)
    ? allocate(weights, filled)
    : [filled, 0, 0]
  const order = JOIN_SOURCES.flatMap((source, i) =>
    Array.from({ length: counts[i] ?? 0 }, () => source),
  )
  return {
    filled,
    seats: seatSpots(0, 0).map((spot, i) => ({
      x: spot.x,
      y: spot.y,
      source: order[i] ?? null,
    })),
  }
}

export type MilestoneState = 'done' | 'next' | 'upcoming'
export type MilestoneKey = CivicPanelMilestone

export interface Milestone {
  key: MilestoneKey
  at: number
  state: MilestoneState
}

// The panel's four milestones from its goal: a first yes, enough members to
// compare with the district, half the goal and the goal. The first not yet
// reached is next.
export const milestones = (members: number, goal: number): Milestone[] => {
  const steps: Array<[MilestoneKey, number]> = CIVIC_PANEL_MILESTONES.map(
    (key) => [key, civicPanelMilestoneAt(key, goal)],
  )
  const next = steps.find(([, at]) => members < at)?.[0]
  return steps.map(([key, at]) => ({
    key,
    at,
    state: members >= at ? 'done' : key === next ? 'next' : 'upcoming',
  }))
}
