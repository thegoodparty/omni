import { useFlagOn } from './FeatureFlagsProvider'

// Gates the automated text review: the compose-time check on a Win SMS
// before the candidate pays. gp-api runs the server review and auto-approval
// on the same key, so the two roll out together. It also takes the send floor
// from 48 hours to Peerly's own 24, which gp-api enforces on create.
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
