'use client'

import { type FormEvent, type ReactNode, useState } from 'react'
import Link from 'next/link'
import { useSignUp } from '@clerk/nextjs/legacy'
import {
  Button,
  Checkbox,
  Input,
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  Label,
} from '@styleguide'
import { GoogleIcon } from 'app/sign-up/GoogleIcon'
import { markPendingJoin } from '../pendingJoin'
import { joinPath } from '../paths'

// The classic Clerk hook throws a `ClerkAPIResponseError` whose `errors[]`
// carry `longMessage`/`message`; surface the friendliest available text.
const messageFrom = (error: unknown): string => {
  const e = error as {
    errors?: { longMessage?: string; message?: string; code?: string }[]
    longMessage?: string
    message?: string
  }
  return (
    e?.errors?.[0]?.longMessage ||
    e?.errors?.[0]?.message ||
    e?.longMessage ||
    e?.message ||
    'Something went wrong. Please try again.'
  )
}

const hasAccount = (error: unknown): boolean => {
  const e = error as { errors?: { code?: string }[] }
  return (
    e?.errors?.some((err) => err.code === 'form_identifier_exists') ?? false
  )
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex min-w-0 flex-1 flex-col gap-1">
    <Label>{label}</Label>
    {children}
  </div>
)

// A resident's sign-up for one office, rendered by that office's landing page
// once the visitor presses Join. The office slug arrives validated (the page
// resolved the office before rendering this), and every way out of the form —
// the email code, a Google sign-up, or the log-in link for an email that
// already has an account — comes back to this same page under this same slug.
// Nothing here reads a redirect out of the URL.
//
// The form never navigates to a join URL of its own: an account that completes
// reports `onSignedIn`, and the page that owns the join makes the one POST.
// Google is the exception, because Clerk navigates away and returns; the page
// marks the join pending before handing off and picks it up on the way back.
export default function JoinForm({
  officeSlug,
  officeName,
  onSignedIn,
}: {
  officeSlug: string
  officeName: string
  onSignedIn: () => void
}): React.JSX.Element {
  const clerk = useSignUp()

  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [code, setCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Whether the failure was "this email already has an account", the one case
  // where the fix is a link instead of a retry.
  const [needsLogin, setNeedsLogin] = useState(false)

  const backHref = joinPath(officeSlug)
  const loginHref = `/login?redirect_url=${encodeURIComponent(backHref)}`

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!clerk.isLoaded || submitting) return
    setError(null)
    setNeedsLogin(false)
    setSubmitting(true)
    try {
      const attempt = await clerk.signUp.create({
        emailAddress: email,
        password,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        legalAccepted: agreed,
      })

      if (attempt.status === 'complete') {
        await clerk.setActive({ session: attempt.createdSessionId })
        onSignedIn()
        return
      }

      await clerk.signUp.prepareEmailAddressVerification({
        strategy: 'email_code',
      })
      setVerifying(true)
    } catch (err) {
      setNeedsLogin(hasAccount(err))
      setError(messageFrom(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleVerify = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!clerk.isLoaded || submitting) return
    setError(null)
    setSubmitting(true)
    try {
      const attempt = await clerk.signUp.attemptEmailAddressVerification({
        code,
      })
      if (attempt.status === 'complete') {
        await clerk.setActive({ session: attempt.createdSessionId })
        onSignedIn()
        return
      }
      setError('We could not finish creating your account. Please try again.')
    } catch (err) {
      setError(messageFrom(err))
    } finally {
      setSubmitting(false)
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
      markPendingJoin(officeSlug)
      await clerk.signUp.authenticateWithRedirect({
        strategy: 'oauth_google',
        redirectUrl: `/join/${officeSlug}/sso-callback`,
        redirectUrlComplete: backHref,
      })
    } catch (err) {
      setError(messageFrom(err))
    }
  }

  if (verifying) {
    return (
      <div className="flex flex-col gap-4" data-testid="join-verify">
        <p className="text-sm leading-5 text-muted-foreground">
          Enter the 6-digit code we sent to{' '}
          <span className="font-medium">{email}</span>.
        </p>
        <form onSubmit={handleVerify} className="flex flex-col gap-4">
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

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <Button
            type="submit"
            className="w-full"
            loading={submitting}
            disabled={code.length < 6}
            data-testid="join-verify-submit"
          >
            Verify
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setVerifying(false)
              setCode('')
              setError(null)
            }}
          >
            Back to sign up
          </Button>
        </form>
      </div>
    )
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="flex flex-col gap-4"
      data-testid="join-form"
    >
      <Button
        type="button"
        variant="outline"
        onClick={handleGoogle}
        disabled={!clerk.isLoaded}
        icon={<GoogleIcon />}
        className="w-full"
        data-testid="join-google"
      >
        Continue with Google
      </Button>

      <div className="flex w-full gap-4">
        <Field label="First Name">
          <Input
            name="firstName"
            autoComplete="given-name"
            placeholder="First Name"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            required
          />
        </Field>
        <Field label="Last Name">
          <Input
            name="lastName"
            autoComplete="family-name"
            placeholder="Last Name"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
            required
          />
        </Field>
      </div>

      <Field label="Email">
        <Input
          name="emailAddress"
          type="email"
          autoComplete="email"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
      </Field>

      <Field label="Password">
        <Input
          name="password"
          type="password"
          autoComplete="new-password"
          placeholder="Create Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          minLength={8}
          required
        />
        <p className="text-xs leading-4 text-muted-foreground">
          Minimum 8 characters.
        </p>
      </Field>

      <div className="flex w-full items-start gap-2">
        <Checkbox
          id="join-terms"
          checked={agreed}
          onCheckedChange={(checked) => setAgreed(checked === true)}
          className="mt-1"
          data-testid="join-terms"
        />
        <Label htmlFor="join-terms">
          <span>
            I agree to the{' '}
            <Link
              href="/terms-of-service"
              target="_blank"
              className="underline"
            >
              Terms &amp; Conditions
            </Link>
          </span>
        </Label>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
          {needsLogin && (
            <>
              {' '}
              <Link href={loginHref} className="underline">
                Log in instead
              </Link>
            </>
          )}
        </p>
      )}

      {/* Clerk Smart CAPTCHA / bot-protection mounts here for the custom flow. */}
      <div id="clerk-captcha" />

      <Button
        type="submit"
        className="w-full"
        loading={submitting}
        disabled={!agreed || !clerk.isLoaded}
        data-testid="join-submit"
      >
        Sign up
      </Button>

      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{' '}
        <Link href={loginHref} className="text-primary underline">
          Log in
        </Link>
      </p>

      <p className="text-center text-xs leading-4 text-muted-foreground">
        Signing up for {officeName}.
      </p>
    </form>
  )
}
