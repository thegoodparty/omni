'use client'

import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSignUp } from '@clerk/nextjs/legacy'
import {
  Alert,
  Button,
  Checkbox,
  Input,
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  Label,
} from '@styleguide'
import { GoogleIcon } from 'app/sign-up/GoogleIcon'
import { RESIDENT_CONSENT_VERSION } from 'app/resident/setup/consentCopy'
import ResidentConsentLabel from 'app/resident/setup/ResidentConsentLabel'
import type { ResidentJoinSource } from '@goodparty_org/contracts'
import { markPendingJoin } from '../pendingJoin'
import { joinPath } from '../paths'
import ResidentFrame, { type ResidentFrameOffice } from '../ResidentFrame'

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
      return 'That code isn’t right. Check the email and try again.'
    case 'verification_expired':
      return 'That code has expired. Send a new one.'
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
      return 'That email already has an account.'
    case 'form_param_format_invalid':
    case 'form_param_nil':
      return 'Enter a valid email.'
    default:
      return 'We couldn’t send a code. Try again.'
  }
}

// Residents never see or choose a password: they sign in with a code. Clerk's
// instance still requires one, because candidates sign in with theirs, so the
// sign-up sends a long random one nobody will ever type.
const hiddenPassword = () => `${crypto.randomUUID()}Aa1!`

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
// validated (the page resolved the office before rendering this), and every
// way out of the form — the email code, a Google sign-up, or the sign-in link
// for an email that already has an account — comes back to this same page under
// this same slug. Nothing here reads a redirect out of the URL.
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
  onBack: () => void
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
  // Whether the failure was "this email already has an account", the one case
  // where the fix is a link instead of a retry.
  const [needsSignIn, setNeedsSignIn] = useState(false)

  const signInHref = `/login?redirect_url=${encodeURIComponent(
    joinPath(officeSlug),
  )}`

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
    if (!isEmail(email.trim())) errors.email = 'Enter a valid email.'
    if (!agreed) errors.consent = 'Check the box to join.'
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    setError(null)
    setNeedsSignIn(false)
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
      setNeedsSignIn(codeOf(err) === 'form_identifier_exists')
      setError(formErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleVerify = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!clerk.isLoaded || submitting || code.length < 6) return
    setError(null)
    setSubmitting(true)
    try {
      const attempt = await clerk.signUp.attemptEmailAddressVerification({
        code,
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
              What code did we email you?
            </h1>
            <p className="text-sm text-muted-foreground">
              We sent a 6-digit code to{' '}
              <span className="font-medium text-foreground">
                {email.trim()}
              </span>
              .
            </p>
          </div>

          <InputOTP
            maxLength={6}
            value={code}
            onChange={setCode}
            containerClassName="justify-center"
            data-testid="join-otp-input"
          >
            <InputOTPGroup className="gap-2">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <InputOTPSlot key={i} index={i} />
              ))}
            </InputOTPGroup>
          </InputOTP>

          {error && <Alert variant="destructive">{error}</Alert>}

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
            How can I reach you?
          </h1>
          <p className="text-sm text-muted-foreground">
            I send a short update about once a month.
          </p>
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

        <div className="flex flex-col gap-1.5">
          <div className="flex w-full items-start gap-2">
            <Checkbox
              id="join-consent"
              checked={agreed}
              onCheckedChange={(checked) => setAgreed(checked === true)}
              aria-invalid={fieldErrors.consent ? true : undefined}
              aria-describedby={
                fieldErrors.consent ? 'join-consent-error' : undefined
              }
              className="mt-1"
              data-testid="join-terms"
            />
            <Label htmlFor="join-consent" variant="secondary">
              <ResidentConsentLabel officialName={officialName} />
            </Label>
          </div>
          {fieldErrors.consent && (
            <p id="join-consent-error" className="text-sm text-destructive">
              {fieldErrors.consent}
            </p>
          )}
        </div>

        {error && (
          <Alert variant="destructive">
            {error}
            {needsSignIn && (
              <>
                {' '}
                <Link href={signInHref} className="underline">
                  Sign in instead
                </Link>
              </>
            )}
          </Alert>
        )}

        {/* Clerk Smart CAPTCHA / bot-protection mounts here for the custom flow. */}
        <div id="clerk-captcha" />

        <p className="text-center text-sm text-muted-foreground">
          Already joined?{' '}
          <Link href={signInHref} className="text-primary underline">
            Sign in
          </Link>
        </p>
      </form>
    </ResidentFrame>
  )
}
