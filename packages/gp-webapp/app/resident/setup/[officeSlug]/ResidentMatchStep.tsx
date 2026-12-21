'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type {
  ResidentMatchCandidate,
  ResidentMatchResponse,
} from '@goodparty_org/contracts'
import { Alert, Button, Card, Spinner } from '@styleguide'
import { clientRequest } from 'gpApi/typed-request'
import { residentPath } from 'app/join/paths'

const nameOf = (candidate: ResidentMatchCandidate): string =>
  [candidate.firstName, candidate.lastName].filter(Boolean).join(' ') ||
  'this person'

// The card shows the name we think the resident is, and nothing else. `age`,
// the street and the match facts are all withheld by the API: the street would
// be the voter file's own line rather than the one the resident typed, and the
// fact flags would say precisely which of their typed fields agreed.

// The second setup step, after the address and consent for this office: one
// person we think the resident might be, and one question. Confirming is
// offered only when the API marks the candidate confirmable: the resident's
// Clerk-verified phone agrees with the phone on file for that person, so a
// "yes" is corroborated by a channel they did not type here. Otherwise the
// card offers "That's not me" alone and says plainly why the confirm is
// missing, rather than leaving a button that quietly does nothing. Rejecting is
// an answer: the route records it and settles the resident as their own
// person. Being shown nobody is not a question, so the step forwards on and a
// later visit retries.
//
// It is a client component that makes its own request because the match runs
// inline and the resident watches it happen: the answer has to appear here,
// not in a server render that would run the warehouse read before the page
// paints. There is no drawn-out wait either — a match that cannot be read is
// retryable later, so it sends the resident on rather than holding them.
//
// `residentPersonId` is one column on the user, not one per office, so a
// resident who already answered for another office reads `settled` here and
// goes straight on rather than being asked again.
export default function ResidentMatchStep({
  officeSlug,
  officeName,
}: {
  officeSlug: string
  officeName: string
}): React.JSX.Element {
  const router = useRouter()
  const shell = residentPath(officeSlug)
  const ranRef = useRef(false)
  const [result, setResult] = useState<ResidentMatchResponse | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (ranRef.current) return
    ranRef.current = true
    void (async () => {
      try {
        const { data } = await clientRequest('POST /v1/resident-join/match', {
          officeSlug,
        })
        // Answered already, or nobody to ask about: `settled` and `new` have
        // no question left, and `unavailable` is retryable later. All three
        // send the resident on rather than showing a step with no answer in
        // it.
        if (
          data.outcome !== 'verified' &&
          data.outcome !== 'needs_confirmation'
        ) {
          router.replace(shell)
          return
        }
        setResult(data)
      } catch {
        // A failed request is not a reason to hold the resident: the shell is
        // where they were going, and the step stays retryable.
        router.replace(shell)
      }
    })()
  }, [officeSlug, router, shell])

  const answer = async (decision: 'confirm' | 'reject') => {
    if (saving || !result?.candidate) return
    if (decision === 'confirm' && !result.confirmable) return
    setError(null)
    setSaving(true)
    try {
      const { data } = await clientRequest('POST /v1/resident-join/match', {
        officeSlug,
        decision,
      })
      // `unavailable` means the read behind the answer could not finish and
      // nothing was written, so this is the one response that must NOT send the
      // resident on: their answer was not saved, and the shell would let them
      // believe it was. The initial read treats it as "try again next visit",
      // but that is before they have told us anything.
      if (data.outcome === 'unavailable') {
        setError('We could not save your answer. Please try again.')
        setSaving(false)
        return
      }
      router.replace(shell)
    } catch {
      setError('We could not save your answer. Please try again.')
      setSaving(false)
    }
  }

  const candidate = result?.candidate ?? null
  const confirmable = result?.confirmable === true

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1
          data-setup-step-title
          tabIndex={-1}
          className="text-[32px] leading-[44px] font-bold text-base-foreground outline-none font-outfit"
        >
          Is this you?
        </h1>
        <p className="text-sm leading-5 text-muted-foreground">
          {confirmable
            ? `Confirming helps ${officeName} reach you.`
            : `We couldn't match the phone you verified to this person, so we can't ask you to confirm it.`}
        </p>
      </div>

      {result === null ? (
        <div className="flex flex-col items-center gap-3 py-6">
          <Spinner />
          <p className="text-sm leading-5 text-muted-foreground">
            Looking you up&hellip;
          </p>
        </div>
      ) : candidate === null ? (
        <p className="text-sm leading-5 text-muted-foreground">
          {`We couldn't find you. ${officeName} will still be in touch.`}
        </p>
      ) : (
        <Card className="gap-3 p-6">
          <div className="flex flex-col gap-1">
            <p className="text-lg leading-6 font-semibold text-base-foreground">
              {nameOf(candidate)}
            </p>
          </div>
        </Card>
      )}

      {error && (
        <Alert variant="destructive">
          <p>{error}</p>
        </Alert>
      )}

      <div className="flex flex-col gap-3">
        {/* The confirm is offered only when the API marks the candidate
            confirmable: the resident's verified phone agrees with the voter
            file's number for that person, so the answer is corroborated by a
            channel they did not type here. Otherwise the caption above says
            why the button is missing, rather than leaving one that quietly
            does nothing. "That's not me" always works, and settles the
            resident as their own person. */}
        {confirmable && (
          <Button
            type="button"
            className="w-full"
            loading={saving}
            disabled={!candidate}
            onClick={() => void answer('confirm')}
            data-testid="resident-match-confirm"
          >
            Yes, that&rsquo;s me
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          className="w-full"
          disabled={saving || !candidate}
          onClick={() => void answer('reject')}
          data-testid="resident-match-reject"
        >
          That&rsquo;s not me
        </Button>
      </div>

      <p className="text-center text-sm leading-5 text-muted-foreground">
        <Link href={shell} className="underline">
          Skip for now
        </Link>
      </p>
    </div>
  )
}
