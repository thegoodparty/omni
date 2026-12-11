'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Badge, Button } from '@styleguide'
import { ChevronRightIcon } from '@styleguide/components/ui/icons'
import { SourceInfo, citationsOf } from '@shared/citations'
import type { CommunityIssueCard } from 'gpApi/api-endpoints'
import { clientRequest } from 'gpApi/typed-request'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { categoryDisplay } from './categoryDisplay'

export const priorityVariant = (
  priority: string,
): { className: string; label: string } => {
  if (priority === 'high') {
    return {
      className: 'bg-destructive text-destructive-foreground',
      label: 'High',
    }
  }
  if (priority === 'medium') {
    return {
      className: 'bg-warning-background text-warning-dark',
      label: 'Medium',
    }
  }
  return { className: 'bg-success-background text-success-dark', label: 'Low' }
}

export const issueHref = (id: string) => `/dashboard/community-issues/${id}`

// A single row in a continuous (divider-separated) issue list. The enclosing
// list provides the border + dividers; the row darkens on hover. Dismiss sits
// beside the link, not inside it, since a button cannot nest in a link.
const IssueCard = ({
  issue,
  showCategory = false,
  dismissible = true,
}: {
  issue: CommunityIssueCard
  showCategory?: boolean
  dismissible?: boolean
}): React.JSX.Element | null => {
  const router = useRouter()
  const [dismissing, setDismissing] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const severity = priorityVariant(issue.priority)
  const { label: categoryLabel, Icon: CategoryIcon } = categoryDisplay(
    issue.category,
  )

  const dismiss = async (): Promise<void> => {
    setDismissing(true)
    setError(null)
    const res = await clientRequest('POST /v1/community-issues/:id/dismiss', {
      id: issue.id,
    }).catch(() => null)
    setDismissing(false)
    if (!res?.ok) {
      setError('Could not dismiss this issue. Please try again.')
      return
    }
    trackEvent(EVENTS.CommunityIssues.IssueDismissed, {
      communityIssueId: issue.id,
      rank: issue.rank,
      source: 'issue_list',
    })
    setDismissed(true)
    // Re-reads the list so the ranks below close the gap.
    router.refresh()
  }

  if (dismissed) return null

  return (
    <div className="flex flex-col transition-colors hover:bg-muted">
      <Link
        href={issueHref(issue.id)}
        className="relative flex flex-col gap-2 px-4 pb-2 pt-4"
      >
        <Badge className={`absolute right-4 top-4 ${severity.className}`}>
          {severity.label}
        </Badge>
        {showCategory ? (
          <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <CategoryIcon className="size-4" aria-hidden />
            {categoryLabel}
          </span>
        ) : null}
        <div className="flex items-center gap-2 pr-16">
          {issue.rank !== null ? (
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-info-600 text-xs font-semibold text-info-contrast">
              {issue.rank}
            </span>
          ) : null}
          <h3 className="text-base font-semibold text-foreground">
            {issue.title}
          </h3>
        </div>
        <p className="text-sm text-muted-foreground">{issue.summary}</p>
      </Link>
      <div className="flex items-center justify-between gap-3 px-4 pb-4">
        <div className="flex items-center gap-2">
          {dismissible && !issue.prioritized ? (
            <Button
              size="small"
              variant="ghost"
              aria-label={`Dismiss ${issue.title}`}
              onClick={() => void dismiss()}
              loading={dismissing}
            >
              Dismiss
            </Button>
          ) : null}
          <SourceInfo
            citations={citationsOf(issue)}
            label={`Sources for ${issue.title}`}
          />
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>
        <Link
          href={issueHref(issue.id)}
          className="flex items-center gap-1 text-sm font-semibold text-info-600"
        >
          See details
          <ChevronRightIcon className="size-4" aria-hidden />
        </Link>
      </div>
    </div>
  )
}

export default IssueCard
