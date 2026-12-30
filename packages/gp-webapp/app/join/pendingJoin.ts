import type { ResidentJoinSource } from '@goodparty_org/contracts'

/**
 * The one sign-in path that leaves this page: Clerk's Google handshake, which
 * navigates away and comes back to the office's landing page. `sessionStorage`
 * is the honest place for "this tab pressed Join and is mid-sign-up" — it
 * survives that round trip, and unlike a query parameter it cannot be put in a
 * link somebody else sends, which would let a crafted URL join a visitor who
 * never pressed anything.
 */
const PENDING_JOIN_KEY = 'resident-join-pending'
// The shared-link source rides along, because the handshake comes back to the
// landing page without the `?src=share` it left with.
const PENDING_SOURCE_KEY = 'resident-join-pending-source'

export const markPendingJoin = (
  officeSlug: string,
  source?: ResidentJoinSource,
): void => {
  window.sessionStorage.setItem(PENDING_JOIN_KEY, officeSlug)
  if (source) window.sessionStorage.setItem(PENDING_SOURCE_KEY, source)
  else window.sessionStorage.removeItem(PENDING_SOURCE_KEY)
}

/** Reads and clears the source a pending join left with. */
export const consumePendingJoinSource = (): ResidentJoinSource | undefined => {
  const source = window.sessionStorage.getItem(PENDING_SOURCE_KEY)
  window.sessionStorage.removeItem(PENDING_SOURCE_KEY)
  return source === 'share' ? 'share' : undefined
}

/** Reads and clears the pending marker, so a reload cannot join twice. */
export const consumePendingJoin = (officeSlug: string): boolean => {
  const pending = window.sessionStorage.getItem(PENDING_JOIN_KEY)
  if (pending !== officeSlug) return false
  window.sessionStorage.removeItem(PENDING_JOIN_KEY)
  return true
}
