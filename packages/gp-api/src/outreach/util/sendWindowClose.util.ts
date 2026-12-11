import { fromZonedTime } from 'date-fns-tz'
import { resolveSendWindowTimeZone } from 'src/shared/util/sendWindowTimeZone.util'
import { SEND_WINDOW_END } from 'src/vendors/peerly/utils/sendWindowStart.util'

// The close is read in the zone approve hands to request_canvassers (the
// row's didState), so approve's refusal and the deadline sweep agree.
export const sendWindowClose = (
  sendDay: string,
  didState: string | null,
): { zone: string; closesAt: Date } => {
  const zone = resolveSendWindowTimeZone(didState)
  return {
    zone,
    closesAt: fromZonedTime(`${sendDay}T${SEND_WINDOW_END}:00`, zone),
  }
}
