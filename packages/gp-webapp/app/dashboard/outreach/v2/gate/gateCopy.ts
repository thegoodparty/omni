import {
  SEE_ALL_PLANS_LABEL,
  type PlanPitch,
} from 'app/dashboard/shared/plan/planPitch'
import { SMS_CUTOFF_COPY } from 'app/dashboard/campaign-verification/verificationCopy'

// Shared copy for the Pro-and-verification "gate" that blocks an outreach
// channel until the candidate upgrades (and, for texting, also verifies their
// campaign). Verbatim from the 2026-09-21 design export; do not rewrite the
// strings. The gate screens, the explainer modal and the wizard's
// interstitial all read from here, so a channel reads the same words wherever
// it is stopped.
export type GateChannel = 'sms' | 'robocall' | 'door' | 'phone-bank'

export const GATE_NOUN: Record<GateChannel, string> = {
  sms: 'text',
  robocall: 'call',
  door: 'list',
  'phone-bank': 'call list',
}

export const PRO_COPY: Record<
  GateChannel,
  { headline: string; bullets: [string, string, string] }
> = {
  sms: {
    headline: 'Unlock SMS and target mobile phone numbers',
    bullets: [
      '$10 per month, cancel anytime',
      'Your message, delivered to every voter you picked',
      'Scheduled for the day and time you choose',
    ],
  },
  robocall: {
    headline: 'Unlock robocalls and target voters with landlines',
    bullets: [
      '$10 per month, cancel anytime',
      'Your recording, delivered to every voter you picked',
      'Scheduled for the day and time you choose',
    ],
  },
  door: {
    headline: 'Unlock door knocking and meet voters at home',
    bullets: [
      '$10 per month, cancel anytime',
      'Addresses, routes and voter details, mapped for you',
      'Turf you can split across your volunteers',
    ],
  },
  'phone-bank': {
    headline: 'Unlock phone banking and talk to voters one by one',
    bullets: [
      '$10 per month, cancel anytime',
      'Voter phone numbers, and a call list to work through',
      'A script for every call, and a place to log the answer',
    ],
  },
}

// Voter data (the CRM) is walled like a channel but sends nothing, so it has
// a pitch panel and no noun, resume step or verification card. Opponent
// research (Know Your Opponent) is walled the same way.
export type PitchChannel = GateChannel | 'voter-data' | 'general' | 'opponent'

export const VOTER_DATA_PRO_COPY: {
  headline: string
  bullets: [string, string, string]
} = {
  headline: 'Unlock voter data and build targeted lists',
  bullets: [
    '$10 per month, cancel anytime',
    'Voter names, addresses and phone numbers',
    'Lists ready for texts, robocalls and door knocking',
  ],
}

export const voterDataGateTitle = (planName: string): string =>
  `Join ${planName} to unlock voter data`

// Know Your Opponent's free preview. The two rows claim only what the Pro
// report renders today (race-opponent/AGENTS.md): change one when the report
// changes, or the pitch sells a section the report no longer has.
export const OPPONENT_PRO_COPY: {
  headline: string
  bullets: [string, string, string]
} = {
  headline: 'Unlock opponent research with Pro',
  bullets: [
    '$10 per month, cancel anytime',
    'A sourced brief on every opponent in your race',
    'Know who to spend against and who to ignore',
  ],
}

// What opened the opponent gate. The title repeats the button, as the
// outreach explainer titles do; the pitch card is the same for all three.
export type OpponentGateTrigger = 'brief' | 'standout' | 'research'

export const opponentGateTitle = (
  trigger: OpponentGateTrigger,
  planName: string,
): string =>
  trigger === 'brief'
    ? `Join ${planName} to read their brief`
    : trigger === 'standout'
      ? `Join ${planName} to see ways to stand out`
      : `Join ${planName} to research your race`

// The session-count auto-popup (ProUpgradePrompt) stands in front of no
// feature, so it sells Pro as a whole: voter data and every channel.
export const GENERAL_PRO_COPY: {
  headline: string
  bullets: [string, string, string]
} = {
  headline: 'Unlock voter data and outreach tools',
  bullets: [
    '$10 per month, cancel anytime',
    'Voter names, addresses and phone numbers',
    'Texts, robocalls, phone banking and door knocking',
  ],
}

export const GENERAL_PRO_COPY_SMS_CLOSED: {
  headline: string
  bullets: [string, string, string]
} = {
  headline: GENERAL_PRO_COPY.headline,
  bullets: [
    GENERAL_PRO_COPY.bullets[0],
    GENERAL_PRO_COPY.bullets[1],
    'Robocalls, phone banking and door knocking',
  ],
}

export const generalGateTitle = (planName: string): string =>
  `Join ${planName} to reach your voters`

// The sms pitch once texting has closed for the race: Pro can no longer
// unlock texting, so it sells the channels that still reach voters.
export const PRO_COPY_SMS_CLOSED: {
  headline: string
  bullets: [string, string, string]
} = {
  headline: 'Unlock voter data, robocalls and door knocking',
  bullets: [
    '$10 per month, cancel anytime',
    'Voter data to find the voters who matter most',
    'Robocalls, phone banking and door knocking',
  ],
}

// The collapsible verification card inside ProPitchPanel (design:
// proPitchPanel). Texting is the only channel the carriers gate, so this is
// the only channel that shows it.
export const PITCH_PANEL_COPY = {
  verifyTitle: 'Campaign verification included',
  verifyBody:
    'Phone carriers verify every candidate before sending their messages.',
  verifyRows: [
    'We register your campaign',
    'You receive a PIN to verify your identity',
    'Start sending texts once approved',
  ],
  verifyFeePill: 'We cover the $120 registration fee',
}

export const INTERSTITIAL_COPY = {
  cta: 'Join Pro',
  dismiss: 'Maybe later',
}

// Flag on (win_per_campaign_pricing): the plan name and price come from the
// PlanPitch, never literals. Flag off keeps the strings above. The dialog is
// dismissed with its X only, so there is no "Maybe later" here, and "See all
// plans" is its own stacked button under the CTA. The title is the channel's
// own explainer title, so the pitch reads like the button that opened it.
export const planInterstitialCopy = (
  pitch: PlanPitch,
  channel: GateChannel,
): { title: string; cta: string; seeAllPlans: string } => ({
  title: EXPLAINER_COPY.titleFree(channel, pitch.name),
  cta: `Join ${pitch.name} for ${pitch.price}`,
  seeAllPlans: SEE_ALL_PLANS_LABEL,
})

export const planPriceBullet = (pitch: PlanPitch): string =>
  `Pay ${pitch.price} once for your plan, good for your whole campaign`

export const planCreditBullet = (pitch: PlanPitch): string =>
  `${pitch.credit} outreach credit to get started`

// The grey pill on the credit row: the credit is a bonus on top of the plan.
export const PLAN_BONUS_PILL = 'Bonus'

// Flag on, a pitch has four rows: the plan's price line, the channel's two
// own bullets, and the credit bonus.
export interface PlanGateCopy {
  headline: string
  bullets: [string, string, string, string]
}

// The pitch's first bullet is the price line and a fourth is the credit
// bonus; flag on swaps the first and adds the last.
export const withPlanPriceBullet = (
  copy: { headline: string; bullets: [string, string, string] },
  pitch: PlanPitch,
): PlanGateCopy => ({
  headline: copy.headline,
  bullets: [
    planPriceBullet(pitch),
    copy.bullets[1],
    copy.bullets[2],
    planCreditBullet(pitch),
  ],
})

// A channel a saved draft resumes into. Email, social and polls have no gate
// of their own, but their drafts take the same way back.
export type ResumeChannel = GateChannel | 'email' | 'social' | 'poll'

// Post-upgrade resume copy (design: sgNextNoun / sgNextLine / proResumeCta).
export const RESUME_COPY: Record<
  ResumeChannel,
  { nextNoun: string; nextLine: string; cta: string }
> = {
  sms: {
    nextNoun: 'schedule your text',
    nextLine: 'Pick a date and time, then review and send.',
    cta: 'Schedule text',
  },
  robocall: {
    nextNoun: 'schedule your robocall',
    nextLine: 'Pick a date and time, review the cost, and pay for the calls.',
    cta: 'Schedule robocall',
  },
  email: {
    nextNoun: 'schedule your email',
    nextLine: 'Pick a date and time, then review and send.',
    cta: 'Schedule email',
  },
  door: {
    nextNoun: 'finish your outreach',
    nextLine: 'Draw your turfs, then create your outreach.',
    cta: 'Finish outreach',
  },
  'phone-bank': {
    nextNoun: 'download your call list',
    nextLine: 'Download your call list, then start calling.',
    cta: 'Finish outreach',
  },
  social: {
    nextNoun: 'finish your post',
    nextLine: 'Pick where to share it, then copy your posts.',
    cta: 'Finish post',
  },
  poll: {
    nextNoun: 'schedule your poll',
    nextLine: 'Pick a date, then review and pay.',
    cta: 'Schedule poll',
  },
}

// The gated review step's primary button, by what still stands in the way
// (design: the sms review CTA reads "Save draft" before Pro and "Start
// verification" once Pro but not yet cleared). The keys are spelled out
// rather than imported from useOutreachGate's GateRequirement so this file
// keeps no dependency on the hook; indexing it with a requirement is what
// catches drift.
export const REVIEW_GATE_CTA: Record<
  'pro' | 'verify' | 'in_review' | 'pin' | 'closed',
  string
> = {
  pro: 'Save draft',
  verify: 'Start verification',
  in_review: 'Save draft',
  pin: 'Enter your PIN',
  closed: SMS_CUTOFF_COPY.closedLabel,
}

// Flag on, a free campaign's review button names what it does: it saves the
// draft and opens the Pro gate over the review.
export const planReviewGateCta = (pitch: PlanPitch): string =>
  `Join ${pitch.name} to send`

// The same button on the list channels, which name what Pro unlocks the way
// their explainer titles do.
export const planListGateCta = (
  channel: Extract<GateChannel, 'door' | 'phone-bank'>,
  pitch: PlanPitch,
): string =>
  channel === 'door'
    ? `Join ${pitch.name} to start knocking`
    : `Join ${pitch.name} to call this list`

export const BANNER_COPY = {
  twoStepFree: (noun: string): string =>
    `Two things are needed before this ${noun} can send.`,
  needsVerification: (noun: string): string =>
    `Campaign verification is needed before this ${noun} can send.`,
  inReview: 'Campaign verification is with the carriers, usually 1 to 2 weeks.',
  awaitingPin:
    'You will be sent a PIN within 7 business days to either your email, phone or address.',
  door: 'Pro is needed to see voter names and addresses on this route.',
  phoneBank: 'Pro is needed to see voter names and phone numbers on this list.',
  robocall: 'Pro is needed before this call can go out.',
  closed: SMS_CUTOFF_COPY.closedLabel,
}

export const EXPLAINER_COPY = {
  // The two list channels name what Pro unlocks (design update 2026-09-24:
  // the "phone banking ad" and "door knocking ad" cards); the sending
  // channels keep the export's title.
  titleFree: (channel: GateChannel, planName = 'Pro'): string =>
    channel === 'door'
      ? `Join ${planName} to start knocking`
      : channel === 'phone-bank'
        ? `Join ${planName} to call this list`
        : `Join ${planName} to send this ${channel === 'robocall' ? 'robocall' : 'text'}`,
  titleVerify: (noun: string): string =>
    `One more step before this ${noun} can send`,
  titleInReview: 'Your campaign verification is in review',
  bodyVerify: (noun: string): string =>
    `Your ${noun} stays saved while we register your campaign with the carriers.`,
  bodyInReview:
    'Phone carriers are reviewing your campaign, usually 1 to 2 weeks. We will tell you when it clears.',
  ctaJoin: 'Join Pro',
  planCtaJoin: (planName: string, price: string): string =>
    `Join ${planName} for ${price}`,
  ctaVerify: 'Start verification',
  ctaPin: 'Enter your PIN',
  dismissPro: 'Later',
}

// The gate's full-screen in-review / awaiting-PIN notice cards (task 8): no
// dedicated design-canvas function covers these, so this is new copy
// following the same pattern as the rest of this file. `backToNoun` is also
// campaign verification's `completeLabel` when it is mounted inside the
// gate, so the candidate lands back on the same word regardless of which
// gate screen sent them there.
// The header overline the flow sheet shows in place of the channel badge
// while a gate screen is up (design: renderSgModal's phase label).
export const GATE_CHROME_COPY = {
  upgrade: 'Upgrade to Pro',
  verification: 'Campaign verification',
}

export const GATE_NOTICE_COPY = {
  inReviewSavedLine: (noun: string): string =>
    `Your ${noun} stays saved. We tell you when it clears.`,
  backToNoun: (noun: string): string => `Back to my ${noun}`,
}
