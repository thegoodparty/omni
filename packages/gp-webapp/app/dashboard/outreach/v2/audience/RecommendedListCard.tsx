import { Card, cn } from '@styleguide'
import { outreachCostCents } from 'app/dashboard/outreach/util/outreachPricing'
import type {
  RecommendedList,
  RecommendedListChannel,
} from '@goodparty_org/contracts'

interface RecommendedListCardProps {
  recommendation: RecommendedList
  // Door counts are voters, but the built-in door-knocking segment in the
  // CRM counts households (segmentsToFiltersMap.const.ts's
  // groupByHousehold), so a door-knocking card reads roughly 2x its
  // Contacts counterpart with nothing on screen to explain the gap — this
  // caveat is the fix, not a count change (docs/features/recommended-lists.md).
  channel: RecommendedListChannel
  // The card IS the chosen audience when a recommendation is selected but
  // not saved yet (carried in from the voter data page); the picker below
  // it has no row to highlight, so the selection has to read here.
  selected?: boolean
  onSelect: () => void
  // A card that should stand apart (the free robocall offer). Applied under
  // the selected styling, so a pressed card still reads as pressed.
  className?: string
  // A tag above the title (the free robocall offer's label).
  overline?: React.ReactNode
  // The step's own count for this audience, when it counts differently
  // from the recommendation (a Win text counts distinct numbers with
  // opt-outs scrubbed), so the card and the row under it agree.
  countOverride?: { reach: CountedReach; pricePerContact: number }
}

// A channel's own count of one audience: what the audience step shows
// wherever that audience appears, in place of the list's size.
export type CountedReach =
  | { state: 'counting' }
  | { state: 'failed' }
  | { state: 'counted'; count: number }

// Dollars from the server's own cents. The client never derives a money
// figure from a per-contact price of its own — gp-api computes this from the
// same pricing utils the checkout charges from, so the card and the pay step
// cannot disagree. A counted override prices through outreachCostCents, the
// client's copy of that math, as the step's row and the review step do.
const formatCents = (cents: number): string =>
  (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

export const RecommendedListCard = ({
  recommendation,
  channel,
  selected = false,
  onSelect,
  className,
  overline,
  countOverride,
}: RecommendedListCardProps) => {
  const { copy, voteGoalShare } = recommendation
  const reach = countOverride?.reach
  const countLine = !reach
    ? `${recommendation.count.toLocaleString()} people`
    : reach.state === 'counting'
      ? 'Counting…'
      : reach.state === 'failed'
        ? "We couldn't count this list right now."
        : `${reach.count.toLocaleString()} people`
  const estimatedCostCents = !countOverride
    ? recommendation.estimatedCostCents
    : countOverride.reach.state === 'counted' &&
        countOverride.pricePerContact > 0
      ? outreachCostCents(
          countOverride.reach.count,
          countOverride.pricePerContact,
        )
      : undefined

  return (
    <Card
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-testid="recommended-list-card"
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onSelect()
      }}
      className={cn(
        'cursor-pointer gap-1 p-4 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-primary-focus',
        // A hover rule outranks the selected border, so a picked card would
        // fade back to unpicked under the pointer.
        !selected && 'hover:border-primary/50',
        className,
        selected && 'border-primary bg-primary/5',
      )}
    >
      {overline}
      <p className="font-medium text-foreground">{copy.title}</p>
      <p className="text-sm text-muted-foreground">{copy.criteriaSummary}</p>
      <p className="text-sm text-muted-foreground">{countLine}</p>
      {voteGoalShare !== undefined && (
        <p className="text-sm text-muted-foreground">
          {/* A real list rounding to 0% reads as an empty one — and door and
              supporter lists carry no size floor, so a genuinely tiny share
              is reachable here rather than hypothetical. Floored to "<1%"
              rather than printed as zero. */}
          {voteGoalShare > 0 && voteGoalShare < 0.005
            ? '<1'
            : Math.round(voteGoalShare * 100)}
          % of your vote goal
        </p>
      )}
      {estimatedCostCents !== undefined && (
        <p className="text-sm text-muted-foreground">
          About ${formatCents(estimatedCostCents)} to reach them
        </p>
      )}
      {channel === 'doorKnocking' && (
        <p className="text-xs text-muted-foreground">
          Counts individual voters, not households.
        </p>
      )}
    </Card>
  )
}
