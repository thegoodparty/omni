import type { ComponentProps, ReactNode } from 'react'
import {
  Badge,
  StatusText,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@styleguide'
import {
  ArchiveIcon,
  CalendarClockIcon,
  CheckCircleIcon,
  CircleDotIcon,
  CircleIcon,
  ClipboardListIcon,
  ClockIcon,
  DoorOpenIcon,
  HeadsetIcon,
  Loader2Icon,
  LockIcon,
  MailIcon,
  MessageSquareIcon,
  MessageSquareOffIcon,
  PauseIcon,
  PencilIcon,
  PhoneIcon,
  Share2Icon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  XCircleIcon,
} from '@styleguide/components/ui/icons'
import type { OutreachType } from 'gpApi/types/outreach.types'
import { SMS_CUTOFF_COPY } from 'app/dashboard/campaign-verification/verificationCopy'

// One meta row per channel, shared by the hub tiles, the history table's
// channel badge, and the details drawer so the channel reads identically
// everywhere (prototype: serve-nav-kit outreach data.ts).
//
// `badgeVariant` and `iconTint` both use BRAND-PALETTE colors for the tinted
// bg rather than semantic role tokens (`destructive-light`, `info-light`,
// …) so a retune of `destructive` for error surfaces does not silently
// recolour phone banking. Bg is one-to-one with the tile's icon circle —
// the row's badge must look like the same channel speaking, not a
// different one. The Badge color variants are named for those palettes
// (`waxflower` is `bg-brand-waxflower-200`, the prototype's `CHANNEL_TINT`
// wash), with `text-foreground` on every one, matching the ChannelCard icon
// glyph (see `styleguide/components/ui/channel-card.tsx`) so the label reads
// flat and neutral instead of tinted. Add a new channel by picking an
// unused brand palette: its icon tint here and its Badge color variant.
type ChannelBadgeVariant = NonNullable<ComponentProps<typeof Badge>['variant']>

interface ChannelMeta {
  label: string
  icon: ReactNode
  // Icon-circle background — same color family as the badge tint; the glyph
  // color is constant so every icon reads the same.
  iconTint: string
  badgeVariant: ChannelBadgeVariant
}

// Email rows carry `outreachType: 'email'`, which the hand-rolled
// OutreachType does not name (see historyStatus.util's isEmailRow).
export const CHANNEL_META: Record<OutreachType | 'email', ChannelMeta> = {
  socialMedia: {
    label: 'Social media',
    icon: <Share2Icon />,
    iconTint: 'bg-brand-lavender-200',
    badgeVariant: 'lavender',
  },
  text: {
    label: 'SMS',
    icon: <MessageSquareIcon />,
    iconTint: 'bg-brand-blue-200',
    badgeVariant: 'blue',
  },
  p2p: {
    label: 'SMS',
    icon: <MessageSquareIcon />,
    iconTint: 'bg-brand-blue-200',
    badgeVariant: 'blue',
  },
  poll: {
    label: 'Poll / Survey',
    icon: <ClipboardListIcon />,
    iconTint: 'bg-brand-bright-yellow-200',
    badgeVariant: 'yellow',
  },
  robocall: {
    label: 'Robocall',
    icon: <PhoneIcon />,
    iconTint: 'bg-brand-bright-yellow-200',
    badgeVariant: 'yellow',
  },
  phoneBanking: {
    label: 'Phone banking',
    icon: <HeadsetIcon />,
    iconTint: 'bg-brand-waxflower-200',
    badgeVariant: 'waxflower',
  },
  nativePhoneBanking: {
    label: 'Phone banking',
    icon: <HeadsetIcon />,
    iconTint: 'bg-brand-waxflower-200',
    badgeVariant: 'waxflower',
  },
  email: {
    label: 'Email',
    icon: <MailIcon />,
    iconTint: 'bg-brand-midnight-100',
    badgeVariant: 'lightBlue',
  },
  doorKnocking: {
    label: 'Door knocking',
    icon: <DoorOpenIcon />,
    iconTint: 'bg-brand-halo-green-200',
    badgeVariant: 'green',
  },
  // Same presentation as the legacy type: a channel that renders two ways
  // reads as two channels.
  nativeDoorKnocking: {
    label: 'Door knocking',
    icon: <DoorOpenIcon />,
    iconTint: 'bg-brand-halo-green-200',
    badgeVariant: 'green',
  },
}

export const getChannelLabel = (type: string | undefined): string => {
  if (!type) return ''
  return (
    CHANNEL_META[type as OutreachType | 'email']?.label ??
    type.charAt(0).toUpperCase() + type.slice(1)
  )
}

// Default badge shape (px-2.5 py-1 + rounded-full since the styleguide's
// own default) for legible label padding. The `shape="pill"` variant
// (h-5 px-1.5) is intentionally tight for numeric notification chips and
// reads as a compressed capsule around channel words like "Phone banking".
// `locked` trails the label with the prototype's lock glyph (`channelBadge`):
// the flow header shows it while the candidate cannot send on this channel
// yet, and drops it on the gate screens themselves.
export const ChannelBadge = ({
  type,
  locked = false,
}: {
  type: string | undefined
  locked?: boolean
}) => (
  <Badge
    variant={
      CHANNEL_META[type as OutreachType | 'email']?.badgeVariant ?? 'soft'
    }
  >
    {getChannelLabel(type)}
    {locked && <LockIcon className="size-[13px] shrink-0" aria-hidden />}
  </Badge>
)

const STATUS_DISPLAY: Record<
  string,
  { icon: ReactNode; tone: 'primary' | 'destructive' | 'warning' | 'muted' }
> = {
  Draft: { icon: <PencilIcon />, tone: 'muted' },
  'In review': { icon: <ClockIcon />, tone: 'primary' },
  Denied: { icon: <XCircleIcon />, tone: 'destructive' },
  // A send that has been bought and has a real send time on it. Sending
  // channels only — a door-knocking list is never scheduled, because there is
  // nothing to schedule; see 'Not started' below.
  Scheduled: { icon: <CalendarClockIcon />, tone: 'primary' },
  // The un-begun end of the same axis as 'In progress' and 'Done', and door
  // knocking's alone: no other channel has a state between "composed" and
  // "sending" that isn't already Draft, In review or Scheduled. Its icon is the
  // empty circle those two fill in and then tick, so the three read as one
  // progression rather than three unrelated marks. `turfStatusLabel`
  // (door-knocking/native/turfLifecycle.ts) is the only producer.
  'Not started': { icon: <CircleIcon />, tone: 'muted' },
  'In progress': { icon: <CircleDotIcon />, tone: 'primary' },
  // A p2p send inside its vendor window today — the sending-channel twin of
  // 'In progress', same axis position, same mark.
  Sending: { icon: <CircleDotIcon />, tone: 'primary' },
  Done: { icon: <CheckCircleIcon />, tone: 'primary' },
  // An email send held by staff or an auto-pause: nothing more goes out until
  // it is cleared. Warning, not destructive: the candidate has nothing to fix.
  Paused: { icon: <PauseIcon />, tone: 'warning' },
  'Pending payment': { icon: <ClockIcon />, tone: 'warning' },
  // A robocall whose pay-time hold was declined. Destructive tone marks it as
  // needing the candidate to act — they update their card and resend.
  'Payment failed': { icon: <ShieldAlertIcon />, tone: 'destructive' },
  Canceled: { icon: <XCircleIcon />, tone: 'muted' },
  // A robocall the send chain could not deliver (a CallHub failure). The
  // candidate was not charged; destructive tone marks it as needing attention.
  "Couldn't send": { icon: <ShieldAlertIcon />, tone: 'destructive' },
  // Shelved, not finished. No history row carries this label yet — the archive
  // transition is reached from the door-knocking rail, whose details drawer
  // renders this same component so one saved list is described the same way
  // from both entry points — but gp-api stamps `archivedAt` on the outreach
  // envelope in the same transaction as the turf, so the state is the table's
  // too.
  Archived: { icon: <ArchiveIcon />, tone: 'muted' },
  // The four draft next-step labels (historyStatus.util.ts's DRAFT_LABELS) —
  // each names what the candidate must clear next, so 'primary' (not
  // 'destructive'/'warning') reads as a normal step rather than a problem.
  'Pro needed': { icon: <LockIcon />, tone: 'primary' },
  'Verification needed': { icon: <ShieldAlertIcon />, tone: 'primary' },
  'Verification in review': { icon: <Loader2Icon />, tone: 'primary' },
  'PIN needed': { icon: <ShieldCheckIcon />, tone: 'primary' },
  // The fifth has no next step: the texting window closed for this race.
  'Texting closed': { icon: <MessageSquareOffIcon />, tone: 'muted' },
}

// `textingClosedReason` is the hover reason behind "Texting closed", the one
// label with no next step to name.
export const HistoryStatusText = ({
  label,
  textingClosedReason,
}: {
  label: string | null
  textingClosedReason?: string
}) => {
  if (!label) {
    return <StatusText tone="muted">n/a</StatusText>
  }
  const display = STATUS_DISPLAY[label]
  const text = (
    <StatusText tone={display?.tone ?? 'primary'} icon={display?.icon}>
      {label}
    </StatusText>
  )
  if (label !== SMS_CUTOFF_COPY.closedLabel || !textingClosedReason) {
    return text
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">{text}</span>
      </TooltipTrigger>
      <TooltipContent>{textingClosedReason}</TooltipContent>
    </Tooltip>
  )
}
