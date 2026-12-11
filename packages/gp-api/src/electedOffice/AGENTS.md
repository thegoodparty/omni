# electedOffice

An elected official's seat in Serve. Each `ElectedOffice` owns an
`eo-<id>` organization (`organizationSlug`); deleting that org cascades the
office and everything either of them owns.

| File                                  | What                                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `services/electedOffice.service.ts`   | `create` (idempotent per user and per campaign, non-overlapping terms) and `update`            |
| `services/winOffice.service.ts`       | Dormant offices for wins, offices prepared ahead of a result, the daily sweep                  |
| `util/winOffice.util.ts`              | `campaignWinState`: what a campaign's result says and which source said it; `canPrepareOffice` |
| `util/electedOffice.util.ts`          | `isPreparedOffice`: the one predicate for "prepared, so invisible"; `deriveIsActive`           |
| `services/winTerm.service.ts`         | A winner's term from their BallotReady office-holder record                                    |
| `services/crmOfficeHolder.service.ts` | HubSpot Office Holder sync on every office write                                               |
| `electedOffice.controller.ts`         | `/v1/elected-office`; `PUT /:id` with `onboardingCompletedAt` is the pledge                    |

## Dormant until the pledge

An office with `onboardingCompletedAt` null is dormant: no recurring Serve
refreshes or briefings, no dashboard redirect except the Pro winner's, and it
never leads the org list. `create` fires the full signup dispatches (meeting
schedule, community issues, ordinance sourcing) for an office created
onboarded; `update` fires them when a write sets `onboardingCompletedAt` for
the first time. Recent ever-Pro campaigns get quiet research earlier, as
below. The meeting schedule dispatcher skips an office with an in-flight run
or a usable answer, including an explicit `not_found`. A completed run that
left an unusable result does not prevent a retry.

## What the pledge needs of the term

`PUT /:id` refuses `onboardingCompletedAt` on an office with no `campaignId`
unless it has both term dates. A win office (`campaignId` set) that finishes
from the warm welcome, so with `onboardingStep: 'warm-recap'`
(`WARM_WELCOME_DONE_STEP`), finishes with whatever term it has, because the
welcome has no term step
(`docs/adr/2026-11-25-a-win-office-finishes-without-term-dates.md`). A win
office finishing from the stepper still needs both dates, which the stepper
collects. Nothing
fills a term in for them: no term is worked out from a first meeting date, an
election date or the seat's term length. The only prefill is the winner's own
BallotReady office-holder record (`WinTermService.forWinner`), and that is
not confirmed either.

**The holder confirms the term.** `termConfirmed: true` on `PUT /:id` stamps
`termConfirmedAt`; it needs both dates, in the body or stored, and is refused
from an M2M token. The webapp's `ElectedOfficeTermDatesModalController` asks
every winner who finished the warm welcome until that stamp is set, with the
BallotReady dates filled in when there are any, and asks any finished office
missing a date. The term decides when someone is up for re-election and when
they have left office, so it is never set without the holder saying so.

A win office that finished the welcome with no end date reads as held:
`deriveIsActive` (the
API's `isActive`) and `isHeldOffice` (the org list's `status`, the order of
`sortOrganizations`, and `EligibilityService`) all go through the same
predicate. `sortOrganizations` still does not lead with an office whose
`termStartDate` is ahead.

## Writes only the holder makes

`onboardingCompletedAt`, `selfReported`, `onboardingStep`,
`briefingTextReminder` and `termConfirmed` are refused from an M2M token. `briefingTextReminder`
(a boolean on `PUT /:id`) is the holder's yes to one text when their first
Meeting Briefing is ready: true stamps `briefingTextReminderAt` and keeps the
first stamp, false clears it. The text itself is HubSpot's
(`src/meetings/AGENTS.md` § The text reminder).

## Every win gets one office

`WinOfficeService` gives every won campaign one office linked by
`campaignId`, shaped like the Pro handoff: the campaign org's position, the
party mapped to Serve's values, `onboardingStep: 'confirm'`, and the
BallotReady term when there is one. `campaignWinState` decides, in this
order: `didWin`, then `details.wonGeneral`, then
`data.hubSpotUpdates.election_results`. HubSpot's value names no race, so
with an election date still ahead (a candidate running again, whose own
result was cleared) it is ignored and the campaign has no win.

| Source    | Where                                                                          | `winSource`     |
| --------- | ------------------------------------------------------------------------------ | --------------- |
| Candidate | `PUT /v1/campaigns/mine` (`wonGeneral`), Pro handoff `POST /v1/elected-office` | `self_reported` |
| Staff     | `PUT /v1/admin/campaigns/:id` (`didWin`), M2M `PUT /v1/campaigns/:id`          | `staff`         |
| DDHQ      | Written to Postgres by `gp-data-platform`; found by the daily sweep            | `ddhq`          |

Whoever records a win can send the winner's own vote count with it:
`campaign.votes_received`, a nullable integer beside `did_win`
(`docs/adr/2026-11-25-a-winners-vote-count-lives-on-the-campaign.md`).
`gp-data-platform` writes it in the same statement as `did_win`; the M2M
`PUT /v1/campaigns/:id` takes it as `votesReceived`. A result with no count
leaves it null, and a new race clears it with `didWin`. `GET
/v1/elected-office/current` and `/mine` return it as `votesReceived` from the
office's linked campaign; no user route writes it.

The in-app paths call `reconcile` right after the write; the daily sweep
(the `winOfficeSweep` pg-boss schedule, 11:19 UTC) catches everything else
and is the backfill. It sends one `winOfficeSync` job per campaign in any of
three states: a win with no office, an ever-Pro campaign with no result in
the prepare window (below), and a dormant win office whose campaign now
reads lost or is running again. When research is enabled, it also rechecks
unfinished offices for 30 days after the election, even if the office row
already exists. Nothing is capped per run — the
`winOfficeSync` queue's `maxConcurrent` (3, for HubSpot's rate limit) is what
paces the creates and their Office Holder syncs. Test-mode orgs and demo
campaigns are skipped, and so are ever-Pro wins (`campaignWasEverPro` in
`@goodparty_org/contracts`, mirrored in the sweep's SQL) whose election is
over a year old: an ever-Pro winner's unfinished office redirects them to
Serve onboarding on every dashboard visit, and the backfill must not start
that for long-past winners.
`win_source` is set on a fresh create, so a lead's office that a win links
keeps it null and is never deleted for a loss; a `pending` office is the one
exception, becoming the winning source when the result lands.

## Prepared ahead of a result

Most users never get a DDHQ result in time, and an office created at "I won"
is too late to have found the meeting schedule. So `WinOfficeService.prepare`
builds one early: an ever-Pro campaign whose election date has passed no more
than 30 days ago (`PREPARE_WINDOW_DAYS`) and has no result on record yet gets
an office shaped exactly like a win office, with `winSource: pending`. The daily sweep checks
prepared offices and unfinished confirmed ever-Pro wins in that same 30-day
window for missing meeting schedules, ordinances, and welcome cards
(`ElectedOfficeService.dispatchForPrepared`). This runs only with
`MEETINGS_AUTOMATION_ENABLED`. A failed dispatch retries the campaign job;
the next sweep checks again even if the last run failed after the office was
saved. The card search has its own job, `communityIssueWelcomeResearch`,
keyed by office org, so model latency and retries do not hold office syncs.
It saves starter rows and rates existing cards without dispatching the full
feed agents or sending the HubSpot email. Those and meeting briefings are
not part of the sweep. The browser still requests cards when onboarding
opens in case it beats the sweep.

For a past election outside the automatic window but within a year, call
`POST /v1/admin/elected-office/welcome-research/backfill` with an admin
machine token, an `electionDate` (`YYYY-MM-DD`) and a `cohort` (`prepared` or
`confirmed`).
Both the sweep and backfill count from the UTC election day.
The default `dryRun: true` counts matched unfinished ever-Pro campaigns.
`prepared` only uses pending offices that already exist. Pass `dryRun: false`
to queue one `winOfficeResearchBackfill` job per match.
The worker rechecks the campaign and fills only missing data. A saved
meeting-schedule `not_found` is already an answer and is not retried.

An office is prepared only when it is invisible to the customer surfaces:
`isPreparedOffice` (`winSource: pending` and `onboardingCompletedAt` null — the
pledge ends it) keeps it out of the org list, off `DashboardLayout`'s Serve
onboarding redirect, and out of the HubSpot Office Holder sync. `GET
/v1/elected-office/mine` reports it as `prepared` so Serve onboarding can send
its holder to `/dashboard/election-result` to report a result instead of
adopting it, and `PUT /v1/elected-office/:id` refuses the pledge on a prepared
office, so the win has to be recorded first. "I won" on that page claims this
same office (`ensureForWin` → `adoptPrepared`), and onboarding then opens it.
The sweep does not prepare for a user who already holds a term-less lead
office: `create` would adopt and campaign-link that one, which the dashboard
would then redirect.

A result resolves the prepared office, from any source. A win replaces
`pending` with the real source (`ensureForWin` on the existing office, for
`reconcile` and the sweep alike) and syncs the Office Holder record. A loss
deletes it through the withdrawn-win path below. No result leaves it as it
is, and it leaves the sweep's view once it ages past the window.

## A withdrawn win

A loss from any source, or `resetStaleElectionResults` when the candidate
runs again, deletes the office only if `winSource` is set and
`onboardingCompletedAt` is null, by deleting its `eo-<id>` org in one
transaction that locks the campaign row and then the office row. The HubSpot
Office Holder record is left in place.
