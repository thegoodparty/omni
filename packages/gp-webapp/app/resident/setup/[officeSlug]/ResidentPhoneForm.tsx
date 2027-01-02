'use client'

import { type FormEvent, useEffect, useState } from 'react'
import { useReverification, useUser } from '@clerk/nextjs'
import { AsYouType } from 'libphonenumber-js'
import {
  Alert,
  Button,
  Input,
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  Label,
} from '@styleguide'
import { clientRequest } from 'gpApi/typed-request'
import { isValidPhone } from '@shared/inputs/PhoneInput'
import { nextPhoneDigits } from 'app/sign-up/phoneUtils'
import ResidentFrame, { type ResidentFrameOffice } from 'app/join/ResidentFrame'
import { RESIDENT_SETUP_TOTAL_STEPS } from 'app/join/residentSteps'
import ResidentConsentBox from '../ResidentConsentBox'
import { RESIDENT_CONSENT_VERSION } from '../consentCopy'

type PendingPhone = {
  id: string
  phoneNumber: string
  prepareVerification: () => Promise<unknown>
  attemptVerification: (params: { code: string }) => Promise<{ id: string }>
  destroy: () => Promise<void>
}

type ClerkError = {
  errors?: { code?: string }[]
}

const codeOf = (error: unknown): string | undefined =>
  (error as ClerkError)?.errors?.[0]?.code

const RESEND_SECONDS = 30
const PHONE_FORM_ID = 'resident-phone-form'
const CODE_FORM_ID = 'resident-phone-code-form'

const INVALID_PHONE = 'Enter a 10-digit mobile number, like (555) 555-0100.'

// Clerk's own words read like a system message, so the cases a resident can
// fix get ours.
const sendErrorMessage = (error: unknown): string =>
  codeOf(error) === 'form_param_format_invalid'
    ? INVALID_PHONE
    : 'Couldn’t send the code. Check your connection and try again.'

const codeErrorMessage = (error: unknown): string => {
  switch (codeOf(error)) {
    case 'form_code_incorrect':
      return 'That code didn’t work. Check it or send a new one.'
    case 'verification_expired':
      return 'That code expired. Send a new one.'
    case 'verification_failed':
    case 'too_many_requests':
      return 'Too many tries. Send a new code and try again.'
    default:
      return 'We couldn’t check that code. Try again.'
  }
}

// The phone step a resident owes before the address. The number is verified by
// Clerk on the account the resident is already signed into: Clerk sends the
// code and answers whether it was right, so the proof stays on the vendor's
// side. gp-api then reads the verified primary back off Clerk and records it;
// the number is never sent to gp-api, because a typed number is not evidence of
// anything and this step exists to get evidence.
//
// A resident who came in through Google gave no consent on the join form, so
// this step asks for it, and stamps it on their seat once the number is
// verified.
//
// The page decides where to start, so a resident who verified a number for
// another office never sees this step at all.
export default function ResidentPhoneForm({
  officeSlug,
  office,
  step,
  needsConsent,
  onVerified,
}: {
  officeSlug: string
  office: ResidentFrameOffice
  step: number
  needsConsent: boolean
  onVerified: (consentGiven: boolean) => void
}): React.JSX.Element {
  const { user } = useUser()
  const officialName = office.officialName ?? 'your elected official'

  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [pendingPhone, setPendingPhone] = useState<PendingPhone | null>(null)
  const [verifiedId, setVerifiedId] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sendFailed, setSendFailed] = useState(false)
  const [inUse, setInUse] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [consentError, setConsentError] = useState<string | undefined>()
  const [resendIn, setResendIn] = useState(0)

  const phoneReady = isValidPhone(phone)
  const formatted = new AsYouType('US').input(phone)

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [verifying])

  useEffect(() => {
    if (resendIn <= 0) return
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [resendIn])

  // Adding a phone number and setting it primary are Clerk sensitive actions:
  // Clerk answers them with a reverification error when the resident's last
  // sign-in is older than the reverification window, and the prebuilt Clerk
  // components handle that for you. These calls go straight to the SDK, so the
  // hook is what puts the step-up prompt in front of a resident who needs it
  // and retries the call once they clear it.
  const sendCode = useReverification(async (phoneNumber: string) => {
    if (!user) return null
    // An unverified leftover from an abandoned attempt is the same number
    // again, and Clerk refuses a second copy of one already on the account.
    const existing = user.phoneNumbers.find(
      (p) => p.phoneNumber === phoneNumber,
    )
    const created = existing ?? (await user.createPhoneNumber({ phoneNumber }))
    await created.prepareVerification()
    return created
  })

  const setPrimaryPhone = useReverification(async (id: string) => {
    await user?.update({ primaryPhoneNumberId: id })
  })

  const send = async () => {
    if (submitting || !user) return
    const badPhone = !phoneReady
    const noConsent = needsConsent && !agreed
    setError(badPhone ? INVALID_PHONE : null)
    setConsentError(noConsent ? 'Check the box to join.' : undefined)
    if (badPhone || noConsent) return
    setSendFailed(false)
    setInUse(false)
    setSubmitting(true)
    try {
      const digits = phone.replace(/\D/g, '')
      const national = digits.length === 11 ? digits.slice(1) : digits
      const e164 = `+1${national}`
      const created = await sendCode(e164)
      if (!created) return
      setPendingPhone(created as PendingPhone)
      setCode('')
      setResendIn(RESEND_SECONDS)
      setVerifying(true)
    } catch (err) {
      if (codeOf(err) === 'form_identifier_exists') setInUse(true)
      else if (codeOf(err) === 'form_param_format_invalid')
        setError(sendErrorMessage(err))
      else setSendFailed(true)
    } finally {
      setSubmitting(false)
    }
  }

  const handleSend = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    void send()
  }

  const handleResend = async () => {
    if (submitting || resendIn > 0 || !pendingPhone) return
    setError(null)
    try {
      await pendingPhone.prepareVerification()
      setResendIn(RESEND_SECONDS)
    } catch {
      setError('We couldn’t send a new code. Try again.')
    }
  }

  const verify = async (value: string) => {
    if (submitting || !user || !pendingPhone || value.length !== 6) return
    setError(null)
    setSubmitting(true)
    // A retry after either half failed must not re-run the half that already
    // worked: the code is spent once Clerk accepts it, so an attempt that
    // verified is remembered before the primary-phone write that follows.
    let verified = verifiedId
    if (verified === null) {
      try {
        const attempt = await pendingPhone.attemptVerification({ code: value })
        verified = attempt.id
        setVerifiedId(attempt.id)
      } catch (err) {
        setError(codeErrorMessage(err))
        setSubmitting(false)
        return
      }
    }
    try {
      await setPrimaryPhone(verified)
      await clientRequest('POST /v1/resident-join/phone', { officeSlug })
      // The join stamps consent on a seat that has none, and leaves one
      // that has it alone, so a retry here is harmless.
      if (needsConsent) {
        await clientRequest('POST /v1/resident-join', {
          officeSlug,
          consentVersion: RESIDENT_CONSENT_VERSION,
        })
      }
    } catch {
      setError('We couldn’t save your number. Try again.')
      setSubmitting(false)
      return
    }
    setSubmitting(false)
    onVerified(needsConsent)
  }

  const handleVerify = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    void verify(code)
  }

  const changeNumber = async () => {
    setError(null)
    if (pendingPhone && verifiedId === null) {
      try {
        await pendingPhone.destroy()
      } catch {
        // The leftover is unverified, and a retry of the same number reuses
        // it rather than adding a second copy.
      }
    }
    setPendingPhone(null)
    setVerifiedId(null)
    setCode('')
    setVerifying(false)
  }

  if (verifying) {
    return (
      <ResidentFrame
        office={office}
        header="slim"
        step={{ current: step, total: RESIDENT_SETUP_TOTAL_STEPS }}
        onBack={submitting ? undefined : () => void changeNumber()}
        actions={
          <Button
            type="submit"
            form={CODE_FORM_ID}
            size="large"
            className="w-full"
            loading={submitting}
            disabled={code.length !== 6}
            data-testid="resident-phone-verify"
          >
            Verify
          </Button>
        }
      >
        <form
          id={CODE_FORM_ID}
          onSubmit={handleVerify}
          className="flex flex-col gap-6"
          data-testid="resident-phone-code-form"
        >
          <div className="flex flex-col gap-2">
            <h1
              data-setup-step-title
              tabIndex={-1}
              className="text-2xl font-semibold text-foreground outline-none"
            >
              What&rsquo;s the code we texted you?
            </h1>
            <p className="text-sm text-muted-foreground">
              We sent a 6-digit code to{' '}
              <span className="font-medium text-foreground">{formatted}</span>.
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <InputOTP
              maxLength={6}
              value={code}
              onChange={(value) => {
                setCode(value)
                setError(null)
                // The sixth digit checks the code: nobody has to find Verify.
                if (value.length === 6) void verify(value)
              }}
              containerClassName="justify-center"
              aria-invalid={error ? true : undefined}
              data-testid="resident-phone-otp-input"
            >
              <InputOTPGroup className="gap-2">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <InputOTPSlot key={i} index={i} />
                ))}
              </InputOTPGroup>
            </InputOTP>
            {error && (
              <p role="alert" className="text-center text-sm text-destructive">
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-4">
            {resendIn > 0 ? (
              <p className="text-sm text-muted-foreground">
                Resend code in 0:{String(resendIn).padStart(2, '0')}
              </p>
            ) : (
              <Button
                type="button"
                variant="ghost"
                onClick={() => void handleResend()}
                data-testid="resident-phone-resend"
              >
                Resend code
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              disabled={submitting}
              onClick={() => void changeNumber()}
              data-testid="resident-phone-back"
            >
              Change number
            </Button>
          </div>
        </form>
      </ResidentFrame>
    )
  }

  return (
    <ResidentFrame
      office={office}
      header="slim"
      step={{ current: step, total: RESIDENT_SETUP_TOTAL_STEPS }}
      actions={
        <Button
          type="submit"
          form={PHONE_FORM_ID}
          size="large"
          className="w-full"
          loading={submitting}
          data-testid="resident-phone-send"
        >
          Send code
        </Button>
      }
    >
      <form
        id={PHONE_FORM_ID}
        onSubmit={handleSend}
        noValidate
        className="flex flex-col gap-6"
        data-testid="resident-phone-form"
      >
        <div className="flex flex-col gap-2">
          <h1
            data-setup-step-title
            tabIndex={-1}
            className="text-2xl font-semibold text-foreground outline-none"
          >
            What&rsquo;s your mobile number?
          </h1>
          <p className="text-sm text-muted-foreground">
            {user?.primaryEmailAddress && needsConsent
              ? `Signed in as ${user.primaryEmailAddress.emailAddress}. `
              : ''}
            We&rsquo;ll text you a code to make sure it&rsquo;s yours.
          </p>
        </div>

        <div className="flex w-full flex-col gap-1.5">
          <Label htmlFor="resident-phone">Mobile phone</Label>
          <Input
            id="resident-phone"
            name="phone"
            type="tel"
            autoComplete="tel"
            placeholder="(555) 555-0100"
            value={formatted}
            onChange={(e) => {
              setPhone(nextPhoneDigits(phone, e.target.value))
              setError(null)
              setInUse(false)
            }}
            aria-invalid={error === INVALID_PHONE || inUse}
            aria-describedby={
              error || inUse ? 'resident-phone-error' : undefined
            }
          />
          {error && (
            <p
              id="resident-phone-error"
              role="alert"
              className="text-sm text-destructive"
            >
              {error}
            </p>
          )}
          {inUse && (
            <p
              id="resident-phone-error"
              role="alert"
              className="text-sm text-destructive"
              data-testid="resident-phone-in-use"
            >
              This number is already signed up. Try a different number.
            </p>
          )}
        </div>

        {needsConsent && (
          <ResidentConsentBox
            id="resident-phone-consent"
            officialName={officialName}
            checked={agreed}
            onCheckedChange={(checked) => {
              setAgreed(checked)
              setConsentError(undefined)
            }}
            error={consentError}
          />
        )}

        {sendFailed && (
          <Alert variant="destructive" data-testid="resident-phone-send-failed">
            <div className="flex flex-col gap-2">
              <span>
                We couldn&rsquo;t send the code. Check your connection and try
                again.
              </span>
              <Button
                type="button"
                variant="alertOutline"
                size="small"
                disabled={submitting}
                onClick={() => void send()}
              >
                Try again
              </Button>
            </div>
          </Alert>
        )}
      </form>
    </ResidentFrame>
  )
}
