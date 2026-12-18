'use client'

import { type FormEvent, useState } from 'react'
import { useReverification, useUser } from '@clerk/nextjs'
import { AsYouType } from 'libphonenumber-js'
import {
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

type PendingPhone = {
  id: string
  phoneNumber: string
  prepareVerification: () => Promise<unknown>
  attemptVerification: (params: { code: string }) => Promise<{ id: string }>
  destroy: () => Promise<void>
}

// Clerk throws a `ClerkAPIResponseError` whose `errors[]` carry
// `longMessage`/`message`; surface the friendliest available text, and fall
// back to what this step says when it cannot.
const messageFrom = (error: unknown, fallback: string): string => {
  const e = error as {
    errors?: { longMessage?: string; message?: string }[]
    longMessage?: string
    message?: string
  }
  return (
    e?.errors?.[0]?.longMessage ||
    e?.errors?.[0]?.message ||
    e?.longMessage ||
    e?.message ||
    fallback
  )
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

  const handleSend = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting || !user || !phoneReady) return
    setError(null)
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
      setError(
        messageFrom(err, 'We could not send that code. Please try again.'),
      )
    } finally {
      setSubmitting(false)
    }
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
        setError(
          messageFrom(err, 'We could not verify that code. Please try again.'),
        )
        setSubmitting(false)
        return
      }
    }
    try {
      await setPrimaryPhone(verified)
    } catch (err) {
      setError(
        messageFrom(err, 'We could not save your number. Please try again.'),
      )
      setSubmitting(false)
      return
    }
    try {
      await clientRequest('POST /v1/resident-join/phone', { officeSlug })
    } catch {
      setError('We could not save your number. Please try again.')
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
          Where can we reach you?
        </h1>
        <p className="text-sm leading-5 text-muted-foreground">
          We text you only about this office. Reply STOP to opt out.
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
            <Label htmlFor="resident-phone">Phone number</Label>
            <Input
              id="resident-phone"
              name="phone"
              type="tel"
              autoComplete="tel"
              placeholder="(555) 123-4567"
              value={formatted}
              onChange={(e) => {
                setPhone(nextPhoneDigits(phone, e.target.value))
                setError(null)
              }}
              aria-invalid={phone.length > 0 && !phoneReady}
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <Button
            type="submit"
            className="w-full"
            loading={submitting}
            disabled={!phoneReady}
            data-testid="resident-phone-send"
          >
            Send code
          </Button>
        </form>
      )}
    </div>
  )
}
