import { describe, expect, it } from 'vitest'
import type { HistoryRow } from '../historyStatus.util'
import { rowFooterActions } from './rowFooterActions'

const row = (overrides: Partial<HistoryRow>): HistoryRow => ({
  id: 1,
  name: 'Early voting reminder',
  ...overrides,
})

const actions = (
  overrides: Partial<HistoryRow>,
  statusLabel: string | null,
  extra: { editMessageOn?: boolean; peopleCalled?: number } = {},
) =>
  rowFooterActions({
    row: row(overrides),
    statusLabel,
    editMessageOn: extra.editMessageOn ?? false,
    peopleCalled: extra.peopleCalled,
  }).map((a) => `${a.kind}: ${a.label}`)

describe('rowFooterActions', () => {
  it('offers a draft its way forward, named for what is in the way, then Delete', () => {
    expect(
      actions({ outreachType: 'p2p', status: 'draft' }, 'Pro needed'),
    ).toEqual(['resume: Upgrade to Pro', 'deleteDraft: Delete'])
    expect(actions({ outreachType: 'p2p', status: 'draft' }, 'Draft')).toEqual([
      'resume: Schedule text',
      'deleteDraft: Delete',
    ])
    expect(
      actions({ outreachType: 'robocall', status: 'draft' }, 'Draft'),
    ).toEqual(['resume: Schedule robocall', 'deleteDraft: Delete'])
    expect(
      actions({ outreachType: 'nativeDoorKnocking', status: 'draft' }, 'Draft'),
    ).toEqual(['resume: Finish outreach', 'deleteDraft: Delete'])
  })

  it('offers only Delete on a draft nothing can move on', () => {
    expect(
      actions(
        { outreachType: 'p2p', status: 'draft' },
        'Verification in review',
      ),
    ).toEqual(['deleteDraft: Delete'])
  })

  it('offers a payment-failed robocall its resend', () => {
    expect(
      actions(
        {
          outreachType: 'robocall',
          status: 'pending_payment',
          robocall: {
            audioKey: 'a',
            callbackNumber: '+12025550147',
            billableCount: null,
            settleState: 'hold_failed',
          },
        },
        'Payment failed',
      ),
    ).toEqual(['resume: Update card and resend'])
  })

  it('offers a scheduled paid text Edit message and Cancel text', () => {
    const scheduled = {
      outreachType: 'p2p' as const,
      status: 'pending' as const,
      phoneListId: 5,
    }
    expect(actions(scheduled, 'Scheduled', { editMessageOn: true })).toEqual([
      'editMessage: Edit message',
      'cancelSend: Cancel text',
    ])
    expect(actions(scheduled, 'Scheduled')).toEqual(['cancelSend: Cancel text'])
  })

  it('offers a scheduled robocall Cancel robocall', () => {
    expect(
      actions({ outreachType: 'robocall', status: 'pending' }, 'Scheduled'),
    ).toEqual(['cancelSend: Cancel robocall'])
  })

  it('names a phone banking list by whether anyone has been called', () => {
    const live = {
      outreachType: 'nativePhoneBanking' as const,
      status: 'in_progress' as const,
    }
    expect(actions(live, 'In progress', { peopleCalled: 0 })).toEqual([
      'continueCalling: Call this list',
    ])
    expect(actions(live, 'In progress', { peopleCalled: 3 })).toEqual([
      'continueCalling: Continue calling',
    ])
    expect(actions(live, 'In progress')).toEqual([
      'continueCalling: Call this list',
    ])
    expect(
      actions(
        { outreachType: 'nativePhoneBanking', status: 'completed' },
        'Done',
      ),
    ).toEqual(['deleteList: Delete'])
  })

  it('offers a live door knocking campaign Mark outreach done', () => {
    expect(
      actions(
        { outreachType: 'nativeDoorKnocking', status: 'in_progress' },
        'In progress',
      ),
    ).toEqual(['markDone: Mark outreach done'])
  })

  it('offers nothing on a finished text or an archived row', () => {
    expect(
      actions({ outreachType: 'p2p', status: 'completed' }, 'Done'),
    ).toEqual([])
    expect(
      actions(
        {
          outreachType: 'p2p',
          status: 'draft',
          archivedAt: '2026-12-01T00:00:00Z',
        },
        'Draft',
      ),
    ).toEqual([])
  })

  it('offers the civic panel row Edit invite only while it can change', () => {
    const panel = {
      status: 'building' as const,
      wavesSent: 0,
      firstSendDate: '2027-01-06',
      editableUntil: '2027-01-04',
    }
    const panelRow = {
      outreachType: 'text' as const,
      status: 'pending' as const,
    }
    expect(
      actions(
        { ...panelRow, civicPanel: { ...panel, editable: true } },
        'Scheduled',
      ),
    ).toEqual(['editInvite: Edit invite'])
    expect(
      actions(
        { ...panelRow, civicPanel: { ...panel, editable: false } },
        'Scheduled',
      ),
    ).toEqual([])
  })
})
