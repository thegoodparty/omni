'use client'

import { type FormEvent, useState } from 'react'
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
import Link from 'next/link'
import { clientRequest } from 'gpApi/typed-request'
import { isValidPhone } from '@shared/inputs/PhoneInput'
import { nextPhoneDigits } from 'app/sign-up/phoneUtils'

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

const INVALID_PHONE = 'Enter a 10-digit mobile number, like (555) 555-0100.'

// Clerk's own words read like a system message, so the cases a resident can
// fix get ours. A number already on another account has its own screen state
// (`inUse`) because it carries a Sign in link.
const sendErrorMessage = (error: unknown): string =>
  codeOf(error) === 'form_param_format_invalid'
    ? INVALID_PHONE
    : 'Couldn’t send the code. Check your connection and try again.'

const codeErrorMessage = (error: unknown): string => {
  switch (codeOf(error)) {
    case 'form_code_incorrect':
      return 'That code isn’t right. Check the text and try again.'
    case 'verification_expired':
      return 'That code has expired. Send a new one.'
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
// The page decides where to start, so a resident who verified a number for
// another office never sees this step at all.
export default function ResidentPhoneForm({
  officeSlug,
  onVerified,
}: {
  officeSlug: string
  // Carried by the step's props like the address step's, but the caption
  // approved for this step names no office.
  officeName: string
  onVerified: () => void
}): React.JSX.Element {
  const { user } = useUser()

  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [pendingPhone, setPendingPhone] = useState<PendingPhone | null>(null)
  const [verifiedId, setVerifiedId] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sendFailed, setSendFailed] = useState(false)
  const [inUse, setInUse] = useState(false)

  const phoneReady = isValidPhone(phone)
  const formatted = new AsYouType('US').input(phone)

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
    if (!phoneReady) {
      setError(INVALID_PHONE)
      return
    }
    setError(null)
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

  const handleVerify = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting || !user || !pendingPhone || code.length !== 6) return
    setError(null)
    setSubmitting(true)
    // A retry after either half failed must not re-run the half that already
    // worked: the code is spent once Clerk accepts it, so an attempt that
    // verified is remembered before the primary-phone write that follows.
    let verified = verifiedId
    if (verified === null) {
      try {
        const attempt = await pendingPhone.attemptVerification({ code })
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
    } catch {
      setError('We couldn’t save your number. Try again.')
      setSubmitting(false)
      return
    }
    try {
      await clientRequest('POST /v1/resident-join/phone', { officeSlug })
    } catch {
      setError('We couldn’t save your number. Try again.')
      setSubmitting(false)
      return
    }
    setSubmitting(false)
    onVerified()
  }

  const handleBack = async () => {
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

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1
          data-setup-step-title
          tabIndex={-1}
          className="text-[32px] leading-[44px] font-bold text-base-foreground outline-none font-outfit"
        >
          What’s your mobile number?
        </h1>
        <p className="text-sm leading-5 text-muted-foreground">
          We’ll text you a code to confirm it’s yours.
        </p>
      </div>

      {verifying ? (
        <form
          onSubmit={handleVerify}
          className="flex flex-col gap-4"
          data-testid="resident-phone-code-form"
        >
          <p className="text-sm leading-5 text-muted-foreground">
            Enter the 6-digit code we sent to{' '}
            <span className="font-medium">{formatted}</span>.
          </p>

          <InputOTP
            maxLength={6}
            value={code}
            onChange={setCode}
            containerClassName="justify-center"
            data-testid="resident-phone-otp-input"
          >
            <InputOTPGroup className="gap-2">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <InputOTPSlot key={i} index={i} />
              ))}
            </InputOTPGroup>
          </InputOTP>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <Button
            type="submit"
            className="w-full"
            loading={submitting}
            disabled={code.length !== 6}
            data-testid="resident-phone-verify"
          >
            Verify
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={() => void handleBack()}
            data-testid="resident-phone-back"
          >
            Back
          </Button>
        </form>
      ) : (
        <form
          onSubmit={handleSend}
          className="flex flex-col gap-4"
          data-testid="resident-phone-form"
        >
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
          </div>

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
              This number is on another GoodParty account.{' '}
              <Link href="/login" className="underline">
                Sign in
              </Link>{' '}
              or use a different number.
            </p>
          )}

          {sendFailed && (
            <Alert
              variant="destructive"
              data-testid="resident-phone-send-failed"
            >
              <div className="flex flex-col gap-2">
                <span>
                  Couldn’t send the code. Check your connection and try again.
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

          <Button
            type="submit"
            className="w-full"
            loading={submitting}
            disabled={phone.length === 0}
            data-testid="resident-phone-send"
          >
            Send code
          </Button>
        </form>
      )}
    </div>
  )
}
