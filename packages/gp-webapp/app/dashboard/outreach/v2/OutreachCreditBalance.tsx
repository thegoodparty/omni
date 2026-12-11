import { formatOutreachCost } from '../util/outreachPricing'
import { useOutreachCredit } from '../util/outreachCredit'

// Plain text, not a card of its own: in the hub's "Send outreach" header, or
// beside the Pro lock when a free campaign's tiles are grouped by plan.
export const OutreachCreditBalance = () => {
  const { active, balanceCents } = useOutreachCredit()
  if (!active) return null
  return (
    <p
      className="text-sm text-muted-foreground"
      data-testid="outreach-credit-balance"
    >
      Outreach credit{' '}
      <span className="font-semibold text-foreground">
        {formatOutreachCost(balanceCents)}
      </span>
    </p>
  )
}
