import { Injectable } from '@nestjs/common'
import {
  addDays,
  getDate,
  getDay,
  getMonth,
  isBefore,
  isWeekend,
} from 'date-fns'
import { fromZonedTime, toZonedTime } from 'date-fns-tz'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { OutreachStatus, OutreachType } from '../../generated/prisma'

export const POLL_REVIEW_SLA_BUSINESS_DAYS = 2
export const POLL_REVIEW_TIME_ZONE = 'America/New_York'

const FIXED_US_HOLIDAYS = [
  [0, 1],
  [5, 19],
  [6, 4],
  [10, 11],
  [11, 25],
] as const

const isObservedFixedHoliday = (date: Date, month: number, day: number) => {
  const matches = (candidate: Date) =>
    getMonth(candidate) === month && getDate(candidate) === day
  const weekday = getDay(date)
  if (matches(date)) return weekday !== 0 && weekday !== 6
  return (
    (weekday === 5 && matches(addDays(date, 1))) ||
    (weekday === 1 && matches(addDays(date, -1)))
  )
}

const isFloatingUsHoliday = (date: Date) => {
  const month = getMonth(date)
  const day = getDate(date)
  const weekday = getDay(date)
  return (
    (weekday === 1 &&
      ((month === 0 && day >= 15 && day <= 21) ||
        (month === 1 && day >= 15 && day <= 21) ||
        (month === 4 && day >= 25) ||
        (month === 8 && day <= 7) ||
        (month === 9 && day >= 8 && day <= 14))) ||
    (weekday === 4 && month === 10 && day >= 22 && day <= 28)
  )
}

const isBusinessDay = (date: Date) =>
  !isWeekend(date) &&
  !FIXED_US_HOLIDAYS.some(([month, day]) =>
    isObservedFixedHoliday(date, month, day),
  ) &&
  !isFloatingUsHoliday(date)

const addBusinessDaysInEasternTime = (start: Date, days: number): Date => {
  let cursor = toZonedTime(start, POLL_REVIEW_TIME_ZONE)
  let remaining = days
  while (remaining > 0) {
    cursor = addDays(cursor, 1)
    if (isBusinessDay(cursor)) remaining -= 1
  }
  return fromZonedTime(cursor, POLL_REVIEW_TIME_ZONE)
}

const isOverdue = (reviewStartedAt: Date, now: Date) =>
  isBefore(
    addBusinessDaysInEasternTime(
      reviewStartedAt,
      POLL_REVIEW_SLA_BUSINESS_DAYS,
    ),
    now,
  )

// The `serve-poll-review-overdue` alert (deploy/components/alerts.ts) counts this
// exact line. Change both together.
export const POLL_REVIEW_OVERDUE_LOG =
  'Poll awaiting review past its business-day SLA'

/**
 * Logs one line per paid poll still awaiting staff review after two business
 * days, once an hour, for the Grafana alert to count. Read-only.
 */
@Injectable()
export class OutreachPollReviewOverdueService extends createPrismaBase(
  MODELS.Outreach,
) {
  // The pollReviewOverdue schedule's worker (src/jobs/jobs.registry.ts).
  async logOverduePolls(): Promise<void> {
    const now = new Date()
    const awaitingReview = await this.model.findMany({
      where: {
        outreachType: OutreachType.poll,
        status: OutreachStatus.pending,
        approvedAt: null,
        deniedAt: null,
      },
      select: {
        id: true,
        organizationSlug: true,
        createdAt: true,
        pollReviewStartedAt: true,
      },
    })
    // Rows claimed before the review timestamp existed fall back to checkout
    // creation, the earliest they could have entered review.
    const overdue = awaitingReview.filter((poll) =>
      isOverdue(poll.pollReviewStartedAt ?? poll.createdAt, now),
    )
    for (const poll of overdue) {
      this.logger.warn(
        {
          outreachId: poll.id,
          organizationSlug: poll.organizationSlug,
          createdAt: poll.createdAt,
        },
        POLL_REVIEW_OVERDUE_LOG,
      )
    }
  }
}
