/**
 * The one sign-in path that leaves this page: Clerk's Google handshake, which
 * navigates away and comes back to the office's landing page. `sessionStorage`
 * is the honest place for "this tab pressed Join and is mid-sign-up" — it
 * survives that round trip, and unlike a query parameter it cannot be put in a
 * link somebody else sends, which would let a crafted URL join a visitor who
 * never pressed anything.
 */
const PENDING_JOIN_KEY = 'resident-join-pending'

export const markPendingJoin = (officeSlug: string): void => {
  window.sessionStorage.setItem(PENDING_JOIN_KEY, officeSlug)
}

/** Reads and clears the pending marker, so a reload cannot join twice. */
export const consumePendingJoin = (officeSlug: string): boolean => {
  const pending = window.sessionStorage.getItem(PENDING_JOIN_KEY)
  if (pending !== officeSlug) return false
  window.sessionStorage.removeItem(PENDING_JOIN_KEY)
  return true
}
