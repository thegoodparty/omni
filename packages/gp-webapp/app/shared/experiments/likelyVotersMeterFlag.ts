import { useFlagOn } from './FeatureFlagsProvider'

export const LIKELY_VOTERS_METER_FLAG_KEY = 'win-likely-voters-meter'

export const useLikelyVotersMeterFlag = () => {
  const { ready, on } = useFlagOn(LIKELY_VOTERS_METER_FLAG_KEY)
  return { ready, enabled: on }
}
