import { CHANNEL_FANOUT } from '@goodparty_org/contracts'
import type {
  CampaignStrategyPhaseKey,
  TaskChannel,
} from '@goodparty_org/contracts'

// The analytics channel vocabulary is the campaign tracker's `TaskChannel`,
// not `OutreachType`, so an outreach event and a tracker task can be joined on
// one value. The two vocabularies differ in five places and this map is the
// whole cross-walk: `p2p` and `poll` are text sends, the two `native*` types
// collapse onto the channel they are a surface of, and `events` is singular in
// the contract.
//
// Pre-cutover rows carry the un-normalized `OutreachType` spellings; see
// `docs/features/voter-outreach-analytics.md` for the cutover date.
const OUTREACH_TYPE_TO_CHANNEL: Record<string, TaskChannel> = {
  text: 'text',
  p2p: 'text',
  robocall: 'robocall',
  doorKnocking: 'doorKnocking',
  nativeDoorKnocking: 'doorKnocking',
  phoneBanking: 'phoneBanking',
  nativePhoneBanking: 'phoneBanking',
  socialMedia: 'socialMedia',
  directMail: 'directMail',
  email: 'email',
  events: 'event',
  // The flow shell, the audience hook and the gate each named the channels
  // themselves before this vocabulary existed, so a text send had four
  // spellings across two properties and social had two. These fold those in:
  // every surface can keep its own prop type and still report one `medium`.
  sms: 'text',
  texting: 'text',
  social: 'socialMedia',
  door: 'doorKnocking',
  'phone-bank': 'phoneBanking',
  'Phone Banking': 'phoneBanking',
  // A Serve poll is an SMS send, so it counts wherever a text does. The
  // `outreachType: 'poll'` property is what tells it apart from a plain text.
  poll: 'text',
}

export const outreachChannel = (type: string): TaskChannel =>
  OUTREACH_TYPE_TO_CHANNEL[type] ?? 'general'

export type OutreachProduct = 'win' | 'serve'

// Which product an outreach event happened in. Door knocking, phone banking,
// social and SMS all run on both surfaces from the same components, so this is
// a PROPERTY rather than a second event name: one `Outreach - ...` event per
// thing, cut by product where a chart needs it. The two-name alternative
// doubled the taxonomy and made every cross-product total a union, which is
// the same shape that let the per-channel Complete events go dark one at a
// time. See docs/features/voter-outreach-analytics.md.
export const outreachProduct = (isServe: boolean): OutreachProduct =>
  isServe ? 'serve' : 'win'

// Where a tracker task launched the outreach. Both halves travel together or
// not at all — a phase without the task it came from names nothing joinable.
export interface OutreachTrackerOrigin {
  trackerTaskId: string
  phase: CampaignStrategyPhaseKey
}

// Where an outreach flow was opened from: a hub tile, a saved draft, or the
// surface a compose link was pressed on. Carried on the flow's stage events
// and, at the Pro gate, on `Pro Upgrade - Flow Started`.
export type OutreachFlowSource =
  | 'outreach_page'
  | 'draft'
  | 'campaign_plan'
  | 'campaign_manager'
  | 'voter_data'
  | 'navigation'
  | 'door_knocking_page'
  | 'deep_link'
  // Copied from a row in the outreach history (its Duplicate action).
  | 'duplicate'

// Which agent surface launched the outreach, when one did: a priority card
// that answered Get answers, any other priority card, or a card in the
// Chief of Staff or Campaign Manager chat. Omitted when the
// official started the outreach themselves. Analytics only: it never rides on
// a server payload.
export type OutreachLaunchSource =
  | 'expand_panel'
  | 'priorities'
  | 'chief_of_staff'
  | 'campaign_manager'

// Door knocking and phone banking complete on another page, often days after
// the list was made, so the launch source is kept by list in this browser.
// A list finished on another device reports no launch source.
const LAUNCH_SOURCE_PREFIX = 'outreach-launch-source:'
const LAUNCH_SOURCES: readonly OutreachLaunchSource[] = [
  'expand_panel',
  'priorities',
  'chief_of_staff',
  'campaign_manager',
]

export const rememberLaunchSource = (
  channel: TaskChannel,
  listId: number,
  launchSource: OutreachLaunchSource | undefined,
): void => {
  if (!launchSource) return
  try {
    window.localStorage.setItem(
      `${LAUNCH_SOURCE_PREFIX}${channel}:${listId}`,
      launchSource,
    )
  } catch {
    // Without storage the completion reports no launch source.
  }
}

export const recalledLaunchSource = (
  channel: TaskChannel,
  listId: number,
): OutreachLaunchSource | undefined => {
  try {
    const stored = window.localStorage.getItem(
      `${LAUNCH_SOURCE_PREFIX}${channel}:${listId}`,
    )
    return LAUNCH_SOURCES.find((source) => source === stored)
  } catch {
    return undefined
  }
}

export interface OutreachEventInput {
  channel: TaskChannel
  // Which product the event happened in. Required rather than defaulted: a
  // shared surface that forgot to pass it would silently report every Serve
  // campaign as Win, which is the failure this property exists to prevent.
  isServe: boolean
  // People this outreach reached. Omitted entirely on a channel with no
  // recipient count (social) — never sent as 0, which would read as a send
  // that reached nobody.
  recipientCount?: number
  // The scheduled or actual send date, NOT the event timestamp: a paid send is
  // scheduled days ahead of the click that bought it.
  sendDate?: string | Date | null
  // Dollars actually paid. Omitted on a free channel rather than sent as 0, so
  // an average spend per campaign is not diluted by the free ones.
  price?: number
  outreachCampaignId?: number
  // The name the candidate gave this campaign. Carried through from the
  // pre-consolidation schema, where the one call site sent the literal string
  // `'null'`. Omitted when there is no name rather than sent empty — a manual
  // log records work done offline and names nothing.
  campaignName?: string | null
  // The parent list a one-to-one channel's contacts roll up to: the turf for
  // door knocking, the call list for phone banking. The envelope id is not
  // reachable client-side on either surface.
  listId?: number
  audienceSource?: string
  tracker?: OutreachTrackerOrigin
  // What the send is for, where the flow knows it (Serve's purpose picker:
  // a civic panel invite, a report back, ...).
  purpose?: string
  // The priority a chat card's send answers, so a priority's asks can be
  // counted without joining on the outreach.
  priorityId?: string
  // Serve texts only: whether the send asks people to join the civic panel.
  asksToJoinCivicPanel?: boolean
  // Whether the audience can only hold civic panel members.
  sentToCivicPanel?: boolean
  launchSource?: OutreachLaunchSource
  // Set only when a send is a kind of outreach that rides on another channel's
  // `medium`: a poll reports `medium: text`. Omitted for every plain send.
  outreachType?: 'poll'
}

// A Date is reduced to its LOCAL calendar day, never `toISOString()`'s UTC
// one. Door knocking, phone banking and the manual logs all pass `new Date()`
// at the moment of completion, and an evening in any US timezone is already
// tomorrow in UTC — so a walk finished at 8pm on the 29th reported the 30th.
// A string is passed through: every caller that has one has already formatted
// the day it means (Serve SMS formats its local date precisely to avoid this),
// and re-parsing it here would put the same shift back.
const toSendDate = (value: string | Date): string => {
  if (typeof value === 'string') return value.slice(0, 10)
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${value.getFullYear()}-${month}-${day}`
}

/**
 * The shared payload for `Outreach - Campaign Completed` and
 * `Outreach - Campaign Created`, and the channel/fanout pair the two
 * one-to-one contact events carry.
 *
 * Every optional property is OMITTED rather than nulled, because an absent
 * property and a zero mean different things on every one of them. Schema and
 * rationale: `docs/features/voter-outreach-analytics.md`.
 */
export const outreachEventProps = (
  input: OutreachEventInput,
): Record<string, string | number | boolean> => ({
  medium: input.channel,
  fanout: CHANNEL_FANOUT[input.channel],
  product: outreachProduct(input.isServe),
  // `voterContacts` is `recipientCount` under the name the retired per-channel
  // Complete events used. Kept so a chart built on the old property survives
  // the cutover, and mirrored exactly — including the omission on social —
  // rather than resurrected with the hardcoded 0 it used to carry.
  ...(input.recipientCount !== undefined
    ? {
        recipientCount: input.recipientCount,
        voterContacts: input.recipientCount,
      }
    : {}),
  ...(input.sendDate ? { sendDate: toSendDate(input.sendDate) } : {}),
  ...(input.price !== undefined ? { price: input.price } : {}),
  ...(input.outreachCampaignId !== undefined
    ? { outreachCampaignId: input.outreachCampaignId }
    : {}),
  ...(input.listId !== undefined ? { listId: input.listId } : {}),
  ...(input.campaignName ? { campaignName: input.campaignName } : {}),
  ...(input.audienceSource ? { audienceSource: input.audienceSource } : {}),
  ...(input.tracker
    ? { trackerTaskId: input.tracker.trackerTaskId, phase: input.tracker.phase }
    : {}),
  ...(input.purpose ? { purpose: input.purpose } : {}),
  ...(input.priorityId ? { priorityId: input.priorityId } : {}),
  ...(input.asksToJoinCivicPanel !== undefined
    ? { asksToJoinCivicPanel: input.asksToJoinCivicPanel }
    : {}),
  ...(input.sentToCivicPanel !== undefined
    ? { sentToCivicPanel: input.sentToCivicPanel }
    : {}),
  ...(input.launchSource ? { launchSource: input.launchSource } : {}),
  ...(input.outreachType ? { outreachType: input.outreachType } : {}),
})
