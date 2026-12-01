import { differenceInCalendarDays, format, startOfDay } from 'date-fns'

// The catalog fallback passes date-only strings ("2026-07-11"); the tracker
// passes the API's full ISO datetime ("2026-07-11T00:00:00.000Z"). Slice to the
// date portion before the Safari-safe dash->slash local-midnight parse so both
// render — the full ISO form would otherwise become an Invalid Date and throw.
export const formatTaskDate = (date: string | null): string | null =>
  date ? format(new Date(date.slice(0, 10).replace(/-/g, '/')), 'MMM d') : null

// A task's due line, on the next-step card and the plan's rows. Plain and muted while the date is a while off; once it
// is close or past it turns warning and says so in words, so it never relies
// on color alone. Warning rather than destructive: red means an error here,
// and a late task is something to catch up on, not a failure.
export const taskDueLabel = (
  date: string | null,
  today: Date,
): { label: string; urgent: boolean } | null => {
  const formatted = formatTaskDate(date)
  if (!date || !formatted) return null
  const days = differenceInCalendarDays(
    new Date(date.slice(0, 10).replace(/-/g, '/')),
    startOfDay(today),
  )
  if (days < 0) {
    const late = -days
    return {
      label: `${late} ${late === 1 ? 'day' : 'days'} overdue`,
      urgent: true,
    }
  }
  if (days === 0) return { label: 'Due today', urgent: true }
  if (days === 1) return { label: 'Due tomorrow', urgent: true }
  return { label: `Due ${formatted}`, urgent: false }
}
