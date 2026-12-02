// Derive behavior coverage from event health (DATA-2316).
//
// Coverage is derived and never authored, because a hand-written "we cover this"
// is exactly the metadata that rots. An instrument counts as live only when the
// health monitor already called it active; reusing that verdict keeps this layer
// byte-consistent with the digest and inherits the DATA-2046 / DATA-2106 / DATA-2140
// false-positive guards instead of re-deriving them. In particular the DATA-2140
// grace window already lives inside the health monitor's classify_status, so a
// 30-day window straddling a retirement cannot make a behavior flap here.

import {
  instrumentingEvents,
  surfaceKey,
  type Behavior,
} from './behavior-registry'

const LIVE_STATUSES = new Set(['active'])
const ORPHAN_STATUSES = new Set(['orphaned_firing'])

export type RecordMap = Record<string, Record<string, any>>
export type LatchMap = Record<string, Record<string, any>>

export type SurfaceState = {
  label: string
  path: string
  instrumented_by: string | null
  key: string | null
  state: 'live' | 'gap' | 'dead'
}

export type BehaviorState = {
  id: string
  coverage: 'covered' | 'partial' | 'uncovered' | 'orphaned'
  surfaces: SurfaceState[]
}

// Live means health classified it active. Everything else — dormant, deprecating,
// retired, orphaned_firing, or absent from the catalog — is not a working
// instrument for the question this behavior answers.
export const isLive = (
  eventType: string,
  recordsByType: RecordMap,
): boolean => {
  const rec = recordsByType[eventType]
  return Boolean(rec) && LIVE_STATUSES.has(rec.status)
}

// `gap` means we said up front there is no instrument here. `dead` means we named
// one and it stopped working. Keeping them distinct is what lets the digest tell
// "never built" from "broke", which are different asks of different people.
export const surfaceStates = (
  behavior: Behavior,
  recordsByType: RecordMap,
  latches: LatchMap = {},
): SurfaceState[] =>
  (behavior.surfaces ?? []).map((s) => {
    const name = s.instrumented_by ?? null
    const key = surfaceKey(s)
    let state: SurfaceState['state']
    if (!name) {
      state = 'gap'
    } else if (key !== name) {
      // A path slice never has a catalog record of its own, so the only verdict
      // that ever saw the slice is the monitor's latch. Site-wide traffic on the
      // bare event says nothing about one page going quiet, so a latched slice is
      // dead; with no latch the bare event's status is the only fallback we have.
      state = latches[key as string]?.latched
        ? 'dead'
        : isLive(name, recordsByType)
          ? 'live'
          : 'dead'
    } else {
      state = isLive(name, recordsByType) ? 'live' : 'dead'
    }
    return {
      label: s.label ?? '',
      path: s.path ?? '',
      instrumented_by: name,
      key,
      state,
    }
  })

// Roll surface states up to one verdict.
//
// `orphaned` is checked only when nothing is live: instruments still firing with
// no working surface means a number in a dashboard is being produced by something
// we no longer understand, which is worse than a number we know is missing. When
// something IS live the behavior is still partially answerable, so partial wins.
export const behaviorState = (
  behavior: Behavior,
  recordsByType: RecordMap,
  latches: LatchMap = {},
): BehaviorState => {
  const surfaces = surfaceStates(behavior, recordsByType, latches)
  const live = surfaces.filter((s) => s.state === 'live')
  const names = instrumentingEvents(behavior)

  let coverage: BehaviorState['coverage']
  if (!surfaces.length) {
    coverage = 'uncovered'
  } else if (!live.length) {
    const orphaned = names.some((name) =>
      ORPHAN_STATUSES.has(recordsByType[name]?.status),
    )
    coverage = orphaned ? 'orphaned' : 'uncovered'
  } else if (live.length === surfaces.length) {
    coverage = 'covered'
  } else {
    coverage = 'partial'
  }

  return { id: behavior.id ?? '', coverage, surfaces }
}
