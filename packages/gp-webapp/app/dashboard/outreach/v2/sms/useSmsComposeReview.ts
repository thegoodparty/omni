import { useRef, useState } from 'react'
import type {
  CandidateOutreachReview,
  SmsReviewResult,
} from '@goodparty_org/contracts'
import { clientRequest } from 'gpApi/typed-request'

// The server's model call gives up at 8 seconds and answers unsure; this is
// the same wait plus a margin for the network.
const REVIEW_TIMEOUT_MS = 10_000

const noticeOf = (result: SmsReviewResult): CandidateOutreachReview => {
  if (result.verdict === 'pass') return null
  const findings = result.findings.filter(
    (finding) =>
      finding.verdict !== 'pass' && finding.rule !== 'engagement_prompt',
  )
  return findings.length === 0 ? null : { verdict: result.verdict, findings }
}

interface Reviewed {
  script: string
  notice: CandidateOutreachReview
}

// The compose-time review, run when the candidate presses Continue and never
// per keystroke. `check` answers whether the step may advance: a fail keeps
// them here with the reason, an unsure shows it once and lets the next press
// through, and a failed call never blocks.
export const useSmsComposeReview = (enabled: boolean, script: string) => {
  const [reviewed, setReviewed] = useState<Reviewed | null>(null)
  const [pending, setPending] = useState(false)
  const latestScript = useRef(script)
  latestScript.current = script

  const check = async (): Promise<boolean> => {
    if (!enabled) return true
    if (reviewed?.script === script) return reviewed.notice?.verdict !== 'fail'
    setPending(true)
    try {
      const { data } = await clientRequest(
        'POST /v1/outreach/sms/review',
        { script },
        { timeout: REVIEW_TIMEOUT_MS },
      )
      const notice = noticeOf(data)
      setReviewed({ script, notice })
      // An edit made while the review ran is a different text.
      if (latestScript.current !== script) return false
      return notice === null
    } catch {
      return true
    } finally {
      setPending(false)
    }
  }

  return {
    pending,
    notice: reviewed?.script === script ? reviewed.notice : null,
    check,
  }
}
