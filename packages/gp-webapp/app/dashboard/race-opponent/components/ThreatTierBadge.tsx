import { CircleIcon, StatusText } from '@styleguide'
import type { RaceOpponentThreatTier } from '@goodparty_org/contracts'

const TIER_CONFIG: Record<
  RaceOpponentThreatTier,
  { label: string; tone: 'primary' | 'warning' | 'muted' }
> = {
  primary_threat: { label: 'Main threat', tone: 'primary' },
  watch_closely: { label: 'Watch closely', tone: 'warning' },
  low_priority: { label: 'Low priority', tone: 'muted' },
}

// The bare tier label (no dot/color), reused by the PDF export so the brief's
// snapshot line reads the same wording as the on-screen roster badge.
export const threatTierLabel = (
  tier: RaceOpponentThreatTier,
): string | undefined => TIER_CONFIG[tier]?.label

type Props = {
  tier: RaceOpponentThreatTier
  className?: string
}

// Returns nothing for an unknown tier so an opponent without analysis renders no
// label (rather than an empty placeholder).
const ThreatTierBadge = ({
  tier,
  className,
}: Props): React.JSX.Element | null => {
  const config = TIER_CONFIG[tier]
  if (!config) return null
  return (
    <StatusText
      tone={config.tone}
      icon={<CircleIcon aria-hidden />}
      // StatusText's warning tone reads about 3.6:1 on white at 12px, under
      // AA; -dark is the nearest token that passes until C-22 fixes the tone.
      className={
        config.tone === 'warning'
          ? `text-warning-dark ${className ?? ''}`
          : className
      }
    >
      {config.label}
    </StatusText>
  )
}

export default ThreatTierBadge
