import { useFlagOn } from './FeatureFlagsProvider'

// Gates the server-side automated review of a Win SMS. gp-api reads it for
// the campaign owner, and a text is only auto-approved when it was reviewed,
// so the 24-hour send floor needs this flag and win-sms-auto-approve both on.
export const WIN_SMS_AUTO_REVIEW_FLAG_KEY = 'win-sms-auto-review'

interface UseWinSmsAutoReviewFlagResult {
  ready: boolean
  enabled: boolean
}

// trackExposure=false on surfaces that read the flag but aren't the treatment.
export const useWinSmsAutoReviewFlag = (
  trackExposure = true,
): UseWinSmsAutoReviewFlagResult => {
  const { ready, on } = useFlagOn(WIN_SMS_AUTO_REVIEW_FLAG_KEY, {
    trackExposure,
  })
  return { ready, enabled: on }
}
