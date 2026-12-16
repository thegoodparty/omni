import { safeReturnPath, withReturnPath } from './returnPath'

// A Serve send linked to a priority reads on the priority's results page,
// which pools every send on it, so an official sees the same page from
// Outreach as from Priorities. That page is behind serve-citizen-panels;
// with it off, or with no priority, the send's own report stays the way in.
export const whatWeHeardHref = ({
  outreachId,
  priorityId,
  priorityResultsOn,
  returnTo,
}: {
  outreachId: number
  priorityId: string | null | undefined
  priorityResultsOn: boolean
  returnTo?: string | null
}): string => {
  if (priorityId && priorityResultsOn) {
    return `/dashboard/priorities/${encodeURIComponent(priorityId)}/results`
  }
  const report = `/dashboard/issue-capture/${outreachId}`
  return returnTo ? withReturnPath(report, safeReturnPath(returnTo)) : report
}
