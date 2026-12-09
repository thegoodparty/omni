import {
  SMS_REVIEW_RULE_COPY,
  type CandidateOutreachReview,
} from '@goodparty_org/contracts'
import { Alert, AlertDescription, AlertTitle } from '@styleguide'
import { InfoIcon } from '@styleguide/components/ui/icons'

interface SmsComposeReviewNoticeProps {
  review: NonNullable<CandidateOutreachReview>
}

export const SmsComposeReviewNotice = ({
  review,
}: SmsComposeReviewNoticeProps) => {
  const isFail = review.verdict === 'fail'
  return (
    <Alert
      variant={isFail ? 'destructive' : 'info'}
      icon={isFail ? undefined : <InfoIcon />}
    >
      <AlertTitle>
        {isFail ? 'Fix this before you continue' : 'Take another look'}
      </AlertTitle>
      <AlertDescription>
        {review.findings.map((finding) => (
          <p key={finding.rule}>
            {SMS_REVIEW_RULE_COPY[finding.rule].candidate}
            {finding.note ? ` ${finding.note}` : ''}
          </p>
        ))}
        {!isFail && <p>You can still continue.</p>}
      </AlertDescription>
    </Alert>
  )
}
