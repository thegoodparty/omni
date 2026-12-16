import type { ReactNode } from 'react'
import type {
  ActivityConditionAction,
  OutreachType,
  PeopleFilters,
  SupportStatusRollup,
  VotedStatus,
} from '@goodparty_org/contracts'
import { DoorOpenIcon, MessageSquareMoreIcon, PhoneIcon } from '@styleguide'
import { getImportContactsCopy } from '../import/importContactsCopy'

// Channels the list-wizard activity branch exposes (ENG-10708 locked design,
// 2026-07-16 revision). Mirrors the ContactInteraction* channel models —
// p2p shares text's model but isn't offered as its own channel here.
export type ActivityConditionChannel = Extract<
  OutreachType,
  'text' | 'doorKnocking' | 'robocall' | 'phoneBanking'
>

// The exact shape gp-api's activityConditionSchema validates
// (src/shared/schemas/activityCondition.schema.ts) — outreachId null means
// "any campaign of this channel".
export interface ActivityConditionInput {
  outreachType: ActivityConditionChannel
  outreachId: number | null
  actions: ActivityConditionAction[]
}

export const ACTIVITY_CONDITION_CHANNELS: {
  value: ActivityConditionChannel
  label: string
  anyLabel: string
  icon: ReactNode
}[] = [
  {
    value: 'text',
    label: 'Text',
    anyLabel: 'Any text',
    icon: <MessageSquareMoreIcon size={16} />,
  },
  {
    value: 'doorKnocking',
    label: 'Door Knocking',
    anyLabel: 'Any door knocking',
    icon: <DoorOpenIcon size={16} />,
  },
  {
    value: 'robocall',
    label: 'Robocall',
    anyLabel: 'Any robocall',
    icon: <PhoneIcon size={16} />,
  },
  {
    value: 'phoneBanking',
    label: 'Phone Banking',
    anyLabel: 'Any phone banking',
    icon: <PhoneIcon size={16} />,
  },
]

// Channels the list-wizard actually offers as a selectable "Previous activity"
// filter. Robocall is hidden here: under the new robocall billing model we no
// longer record per-contact ContactInteractionRobocall rows, so a
// "robocalled" activity filter would match nobody. It stays in
// ACTIVITY_CONDITION_CHANNELS above so a list saved before this change still
// describes itself (ListFilterSummary reads the full list). Restore robocall
// to this set when per-contact robocall results return via the BigQuery route.
export const SELECTABLE_ACTIVITY_CONDITION_CHANNELS =
  ACTIVITY_CONDITION_CHANNELS.filter((channel) => channel.value !== 'robocall')

// Per-channel outcome vocabulary. Mirrors gp-api's
// ACTIVITY_CONDITION_CHANNEL_ACTIONS (src/shared/schemas/activityCondition.schema.ts)
// by hand — that map isn't exported through @goodparty_org/contracts, and its
// own comment names this file as the frontend side that has to stay in
// lockstep with it.
export const ACTIVITY_CONDITION_CHANNEL_ACTIONS: Record<
  ActivityConditionChannel,
  readonly ActivityConditionAction[]
> = {
  text: ['responded', 'no_response', 'opted_out'],
  doorKnocking: [
    'answered',
    'not_home',
    'refused_to_engage',
    'support_yes',
    'support_unsure',
    'support_no',
  ],
  robocall: ['answered', 'voicemail_left', 'no_answer'],
  phoneBanking: [
    'answered',
    'no_answer',
    'voicemail',
    'wrong_number',
    'refused',
    'disconnected',
    'hung_up',
    'support_yes',
    'support_unsure',
    'support_no',
  ],
}

export const ACTIVITY_CONDITION_ACTION_LABELS: Record<
  ActivityConditionAction,
  string
> = {
  responded: 'Responded',
  no_response: 'No Response',
  opted_out: 'Opted Out',
  answered: 'Answered',
  not_home: 'Not Home',
  refused_to_engage: 'Refused to Engage',
  support_yes: 'Support: Yes',
  support_unsure: 'Support: Unsure',
  support_no: 'Support: No',
  voicemail_left: 'Voicemail Left',
  no_answer: 'No Answer',
  voicemail: 'Voicemail',
  wrong_number: 'Wrong Number',
  refused: 'Refused',
  disconnected: 'Disconnected',
  hung_up: 'Hung Up',
}

// Door-knock interactions carry no outreach linkage at all — gp-api rejects
// an outreachId on a doorKnocking condition (voterFileFilter.service.ts's
// validateActivityConditions), so the specific-campaign select never renders
// for that channel. Phone banking DOES support a specific campaign
// (ENG-10935): it resolves via a phoneBankingListId subquery instead of a
// direct outreachId column, so it's no longer in this set.
export const CHANNELS_WITHOUT_CAMPAIGN_PICKER =
  new Set<ActivityConditionChannel>(['doorKnocking'])

// All five SupportStatusRollup values (ENG-10837 — product decision
// 2026-07-28 to match the profile vocabulary). refused only ever comes from a
// manual override (gp-api's SupportStatusService.personIdsByEffectiveStatus
// resolves overrides alongside derivation), so filtering on it matches nobody
// until a person has been manually set; undecided also derives from an
// `unsure` answer at the door or on a call.
// This is the single source for both the wizard's pills (VoterFileStep) and
// the saved-list summary labels (ListFilterSummary) — don't duplicate.
export const SUPPORT_STATUS_OPTIONS: {
  value: SupportStatusRollup
  label: string
}[] = [
  { value: 'supporter', label: 'Supporter' },
  { value: 'non_supporter', label: 'Non-supporter' },
  { value: 'undecided', label: 'Undecided' },
  { value: 'refused', label: 'Refused' },
  { value: 'unknown', label: 'Support Unknown' },
]

// "Voted in election" (Win only). Yes is a voter L2 reports as voting early
// or by mail, or whose latest will-vote answer this election is Already
// voted; No/Unknown is everyone else, including people never asked. Same
// single-source rule as above.
export const VOTED_STATUS_OPTIONS: {
  value: VotedStatus
  label: string
}[] = [
  { value: 'already_voted', label: 'Yes' },
  { value: 'unknown', label: 'No/Unknown' },
]

export type PeopleFilterSource = NonNullable<PeopleFilters['source']>[number]

// "Source": the voter file, or the new contacts an import added that we
// couldn't match to a voter. Same single-source rule as above.
export const SOURCE_OPTIONS: {
  value: PeopleFilterSource
  label: string
}[] = [
  { value: 'voterFile', label: 'Voter file' },
  { value: 'imported', label: 'Imported' },
]

// Serve's own Source value: a person who signed themselves up for the office's
// civic panel. Offered only where it can be true (the office has residents),
// so it is a separate list rather than one more pill in a group that renders
// on both products. The label is the same string the record's badge reads, so
// one phrase covers the picker, a list's summary and the record.
export const RESIDENT_SOURCE_OPTIONS: typeof SOURCE_OPTIONS = [
  {
    value: 'residentSignup',
    label: getImportContactsCopy(false).person.signedUpThemselves,
  },
]
