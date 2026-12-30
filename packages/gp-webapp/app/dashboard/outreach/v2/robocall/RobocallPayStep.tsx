'use client'

import { FormEvent, useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from '@stripe/react-stripe-js'
import { FetchError } from 'ofetch'
import { formatInTimeZone } from 'date-fns-tz'
import {
  type RobocallAuthorizeResponse,
  type RobocallDraftCreateResponse,
} from '@goodparty_org/contracts'
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
} from '@styleguide'
import {
  CheckCircleIcon,
  ExternalLinkIcon,
  Loader2Icon,
} from '@styleguide/components/ui/icons'
import { clientRequest } from 'gpApi/typed-request'
import { extractApiErrorInfo } from 'helpers/extractApiErrorInfo'
import { PaymentPortalButton } from '@shared/PaymentPortalButton'
import PromoCodeSection from 'app/dashboard/purchase/components/PromoCodeSection'
import {
  STRIPE_LOAD_FAILED_MESSAGE,
  useStripeLoader,
} from 'app/dashboard/shared/stripe/useStripeLoader'
import {
  useCreditUsedCents,
  useOutreachCredit,
} from 'app/dashboard/outreach/util/outreachCredit'
import { Intro } from '../social/Intro'
import { CHANNEL_META } from '../channelMeta'
import { timeZoneShortLabel } from './scheduleTimeZone'

// Opens the existing Stripe billing portal (the same portal-session call the
// account-settings button makes) so a candidate can update or remove a saved
// card without leaving the pay step — the retry-after-decline path and the card
// form both link to it.
const ManagePaymentMethodsButton = () => (
  <PaymentPortalButton
    variant="ghostPrimary"
    size="small"
    icon={<ExternalLinkIcon aria-hidden />}
    iconPosition="right"
  >
    Manage payment methods
  </PaymentPortalButton>
)

// Stripe's Appearance API needs concrete values, so the design tokens are read
// from the live cascade with a fallback (mirrors CheckoutPayment).
const cssColor = (name: string, fallback: string): string => {
  if (typeof window === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim()
  return value || fallback
}

const elementsAppearance = () => ({
  variables: {
    colorPrimary: cssColor('--color-primary', '#2f42f6'),
    colorText: cssColor('--color-foreground', '#000000'),
    colorDanger: cssColor('--color-destructive', '#E00C30'),
    fontFamily: "'Open Sans', sans-serif",
    borderRadius: '8px',
  },
})

// Dollars from server-derived cents only — the client never computes a money
// figure shown here.
const formatCents = (cents: number): string =>
  (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

// Maps a thrown request status to plain copy — the raw error never reaches the
// candidate. authorize returns hold_failed as a 200 body (not a throw), so
// these cover the create-draft and infrastructure failures around it.
const messageForStatus = (
  status: number | undefined,
  fallback: string,
): string => {
  switch (status) {
    case 400:
      return "Something about this send isn't valid. Go back and check your details."
    case 402:
      return 'Your card was declined. Try another card.'
    case 409:
      return 'This robocall is already being processed.'
    case 502:
      return "We couldn't reach our payment provider. Try again in a moment."
    default:
      return fallback
  }
}

const statusOf = (err: Error | null): number | undefined =>
  err instanceof FetchError ? err.status : undefined

// A promo rejection carries a message the candidate can act on ("already been
// used", "isn't valid"), so it is surfaced as-is; anything else gets the
// fallback.
const promoMessageOf = (err: unknown, fallback: string): string =>
  (err instanceof FetchError
    ? extractApiErrorInfo(err.data).message
    : undefined) ?? fallback

interface RobocallPayStepProps {
  // Everything the server-side draft-create needs, threaded from flow state.
  // The count and amount are NEVER sent — the server re-derives them from the
  // list and returns the estimate this step displays.
  voterFileFilterId: number | null
  audioKey: string | null
  // A resumed draft (milestone 2): the server converts THAT row in place
  // instead of inserting, so the saved recording and its compliance bind
  // stand rather than a second row being written for the same audio.
  draftOutreachId?: number
  callbackNumber: string | null
  scheduledAt: Date | null
  timeZone: string
  script: string
  campaignName: string
  // A tracker/manager task's due date, persisted on the draft this step
  // creates so a robocall started from a task carries it like p2p does.
  campaignPlanDueDate?: string
  // The campaign-plan task this robocall was started from, persisted on the
  // draft so the task list marks it done once the robocall is scheduled.
  trackerTaskId?: string
  // Read back on the success screen (never sent — the summary mirrors the
  // pre-pay review the candidate just saw).
  audienceName: string
  reachCount: number
  // The authorize outcome is lifted into the flow so it survives leaving and
  // re-entering this step (Back is the only navigation, and it unmounts us).
  // A settled outcome (authorized/deferred/noop) makes re-entry show the
  // result instead of re-running create-draft + a fresh SetupIntent and
  // re-showing the Authorize form after the hold was already placed.
  outcome: RobocallAuthorizeResponse | null
  // The settled draft's id, lifted with the outcome: the local draft is gone
  // after Back then Forward, and the credit lines read the row by this id.
  settledOutreachId?: number | null
  // The credit balance before this send, so the success screen can say what
  // is left without reading a balance the refetch may not have updated yet.
  creditBeforeCents?: number
  // The draft's outreach id rides the settled outcome so the flow can put it
  // on the completion event — the draft is created inside this step, so it is
  // the only thing that knows the id.
  onOutcome: (
    outcome: RobocallAuthorizeResponse | null,
    outreachId?: number,
  ) => void
  // The pending_payment draft is created inside this step, so it is the only
  // thing that can report the campaign existing. The flow holds the audience
  // and the tracker origin, so it shapes the event.
  onDraftCreated?: (outreachId: number) => void
}

// A settled outcome is one that must not re-open the payment form on re-entry.
// hold_failed is excluded — the candidate has to be able to retry with another
// card — so it still runs the money calls and shows the retry affordance.
const isSettled = (outcome: RobocallAuthorizeResponse | null): boolean =>
  outcome !== null && outcome.status !== 'hold_failed'

// The pay step (final robocall slice): create the pending_payment draft, vault
// the card via a SetupIntent Payment Element, then place the authorization hold
// and render its outcome. Owns its own submit button (the confirm must run
// inside the Elements context), so the shell renders no footer CTA here.
export const RobocallPayStep = ({
  voterFileFilterId,
  audioKey,
  draftOutreachId,
  callbackNumber,
  scheduledAt,
  timeZone,
  script,
  campaignName,
  campaignPlanDueDate,
  trackerTaskId,
  audienceName,
  reachCount,
  outcome,
  settledOutreachId = null,
  creditBeforeCents = 0,
  onOutcome,
  onDraftCreated,
}: RobocallPayStepProps) => {
  const [clientSecret, setClientSecret] = useState<string | null>(null)
  // Held in component state (not read off the mutation) so it survives an
  // unmount/remount of this step — Back-then-Forward re-enters it, and the
  // mutation observer is torn down and recreated empty on remount, which would
  // otherwise drop the already-created draft and leave the pay form spinning.
  // The client secret below is kept in state for the same reason.
  const [draft, setDraft] = useState<RobocallDraftCreateResponse | null>(null)
  const outreachCredit = useOutreachCredit()
  const creditUsedCents = useCreditUsedCents(
    draft?.outreachId ?? settledOutreachId,
    outreachCredit.active && outcome?.status === 'authorized',
  )
  const startedRef = useRef(false)
  const [promoCode, setPromoCode] = useState('')
  const [promoError, setPromoError] = useState<string | null>(null)

  const createDraftMutation = useMutation({
    mutationFn: async () => {
      if (
        voterFileFilterId === null ||
        !audioKey ||
        !callbackNumber ||
        !scheduledAt
      ) {
        throw new Error('missing draft details')
      }
      const { data } = await clientRequest('POST /v1/outreach/robocall', {
        voterFileFilterId,
        audioKey,
        callbackNumber,
        // Offset-annotated (never UTC Z), so the server keeps the local send
        // day — the contract rejects a bare Z.
        scheduledAt: formatInTimeZone(
          scheduledAt,
          timeZone,
          "yyyy-MM-dd'T'HH:mm:ssxxx",
        ),
        ...(script.trim() ? { script } : {}),
        ...(campaignName.trim() ? { name: campaignName } : {}),
        ...(campaignPlanDueDate ? { campaignPlanDueDate } : {}),
        ...(trackerTaskId ? { trackerTaskId } : {}),
        ...(draftOutreachId ? { draftOutreachId } : {}),
      })
      return data
    },
    onSuccess: (data) => {
      setDraft(data)
      onDraftCreated?.(data.outreachId)
    },
  })
  const { mutate: createDraft } = createDraftMutation

  const cardIntentMutation = useMutation({
    mutationFn: async () => {
      const { data } = await clientRequest(
        'POST /v1/outreach/robocall/save-card-intent',
        {},
      )
      return data
    },
    onSuccess: (data) => setClientSecret(data.clientSecret),
  })
  const { mutate: fetchCardIntent } = cardIntentMutation

  // Applying or removing a code only re-prices the draft: the server returns
  // the discount and what is left to authorize, and the code is spent only when
  // the hold places (or the covered run is scheduled) below.
  const applyPromoMutation = useMutation({
    mutationFn: async (code: string) => {
      if (!draft) throw new Error('missing draft')
      const { data } = await clientRequest(
        'POST /v1/outreach/robocall/:outreachId/promo',
        { outreachId: String(draft.outreachId), code },
      )
      return data
    },
    onSuccess: (data) => {
      setDraft((current) => (current ? { ...current, ...data } : current))
      setPromoCode('')
      setPromoError(null)
    },
    onError: (err) =>
      setPromoError(
        promoMessageOf(err, "We couldn't apply that promo code. Try again."),
      ),
  })
  const removePromoMutation = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error('missing draft')
      const { data } = await clientRequest(
        'DELETE /v1/outreach/robocall/:outreachId/promo',
        { outreachId: String(draft.outreachId) },
      )
      return data
    },
    onSuccess: (data) => {
      setDraft((current) => (current ? { ...current, ...data } : current))
      setPromoError(null)
    },
    onError: (err) =>
      setPromoError(
        promoMessageOf(err, "We couldn't remove the promo code. Try again."),
      ),
  })

  // A code that covers the whole estimate leaves nothing to hold, so the run is
  // scheduled with no card: the same authorize call, with no payment method.
  const scheduleCoveredMutation = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error('missing draft')
      const { data } = await clientRequest(
        'POST /v1/outreach/robocall/:outreachId/authorize',
        { outreachId: String(draft.outreachId) },
      )
      return data
    },
    onSuccess: (outcome: RobocallAuthorizeResponse) =>
      onOutcome(outcome, draft?.outreachId),
    onError: (err) =>
      setPromoError(
        messageForStatus(
          statusOf(err),
          "We couldn't schedule your robocall. Try again.",
        ),
      ),
  })

  // Fire both once on entering the step: the draft-create returns the estimate
  // to display, the save-card-intent returns the SetupIntent to mount against.
  const hasDetails =
    voterFileFilterId !== null &&
    !!audioKey &&
    !!callbackNumber &&
    !!scheduledAt
  useEffect(() => {
    if (startedRef.current || !hasDetails) return
    // A settled outcome already exists (re-entry after paying): render the
    // result, don't re-run the money calls.
    if (isSettled(outcome)) return
    startedRef.current = true
    createDraft()
    fetchCardIntent()
  }, [hasDetails, outcome, createDraft, fetchCardIntent])

  // Try another card: a fresh SetupIntent so the Payment Element fully remounts
  // (a SetupIntent confirms once), and clear the failed outcome.
  const tryAnotherCard = () => {
    onOutcome(null)
    setClientSecret(null)
    fetchCardIntent()
  }

  // The success screen, shown once payment settles (authorized/deferred) or was
  // already set up (noop). Mirrors the pre-pay review summary card so the
  // candidate sees the same figures back, plus a "what happens next" note. The
  // shell renders the Done CTA (this step owns no footer button once settled).
  const renderSuccess = (settled: RobocallAuthorizeResponse) => {
    const dateStr = scheduledAt
      ? formatInTimeZone(scheduledAt, timeZone, 'EEE, MMM d, yyyy')
      : '—'
    const timeStr = scheduledAt
      ? `${formatInTimeZone(scheduledAt, timeZone, 'h:mm a')} ${timeZoneShortLabel(
          timeZone,
          scheduledAt,
        )}`
      : '—'

    const promoCents = settled.promoDiscountInCents ?? 0
    const covered =
      settled.status === 'authorized' &&
      promoCents > 0 &&
      (settled.authorizedAmountInCents ?? 0) === 0
    const headline =
      settled.status === 'noop' ? 'Payment is already set up' : "You're all set"
    const subhead = covered
      ? `Your promo code covers this robocall. We'll place your calls on ${dateStr}.`
      : settled.status === 'authorized'
        ? `Your card is saved and the estimated cost is authorized. We'll place your calls on ${dateStr}.`
        : settled.status === 'deferred'
          ? `Your card is saved. We'll authorize the estimated cost a few days before ${dateStr}, then place your calls.`
          : 'This robocall is already paid for. There is nothing more to do here.'

    // Money is shown only from the server-authorized amount, never a client
    // computation. Deferred places no hold yet, so it shows no figure.
    const authorizedCents =
      settled.status === 'authorized'
        ? (settled.authorizedAmountInCents ?? null)
        : null

    const rows: [string, string][] = [
      ['Send date', dateStr],
      ['Send time', timeStr],
      ['Audience', audienceName],
      ['People', reachCount.toLocaleString()],
      ['Caller ID number', callbackNumber ?? '—'],
    ]

    return (
      <div className="space-y-6">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-success/10 text-success [&_svg]:size-5">
            <CheckCircleIcon />
          </span>
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-foreground">
              {headline}
            </h2>
            <p className="text-sm text-muted-foreground">{subhead}</p>
          </div>
        </div>

        <Card className="gap-0 overflow-hidden p-0">
          <div className="flex items-center gap-3 p-4">
            <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-warning/10 text-warning [&_svg]:size-6">
              {CHANNEL_META.robocall.icon}
            </span>
            <div className="min-w-0">
              <p className="font-medium text-foreground">
                {CHANNEL_META.robocall.label}
              </p>
              <p className="truncate text-sm text-muted-foreground">
                {campaignName || 'Untitled robocall'}
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-1.5 border-t border-border p-4">
            {rows.map(([label, value]) => (
              <div key={label} className="flex justify-between gap-4 text-sm">
                <span className="text-muted-foreground">{label}</span>
                <span className="text-right text-foreground">{value}</span>
              </div>
            ))}
          </div>
          {promoCents > 0 && (
            <div className="flex justify-between border-t border-border p-4 text-sm">
              <span className="text-muted-foreground">Promo code</span>
              <span className="text-foreground">
                -${formatCents(promoCents)}
              </span>
            </div>
          )}
          {creditUsedCents > 0 && (
            <div className="flex justify-between border-t border-border p-4 text-sm">
              <span className="text-muted-foreground">
                Outreach credit used
              </span>
              <span className="text-foreground">
                -${formatCents(creditUsedCents)}
              </span>
            </div>
          )}
          {creditUsedCents > 0 && (
            <div className="flex justify-between border-t border-border p-4 text-sm">
              <span className="text-muted-foreground">
                Outreach credit left after
              </span>
              <span className="text-foreground">
                ${formatCents(Math.max(creditBeforeCents - creditUsedCents, 0))}
              </span>
            </div>
          )}
          {authorizedCents !== null && (
            <div className="flex justify-between border-t border-border p-4">
              <span className="font-medium text-foreground">Authorized</span>
              <span className="font-semibold text-foreground">
                ${formatCents(authorizedCents)}
              </span>
            </div>
          )}
          {creditUsedCents > 0 && (
            <div className="flex justify-between border-t border-border p-4">
              <span className="font-medium text-foreground">Charged today</span>
              <span className="font-semibold text-foreground">$0.00</span>
            </div>
          )}
        </Card>

        {settled.status !== 'noop' && !covered && (
          <Card className="p-4">
            <p className="text-sm text-muted-foreground">
              {settled.status === 'authorized'
                ? 'You are only charged for the calls we actually place, never more than the amount authorized. Anything we cannot complete is released back to you automatically.'
                : 'Nothing is charged yet. Closer to your send date we authorize the estimate, then you are only charged for the calls we actually place.'}
            </p>
          </Card>
        )}
      </div>
    )
  }

  const body = () => {
    if (!hasDetails) {
      return (
        <Alert variant="destructive">
          <AlertDescription>
            Some details are missing. Go back and finish each step, then return
            to payment.
          </AlertDescription>
        </Alert>
      )
    }

    if (createDraftMutation.isError) {
      return (
        <Alert variant="destructive">
          <AlertDescription>
            {messageForStatus(
              statusOf(createDraftMutation.error),
              "We couldn't set up your payment just now. Try again.",
            )}
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              variant="alertOutline"
              size="small"
              onClick={() => createDraft()}
            >
              Try again
            </Button>
          </AlertAction>
        </Alert>
      )
    }

    // Any settled outcome (authorized/deferred/noop) shows the success screen;
    // hold_failed is NOT settled and falls through to its retry card below.
    if (outcome && isSettled(outcome)) {
      return renderSuccess(outcome)
    }

    if (outcome?.status === 'hold_failed') {
      return (
        <div className="flex flex-col items-start gap-2">
          <Alert variant="destructive">
            <AlertTitle>Your card was declined</AlertTitle>
            <AlertDescription>
              Try a different card to authorize this send.
            </AlertDescription>
            <AlertAction>
              <Button
                type="button"
                variant="alertOutline"
                size="small"
                onClick={tryAnotherCard}
              >
                Try another card
              </Button>
            </AlertAction>
          </Alert>
          <ManagePaymentMethodsButton />
        </div>
      )
    }

    if (!draft?.coversTotal && cardIntentMutation.isError && !clientSecret) {
      return (
        <Alert variant="destructive">
          <AlertDescription>
            We couldn&apos;t start a secure payment. Try again.
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              variant="alertOutline"
              size="small"
              onClick={tryAnotherCard}
            >
              Try again
            </Button>
          </AlertAction>
        </Alert>
      )
    }

    if (!draft || (!draft.coversTotal && !clientSecret)) {
      return (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2Icon className="size-4 animate-spin" />
          Preparing your payment…
        </p>
      )
    }

    return (
      <div className="space-y-6">
        <Card className="gap-2 p-4">
          {/* Breakdown from server-derived cents only: the calls subtotal is
              the total minus the number fee (never a client price × count). */}
          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">
              Calls ({draft.billableCount.toLocaleString()} reachable)
            </span>
            <span className="text-foreground">
              ${formatCents(draft.amountInCents - draft.numberFeeInCents)}
            </span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">Outgoing number</span>
            <span className="text-foreground">
              ${formatCents(draft.numberFeeInCents)}
            </span>
          </div>
          {draft.promoCode && (
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">
                Promo code ({draft.promoCode})
              </span>
              <span className="text-foreground">
                -${formatCents(draft.promoDiscountInCents)}
              </span>
            </div>
          )}
          <div className="flex justify-between border-t border-border pt-2 text-sm">
            <span className="font-medium text-foreground">
              Amount to authorize
            </span>
            <span className="font-semibold text-foreground">
              ${formatCents(draft.amountDueInCents)}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            The outgoing number is a one-time rental to place the calls from.
            You are only charged for the calls we complete, never more than this
            total.
          </p>
        </Card>
        <PromoCodeSection
          promoCode={promoCode}
          setPromoCode={setPromoCode}
          promoError={promoError}
          isApplyingPromo={
            applyPromoMutation.isPending || removePromoMutation.isPending
          }
          appliedDiscount={
            draft.promoCode
              ? {
                  promotionCode: draft.promoCode,
                  minorUnitsAmount: draft.promoDiscountInCents,
                }
              : null
          }
          hasAppliedPromo={!!draft.promoCode}
          handleApplyPromoCode={() => {
            const code = promoCode.trim()
            if (code) applyPromoMutation.mutate(code)
          }}
          handleRemovePromoCode={() => removePromoMutation.mutate()}
        />
        {draft.coversTotal ? (
          <div className="space-y-3">
            <Button
              type="button"
              size="large"
              className="w-full"
              disabled={scheduleCoveredMutation.isPending}
              loading={scheduleCoveredMutation.isPending}
              onClick={() => scheduleCoveredMutation.mutate()}
            >
              Schedule robocall
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              Your promo code covers this robocall. No card needed.
            </p>
          </div>
        ) : clientSecret ? (
          <RobocallStripeElements
            clientSecret={clientSecret}
            draft={draft}
            onOutcome={onOutcome}
          />
        ) : null}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <Intro
        channel="robocall"
        title="Payment"
        body={
          draft?.coversTotal
            ? 'Your promo code covers this robocall, so there is nothing to charge.'
            : 'We save your card and authorize the estimated cost now. You are not charged yet. Once your calls go out we charge the final amount, and only for the calls we actually place.'
        }
      />
      {body()}
    </div>
  )
}

const RobocallStripeElements = ({
  clientSecret,
  draft,
  onOutcome,
}: {
  clientSecret: string
  draft: RobocallDraftCreateResponse
  onOutcome: (outcome: RobocallAuthorizeResponse, outreachId?: number) => void
}) => {
  const { stripePromise, loadFailed, retry } = useStripeLoader(true)

  if (loadFailed) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{STRIPE_LOAD_FAILED_MESSAGE}</AlertDescription>
        <AlertAction>
          <Button
            type="button"
            variant="alertOutline"
            size="small"
            onClick={retry}
          >
            Try again
          </Button>
        </AlertAction>
      </Alert>
    )
  }

  if (!stripePromise) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" />
        Preparing your payment…
      </p>
    )
  }

  return (
    <Elements
      key={clientSecret}
      stripe={stripePromise}
      options={{ clientSecret, appearance: elementsAppearance() }}
    >
      <RobocallPayForm
        outreachId={draft.outreachId}
        amountInCents={draft.amountDueInCents}
        onOutcome={onOutcome}
      />
    </Elements>
  )
}

interface RobocallPayFormProps {
  outreachId: number
  amountInCents: number
  onOutcome: (outcome: RobocallAuthorizeResponse, outreachId?: number) => void
}

// The card-entry + authorize form, mounted inside <Elements> so it can confirm
// the SetupIntent. On submit it vaults the card, reads the payment method, then
// places the hold and hands the outcome up.
const RobocallPayForm = ({
  outreachId,
  amountInCents,
  onOutcome,
}: RobocallPayFormProps) => {
  const stripe = useStripe()
  const elements = useElements()
  const [confirming, setConfirming] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  // The payment method vaulted by the first successful confirmSetup. A
  // SetupIntent confirms once, so a retry after an authorize FAILURE (a
  // network drop / 5xx, not the hold_failed 200 body) must reuse this and skip
  // re-confirming — re-confirming an already-succeeded SetupIntent errors and
  // would strand the user short of the idempotent server authorize retry.
  const [vaultedPaymentMethodId, setVaultedPaymentMethodId] = useState<
    string | null
  >(null)

  const authorizeMutation = useMutation({
    mutationFn: async (paymentMethodId: string) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/robocall/:outreachId/authorize',
        { outreachId: String(outreachId), paymentMethodId },
      )
      return data
    },
    onSuccess: (outcome: RobocallAuthorizeResponse) =>
      onOutcome(outcome, outreachId),
    onError: (err) =>
      setSubmitError(
        messageForStatus(
          statusOf(err),
          "We couldn't authorize your card. Try again.",
        ),
      ),
  })

  // One authorize at a time: block a second submit while confirm or authorize
  // is in flight (the money op must not double-fire).
  const pending = confirming || authorizeMutation.isPending

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!stripe || !elements || pending) return
    setSubmitError(null)

    // Confirm only when no card has been vaulted yet; a retry after the card
    // was already vaulted goes straight to the idempotent server authorize.
    let paymentMethodId = vaultedPaymentMethodId
    if (!paymentMethodId) {
      setConfirming(true)
      const result = await stripe.confirmSetup({
        elements,
        redirect: 'if_required',
      })
      setConfirming(false)
      if (result.error) {
        setSubmitError(
          result.error.message ??
            "We couldn't save your card. Check your details and try again.",
        )
        return
      }
      const method = result.setupIntent?.payment_method
      paymentMethodId =
        typeof method === 'string' ? method : (method?.id ?? null)
      if (!paymentMethodId) {
        setSubmitError("We couldn't read your saved card. Try again.")
        return
      }
      setVaultedPaymentMethodId(paymentMethodId)
    }

    authorizeMutation.mutate(paymentMethodId)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Link is disabled here (robocall only): it can vault a bank account,
          and ACH cannot back a manual-capture hold — the card-only SetupIntent
          would reject it anyway, so showing it is a dead end. Other flows keep
          Link. Apple/Google Pay stay: they are card-backed and hold-safe. */}
      <PaymentElement
        options={{ layout: 'tabs', wallets: { link: 'never' } }}
      />
      {submitError && (
        <p role="alert" className="text-sm text-destructive">
          {submitError}
        </p>
      )}
      <Button
        type="submit"
        size="large"
        className="w-full"
        disabled={!stripe || pending}
        loading={pending}
      >
        Authorize ${formatCents(amountInCents)}
      </Button>
      <div className="flex justify-center">
        <ManagePaymentMethodsButton />
      </div>
    </form>
  )
}
