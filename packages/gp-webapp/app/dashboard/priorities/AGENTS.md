# app/dashboard/priorities/

The Serve Priorities tab: where an elected official holds what they want to get
done this term, and where they open one to work it forward. Gated by
`serveAccess()` and by the `serve-priorities` flag.

## Files

| File                             | Role                                                                                                                             |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `layout.tsx`                     | The flag gate for the whole segment. Flag off redirects to Chief of Staff                                                        |
| `page.tsx`                       | The list. Priorities are required; the issue feed is best-effort so a feed miss cannot blank the page                            |
| `components/PrioritiesHub.tsx`   | The list: lane chips, rows, archive, and the community-issue seed lane below. The add form opens the new priority's conversation |
| `components/AddPriorityForm.tsx` | Inline create, opened by the header button                                                                                       |
| `data/priorities-api.ts`         | List, create, update, archive, prioritize-an-issue and dismiss-an-issue, all through `gpApi/typed-request`                       |
| `priorityFormCopy.ts`            | The add form's questions and limits, shared with Serve onboarding's priorities step                                              |

`[priorityId]/` is the detail view and carries its own doc. In the community
issue seed lane, the info button opens the source links for a sourced starter
issue without opening or changing the priority.

## The flag

`serve-priorities`, wrapped in `@shared/experiments/servePrioritiesFlag`. Two
readers, and they have to stay together:

- `layout.tsx` resolves it server-side (`getFlagVariants`) so a flag-off user is
  redirected before the priorities and community-issues reads below ever run.
- `DashboardMenu.tsx` reads the hook with `trackExposure=false` and passes the
  result into `getDashboardMenuItems`, which is where the nav item is inserted.
  The page is the treatment surface; the sidebar item is not.

Removing the flag means deleting the layout, the wrapper hook, and the third
argument to `getDashboardMenuItems`.

## The row

Each row is one priority, and it carries four things in this order: rank, what
it is, what to do next, and where it has got to.

- **Rank is display order of what the API returns.** `Priority` has no `rank`
  column, so there is no reorder control; the first three rows carry the top-N
  marker, and only when no lane filter is on.
- **`nextAction` renders under the title when it is there, and nothing renders
  when it is not.** A row with no next action reads as a row with no next
  action. A stand-in line ("No next action yet") is a row of furniture on every
  priority the agent has not reached yet, and it trains the eye to skip the one
  line on the page worth reading.
- **The step badge comes from `PRIORITY_STEP_LABELS`**, never a local copy of
  the seven names. `currentStep` arrives as a plain string, so it is narrowed
  against `PRIORITY_STEP_IDS` rather than indexed blind: an id this build does
  not know reads as nothing. `currentStep: null` means every step is settled,
  and the badge reads **Plan ready**. The last of the seven steps is "The
  plan", so that is what finishing means, and "Settled" is already the name of
  a per-step state in the rail.
  A priority the agent has never worked has no status yet, and gp-api reads
  it as on the first step (`currentStepOf`), so a new one never says Plan
  ready.
- **Results in.** With `serve-citizen-panels` on, the list carries each
  priority's `answers` (people who answered its outreach, the read status's
  count). Once that is above 0 and the step is still before The path, the
  badge reads **Results in** in place of the step: the agent moves its step
  only on its next turn, and the answers are the news until then. The
  priority page's rail says the same on its active step, from the same
  count (`[priorityId]/AGENTS.md`).
- **The list re-reads itself on mount.** Back renders this page from Next's
  router cache, as it was first loaded, so a priority added since would be
  missing and the row in its place would open an older one. A change made on
  the page before the read lands wins over it.
- **Below `sm` the step chip sits under the title.** Beside the title it left
  it a few letters wide on a phone, so there it drops under it and the title
  and next action get two lines each. From `sm` up the row is one line, the
  chip on the right.
- **Rows carry no lane badge.** Where a priority came from is a filter chip
  above the list, not a label on each row.
- **Archive is per row and takes one click.** gp-api soft-archives, so the
  record survives; the row leaves the list.

## The seed lane

"What your community is raising" shows up to four `top_community` issues the
official has neither prioritized nor dismissed. **Make this a priority** adds
the issue to the list and stays on the page, so an official can pick up
several before working any of them; they open one from its row. Archiving
that priority offers the issue again, and picking it again brings the same
priority back. **Dismiss** takes one click and stamps `dismissedAt` on the
issue (`POST /v1/community-issues/:id/dismiss`), so the next issue moves up. Officials asked for it because the lane kept
offering issues they had already tackled or had decided were not theirs. The
same dismissal hides the issue on the Community Issues pages, which carry
their own Dismiss on the issue detail page. It fires
`Community Issues - Issue Dismissed` with `source: priorities`.

## Analytics

Everything fires under `Priorities -`. The browser fires what only it sees:
`List Viewed` (with per-lane counts), `Priority Viewed` (with the step it
opened on, whether the thread is new, its `entry` and the read it opened
with: `readStatus` waiting or good, `groupsHeard` of `groupsTotal`),
`Get Answers Clicked` (`source` strip, rail or results_page, only when the
turn is actually queued, with `readStatus` and `groupsShort`) and
`Outreach Proposed` (each proposal card the agent draws live: `round` one or
follow_up, `sampleSize`, `targetGroup` main, contrast, unreached_areas or
everyone, `channel` text, door or call; never a report back or a social
post). What the official types or picks in a
clarify card is `AI Chat - Message Sent` (`shared/agent-chat/chatAnalytics.ts`);
the hidden kickoff, sent markers and Get answers turn never fire it.
`Results Viewed` fires on the results page with `heldBack` (always false:
nothing is held back) and `readStatus` (the read's status, snake case,
`readStatusProperty.ts`), `answersFloor`, `groupsHeard` of `groupsTotal`,
and `themes` (how many). A
priority card's outreach carries `launchSource` on the `Outreach -` events:
`expand_panel` when the card answers a Get answers turn (read from the user
turn before it, so it survives a reload), `priorities` otherwise. Creates,
archives, step moves, check moves and `Plan Completed` are server truth and
fire from gp-api (`EVENTS.Priorities` in `segment.types.ts`), because the Chief
of Staff and Community Issues create and archive too, and only the agent's
tool calls and real sends move a step or a check. Do not fire those here.

## Lane names are Serve names

`PrioritySource.win_import` is a position the official carried over from when
they ran. The lane reads **From your platform**, not "From your campaign": a
sitting official has an office and a term, and no campaign
(`docs/product-vocabulary.md`). The filter chips read their names from
`SOURCE_META`.

## Chrome comes from Ordinances

This feature deliberately wears the ordinance list's clothes so the two Serve
workflows feel like one product: a header with a caption and a pill CTA on the
right, a row of tally chips, then one bordered card of `divide-y` rows, with a
secondary seed section below. The chips tally lanes (`PrioritySource`) where
ordinances tally statuses.

## Adding it to the nav is four edits, not one

`shared/DashboardMenu.tsx` (the item and its flag argument),
`NAV_LABELS`/`NAV_HEADER_ICONS` in `shared/navLabels.ts`, `MOBILE_PAGE_TITLES`
in `shared/DashboardLayout.tsx`, and `SERVE_ROUTE_PREFIXES` in
`shared/serveRoutes.ts`. The route prefix is what makes the post-auth org
switch land a user back here instead of on the Chief of Staff home. The
directory is also listed in `scripts/serveVocabulary.ts` `SERVE_ONLY_DIRS`, so
every string in here is checked as Serve copy.
