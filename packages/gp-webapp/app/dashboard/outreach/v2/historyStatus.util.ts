import type { Outreach } from 'app/dashboard/outreach/hooks/OutreachContext'
import type { MembershipState } from 'app/dashboard/shared/membership/deriveMembershipState'
import { SMS_CUTOFF_COPY } from 'app/dashboard/campaign-verification/verificationCopy'

// The two legacy status vocabularies the unified history has to keep
// rendering. One DELIBERATE divergence from the legacy table's vocabulary:
// `completed` renders "Done" here (the v2 design's vocabulary, per the
// prototype's history table) rather than "Sent" — a product call, not drift.

// The row as the dashboard receives it. It used to carry an extra `p2pJob`
// object — the texting vendor's live view of the job, fetched on every page
// load — and the status column read from it. It does not any more: the vendor is
// read by the hourly status sweep instead, which writes what it learns onto the
// row's own `status`, so everything below is derived from columns we store.
export type HistoryRow = Outreach

// gp-api lists email sends with `outreachType: 'email'`, a type the
// hand-rolled OutreachType does not name.
export const isEmailRow = (row: HistoryRow | null | undefined): boolean => {
  const type: string | undefined = row?.outreachType
  return type === 'email'
}

// The civic panel invite the official saved while writing it. It reopens in
// the invite's own flow, never the text flow, and has no copy to duplicate.
export const isManagedInviteRow = (
  row: HistoryRow | null | undefined,
): boolean => row?.draftState?.channel === 'managed_invite'

type StatusKey =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'paid'
  | 'in_progress'
  | 'completed'
  | 'pending_payment'
  | 'canceled'
  | 'failed'
  | 'draft'

// P2P rows (phoneListId != null): `pending` only ever reaches the map for
// rows without a vendor job (getP2pStatusLabel remaps pending-with-a-job to
// `paid`, i.e. Scheduled). `in_progress` is the send day itself — the
// completion sweep sets it when the day begins and clears it when the day
// has passed — so it reads Sending, not the non-p2p map's legacy Scheduled.
const p2pStatusLabels: { [K in StatusKey]: string } = {
  pending: 'Draft',
  approved: 'In review',
  denied: 'Denied',
  paid: 'Scheduled',
  in_progress: 'Sending',
  completed: 'Done',
  pending_payment: 'Pending payment',
  canceled: 'Canceled',
  failed: "Couldn't send",
  // Unreachable: getHistoryStatusLabel intercepts `draft` before either map.
  // Kept so the record stays total over StatusKey.
  draft: 'Pro needed',
}

// Rows without a phone list (robocall, legacy text, social): `pending` means
// "request submitted, fulfilled by the Political Assistant", so it maps to
// "In review" rather than the p2p map's "Draft".
const nonP2pStatusLabels: { [K in StatusKey]: string } = {
  pending: 'In review',
  approved: 'In review',
  denied: 'Denied',
  paid: 'Scheduled',
  in_progress: 'Scheduled',
  completed: 'Done',
  pending_payment: 'Pending payment',
  canceled: 'Canceled',
  // A robocall the send chain could not deliver (CallHub failure). The candidate
  // was not charged; see OutreachRobocall.settleState (send_failed).
  failed: "Couldn't send",
  // Unreachable, same as the p2p map's entry above: kept for totality.
  draft: 'Pro needed',
}

const isStatusKey = (key: string | null | undefined): key is StatusKey =>
  key !== null && key !== undefined && key in nonP2pStatusLabels

// A draft's label is never the spine's own vocabulary — it names the next
// step the candidate must clear before they can send, off the membership
// state the hub reads once per page. Without a membership read (the drawer's
// own getHistoryStatusLabel call passes none) there is no next step to name,
// so this returns null rather than assuming the worst case ('Pro needed').
export const DRAFT_LABELS = {
  pro: 'Pro needed',
  verification: 'Verification needed',
  inReview: 'Verification in review',
  pin: 'PIN needed',
  // Nothing left in the way: a paid draft is simply a draft until it is
  // scheduled and paid for.
  ready: 'Draft',
  closed: SMS_CUTOFF_COPY.closedLabel,
} as const

export const draftLabelFor = (
  row: HistoryRow,
  membership: MembershipState | null,
): string | null => {
  // A social post, call list or door knocking campaign has nothing to clear:
  // it is saved by a paid campaign or an office, and finishing it costs
  // nothing.
  if (
    row.outreachType === 'socialMedia' ||
    row.outreachType === 'nativePhoneBanking' ||
    row.outreachType === 'nativeDoorKnocking'
  ) {
    return DRAFT_LABELS.ready
  }
  if (!membership) return null
  // Only the texting channels gate on TCR/CV verification — a robocall or
  // other Pro-only draft has nothing left to clear but the send itself.
  const texting = row.outreachType === 'p2p' || row.outreachType === 'text'
  // Closed texting outranks the tier, as it does in useOutreachGate: Pro
  // would not get this draft sent.
  if (texting && membership.texting === 'closed') return DRAFT_LABELS.closed
  if (membership.tier === 'free') return DRAFT_LABELS.pro
  if (!texting) return DRAFT_LABELS.ready
  switch (membership.texting) {
    case 'needs_verification':
      return DRAFT_LABELS.verification
    case 'in_review':
      return DRAFT_LABELS.inReview
    case 'awaiting_pin':
      return DRAFT_LABELS.pin
    case 'cleared':
      return DRAFT_LABELS.ready
    case 'closed':
      return DRAFT_LABELS.closed
  }
}

// A Serve SMS row: an elected official's text to constituents, which shares
// `outreachType: 'text'` with two other things it is not.
//
// The SURFACE decides, not the row's own shape. Inferring Serve from
// `campaignId == null` was the first attempt and is wrong: `campaignId` is
// optional on the client `Outreach` type, so an absent field is
// indistinguishable from an explicit null, and a Win text row that simply
// does not carry one reads as Serve and takes the wrong vocabulary. A Serve
// page only ever lists org-scoped rows and a Win page only ever lists
// campaign-scoped ones, so `isServe` answers the question exactly, with no
// inference from an absence — and it is the same argument the rest of this
// directory already forks Serve copy on (see docs/product-vocabulary.md,
// "A function of isServe").
//
// `phoneListId == null` separates a Serve row from one created through the
// P2P flow, whose type is normalized to 'text'. Already guaranteed by the
// early return in getHistoryStatusLabel; stated anyway so this predicate is
// true on its own terms rather than on its caller's ordering.
const isServeSmsRow = (row: HistoryRow, isServe: boolean): boolean =>
  isServe && row.outreachType === 'text' && row.phoneListId == null

// A priority text's follow-up reads Draft until its recipients are picked
// and Scheduled once they are. Only a follow-up still waiting on its send
// comes through here; the rest read from their status as any text does.
export const isFollowUpRow = (row: HistoryRow): boolean =>
  row.roundOneOutreachId != null

export const followUpPickedAt = (row: HistoryRow): string | Date | null =>
  isFollowUpRow(row) ? (row.voterFileFilter?.sampledAt ?? null) : null

// Set by gp-api when a follow-up's draw finds nobody left to text.
export const FOLLOW_UP_DREW_NOBODY = 'round_two_drew_nobody'

export const followUpDrewNobody = (row: HistoryRow): boolean =>
  isFollowUpRow(row) &&
  row.status === 'canceled' &&
  row.canceledBy === FOLLOW_UP_DREW_NOBODY

const getFollowUpLabel = (row: HistoryRow): string | null => {
  if (!isFollowUpRow(row) || row.status !== 'pending') return null
  return followUpPickedAt(row) === null ? 'Draft' : 'Scheduled'
}

const getP2pStatusLabel = (row: HistoryRow): string | null => {
  const { status } = row
  if (!status || !isStatusKey(status)) {
    return null
  }
  // Cancel deletes the vendor job and clears nothing on our side, so a canceled
  // row is read from its own status before anything else.
  if (status === 'canceled') {
    return p2pStatusLabels.canceled
  }
  // No vendor job minted for this row yet (projectId is written when the job is
  // created at the vendor), so there is no send to describe. This is the case
  // that used to be "we fetched the vendor's jobs and yours was not among them".
  if (!row.projectId) {
    return null
  }
  // Done is the spine's word, never the vendor's. Peerly's job status has no
  // "finished" value (a sent job reads active or paused depending on what the
  // agent did) and its end_date is a REPLY window, not a send window: an
  // automated Peerly process moves it to start_date + 15 days the morning
  // after the send so replies keep flowing (2026-09-24). Reading either as
  // "still sending" labeled every campaign Sending for two weeks (ENG-11157)
  // or, before that, Done weeks before anything went out (2026-09-16). The
  // completion sweep completes the row once the send day has passed, and
  // that is the one signal this label trusts for Done.
  if (status === 'completed') {
    return p2pStatusLabels.completed
  }
  // `pending` is the sweep's word for "this send has not started": either its
  // day has not come, or a Peerly agent never picked the job up — a stale
  // schedule that sent nothing even past its date. Both read Scheduled, which
  // is what the live vendor read used to say for a queued job. The sweep is
  // hourly, so a send that began within the last hour can still read Scheduled
  // for a few more minutes; the ratchet only ever moves forward, so the label
  // never goes back.
  if (status === 'pending') {
    return p2pStatusLabels.paid
  }
  // Sending begins at the candidate's own send time. The sweep moves the row to
  // in_progress once the vendor's job is past its start day, and this is the
  // row's own instant, so the two agree to within the sweep's hour.
  const sendStart = sendStartMs(row)
  if (sendStart !== null) {
    return Date.now() < sendStart ? p2pStatusLabels.paid : 'Sending'
  }
  return p2pStatusLabels[status]
}

// The instant the candidate chose. Rows created before that was captured carry
// no date at all, and fall through to their status's own label.
const sendStartMs = (row: HistoryRow): number | null => {
  if (row.date) {
    const fromRow = new Date(row.date).getTime()
    if (!Number.isNaN(fromRow)) return fromRow
  }
  return null
}

// The managed civic panel's row stays `pending` for its whole life, so its
// label is the panel's: Scheduled until the first wave goes out.
const civicPanelStatusLabel = (
  panel: NonNullable<HistoryRow['civicPanel']>,
): string => {
  switch (panel.status) {
    case 'building':
      return panel.wavesSent === 0 ? 'Scheduled' : 'In progress'
    case 'paused':
      return 'Paused'
    case 'stopped':
      return 'Canceled'
    case 'ready':
    case 'exhausted':
      return 'Done'
  }
}

// `membership` (Win, milestone 2) names the next step for a `draft` row;
// `isServe` (Serve) picks the Serve SMS vocabulary. Both default off so every
// existing caller and test behaves exactly as it did.
export const getHistoryStatusLabel = (
  row: HistoryRow,
  membership: MembershipState | null = null,
  isServe = false,
): string | null => {
  if (row.civicPanel) return civicPanelStatusLabel(row.civicPanel)
  if (row.status === 'draft') {
    // Serve passes no membership: an office's email, text or poll draft has
    // no Pro or verification step, only its send.
    if (
      isServe &&
      (isEmailRow(row) ||
        row.outreachType === 'text' ||
        row.outreachType === 'poll')
    ) {
      return DRAFT_LABELS.ready
    }
    return draftLabelFor(row, membership)
  }
  // phoneListId marks a row created via the P2P flow, even when its type is
  // normalized to 'text' — its status merges the Peerly job state.
  if (row.phoneListId != null) {
    return getP2pStatusLabel(row)
  }
  const { status } = row
  if (!status || !isStatusKey(status)) {
    return null
  }
  // The native channels only ever carry in_progress/completed, and their
  // in_progress means the work is actively happening — callers dialing, a
  // canvasser walking — not the non-p2p map's "Scheduled", which is a legacy
  // pre-send state. Both read "In progress" so one vocabulary covers both.
  if (
    (row.outreachType === 'nativePhoneBanking' ||
      row.outreachType === 'nativeDoorKnocking') &&
    status === 'in_progress'
  ) {
    return 'In progress'
  }
  // A robocall lifecycle reads Scheduled → In progress → Done. Spine `pending`
  // is a paid, scheduled send awaiting its send date (the hold is placed; the
  // send sweep dials it on the day) — read as Scheduled, the sending-channel
  // word, not the non-p2p map's default nor a Political Assistant "In review".
  // On dial the send sweep advances the spine to `in_progress`: the run is
  // actively dialing, which is "In progress" (the same active-run meaning the
  // native channels' branch above carries), not the non-p2p map's legacy
  // "Scheduled". `completed` (at capture) reads "Done" off the map. Legacy text
  // and social share that map but have no in_progress lifecycle, so the map is
  // left untouched and only robocall is relabeled here.
  if (row.outreachType === 'robocall') {
    // A pay-time hold that was declined: the spine sits at pending_payment
    // and the satellite at hold_failed. It is not an abandoned draft — the
    // candidate updates their card and resends from here — so it reads as a
    // failed payment rather than the map's neutral "Pending payment".
    if (row.robocall?.settleState === 'hold_failed') {
      return 'Payment failed'
    }
    if (status === 'pending') {
      return 'Scheduled'
    }
    if (status === 'in_progress') {
      return 'In progress'
    }
  }
  // Serve SMS reads the same two words as robocall, for the same reasons, and
  // is relabeled here rather than in the map for the same reason again:
  // legacy Win text and social rows share nonP2pStatusLabels and must not
  // move. Gated on the surface, so a Win text row cannot reach it at all.
  //
  // Its lifecycle is pending_payment → pending → in_progress → completed.
  // `pending` is PAID and waiting for its send date (the Serve purchase
  // handler leaves it there; the delivery service picks it up on the day), so
  // the map's "In review" would tell an official a human is reviewing their
  // request — the Political Assistant meaning, and not what is happening.
  // `in_progress` is set at the fulfilment handoff and holds until the reply
  // ingest completes the row, so the send is out and responses are coming
  // back; the map's "Scheduled" says the opposite of what is true. Both
  // replacement labels already exist in channelMeta's STATUS_DISPLAY, so
  // neither loses its icon or tone. "In progress" rather than "Sending"
  // because this state spans the send AND the days of replies after it —
  // "Sending" would name only its first half.
  if (isServeSmsRow(row, isServe)) {
    const followUp = getFollowUpLabel(row)
    if (followUp) return followUp
    if (status === 'pending') {
      return 'Scheduled'
    }
    if (status === 'in_progress') {
      return 'In progress'
    }
  }
  // An email's `pending` is paid and waiting for its send time, and its
  // `in_progress` is the send going out, so both read the way the email's own
  // status page does rather than the map's request-review words. A paused send
  // stays in_progress with nothing going out, so it reads Paused, as the status
  // page does, rather than Sending forever (ENG-11894).
  if (isEmailRow(row)) {
    if (status === 'pending') return 'Scheduled'
    if (status === 'in_progress' && row.email?.pauseReason) return 'Paused'
    if (status === 'in_progress') return 'Sending'
  }
  // A paid poll is HELD for staff approval, so `pending` stays "In review" (the
  // map's word, and what the official was told at checkout). Once approved it
  // is delivered and collecting replies, which "Scheduled" would misname.
  if (row.outreachType === 'poll' && status === 'in_progress') {
    return 'In progress'
  }
  return nonP2pStatusLabels[status]
}
