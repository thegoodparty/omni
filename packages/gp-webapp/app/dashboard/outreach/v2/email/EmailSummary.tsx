import type { ReactNode } from 'react'
import { PRICE_PER_EMAIL_TENTH_CENTS } from '@goodparty_org/contracts'
import { Button, Card, cn } from '@styleguide'
import { creditLeftNote } from 'app/dashboard/outreach/util/outreachCredit'
import { CHANNEL_META } from '../channelMeta'
import { formatCount, formatDollars } from './emailFlow.util'
import type { EmailSurface } from './emailSurface'

interface EmailSummaryProps {
  surface: EmailSurface
  // The line under the channel name, as a text send shows its campaign name.
  subtitle?: string
  // The saved list's name, when the caller knows it.
  audienceName?: string | null
  // How many this send reaches, and how many are on the list when that is
  // more than the send can reach.
  reach: { count: number; outOf: number } | null
  reachNote?: ReactNode
  priceCents: number | null
  // The credit this send runs on: what it takes off the price, and the
  // balance that stays. Review states it as applied, the status page as used.
  credit?: {
    label: string
    cents: number
    leftCents?: number
    // The card is held, not charged, at confirm, so this reads $0.00.
    chargedTodayCents?: number
  }
  when: string
  // On a letter's Review, When and Audience are links back to their step.
  onEditWhen?: () => void
  onEditAudience?: () => void
  // A letter's Review: compact rows whose plain values and links end on the
  // same 4px inset.
  letter?: boolean
  children?: ReactNode
}

const ValueLink = ({
  label,
  value,
  onClick,
}: {
  label: string
  value: string
  onClick: () => void
}) => (
  <Button
    type="button"
    variant="link"
    size="inline"
    className="max-w-full"
    aria-label={`Change ${label}: ${value}`}
    onClick={onClick}
  >
    <span className="min-w-0 truncate">{value}</span>
  </Button>
)

// Label left, value right, as a letter's Review lays out each detail.
export const LetterSummaryRow = ({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) => (
  <div className="flex min-h-8 items-center gap-3">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="flex min-w-0 flex-1 items-center justify-end">{children}</dd>
  </div>
)

export const LetterSummaryValue = ({ value }: { value: string }) => (
  <span className="min-w-0 truncate px-1 text-right text-foreground">
    {value}
  </span>
)

// The card Review shows and the status page repeats, so a sent email reads
// back exactly as it was confirmed. Laid out like a text send's review card.
export const EmailSummary = ({
  surface,
  subtitle,
  audienceName,
  reach,
  reachNote,
  priceCents,
  credit,
  when,
  onEditWhen,
  onEditAudience,
  letter = false,
  children,
}: EmailSummaryProps) => {
  const meta = CHANNEL_META.email
  const people =
    reach &&
    (reach.outOf > reach.count
      ? `${formatCount(reach.count)} of ${formatCount(reach.outOf)}`
      : `${formatCount(reach.count)} ${surface.recipientsNoun}`)
  const pricePerEmail = formatDollars(PRICE_PER_EMAIL_TENTH_CENTS / 10)
  return (
    <Card className="gap-0 overflow-hidden p-0" data-testid="email-summary">
      <div className="flex items-center gap-3 px-4 py-4">
        <span
          className={cn(
            'flex size-12 shrink-0 items-center justify-center rounded-full [&_svg]:size-6 [&_svg]:text-foreground',
            meta.iconTint,
          )}
        >
          {meta.icon}
        </span>
        <div className="min-w-0">
          <p className="font-medium text-foreground">{meta.label}</p>
          {subtitle && (
            <p className="truncate text-sm text-muted-foreground">{subtitle}</p>
          )}
        </div>
      </div>
      {letter ? (
        <div className="border-t border-border px-4 py-3">
          <dl className="text-sm">
            <LetterSummaryRow label="When">
              {onEditWhen ? (
                <ValueLink label="when" value={when} onClick={onEditWhen} />
              ) : (
                <LetterSummaryValue value={when} />
              )}
            </LetterSummaryRow>
            {audienceName && (
              <LetterSummaryRow label="Audience">
                {onEditAudience ? (
                  <ValueLink
                    label="audience"
                    value={audienceName}
                    onClick={onEditAudience}
                  />
                ) : (
                  <LetterSummaryValue value={audienceName} />
                )}
              </LetterSummaryRow>
            )}
            {people && (
              <div data-testid="email-reach">
                <LetterSummaryRow label="People">
                  <LetterSummaryValue value={people} />
                </LetterSummaryRow>
                {reachNote}
              </div>
            )}
            <LetterSummaryRow label="Price per email">
              <LetterSummaryValue value={pricePerEmail} />
            </LetterSummaryRow>
          </dl>
        </div>
      ) : (
        <div className="border-t border-border px-4 py-4">
          <dl className="space-y-1.5 text-sm">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">When</dt>
              {onEditWhen ? (
                <dd className="min-w-0">
                  <ValueLink label="when" value={when} onClick={onEditWhen} />
                </dd>
              ) : (
                <dd className="text-right text-foreground">{when}</dd>
              )}
            </div>
            {audienceName && (
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted-foreground">Audience</dt>
                {onEditAudience ? (
                  <dd className="min-w-0">
                    <ValueLink
                      label="audience"
                      value={audienceName}
                      onClick={onEditAudience}
                    />
                  </dd>
                ) : (
                  <dd className="truncate text-foreground">{audienceName}</dd>
                )}
              </div>
            )}
            {reach && (
              <div data-testid="email-reach">
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">People</dt>
                  <dd className="text-foreground">{people}</dd>
                </div>
                {reachNote}
              </div>
            )}
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Price per email</dt>
              <dd className="text-foreground">{pricePerEmail}</dd>
            </div>
          </dl>
        </div>
      )}
      {children && (
        <dl
          className={cn(
            'border-t border-border px-4 text-sm',
            letter ? 'space-y-2 py-3' : 'space-y-3 py-4',
          )}
        >
          {children}
        </dl>
      )}
      {priceCents !== null && (
        <div
          className="space-y-1 border-t border-border px-4 py-4"
          data-testid="email-price"
        >
          {credit && credit.cents > 0 && (
            <>
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">Cost</span>
                <span className="text-foreground">
                  Up to {formatDollars(priceCents)}
                </span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{credit.label}</span>
                <span className="text-foreground">
                  {`\u2212${formatDollars(credit.cents)}`}
                </span>
              </div>
            </>
          )}
          <div className="flex items-center justify-between">
            <span className="font-medium text-foreground">Total</span>
            <span
              className={cn('font-semibold text-foreground', letter && 'px-1')}
            >
              Up to {formatDollars(priceCents - (credit?.cents ?? 0))}
            </span>
          </div>
          {credit?.leftCents !== undefined && credit.leftCents > 0 && (
            <p className="text-xs text-muted-foreground">
              {creditLeftNote(credit.leftCents)}
            </p>
          )}
          {credit?.chargedTodayCents !== undefined && (
            <div className="flex items-center justify-between">
              <span className="font-medium text-foreground">Charged today</span>
              <span className="font-semibold text-foreground">
                {formatDollars(credit.chargedTodayCents)}
              </span>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            You are charged only for emails that go out.
          </p>
        </div>
      )}
    </Card>
  )
}
