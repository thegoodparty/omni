# campaignStrategy/ (Campaign Tracker rendering)

Renders the Campaign Plan page's task rail (Campaign Tracker v3, ENG-10406):
three phases (launch / active / gotv) that are windows on the campaign's
timeline (contracts' `CampaignTimeline.ts`); a task sits in the phase its date
falls in. The cards are dated, prioritized tasks the candidate checks off. Feature overview + backend:
`docs/features/campaign-tracker-v3.md` and
`packages/gp-api/src/campaigns/campaignTracker/CLAUDE.md`.

## Key files

| File                          | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useTrackerTasks.ts`          | Fetches `/campaigns/tracker-tasks`; exposes `isGeneratingDynamic`; fast-polls (20s) while the tracker is _settling_ (`isTrackerSettling`: no rows yet **or** static-only with dynamic still generating), slow background poll after, with a fast-poll budget cap; refetches on mount + window focus (and polls in the background) so navigating to the tab surfaces freshly materialized rows without a manual refresh. Also exports `useGenerateTrackerTasks` (the manual override — see below). |
| `buildTrackerStrategy.ts`     | Builds the render shape from persisted rows (the only path).                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `CampaignStrategySection.tsx` | The section: loading / error / setting-up / generating states, then the phases. Renders only from persisted rows.                                                                                                                                                                                                                                                                                                                                                                                 |
| `CampaignStrategyTaskRow.tsx` | One task card (date chip, channel icon, completion toggle).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `CampaignStrategyPhase.tsx`   | One phase's body under its sticky heading: its summary, then its tasks.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `TaskDueDate.tsx`             | An open task's due line as a link that opens the reschedule picker (Drawer on a phone, Dialog on desktop); on plan rows and Home's card.                                                                                                                                                                                                                                                                                                                                                          |
| `campaignStrategy.types.ts`   | Render-shape types (`CampaignStrategyPhase`, `…Week`, `…Task`).                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Patterns / non-obvious logic

- **Behind `next-task-experience`.** This timeline plan and the next-task
  Home are one flag (`app/shared/experiments/nextTaskExperienceFlag.ts`).
  Off renders the pages they replace, kept as they were in
  `campaign-plan/components/legacy/` and `campaign-manager/legacy/`, and the
  nav keeps "Campaign Manager", the scroll plan icon and Your Story above the
  plan. Removing the flag means deleting both `legacy/` folders, the off
  branches in `DashboardContent`, `CampaignPlanPage`, `CampaignPlanRouter`,
  `DashboardMenu` and `DashboardLayout`, and the old nav label and icon keys.
  The server changes (dates, skip, tasks closing themselves) apply to
  everyone either way. Both Homes fire the same task events
  (`Campaign Plan - Task Action Taken` on a CTA click, `Dashboard - Campaign
Task Completed` on Mark done, `source: 'campaign_manager'`), so the arms
  compare on one series split by the flag's exposure. The control's prompt
  cards fire `Campaign Manager - Prompt Card Action Taken`, which goes with
  `campaign-manager/legacy/` when the flag is removed.

- **Home's likely voters meter** (`campaign-manager/LikelyVotersMeter.tsx`,
  behind `win-likely-voters-meter`) sits above the next-step card: 1 likely
  voter for every 5 voter contacts from `GET /v1/campaigns/mine/voter-contacts`,
  capped at the win number, hidden when the race has none. It reads the
  count fresh each time Home mounts, since sends and recorded contacts
  change it from other pages; completing a task with a count on Home
  refetches it in place (`useToggleTrackerTaskComplete`).
- **Phase headings stick at both ends.** Each phase's heading (name, a
  progress bar of done over not-set-aside tasks) sticks to the top while its tasks scroll,
  and the phases still ahead stack at the bottom, above the chat dock (its
  height comes from `--chat-dock-height`, set by `FooterChatBar`), until
  they arrive; tapping one scrolls there. The headings are siblings of their
  sections, not inside them, because a sticky element only sticks within its
  parent. `?phase=` scrolls to a
  phase on arrival.
- **Render only the latest generation.** The backend appends each weekly run as
  a new `week`; `buildTrackerStrategy` filters dynamic rows to `max(week)` (plus
  the non-generational static rows, and any task the candidate rescheduled,
  which stays on her plan after a newer generation lands: `keepsOwnPlace`). The Active phase (`buildActiveWeeks`)
  takes, per week, that week's dynamic-latest-gen tasks plus the deterministic
  `isDefaultTask` outreach dated in it. The gp-api weekly digest mirrors that
  active-week set (dynamic + text/robocall outreach, not the setup checklist), so
  keep the two in sync or the page and the email disagree.
- **Work done through a task's button closes the task.** `taskAction` puts
  the task's id on the flow's URL (`trackerTaskId` + `phase`), each flow
  sends it with the record it creates, and gp-api ticks the task once that
  outreach is scheduled (see `gp-api/src/campaigns/campaignTracker`). Work
  started from the hub carries no task id and closes nothing; matching it to
  a task by channel was rejected, because it would close a task the
  candidate never opened. Outreach tasks (an action and no own link) and the
  story task, which the server ticks however the story gets finished, offer
  no "Mark done" or "Mark not done" on the card or the row. A task whose
  outreach went out from the hub stays open until the candidate skips it;
  closing it from the hub is a gp-api follow-up.
- **Text tasks after the texting cutoff.** gp-api swaps open text sends for
  robocalls once `smsCompliance` is `'closed'`, so none should reach the
  page. One that still does (no own link, not done) keeps no way into the
  text flow: the next-task card shows its "Send a text" button disabled with
  `SMS_CUTOFF_COPY.closedReason` on hover, the row drops the action from its
  menu and shows "Texting closed" with the reason on hover, and the legacy
  row disables "Start outreach" the same way. The legacy Home list
  (`campaign-manager/CampaignManagerTasks.tsx`) disables the card's "Start
  outreach" the same way, through `TaskCard`'s `ctaDisabledReason`.
- **The free robocall offer has ended.** It closed with the Nov 3, 2026
  general, so `useRobocallFreeOffer` always answers no offer without asking
  gp-api, and none of the offer handling below ever applies. While the offer
  was live, its plan task (found by its link, `isFreeOfferTaskHref`) led the
  next-task card whenever it was open, due and not Not for me, with the
  shared `FreeOfferLabel`, the offer's tint (`FREE_OFFER_CARD_CLASS`), the
  `FREE_OFFER_CTA` button and no Mark done. That code stays until the
  experiment's readout decides how it ends.
- **The election result question leads Home's deck.** While the campaign
  manager chat's `electionResult.pending` holds, the manager surface draws
  `campaign-manager/ElectionResultHomeCard` as the front card, the tasks as
  the layers behind, even with no plan yet. See
  `app/dashboard/election-result/AGENTS.md`.
- **A row's link label comes from its own `cta`, falling back to "Open".**
  Only the story task sets `cta` today ("Add your story"); the manager's task
  list prefers the same column.
- **Phase status has two axes.** `done` = every task in the phase completed;
  "happening now" (active) is date-driven (the first non-empty phase still in
  play). Empty intermediate phases are skipped so they can't strand a later
  populated phase as `upcoming`.
- **Every phase renders all its tasks as one list.** No progressive-reveal
  cap (the weekly digest is what caps at 3). The Active phase is built by
  `buildActiveWeeks`, which buckets every active task (all generations, not
  just `max(week)`) into Monday-Sunday weeks and flags the week containing
  today. The weeks still decide the next task and the finished week; the list
  starts at last week (older generations stay out, since each weekly run
  supersedes the one before) and shows everything ahead. GOTV is the one gated phase: hidden behind a window message until
  the election is within 30 days. Both the list's span and the GOTV gate are
  deterministic here, not in the agent.
- **The section renders only from persisted rows.** `CampaignPlanView` renders
  it for every campaign; there is no client-catalog fallback and no story gate
  upstream. When the fetch settles with no rows the section shows a "setting up
  your tracker" state (bootstrap in flight).
- **Head start.** Once this week has no open task, the next-step card offers
  next week's: `buildTrackerStrategy`'s `headStartWeek` marks next week's
  first open task `isNext`, in the plan's list as on the card. The choice
  lives in the browser (`useHeadStartWeek`, shared by the card and the list)
  and only counts for next week, so it expires when the calendar gets there.
- **Skipping is saved on the server.** The next task's Skip (on the card and
  its row), every other open row's menu, and the API (`useSetTrackerTaskAside`, optimistic like
  completion) offer "Show in 3 days", which moves the task's date three days
  out; the plan list still shows it, but it can't be the next task (or join
  Home's deck, or count toward "Get a head start") until that date, and "Not for me", which
  sets it aside until "Bring it back" in its menu. Tasks dated by fact (the
  Election admin dates, Election Day) can't be put off, and ballot access
  can't be Not for me; the rules live in contracts' `TrackerTaskSkip.ts`,
  shared with gp-api. `buildTrackerStrategy` never makes a not-for-me or put-off task
  the next one (`canBeNext`).
- **The due date moves the task.** On an open task (plan row or Home's card)
  the date is a link-blue button (`TaskDueDate`) at every urgency, so it reads
  as tappable; the words carry how close or late it is. It opens "When do you
  want to schedule it?", a calendar from today (2 days out for a text or
  robocall, the send flow's 48 hours) to Election Day, and saves through
  `useRescheduleTrackerTask` (optimistic, rolled back on a failed save, which
  keeps the picker open with a line saying so). Tasks dated by the election
  (`canPutOffTask` false) keep the plain line. Home toasts where a moved task
  went (`onTaskMoved`). Menus keep Show in 3 days as is.
- **A row's date line is its status line.** Open tasks show when they're due
  (orange and in words when soon or overdue); a done task says Done (check
  icon), a set-aside one Not for me (circle-slash icon), both in the same
  muted gray as their titles. Titles go muted, never struck through. Every
  task shows its date, and any open task past it reads as overdue.
- **Open work first.** `compareTasks` sorts open tasks by date, then done and
  not-for-me tasks by date, in every phase and week. The order comes from a
  task's state, not its history, so marking one undone or bringing it back
  returns it to its date's place.
- **New tasks are announced, not waited for.** Personalized tasks land in the
  background (minutes after onboarding, then weekly), so the plan shows no
  spinner for them. `useNewTrackerTasks` (on Home and the plan) remembers per
  campaign which task ids this browser already knew, toasts what was added
  ("Added to your plan: …", with "See in plan" from Home), and the plan marks
  those rows New for one visit. A campaign's first read seeds silently.
- **Completion is optimistic.** `useToggleTrackerTaskComplete` writes the
  row's `completed` into the cache before the request lands (rolled back on
  error), so the next-step card can bring the next task forward the moment
  the done one leaves instead of showing it again until the refetch.
- **Non-prod "Generate tasks" override.** `CampaignStrategySection` renders a
  `{!IS_PROD}` button (from `appEnv`) that hits `POST
/v1/campaigns/tracker-tasks/generate` (gp-api 404s it in prod). It exists
  because the weekly generation cron runs in prod only, so dev/qa never generate
  on their own. `useGenerateTrackerTasks` owns the polling: a manual run _appends_
  a new generation (a higher dynamic `max(week)`) rather than emptying the list,
  so `isTrackerGenerating` can't see it — the hook captures the pre-dispatch
  generation as a baseline, reports `isGenerating` until a dynamic row past that
  baseline lands, and fast-polls (`POLL_INTERVAL_MS`) meanwhile.
  Note the run is async (a CAP dispatch); on localhost the agent infra usually
  isn't running, so nothing lands — this is primarily a deployed dev/qa affordance.

## Gotchas

- **Date strings come in two shapes, always parse as LOCAL midnight.** The
  catalog fallback emits date-only (`2026-07-11`); the tracker/API emits full ISO
  at UTC midnight (`2026-07-11T00:00:00.000Z`). Both `formatTaskDate` (the chip)
  and `buildActiveWeeks` (`localMidnight`) slice to the date portion before the
  Safari-safe dash->slash parse. This is not just Safari-safety: a raw
  `new Date(isoUtc)` is UTC midnight, which in US timezones is the _previous_ day
  locally, so `buildActiveWeeks` would bucket a task into the wrong calendar week
  (and disagree with its own date chip). Keep any new date parsing tolerant of
  both shapes and anchored to local midnight.
- `useTrackerTasks` can't tell "generation failed/never-dispatched" from "still
  generating" (no backend signal yet); the fast-poll budget caps the cost, but
  the "setting up" spinner can still persist for a campaign whose dispatch
  genuinely no-ops (e.g. missing raceId/clerkId/name). A backend
  generation-status signal (+ a UI timeout) is the real fix and remains a
  follow-up.
- **There is no `loading.tsx` in the `campaign-plan/` route segment** (removed on
  purpose). It rendered a bare full-screen `RouteLoading` with no dashboard
  shell, so every tab click flashed the whole page — including the sidebar — into
  a spinner, unlike the other dashboard tabs. Without it the App Router keeps the
  current page (sidebar and all) mounted during the `force-dynamic` server
  round-trip and swaps only the content, matching the other tabs. Don't
  reintroduce a segment `loading.tsx` here unless it renders inside
  `DashboardLayout`.
