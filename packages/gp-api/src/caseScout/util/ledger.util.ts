import { isBefore, subDays } from 'date-fns'

// Lookups over the scout's decided-night history (case_scout_session rows,
// read by CaseScoutStateService.readLedgerEntries). Besides the draft job's
// own lines, the history may hold PR rulings ("merged", "rejected"), read
// here when present.

export const DUPLICATE_WINDOW_DAYS = 30
export const REJECTION_SUPPRESSION_WINDOW_DAYS = 30
export const RECENT_PROPOSALS_WINDOW_DAYS = 30

export type LedgerEntry = {
  runId: string | undefined
  conversationId: string
  agentId: string
  outcome: string
  caseId: string | undefined
  failureSummary: string
  createdAt: Date | undefined
  closedAt: Date | undefined
}

const normalizeSummary = (summary: string): string =>
  summary.trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ')

// The key that stops a repeat proposal: conversation, agent and the drafting
// call's one-line failure summary.
const sameKey = (
  entry: LedgerEntry,
  conversationId: string,
  agentId: string,
  failureSummary: string,
): boolean =>
  entry.conversationId === conversationId &&
  entry.agentId === agentId &&
  normalizeSummary(entry.failureSummary) === normalizeSummary(failureSummary)

const newestFirst =
  (pick: (entry: LedgerEntry) => Date | undefined) =>
  (a: LedgerEntry, b: LedgerEntry): number => {
    const left = pick(a)
    const right = pick(b)
    if (!left || !right) return 0
    return isBefore(left, right) ? 1 : isBefore(right, left) ? -1 : 0
  }

const onOrAfter = (date: Date | undefined, cutoff: Date): date is Date =>
  date !== undefined && !isBefore(date, cutoff)

export const findDuplicate = (
  entries: LedgerEntry[],
  conversationId: string,
  agentId: string,
  failureSummary: string,
  now: Date,
): LedgerEntry | undefined => {
  const cutoff = subDays(now, DUPLICATE_WINDOW_DAYS)
  return entries
    .filter(
      (entry) =>
        entry.outcome === 'proposed' &&
        sameKey(entry, conversationId, agentId, failureSummary) &&
        onOrAfter(entry.createdAt, cutoff),
    )
    .sort(newestFirst((entry) => entry.createdAt))[0]
}

export const findRejection = (
  entries: LedgerEntry[],
  conversationId: string,
  agentId: string,
  failureSummary: string,
  now: Date,
): LedgerEntry | undefined => {
  const cutoff = subDays(now, REJECTION_SUPPRESSION_WINDOW_DAYS)
  return entries
    .filter(
      (entry) =>
        entry.outcome === 'rejected' &&
        sameKey(entry, conversationId, agentId, failureSummary) &&
        onOrAfter(entry.closedAt, cutoff),
    )
    .sort(newestFirst((entry) => entry.closedAt))[0]
}

export const recentProposalsForAgent = (
  entries: LedgerEntry[],
  agentId: string,
  now: Date,
): LedgerEntry[] => {
  const cutoff = subDays(now, RECENT_PROPOSALS_WINDOW_DAYS)
  return entries
    .filter(
      (entry) =>
        entry.outcome === 'proposed' &&
        entry.agentId === agentId &&
        onOrAfter(entry.createdAt, cutoff),
    )
    .sort(newestFirst((entry) => entry.createdAt))
}
