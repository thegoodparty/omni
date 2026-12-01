// Test mode's made-up people have no voter file rows, so every warehouse
// read keyed by person comes back empty for them. These spread a number of
// them across the real district's shares instead: each dimension holds its
// share of them exactly (largest remainder), and the dimensions are rotated
// against each other so no cell takes everyone. Counts only, never a person.

type Shares = Record<string, number>

const spread = (shares: Shares, n: number): string[] => {
  const entries = Object.entries(shares)
    .filter(([, share]) => share > 0)
    .sort(([a], [b]) => a.localeCompare(b))
  const total = entries.reduce((sum, [, share]) => sum + share, 0)
  if (n <= 0 || total <= 0) return []
  const quotas = entries.map(([value, share]) => {
    const exact = (share / total) * n
    return { value, count: Math.floor(exact), remainder: exact % 1 }
  })
  const short = n - quotas.reduce((sum, { count }) => sum + count, 0)
  ;[...quotas]
    .sort((a, b) => b.remainder - a.remainder || a.value.localeCompare(b.value))
    .slice(0, short)
    .forEach((quota) => {
      quota.count += 1
    })
  return quotas.flatMap(({ value, count }) =>
    Array.from({ length: count }, () => value),
  )
}

// Each made-up person's value on every dimension the shares cover.
const profiles = (
  marginals: Record<string, Shares>,
  n: number,
): Array<Record<string, string>> => {
  const dimensions = Object.entries(marginals)
    .map(([dimension, shares]) => ({ dimension, values: spread(shares, n) }))
    .filter(({ values }) => values.length === n)
  const step = Math.max(1, Math.floor(n / (dimensions.length + 1)))
  return Array.from({ length: n }, (_, person) =>
    Object.fromEntries(
      dimensions.map(({ dimension, values }, index) => [
        dimension,
        values[(person + index * step) % n]!,
      ]),
    ),
  )
}

// The made-up people counted per combination of values.
export const fixtureCells = (
  marginals: Record<string, Shares>,
  n: number,
): Array<{ values: Record<string, string>; count: number }> => {
  const cells = new Map<
    string,
    { values: Record<string, string>; count: number }
  >()
  for (const values of profiles(marginals, n)) {
    const key = JSON.stringify(values)
    const cell = cells.get(key) ?? { values, count: 0 }
    cell.count += 1
    cells.set(key, cell)
  }
  return [...cells.values()]
}

// Each dimension's share of a set of counted cells.
export const marginalsOf = (
  cells: ReadonlyArray<{
    count: number
    values: Record<string, string | null>
  }>,
): Record<string, Shares> => {
  const marginals: Record<string, Shares> = {}
  for (const { count, values } of cells) {
    for (const [dimension, value] of Object.entries(values)) {
      if (value === null) continue
      const shares = (marginals[dimension] ??= {})
      shares[value] = (shares[value] ?? 0) + count
    }
  }
  return marginals
}

// Points for made-up people, drawn from the district's aggregated density
// centroids by their voter counts, so the map has the district's shape and
// no one's address.
export const fixturePoints = (
  centroids: ReadonlyArray<{ lat: number; lng: number; count: number }>,
  n: number,
): Array<{ lat: number; lng: number }> => {
  const byKey = new Map(
    centroids.map((centroid) => [`${centroid.lat},${centroid.lng}`, centroid]),
  )
  return spread(
    Object.fromEntries(
      centroids.map(({ lat, lng, count }) => [`${lat},${lng}`, count]),
    ),
    n,
  ).flatMap((key) => {
    const centroid = byKey.get(key)
    return centroid ? [{ lat: centroid.lat, lng: centroid.lng }] : []
  })
}
