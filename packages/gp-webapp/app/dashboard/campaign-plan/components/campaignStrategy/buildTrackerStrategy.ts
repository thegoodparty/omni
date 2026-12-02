import {
  addWeeks,
  differenceInDays,
  format,
  startOfDay,
  startOfWeek,
} from 'date-fns'
import {
  campaignPhaseWindows,
  isTrackerTaskSetAside,
  phaseForDate,
  timelinePhase,
  trackerTimelineStart,
  type CampaignPhaseWindows,
} from '@goodparty_org/contracts'
import type { CampaignTrackerTask } from 'gpApi/api-endpoints'
import type {
  CampaignStrategyData,
  CampaignStrategyPhase,
  CampaignStrategyPhaseKey,
  CampaignStrategyPhaseStatus,
  CampaignStrategyTask,
  CampaignStrategyWeek,
  TaskChannel,
} from './campaignStrategy.types'

// Builds the render shape from persisted `campaign_tracker_tasks` rows. Dates,
// phases, and completion already live on the rows, so this only buckets by phase
// and applies the deterministic display rules: the GOTV 30-day window gate, the
// Active phase's Monday-Sunday week navigator (one week at a time, see
// buildActiveWeeks), and "Do this next".

export const PHASE_META: {
  key: CampaignStrategyPhaseKey
  title: string
}[] = [
  {
    key: 'launch',
    title: 'Launch',
  },
  {
    key: 'active',
    title: 'Active campaign',
  },
  {
    key: 'gotv',
    title: 'Get out the vote',
  },
]

const GOTV_WINDOW_DAYS = 30

const FLOW_TYPE_TO_CHANNEL: Record<string, TaskChannel> = {
  text: 'text',
  robocall: 'robocall',
  doorKnocking: 'doorKnocking',
  phoneBanking: 'phoneBanking',
  socialMedia: 'socialMedia',
  email: 'email',
  events: 'event',
  awareness: 'awareness',
}

const toChannel = (flowType: string | null): TaskChannel =>
  (flowType && FLOW_TYPE_TO_CHANNEL[flowType]) || 'general'

// A put-off task waits for its new date: "Show in 3 days" must take it out of
// the running until then, not just sort it later. Once its date arrives it is
// open work again.
export const isPutOffUntilLater = (
  row: Pick<CampaignTrackerTask, 'skipReason' | 'date'>,
  today: Date,
): boolean =>
  row.skipReason === 'later' &&
  !!row.date &&
  localMidnight(row.date).getTime() > startOfDay(today).getTime()

const toRenderTask = (
  row: CampaignTrackerTask,
  today: Date,
): CampaignStrategyTask => ({
  id: row.id,
  title: row.title,
  description: row.description,
  channel: toChannel(row.flowType),
  date: row.date,
  param: null,
  href: row.link,
  // A row that carries its own CTA wins: the story task's "Add your story",
  // which the manager's task list already prefers the same way. Everything
  // else falls back to "Open".
  hrefLabel: row.link ? row.cta?.trim() || 'Open' : null,
  priorityTier: 'P2',
  proRequired: row.proRequired ?? false,
  status: 'live',
  unlocksAfter: null,
  isNext: false,
  completed: row.completed,
  setAside: isTrackerTaskSetAside({ skipReason: row.skipReason ?? null })
    ? 'notForMe'
    : null,
  putOff: isPutOffUntilLater(row, today),
})

// Open work the candidate hasn't put off or set aside: the only kind that can
// be the next task. A set-aside task still counts as open everywhere else, and
// a put-off task is open again on its new date.
const canBeNext = (task: CampaignStrategyTask): boolean =>
  !task.completed && task.setAside === null && !task.putOff

// API dates are full ISO at UTC midnight; the catalog fallback is date-only.
// Parse both as LOCAL midnight (slice + dash->slash, matching the date chip in
// CampaignStrategyTaskRow) so week bucketing lines up with what the row shows —
// a raw `new Date(isoUtc)` shifts to the previous day in US timezones and would
// land the task in the wrong calendar week.
const localMidnight = (date: string): Date =>
  new Date(date.slice(0, 10).replace(/-/g, '/'))

const dateValue = (task: CampaignStrategyTask): number =>
  task.date ? localMidnight(task.date).getTime() : Infinity

// Open work first, by date; done and not-for-me tasks after it, also by date.
// Ordering comes from the task's state, not its history, so marking one
// undone (or bringing it back) returns it to its date's place.
const isFinished = (task: CampaignStrategyTask): boolean =>
  task.completed || task.setAside !== null

const compareTasks = (
  a: CampaignStrategyTask,
  b: CampaignStrategyTask,
): number =>
  Number(isFinished(a)) - Number(isFinished(b)) || dateValue(a) - dateValue(b)

const derivePhaseStatuses = (
  phaseLatestDate: Map<CampaignStrategyPhaseKey, number | null>,
  phaseAllCompleted: Map<CampaignStrategyPhaseKey, boolean>,
  phaseIsEmpty: Map<CampaignStrategyPhaseKey, boolean>,
  today: Date,
): Map<CampaignStrategyPhaseKey, CampaignStrategyPhaseStatus> => {
  const startOfToday = startOfDay(today).getTime()
  const order = PHASE_META.map((p) => p.key)
  // "Happening now" is date-driven: the first phase the calendar has reached
  // that still has work. A phase with no tasks (null latest date) is skipped so
  // an empty intermediate phase can't halt the scan and strand a later,
  // genuinely-current phase as 'upcoming'; a phase entirely in the past is
  // skipped too. Completion is a separate axis — a phase reads 'done' only when
  // every task in it is checked off, not merely because its dates elapsed, so a
  // phase at or before "now" with open tasks stays 'active' and future phases
  // are 'upcoming' until reached.
  const isCurrentlyInPlay = (key: CampaignStrategyPhaseKey): boolean => {
    const latest = phaseLatestDate.get(key)
    return latest != null && latest >= startOfToday
  }
  const nowIndex = order.findIndex(isCurrentlyInPlay)
  let current = nowIndex === -1 ? order.length - 1 : nowIndex
  // Completion advances "now" past the calendar: when the calendar-current
  // phase (and any phases after it) are fully checked off, the first phase
  // with open work becomes current — so finishing every pre-launch task flips
  // Launch to 'active' instead of stranding it at 'upcoming' until its dates
  // arrive.
  // Empty phases are transparent to the advance: there is nothing in them to
  // complete, so they must not strand the next populated phase at 'upcoming'.
  while (current < order.length - 1) {
    const key = order[current]
    if (!key) break
    if (!phaseAllCompleted.get(key) && !phaseIsEmpty.get(key)) break
    current += 1
  }
  const out = new Map<CampaignStrategyPhaseKey, CampaignStrategyPhaseStatus>()
  order.forEach((key, i) => {
    // An empty phase has nothing happening (or done) in it — never show it as
    // 'active'; it also keeps the "do this next" pick on a populated phase.
    const status: CampaignStrategyPhaseStatus = phaseIsEmpty.get(key)
      ? 'upcoming'
      : phaseAllCompleted.get(key)
        ? 'done'
        : i <= current
          ? 'active'
          : 'upcoming'
    out.set(key, status)
  })
  return out
}

// A task's phase is the window its date falls in, not the kind of work it
// is. Without a timeline to place it on, the catalog's phase stands in.
const phaseOf = (
  task: CampaignTrackerTask,
  windows: CampaignPhaseWindows | null,
): CampaignStrategyPhaseKey =>
  windows && task.date
    ? phaseForDate(windows, localMidnight(task.date))
    : timelinePhase(task.phase)

// The active phase renders as a week navigator: one Monday-Sunday week at a
// time. Group every active-phase task (the deterministic outreach + all dynamic
// generations) by its calendar week. Each weekly regen lands as its own week;
// if two generations ever fall in the same calendar week (a same-week re-run),
// keep the latest. The week containing today is flagged so the UI opens there.
// Default rows aren't generational, and a task the candidate moved stays on
// her plan after a newer weekly generation replaces the rest of its set.
const keepsOwnPlace = (
  row: Pick<CampaignTrackerTask, 'isDefaultTask' | 'rescheduledAt'>,
): boolean => row.isDefaultTask || !!row.rescheduledAt

const buildActiveWeeks = (
  tasks: CampaignTrackerTask[],
  today: Date,
  windows: CampaignPhaseWindows | null,
): CampaignStrategyWeek[] => {
  const active = tasks.filter((t) => phaseOf(t, windows) === 'active' && t.date)
  if (active.length === 0) return []

  const byWeek = new Map<number, CampaignTrackerTask[]>()
  for (const task of active) {
    const weekStart = startOfWeek(localMidnight(task.date), {
      weekStartsOn: 1,
    }).getTime()
    byWeek.set(weekStart, [...(byWeek.get(weekStart) ?? []), task])
  }

  const todayWeek = startOfWeek(startOfDay(today), {
    weekStartsOn: 1,
  }).getTime()

  return [...byWeek.entries()]
    .sort(([a], [b]) => a - b)
    .map(([weekMs, rows]) => {
      // Within a calendar week the dynamic rows keep only the latest generation;
      // the deterministic outreach (isDefaultTask) always shows.
      const latestGen = rows
        .filter((r) => !r.isDefaultTask)
        .reduce((max, r) => Math.max(max, r.week), -Infinity)
      const tasksForWeek = rows
        .filter((r) => keepsOwnPlace(r) || r.week === latestGen)
        .map((row) => toRenderTask(row, today))
        .sort(compareTasks)
      const next = tasksForWeek.find(canBeNext)
      if (weekMs === todayWeek && next) next.isNext = true
      return {
        start: format(new Date(weekMs), 'yyyy-MM-dd'),
        tasks: tasksForWeek,
        isCurrent: weekMs === todayWeek,
      }
    })
}

// The Monday after this week, as a week's `start`: the one week a candidate
// who has finished this one can pull forward.
export const followingWeekStart = (today: Date): string =>
  format(
    addWeeks(startOfWeek(startOfDay(today), { weekStartsOn: 1 }), 1),
    'yyyy-MM-dd',
  )

export const buildTrackerStrategy = (
  tasks: CampaignTrackerTask[],
  {
    electionDate,
    today = new Date(),
    headStartWeek = null,
  }: {
    electionDate: Date | null
    today?: Date
    // Next week's start, once the candidate has asked to get a head start.
    // Stale once the calendar reaches it, when it is simply this week.
    headStartWeek?: string | null
  },
): CampaignStrategyData => {
  // Weekly regen appends each run as a new `week` generation; older ones
  // persist (completion history + prior-task dedupe via MCP) but only the
  // latest dynamic generation renders. Static rows (isDefaultTask) always show.
  const dynamicWeeks = tasks.filter((t) => !t.isDefaultTask).map((t) => t.week)
  const latestGen = dynamicWeeks.length ? Math.max(...dynamicWeeks) : null
  const visibleTasks =
    latestGen === null
      ? tasks
      : tasks.filter((t) => keepsOwnPlace(t) || t.week === latestGen)

  // The campaign's timeline: windows counted back from the election and
  // forward from the day the plan started (contracts' CampaignTimeline).
  const timelineStart = trackerTimelineStart(tasks)
  const windows = timelineStart
    ? campaignPhaseWindows(
        localMidnight(timelineStart.toISOString()),
        electionDate,
      )
    : null

  const byPhase = new Map<CampaignStrategyPhaseKey, CampaignStrategyTask[]>()
  for (const row of visibleTasks) {
    const phase = phaseOf(row, windows)
    const list = byPhase.get(phase) ?? []
    list.push(toRenderTask(row, today))
    byPhase.set(phase, list)
  }

  const phaseLatestDate = new Map<CampaignStrategyPhaseKey, number | null>()
  const phaseAllCompleted = new Map<CampaignStrategyPhaseKey, boolean>()
  const phaseIsEmpty = new Map<CampaignStrategyPhaseKey, boolean>()
  const phases: CampaignStrategyPhase[] = PHASE_META.map((meta) => {
    const phaseTasks = (byPhase.get(meta.key) ?? []).sort(compareTasks)
    const dates = phaseTasks
      .map((t) => (t.date ? dateValue(t) : null))
      .filter((v): v is number => v != null && Number.isFinite(v))
    phaseLatestDate.set(meta.key, dates.length ? Math.max(...dates) : null)
    phaseAllCompleted.set(
      meta.key,
      phaseTasks.length > 0 && phaseTasks.every((t) => t.completed),
    )
    phaseIsEmpty.set(meta.key, phaseTasks.length === 0)
    return {
      key: meta.key,
      title: meta.title,
      status: 'upcoming' as CampaignStrategyPhaseStatus,
      groups: phaseTasks.length
        ? [{ key: 'all', label: '', tasks: phaseTasks }]
        : [],
    }
  })

  // The Active phase renders as a week navigator built from every generation
  // (not just the latest). phaseAllCompleted above came from visibleTasks (the
  // global latest generation), but a prior generation's open task can still be
  // navigable — so correct Active's completion BEFORE deriving statuses, or the
  // completion-driven advance walks past Active into GOTV while open tasks sit
  // one week back in the navigator.
  const activeWeeks = buildActiveWeeks(tasks, today, windows)
  const navigableTasks = activeWeeks.flatMap((w) => w.tasks)
  if (navigableTasks.length > 0) {
    phaseAllCompleted.set(
      'active',
      navigableTasks.every((t) => t.completed),
    )
    phaseIsEmpty.set('active', false)
  }

  const statuses = derivePhaseStatuses(
    phaseLatestDate,
    phaseAllCompleted,
    phaseIsEmpty,
    today,
  )
  for (const phase of phases) {
    phase.status = statuses.get(phase.key) ?? 'upcoming'
  }

  const activeKeyPhase = phases.find((p) => p.key === 'active')
  if (activeKeyPhase) {
    // Weeks still decide the next task and the finished week; the page lists
    // the phase like the others, every task at once in the same order. It
    // starts at last week: each weekly run supersedes the one before, so older
    // weeks' suggestions stay out rather than pile up overdue. Everything ahead
    // shows, however far out.
    const lastWeekStart = format(
      addWeeks(startOfWeek(startOfDay(today), { weekStartsOn: 1 }), -1),
      'yyyy-MM-dd',
    )
    const listed = activeWeeks.filter((week) => week.start >= lastWeekStart)
    activeKeyPhase.weeks = activeWeeks
    activeKeyPhase.groups = [
      {
        key: 'all',
        label: '',
        tasks: listed.flatMap((week) => week.tasks).sort(compareTasks),
      },
    ]
  }

  // "Do this next" on the phase the calendar has reached. The Active phase marks
  // its own (the current week's first open task, in buildActiveWeeks), so only
  // a different "happening now" phase (e.g. Pre-launch early on) needs it here.
  const happeningNow = phases.find((p) => p.status === 'active')
  if (happeningNow && happeningNow.key !== 'active') {
    const candidates = happeningNow.groups
      .flatMap((g) => g.tasks)
      .filter(canBeNext)
      .sort(compareTasks)
    if (candidates[0]) candidates[0].isNext = true
  }

  // With this week finished, a head start makes next week's first open task
  // the next one. Only ever next week: the navigator reaches no further.
  const hasNext = phases.some((phase) =>
    [
      ...phase.groups.flatMap((group) => group.tasks),
      ...(phase.weeks ?? []).flatMap((week) => week.tasks),
    ].some((task) => task.isNext && !task.completed),
  )
  if (!hasNext && headStartWeek === followingWeekStart(today)) {
    const first = activeWeeks
      .find((week) => week.start === headStartWeek)
      ?.tasks.find(canBeNext)
    if (first) first.isNext = true
  }

  const daysToElection = electionDate
    ? differenceInDays(electionDate, startOfDay(today))
    : null

  for (const phase of phases) {
    if (
      phase.key === 'gotv' &&
      (daysToElection == null || daysToElection > GOTV_WINDOW_DAYS)
    ) {
      const inDays =
        daysToElection != null ? daysToElection - GOTV_WINDOW_DAYS : null
      phase.gate = {
        kind: 'window',
        message:
          inDays != null
            ? `Your get-out-the-vote push begins about ${GOTV_WINDOW_DAYS} days before election day, roughly ${inDays} day${inDays === 1 ? '' : 's'} from now. Your GOTV tasks will appear here then.`
            : `Your get-out-the-vote tasks appear here in the final ${GOTV_WINDOW_DAYS} days before election day.`,
      }
      phase.groups = []
    }
  }

  return { phases }
}
