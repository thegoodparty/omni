// The list details drawer's footer, as the Voter Outreach 2.0 canvas defines
// it (`CampaignDetailsDrawer`'s `footerMode` in the prototype). Four modes,
// one per thing a candidate can do about a campaign at the moment they open
// it, and the vocabulary lives here rather than in either drawer so the two
// surfaces cannot word the same action differently.
//
// The second input is `selfServe` — "is there something this candidate can do
// about this campaign from here". The canvas hardcodes `edit` for a scheduled
// campaign because every prototype row is a mock with an editable copy behind
// it; ours are not. A scheduled legacy text or robocall campaign has been paid
// for and is sent by Peerly, with no edit and no delete endpoint anywhere, so
// asking it for the `edit` mode would put two buttons on screen that cannot
// work. `automatic` — the canvas's own words for a campaign that needs nothing
// from you — is the true answer for those, and `edit` lands where it is real:
// a saved door-knocking list that has not been knocked yet, which has both a
// PUT and a DELETE behind it.
import { DRAFT_LABELS } from '../historyStatus.util'

export type ListDetailsLifecycle = 'scheduled' | 'in_progress' | 'done'

export type ListDetailsFooterMode =
  | 'edit'
  | 'continue'
  | 'automatic'
  | 'done'
  | 'none'

export const listDetailsFooterMode = (
  lifecycle: ListDetailsLifecycle | null,
  selfServe: boolean,
): ListDetailsFooterMode => {
  if (lifecycle === null) return 'none'
  if (lifecycle === 'done') return 'done'
  if (!selfServe) return 'automatic'
  return lifecycle === 'scheduled' ? 'edit' : 'continue'
}

// Canvas copy, verbatim. The two continue labels are one map rather than two
// strings so a third drivable channel cannot invent a third verb.
export const CONTINUE_LABELS = {
  phoneBanking: 'Continue calling',
  doorKnocking: 'Continue knocking',
} as const

// ENG-11066's zero-progress rule: a list nobody has worked yet reads as a
// fresh call to action rather than "Continue" — there is nothing to
// continue. Same closed-set discipline as CONTINUE_LABELS, and the same
// per-channel pairing, so the two maps can't drift into a third verb between
// them. Mirrors AssignmentCard.tsx's resolveAction, the shipped precedent for
// this exact rule (PR #1742).
export const ZERO_PROGRESS_LABELS = {
  phoneBanking: 'Call this list',
  doorKnocking: 'Walk this route',
} as const

// Door knocking's third state, which only exists now that the route is
// bought at the first knock rather than at create: a turf with no route yet.
// That press does something the other two do not — it plans the route, and
// asks walking or driving on the way — so it reads as starting the work
// rather than as walking a route that is already there.
export const UNROUTED_LABEL = 'Start knocking'

export const continueLabel = (
  channel: keyof typeof CONTINUE_LABELS,
  progressCount: number,
): string =>
  progressCount === 0 ? ZERO_PROGRESS_LABELS[channel] : CONTINUE_LABELS[channel]

// The canvas's `verify` footer, for a milestone-2 `draft` row: Delete (the one
// destructive act a draft has) beside the step that still stands between it
// and sending, keyed on the row's DRAFT_LABELS status. A draft with nothing
// left in the way takes the channel's own resume CTA instead, which is why
// `draftFooterAction` is handed it rather than importing gateCopy here.
export const DRAFT_FOOTER_LABELS = {
  pro: 'Upgrade to Pro',
  verification: 'Start verification',
  inReview: 'Verification in progress',
  pin: 'Enter your PIN',
  closed: DRAFT_LABELS.closed,
} as const

export const draftFooterAction = (
  label: string,
  resumeCta: string,
): { label: string; disabled: boolean } => {
  if (label === DRAFT_LABELS.inReview) {
    return { label: DRAFT_FOOTER_LABELS.inReview, disabled: true }
  }
  // The draft stays readable and deletable, but nothing moves it on.
  if (label === DRAFT_LABELS.closed) {
    return { label: DRAFT_FOOTER_LABELS.closed, disabled: true }
  }
  if (label === DRAFT_LABELS.pro) {
    return { label: DRAFT_FOOTER_LABELS.pro, disabled: false }
  }
  if (label === DRAFT_LABELS.verification) {
    return { label: DRAFT_FOOTER_LABELS.verification, disabled: false }
  }
  if (label === DRAFT_LABELS.pin) {
    return { label: DRAFT_FOOTER_LABELS.pin, disabled: false }
  }
  return { label: resumeCta, disabled: false }
}

export const AUTOMATIC_NOTE = 'This is sending automatically. No action needed.'

// The `done` mode's primary slot — the canvas's "Show results", or "Show post"
// on social. Both are exported and imported by nothing, on purpose: neither has
// anything to open. No route in the webapp renders campaign results, and the one
// place outcomes appear is a section in this drawer's own body (phone banking's
// "Results"), so the destination is the surface the button would sit on. Nothing
// records a published post URL either — social generates copy the candidate
// posts themselves, and there is no publish step to observe.
//
// They stay here rather than being deleted so whoever builds this uses the
// canvas's words instead of inventing a third phrasing, which is why the
// vocabulary is centralized at all. Do not put a disabled button behind them:
// with no outcomes data to show, the slot stays empty.
export const SHOW_RESULTS_LABEL = 'Show results'
export const SHOW_POST_LABEL = 'Show post'

// The status the candidate is reading, mapped onto the canvas's three
// lifecycle positions. Derived from the displayed label rather than from
// `status` so the footer can never contradict the badge two inches above it —
// a p2p row with a live Peerly job reads "Done" while its spine status is
// still `paid`, and offering it a scheduled campaign's actions would be
// answering a question about a different row. The statuses with no canvas
// position (Draft, In review, Denied, Pending payment) map to null, which is
// the footer's `none`: those are states this drawer has nothing to offer in.
export const lifecycleOf = (
  statusLabel: string | null,
): ListDetailsLifecycle | null =>
  statusLabel === 'Done'
    ? 'done'
    : statusLabel === 'In progress' || statusLabel === 'Sending'
      ? 'in_progress'
      : statusLabel === 'Scheduled'
        ? 'scheduled'
        : null

// The words for cancelling a paid send before it goes out, on the drawer's
// footer and the history row's menu alike.
export const CANCEL_COPY = {
  text: {
    action: 'Cancel text',
    confirmTitle: 'Cancel this text?',
    canceled: 'Text canceled.',
    error: "Couldn't cancel this text. Please try again.",
  },
  robocall: {
    action: 'Cancel robocall',
    confirmTitle: 'Cancel this robocall?',
    canceled: 'Robocall canceled.',
    error: "Couldn't cancel this robocall. Please try again.",
  },
}
