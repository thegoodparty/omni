'use client'

import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import { useSignUp } from '@clerk/nextjs/legacy'
import {
  Button,
  Input,
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  Label,
} from '@styleguide'
import { GoogleIcon } from 'app/sign-up/GoogleIcon'
import { RESIDENT_CONSENT_VERSION } from 'app/resident/setup/consentCopy'
import ResidentConsentBox from 'app/resident/setup/ResidentConsentBox'
import type { ResidentJoinSource } from '@goodparty_org/contracts'
import { markPendingJoin } from '../pendingJoin'
import { joinPath } from '../paths'
import { RESIDENT_SETUP_TOTAL_STEPS } from '../residentSteps'
import ResidentFrame, { type ResidentFrameOffice } from '../ResidentFrame'
import HowItWorks from './HowItWorks'

const RESEND_SECONDS = 30
const FORM_ID = 'join-form'
const CODE_FORM_ID = 'join-code-form'

type ClerkError = {
  errors?: { longMessage?: string; message?: string; code?: string }[]
}

const codeOf = (error: unknown): string | undefined =>
  (error as ClerkError)?.errors?.[0]?.code

// Clerk's own words for an email code read like a system message ("Incorrect
// code", "verification_expired"), so the codes a resident can fix get ours.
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

const formErrorMessage = (error: unknown): string => {
  switch (codeOf(error)) {
    case 'form_identifier_exists':
      return 'This email is already signed up.'
    case 'form_param_format_invalid':
    case 'form_param_nil':
      return INVALID_EMAIL
    default:
      return 'We couldn’t send a code. Try again.'
  }
}

// Residents never see or choose a password: they sign in with a code. Clerk's
// instance still requires one, because candidates sign in with theirs, so the
// sign-up sends a long random one nobody will ever type.
const hiddenPassword = () => `${crypto.randomUUID()}Aa1!`

const INVALID_EMAIL =
  'That email doesn’t look right. Use one like name@example.com.'

const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

type FieldErrors = Partial<
  Record<'firstName' | 'lastName' | 'email' | 'consent', string>
>

const Field = ({
  id,
  label,
  error,
  children,
}: {
  id: string
  label: string
  error?: string
  children: ReactNode
}) => (
  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
    <Label htmlFor={id}>{label}</Label>
    {children}
    {error && (
      <p id={`${id}-error`} className="text-sm text-destructive">
        {error}
      </p>
    )}
  </div>
)

// A resident's sign-up for one office: who they are and their consent, then
// the code we email them, each on its own screen. The office slug arrives
// validated (the page resolved the office before rendering this), and both
// ways out of the form — the email code or a Google sign-up — come back to
// this same page under this same slug. Nothing here reads a redirect out of
// the URL. There is no sign-in: a resident hears from the office by text and
// leaves by replying STOP, so nobody needs to come back.
//
// The form never navigates to a join URL of its own: an account that completes
// reports `onSignedIn` with the consent version the resident agreed to, and the
// page that owns the join makes the one POST. Google is the exception, because
// Clerk navigates away and returns; the page marks the join pending before
// handing off and picks it up on the way back, with no consent, so the address
// step asks for it.
//
// Back is hidden while a request is in flight: a sign-up that finishes after
// the resident left the form would still join them.
export default function JoinForm({
  officeSlug,
  source,
  office,
  onBack,
  onSignedIn,
}: {
  officeSlug: string
  source?: ResidentJoinSource
  office: ResidentFrameOffice
  onBack?: () => void
  onSignedIn: (consentVersion: string) => void
}): React.JSX.Element {
  const clerk = useSignUp()
  const officialName = office.officialName ?? 'your elected official'

  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [screen, setScreen] = useState<'form' | 'code'>('form')
  const [code, setCode] = useState('')
  const [resendIn, setResendIn] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const place = office.place ?? 'our community'

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [screen])

  useEffect(() => {
    if (resendIn <= 0) return
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [resendIn])

  const sendCode = async () => {
    if (!clerk.isLoaded) return
    await clerk.signUp.prepareEmailAddressVerification({
      strategy: 'email_code',
    })
    setResendIn(RESEND_SECONDS)
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!clerk.isLoaded || submitting) return
    const errors: FieldErrors = {}
    if (!firstName.trim()) errors.firstName = 'Enter your first name.'
    if (!lastName.trim()) errors.lastName = 'Enter your last name.'
    if (!isEmail(email.trim())) errors.email = INVALID_EMAIL
    if (!agreed) errors.consent = 'Check the box to join.'
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    setError(null)
    setSubmitting(true)
    try {
      const attempt = await clerk.signUp.create({
        emailAddress: email.trim(),
        password: hiddenPassword(),
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        legalAccepted: true,
      })
      if (attempt.status === 'complete') {
        await clerk.setActive({ session: attempt.createdSessionId })
        onSignedIn(RESIDENT_CONSENT_VERSION)
        return
      }
      await sendCode()
      setCode('')
      setScreen('code')
    } catch (err) {
      const message = formErrorMessage(err)
      if (message === INVALID_EMAIL) setFieldErrors({ email: message })
      else setError(message)
    } finally {
      setSubmitting(false)
    }
  }

  const verify = async (value: string) => {
    if (!clerk.isLoaded || submitting || value.length < 6) return
    setError(null)
    setSubmitting(true)
    try {
      const attempt = await clerk.signUp.attemptEmailAddressVerification({
        code: value,
      })
      if (attempt.status === 'complete') {
        await clerk.setActive({ session: attempt.createdSessionId })
        onSignedIn(RESIDENT_CONSENT_VERSION)
        return
      }
      setError('We couldn’t finish signing you up. Try again.')
    } catch (err) {
      setError(codeErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleVerify = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    void verify(code)
  }

  const handleResend = async () => {
    if (submitting || resendIn > 0) return
    setError(null)
    try {
      await sendCode()
    } catch {
      setError('We couldn’t send a new code. Try again.')
    }
  }

  const handleGoogle = async () => {
    if (!clerk.isLoaded || submitting) return
    setError(null)
    try {
      // A Google account that already exists signs in rather than signing up,
      // and Clerk sends that case through the callback page, which forwards
      // both outcomes back to this office's landing page. The marker is what
      // tells that page its own Join button started this.
      markPendingJoin(officeSlug, source)
      await clerk.signUp.authenticateWithRedirect({
        strategy: 'oauth_google',
        redirectUrl: `/join/${officeSlug}/sso-callback`,
        redirectUrlComplete: joinPath(officeSlug),
      })
    } catch {
      setError('We couldn’t reach Google. Try again.')
    }
  }

  if (screen === 'code') {
    return (
      <ResidentFrame
        office={office}
        header="slim"
        step={{ current: 1, total: RESIDENT_SETUP_TOTAL_STEPS }}
        onBack={
          submitting
            ? undefined
            : () => {
                setScreen('form')
                setError(null)
              }
        }
        actions={
          <Button
            type="submit"
            form={CODE_FORM_ID}
            size="large"
            className="w-full"
            loading={submitting}
            disabled={code.length < 6}
            data-testid="join-verify-submit"
          >
            Verify
          </Button>
        }
      >
        <form
          id={CODE_FORM_ID}
          onSubmit={handleVerify}
          className="flex flex-col gap-6"
          data-testid="join-verify"
        >
          <div className="flex flex-col gap-2">
            <h1 className="text-2xl font-semibold text-foreground">
              What&rsquo;s the code we emailed you?
            </h1>
            <p className="text-sm text-muted-foreground">
              We sent a 6-digit code to{' '}
              <span className="font-medium text-foreground">
                {email.trim()}
              </span>
              .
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
              data-testid="join-otp-input"
            >
              <InputOTPGroup className="gap-2">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <InputOTPSlot key={i} index={i} />
                ))}
              </InputOTPGroup>
            </InputOTP>
            {error && (
              <p
                className="text-center text-sm text-destructive"
                data-testid="join-code-error"
              >
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-4">
            {resendIn > 0 ? (
              <p
                className="text-sm text-muted-foreground"
                data-testid="join-resend-wait"
              >
                Resend code in 0:{String(resendIn).padStart(2, '0')}
              </p>
            ) : (
              <Button
                type="button"
                variant="ghost"
                onClick={() => void handleResend()}
                data-testid="join-resend"
              >
                Resend code
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              disabled={submitting}
              onClick={() => {
                setScreen('form')
                setError(null)
              }}
              data-testid="join-change-email"
            >
              Change email
            </Button>
          </div>
        </form>
      </ResidentFrame>
    )
  }

  return (
    <ResidentFrame
      office={office}
      onBack={submitting ? undefined : onBack}
      actions={
        <Button
          type="submit"
          form={FORM_ID}
          size="large"
          className="w-full"
          loading={submitting}
          disabled={!clerk.isLoaded}
          data-testid="join-submit"
        >
          Send code
        </Button>
      }
    >
      <form
        id={FORM_ID}
        onSubmit={handleSubmit}
        noValidate
        className="flex flex-col gap-4"
        data-testid="join-form"
      >
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold text-foreground">
            Will you help me make {place} better?
          </h1>
          <p className="text-sm text-muted-foreground">
            About once a month, I&rsquo;ll ask for your input so your views
            shape what I work on.
          </p>
          <HowItWorks />
        </div>

        <Button
          type="button"
          variant="outline"
          onClick={() => void handleGoogle()}
          disabled={!clerk.isLoaded || submitting}
          icon={<GoogleIcon />}
          className="w-full"
          data-testid="join-google"
        >
          Continue with Google
        </Button>

        <p className="text-center text-sm text-muted-foreground">or</p>

        <div className="flex w-full gap-4">
          <Field
            id="join-first-name"
            label="First name"
            error={fieldErrors.firstName}
          >
            <Input
              id="join-first-name"
              name="firstName"
              autoComplete="given-name"
              value={firstName}
              aria-invalid={fieldErrors.firstName ? true : undefined}
              aria-describedby={
                fieldErrors.firstName ? 'join-first-name-error' : undefined
              }
              onChange={(e) => setFirstName(e.target.value)}
            />
          </Field>
          <Field
            id="join-last-name"
            label="Last name"
            error={fieldErrors.lastName}
          >
            <Input
              id="join-last-name"
              name="lastName"
              autoComplete="family-name"
              value={lastName}
              aria-invalid={fieldErrors.lastName ? true : undefined}
              aria-describedby={
                fieldErrors.lastName ? 'join-last-name-error' : undefined
              }
              onChange={(e) => setLastName(e.target.value)}
            />
          </Field>
        </div>

        <Field id="join-email" label="Email" error={fieldErrors.email}>
          <Input
            id="join-email"
            name="emailAddress"
            type="email"
            autoComplete="email"
            value={email}
            aria-invalid={fieldErrors.email ? true : undefined}
            aria-describedby={
              fieldErrors.email ? 'join-email-error' : undefined
            }
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>

        <ResidentConsentBox
          id="join-consent"
          officialName={officialName}
          checked={agreed}
          onCheckedChange={setAgreed}
          error={fieldErrors.consent}
          testId="join-terms"
        />

        {error && (
          <p className="text-sm text-destructive" data-testid="join-error">
            {error}
          </p>
        )}

        {/* Clerk Smart CAPTCHA / bot-protection mounts here for the custom flow. */}
        <div id="clerk-captcha" />
      </form>
    </ResidentFrame>
  )
}
