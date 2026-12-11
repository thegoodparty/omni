// No 'use client' directive: this is a plain presentational component with
// no hooks or browser-only APIs. It only ever renders inside
// ConstituentOutreachPage, which is already a Client Component — no new
// entry into the 'use client' ratchet is needed for it.
import { ChannelCard } from '@styleguide'
import {
  ClipboardListIcon,
  DoorOpenIcon,
  HeadsetIcon,
  MailIcon,
  MessageSquareIcon,
  Share2Icon,
} from '@styleguide/components/ui/icons'
import {
  CENTS_TILE_PRICES,
  TILE_PRICES,
} from 'app/dashboard/outreach/v2/channelPrices'
import { CHANNEL_META } from 'app/dashboard/outreach/v2/channelMeta'

interface ServeChannelDefinition {
  key: string
  label: string
  icon: React.ReactNode
  iconClassName: string
  price: string
}

// Icon + label per channel, read off the v2 hub's ChannelTileGrid/channelMeta
// (not imported — that grid is candidate-specific: swap flags, Pro gates,
// TaskFlow launches — and channelMeta is keyed on every OutreachType,
// including channels Serve doesn't have yet). The price line is the candidate
// grid's own `TILE_PRICES`, so one unit price reads the same on both hubs.
//
// All four are wired. Door knocking was the omission this comment used to
// record — it had no serve wiring at all, and a permanently disabled
// placeholder read as broken, so the card was removed rather than greyed out.
// Door knocking 3.0 gave it the two things it was missing: an outreach
// envelope on every turf, which is what lets a Serve rail exist separately
// from a Win one, and a `serve/turfs` pair to write and read it through.
//
// Door knocking is a navigation rather than a flow, which is why its handler
// is shaped differently from the others: the door-knocking map is its own
// route, and the create flow lives inside it, opening itself on an org with
// no lists.
//
// SMS is gated by `serve-sms-outreach`: the page reads that flag and passes a
// handler only once it has resolved on, so this stays hookless. The card is
// hidden rather than disabled, for the same reason the placeholder was
// removed — a dead tile reads as broken.
const SERVE_CHANNELS: ServeChannelDefinition[] = [
  {
    key: 'socialMedia',
    label: 'Social media',
    icon: <Share2Icon />,
    iconClassName: 'bg-secondary-light',
    price: TILE_PRICES.free,
  },
  // Second, matching the candidate grid's TILE_ORDER, where texting sits
  // right after social. Label and icon are the history table's
  // CHANNEL_META.text pair so the card and the row badge read as the same
  // channel, and the blue tint is the same family as that badge's
  // `bg-brand-blue-100` — expressed here as the semantic token the other
  // three cards on this page use.
  {
    key: 'sms',
    label: 'SMS',
    icon: <MessageSquareIcon />,
    iconClassName: 'bg-info-light',
    price: CENTS_TILE_PRICES.text,
  },
  // Behind `serve-self-serve-polls`, switched off the same way SMS is: the
  // page passes a handler only once the flag has resolved on.
  {
    key: 'poll',
    label: 'Poll / Survey',
    icon: <ClipboardListIcon />,
    iconClassName: 'bg-brand-bright-yellow-200',
    price: CENTS_TILE_PRICES.text,
  },
  {
    key: 'email',
    label: 'Email',
    icon: <MailIcon />,
    iconClassName: CHANNEL_META.email.iconTint,
    price: CENTS_TILE_PRICES.email,
  },
  {
    key: 'phoneBanking',
    label: 'Phone banking',
    icon: <HeadsetIcon />,
    iconClassName: CHANNEL_META.phoneBanking.iconTint,
    price: TILE_PRICES.free,
  },
  {
    key: 'doorKnocking',
    label: 'Door knocking',
    icon: <DoorOpenIcon />,
    iconClassName: 'bg-brand-halo-green-200',
    price: TILE_PRICES.free,
  },
]

interface ServeChannelCardsProps {
  onSocialClick: () => void
  onPhoneBankingClick: () => void
  onDoorKnockingClick: () => void
  // SMS is behind the `serve-sms-outreach` flag, and the flag is read by the
  // page rather than here so this stays a hookless presentational component
  // outside the 'use client' ratchet. Undefined means "no SMS on this
  // render" — flag off, or still resolving.
  onSmsClick?: () => void
  // Same contract for the Poll / Survey card and `serve-self-serve-polls`.
  onPollClick?: () => void
  // Same contract for the Email card and `serve-email-outreach`.
  onEmailClick?: () => void
}

const ServeChannelCards = ({
  onSocialClick,
  onPhoneBankingClick,
  onDoorKnockingClick,
  onSmsClick,
  onPollClick,
  onEmailClick,
}: ServeChannelCardsProps): React.JSX.Element => {
  const handlers: Record<string, (() => void) | undefined> = {
    socialMedia: onSocialClick,
    sms: onSmsClick,
    poll: onPollClick,
    email: onEmailClick,
    phoneBanking: onPhoneBankingClick,
    doorKnocking: onDoorKnockingClick,
  }
  // One gate: a channel needs a handler at all, which is how SMS is switched
  // off, since the page omits it until its flag resolves on.
  const channels = SERVE_CHANNELS.filter((channel) =>
    Boolean(handlers[channel.key]),
  )
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold text-foreground">
          Outreach channels
        </h2>
        <p className="text-sm text-muted-foreground">
          Reach your constituents through these channels.
        </p>
      </div>
      {/* One column per card, and the width cap grows with the count. One
          flag moves that count — SMS on or off — so it is three or four. At
          `max-w-md` a third tile is narrower than the ~220px the candidate
          grid gives, and these are the same tiles; `max-w-3xl`/3 and
          `max-w-4xl`/4 both land near it, so the tiles stay the same size
          whichever way that flag resolves. Both class strings are written
          out in full because Tailwind scans source text and never sees an
          interpolated one. */}
      <div
        className={
          channels.length > 5
            ? 'grid max-w-6xl grid-cols-2 gap-3 sm:grid-cols-6'
            : channels.length > 4
              ? 'grid max-w-5xl grid-cols-2 gap-3 sm:grid-cols-5'
              : channels.length > 3
                ? 'grid max-w-4xl grid-cols-2 gap-3 sm:grid-cols-4'
                : 'grid max-w-3xl grid-cols-2 gap-3 sm:grid-cols-3'
        }
      >
        {channels.map((channel) => (
          <ChannelCard
            key={channel.key}
            icon={channel.icon}
            iconClassName={channel.iconClassName}
            label={channel.label}
            subCopy={channel.price}
            onClick={handlers[channel.key]}
          />
        ))}
      </div>
    </section>
  )
}

export default ServeChannelCards
