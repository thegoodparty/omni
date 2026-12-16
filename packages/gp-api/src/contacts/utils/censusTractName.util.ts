import type { CensusTractNameSource } from '../../generated/prisma'
import type { TractPlace } from '@/peopleDb/databricks/districtCensusSql.util'
import { isStateCode, type CompassDirection } from '@goodparty_org/contracts'

// What follows a state route's state code: "NC 54", "NC HWY 54".
const ROUTE_WORD = /^(\d+[a-z]?|highway|hwy|route|rte)$/i

// A state route keeps its state code upper case ("NC 54", never "Nc 54"),
// which the chat then repeats. "CO RD 12" is a county road, so only a code
// before a number or a highway word counts.
const titleCase = (words: string): string => {
  const parts = words.split(/\s+/).filter(Boolean)
  return parts
    .map((word, index) =>
      isStateCode(word) && ROUTE_WORD.test(parts[index + 1] ?? '')
        ? word.toUpperCase()
        : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join(' ')
}

// "HAYWOOD" and "RD" from the voter file read "Haywood Rd". Null with no
// street name.
export const streetName = (
  place: Pick<TractPlace, 'street' | 'designator'>,
): string | null => {
  if (!place.street) return null
  return titleCase([place.street, place.designator ?? ''].join(' '))
}

type NamedTract = {
  tractGeoid: string
  name: string | null
  source: CensusTractNameSource
  street: string | null
  lat: number | null
  lng: number | null
}

const COMPASS = [
  'east',
  'northeast',
  'north',
  'northwest',
  'west',
  'southwest',
  'south',
  'southeast',
] as const satisfies readonly CompassDirection[]

// Which way a point lies from a center, on an eight-point compass. Null
// when the two are the same point.
const directionFrom = (
  center: { lat: number; lng: number },
  point: { lat: number; lng: number },
): CompassDirection | null => {
  const y = point.lat - center.lat
  const x = (point.lng - center.lng) * Math.cos((center.lat * Math.PI) / 180)
  if (x === 0 && y === 0) return null
  const turn = Math.atan2(y, x) / (Math.PI * 2)
  const index = Math.round(turn * COMPASS.length) + COMPASS.length
  return COMPASS[index % COMPASS.length] ?? null
}

// A label's parts: the stored name ("West Asheville", or "around Haywood
// Rd" for a tract named from a street), the street that tells two tracts of
// one neighborhood apart, and which way it lies from others still alike.
export type TractLabelParts = {
  name: string
  street?: string
  direction?: CompassDirection
}

export const formatTractLabel = ({
  name,
  street,
  direction,
}: TractLabelParts): string =>
  [name, street && `around ${street}`, direction && `to the ${direction}`]
    .filter(Boolean)
    .join(', ')

const collisions = (parts: Map<string, TractLabelParts>): Set<string> => {
  const seen = new Map<string, number>()
  for (const part of parts.values()) {
    const key = formatTractLabel(part).toLowerCase()
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }
  return new Set(
    [...seen].filter(([, count]) => count > 1).map(([label]) => label),
  )
}

const labelKey = (part: TractLabelParts | undefined): string | undefined =>
  part && formatTractLabel(part).toLowerCase()

// Each named tract's label, in parts, distinct within the given tracts (a
// district's). Two tracts in one neighborhood add their top street ("West
// Asheville, around Haywood Rd"); any still alike add which way each lies
// from the middle of them ("around Haywood Rd, to the north"). A tract that
// still cannot be told apart in words is left out, so the page calls it a
// part of the place, never its number.
export const tractLabelParts = (
  rows: NamedTract[],
): Map<string, TractLabelParts> => {
  const named = rows.filter(
    (row): row is NamedTract & { name: string } => row.name !== null,
  )
  const parts = new Map<string, TractLabelParts>(
    named.map((row) => [row.tractGeoid, { name: row.name }]),
  )
  const shared = collisions(parts)
  for (const row of named) {
    if (
      shared.has(row.name.toLowerCase()) &&
      row.source === 'neighborhood' &&
      row.street
    ) {
      parts.set(row.tractGeoid, { name: row.name, street: row.street })
    }
  }
  const stillShared = collisions(parts)
  const alike = new Map<string, NamedTract[]>()
  for (const row of named) {
    const key = labelKey(parts.get(row.tractGeoid))
    if (key && stillShared.has(key)) {
      alike.set(key, [...(alike.get(key) ?? []), row])
    }
  }
  for (const group of alike.values()) {
    const points = group.flatMap(({ lat, lng }) =>
      lat === null || lng === null ? [] : [{ lat, lng }],
    )
    const center = points.length === group.length && {
      lat: points.reduce((sum, p) => sum + p.lat, 0) / points.length,
      lng: points.reduce((sum, p) => sum + p.lng, 0) / points.length,
    }
    for (const row of group) {
      const part = parts.get(row.tractGeoid)
      const direction =
        center && row.lat !== null && row.lng !== null
          ? directionFrom(center, { lat: row.lat, lng: row.lng })
          : null
      if (part && direction) {
        parts.set(row.tractGeoid, { ...part, direction })
      } else {
        parts.delete(row.tractGeoid)
      }
    }
  }
  for (const label of collisions(parts)) {
    for (const [tract, other] of parts) {
      if (labelKey(other) === label) parts.delete(tract)
    }
  }
  return parts
}

export const tractLabels = (rows: NamedTract[]): Map<string, string> =>
  new Map(
    [...tractLabelParts(rows)].map(([tract, part]) => [
      tract,
      formatTractLabel(part),
    ]),
  )
