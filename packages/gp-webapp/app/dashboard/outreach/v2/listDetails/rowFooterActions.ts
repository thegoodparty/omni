import { OUTREACH_TYPES } from 'app/dashboard/outreach/constants'
import { RESUME_COPY, type ResumeChannel } from '../gate/gateCopy'
import { MANAGED_PANEL_COPY } from 'app/dashboard/contacts/citizens-panel/managedPanelCopy'
import {
  isEmailRow,
  isManagedInviteRow,
  type HistoryRow,
} from '../historyStatus.util'
import { getOutreachHistoryCopy } from '../outreachHistoryCopy'
import {
  CANCEL_COPY,
  continueLabel,
  draftFooterAction,
  lifecycleOf,
} from './footerMode'

// The channel a saved draft resumes into, read off its row.
export const resumeChannelOf = (row: HistoryRow | null): ResumeChannel =>
  isEmailRow(row)
    ? 'email'
    : row?.outreachType === OUTREACH_TYPES.robocall
      ? 'robocall'
      : row?.outreachType === OUTREACH_TYPES.socialMedia
        ? 'social'
        : row?.outreachType === OUTREACH_TYPES.nativePhoneBanking
          ? 'phone-bank'
          : row?.outreachType === OUTREACH_TYPES.nativeDoorKnocking
            ? 'door'
            : row?.outreachType === 'poll'
              ? 'poll'
              : 'sms'

// A draft's way forward, in its channel's words. The civic panel invite is
// reviewed, not scheduled.
export const draftResumeCta = (row: HistoryRow | null): string =>
  isManagedInviteRow(row)
    ? MANAGED_PANEL_COPY.reviewInvite
    : RESUME_COPY[resumeChannelOf(row)].cta

// The footer actions whose confirm or sheet lives in the details drawer. The
// row menu opens the drawer with one of these already up.
export type DrawerAction =
  | 'editMessage'
  | 'cancelSend'
  | 'markDone'
  | 'deleteDraft'
  | 'deleteList'

export type RowFooterAction =
  | { kind: 'resume'; label: string }
  | { kind: 'continueCalling'; label: string }
  | { kind: 'editInvite'; label: string }
  | { kind: DrawerAction; label: string; destructive?: boolean }

export const EDIT_MESSAGE_LABEL = 'Edit message'
export const DELETE_LABEL = 'Delete'
export const UPDATE_CARD_LABEL = 'Update card and resend'

// The actions the drawer's footer offers this row, in the drawer's words, so
// the history row's menu can offer the same ones without opening it first.
// Read off the row alone: what the drawer only learns from the detail
// (whether a text is already queued, a walk's unfinished turfs) it checks
// again when the action opens there.
export const rowFooterActions = ({
  row,
  statusLabel,
  editMessageOn,
  peopleCalled,
}: {
  row: HistoryRow
  statusLabel: string | null
  // The Win text preview and edit flag, which gates Edit message.
  editMessageOn: boolean
  // A phone banking list's calls so far, when its detail is already read.
  // Unread, the list reads as Call this list, the drawer's word for a list
  // nobody has called yet.
  peopleCalled?: number
}): RowFooterAction[] => {
  if (row.archivedAt) return []
  // The civic panel's one row: its invite can change until the day before
  // the first invites are drawn, and nothing else is done from here.
  if (row.civicPanel) {
    return row.civicPanel.editable
      ? [{ kind: 'editInvite', label: MANAGED_PANEL_COPY.editInvite }]
      : []
  }
  const type = row.outreachType
  if (row.status === 'draft') {
    const draft = draftFooterAction(statusLabel ?? '', draftResumeCta(row))
    return [
      ...(draft.disabled
        ? []
        : [{ kind: 'resume' as const, label: draft.label }]),
      { kind: 'deleteDraft', label: DELETE_LABEL, destructive: true },
    ]
  }
  if (
    type === OUTREACH_TYPES.robocall &&
    row.robocall?.settleState === 'hold_failed'
  ) {
    return [{ kind: 'resume', label: UPDATE_CARD_LABEL }]
  }
  const isSms = type === OUTREACH_TYPES.text || type === OUTREACH_TYPES.p2p
  const cancelableSms =
    isSms && row.phoneListId != null && row.status === 'pending'
  const cancelableRobocall =
    type === OUTREACH_TYPES.robocall && row.status === 'pending'
  if (cancelableSms || cancelableRobocall) {
    return [
      ...(cancelableSms && type === OUTREACH_TYPES.p2p && editMessageOn
        ? [{ kind: 'editMessage' as const, label: EDIT_MESSAGE_LABEL }]
        : []),
      {
        kind: 'cancelSend',
        label: CANCEL_COPY[cancelableRobocall ? 'robocall' : 'text'].action,
        destructive: true,
      },
    ]
  }
  const lifecycle = lifecycleOf(statusLabel)
  if (type === OUTREACH_TYPES.nativePhoneBanking) {
    if (lifecycle === 'in_progress') {
      return [
        {
          kind: 'continueCalling',
          label: continueLabel('phoneBanking', peopleCalled ?? 0),
        },
      ]
    }
    if (lifecycle === 'done') {
      return [{ kind: 'deleteList', label: DELETE_LABEL, destructive: true }]
    }
  }
  if (
    type === OUTREACH_TYPES.nativeDoorKnocking &&
    lifecycle === 'in_progress'
  ) {
    return [{ kind: 'markDone', label: getOutreachHistoryCopy(false).markDone }]
  }
  return []
}
