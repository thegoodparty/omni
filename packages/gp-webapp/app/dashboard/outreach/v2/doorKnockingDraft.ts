import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { outreachEventProps } from 'app/dashboard/outreach/util/outreachAnalytics'
import type { HistoryRow } from './historyStatus.util'

// A saved door knocking draft reopens on the door knocking page, which owns
// the map its turfs are drawn on. The hub and the Serve page link there
// rather than mounting the flow themselves.
export const doorKnockingDraftHref = (id: number): string =>
  `/dashboard/door-knocking?draftId=${id}`

export const trackDoorKnockingDraftResumed = (
  row: HistoryRow,
  isServe: boolean,
): void => {
  void trackEvent(EVENTS.Outreach.Draft.Resumed, {
    ...outreachEventProps({
      channel: 'doorKnocking',
      isServe,
      outreachCampaignId: row.id,
      ...(row.name ? { campaignName: row.name } : {}),
    }),
    channel: 'door',
    source: 'row',
  })
}
