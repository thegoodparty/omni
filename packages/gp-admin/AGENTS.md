# AGENTS.md

Guidance for Claude Code and other AI agents working in `gp-admin`. Keep this file short — push detail into `README.md`.

## Project

Internal staff admin console (Next.js 16 App Router, port 3500). Talks to `gp-api` through its own typed client in `src/shared/gpApi/` (`GoodPartyClient`, one resource class per gp-api surface), authenticated with gp-admin's Vercel OIDC token (see "gp-api auth" below). Access is gated by Clerk **Organizations** (Development / Production) — a single deployment targets both environments via org switch. Roles: `org:admin`, `org:sales`, `org:read_only`. See `README.md` for the auth/role/permission tables and E2E test-user setup.

## Commands (most-used first)

```bash
npm run dev              # next dev -p 3500 --turbopack
npm run build            # next typegen + tsc --noEmit (TS 7) + next build
npm run lint             # eslint .
npm run format           # prettier --write "**/*.{ts,tsx,md}" (mutates files — stage first)
npm run test             # vitest run
npm run test:watch       # watch mode
npm run test:coverage    # vitest run --coverage
npm run test:e2e         # playwright test (needs Clerk test-user env vars — see README.md)
```

`gp-admin` imports `@goodparty_org/contracts`, an in-tree workspace package — build it (`npm run build -w packages/contracts`) when contracts source changes. To call a new gp-api endpoint, add a method to the matching resource in `src/shared/gpApi/resources/` (or a new resource registered in `GoodPartyClient.ts`), typed with the contracts schema, and call it through `gpAction` (`src/shared/util/gpClient.util.ts`).

## gp-api auth

`GoodPartyClient` sends the deployment's Vercel OIDC token from `getVercelOidcToken()` (`@vercel/oidc`, default audience) as the Bearer token, fetched for every request and never cached. With no token, building the client throws an error that names the fix. Locally, run `vercel link` and `vercel env pull` in `packages/gp-admin`: that writes `.env.local` from the Vercel Development environment, including `VERCEL_OIDC_TOKEN`. Dev gp-api accepts that `development` token. A local gp-api accepts it only once its `.env` lists `prj_ZT7POAebSPy3jFf2u0xKIUZTQpcT:development` in `VERCEL_OIDC_ADMIN_PROJECTS`.

Prod gp-api accepts only gp-admin's `production` deployment token, so a preview or local build gets a 401/403 on the Production org. `gpAction` tags a 401/403 with the `GP_API_ACCESS_DENIED` digest, and `src/app/dashboard/error.tsx` and `describeActionFailure` turn it into "switch to Development" instead of the crash page. Tokens are only read in server actions and server components; never import the client from a client component.

## Users list filters

The users list (`src/app/dashboard/users/`) filters by Pro status (`pro_status`) and user type (`user_type`), and shows each row's plan and user types. gp-api's M2M `GET /v1/users` does both: it takes `proStatus` and `userType` and returns `plan` and `userTypes` on every row, worked out by the same rules as the filters (`src/users/util/userSegments.util.ts`; values in contracts `users/UserSegments.ts`). Never work either out here. A user has one plan (Team over New Pro over Legacy Pro; Legacy Pro is any active Pro without a paid Pro or Team purchase, comps included) and any number of user types; a campaign with no election date, or an office with no term end or a pending win, gives none.

## 10DLC widget on the user page

`users/[id]/components/CvPinStatus.tsx` shows the Pro campaign's 10DLC stage and its SMS texting window (`smsCompliance`, `smsCutoffDate`, `generalElectionDate` from the admin compliance-state response). gp-api computes the window (`smsComplianceWindow` in `eligibility.util.ts`); never redo the date math here. A wrong cutoff is fixed by editing the campaign's election date.

## Custom office badge on the user's campaign list

`users/[id]/campaign/components/CampaignListTable.tsx` badges a Position as "Custom" when the candidate typed the office in instead of picking it from BallotReady. gp-api's M2M `GET /v1/campaigns/list` sets `positionSource` from the organization: `positionId` means `ballotready` even when staff renamed it, otherwise a `customPositionName` means `custom`. Candidate-facing reads never carry the field.

## Election result prompt on the campaign form

`users/[id]/edit/components/CampaignForm.tsx` asks staff whether to clear the last election's result when they move the election date to an upcoming one on a campaign that has one (`didWin`, `primaryResult` or `details.wonGeneral`). The answer goes to gp-api's M2M `PUT /v1/campaigns/:id` as `resetElectionResults`, and gp-api decides from it. No prompt when staff change the result in the same save. Rules: gp-api `src/payments/AGENTS.md`, "Purchase error 400 `NO_ACTIVE_CAMPAIGN`".

## Public profile card on the user page

`users/[id]/components/PublicProfileCard.tsx` shows which `/people` page the
account is linked to. When it isn't linked, staff with `write_users` get "Link
to public profile": they paste the page's link, confirm the user and the person,
and it calls `POST /v1/person-profiles/links`. That's the fix for a candidate
stuck on "still setting up your official record" because their person record
also holds a duplicate or deleted account. It never moves an existing link;
gp-api refuses that, and a person held by another user, with a message the
dialog shows as-is.

## Changing a user's email

"Change" next to the email on the user page (`users/[id]/components/ChangeEmailDialog.tsx`, `write_users`) calls gp-api's M2M `PUT /v1/users/:id/email`, which moves Clerk, the database and the HubSpot contact together, and keeps the old address on the contact as a secondary email. The edit form's email field stays read-only. When HubSpot already has another contact with the address, the dialog links both contacts so staff can merge them in HubSpot.

## Server action errors

A server action that throws reaches the browser with a redacted message in
prod. So when a staff member must read the failure (a toast), the action must
**return** the error (`{ error: string | null }`, message via
`extractApiErrorMessage`) instead of throwing; `resendCvPin` is the reference.
Client-side catches around action calls use `describeActionFailure`, which
turns deploy-skew transport failures ("Failed to find Server Action") into a
refresh hint.

## Verify

Reproduce the CI **Validate (gp-admin)** job (`.github/workflows/gp-admin.yml`) before opening a PR. CI builds the in-tree contracts first because gp-admin consumes them. From the repo root:

```bash
npm run build -w packages/contracts        # build the in-tree contracts gp-admin imports
npm run lint -w packages/gp-admin          # eslint .
npm run test:coverage -w packages/gp-admin # vitest run --coverage
```

## Jobs page

`src/app/dashboard/jobs/` queues the gp-api jobs marked `dispatchable` (gp-api `src/jobs/AGENTS.md` § Dispatchable jobs). The list and the form both come from gp-api: `GET /admin/jobs` returns each name with its payload schema as JSON Schema, and `schemaForm.ts` turns that into fields (a select for an enum, a date input for `format: 'date'`, a JSON text box for anything it does not otherwise understand) and back into a typed payload. Queueing one `POST`s `{ data }` to `/admin/jobs/:name`. There is nothing to add here when a new backfill ships: mark it `dispatchable` in the gp-api registry and it appears. `org:admin` only, and the page is read-only apart from the dispatch, because a dispatch skips whatever normally sends that job.

## Job dead letters page

`src/app/dashboard/job-dead-letters/` is staff recovery for pg-boss dead letters (gp-api `/admin/job-dead-letters`, reason and invariants in gp-api `src/jobs/AGENTS.md` § Dead letters). `org:admin` only — both the page and the gp-api guard, because a re-drive runs the job again and may re-send whatever it sends. The list shows the queue each job failed on, its last error, retries spent and when it died, filtered by a source queue dropdown that applies on change; the detail page shows the payload and last error. Re-drive and delete are confirm dialogs, and rows are multi-selectable for bulk re-drive or delete, which loop gp-api's one-job endpoints and report how many finished if one fails. The queue a re-drive goes back to is the dead letter's own recorded source queue, never one staff type, and a dead letter with none is listed read-only with the button disabled. gp-api answers 404 for a dead letter that is already gone and 409 when the source queue no longer exists or still holds a job under the same key; the dialog shows the message rather than letting it throw.

An agent that allows reopening failed runs resumes from its saved work on redrive. If reopening is disabled for that agent, the page shows a conflict and keeps the dead letter for product-specific recovery.

## Outreach results: the day a text went out

The results page for a text send (`outreach-results/sms/<id>`) has a "When did this text go out?" card (`components/SendDateCorrection.tsx`), `org:admin` only like the upload. Fulfilment can text before the scheduled day, so gp-api keeps the real day in `sentOn`, filled from a results file's earliest outbound row; staff set it here when the file can't. Saving calls gp-api's M2M `PUT /outreach/admin/results/sms/:id/send-date` with their email as `correctedBy`, through `correctSendDate`, which returns refusals as data. The picker starts on `sentOn`, else the scheduled day, so staff can confirm the scheduled day too. Rules: gp-api `src/outreach/docs/text-delivery.md`, "The day a text went out". The card shows only when the target response carries `sendDate`, which gp-api leaves null for a Win send, a civic panel wave or a send not handed off. It warns, without blocking, when the day is after the first reply or still to come on a text with replies. A send Scale to Win's API recorded going out (`senderRecorded`) shows that day read-only, with no picker.

## Email sends page

`src/app/dashboard/email-sends/` lists paused email sends (gp-api `/admin/outreach/email`, keyed on the Outreach id) with SES's bounce and complaint rates since the last resume, and a Results column of the send's recorded counts (sent, delivered, bounced, marked as spam, opened (approximate), clicked). Resume and Cancel are `org:admin` only; Resume is hidden for `ses_tenant`, which only AWS can clear.

## SMS console: replace Peerly job

`src/app/dashboard/sms-outreach/` is the CAS approval console for Win p2p texts (gp-api `/outreach/admin/sms`). The detail page's "Replace Peerly job" (`org:admin` only) opens a two-step dialog: pick a mode and a reason (fixed choices from contracts `SMS_JOB_REPLACE_REASON_LABELS`, "Other" takes text), then a confirm step that restates what will happen. "Replace job" (not offered once the send went out) takes a new send day; gp-api cancels the current Peerly job, makes a new one on the same list and puts the campaign back under Awaiting review, so CAS approves it again to book canvassers. "Link a job from Peerly" takes the id of a job CAS already made there; gp-api checks it and repoints the campaign, carrying over a booking made in Peerly. No money moves. The rules are in gp-api `src/outreach/docs/controllers.md`.

## SMS console: Approve and a passed send day

`components/ApproveDenyActions.tsx` disables Approve when the row's send day is before today in Eastern — gp-api's approve guard refuses that date anyway, so the console must not offer the click. The day is `scheduledLocalDate`, else the Eastern day of `sendAt`; with neither, Approve is disabled too. Deny and Edit date stay live, so the row is still decidable and "set a new date" is one click away. A send dated today keeps Approve live all day: gp-api refuses it once that day's window has closed (21:00 in the send's zone), and `approveSms` returns that refusal as data so the toast shows it.

## Agent runs

`src/app/dashboard/background-agent-runs/` (nav "Agent Run") is gp-api's own
`AgentRun` table (`src/agents`), the only agent-run surface here. Its list
filters on agent name, status, organization slug and a created range, and its
detail page shows status, input, the artifact JSON, the error and the message
transcript by role, with each tool call and result collapsed. No cost column
anywhere on that page: no cost is stored, only tokens on the assistant rows.
The client resource is `AdminBackgroundAgentRunsResource` over gp-api
`/admin/background-agent-runs`, behind `read_agent_runs`.

The page is read-only except for one retry: a `failed` `compliance_setup` run
shows "Retry compliance run" on its detail page to staff with
`write_agent_runs`. It reads the campaign id out of the run's `input` and calls
gp-api's campaign-scoped `retryComplianceRun`, then navigates to the new run.
The action returns its error instead of throwing so the toast can show gp-api's
refusal. In preview only, a route-not-found response from that route becomes a
message pointing staff at the hold override or filing edit, which resubmit
without it; a real missing-run 404 stays an error.

The campaign page's filing-hold resubmit calls the same campaign-scoped route
and keeps its own preview fallback: on a route-not-found response it looks up
the latest failed native `compliance_setup` run for the campaign and retries
that. A missing run or filing never triggers the fallback.

Archived runs have no page here. A run that only exists in
`staff_agent_history.archived_run` cannot be opened or retried from gp-admin;
the 10DLC status page says so on the row rather than linking to a 404.

## Stripe links on the user and campaign pages

The user page's Metadata card links `metaData.customerId` to the Stripe
dashboard: live for the Production org, `/test` for Development, since dev
gp-api runs on the test key (`shared/util/stripeDashboard.util.ts`). The
campaign page's Payments card (`users/[id]/components/CampaignPaymentsCard.tsx`)
lists gp-api's M2M `GET /admin/campaigns/:id/payments` through
`campaigns/paymentActions.ts`, which returns errors instead of throwing so a
Stripe 502 shows in the card, not as the error page. Each payment links by its
own `livemode`. Which payments carry the campaign id: gp-api
`src/payments/AGENTS.md` § Customers and campaign linkage.

## Plan card on the campaign page

`users/[id]/components/PlanCard.tsx` shows the campaign's plan, "Good through" and outreach credit, with Change plan, Set end date and Refund. They call gp-api's M2M `POST /admin/campaigns/:id/plan`, `/plan/extend` and `/plan/refund` through `campaigns/planActions.ts`, which returns errors instead of throwing so staff can read the 409 `ACTIVE_SUBSCRIPTION` ("cancel the Stripe subscription first"). "Good through" is `planEndsAt` from M2M `GET /campaigns/:id`; never redo that date math here. No gp-admin path writes `isPro`; gp-api derives it from the plan. The refund dialog loads M2M `GET /admin/campaigns/:id/plan/refund-eligibility` (`getRefundEligibility`) when it opens, shows days since purchase and whether outreach was sent, and disables Refund with the reason when it is not refundable. gp-api computes that read and the refund's own `eligibility` in one method, so never recompute either here.
