'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useUser } from '@clerk/nextjs'
import { Alert, Button, CheckIcon, Spinner } from '@styleguide'
import type { ResidentJoinSource } from '@goodparty_org/contracts'
import { clientRequest } from 'gpApi/typed-request'
import { consumePendingJoin, consumePendingJoinSource } from '../pendingJoin'
import { residentSetupPath } from '../paths'
import JoinForm from './JoinForm'
import ResidentFrame, { type ResidentFrameOffice } from '../ResidentFrame'

const SHARED = [
  'Your name and email',
  'Your mobile number',
  'Your home address',
]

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
//
// The landing leads with a note from the official (the one-pager's Proposal
// A) and says what joining asks for before anything is asked.
export default function JoinPanel({
  officeSlug,
  source,
  office,
}: {
  officeSlug: string
  source?: ResidentJoinSource
  office: ResidentFrameOffice
}): React.JSX.Element {
  const router = useRouter()
  const { isLoaded, isSignedIn } = useUser()
  const [phase, setPhase] = useState<'idle' | 'form' | 'joining'>('idle')
  const [error, setError] = useState<string | null>(null)
  const ranRef = useRef(false)
  // The consent the form passed in, kept so Try again joins with it too.
  const consentRef = useRef<string | undefined>(undefined)

  // Joining from the form carries the consent the resident ticked there. The
  // Google return and an already signed-in Join carry none, and the address
  // step asks for it instead.
  const sourceRef = useRef(source)
  const join = useCallback(
    async (consentVersion = consentRef.current) => {
      consentRef.current = consentVersion
      const joinSource = sourceRef.current
      setError(null)
      setPhase('joining')
      try {
        const { data } = await clientRequest('POST /v1/resident-join', {
          officeSlug,
          ...(consentVersion && { consentVersion }),
          ...(joinSource && { source: joinSource }),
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
    },
    [officeSlug, router],
  )

  useEffect(() => {
    // A session first: the marker is only meaningful once Clerk has one, and
    // consuming it signed out would burn it on a POST the API answers 401.
    if (!isLoaded || !isSignedIn || ranRef.current) return
    // Back from Clerk's Google handshake in this tab, which is the only thing
    // that can have written this marker.
    if (!consumePendingJoin(officeSlug)) return
    sourceRef.current = consumePendingJoinSource() ?? sourceRef.current
    ranRef.current = true
    void join()
  }, [isLoaded, isSignedIn, officeSlug, join])

  if (error) {
    return (
      <ResidentFrame
        office={office}
        actions={
          <Button
            size="large"
            className="w-full"
            onClick={() => void join()}
            data-testid="join-retry"
          >
            Try again
          </Button>
        }
      >
        <Alert variant="destructive">{error}</Alert>
      </ResidentFrame>
    )
  }

  if (phase === 'joining') {
    return (
      <ResidentFrame office={office}>
        <div
          className="flex items-center justify-center py-6"
          data-testid="join-finishing"
        >
          <Spinner />
        </div>
      </ResidentFrame>
    )
  }

  if (phase === 'form') {
    return (
      <JoinForm
        officeSlug={officeSlug}
        source={source}
        office={office}
        onBack={() => setPhase('idle')}
        onSignedIn={(consentVersion) => void join(consentVersion)}
      />
    )
  }

  return (
    <ResidentFrame
      office={office}
      actions={
        <Button
          size="large"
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
      }
    >
      <div className="mb-4 flex flex-col gap-2">
        <h1 className="text-2xl font-semibold text-foreground">
          Share what matters to you
        </h1>
        <p className="text-sm text-muted-foreground">
          I want to hear from everyone I represent. Join and I&rsquo;ll text you
          about once a month.
        </p>
      </div>
      <div
        className="flex flex-col gap-3 rounded-lg border border-border p-4"
        data-testid="join-shared"
      >
        <h2 className="text-sm font-semibold text-foreground">
          What you&rsquo;ll share
        </h2>
        <ul className="flex flex-col gap-3">
          {SHARED.map((item) => (
            <li key={item} className="flex items-center gap-2 text-sm">
              <CheckIcon className="size-4 shrink-0 text-primary" />
              {item}
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">Takes about 2 minutes.</p>
      </div>
    </ResidentFrame>
  )
}
