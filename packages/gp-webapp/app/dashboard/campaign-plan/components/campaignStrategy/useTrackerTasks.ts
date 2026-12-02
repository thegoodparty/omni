'use client'
import { useEffect, useState } from 'react'
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { clientRequest } from 'gpApi/typed-request'
import type { CampaignTrackerTask } from 'gpApi/api-endpoints'
import { CAMPAIGN_QUERY_KEY } from '@shared/hooks/CampaignProvider'
import { VOTER_CONTACTS_QUERY_KEY } from 'app/dashboard/campaign-manager/LikelyVotersMeter'
import {
  trackerTaskPutOffDate,
  type TrackerTaskSkipReason,
} from '@goodparty_org/contracts'

const TRACKER_TASKS_ROUTE = 'GET /v1/campaigns/tracker-tasks' as const
export const TRACKER_TASKS_QUERY_KEY = [
  'campaign-tracker-tasks',
  'mine',
] as const

// Stable reference so consumers can memoize on `tasks` without re-running on
// every render while the query is pending.
const EMPTY_TASKS: CampaignTrackerTask[] = []

// Only the static launch/pre-launch rows exist right after bootstrap; the
// dynamic tasks + events land minutes later when the CAP run completes. Treat
// "rows present but none dynamic yet" as still-generating. This drives the
// "personalizing…" banner, so it stays narrow: it must not fire before any
// row exists (that is the "setting up" state, handled by isTrackerSettling).
export const isTrackerGenerating = (tasks: CampaignTrackerTask[]): boolean =>
  tasks.length > 0 && !tasks.some((t) => !t.isDefaultTask)

// The tracker is still filling in while it has no rows yet (bootstrap + static
// materialization pending) OR only static rows so far (dynamic generating). In
// both states we poll fast so freshly materialized tasks surface on their own,
// without a manual page refresh.
export const isTrackerSettling = (tasks: CampaignTrackerTask[]): boolean =>
  tasks.length === 0 || isTrackerGenerating(tasks)

const POLL_INTERVAL_MS = 20 * 1000
// Once dynamic tasks land, keep a slow background poll. Weekly regen appends a
// new generation (rows are never deleted, so isTrackerSettling can't detect
// it), so without this a page left open across the weekly cron would show last
// week's tasks until the next mount/focus.
const BACKGROUND_POLL_MS = 5 * 60 * 1000
// Fast-poll for ~15 min of wall-clock while the tracker is settling, then back
// off. Wall-clock rather than a fetch count: dataUpdateCount increments on the
// mount + focus refetches enabled below too, so a count budget would be burned
// by ordinary tab-switching during onboarding before any interval poll fires.
// This caps the cost when tasks never land (dispatch no-ops, or the tracker
// never bootstraps because the campaign story was never completed).
const FAST_POLL_DURATION_MS = 15 * 60 * 1000
// Module scope: trackerTasksQueryOptions is re-invoked on every render, so
// closure state would reset each time. Reset to null when settling ends.
let fastPollStartedAt: number | null = null

const trackerTasksQueryOptions = () =>
  queryOptions({
    queryKey: TRACKER_TASKS_QUERY_KEY,
    queryFn: () => clientRequest(TRACKER_TASKS_ROUTE, {}).then((r) => r.data),
    staleTime: 60 * 1000,
    // Entering the tab (a mount) and refocusing it always refetch, so the
    // static rows that materialized after the first "setting up" fetch show on
    // navigation instead of serving a stale cached empty result until refresh.
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    // Keep polling while backgrounded so tasks that land while the candidate is
    // away (static, then dynamic minutes later) are picked up when they return.
    refetchIntervalInBackground: true,
    // Poll fast while the tracker is still settling (no rows yet, or static-only
    // with dynamic still generating) so tasks appear without a manual refresh;
    // once dynamic lands (or after the fast-poll window) drop to a slow
    // background poll so a later weekly regen still gets picked up. `undefined`
    // data (before the first fetch resolves) counts as settling, so the fast
    // interval is live from mount rather than falling back to the slow one.
    refetchInterval: (query) => {
      const data = query.state.data
      if (data !== undefined && !isTrackerSettling(data)) {
        fastPollStartedAt = null
        return BACKGROUND_POLL_MS
      }
      // `data === undefined` means a fresh subscription (first mount, or the
      // cache was GC'd while the candidate was away): restart the window so a
      // returning candidate gets a full fast-poll window rather than inheriting
      // an already-expired module-level timestamp.
      if (data === undefined || fastPollStartedAt === null)
        fastPollStartedAt = Date.now()
      return Date.now() - fastPollStartedAt < FAST_POLL_DURATION_MS
        ? POLL_INTERVAL_MS
        : BACKGROUND_POLL_MS
    },
  })

// flowTypes whose completion records a voter-contact count (each a valid
// CampaignUpdateHistoryType the complete endpoint accepts), matching the legacy
// task flow: community events + the outreach channels. Everything else (e.g.
// awareness, setup) completes with no count prompt.
const VOTER_CONTACT_FLOW_TYPES = new Set([
  'events',
  'doorKnocking',
  'phoneBanking',
  'text',
  'robocall',
  'socialMedia',
])

export const isVoterContactFlowType = (flowType: string | null): boolean =>
  flowType !== null && VOTER_CONTACT_FLOW_TYPES.has(flowType)

export type TrackerTasksResult = {
  tasks: CampaignTrackerTask[]
  isPending: boolean
  isError: boolean
  // Static rows are showing but the dynamic tasks + events are still generating.
  isGeneratingDynamic: boolean
}

export function useTrackerTasks(): TrackerTasksResult {
  const query = useQuery(trackerTasksQueryOptions())
  const tasks = query.data ?? EMPTY_TASKS
  return {
    tasks,
    isPending: query.isPending,
    isError: query.isError,
    isGeneratingDynamic: isTrackerGenerating(tasks),
  }
}

// Complete -> PUT, uncomplete -> DELETE, applied to the cache at once, then
// refetched.
// Completing an outreach/events task can carry a voter-contact count (type +
// quantity); the API records it to update history + reportedVoterGoals.
export function useToggleTrackerTaskComplete() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      completed,
      type,
      quantity,
    }: {
      id: string
      completed: boolean
      type?: string
      quantity?: number
    }) =>
      completed
        ? clientRequest(
            'PUT /v1/campaigns/tracker-tasks/complete/:id',
            type && quantity ? { id, type, quantity } : { id },
          )
        : clientRequest('DELETE /v1/campaigns/tracker-tasks/complete/:id', {
            id,
          }),
    // Applied before the request lands, so the next-step card can bring the
    // next task forward the moment the done one leaves, rather than showing
    // the done task again until the refetch.
    onMutate: async ({ id, completed }) => {
      await queryClient.cancelQueries({ queryKey: TRACKER_TASKS_QUERY_KEY })
      const previous = queryClient.getQueryData<CampaignTrackerTask[]>(
        TRACKER_TASKS_QUERY_KEY,
      )
      queryClient.setQueryData<CampaignTrackerTask[]>(
        TRACKER_TASKS_QUERY_KEY,
        (rows) =>
          rows?.map((row) => (row.id === id ? { ...row, completed } : row)),
      )
      return { previous }
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(TRACKER_TASKS_QUERY_KEY, context.previous)
      }
    },
    onSuccess: (_data, { completed, type, quantity }) => {
      queryClient.invalidateQueries({ queryKey: TRACKER_TASKS_QUERY_KEY })
      // A recorded voter count lands on campaign.data.reportedVoterGoals (which
      // the progress bar reads), and uncompleting reverses whatever count the
      // task recorded. Either way the campaign changed, so refetch it. On
      // uncomplete we can't tell here whether a count was recorded, so always
      // refetch then.
      if ((type && quantity) || !completed) {
        queryClient.invalidateQueries({ queryKey: CAMPAIGN_QUERY_KEY })
        queryClient.invalidateQueries({ queryKey: VOTER_CONTACTS_QUERY_KEY })
      }
    },
  })
}

// Puts a task off ('later'), sets it aside ('notForMe'), or brings it back
// (null). Applied to the cache at once, like completion, so the next-step card
// can move on the moment the skipped card leaves.
export function useSetTrackerTaskAside() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      reason,
    }: {
      id: string
      reason: TrackerTaskSkipReason | null
    }) =>
      reason
        ? clientRequest('PUT /v1/campaigns/tracker-tasks/skip/:id', {
            id,
            reason,
          })
        : clientRequest('DELETE /v1/campaigns/tracker-tasks/skip/:id', { id }),
    onMutate: async ({ id, reason }) => {
      await queryClient.cancelQueries({ queryKey: TRACKER_TASKS_QUERY_KEY })
      const previous = queryClient.getQueryData<CampaignTrackerTask[]>(
        TRACKER_TASKS_QUERY_KEY,
      )
      const now = new Date()
      queryClient.setQueryData<CampaignTrackerTask[]>(
        TRACKER_TASKS_QUERY_KEY,
        (rows) =>
          rows?.map((row) =>
            row.id === id
              ? {
                  ...row,
                  skipReason: reason,
                  snoozedUntil: null,
                  // Put off is a new date; the plan sorts it behind what's
                  // due sooner.
                  ...(reason === 'later'
                    ? { date: trackerTaskPutOffDate(now).toISOString() }
                    : {}),
                }
              : row,
          ),
      )
      return { previous }
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(TRACKER_TASKS_QUERY_KEY, context.previous)
      }
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: TRACKER_TASKS_QUERY_KEY }),
  })
}

// Moves a task to the day the candidate picked. The new date shows at once,
// like a put-off, and the old one comes back if the save fails. A put-off it
// replaces is cleared, as gp-api clears it.
export function useRescheduleTrackerTask() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      date,
      source,
    }: {
      id: string
      date: string
      source: 'campaign_plan' | 'campaign_manager'
    }) =>
      clientRequest('PUT /v1/campaigns/tracker-tasks/reschedule/:id', {
        id,
        date,
        source,
      }),
    onMutate: async ({ id, date }) => {
      await queryClient.cancelQueries({ queryKey: TRACKER_TASKS_QUERY_KEY })
      const previous = queryClient.getQueryData<CampaignTrackerTask[]>(
        TRACKER_TASKS_QUERY_KEY,
      )
      queryClient.setQueryData<CampaignTrackerTask[]>(
        TRACKER_TASKS_QUERY_KEY,
        (rows) =>
          rows?.map((row) =>
            row.id === id
              ? {
                  ...row,
                  date: `${date}T00:00:00.000Z`,
                  rescheduledAt: new Date().toISOString(),
                  ...(row.skipReason === 'later' ? { skipReason: null } : {}),
                }
              : row,
          ),
      )
      return { previous }
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(TRACKER_TASKS_QUERY_KEY, context.previous)
      }
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: TRACKER_TASKS_QUERY_KEY }),
  })
}

// Highest generation index across dynamic rows (0 if none yet). Each generation
// is appended as a higher `week`; default rows (static + outreach) use `week`
// as a calendar offset, so they are excluded here.
const maxDynamicGeneration = (tasks: CampaignTrackerTask[]): number =>
  tasks.reduce((max, t) => (!t.isDefaultTask && t.week > max ? t.week : max), 0)

export type GenerateTrackerTasksResult = {
  generate: () => void
  // Mutation in flight OR the dispatched run has not yet appended its
  // generation — either way the tracker is still producing tasks.
  isGenerating: boolean
}

// Manual, non-prod-only generation trigger (the button in CampaignStrategySection;
// gp-api 404s this route in prod). A regen appends a NEW generation (a higher
// max dynamic `week`) rather than emptying the list, so isTrackerGenerating
// can't detect it. Capture the pre-dispatch generation as a baseline and treat
// the tracker as "generating" until a dynamic row past that baseline lands,
// fast-polling meanwhile so it surfaces without a manual refresh.
export function useGenerateTrackerTasks(): GenerateTrackerTasksResult {
  const queryClient = useQueryClient()
  const { data } = useQuery(trackerTasksQueryOptions())
  const maxDynamicWeek = maxDynamicGeneration(data ?? EMPTY_TASKS)
  const [baseline, setBaseline] = useState<number | null>(null)

  const isRegenerating = baseline !== null && maxDynamicWeek <= baseline

  useEffect(() => {
    if (baseline !== null && maxDynamicWeek > baseline) setBaseline(null)
  }, [baseline, maxDynamicWeek])

  useEffect(() => {
    if (!isRegenerating) return
    const interval = setInterval(() => {
      queryClient.invalidateQueries({ queryKey: TRACKER_TASKS_QUERY_KEY })
    }, POLL_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [isRegenerating, queryClient])

  const mutation = useMutation({
    mutationFn: () =>
      clientRequest('POST /v1/campaigns/tracker-tasks/generate', {}),
    onSuccess: () => {
      setBaseline(maxDynamicWeek)
      queryClient.invalidateQueries({ queryKey: TRACKER_TASKS_QUERY_KEY })
    },
  })

  return {
    generate: () => mutation.mutate(),
    isGenerating: mutation.isPending || isRegenerating,
  }
}
