import { LockIcon, ProBadge } from '@styleguide'

// The mark on every feature a free campaign can see but not use until it
// upgrades: the Pro badge beside a round lock. Contextual pitches always sell
// Pro, so this never reads Team.
export const ProLockedLockup = (): React.JSX.Element => (
  <div className="flex items-center gap-2">
    <ProBadge />
    <span
      aria-label="Locked"
      className="inline-flex size-6 items-center justify-center rounded-full bg-primary-light text-muted-foreground"
    >
      <LockIcon className="size-3.5" />
    </span>
  </div>
)
