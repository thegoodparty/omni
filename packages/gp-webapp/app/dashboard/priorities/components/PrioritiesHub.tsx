'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Badge, Button, EmptyState, cn } from '@styleguide'
import { ArchiveIcon, ChevronRightIcon } from '@styleguide/components/ui/icons'
import {
  PRIORITY_STEP_IDS,
  PRIORITY_STEP_LABELS,
  type Priority,
  type PrioritySource,
} from '@goodparty_org/contracts'
import type { CommunityIssueCard } from 'gpApi/api-endpoints'
import { SourceInfo } from '@shared/citations'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import AddPriorityForm from './AddPriorityForm'
import {
  archivePriority,
  dismissCommunityIssue,
  listPriorities,
  prioritizeCommunityIssue,
} from '../data/priorities-api'

// The top N an official can actually hold in their head at once. Below the line
// a priority still lives here, it just does not read as a focus.
const TOP_N = 3

// Where a priority came from, in the user's terms, for the filter chips.
const SOURCE_META: Record<
  PrioritySource,
  { label: string; pillClass: string; activeClass: string }
> = {
  win_import: {
    label: 'From your platform',
    pillClass: 'border-info/50 bg-info/10 text-info-dark',
    activeClass: 'border-info bg-info/20 text-info-dark',
  },
  community_issue: {
    label: 'From your community',
    pillClass: 'border-success/50 bg-success/10 text-success-dark',
    activeClass: 'border-success bg-success/20 text-success-dark',
  },
  user_stated: {
    label: 'Yours',
    pillClass: 'border-border bg-muted text-muted-foreground',
    activeClass: 'border-foreground/40 bg-muted text-foreground',
  },
}

const SOURCE_ORDER: PrioritySource[] = [
  'user_stated',
  'community_issue',
  'win_import',
]

// `currentStep` arrives as a plain string on the wire, so narrow it against the
// step spine rather than trusting it: an id this build does not know about is
// better shown as nothing than as a raw slug.
const stepLabel = (currentStep: string | null): string => {
  if (!currentStep) return 'Plan ready'
  const step = PRIORITY_STEP_IDS.find((id) => id === currentStep)
  return step ? PRIORITY_STEP_LABELS[step] : ''
}

// Until a path is picked, answers that came back are the news on a priority,
// and the agent's step only moves on its next turn, so the chip says so.
const BEFORE_THE_PATH = new Set<string>([
  'define',
  'evidence',
  'listen_problem',
  'options',
  'listen_options',
])
const RESULTS_IN = 'Results in'

const chipLabel = ({ currentStep, answers }: Priority): string =>
  (answers ?? 0) > 0 && currentStep !== null && BEFORE_THE_PATH.has(currentStep)
    ? RESULTS_IN
    : stepLabel(currentStep)

const PrioritiesHub = ({
  priorities,
  seedIssues,
}: {
  priorities: Priority[]
  seedIssues: CommunityIssueCard[]
}): React.JSX.Element => {
  const [items, setItems] = useState<Priority[]>(priorities)
  const [filter, setFilter] = useState<PrioritySource | null>(null)
  const [adding, setAdding] = useState(false)
  const [pendingIssueId, setPendingIssueId] = useState<string | null>(null)
  const [archivingId, setArchivingId] = useState<string | null>(null)
  const [dismissingId, setDismissingId] = useState<string | null>(null)
  const [dismissedIds, setDismissedIds] = useState<string[]>([])
  const [pickedIssues, setPickedIssues] = useState<
    { issueId: string; priorityId: string }[]
  >([])
  const [error, setError] = useState<string | null>(null)
  const router = useRouter()
  const changedHere = useRef(false)

  useEffect(() => {
    const bySource = (source: PrioritySource) =>
      priorities.filter((p) => p.source === source).length
    trackEvent(EVENTS.Priorities.ListViewed, {
      priorityCount: priorities.length,
      userStatedCount: bySource('user_stated'),
      communityIssueCount: bySource('community_issue'),
      winImportCount: bySource('win_import'),
      plansReadyCount: priorities.filter((p) => !p.currentStep).length,
      seedIssueCount: seedIssues.filter(
        (issue) => !issue.prioritized && !issue.dismissed,
      ).length,
    })
    // Once per visit, on what the page rendered with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Back to this page renders from Next's router cache, which still holds the
  // list as it was first loaded: a priority added since is missing, so the row
  // you click opens an older one, and step badges lag behind. Re-read on mount.
  // A change made here before the read lands wins over it, and an add the
  // read already carries is not added twice.
  useEffect(() => {
    let cancelled = false
    listPriorities()
      .then((fresh) => {
        if (!cancelled && !changedHere.current) setItems(fresh)
      })
      // A failed re-read keeps the list the page rendered with.
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const counts = useMemo(() => {
    const tally: Record<string, number> = {}
    for (const item of items) {
      tally[item.source] = (tally[item.source] ?? 0) + 1
    }
    return tally
  }, [items])

  const visible = filter ? items.filter((p) => p.source === filter) : items

  const unseeded = useMemo(
    () =>
      seedIssues
        .filter(
          (issue) =>
            !issue.prioritized &&
            !issue.dismissed &&
            !dismissedIds.includes(issue.id) &&
            !pickedIssues.some((picked) => picked.issueId === issue.id),
        )
        .slice(0, 4),
    [seedIssues, dismissedIds, pickedIssues],
  )

  // A priority written in the form is the start of working it, so it opens its
  // conversation. One pulled from the seed lane stays on the list, so an
  // official can pick up several issues before working any of them.
  const openPriority = (id: string): void => {
    router.push(`/dashboard/priorities/${id}`)
  }

  const addFromIssue = async (issue: CommunityIssueCard): Promise<void> => {
    if (pendingIssueId || dismissingId) return
    setPendingIssueId(issue.id)
    setError(null)
    try {
      const created = await prioritizeCommunityIssue(issue.id)
      changedHere.current = true
      setItems((prev) =>
        prev.some((p) => p.id === created.id) ? prev : [...prev, created],
      )
      setPickedIssues((prev) => [
        ...prev,
        { issueId: issue.id, priorityId: created.id },
      ])
      // Drops the router's cached copy of this page, which still offers the
      // issue in the seed lane.
      router.refresh()
    } catch {
      setError('Could not add that issue. Please try again.')
    } finally {
      setPendingIssueId(null)
    }
  }

  const dismissIssue = async (issue: CommunityIssueCard): Promise<void> => {
    if (pendingIssueId || dismissingId) return
    setDismissingId(issue.id)
    setError(null)
    try {
      await dismissCommunityIssue(issue.id)
      setDismissedIds((prev) => [...prev, issue.id])
      trackEvent(EVENTS.CommunityIssues.IssueDismissed, {
        communityIssueId: issue.id,
        rank: issue.rank,
        source: 'priorities',
      })
      // Drops the router's cached copy of pages that still list the issue,
      // such as this one restored by Back.
      router.refresh()
    } catch {
      setError('Could not dismiss that issue. Please try again.')
    } finally {
      setDismissingId(null)
    }
  }

  const archive = async (id: string): Promise<void> => {
    if (archivingId) return
    setArchivingId(id)
    setError(null)
    try {
      await archivePriority(id)
      changedHere.current = true
      setItems((prev) => prev.filter((p) => p.id !== id))
      // An archived priority frees its issue, so the seed lane offers it again.
      setPickedIssues((prev) =>
        prev.filter((picked) => picked.priorityId !== id),
      )
      router.refresh()
    } catch {
      setError('Could not remove that priority. Please try again.')
    } finally {
      setArchivingId(null)
    }
  }

  return (
    <>
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              My priorities
            </h2>
            <p className="text-sm text-muted-foreground">
              What you&apos;re working on this term, most important first.
            </p>
          </div>
          <Button
            className="rounded-full text-sm"
            onClick={() => setAdding(true)}
            disabled={adding}
          >
            Add a priority
          </Button>
        </div>

        {adding ? (
          <AddPriorityForm
            onCreated={(created) => {
              changedHere.current = true
              setItems((prev) =>
                prev.some((p) => p.id === created.id)
                  ? prev
                  : [...prev, created],
              )
              setAdding(false)
              openPriority(created.id)
            }}
            onCancel={() => setAdding(false)}
          />
        ) : null}

        <div className="flex flex-wrap gap-2">
          {SOURCE_ORDER.map((source) => {
            const meta = SOURCE_META[source]
            const active = filter === source
            return (
              <button
                key={source}
                type="button"
                onClick={() => setFilter(active ? null : source)}
                aria-pressed={active}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs font-medium uppercase tracking-wide transition-colors',
                  active ? meta.activeClass : meta.pillClass,
                )}
              >
                {meta.label} ({counts[source] ?? 0})
              </button>
            )
          })}
        </div>

        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        {visible.length === 0 ? (
          <EmptyState
            message={
              filter
                ? 'Nothing in this lane yet.'
                : 'Add what you want to get done, or pull one in from the issues your community is raising.'
            }
          />
        ) : (
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {visible.map((priority, index) => {
              const step = chipLabel(priority)
              return (
                <div
                  key={priority.id}
                  className="flex items-center transition-colors hover:bg-muted/50"
                >
                  <Link
                    href={`/dashboard/priorities/${priority.id}`}
                    className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4"
                  >
                    <span
                      className={cn(
                        'flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                        !filter && index < TOP_N
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {index + 1}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-sm font-medium text-foreground sm:line-clamp-1">
                          {priority.title}
                        </p>
                        {priority.nextAction ? (
                          <p className="line-clamp-2 text-xs text-foreground/70 sm:line-clamp-1">
                            {priority.nextAction}
                          </p>
                        ) : null}
                      </div>
                      {step ? (
                        <div className="flex shrink-0 items-center">
                          <Badge variant="outline" className="shrink-0">
                            {step}
                          </Badge>
                        </div>
                      ) : null}
                    </div>
                    <ChevronRightIcon
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  </Link>
                  <Button
                    variant="ghost"
                    size="small"
                    className="mr-2 shrink-0"
                    aria-label={`Archive ${priority.title}`}
                    onClick={() => void archive(priority.id)}
                    disabled={archivingId !== null}
                    loading={archivingId === priority.id}
                  >
                    <ArchiveIcon className="size-4" aria-hidden />
                  </Button>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {unseeded.length > 0 ? (
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              What your community is raising
            </h2>
            <p className="text-sm text-muted-foreground">
              Issues from your district you haven&apos;t picked up yet.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {unseeded.map((issue) => (
              <div
                key={issue.id}
                className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
              >
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-medium text-foreground">
                    {issue.title}
                  </h3>
                  <p className="line-clamp-3 text-sm text-muted-foreground">
                    {issue.summary}
                  </p>
                </div>
                <div className="mt-auto flex flex-wrap items-center gap-2">
                  <Button
                    size="small"
                    variant="outline"
                    onClick={() => void addFromIssue(issue)}
                    disabled={pendingIssueId !== null || dismissingId !== null}
                    loading={pendingIssueId === issue.id}
                  >
                    Make this a priority
                  </Button>
                  <Button
                    size="small"
                    variant="ghost"
                    aria-label={`Dismiss ${issue.title}`}
                    onClick={() => void dismissIssue(issue)}
                    disabled={pendingIssueId !== null || dismissingId !== null}
                    loading={dismissingId === issue.id}
                  >
                    Dismiss
                  </Button>
                  <SourceInfo
                    citations={issue.citations ?? []}
                    label={`Sources for ${issue.title}`}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </>
  )
}

export default PrioritiesHub
