'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useUser } from '@clerk/nextjs'
import { Button, Spinner } from '@styleguide'
import { clientRequest } from 'gpApi/typed-request'
import { joinAddressPath } from '../../paths'

// Where every sign-up path lands: an already-signed-in resident pressing
// "Sign up" on the office's page, a fresh email sign-up, or a Google one. The
// membership is written once here, from the signed-in session's own identity —
// never from an id in the URL — and the resident then gets their own shell.
//
// The slug is the whole instruction: the POST re-validates the office
// server-side, so a page reached with a stale or forged slug writes nothing.
export default function JoinDonePage({
  officeSlug,
}: {
  officeSlug: string
}): React.JSX.Element {
  const router = useRouter()
  const { isLoaded, isSignedIn } = useUser()
  const ranRef = useRef(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isLoaded || ranRef.current) return
    if (!isSignedIn) {
      // The session did not survive the round trip. Send them back to the
      // office's own sign-up page rather than anywhere a query string names.
      window.location.replace(`/join/${encodeURIComponent(officeSlug)}`)
      return
    }
    ranRef.current = true

    void (async () => {
      try {
        const { data } = await clientRequest('POST /v1/resident-join', {
          officeSlug,
        })
        // An owner or a team member already has a product account and the POST
        // left their role alone, so they go where their own access lives
        // instead of being handed a second, empty shell. A new resident owes
        // the address step next, and that page forwards anyone who already
        // answered straight on to the shell.
        router.replace(
          data.role === 'resident'
            ? joinAddressPath(officeSlug)
            : data.role === 'volunteer'
              ? '/volunteer'
              : '/dashboard',
        )
      } catch {
        setError('We could not sign you up. Please try again.')
      }
    })()
  }, [isLoaded, isSignedIn, officeSlug, router])

  if (error) {
    return (
      <div className="flex min-h-[calc(100vh-64px)] flex-col items-center justify-center gap-4 px-6">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <Button asChild>
          <Link href={`/join/${encodeURIComponent(officeSlug)}`}>
            Try again
          </Link>
        </Button>
      </div>
    )
  }

  return (
    <div className="flex min-h-[calc(100vh-64px)] items-center justify-center">
      <Spinner />
    </div>
  )
}
