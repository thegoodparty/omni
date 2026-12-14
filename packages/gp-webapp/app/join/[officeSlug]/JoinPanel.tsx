'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useUser } from '@clerk/nextjs'
import { Alert, Button, Spinner } from '@styleguide'
import { clientRequest } from 'gpApi/typed-request'
import { consumePendingJoin } from '../pendingJoin'
import { residentSetupPath } from '../paths'
import JoinForm from './JoinForm'

// The office's landing page is the whole public surface: it describes the panel
// and, until the visitor presses Join, writes nothing. Pressing Join reveals the
// sign-up form; the one POST that records the membership is made from here once
// Clerk has a session — after an email code or a Google round trip, or straight
// away for somebody who was already signed in.
//
// Joining is deliberately NOT a URL. A `?join=1` landing would let a crafted
// link join a visitor who never pressed anything, which is the bug this page
// exists to close; the only state carried across the Google redirect is a
// marker this tab wrote to `sessionStorage` when its own Join button was
// pressed.
export default function JoinPanel({
  officeSlug,
  officeName,
}: {
  officeSlug: string
  officeName: string
}): React.JSX.Element {
  const router = useRouter()
  const { isLoaded, isSignedIn } = useUser()
  const [phase, setPhase] = useState<'idle' | 'form' | 'joining'>('idle')
  const [error, setError] = useState<string | null>(null)
  const ranRef = useRef(false)

  const join = useCallback(async () => {
    setError(null)
    setPhase('joining')
    try {
      const { data } = await clientRequest('POST /v1/resident-join', {
        officeSlug,
      })
      // An owner or a team member already has a product account and the POST
      // left their role alone, so they go where their own access lives. A new
      // resident owes the onboarding step next, and that page forwards anyone
      // who already answered straight on to the shell.
      router.replace(
        data.role === 'resident'
          ? residentSetupPath(officeSlug)
          : data.role === 'volunteer'
            ? '/volunteer'
            : '/dashboard',
      )
    } catch {
      setError('We could not sign you up. Please try again.')
      setPhase('idle')
    }
  }, [officeSlug, router])

  useEffect(() => {
    // A session first: the marker is only meaningful once Clerk has one, and
    // consuming it signed out would burn it on a POST the API answers 401.
    if (!isLoaded || !isSignedIn || ranRef.current) return
    // Back from Clerk's Google handshake in this tab, which is the only thing
    // that can have written this marker.
    if (!consumePendingJoin(officeSlug)) return
    ranRef.current = true
    void join()
  }, [isLoaded, isSignedIn, officeSlug, join])

  if (error) {
    return (
      <div className="flex flex-col items-center gap-4">
        <Alert variant="destructive">{error}</Alert>
        <Button
          className="w-full"
          onClick={() => void join()}
          data-testid="join-retry"
        >
          Try again
        </Button>
      </div>
    )
  }

  if (phase === 'joining') {
    return (
      <div
        className="flex items-center justify-center py-6"
        data-testid="join-finishing"
      >
        <Spinner />
      </div>
    )
  }

  if (phase === 'form') {
    return (
      <JoinForm
        officeSlug={officeSlug}
        officeName={officeName}
        onSignedIn={() => void join()}
      />
    )
  }

  return (
    <div className="flex flex-col items-center gap-4">
      <Button
        className="w-full"
        disabled={!isLoaded}
        onClick={() => {
          if (isSignedIn) {
            void join()
            return
          }
          setPhase('form')
        }}
        data-testid="join-start"
      >
        Join
      </Button>
      <p className="text-center text-xs leading-4 text-muted-foreground">
        Joining takes a minute, and you can leave at any time.
      </p>
      <p className="text-center text-sm text-muted-foreground">
        <Link href="/" className="underline">
          Learn about GoodParty.org
        </Link>
      </p>
    </div>
  )
}
