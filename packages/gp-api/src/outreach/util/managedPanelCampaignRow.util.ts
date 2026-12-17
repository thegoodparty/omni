import { addDays, format, parseISO } from 'date-fns'
import {
  ManagedCivicPanelStatus,
  OutreachStatus,
  OutreachType,
  Prisma,
} from '@/generated/prisma'
import { managedStartIsLater } from '../services/outreachServeSmsCreate.service'

export const MANAGED_PANEL_CAMPAIGN_ROW_NAME = 'Civic panel invite'

// The row a managed civic panel shows as in the official's outreach
// history. `pending` with no date, list or count, so no send path, sweep or
// funding check reads it as a text to deliver.
export const managedPanelCampaignRowData = (
  organizationSlug: string,
  inviteMessage: string,
) => ({
  campaignId: null,
  organizationSlug,
  outreachType: OutreachType.text,
  status: OutreachStatus.pending,
  name: MANAGED_PANEL_CAMPAIGN_ROW_NAME,
  message: inviteMessage,
  asksToJoinCivicPanel: true,
  offersCivicPanelLeave: false,
})

// Every wave is one campaign to the official, so the outreach history keeps
// the panel's row and leaves out each wave's send and the confirmation text.
export const notAManagedPanelSend: Prisma.OutreachWhereInput = {
  managedPanelWaveId: null,
  managedPanelConfirmationForId: null,
}

// The official can change the invite until the day before the first
// invites go out, the day the wave job draws the first wave, and never once
// a wave exists. A panel approved before it could choose a day has no such
// day, so it locks with its first wave.
export const managedPanelInviteEditable = (
  panel: {
    status: ManagedCivicPanelStatus
    firstSendDate: string | null
    wavesDrawn: number
  },
  now: Date,
): boolean =>
  (panel.status === ManagedCivicPanelStatus.building ||
    panel.status === ManagedCivicPanelStatus.paused) &&
  panel.wavesDrawn === 0 &&
  (panel.firstSendDate === null ||
    managedStartIsLater(panel.firstSendDate, now))

// The last day the invite can be changed (yyyy-MM-dd): two days before the
// first send, since the draw starts the day before it.
export const managedPanelInviteEditableUntil = (
  firstSendDate: string | null,
): string | null =>
  firstSendDate === null
    ? null
    : format(addDays(parseISO(firstSendDate), -2), 'yyyy-MM-dd')
