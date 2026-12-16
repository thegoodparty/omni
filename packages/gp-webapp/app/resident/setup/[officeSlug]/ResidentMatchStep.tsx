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

// Marks the resident on the office's civic panel in the contact status the
// official's CRM shows. Called once the match has recorded a person id — the
// status is keyed by person id, so it cannot be written before the answer.
// Best-effort: the resident has finished setup either way.
const joinPanel = async (officeSlug: string): Promise<void> => {
  try {
    await clientRequest('POST /v1/resident-join/panel', { officeSlug })
  } catch {
    // The shell is where they were going; the panel write can be retried from
    // the record if it matters.
  }
}

const nameOf = (candidate: ResidentMatchCandidate): string =>
  [candidate.firstName, candidate.lastName].filter(Boolean).join(' ') ||
  'this person'

// The card shows the name we think the resident is, and nothing else. `age`,
// the street and the match facts are all withheld by the API: the street would
// be the voter file's own line rather than the one the resident typed, and the
// fact flags would say precisely which of their typed fields agreed.

// The second setup step, after the address and consent for this office: one
// person we think the resident might be, and one question. There is only one
// answer today — "That's not me" — because confirming needs a second channel
// to corroborate an answer, and this flow has none: the name and address it
// compares are both typed by the resident. Confirming on those alone would let
// anyone claim a stranger's voter record permanently. So the card offers the
// one answer that is safe, and says plainly why the other is missing rather
// than leaving a button that quietly does nothing. Rejecting is an answer: the
// route records it and settles the resident as their own person. Being shown
// nobody is not a question, so the step forwards on and a later visit retries.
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
          // No question left: the resident already answered (settled) or the
          // file had nobody to show, which mints their own person id (new).
          // Either way they hold a person id now, so mark them on the panel
          // before sending them on. Best-effort: failing to mark the panel
          // must not hold a resident on a step they have finished.
          if (data.residentPersonId) {
            await joinPanel(officeSlug)
          }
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
      // The answer recorded the resident's own person id, so mark them on the
      // panel before sending them on. Best-effort, as above.
      if (data.residentPersonId) {
        await joinPanel(officeSlug)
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
            ? `Confirming helps ${officeName} reach the right person.`
            : `We can only check this against your name and address, so we can't ask you to confirm it.`}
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
        {/* The confirm is off until a second channel can corroborate the
            answer: the name and address compared here are both typed by the
            resident, so a "yes" would let anyone claim a stranger's voter
            record permanently. The caption above says so in one line, rather
            than leaving a button that quietly does nothing. "That's not me"
            still works, and is the one answer recorded: it settles the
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
