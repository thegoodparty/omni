import { OutreachStatus } from '../../generated/prisma'

// The hourly completion sweep (outreachCompletion.service.ts) ratchets a
// row pending -> in_progress at UTC midnight of its Peerly start_date
// whether or not CAS ever approved it, so on the send day an unapproved
// request reads `in_progress` with a still-unbooked vendor job. The
// console keys on approval state, not lifecycle status: both statuses are
// reviewable (Marshall Travis, 2026-09-14, dropped out of the queue ~20h
// before its send and had to be booked in Peerly by hand).
export const REVIEWABLE_STATUSES: OutreachStatus[] = [
  OutreachStatus.pending,
  OutreachStatus.in_progress,
]
