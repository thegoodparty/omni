import {
  createContext,
  useContext,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import type {
  OutreachCivicPanelBlock,
  OutreachRobocallDetail,
} from '@goodparty_org/contracts'

type OutreachType =
  | 'text'
  | 'doorKnocking'
  | 'nativeDoorKnocking'
  | 'phoneBanking'
  | 'nativePhoneBanking'
  | 'socialMedia'
  | 'robocall'
  | 'p2p'
  | 'poll'
type OutreachStatus =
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

export interface Outreach {
  id: number
  createdAt?: Date | string
  updatedAt?: Date | string
  campaignId?: number | null
  outreachType?: OutreachType
  projectId?: string | null
  name?: string | null
  status?: OutreachStatus | null
  error?: string | null
  audienceRequest?: string | null
  script?: string | null
  message?: string | null
  date?: Date | string | null
  // The local day a text goes out (yyyy-MM-dd). A Serve text carries its day
  // only here, with `date` null.
  scheduledLocalDate?: string | null
  // The day a Serve text really went out, when staff or the results upload
  // recorded it. Read ahead of scheduledLocalDate and the first reply.
  sentOn?: string | null
  // When the send's first reply came in: a send is never shown as going out
  // after it.
  firstReplyAt?: Date | string | null
  imageUrl?: string | null
  voterFileFilterId?: number | null
  // Set on a priority text's follow-up: the first text it was bought with.
  roundOneOutreachId?: number | null
  canceledBy?: string | null
  // Rides the row for a follow-up, whose list reads as picked or not.
  voterFileFilter?: {
    sampleSize?: number | null
    sampledAt?: Date | string | null
  } | null
  // The frozen route a nativeDoorKnocking envelope belongs to (unique on the
  // Prisma model). It has always ridden the list payload — `findByCampaignId`
  // selects the whole row — and is declared here because it is the only join
  // key between a walk's two archive flags; see `native/turfLifecycle.ts`.
  doorKnockingRouteId?: number | null
  phoneListId?: number | null
  identityId?: string | null
  didState?: string | null
  title?: string | null
  billableTextCount?: number | null
  textCount?: number | null
  // A saved draft's list size when it was saved; null on everything else.
  plannedRecipientCount?: number | null
  // A paid draft's planned send time; null on everything else.
  plannedSendAt?: Date | string | null
  // A saved flow's state; the civic panel invite's is `managed_invite`.
  draftState?: { channel: string } | null
  // Present on the managed civic panel's one row: every wave of its invite,
  // read as one campaign. Its status and date come from here, not the row.
  civicPanel?: OutreachCivicPanelBlock
  archivedAt?: Date | string | null
  // For a door-knocking sibling: the id of the anchor Outreach whose
  // campaign it belongs to. Null on an anchor and on every non-door-knocking
  // row. Rides the row because the history table collapses siblings into
  // their anchor server-side — the collapsed row IS the anchor and carries
  // this null, but a deep-linked sibling arrives with the anchor id here.
  campaignOutreachId?: number | null
  // How many turfs the door-knocking campaign this row anchors currently
  // holds. Server-side rollup, present on door-knocking rows only; every
  // other channel is `1` (a campaign of one). Read by the history table's
  // "N turfs" badge and by the drawer's siblings section.
  turfCount?: number
  // Present on a robocall row: the recording, caller-ID number and landline
  // count the send was priced with, plus the satellite's settleState. A
  // `hold_failed` settleState flags a payment that didn't go through, which
  // the candidate updates their card and resends from (reusing these fields).
  robocall?: OutreachRobocallDetail
  // Present on an email row: a non-null pauseReason means the send is paused
  // (staff or an auto-pause), which the history reads as Paused.
  email?: { pauseReason: string | null }
}

// The setter takes an updater too, so a write that lands after an await
// applies to the list as it is then, not as it was when the press happened.
type OutreachContextValue = [Outreach[], Dispatch<SetStateAction<Outreach[]>>]

export const outreachContext = createContext<OutreachContextValue>([
  [],
  () => [],
])

interface OutreachProviderProps {
  initValue?: Outreach[]
  children: ReactNode
}

export const OutreachProvider = ({
  initValue = [],
  children,
}: OutreachProviderProps): React.JSX.Element => {
  const [outreaches, setOutreaches] = useState<Outreach[]>(initValue)

  return (
    <outreachContext.Provider value={[outreaches, setOutreaches]}>
      {children}
    </outreachContext.Provider>
  )
}

export const useOutreach = (): OutreachContextValue =>
  useContext(outreachContext)
