import type { OutreachStatus } from '../generated/enums'

/**
 * Whether a send has actually gone out, as of `today` (yyyy-MM-dd, the
 * reader's local day). `scheduledFor` is the day it is set to go out, also
 * yyyy-MM-dd, or null for a send with no day. `sentOn` is the day it really
 * went out, when a results file or staff have recorded it.
 *
 * Without `sentOn` it is derived. Status alone is not enough: a Serve text
 * reads in_progress from the moment it is paid for and handed to the
 * sender, days before its scheduled day.
 */
export const outreachHasGoneOut = (
  send: {
    status: OutreachStatus | null
    scheduledFor: string | null
    sentOn?: string | null
  },
  today: string,
): boolean =>
  (!!send.sentOn && send.sentOn <= today) ||
  send.status === 'completed' ||
  (send.status === 'in_progress' &&
    (send.scheduledFor === null || send.scheduledFor <= today))
