import { useState } from 'react'
import { EMAIL_THEMES } from '@goodparty_org/contracts'
import {
  Alert,
  AlertDescription,
  Button,
  Input,
  Label,
  Separator,
} from '@styleguide'
import { CircleAlertIcon } from '@styleguide/components/ui/icons'
import { Intro } from '../social/Intro'
import { EmailPreview } from './EmailPreview'
import {
  apiErrorMessage,
  sendEmailTest,
  useChangeForwardTo,
  useEmailSend,
  useEmailSender,
} from './emailApi'
import { EmailSummary, LetterSummaryRow } from './EmailSummary'
import { formatCount, nextWarmingCap } from './emailFlow.util'
import {
  isBlockError,
  isLetter,
  toContent,
  type EmailComposeState,
} from './emailForm.util'
import type { EmailSurface } from './emailSurface'
import {
  creditLines,
  creditRowLabel,
  useOutreachCredit,
} from 'app/dashboard/outreach/util/outreachCredit'

interface EmailReviewStepProps {
  surface: EmailSurface
  compose: EmailComposeState
  draftId: number | null
  sendLabel: string
  audienceName?: string | null
  // Opens compose on the field a refused test send names.
  onFixBlock: (message: string) => void
  // A letter's Review: its details link back to the step that sets them.
  onEdit?: (step: 'audience' | 'schedule' | 'write') => void
}

export const EmailReviewStep = ({
  surface,
  compose,
  draftId,
  sendLabel,
  audienceName = null,
  onFixBlock,
  onEdit,
}: EmailReviewStepProps) => {
  const letter = isLetter(compose)
  const { data: sender } = useEmailSender(surface.isServe)
  const { data: send } = useEmailSend(surface.isServe, draftId)
  const changeForwardTo = useChangeForwardTo(surface.isServe)
  const [editing, setEditing] = useState(false)
  const [address, setAddress] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<string | null>(null)
  const [testError, setTestError] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const sendTest = async () => {
    if (draftId === null) return
    setTesting(true)
    setTestError(null)
    setTestResult(null)
    try {
      const { sentTo } = await sendEmailTest(surface.isServe, draftId)
      setTestResult(letter ? `Sent to ${sentTo}` : `Test sent to ${sentTo}.`)
    } catch (e) {
      setTestError(apiErrorMessage(e))
    } finally {
      setTesting(false)
    }
  }

  const estimate = send?.estimate ?? null
  const outreachCredit = useOutreachCredit()
  const lines =
    outreachCredit.active && !surface.isServe && estimate
      ? creditLines(estimate.priceCents, outreachCredit.balanceCents)
      : null
  const capped =
    estimate !== null && estimate.audienceCount > estimate.recipientCap

  const saveAddress = async () => {
    setSaving(true)
    setError(null)
    try {
      await changeForwardTo(address.trim())
      setEditing(false)
      setAddress('')
    } catch (e) {
      setError(apiErrorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const testButton = (label: string) => (
    <Button
      type="button"
      size="small"
      variant="outline"
      loading={testing}
      disabled={draftId === null}
      onClick={() => {
        void sendTest()
      }}
    >
      {label}
    </Button>
  )
  // Always mounted, so each new result is announced.
  const letterTestStatus = (
    <div role="status" aria-live="polite" className="space-y-2">
      {testResult && (
        <p className="text-xs text-muted-foreground">{testResult}</p>
      )}
      {testError && (
        <p className="text-xs text-destructive">
          Couldn&apos;t send the test. Try again.
        </p>
      )}
      {testError && isBlockError(testError) && (
        <Button
          type="button"
          size="small"
          variant="outline"
          onClick={() => onFixBlock(testError)}
        >
          Fix the email
        </Button>
      )}
    </div>
  )
  const testStatus = (
    <>
      {testResult && (
        <p className="text-xs text-muted-foreground">{testResult}</p>
      )}
      {testError && <p className="text-xs text-destructive">{testError}</p>}
      {testError && isBlockError(testError) && (
        <Button
          type="button"
          size="small"
          variant="outline"
          onClick={() => onFixBlock(testError)}
        >
          Fix the email
        </Button>
      )}
    </>
  )

  return (
    <div className="space-y-6">
      {/* A letter keeps its own title with credit too: the credit shows as
          its own rows in the summary. */}
      <Intro
        title={lines && !letter ? 'Review and pay' : surface.review.title}
        body={
          lines && !letter
            ? 'Review your details and pay.'
            : surface.review.caption
        }
      />

      <EmailSummary
        surface={surface}
        subtitle={compose.subject}
        audienceName={audienceName}
        reach={
          estimate && {
            count: estimate.recipientCap,
            outOf: estimate.audienceCount,
          }
        }
        reachNote={
          capped &&
          estimate &&
          sender && (
            <dd className="text-muted-foreground">
              This send can reach up to {formatCount(estimate.recipientCap)}{' '}
              {surface.recipientsNoun}.
              {nextWarmingCap(sender.warmingStep) !== null
                ? ' You can reach more on your next send.'
                : ''}
            </dd>
          )
        }
        priceCents={estimate?.priceCents ?? null}
        credit={
          lines
            ? {
                label: creditRowLabel(lines.leftCents),
                cents: lines.creditCents,
              }
            : undefined
        }
        when={sendLabel}
        onEditWhen={onEdit ? () => onEdit('schedule') : undefined}
        onEditAudience={onEdit ? () => onEdit('audience') : undefined}
        letter={letter}
      >
        {sender && letter && (
          <>
            <LetterSummaryRow label="Replies">
              {editing ? (
                <span className="min-w-0 truncate px-1 text-right text-foreground">
                  {sender.forwardToEmail}
                </span>
              ) : (
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  className="max-w-full"
                  aria-label={`Change reply address: ${sender.forwardToEmail}`}
                  onClick={() => setEditing(true)}
                >
                  <span className="min-w-0 truncate">
                    {sender.forwardToEmail}
                  </span>
                </Button>
              )}
            </LetterSummaryRow>
            {sender.pendingForwardToEmail && (
              <dd className="text-muted-foreground">
                Check {sender.pendingForwardToEmail} for a link to confirm the
                change.
              </dd>
            )}
          </>
        )}
        {sender && !letter && (
          <div>
            <dt className="text-muted-foreground">Replies</dt>
            <dd className="font-medium text-foreground">
              Replies go to {sender.forwardToEmail}{' '}
              {!editing && (
                <Button
                  type="button"
                  variant="link"
                  size="small"
                  className="h-auto px-1"
                  onClick={() => setEditing(true)}
                >
                  Change
                </Button>
              )}
            </dd>
            {sender.pendingForwardToEmail && (
              <dd className="text-muted-foreground">
                Check {sender.pendingForwardToEmail} for a link to confirm the
                change.
              </dd>
            )}
          </div>
        )}
      </EmailSummary>

      {editing && (
        <div className="space-y-2">
          <Label htmlFor="email-forward-to">Send replies to</Label>
          <Input
            id="email-forward-to"
            type="email"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
          <div className="flex gap-2">
            <Button
              type="button"
              size="small"
              disabled={!address.trim()}
              loading={saving}
              onClick={() => {
                void saveAddress()
              }}
            >
              Save address
            </Button>
            <Button
              type="button"
              size="small"
              variant="ghost"
              onClick={() => setEditing(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {isLetter(compose) ? (
        // The photo_letter email on its template tint, the test send at the
        // top right of the panel.
        <section aria-labelledby="email-review-email" className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <h2
              id="email-review-email"
              className="text-base font-semibold text-foreground"
            >
              Your email
            </h2>
            {onEdit && (
              <Button
                type="button"
                variant="link"
                size="inline"
                onClick={() => onEdit('write')}
              >
                Edit email
              </Button>
            )}
          </div>
          {/* gp-api's render already pads the email on this same tint, so
              the panel adds no padding or frame of its own around it. */}
          <div
            className="@container -mx-6 flex flex-col overflow-hidden lg:-mx-8 lg:rounded-2xl"
            style={{ backgroundColor: EMAIL_THEMES[compose.theme].colors.bg }}
          >
            <div
              className="flex flex-col items-end gap-2 px-6 pt-6 text-right lg:px-8 lg:pt-8"
              data-testid="email-test-send"
            >
              {testButton('Send a test to myself')}
              {letterTestStatus}
              {previewError && (
                <Alert
                  variant="destructive"
                  icon={<CircleAlertIcon />}
                  className="text-left"
                >
                  <AlertDescription>
                    {`Preview could not update. ${previewError}`}
                  </AlertDescription>
                </Alert>
              )}
            </div>
            {/* The subject row the editor draws at the top of the sheet,
                read-only. It continues gp-api's card, which starts 24px
                into the frame and is 600px wide with 48px gutters (24px in
                from each side, with 20px gutters, once the frame is 620px or
                narrower), so the frame is pulled up under it. */}
            <div className="relative z-10 mx-6 mt-4 rounded-t-2xl bg-background @min-[621px]:mx-auto @min-[621px]:w-full @min-[621px]:max-w-[600px]">
              <div
                className="flex items-start gap-2 px-5 py-4 @min-[621px]:px-12"
                data-testid="email-review-subject"
              >
                <span className="shrink-0 py-1 text-sm leading-6 text-muted-foreground">
                  Subject
                </span>
                <p className="min-w-0 flex-1 py-1 text-sm leading-6 font-semibold text-foreground">
                  {compose.subject.trim() || 'No subject yet'}
                </p>
              </div>
              <Separator />
              {/* gp-api rounds the letter's card, so its top corners would
                  show the tint under this row; this covers them with the
                  card's own white padding. */}
              <div
                aria-hidden
                className="absolute inset-x-0 top-full h-4 bg-background"
              />
            </div>
            <div className="-mt-6">
              <EmailPreview
                serve={surface.isServe}
                content={toContent(compose)}
                bare
                onErrorChange={setPreviewError}
              />
            </div>
          </div>
        </section>
      ) : (
        <>
          <EmailPreview
            serve={surface.isServe}
            content={toContent(compose)}
            subject={compose.subject}
          />

          <div className="space-y-3">
            <div className="space-y-2" data-testid="email-test-send">
              {testButton('Send me a test')}
              {testStatus}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
