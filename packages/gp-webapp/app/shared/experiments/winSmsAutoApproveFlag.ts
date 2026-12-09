import { useFlagOn } from './FeatureFlagsProvider'

// Automated review approves Win texts, which takes the send floor from 48
// hours to Peerly's own 24. gp-api reads the same key for its create check, so
// the schedule step only offers what the API will accept.
export const WIN_SMS_AUTO_APPROVE_FLAG_KEY = 'win-sms-auto-approve'

interface UseWinSmsAutoApproveFlagResult {
  ready: boolean
  enabled: boolean
}

// trackExposure=false on surfaces that read the flag but aren't the treatment:
// SmsFlow is shared with Serve, which is not in this experiment.
export const useWinSmsAutoApproveFlag = (
  trackExposure = true,
): UseWinSmsAutoApproveFlagResult => {
  const { ready, on } = useFlagOn(WIN_SMS_AUTO_APPROVE_FLAG_KEY, {
    trackExposure,
  })
  return { ready, enabled: on }
}
