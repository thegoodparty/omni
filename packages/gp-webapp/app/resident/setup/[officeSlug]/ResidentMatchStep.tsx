'use client'

import { useEffect, useRef, useState } from 'react'
import type {
  ResidentMatchCandidate,
  ResidentMatchResponse,
} from '@goodparty_org/contracts'
import { Alert, Button, Card, Spinner } from '@styleguide'
import ResidentFrame, { type ResidentFrameOffice } from 'app/join/ResidentFrame'
import { RESIDENT_SETUP_TOTAL_STEPS } from 'app/join/residentSteps'
import { clientRequest } from 'gpApi/typed-request'

const nameOf = (candidate: ResidentMatchCandidate): string =>
  [candidate.firstName, candidate.lastName].filter(Boolean).join(' ') ||
  'this person'

// The card shows the name we think the resident is and the street THEY typed.
// `age`, the voter file's street and the match facts are all withheld by the
// API: the file's street would say where that person is registered, and the
// fact flags would say precisely which of the typed fields agreed.

// The third setup step, after the address: one person we think the resident
// might be, and one question. "That's not me" is an answer: the route records
// it and settles the resident as their own person. "Yes, that's me" binds the
// voter only when the API marks the candidate confirmable (the resident's
// Clerk-verified phone agrees with the phone on file for that person). For any
// other candidate a "yes" writes nothing, because the resident's word alone is
// not evidence and the person id is write-once: recording them as anyone, the
// voter or a new person, could not be undone if it were wrong. Being shown
// nobody, an answer already given and a read that could not finish move on:
// none of them is a question, and nothing here holds a resident on a system
// error.
//
// It is a client component that makes its own request because the match runs
// inline and the resident watches it happen: the answer has to appear here,
// not in a server render that would run the warehouse read before the page
// paints.
//
// `residentPersonId` is one column on the user, not one per office, so a
// resident who already answered for another office reads `settled` here and
// goes straight on rather than being asked again.
export default function ResidentMatchStep({
  officeSlug,
  office,
  step,
  addressLine,
  onBack,
  onDone,
}: {
  officeSlug: string
  office: ResidentFrameOffice
  step: number
  // The address the resident typed on the address step, as one line.
  addressLine: string | null
  onBack: () => void
  onDone: (answer: 'confirm' | 'reject' | 'unconfirmed' | null) => void
}): React.JSX.Element {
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
        if (
          (data.outcome === 'verified' ||
            data.outcome === 'needs_confirmation') &&
          data.candidate !== null
        ) {
          setResult(data)
          return
        }
        onDone(null)
      } catch {
        onDone(null)
      }
    })()
  }, [officeSlug, onDone])

  const answer = async (decision: 'confirm' | 'reject') => {
    if (saving || !result?.candidate) return
    if (decision === 'confirm' && !result.confirmable) {
      onDone('unconfirmed')
      return
    }
    setError(null)
    setSaving(true)
    try {
      const { data } = await clientRequest('POST /v1/resident-join/match', {
        officeSlug,
        decision,
      })
      // `unavailable` means the read behind the answer could not finish and
      // nothing was written, so this is the one response that must NOT send the
      // resident on: their answer was not saved, and the next screen would let
      // them believe it was.
      if (data.outcome === 'unavailable') {
        setError('We couldn’t save your answer. Try again.')
        setSaving(false)
        return
      }
      onDone(decision)
    } catch {
      setError('We couldn’t save your answer. Try again.')
      setSaving(false)
    }
  }

  const candidate = result?.candidate ?? null

  return (
    <ResidentFrame
      office={office}
      header="slim"
      step={{ current: step, total: RESIDENT_SETUP_TOTAL_STEPS }}
      onBack={saving ? undefined : onBack}
      actions={
        candidate && (
          <>
            <Button
              type="button"
              size="large"
              className="w-full"
              loading={saving}
              onClick={() => void answer('confirm')}
              data-testid="resident-match-confirm"
            >
              Yes, that&rsquo;s me
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="large"
              className="w-full"
              disabled={saving}
              onClick={() => void answer('reject')}
              data-testid="resident-match-reject"
            >
              That&rsquo;s not me
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-2">
        <h1
          data-setup-step-title
          tabIndex={-1}
          className="text-2xl font-semibold text-foreground outline-none"
        >
          Is this you?
        </h1>
        <p className="text-sm text-muted-foreground">
          We found this name at your address in public records. If it
          isn&rsquo;t you, that&rsquo;s fine.
        </p>
      </div>

      {candidate === null ? (
        <div className="flex flex-col items-center gap-3 py-6">
          <Spinner />
          <p className="text-sm text-muted-foreground">
            Looking you up&hellip;
          </p>
        </div>
      ) : (
        <Card className="gap-1 p-6" data-testid="resident-match-card">
          <p className="text-lg leading-6 font-semibold text-foreground">
            {nameOf(candidate)}
          </p>
          {addressLine && (
            <p className="text-sm text-muted-foreground">{addressLine}</p>
          )}
        </Card>
      )}

      {error && (
        <Alert variant="destructive">
          <p>{error}</p>
        </Alert>
      )}
    </ResidentFrame>
  )
}
