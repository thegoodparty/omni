'use client'

import { useEffect, useRef, useState } from 'react'
import { getImageAspectWarning } from '@goodparty_org/contracts'
import { formatInTimeZone } from 'date-fns-tz'
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  cn,
  PhoneMessagePreview,
} from '@styleguide'
import {
  CircleAlertIcon,
  EyeIcon,
  GiftIcon,
  InfoIcon,
  Loader2Icon,
  MessageSquareIcon,
} from '@styleguide/components/ui/icons'
import { useCampaign } from '@shared/hooks/useCampaign'
import CheckoutPayment from 'app/dashboard/purchase/components/CheckoutPayment'
import PurchaseError from 'app/dashboard/purchase/components/PurchaseError'
import { useCheckoutSession } from 'app/dashboard/purchase/components/CheckoutSessionProvider'
import {
  completeCheckoutSession,
  completeFreePurchase,
} from 'app/dashboard/purchase/utils/purchaseFetch.utils'
import { Spinner } from '@styleguide'
import { useWinPerCampaignPricingFlag } from '@shared/experiments/winPerCampaignPricingFlag'
import { FREE_TEXTS_OFFER } from 'app/dashboard/outreach/constants'
import {
  creditLines,
  creditRowLabel,
  useOutreachCredit,
} from 'app/dashboard/outreach/util/outreachCredit'
import {
  formatOutreachCost,
  outreachCostCents,
} from 'app/dashboard/outreach/util/outreachPricing'
import { PURCHASE_TYPES } from 'helpers/purchaseTypes'
import { z } from 'zod'
import type { FlowShellCta } from '../OutreachFlowShell'
import { Intro } from '../social/Intro'
import { SMS_GREETING_PREVIEW, withSampleFirstName } from './smsCompose.util'

// A 400 from complete-free-purchase carries a user-fixable message (e.g.
// Peerly rejecting a banned link in the script) worth showing verbatim.
const purchaseErrorSchema = z.object({
  statusCode: z.literal(400),
  message: z.string(),
})

// The checkout-session endpoint returns amount in DOLLARS
// (stripe.service.ts divides amount_total by 100).
const money = (dollars: number): string =>
  dollars.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

// The pay form's id, so the shell footer's Pay button can submit it.
const PAY_FORM_ID = 'sms-review-pay-form'

// What the follow-up is for, in the official's words: no draws or models.
export const FOLLOW_UP_NOTE =
  "The follow-up goes to the groups you've heard from least, once replies are in."

const fmtDate = (d: Date) =>
  d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })

export interface SmsReviewCopy {
  title: string
  freeBody: string
  paidBody: string
  scheduleAction: string
  chargeNote: string
}

interface SmsReviewStepProps {
  // Display only. Serve's greeting carries a merge token fulfilment fills
  // per recipient, so the bubble shows a stand-in name instead of the token
  // — the script sent to the API is untouched.
  isServe: boolean
  // The channel the summary card names. Serve polls ride this step and read
  // "Poll"; every other caller is SMS.
  channelLabel?: string
  // Replaces the Win-worded title, caption, schedule button and charge note
  // for a caller whose thing sent is not a campaign (Serve polls).
  copy?: SmsReviewCopy
  name: string
  audienceName: string
  sendAt: Date
  // The campaign's zone for a Win send (the instant was built in it);
  // omitted for Serve, whose fixed-hour stamp is browser-local.
  timeZone?: string
  composedMessage: string
  imagePreviewUrl: string | null
  // Set on Win with the preview flag on: the preview is the same phone the
  // preview step showed, rather than a bare bubble.
  phonePreview?: { senderName: string | null }
  // Null only in build mode, where the reach count comes from the
  // recommendation the candidate picked and may not be known at all. The
  // rows it feeds are omitted rather than printed as 0.
  contactCount: number | null
  pricePerContact: number
  // A priority text's follow-up, bought with it: how many of contactCount go
  // out later, and when. The rest go out on sendAt.
  followUp?: { count: number; sendAt: Date }
  outreachId: number | null
  // The PeerlyPhoneList row id. gp-api reads it only for a draft paid before
  // its build finished; a draft that names its list is billed for that list.
  phoneListBuildId: string | null
  excludedOptedOutCount: number | null
  excludedDuplicatePhoneCount: number | null
  // Pay-before-ready (Win SMS hold billing): the total is the pre-pay estimate,
  // a ceiling the capture bills down to the actual reachable list — so the pay
  // card states the price as a ceiling instead of a flat charge.
  priceIsCeiling?: boolean
  // Draft creation happens in the flow; until it lands there is no session
  // to fetch, so the pay card shows a preparing state.
  preparing: boolean
  prepareError: boolean
  // Why the draft was refused, when the server said. Shown under the generic
  // line so support is not left guessing.
  prepareErrorMessage?: string | null
  // The phone-list build itself (not the draft-creation step `prepareError`
  // covers) resolved to `failed` — distinct because the fix is different:
  // there's a fresh build to request, not a draft to retry.
  buildFailed?: boolean
  retryingBuild?: boolean
  onRetryBuild?: () => void
  // The candidate cannot send yet (milestone 2's gate), so this reads back
  // what they built with no schedule rows and no checkout — the flow's own
  // CTA saves it as a draft instead (design: flowReview's preClear branch).
  readOnlySummary?: boolean
  // paid=false on the free-texts redemption path — the success screen only
  // fetches a Stripe receipt for a real charge.
  // held: the card was authorized for a hold that captures when it sends,
  // so nothing was charged at payment.
  onComplete: (paid: boolean, held?: boolean) => Promise<void>
  // Win with per-campaign pricing: the flow shell's footer carries the primary
  // button (Schedule outreach / Complete purchase), so this step reports it
  // up and drops its own. Without it the button stays in the body.
  onFooterCtaChange?: (cta: FlowShellCta | null) => void
}

export const SmsReviewStep = ({
  isServe,
  channelLabel = 'SMS',
  copy,
  name,
  audienceName,
  sendAt,
  timeZone,
  composedMessage,
  imagePreviewUrl,
  phonePreview,
  contactCount,
  pricePerContact,
  followUp,
  outreachId,
  phoneListBuildId,
  excludedOptedOutCount,
  excludedDuplicatePhoneCount,
  priceIsCeiling = false,
  preparing,
  prepareError,
  prepareErrorMessage,
  buildFailed = false,
  retryingBuild = false,
  onRetryBuild,
  readOnlySummary = false,
  onComplete,
  onFooterCtaChange,
}: SmsReviewStepProps) => {
  const [campaign] = useCampaign()
  const { checkoutSession, error, setError, fetchClientSecret } =
    useCheckoutSession()
  const [preview, setPreview] = useState(false)
  const [isRedeeming, setIsRedeeming] = useState(false)
  const [payError, setPayError] = useState(false)
  const [payErrorMessage, setPayErrorMessage] = useState<string | null>(null)
  // What Stripe is actually charging once the form has priced the session,
  // which is the only figure that reflects an applied promo code. Null until
  // the form reports it, so the summary falls back to the session amount.
  const [liveTotalDollars, setLiveTotalDollars] = useState<number | null>(null)
  // A declined or failed card confirm. The form stays mounted so the
  // candidate can try another card on the same session; swapping in the
  // purchase-error card read as "Failed to initialize purchase" and forced a
  // Back that minted a new draft and session (Dujuan Thomas, 2026-10-06).
  const [cardError, setCardError] = useState<string | null>(null)
  const [paySubmitting, setPaySubmitting] = useState(false)
  const [payFormReady, setPayFormReady] = useState(false)
  const isRedeemingRef = useRef(false)
  const hasFetchedSession = useRef(false)

  const hasFreeTextsOffer = Boolean(campaign?.hasFreeTextsOffer)
  const { enabled: planPricingEnabled } = useWinPerCampaignPricingFlag()
  // A send the offer fully covers is never a hold: gp-api prices it $0, and
  // the flow waits for the built list before it opens checkout for one.
  const isFree =
    checkoutSession?.amount === 0 ||
    (hasFreeTextsOffer &&
      contactCount !== null &&
      contactCount <= FREE_TEXTS_OFFER.COUNT)
  // The Nov 23 review: one wording and one credit row whether or not the send
  // is free. A campaign on the free-texts offer, Serve and the build-mode
  // summary keep theirs.
  const pricingReview =
    planPricingEnabled && !isServe && !hasFreeTextsOffer && !readOnlySummary
  const footerMode = pricingReview && Boolean(onFooterCtaChange)
  const credit = useOutreachCredit()
  const costCents =
    contactCount === null
      ? null
      : outreachCostCents(contactCount, pricePerContact)
  const lines =
    credit.active && !isServe && costCents !== null
      ? creditLines(costCents, credit.balanceCents)
      : null
  const freeTextsDollars = lines
    ? lines.creditCents / 100
    : hasFreeTextsOffer && contactCount !== null
      ? Math.min(contactCount, FREE_TEXTS_OFFER.COUNT) * pricePerContact
      : 0
  const stripeDollars = liveTotalDollars ?? checkoutSession?.amount ?? 0
  // An immediate charge already has the free texts or credit off its amount.
  // A hold does not, so the total takes them off here the way capture will.
  // A remainder under the Stripe minimum is forgiven, as it is on the
  // immediate path.
  const heldRemainderDollars = Math.max(
    0,
    stripeDollars - (checkoutSession?.isHold ? freeTextsDollars : 0),
  )
  const totalDollars = isFree
    ? 0
    : lines && checkoutSession?.isHold && heldRemainderDollars < 0.5
      ? 0
      : heldRemainderDollars
  // The card is authorized for the hold, not the total, until capture.
  const showsLargerHold =
    Boolean(checkoutSession?.isHold) && stripeDollars > totalDollars
  // The provider's error is set both when the session could not be created
  // and, by the form, when a confirm fails. Only the first is fatal to the
  // step; once a session exists an error is a card problem to show inline.
  const sessionError = Boolean(error) && !checkoutSession
  const inlineCardError = cardError ?? (checkoutSession ? error : null)
  // No checkout session exists before the draft is saved, so the total is
  // the same estimate the audience step priced.
  const summaryDollars =
    contactCount === null
      ? null
      : lines
        ? lines.totalCents / 100
        : isFree
          ? 0
          : contactCount * pricePerContact - freeTextsDollars

  useEffect(() => {
    if (readOnlySummary || !outreachId || hasFetchedSession.current) return
    hasFetchedSession.current = true
    fetchClientSecret().catch(() => {
      // Surfaced through the provider's error state below.
    })
  }, [outreachId, fetchClientSecret, readOnlySummary])

  const handleFreeComplete = async () => {
    if (isRedeemingRef.current) return
    isRedeemingRef.current = true
    setIsRedeeming(true)
    try {
      const response = await completeFreePurchase(PURCHASE_TYPES.TEXT, {
        contactCount: contactCount ?? 0,
        outreachType: 'p2p',
        outreachId: outreachId ?? undefined,
        phoneListBuildId: phoneListBuildId ?? undefined,
      })
      if (!response.ok) {
        const parsed = purchaseErrorSchema.safeParse(response.data)
        setPayErrorMessage(parsed.success ? parsed.data.message : null)
        setPayError(true)
        return
      }
      await onComplete(false)
    } catch {
      setPayErrorMessage(null)
      setPayError(true)
    } finally {
      isRedeemingRef.current = false
      setIsRedeeming(false)
    }
  }

  const handlePaidComplete = async (sessionId: string) => {
    // Reached only after Stripe confirmed the card, so a decline shown from
    // an earlier attempt is stale while the flow moves to the success screen.
    setCardError(null)
    setError(null)
    const response = await completeCheckoutSession(sessionId)
    if (!response.ok) {
      const parsed = purchaseErrorSchema.safeParse(response.data)
      if (parsed.success) {
        setPayErrorMessage(parsed.data.message)
        setPayError(true)
        return
      }
      // The card is already charged, so this is not a card problem: show the
      // purchase error card, not the inline decline. The throw stays so
      // CheckoutForm's onError still reports the error and snackbars.
      setPayError(true)
      throw new Error('Failed to complete purchase')
    }
    await onComplete(true, Boolean(checkoutSession?.isHold))
  }

  // What the footer button does, from the same states the body walks below.
  const footerAction: 'free' | 'pay' | null =
    readOnlySummary ||
    buildFailed ||
    prepareError ||
    preparing ||
    !outreachId ||
    (!isFree && !checkoutSession && !error) ||
    payError ||
    sessionError
      ? null
      : isFree
        ? 'free'
        : 'pay'
  // The footer's onClick is stable: it reads the latest handler from here.
  const completeFreeRef = useRef(handleFreeComplete)
  useEffect(() => {
    completeFreeRef.current = handleFreeComplete
  })
  useEffect(() => {
    if (!footerMode || !onFooterCtaChange) return
    onFooterCtaChange(
      footerAction === 'free'
        ? {
            label: 'Schedule outreach',
            onClick: () => {
              void completeFreeRef.current()
            },
            disabled: isRedeeming,
            loading: isRedeeming,
          }
        : footerAction === 'pay'
          ? {
              label: 'Complete purchase',
              onClick: () => {
                const form = document.getElementById(PAY_FORM_ID)
                if (form instanceof HTMLFormElement) form.requestSubmit()
              },
              disabled: !payFormReady,
              loading: paySubmitting,
            }
          : null,
    )
    return () => onFooterCtaChange(null)
  }, [
    footerMode,
    footerAction,
    isRedeeming,
    payFormReady,
    paySubmitting,
    onFooterCtaChange,
  ])

  const payBlock = readOnlySummary ? null : buildFailed ? (
    <Alert variant="destructive">
      <AlertDescription>
        We couldn&apos;t prepare this audience. Try again.
      </AlertDescription>
      <AlertAction>
        <Button
          type="button"
          variant="alertOutline"
          size="small"
          onClick={onRetryBuild}
          disabled={retryingBuild}
          loading={retryingBuild}
        >
          Try again
        </Button>
      </AlertAction>
    </Alert>
  ) : prepareError ? (
    <Alert variant="destructive">
      <AlertDescription>
        <p>
          We couldn&apos;t set up your purchase. Go back a step and try again.
        </p>
        {prepareErrorMessage && <p>{prepareErrorMessage}</p>}
      </AlertDescription>
    </Alert>
  ) : preparing ||
    !outreachId ||
    // The paid card and its "$X due today" note render only once the
    // session amount is known — mounting earlier flashed "$0.00 due
    // today" while Stripe loaded.
    (!isFree && !checkoutSession && !error) ? (
    <div className="flex justify-center py-6">
      <Spinner />
    </div>
  ) : payError || sessionError ? (
    <PurchaseError
      serverError={
        payErrorMessage ?? (sessionError ? error : null) ?? undefined
      }
    />
  ) : isFree ? (
    footerMode ? null : (
      <Button
        type="button"
        size="large"
        className="w-full"
        onClick={handleFreeComplete}
        disabled={isRedeeming}
        loading={isRedeeming}
      >
        {pricingReview
          ? 'Schedule outreach'
          : (copy?.scheduleAction ?? 'Schedule text')}
      </Button>
    )
  ) : (
    <>
      <Card className="gap-3 p-4">
        <p className="font-medium text-foreground">Payment details</p>
        <CheckoutPayment
          onPaymentSuccess={handlePaidComplete}
          onPaymentError={setCardError}
          onTotalChange={setLiveTotalDollars}
          walletsAndAccordion={planPricingEnabled}
          {...(footerMode && {
            formId: PAY_FORM_ID,
            hideSubmit: true,
            onSubmittingChange: setPaySubmitting,
            onReadyChange: setPayFormReady,
          })}
        />
      </Card>
      {inlineCardError && (
        <Alert
          variant="destructive"
          icon={<CircleAlertIcon className="size-4" />}
        >
          <AlertTitle>Your payment didn&apos;t go through</AlertTitle>
          <AlertDescription>{inlineCardError}</AlertDescription>
        </Alert>
      )}
      {!pricingReview && (
        <Alert variant="info" icon={<InfoIcon className="size-4" />}>
          <AlertTitle>
            {priceIsCeiling
              ? `Up to $${money(totalDollars)}`
              : `$${money(totalDollars)} due today`}
          </AlertTitle>
          <AlertDescription>
            <p>
              {priceIsCeiling
                ? 'Charged for your reachable list, up to this amount. Your Pro subscription is billed separately.'
                : (copy?.chargeNote ??
                  'One-time charge for this text. Your Pro subscription is billed separately.')}
            </p>
            {showsLargerHold && (
              <p>{`Your bank may show a temporary hold of $${money(stripeDollars)}.`}</p>
            )}
          </AlertDescription>
        </Alert>
      )}
    </>
  )
  return (
    <div className="space-y-6">
      <Intro
        title={
          readOnlySummary
            ? 'Review and verify'
            : pricingReview
              ? 'Review and pay'
              : (copy?.title ?? (isFree ? 'Review and send' : 'Review & pay'))
        }
        body={
          readOnlySummary
            ? 'Review your text, then verify your campaign so it can send.'
            : pricingReview
              ? 'Review your details and pay.'
              : isFree
                ? (copy?.freeBody ??
                  'Review your text details and schedule your send.')
                : (copy?.paidBody ??
                  'Review your text details and complete your payment.')
        }
      />

      <Card className="gap-0 overflow-hidden p-0">
        <div className="flex items-center gap-3 px-4 py-4">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-info-light">
            <MessageSquareIcon className="size-6 text-foreground" />
          </span>
          <div className="min-w-0">
            <p className="font-medium text-foreground">{channelLabel}</p>
            <p className="truncate text-sm text-muted-foreground">{name}</p>
          </div>
        </div>
        <div className="border-t border-border px-4 py-4">
          <dl className="space-y-1.5 text-sm">
            {!readOnlySummary && (
              <>
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Send date</dt>
                  <dd className="text-foreground">
                    {timeZone
                      ? formatInTimeZone(sendAt, timeZone, 'EEE, MMM d, yyyy')
                      : fmtDate(sendAt)}
                  </dd>
                </div>
                {followUp && (
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">Follow-up</dt>
                    <dd className="text-right text-foreground">
                      {followUp.count.toLocaleString()} on{' '}
                      {fmtDate(followUp.sendAt)}
                    </dd>
                  </div>
                )}
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Send time</dt>
                  <dd className="text-foreground">
                    {timeZone
                      ? formatInTimeZone(sendAt, timeZone, 'h:mm a')
                      : sendAt.toLocaleTimeString('en-US', {
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                  </dd>
                </div>
              </>
            )}
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Audience</dt>
              <dd className="truncate text-foreground">{audienceName}</dd>
            </div>
            {contactCount !== null && (
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">People</dt>
                <dd className="text-foreground">
                  {contactCount.toLocaleString()}
                </dd>
              </div>
            )}
            {followUp && !readOnlySummary && (
              <p className="text-xs text-muted-foreground">{FOLLOW_UP_NOTE}</p>
            )}
            {!!excludedOptedOutCount && (
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Excluded (opted out)</dt>
                <dd className="text-muted-foreground">
                  {excludedOptedOutCount.toLocaleString()}
                </dd>
              </div>
            )}
            {!!excludedDuplicatePhoneCount && (
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">
                  Duplicate numbers removed
                </dt>
                <dd className="text-muted-foreground">
                  {excludedDuplicatePhoneCount.toLocaleString()}
                </dd>
              </div>
            )}
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Price per outreach</dt>
              <dd className="text-foreground">${pricePerContact.toFixed(3)}</dd>
            </div>
            {lines && costCents !== null && (
              <>
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Cost</dt>
                  <dd className="text-foreground">
                    {formatOutreachCost(costCents)}
                  </dd>
                </div>
                {lines.creditCents > 0 && (
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">
                      {creditRowLabel(lines.leftCents)}
                    </dt>
                    <dd className="text-foreground">
                      {`\u2212${formatOutreachCost(lines.creditCents)}`}
                    </dd>
                  </div>
                )}
              </>
            )}
            {hasFreeTextsOffer && (
              <div className="flex items-center justify-between gap-4 pt-1 text-sm font-medium text-link">
                <span className="flex items-center gap-2">
                  <GiftIcon className="size-4" />
                  {planPricingEnabled
                    ? 'Outreach credit applied'
                    : `${FREE_TEXTS_OFFER.COUNT.toLocaleString()} free texts included`}
                </span>
                {freeTextsDollars > 0 && (
                  <span>{`\u2212$${money(freeTextsDollars)}`}</span>
                )}
              </div>
            )}
          </dl>
        </div>
        {/* A build-mode summary with no count has no total to state, and a
            fabricated $0.00 would read as "free". */}
        <div
          className="flex items-center justify-between border-t border-border px-4 py-4"
          hidden={readOnlySummary && summaryDollars === null}
        >
          <span className="font-medium text-foreground">Total</span>
          <span className="font-semibold text-foreground">
            {readOnlySummary ? (
              summaryDollars !== null && summaryDollars > 0 ? (
                `$${money(summaryDollars)}`
              ) : lines ? (
                '$0.00'
              ) : (
                'Free'
              )
            ) : prepareError || buildFailed || sessionError ? (
              '\u2014'
            ) : preparing || (!isFree && !checkoutSession) ? (
              <Loader2Icon className="size-4 animate-spin" />
            ) : isFree ? (
              lines ? (
                '$0.00'
              ) : (
                'Free'
              )
            ) : (
              `$${money(totalDollars)}`
            )}
          </span>
        </div>
      </Card>

      {pricingReview && payBlock}

      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={() => setPreview((v) => !v)}
      >
        <EyeIcon className="size-4" />
        {preview ? 'Hide preview' : 'Preview message'}
      </Button>

      {preview && phonePreview && (
        <PhoneMessagePreview
          className="items-center"
          imageUrl={imagePreviewUrl}
          script={withSampleFirstName(composedMessage)}
          senderName={phonePreview.senderName}
          getAspectWarning={getImageAspectWarning}
        />
      )}

      {preview && !phonePreview && (
        <div className="flex justify-center">
          <div
            className={cn(
              'w-full max-w-[280px] rounded-2xl rounded-bl-sm bg-primary p-3 text-sm text-primary-foreground',
            )}
          >
            {imagePreviewUrl && (
              /* eslint-disable-next-line @next/next/no-img-element -- local
                 object URL preview of an unuploaded file */
              <img
                src={imagePreviewUrl}
                alt="Attached"
                className="mb-2 max-h-48 w-full rounded-xl object-cover"
              />
            )}
            <p className="whitespace-pre-wrap">
              {isServe ? withSampleFirstName(composedMessage) : composedMessage}
            </p>
          </div>
        </div>
      )}

      {preview && isServe && (
        <p className="-mt-3 text-center text-xs text-muted-foreground">
          {SMS_GREETING_PREVIEW.caption}
        </p>
      )}

      {!pricingReview && payBlock}
    </div>
  )
}
