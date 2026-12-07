# tcrCompliance/

TCR / 10DLC compliance registration — the gp-api home of the **agentic
`compliance_setup` flow**. A `TcrCompliance` row is the per-campaign record of a 10DLC
brand/campaign registration with Peerly so the candidate can send SMS. This dir owns
both the legacy synchronous `create()` path and the agentic flow that the Pro upgrade
wizard and the `compliance_setup` agent drive through the same endpoints.

Frontend counterpart (the pre-payment wizard that calls these endpoints):
`packages/gp-webapp/app/dashboard/pro-upgrade/CLAUDE.md`.

## Two callers, same endpoints (the Phase 1 contract)

Both the candidate-facing **Pro upgrade wizard** and the **`compliance_setup` agent**
(running in gp-ai, reaching gp-api through the broker) hit the _same_ routes —
there are no agent-only endpoints. The `@McpTool`-decorated methods are what the agent
calls; the wizard calls the same controller methods over HTTP.

| Route                                                                                   | Method                                                           | Caller(s)                    | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /campaigns/tcr-compliance/agentic`                                                | `createAgentic`                                                  | Wizard (filing-details step) | Persist EIN + committee + filing details, create the `TcrCompliance` row, and **conditionally** dispatch the agent. Address one-of: a Google-resolved `placeId`+`formattedAddress` pair (persisted onto the campaign) or a structured `manualAddress` (persisted onto the record's `filing_address_*` columns with a composed `postalAddress`; the campaign address is left untouched).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /campaigns/tcr-compliance/mine/compliance-state`                                   | `findStateForCampaign` (`@McpTool`)                              | Agent                        | Canonical pipeline state across Campaign/Website/Domain/TcrCompliance. Agent calls this first each run to decide which steps to skip.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /campaigns/tcr-compliance/submit-to-peerly`                                       | `submitToPeerlyForAgent` (`@McpTool`)                            | Agent                        | Submit the registration to Peerly (Identity → Profile → 10DLC Brand → CV Request). Stage-gated on `ready_to_submit`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /campaigns/tcr-compliance`                                                        | `create`                                                         | Legacy non-agentic           | Synchronous full Peerly submission (older flow).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /campaigns/tcr-compliance/:id/submit-cv-pin`                                      | —                                                                | Wizard / agent               | PIN entry → CV token → approve 10DLC brand. 422 with `errorCode: 'CAMPAIGN_VERIFY_TAX_EXEMPT_BRAND'` when Peerly refuses the CV token because TCR tagged the brand 501(c) tax-exempt (ENG-11389): no retry can succeed, support has to get the brand fixed. Logged at `warn`, but the 10DLC Slack alert still fires so support hears about it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /campaigns/tcr-compliance/admin/:campaignId/compliance-state`                      | `getComplianceStateForCampaign`                                  | gp-admin (M2M)               | Same payload as `mine/compliance-state` for any campaign (`AdminOrM2MGuard`). Backs the user-page 10DLC status/PIN widget.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /campaigns/tcr-compliance/admin/status-snapshot`                                   | `getTenDlcStatusSnapshot`                                        | gp-admin (M2M)               | Every stuck-registration bucket the nightly report renders, computed live by the same code (`Nightly10DlcReportService.collectStatusSnapshot` → `getAdminStatusSnapshot`). Backs gp-admin's 10DLC Status triage page (`/dashboard/ten-dlc-status`). Pure read — no Slack posts, no escalation claims. Includes the registry-hold DNS sweep, so the call can take seconds on a large domain fleet. Each entry carries `assignedPa` — the campaign's HubSpot company owner, read live and best-effort in `getAdminStatusSnapshot` only (one deduped read per company; any CRM failure renders null), so the nightly report path pays no HubSpot cost. One deliberate divergence from the report: the awaiting-PIN bucket is collected with `awaitingPinFloorDays: 0` (every issued PIN, so staff can resend on first report) while the Slack nudge keeps the 7d floor; `cvUnissued` keeps the 7d floor on both. The internal-alert cases (1/3a, ENG-10966) are deliberately excluded.                                                                                                                                                 |
| `POST /campaigns/tcr-compliance/admin/:campaignId/resend-cv-pin`                        | `resendCampaignVerifyPinForCampaign`                             | gp-admin (M2M)               | Staff-triggered CV PIN resend (Peerly `resend_pin`, ENG-10689). Gated on the **live** CV status being `APPROVED`: 409 once `VERIFIED` (PIN already consumed), 422 before a PIN was issued or before any Peerly identity exists. In mock mode (preview, local) it calls the Peerly mock's `resend_pin`. Returns 204. Every accepted resend fires the `CompliancePinResent` Segment event (`triggered_by: 'admin'`) so HubSpot can surface staff resend activity; failures fire nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST` / `DELETE /campaigns/tcr-compliance/admin/:campaignId/internal-testing-approval` | `grantInternalTestingApproval` / `revokeInternalTestingApproval` | gp-admin (M2M)               | Staff checkbox "treat as 10DLC approved (internal testing)". Grant creates a `TcrCompliance` row with `status: approved` + `internalTestingAt` (the same synthetic marker staff Test mode writes, `src/testMode/`) and placeholder business fields — **no Peerly identity is ever minted**, so every UI gate passes while the P2P send gate (`requirePeerlyIdentityId`) keeps real sends blocked with a testing-specific 400. Works in all envs, prod included. Only for campaign owners with `@goodparty.org` / `@test.goodparty.org` emails (400 otherwise, enforced server-side); grant 409s if a real compliance row exists, revoke 409s rather than delete one, and both are idempotent. `deriveComplianceStage` short-circuits marker rows to `tcr_approved` (no domain/website footprint). Sweeps ignore marker rows (no `submitted`/`pending` status, no Peerly identity). Returns 204.                                                                                                                                                                                                                                     |
| `POST /campaigns/tcr-compliance/admin/:campaignId/override-cv-validation`               | `overrideCvValidationForCampaign`                                | gp-admin (M2M)               | Staff override for a held CV pre-submission validation failure (ENG-10965, below) — stamps `cvValidationOverriddenAt` so a later submission attempt bypasses the gate. Scoped to the current filing data: `createAgentic` clears it the next time `filingUrl`/`candidateName` actually changes, so a re-validate is forced on new data rather than the old bypass carrying over. Returns 204. Surfaced in gp-admin's user-page 10DLC widget (`CvValidationHold` inside `CvPinStatus`) at `filing_review_hold`: the widget shows the stored failure reasons + filing-URL link (now on `ComplianceStateOutput`), and its confirm button calls this endpoint then retries the campaign's newest FAILED `compliance_setup` run (ENG-11179).                                                                                                                                                                                                                                                                                                                                                                                             |
| `PATCH /campaigns/tcr-compliance/admin/:campaignId/committee-name`                      | `updateCommitteeNameForCampaign`                                 | gp-admin (M2M)               | Staff committee rename (ENG-11169), e.g. after a filing amendment. Updates the two persisted copies in one transaction: `TcrCompliance.committeeName` (what the SMS "Paid for by" footer, `checkSmsStandards`, and Peerly submission read) and `campaign.details.campaignCommittee` (the filing-form prefill). 404 when no compliance record exists. Deliberately does NOT resubmit the Peerly brand — resubmitting a finalized identity risks re-triggering carrier review; the brand copy is carrier-facing only. Texts already composed keep the old footer (editable in the CAS SMS console). Surfaced in gp-admin's user-page 10DLC widget (`CvPinStatus`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PATCH /campaigns/tcr-compliance/admin/:campaignId/filing-url`                          | `updateFilingUrlForCampaign`                                     | gp-admin (M2M)               | Staff filing-link correction. Validates the new URL against the same guards the submit path re-applies (`submitToPeerlyFilingSchema`: host allowlist, path required, office-level FEC rules, own-site check) and, when the URL actually changes, clears the hold **and** override columns in the same write — the createAgentic-update-branch semantics; a bare `filingUrl` write leaves `cvValidationFailedAt` set and the retried run short-circuits back to FAILED. 400 on a URL CampaignVerify would reject, 404 with no compliance record, 409 once `peerlyIdentityId` is set (the URL was already consumed by CampaignVerify — a local swap would never reach them). Surfaced in gp-admin's hold widget (`CvValidationHold`) as an Edit dialog next to the filing link, and in the 10DLC status page's actions column (`BucketSection`, rows with a filing URL and no Peerly identity); the save then retries the newest FAILED `compliance_setup` run, same as the override button, so the new URL is validated fresh. The shared dialog lives in `gp-admin/src/app/dashboard/campaigns/components/EditFilingUrlAction.tsx`. |

## Staff resubmit and retry

After correcting a filing, staff can POST
`/v1/campaigns/tcr-compliance/admin/:campaignId/resubmit-agentic`. After fixing a
non-filing blocker (such as DNS), staff can POST
`/v1/campaigns/tcr-compliance/admin/:campaignId/agent-runs/:runId/retry` for the
latest failed native run of the current filing. Both use `AdminOrM2MGuard` and
return HTTP 201 with `{ status: 'queued', runId }` only when the native run, job,
and filing pointer commit. A nonexistent run ID returns 404; a non-retryable
run returns 409. Both routes refuse to retry while a Peerly submission or
another compliance run is in progress. A recent dispatch claim can block a
failed run for up to 5 minutes; check for an active run before trying again.

During rollout, the M2M `POST /v1/admin/agent-runs/:runId/retry` returns the
new native run in `ExperimentRun` shape. It uses the same retry path for native
runs, and the resubmit path for failed historical PMF compliance runs. Under
the dispatch claim, historical retries refuse if a later run completed for
that organization and campaign on either engine. The route never starts PMF
work.

The kickoff enqueue and actual dispatch, including the stranded sweep and staff
retry, require a Pro campaign with a submitted filing, no Peerly identity, no
internal testing approval, no unresolved CV validation hold and no fresh Peerly
submission claim. A paid kickoff encountering that temporary claim requeues in
the same campaign group just after the observed claim expires, preserving
`kickoffSentAt` for the SMS cutoff. At dispatch time, the requeue and release of
the current dispatch claim commit together. A newer claim is left untouched.
The agent worker rechecks eligibility before calling the model. If Pro lapses
first, the kickoff worker (or the owning agent's failure hook) clears
`kickoffSentAt` on a still-unsubmitted filing so Pro restoration can pick it up. After the model loop, the owning run can still save its outcome,
even if its own work changed the filing. This does not let it restart the model
or bypass the Pro, internal testing or replaced-filing checks.

## The key correctness change: dispatch decoupled from submission

Before Phase 3, `createAgentic` enqueued the agent kickoff immediately on submit. But
the wizard now collects **all compliance data before the candidate pays**, so dispatching
on submit would provision a domain + website for an unpaid candidate. The fix:

- **`createAgentic`** dispatches the kickoff inline **only when `campaign.isPro`** (a
  post-payment resubmission) and the SMS compliance window is not closed (see
  "SMS compliance cutoff" below). For a pre-payment submit it creates the row and **defers**.
- **The payment webhook** (`payments/services/paymentEventsService.ts` →
  `invoicePaidHandler`) calls
  **`enqueueAgenticKickoffIfNeeded(campaignId)`** through `onBecamePro`, after
  flipping `isPro`. That's where a pre-payment record's agent finally launches. It's
  best-effort there (a failure must not fail the webhook; the sweep recovers).

So: **`isPro` is the dispatch gate.** Don't move dispatch back onto submit.

## Existing-Pro users: profile-before-dispatch (ENG-10856)

Candidates who were Pro **before** the wizard shipped never walk its
pre-payment EIN/candidate-profile steps. They start 10DLC from the standalone
election-filing form, and because their campaign is already Pro,
`createAgentic` dispatches the agent **inline** — which used to burn a ~$1
run that failed terminally at `publish_website` (`profile_incomplete`, no
genuine bio/issues) and strand the record (nothing retries once
`kickoffSentAt` is stamped; three manual prod-repair batches in July 2026).
The class is closed at three layers:

1. **Frontend collects (happy path).** The election-filing form renders the
   shared candidate-profile fields inline when the profile is incomplete and
   persists them before calling `createAgentic`; a dashboard banner
   (`TextingSetupBanner`, in both dashboard homes) prompts Pro candidates who
   never started. Detail:
   `packages/gp-webapp/app/dashboard/pro-upgrade/CLAUDE.md` § Existing-Pro
   users.
2. **Dispatch gate (the invariant).** Every producer path refuses to launch
   a run for a profile that can't pass the publish gate — see the profile
   dispatch gate under "Idempotent dispatch" below. Deferral state is
   `kickoffSentAt IS NULL` with status `submitted` (never `error`); anything
   that goes wrong while _evaluating_ the gate also defers rather than
   erroring, or the record would leave the sweep's candidate set.
3. **Self-heal + visibility.** The stranded-kickoff sweep re-applies the
   gate per record every cycle, so authoring a genuine bio + policy issue
   (via election-filing or campaign-story) dispatches automatically with no
   staff action; the kickoff consumer re-checks first-pass records as
   defense-in-depth; deferred records >24h old surface in the nightly
   report's "Dispatch deferred" nudge section.

Repairing a pre-ENG-10856 stuck record is now just
`UPDATE tcr_compliance SET kickoff_sent_at = NULL` — the gate holds it
deferred until the candidate authors content, then the sweep dispatches. No
more hand-authoring website content in prod.

## Idempotent dispatch (don't double-launch the agent)

`claimAndEnqueueKickoff(record, clerkUserId)` is the single source of the
`agenticComplianceKickoff` job's payload, shared by `createAgentic` (already-Pro) and the
webhook. Its idempotency guard is an **atomic claim on `TcrCompliance.kickoffSentAt`**
(`updateMany WHERE kickoffSentAt IS NULL`) in the same transaction as the job send
(`jobs.send(..., { tx })`). A webhook replay or a submit→pay→resubmit race finds it
already set and short-circuits → agent dispatched exactly once. A failed send rolls the
claim back with it, so `kickoffSentAt` stays null and the stranded-kickoff sweep can
retry; a set `kickoffSentAt` always has a job.

**Profile dispatch gate (ENG-10859).** Before the claim, the method checks
`wouldBePublishableAfterFallbacks(content, user, campaign)`
(`websites.service.ts`: apply `applyCompliancePublishFallbacks`, then
`isGenericComplianceContent` on the result — so position-seeded issues count,
but a missing/template bio never does). Not publishable → log info and return
**without claiming**. `kickoffSentAt` staying null IS the deferral state (do
NOT use status `error` — that means kickoff-rejected and triggers
`createAgentic`'s delete-and-recreate retry): the record stays in the
stranded-kickoff sweep's candidate set, and the sweep applies the same
predicate per record, so the cycle after the candidate authors a genuine
bio + policy issue (election-filing inline collection or campaign-story) it
dispatches automatically. Wizard users always pass — their profile step
precedes payment. Deferred records >24h old surface in the nightly report's
"Dispatch deferred" nudge section.

## Kickoff handling (pg-boss job → agent dispatch)

`handleAgenticKickoff` handles both kickoff queues, grouped by campaign.
Initial paid work stays on `agenticComplianceKickoff` with its original
payload so compat workers can consume it during a rolling deploy. Native
workers defer fresh Peerly or dispatch claims to
`agenticComplianceKickoffContinuation`, which only native workers consume.
Compat would strip `unownedKickoffAt` and can exhaust retries against a
still-fresh Peerly claim. If all tasks roll back to compat, continuations
wait for a native worker.

Continuations are keyed to the job that sent them, so a redelivery doesn't
enqueue another copy. FIFO groups do not span the two queues; both share the
filing claim, row lock, and run-pointer checks before any agent work. The
worker logs a refusal and completes, or defers for a fresh claim. A throw
(website write, the dispatch) retries it and, after the last attempt,
dead-letters and pages. In order it:

1. **Validates `campaign.details.electionDate`** is a real `YYYY-MM-DD` (the agent
   expands it into domain-name placeholders; a bad value would poison generation).
   Missing/invalid dates or a blank campaign-owner last name mark the record
   `error` before dispatch.
2. **Requires an address source.** Peerly resolves the postal address from the
   record's manual filing-address columns (`filingAddressLine1/City/State/Zip`,
   set when the candidate entered the address manually — PO Boxes and
   addresses Google Places can't suggest) or, failing that, from
   `campaign.placeId` via Google Places. With neither, the run publishes a
   site, can't submit, reports `partial`, and the resume sweep re-dispatches a
   ~$10 paid run every few minutes until it gives up. So reject at kickoff
   (status `error`, no dispatch) rather than loop. Manual wins over `placeId`
   when both exist — `campaign.placeId` can carry a stale onboarding address,
   while the manual components were entered for this registration
   (`peerlyIdentity.service.ts` `resolveFilingAddress`).
3. **`ensureCompliancePublishableWebsite`** (`websites.service.ts`) — the agent buys a
   domain and publishes the site but can't _create_ one or author missing copy.
   Legacy-Pro candidates skip the wizard's profile step, so guarantee a publishable site
   before dispatch.
4. **Profile re-check (defense behind the producer gate).** After the
   fallbacks persist, re-reads the content and, if
   `isGenericComplianceContent` still holds (the fallbacks never invent a
   bio/issue), does **not** dispatch: rolls `kickoffSentAt` back to null —
   scoped to the value read at handler start plus `agenticRunId IS NULL` so a
   newer claim isn't cleared — and returns, putting the record back in the
   deferral loop. Catches kickoffs enqueued before the producer-side gate and
   any path that skips it.
5. **Atomic dispatch claim** on the existing `agenticRunId` value (+ TTL on
   `agenticDispatchAttemptedAt`). The dispatch queues the `AgentRun` and saves
   `agenticRunId` together, so a queued, running or waiting run keeps
   ownership. If the kickoff loses the claim and the filing still has its
   original `kickoffSentAt` but no run, it queues a continuation at claim
   expiry (or immediately if the claim was already released). That
   continuation requires the same kickoff stamp and no committed run, and
   rechecks the filing and payment before dispatch.

The SDK agent lives in `complianceSetupAgent/`. Its seven TypeScript tools
call the website, domain and TCR services directly for the campaign and
filing record in the run input. A wait queues a delayed successor that reads
campaign state again, up to five resumes. The pairwise suite uses synthetic
campaigns and the dev and preview vendor mocks.

**FAILED and SUPERSEDED runs stay re-dispatchable** when there is no active
successor. `agenticRunId` can point at the predecessor: do not rely on the
pointer alone or treat it as the latest run. A live or completed native
successor blocks the retake even if the predecessor cannot be found. A retake
keeps the old pointer until the native replacement and its job commit. If
setup throws after taking the slot, only that dispatch lease is released;
the retry keeps both the old pointer and the `kickoffSentAt` cutoff stamp.

**Before the final `experiment_run` drop:** Preserve the completed outcome of
historical filings (including completed successors) as native/read-model data
or prove none still depend on this fallback. Remove the kickoff's scoped
historical completion read and retire or replace the historical M2M retry and
its later-completion read. Migrate or remove the staff agent run list/detail and
nightly report history reads, and remove the campaign-scoped retry's historical
ID lookup. These are read-only dependencies; no PMF dispatch or workers are
needed.

## The twice-daily CV status scan (`CvStatusPollService`)

`cvStatusPoll.service.ts` owns **every scheduled Peerly `retrieve_cv` read**.
Cadence, set size, and pacing were agreed with Peerly (James/Patrick,
2026-08-17) after their rate-limit complaint about the old hourly sweeps
(~5,100 retrieve_cv calls/day for ~88 identities, doubled by the two prod
replicas' independent `@Interval` timers):

- **Schedule:** the `cvStatusScan` pg-boss schedule, `0 1,13 * * *` UTC
  (8am/8pm Eastern in winter, 9am/9pm in summer), behind
  `VENDOR_CRONS_ENABLED` (off on a non-prod deploy in live mode, where every
  call would spend real vendor budget). pg-boss sends one job per slot
  fleet-wide.
- **Runs in the worker:** the paced scan (~1 min/record) runs inside the job,
  with a 6-hour `timeoutMinutes`. On shutdown `job.signal` aborts, the
  pacing sleep returns early, and the scan throws between records, so the
  job goes back to the queue without spending an attempt and runs again on
  another task (oldest-touched records poll first).
- **CV pass (rate-limited):** polls only Pro/non-internal, identity-bearing
  records in `submitted`/`pending` whose persisted `peerlyCvStatus` is still
  movable — null, `REQUESTED`, `IN_REVIEW`, or `APPROVED`. `VERIFIED` and
  rejected/withdrawn records never re-enter the set. Calls are spaced
  `CV_SCAN_RETRIEVE_SPACING_MS` apart (60s default — Peerly's requested
  absolute limit of 1 retrieve_cv call/minute regardless of identity). One
  enriched `retrieveCampaignVerifyDetails` read per record feeds three
  consumers, in order: `applyCvDetection` (PIN-delivery + late-rejection
  handling, below — detection runs first so a failure keeps the record in
  the poll set), the persisted status mirror
  (`peerlyCvStatus`/`peerlyCvStatusChangedAt` + the ENG-10796 escalation
  resets, moved here from the nightly poll), and — when the read observes
  `VERIFIED` — an immediate first profile read.
- **Profile pass (not rate-limited):** `VERIFIED` in-flight records get a
  `getProfile` read (350ms spacing) to keep `peerlyProfileStatus` fresh for
  the case-3a/3b stall sections — never another retrieve_cv.
- **Demand-driven reads are unchanged** and outside the scan's budget:
  `resolvePeerlyCvState` at `awaiting_pin` (PIN screen / agent poll), the
  admin PIN-resend pre-check, and the pre-submit existence check.
- **The fresh-submission fast poll (`runFreshScan`)** closes the notice gap
  the twice-daily cadence opened: CV usually approves within hours of
  `submit_cv`, so the "your PIN is on the way" HubSpot notice
  (`CompliancePinSent` via `applyCvDetection`) could lag ~12h — often firing
  only when the candidate entered the PIN. A second schedule
  (`cvStatusFreshScan`, `9,39 * * * *`, same gate and shutdown handling)
  polls only records with
  `peerlySubmissionStartedAt` in the last 48h and `pinSentDetectedAt` null,
  through the same per-record pipeline and 60s spacing. The set is a handful
  of records at any time (capped at 15 as a runaway backstop), so the extra
  vendor load is tens of calls/day; a slot overlapping a running full scan
  can transiently reach 2 calls/min, bounded by that cap. Older in-flight
  records stay on the twice-daily budget. The `cvStatusFreshScanCampaign`
  job polls one campaign's fresh CV now, unpaced and without the
  Pro/internal-account scoping; the E2E fixture `cvStatusPoll.scanFresh` is
  its caller today.
- The PIN-entry path (`retrieveCampaignVerifyToken`) stamps
  `peerlyCvStatus = VERIFIED` directly on a successful verify, so
  `tcrUnsubmittedUsecaseSweep` doesn't wait up to 12h for the next scan — and
  it runs `applyCvDetection` off its own (demand-driven, enriched) read,
  detached and best-effort. That stamp removes the record from the scan's
  poll set, so a candidate who enters their PIN between scans would
  otherwise never get `pinDeliveryMethod` recorded or `CompliancePinSent`
  fired; entry time is the last observation, at zero extra Peerly calls.
  This is deliberately NOT solved by widening the scan's status filter to
  `approved` — legacy `approved` records carry a null persisted CV status
  and would flood the paced scan (the stale set this design evicts).

### `applyCvDetection` (ENG-10658, formerly `sweepPinDeliveryDetection`)

Runs per-record on the scan's observation — no Peerly call of its own.
**Only when the live CV status is `APPROVED` or `VERIFIED`** (Peerly echoes
back the `verification_method`/`filing_email` we submit from day one, so
method presence alone is not proof a PIN went out — ENG-10785 false-nudge
bug), it records the channel + destination Peerly sent the PIN to, fires the
`CompliancePinSent` Segment event **once** (carrying `pin_delivery_method`,
`pin_delivery_destination`, and `pin_sent_at` — the destination is synced
since PR #777 so the nudge can name the exact inbox), then runs the CRM
company sync so the `n10_dlc_pin_*` company properties are stamped directly
by gp-api (the Segment→HubSpot event-property path silently drops unmapped
properties; the company sync is the guaranteed carrier). Candidate-facing
reads still mask the destination. The same observation detects a CV that
flipped to `REJECTED`/`WITHDRAWN` after submission: it persists
`status = rejected` via an atomic transition claim and fires the
`ComplianceRejected` event once (`rejection_source: cv_status_check`); the
synchronous twin fires from `submitToPeerlyForAgent` (`cv_submit`). The
rejection branch runs **before** the already-recorded
(`pinDeliveryMethod` set) early-return, so a late rejection on a
delivered-PIN record still stamps the terminal status. Once-only via an
atomic `pinSentDetectedAt IS NULL` claim; if the event fire fails the claim
is rolled back (scoped to its timestamp, rollback itself try/caught) and the
error propagates to the scan's per-record catch, so the next scan retries.

## Background sweeps

| Sweep                        | What it heals                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tcrStrandedKickoffSweep`    | (schedule, every 10 min, `sweepStrandedAgenticKickoffs`) Records `submitted` + no Peerly identity + `kickoffSentAt` null past staleness — stamps `kickoffSentAt` and sends an `agenticComplianceKickoff` job in one transaction. **Only sweeps `campaign.isPro` records** so the agent never runs before payment. Applies the profile dispatch gate per record (`wouldBePublishableAfterFallbacks`, website content fetched per candidate): profile-incomplete records are skipped every cycle at no cost — this is the deferral self-heal loop.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `tcrUnsubmittedUsecaseSweep` | (schedule, hourly at :23, `runUnsubmittedUsecaseSweep`) Records whose **persisted** `peerlyCvStatus` is `VERIFIED` (stamped by the CV status scan or the PIN-entry path — the sweep makes no retrieve_cv read of its own) but whose POLITICAL usecase was never submitted (the in-app approve threw) — submits the usecase so the identity doesn't strand "loading". **Acts only on `VERIFIED`, never `APPROVED`** — `APPROVED` can precede the candidate's PIN entry, so advancing it would skip them past the PIN screen. **One submission per record at a time is load-bearing:** two concurrent submissions would both mint a CV token and both approve, double-finalizing the 10DLC brand into the MNO queue (manual vendor cleanup). Schedule runs can overlap (a retry can start while a timed-out or shut-down attempt is still in a Peerly call, and the test-fixtures `tcr.usecaseSweep` runs outside the schedule), so each record is first claimed with a committed compare-and-set on `usecaseSubmitClaimedAt` (null, or older than 10 minutes) and cleared after the Peerly calls, scoped to the pass's own stamp: a pass that finds the claim held skips the record, and one that takes it re-reads the status and acts only on `submitted`. No transaction or connection is held open across the Peerly calls. When the job's signal aborts (a deploy, or the 55-minute timeout) the pass throws before claiming its next record, so a deploy requeues it holding no claim; the record already in its Peerly calls finishes and clears its own. |
| `tcrComplianceStatusSweep`   | (schedule, `0 0,12 * * *` UTC: 7am/7pm Eastern in winter, 8am/8pm in summer; `fanOutStatusChecks`) Sends one `tcrComplianceStatusCheck` job (`{ tcrComplianceId }`) per `pending` record for usecase-activation checking (`get_usecases`, not rate-limited), keyed to the record and hour. A Peerly failure retries and dead-letters only that record's check. The worker (`checkUsecaseActivation`) reads the persisted `peerlyCvStatus` for the token-status Segment event instead of a live retrieve_cv call (a `pending` record's CV is `VERIFIED` by definition).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## Nightly 10DLC health report (ENG-10667)

`Nightly10DlcReportService` posts a comprehensive stuck-campaign report to
`bot-10dlc-compliance` every night (**midnight Eastern** in winter) — it replaced the older
single-class `sweepStuckPeerlySubmissions` hourly digest (and its
`stuckSubmissionAlertedAt` claim column).

**The bucket populations live in `collectStatusSnapshot(now)`**, shared by two
consumers: the report handler (which formats the Slack sections from it) and
the gp-admin status-snapshot endpoint above (which maps it to
`TenDlcStatusSnapshot` in `@goodparty_org/contracts`). Change a population's
query or in-code filter there and both surfaces move together; don't
reimplement a bucket on either side. Mechanics:

- **Post-election campaigns drop off both surfaces.** Every population
  skips a campaign whose `details.electionDate` is before today; a
  missing/invalid date stays listed. A finished campaign's stuck or rejected
  record is no longer actionable, and relisting it nightly buried new cases
  for CS (2026-11). The rows are untouched, so off-ramp analysis still reads
  them from the DB. The vendor escalation job (below) queries on its own and
  is unaffected.

- **Schedule:** the `nightly10DlcReport` pg-boss schedule, `0 5 * * *` UTC
  (midnight Eastern in winter, 1am in summer); pg-boss sends one job a night
  fleet-wide. `runNightlyReport` stamps the report with the Eastern date.
- **Prod-only:** the worker returns immediately unless
  `OTEL_SERVICE_ENVIRONMENT === 'prod'`, so dev and previews never post.
- **Retries a failed post:** `handleNightlyReport` returns `false` when the
  Slack post fails (SlackService swallows errors and resolves `undefined`),
  and the worker throws on it, so the job retries and then dead-letters
  (which pages) rather than silently skipping a night.
- **Always posts** — a zero-stuck night gets an explicit ✅ all-clear with
  in-flight pipeline counts, so a _missing_ report is itself a signal.
- **The report makes no Peerly calls (since the 2026-08-17 rate-limit
  work — the poll it used to run, ENG-10793, moved to the twice-daily CV
  status scan above).** The sections read the persisted
  `peerlyCvStatus`/`peerlyProfileStatus` columns, at most ~4h stale (last
  scan slot 8pm ET, report at midnight ET); every section floor is ≥13h so
  the staleness is immaterial. The columns store raw vendor strings (not
  Prisma enums — vendor values degrade gracefully, same reasoning as
  `pinDeliveryMethod`), and the `*ChangedAt` companions advance only when an
  observed value differs from what's stored — an unchanged observation
  writes nothing at all. No report section may age anything from `updatedAt`
  regardless: any write to the row resets it, which is exactly the bug the
  ENG-10866 clock note below fixes.
- **A "Dispatch deferred" nudge section (ENG-10859):** `submitted` + no
  identity + `kickoffSentAt` null + >24h old + profile-incomplete (the
  publishability filter runs in code — content lives on the website
  relation). These are the dispatch gate's deferrals; without this section
  they'd match nothing (the stuck-submission filter's `kickoffSentAt: { lt }`
  never matches null). Nudge-style like awaiting-PIN, not counted as stuck —
  the fix is candidate action, and the sweep dispatches automatically once
  the profile is completed.
- **Eight failure sections**, all scoped to `campaign.isPro` (pre-payment records
  intentionally sit idle) and excluding internal accounts (user email
  ending `@goodparty.org` / `@test.goodparty.org` — staff walk this flow
  in prod and their stuck records are noise): submission never completed (>24h after kickoff,
  with agentic run status), kickoff `error`, Peerly/CV `rejected`, active
  billing block (within `PEERLY_BILLING_BLOCK_COOLDOWN_MINUTES`), domain
  purchase never completed (post-cutoff `registrantVerifiedAt` NULL — see
  the legacy-domain gotcha below), domain not resolving (the registry-hold
  sweep, next bullet), the two vendor-escalation
  mirror sections (ENG-10796 cases 2 and 3b — see below), and an awaiting-PIN
  > 7d nudge section that is reported but not counted as stuck. Sections cap
  > at 25 rows with an explicit `…and N more`. Cases 1 and 3a (ENG-10795) are
  > detected here too but no longer render as a section — see "One-time
  > internal alerts" below.
- **The registry-hold DNS sweep.** Domains we believe are bought
  (`registrantVerifiedAt` set, or pre-cutoff legacy) under a **published**
  website of the reportable population, older than 24h (DNS propagation
  grace), get one NS lookup each (batched, 3s timeout). A conclusive
  no-delegation answer (`ENOTFOUND`/`ENODATA` — NXDOMAIN despite a completed
  purchase is the `serverHold` signature) renders the "Domain not resolving
  (registry hold?)" section, pointing staff at `whois` and Radix's
  unsuspension portal (https://abuse.radix.website/unsuspension). Origin:
  2026-09-09, Radix's automated "Suspicious Pattern" screening serverHeld
  three live `vote-*-nov-2026.site` candidate domains (paholsky/ghaly/
  hennigan) and Peerly reported the CV URLs unreachable — the hold is
  invisible to Vercel (`boughtAt` set, site serving 200 on the edge) and to
  our DB, so DNS is the only signal. Transient lookup failures (timeout,
  SERVFAIL) skip the domain for the night — a resolver outage must not mark
  the whole fleet dark. Campaigns whose `details.electionDate` has passed
  are skipped before any lookup: post-election we stop renewing, so their
  domains lapsing into redemption is the expected lifecycle, not a hold
  (five expired post-election domains rendered as false serverHold leads on
  2026-09-25). Disjoint from "Domain purchase never completed":
  post-cutoff unverified rows belong only to that section.
- **The awaiting-PIN nudge is `peerlyCvStatus = APPROVED` only (ENG-10866).**
  It used to be `{ not: null, notIn: [VERIFIED] }`, which swept in `REQUESTED`
  and `IN_REVIEW` and printed `PIN out Nd` for records where CampaignVerify had
  never issued a PIN — sending staff to nudge candidates straight into the
  PIN-entry bug above. One query still fetches all three statuses (call order
  in the report's `Promise.all` is load-bearing for the tests); the split into
  the nudge vs. a separate "CampaignVerify still reviewing >7d (no PIN issued —
  do not nudge)" section happens in code. Neither section counts toward the
  stuck total. `IN_REVIEW` past the business-day floor still escalates to Peerly
  through case 2.
- **Neither section's clock may come from `updatedAt` (ENG-10866).** The poll
  bumps it on every CV transition, so a record that moved `REQUESTED →
IN_REVIEW` reported a three-week wait as `0d` the next night — hiding exactly
  the stalls the section exists to surface. `PIN out Nd` ages from
  `pinSentDetectedAt ?? peerlyCvStatusChangedAt` (when CV reached `APPROVED` is
  when Peerly issues the PIN); the no-PIN section ages from
  `peerlySubmissionStartedAt ?? createdAt`, the total wait, because a sideways
  CV transition is not a delivery. Both floors are applied **in code** for the
  same reason — the SQL keeps only a coarse `createdAt` floor, which cannot
  over-exclude.
- **Internal accounts are excluded via `NOT: { OR: [...] }`, not `NOT: [...]`.**
  Prisma reads a bare `NOT: [a, b]` as `NOT(a AND b)`; since no address ends
  with both `@goodparty.org` and `@test.goodparty.org`, that form was always
  true and every report section silently included staff records. The semantics
  are covered against real Postgres in
  `services/nightly10DlcReportScope.test.ts` — a structural assertion on the
  `where` object can't catch this class of bug.

### Vendor escalation into the shared Peerly channel (ENG-10796)

Cases 2 and 3b are Peerly-side stalls (CampaignVerify or the finalize step
can't complete on Peerly's end) — James at Peerly agreed we escalate these
directly into the shared Slack Connect channel
(`SlackChannel.sharedGoodpartyPeerly10Dlc`), on top of the internal report:

- **Case 2:** `peerlyCvStatus` `IN_REVIEW` for more than 3 business days.
- **Case 3b:** `peerlyCvStatus` `VERIFIED` and `peerlyProfileStatus`
  `waiting_to_finalize` (`PEERLY_PROFILE_STATUS_WAITING_TO_FINALIZE`) for
  more than 3 business days (CV token attached, `/approve` called, waiting
  on Peerly's own finalize confirmation).

**The vendor posts fire from their own job, not the midnight report:** the
`peerlyVendorEscalation` pg-boss schedule (`0 16 * * 1-5` UTC: weekdays 11am
Eastern in winter, noon in summer; prod-only inside `runVendorEscalations`)
→ `handleVendorEscalations`. Each message is prefixed `<!here>`, and that
pairing is deliberate: the ping lands in Peerly's business hours — don't move the
posting back onto the midnight report, and don't drop the schedule while
keeping the @here. The handler re-fetches the case-2/3b populations with
fresh state (a record the 8am CV scan already moved must not ping) through
`inReviewStallWhere`/`waitingToFinalizeStallWhere`, the same builders the
report's mirror sections read, and applies the business-day floor in code
(`date-fns` `differenceInBusinessDays`, never calendar days — a Friday
stall must not read as escalatable by Monday; the math can't live in a
Prisma `where` clause).

**Once-only per stall**, mirroring the `pinSentDetectedAt` claim/rollback
pattern: an atomic `updateMany WHERE cvInReviewEscalatedAt IS NULL` (resp.
`finalizeStalledEscalatedAt`) claims the record _before_ the Slack post; only
a claim count of 1 posts. `SlackService.message` swallows delivery errors
and resolves `undefined` — a failed post rolls the claim back (scoped to the
exact timestamp written) so the next weekday run retries; the job itself
always completes. A record the midnight report detects renders
"escalation pending" in the mirror section until the next weekday run
claims it.

**Reset on progress:** the CV status scan's persist writes
(`CvStatusPollService`) that advance `peerlyCvStatus`/`peerlyProfileStatus`
also clear the matching escalation column, but only when the _previous_
stored value was the escalatable one (`IN_REVIEW` / `waiting_to_finalize`) —
i.e. only when the record is actually leaving that state. A later re-stall
is a new incident and re-escalates. The PIN-entry path's VERIFIED stamp
clears `cvInReviewEscalatedAt` the same way.

**Vendor-appropriate content only:** the Slack message carries the Peerly
identity ID, committee name, which state it's stuck in, and since-when
(date + business-day count) — never the candidate's email/phone, no
internal campaign IDs, no gp-admin links.

**The shared channel posts via the Web API, not a webhook.** It is a Slack
Connect channel owned by Peerly, and an incoming webhook cannot be created
for a Connect channel we don't own — which is how the first-ever escalations
(2026-09-26) landed in `bot-10dlc-compliance`: the shared channel's env vars
had been seeded with the internal channel's webhook. `SlackService.message`
routes any channel configured with `apiChannelId` through
`chat.postMessage`; `SLACK_SHARED_PEERLY_10DLC_CHANNEL_ID` must hold the
real channel ID (`C…`, not a webhook `B…` id), and the **goodparty** app
(the `SLACK_APP_BOT_TOKEN` bot) must be a member of the shared channel or
the post fails `not_in_channel` — which resolves undefined, so the
escalation claim rolls back and retries the next night.

**Internal mirror:** two more report sections ("Escalated to Peerly: CV
IN_REVIEW >3 business days" / "... waiting_to_finalize >3 business days")
list the same escalation-eligible set every night while still stuck, each
line suffixed `(escalated <date>)` from the claim column, or
`escalation pending` if the claim is still null. They count toward the
header's stuck total.

### One-time internal alerts for our own bugs (ENG-10966)

Cases 1 and 3a (ENG-10795) — CV never reached and PIN-verified-but-profile-
stalled — are **our** engineering bugs, not a vendor stall or a candidate
wait, so nobody needs to be reminded nightly. They used to render as
accumulating report sections; they still get detected in the same
`handleNightlyReport` queries with the same age floors (13h / 20h), but
instead of relisting every night they fire a one-time ping to
`SlackChannel.bot10DlcCompliance` (the internal engineering channel, so the
message can carry the campaign slug/ID for triage — no vendor-appropriate
redaction needed) and are dropped from `failureSections` entirely.

**Once-only per record**, same claim/rollback shape as the vendor escalation
above: an atomic `updateMany WHERE cvNeverReachedAlertedAt IS NULL` (resp.
`profileStalledAlertedAt`) claims the record before the Slack post; a failed
post rolls the claim back (scoped to the exact timestamp) so the next
nightly run retries. `alertCvNeverReached` / `alertProfileStalled` run after
the internal report posts, alongside (but independent of) the vendor
escalations.

**The two claim columns don't share a clear-on-progress rule — verify per
column before touching either:**

- `cvNeverReachedAlertedAt` is **never cleared**. `persistObservedCvStatus`
  (`cvStatusPoll.service.ts`) refuses to overwrite a stored non-null
  `peerlyCvStatus` with a later null, so once a real status is observed the
  column can't go back to null on this row — case 1 can't recur.
- `profileStalledAlertedAt` **is cleared on progress**, same place
  `finalizeStalledEscalatedAt` is cleared (`pollProfileStatus`, same file):
  whenever `peerlyProfileStatus` leaves `pending`. Unlike case 1, `pending`
  _can_ recur for real — Peerly's `finalized → pending` reopening
  (`submitCvTokenToFinalizedBrand` in `peerlyIdentity.service.ts`, reached
  through the re-enterable `retrieveCampaignVerifyToken` / `submit-cv-pin`
  retry path, `campaignTcrCompliance.controller.ts`) means a row alerted once
  can genuinely stall again later, so the claim must reset or the second
  real stall would silently never re-alert.

Neither alert counts toward the header's stuck total any more — removing the
section removed their contribution to `stuckCount` along with it.

## `submitToPeerlyForAgent` notes

- **No request body — every Peerly field comes from the persisted record.**
  `submit-to-peerly` takes no `@Body`; gp-api sources `ein`, `committeeName`,
  `filingUrl`, `email`, `phone`, `officeLevel`, `committeeType`, and `fecCommitteeId`
  off the persisted `TcrCompliance` row, and the website host off the campaign's
  registered `Domain.name`. The agent only supplies the campaign context (resolved by
  `@UseCampaign`), matching what the `compliance_setup` instruction already promises
  ("gp-api reads the candidate's data itself"). This is the ENG-10640 fix: the DTO used
  to carry these fields and the handler trusted the agent's values, which is how
  `goodparty.org/candidate/...` filing URLs reached CampaignVerify. Don't reintroduce a
  request body that feeds these fields.
- **Stage gate:** rejects with 422 unless the derived compliance stage is
  `ready_to_submit` (domain registered + site published & verified live + nothing
  submitted to Peerly yet). The `@McpTool` description names this precondition and the
  route enforces it — keep them in sync. `filing_review_hold` is accepted through this
  gate on purpose: it carries the same site-live precondition, and letting it through
  keeps the pre-submission gate below the single owner of the hold's error, so the
  caller gets the stored failure reasons (400) rather than a generic stage 422. The
  identity early-return above means this gate is never reached with an identity
  present, so `awaiting_pin` cannot appear here.
- **Pre-Peerly claim** on `peerlySubmissionStartedAt` (TTL'd) serializes concurrent
  callers; rollback scoped to the exact claim timestamp.
- **Idempotent:** a record that already has a `peerlyIdentityId` returns the existing
  response without re-submitting. The response is built from the **persisted record**
  (`buildSubmitToPeerlyResponse`), so a retry can't misreport state.
- Federal office requires a valid `fecCommitteeId`, re-enforced here against the
  persisted value (the agent can't resolve it reliably; staff may backfill it).
- **Peerly billing-outage hold (ENG-10653).** When Peerly's CampaignVerify `submit_cv`
  returns its unrecoverable billing error (`400` with `details.message` =
  `"No payment method available"`), `submitCampaignVerifyRequest`
  (`peerlyIdentity.service.ts`) detects it via `isPeerlyBillingError`
  (`utils/peerlyBillingError.util.ts`), fires a **distinct** Slack alert to
  `bot-10dlc-compliance` (separate from the generic per-identity error alert so a
  billing outage is recognizable), and throws `PeerlyBillingException` (a
  `BadGatewayException` subclass). `submitToPeerlyForAgent` catches it, stamps
  `TcrCompliance.peerlyBillingBlockedAt`, and on any subsequent call within
  `PEERLY_BILLING_BLOCK_COOLDOWN_MINUTES` (6h) refuses with a `503` **before touching
  Peerly** — so an agent-resume / kickoff re-dispatch can't storm Peerly with the same
  deterministically-failing submission. After the cooldown it probes again (re-alerting
  if still failing); a successful submit clears the block. Only this billing signal is
  matched — normal transient 5xx still flow through `handleApiError` and retry.
- **CampaignVerify data rejections surface as 400, not 502.** Peerly proxies CV on
  `submit_cv`: a CV rejection comes back as HTTP 400 with
  `Error: "Campaign Verify API request failed."` and CV's own status echoed in the
  nested `status_code`. A nested 400 (e.g. `"FEC filing URLs are not allowed."`) is a
  deterministic data rejection — `isPeerlyCvRejection`
  (`utils/peerlyCvRejection.util.ts`) detects it and `submitCampaignVerifyRequest`
  throws `BadRequestException` carrying CV's parsed `details` reason. Before this, the
  generic handler wrapped it as a 502, which the compliance agent treats as transient:
  3 in-run retries (one Slack alert each) plus recovery-loop re-dispatch to the
  5-resume cap, then a FAILED run whose blocker said `peerly_transient` with no reason
  (campaign-325772 / campaign-75502, Jul 2026). A nested 5xx (CV itself down) still
  flows through the generic 502/transient path. The Slack alert still fires once per
  attempt; the 400 is what stops the retries.
- Strips leading `www.` from `Domain.name` so Peerly's brand `website`/`email` use the
  apex domain, matching the legacy `create()` path.
- **`committeeName` must be a real name, not a placeholder.** It is copied verbatim
  into the Peerly brand's `displayName`/`companyName`, the approve-time sample texts,
  and the SMS "Paid for by" footer, and Peerly can only fix a bad value by hand once
  the PIN is out (identity 11541044 arrived as "N/A", ENG-11228). `CommitteeNameSchema`
  in `@goodparty_org/contracts` rejects a normalized match against a placeholder list
  (`n/a`, `none`, `self`, `tbd`, punctuation-only, ...) and is shared by the create
  schemas, the admin rename body, and the webapp's `validateRegistrationForm` via
  `isPlaceholderCommitteeName`, so the field errors before any request is made.
- **`filing_url` must be an official election filing.** CampaignVerify verifies the
  candidate against the URL, so a goodparty.org page or the candidate's own campaign
  site forces CV to contact the election authority by hand for the real filed contact
  info (the increased-mismatch delays Peerly reported after the agentic flow shipped —
  the agent was resolving `filing_url` to `goodparty.org/candidate/...` pages). The
  guard lives in two layers. `tcrComplianceSuperRefine` (`tcrComplianceBase.schema.ts`,
  via the exported `addFilingUrlIssues`) rejects any `goodparty.org` host / credentialed
  URL for the **create** callers (wizard, agentic-create) at write time, and (via
  `addNonFederalFecFilingUrlIssue`) any `fec.gov`-hosted URL for **non-federal**
  records — CampaignVerify rejects those outright with
  `"FEC filing URLs are not allowed."` (federal is the opposite: the create schema
  _requires_ an FEC.gov link). The **submit**
  path no longer has a request DTO, so it re-applies those same guards to the _persisted_
  `filingUrl` at submit time via `submitToPeerlyFilingSchema`
  (`submitToPeerlyDto.schema.ts`) — which takes the persisted `officeLevel` for the
  non-federal FEC check — plus an own-site check against the registered domain
  host — a record saved before the guard shipped (or via a path without it) can still
  carry a bad value, and it must 400 rather than reach Peerly (existing bad rows are a
  data-repair follow-up). All return 400 so the candidate's saved filing details must be
  corrected; the `submit-to-peerly` `@McpTool` description names this. Host matching uses
  `getUrlHostname` (`shared/util/strings.util.ts`), which lowercases and strips `www.`;
  match `goodparty.org` as `host === 'goodparty.org' || host.endsWith('.goodparty.org')`
  so a lookalike like `notgoodparty.org` is not caught. Two host-parse footguns are
  closed alongside: `getUrlProtocol` matches any scheme (so `ftp://goodparty.org/x`
  is not re-prefixed into `https://ftp://…`, which would parse host `ftp`), and
  `urlHasCredentials` rejects any URL with userinfo (so `https://goodparty.org@sos.gov`
  can't hide the guarded host before an `@`). The filing-URL _instructions_
  Peerly asked about (`filing_url_instructions` in `peerlyIdentity.service.ts`) are a
  separate, still-sent field — the mismatch was the URL value, not the instructions.

## Pre-submission validation gate (ENG-10965)

Before either Peerly caller (`create()`, `submitToPeerlyForAgent`) reaches
`peerlyIdentityService.submitCampaignVerifyRequest`, `CvPreSubmissionValidationService`
(`services/cvPreSubmissionValidation.service.ts`) fetches the filing URL and asks the
LLM (`LlmService.jsonCompletion`, reused — not a new client) whether the page is an
acceptable election-authority source, whether the effective submission name
(`candidateName ?? getUserFullName(user)`, the exact fallback `submitCampaignVerifyRequest`
itself uses) appears on it, and whether it evidences an actual filing. Cheap
deterministic pre-checks (URL parses, hostname isn't an obvious junk source — Google/
Drive, Facebook, YouTube, goodparty.org, IRS — SSRF-blocked via the same
`assertPublicHostname`/`ssrfSafeLookup` `verify-live` uses) run first and never touch
the LLM.

- **A scanned PDF falls back to a vision pass instead of holding immediately
  (Phase 2).** When the fetched body is a PDF and text extraction yields
  under-threshold text (a scanned filing with no text layer), the same
  three-check verdict runs with the raw PDF bytes attached to the LLM
  message as a `file` content part (`LlmMessage`'s `LlmFilePart`,
  `messageConversion.ts` forwards it to the AI SDK unchanged) instead of
  extracted text — Claude reads scanned pages natively. A PDF over 4MB skips
  vision and holds directly; a vision-call error (or a verdict that fails
  any check) holds with the same reasons/`UNREADABLE_PAGE_REASON` a text-path
  failure would, never `transient` — a genuinely unreadable scan must not
  retry forever. Non-PDF unreadable content (a JS app shell) is unaffected.
- **A failed verdict holds, never rejects.** `submitToPeerlyForAgent` persists
  `cvValidationFailedAt` + `cvValidationFailureReasons` and posts once to
  `bot-10dlc-compliance`; `status` stays `submitted` (not `rejected`/`error`) so the
  record keeps the normal recovery/resume semantics instead of the terminal ones in the
  section below. A held record short-circuits on every later attempt (no re-fetch, no
  re-LLM, no re-alert) until cleared. `create()` has no persisted row yet at this point,
  so a failure there is just a synchronous 400/502 to the caller.
- **The two claims (hold vs. submission) are mutually exclusive across all three
  columns they touch — `cvValidationFailedAt`, `peerlyIdentityId`, and
  `peerlySubmissionStartedAt` (with its TTL).** The gate runs _before_ the
  `peerlySubmissionStartedAt` claim with no re-read in between, so a slower concurrent
  caller can reach a failed verdict while a faster one is anywhere along the submit
  path — already fully submitted, or actively mid-flight to Peerly. Both claims'
  `WHERE` clauses are therefore identical except for which field each one sets:
  `id`, `cvValidationFailedAt: null`, `peerlyIdentityId: null`, AND (`peerlySubmissionStartedAt`
  is `null` OR older than `PEERLY_SUBMISSION_CLAIM_TTL_MINUTES`) — the exact
  unclaimed-or-stale condition the submission claim's own re-claim check uses. That
  symmetry is what makes them mutually exclusive in every direction:
  - Faster caller **already submitted** (`peerlyIdentityId` set) → the failure claim's
    `peerlyIdentityId: null` fails to match; no hold, no alert (mirrors
    `pinSentDetectedAt`/`cvInReviewEscalatedAt` otherwise).
  - Faster caller is **actively mid-flight** (`peerlySubmissionStartedAt` fresh, no
    identity yet) → the failure claim's stale-or-null branch fails to match either; no
    hold, no alert. Once that in-flight submission completes or crashes, the row
    reaches one of the other resolved cells below.
  - A crashed caller's submission claim is **stale** (past the TTL) → it does _not_
    block the failure claim forever, by design: the `lt: staleBefore` branch matches
    an abandoned claim exactly like the submission claim's own re-claim would.
  - Symmetrically, a **held** record (`cvValidationFailedAt` set) blocks the submission
    claim's `cvValidationFailedAt: null` condition, so a caller whose 'passed' verdict
    was read before a concurrent caller's 'failed' verdict won the failure claim can't
    then win the submission claim and submit. The loser's `claim.count === 0` fallback
    checks `current.cvValidationFailedAt` and throws `CvPreSubmissionValidationException`
    instead of the generic `ConflictException` when that's the reason.

  Net effect: `cvValidationFailedAt` set and `peerlyIdentityId` set can never coexist on
  the same row — every path into that combination is blocked by one claim or the other.

- **A transient fetch/LLM failure is not a rejection.** `CvPreSubmissionValidationService.validate`
  returns `{ outcome: 'transient' }` for any fetch or LLM error (or an empty fetched
  body) — never evidence the URL is bad. `assertCvPreSubmissionValid` throws a plain
  `BadGatewayException` for it, which flows through the exact same retry/resume paths a
  502 from Peerly itself would (see `submitToPeerlyForAgent` notes below) — no hold, no
  Slack post, no `peerlySubmissionStartedAt` claim.
- **Clearing the hold — and the override.** `createAgentic` updates `filingUrl`/
  `candidateName` in place (and clears the hold columns _and_ `cvValidationOverriddenAt`)
  when an existing, not-yet-submitted (`peerlyIdentityId` null) record carrying a held
  failure or an admin override has an incoming payload that actually differs from what's
  persisted — safe because no Peerly identity exists yet to reconcile. **An override is
  scoped to the data it was granted for, not to the record**: it applies only until the
  filing data next changes, at which point it's cleared and the new data must pass the
  gate fresh. This is the one case where `createAgentic`'s "existing, non-retryable-
  failure" branch mutates the row instead of no-op-returning it. The staff-side twin is
  `PATCH admin/:campaignId/filing-url` (`updateFilingUrl`, route table above) — same
  clear-on-change write, reachable from gp-admin's hold widget.
- **Admin override.** `POST admin/:campaignId/override-cv-validation`
  (`overrideCvValidation`) stamps `cvValidationOverriddenAt`, checked first in
  `assertCvPreSubmissionValid` — set, and the gate (and any stale held failure) is
  bypassed entirely on the next submission attempt, **until the filing data changes**
  (see "Clearing the hold — and the override" above), which clears the override and
  forces a fresh validation. It also clears `cvValidationFailedAt` /
  `cvValidationFailureReasons` in the **same** update as the override stamp
  (ENG-11000): the pre-Peerly submission claim's `WHERE` unconditionally requires
  `cvValidationFailedAt: null` (the claim-matrix symmetry above), so stamping only the
  override left the claim unwinnable — the gate passed but the claim then matched 0
  rows and its `claim.count === 0` fallback re-threw the stale stored reasons,
  making the override a no-op (campaigns 326653, 326890, Sep 2026).

## Recovering a rejected record (`tcr_rejected`)

Three layers disagree about whether `rejected` is recoverable, and the disagreement
is load-bearing — read this before touching a rejected record.

| Layer                                                  | Treats `rejected` as | Where                                                           |
| ------------------------------------------------------ | -------------------- | --------------------------------------------------------------- |
| `createAgentic`                                        | retryable            | `error`/`rejected` → delete + recreate the row                  |
| Staff resubmit and retry                               | terminal             | refuses to queue until the status is cleared                     |
| The `compliance_setup` agent                           | terminal             | refuses to start at `tcr_rejected`                               |

The agent is right to refuse: resubmitting an uncorrected record just re-fails and
spams CampaignVerify. But the record is not necessarily dead — the **operator**
recovery path is to correct the data and then clear the rejection. Until the
rejection is cleared there is nothing for a retry to do, so **staff resubmit and
retry refuse with 409 while the filing has status `rejected` or `error`**.

**Correcting the data is not sufficient.** `deriveComplianceStage` maps both
`rejected` and `error` to `tcr_rejected` _before_ any domain/website check, and
`submitToPeerlyForAgent` gates on stage `ready_to_submit`. So a record with a fixed
`filingUrl` still derives `tcr_rejected` and still can't submit. The status has to
move too.

Which recovery applies depends entirely on `peerlyIdentityId`:

| `peerlyIdentityId` | What happened                                                                                                                                                                                                      | Recoverable by us                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NULL               | CV rejected the submission synchronously (`PeerlyCvRejectionException`, `rejection_source: cv_submit`). The rollback stamped `rejected` and never persisted the identity, so no CV request exists at Peerly.       | **Yes.** Correct the data, then `status` → `submitted`. The next run re-walks the full submit: it finds the orphaned Peerly identity by `identity_name` and reuses it (no duplicate), and mints a fresh CV request with the corrected values.                                                                                                                                                                                                                                                                                                                     |
| set                | The CV was accepted at submit and later flipped `REJECTED`/`WITHDRAWN`; the CV status scan's `applyCvDetection` stamped `rejected` (`rejection_source: cv_status_check`). Or it's a legacy `create()`-path record. | **No — a status flip is a no-op.** `submitToPeerlyForAgent` short-circuits on a non-null `peerlyIdentityId` and returns the persisted response without calling Peerly. Nulling the identity locally doesn't help either: the resubmit reuses the identity and then `getCampaignVerifyRequest` returns the existing rejected CV with a `verification_status`, so the helper **skips** CV submission and the corrected filing URL never reaches CampaignVerify. Escalate to Peerly (`SlackChannel.sharedGoodpartyPeerly10Dlc`) to withdraw/recreate the CV request. |

All three currently-`rejected` prod rows (Aug 2026) are the second kind. The
incident that produced this section (campaign 325819) was the first.

**The rejection reason is not on the record.** There is no reason column and
`ComplianceStateOutput` carries no `rejection_reason`. For synchronous failures,
read it from the `ComplianceRejected` Segment event (`cv_submit`) or the
`bot-10dlc-compliance` Slack alert. For a late `cv_status_check` rejection, ask
Peerly using the identity. For kickoff errors, use the kickoff logs; a failed
run may have no artifact.

**`peerlyCvStatus` reads null while `rejected`.** The CV status scan only
covers `submitted`/`pending`, and `resolvePeerlyCvState` only fires `retrieve_cv` at
`awaiting_pin` — so the compliance-state read shows `peerlyCvStatus: null` at
`tcr_rejected` no matter what Peerly thinks. The reset flips a no-identity record to
`ready_to_submit`, which does **not** fire the read either — correctly, since a record
with no `peerlyIdentityId` has no CV at Peerly to read. Only the second row above (a
record that kept its identity) reaches `awaiting_pin` and gets a live status back; a
`REJECTED` there means the reset was wrong.

Operator procedure, verification, and the exact SQL:
`packages/runbooks/books/recover-rejected-10dlc-compliance.md`. There is **no admin
endpoint that resets the status** — recovery is a direct DB write today.

## Peerly 10DLC finalization — always token-backed

The PIN flow ends by _finalizing_ the 10DLC brand so it reaches the carrier (MNO)
review queue. The one invariant that matters: **a brand must never be finalized
without a submitted Campaign Verify (CV) token.** A token-less finalization strands
the identity in Peerly's MNO queue and they have to clear it out by hand.

Peerly's state machine and the only correct sequence:

1. Candidate enters PIN → `verify_pin` moves the CV `APPROVED → VERIFIED` (one-shot;
   a `VERIFIED` CV rejects a re-entered PIN as invalid).
2. `create_cv_token` mints the token (only works once the CV is `VERIFIED`).
3. The token is submitted to the **brand**: `/approve` carries it in its body for a
   `pending` brand; `/submit` re-attaches it (and re-opens `finalized → pending`) when
   the brand was already finalized.
4. `GET /v2/tdlc/{id}/finalize` confirms the registration (mimics the email-link
   click) so it advances to MNO review. **`/finalize` carries no token of its own** —
   it only works correctly if step 3 already attached one.

`submitCampaignVerifyTokenToBrand` is the single code path to `/finalize`, and it
always runs `/approve` (or `/submit` + `/approve`) with a real token first, so the
auto-finalize is always token-backed. `approve10DLCBrand` **requires** a non-empty
token and throws `BadRequestException` otherwise — calling it with an empty token was
the original ENG-7508 bug (the old sweep finalized brands with `campaign_verify_token:
''`). Do not reintroduce an empty-token default.

**Never call `GET /finalize` directly on a brand** (e.g. during manual recovery)
unless you have _just_ attached a token via `/approve`/`/submit` — a bare finalize is
exactly the token-less finalization that pages Peerly. `verification_status: VERIFIED`
alone does **not** mean the brand has the token; the brand can sit at
`waiting_to_finalize` from an old empty-token `/approve` with no token attached.
Verify recovery worked by reading back `getProfile().profile.campaign_verify_token`.

## Gotchas

- **Legacy domains (bought before 2026-06-01) never got `registrantVerifiedAt`.**
  Purchase-time stamping only became universal then; the interim email-verification
  flow that would have stamped older rows was removed 2026-05-29, so ~300 registered
  prod domains carry a NULL stamp forever. `deriveComplianceStage` treats a domain
  created before that cutoff as registrant-verified (the registrant contact has
  always been the constant, ICANN-verified GoodParty identity) — without this, a
  legacy-domain candidate's Pro upgrade strands the agent at `pending_website_live`
  until the resume cap (campaign 304314, Jul 2026). Post-cutoff rows still require
  the stamp: for them NULL genuinely means the registrar purchase never completed.
- **PIN retry self-recovery:** `verify_pin` consumes the PIN once — it rejects an
  already-`VERIFIED` CV as an invalid PIN. So if a first PIN attempt verified the CV
  but a downstream Peerly step threw (stranding the record at `submitted`), a naive
  retry would dead-end with "Invalid PIN" forever. `retrieveCampaignVerifyToken`
  checks the CV status first and, when it is already `VERIFIED`, skips re-verifying
  and mints the token so the retry finishes the flow. Don't reintroduce an
  unconditional `verify_pin` call ahead of that check.
- **A rejected PIN is not an incident — it must not page `bot-10dlc-compliance`.**
  Peerly proxies CampaignVerify on `verify_pin` and `resend_pin` and collapses CV's
  answer into HTTP 400 with CV's own status nested in `status_code` — the same
  envelope `isPeerlyCvRejection` reads on `submit_cv`. A nested 4xx is CV declining
  the request: a wrong or expired code on `verify_pin`, or a resend CV won't repeat
  yet on `resend_pin` (it refuses within 10 days of a mailed PIN). Both are ordinary
  outcomes of the flow, and the candidate or staff member who triggered it already
  sees the failure in the response, so `isPeerlyCvPinRejection`
  (`utils/peerlyCvPinRejection.util.ts`) passes `suppressSlackAlert` on those two
  paths. Every one of these used to fire the generic 🚨 error alert, which is what
  made the channel unreadable — one wrong digit from a candidate looked identical to
  a vendor outage. A nested **5xx** (CV itself down) and any non-CV Peerly 400 still
  alert. The HTTP status the caller gets is unchanged; only the alert is suppressed.
- **The 🚨 error alert carries the request line and Peerly's response body — nothing
  else.** `sendSlackErrorNotification` (`vendors/peerly/services/peerlyIdentity.service.ts`)
  passes `requestSummary` (`METHOD url → status`) and the parsed `response.data` into
  `buildPeerlySlackErrorMessage`; a non-Axios failure falls back to the error message.
  An object body is pretty-printed and rendered in a `rich_text_preformatted` block
  (a plain rich-text section collapses the indentation); a body that is already a
  string — Peerly's gateway errors return HTML — passes through as-is, and an
  oversized one is cut at 1500 chars with a `… (truncated)` marker so Slack doesn't
  silently drop the tail.
  It used to `JSON.stringify` the whole serialized Axios error, which posted
  `config.headers.Authorization` — a live Peerly bearer token — plus the request body
  (the candidate's CV PIN in cleartext) into `bot-10dlc-compliance` on every alert.
  Never widen this payload back to the error object, `config`, headers, or a stack;
  `peerlyIdentity.service.test.ts` asserts the rendered blocks contain no
  `Authorization`. Grafana logs still get the full formatted error — that's fine,
  they're access-controlled; Slack is not.
- **PIN screen is gated on the live Peerly CV status (ENG-10654):**
  `deriveComplianceStage` returns `awaiting_pin` for a `submitted` record with a live
  site **that already has a `peerlyIdentityId`** (ENG-11018 split the pre-submission
  half of that state out into `ready_to_submit`, so the stage no longer claims an
  outstanding PIN for a record that never reached Peerly). What changed in ENG-10654 is
  that
  `findStateForCampaign` now also resolves the _live_ CV status into
  `ComplianceStateOutput.peerlyCvStatus`, and only at the `awaiting_pin` stage (so the
  extra Peerly `retrieve_cv` read stays off the other stages the agent polls). Every FE
  PIN surface shows the entry box only when `peerlyCvStatus` is `APPROVED`/`VERIFIED`;
  for `REQUESTED`/`IN_REVIEW`/`REJECTED`/`null` (Peerly hasn't issued a PIN yet) it
  shows a "verification in progress" state instead. The gate is one shared hook,
  `useCvPinGate` (`texting-compliance/shared/useCvPinGate.ts`) — it was originally
  written inline in `ProUpgrade3Compliance.tsx` only, and the surfaces that gated on the
  DB status alone (`/enter-pin`, `/submit-pin`) is how ENG-10866 happened. Add a new PIN
  surface by calling the hook, never by re-deriving the condition.
  `resolvePeerlyCvState` parses Peerly's status defensively so an unrecognized value degrades to the
  in-progress state rather than 500ing the read.
- **`APPROVED` is the only CV status where a PIN exists (ENG-10866).** `REQUESTED`,
  `IN_REVIEW` and `null` mean CampaignVerify has not issued one; `VERIFIED` means one was
  issued and already consumed. `retrieveCampaignVerifyToken` is a three-way branch on
  that: `VERIFIED` skips verification and mints the token (the retry path above),
  `APPROVED` calls `verify_pin`, and **everything else throws
  `CampaignVerifyPinNotIssuedException` (409) without contacting Peerly**. Before this,
  every non-`VERIFIED` status fell through to `verify_pin`, so a candidate whose CV was
  still `IN_REVIEW` got Peerly's rejection reported back as "That PIN didn't match" and
  retried an unanswerable prompt for days. The 409 is deliberately distinct from the 422
  a genuinely wrong PIN returns — it is what lets `useSubmitCvPin` tell the two apart.
  Don't collapse them.
- **PIN delivery channel is surfaced live + to HubSpot (ENG-10658):**
  `resolvePeerlyCvState` uses one `retrieveCampaignVerifyDetails` call (enriched
  `retrieve_cv`) to return both `peerlyCvStatus` and `ComplianceStateOutput.pinDelivery`
  (`{ method, displayString } | null`) at `awaiting_pin`. `displayString` is
  **masked server-side** (`maskPinDeliveryDestination`) — the raw filing
  email/phone is redacted and the postal address dropped, so the unredacted
  destination never crosses the wire (the raw value stays on the DB record). The
  FE PIN screen composes the "we sent your PIN…" copy from it; `null` (method
  absent or unrecognized, or non-prod) falls back to the generic copy. Persisting the channel +
  firing the `CompliancePinSent` event is the CV status scan's
  `applyCvDetection` job (see its section above), **not** this read — the read only
  displays, so a candidate who never opens the app is still detected + nudged.
- **A `rejected` record is not necessarily dead, and the admin Retry button is a
  silent no-op on one** — see "Recovering a rejected record" above before touching
  one.
- **`createAgentic` retries:** an existing record in `error`/`rejected` is retryable
  (deleted + recreated in one serializable tx); any other existing status returns the
  current record with `created: false`.
- **SMS compliance cutoff.** `smsComplianceWindow` (`campaigns/util/eligibility.util.ts`)
  closes texting setup 19 days before `details.electionDate`, at the end of the cutoff
  day in Eastern time (`EASTERN_TIMEZONE`), unless the record has
  `kickoffSentAt` (filed and paid in time, `not_applicable`). A record saved without
  payment does not count. When closed, `createAgentic` still saves the filing details
  and writes the record as usual (we keep collecting them), but for an already-Pro
  campaign it skips the inline claim/enqueue, so the record has no `kickoffSentAt` and
  the window stays `closed`. The legacy `POST /` (top of the controller, it calls Peerly
  synchronously) 409s with `errorCode: 'SMS_COMPLIANCE_CUTOFF'`, and so does the agent's
  `submit-to-peerly` (it only runs after a kickoff, so this is a backstop); the payment webhook
  (`enqueueAgenticKickoffIfNeeded`) skips the kickoff; the stranded sweep skips with a
  debug log; and a `PurchaseType.TEXT` checkout 409s in `outreachPurchase.service.ts`.
  The non-sweep paths fire `10DLC - Compliance Submission Blocked` with `path`
  `agentic | legacy | kickoff | submit_to_peerly` (`isPastSmsCutoff`); `agentic` fires
  only for the already-Pro submit, since a free candidate's submit never kicks off. The sweep does not fire it because
  it would repeat every 10 minutes per record. `internal-testing-approval` is exempt.
  The window rides on `GET campaigns/mine`, `PUT campaigns/mine` (the Pro wizard
  writes that response into its campaign cache) and both compliance-state routes;
  the webapp reads it and never does its own date math. The Campaign Manager also reads
  it (`campaignManager.handler.ts` `loadContext`): when closed, its prompt drops texting
  and `present_outreach_proposal` / `size_outreach_sample` refuse text. The campaign
  tracker swaps open text sends for robocalls (see `campaignTracker/AGENTS.md`).
- **Mock mode (preview, local, dev):** `submit_cv`, `verify_pin` and `create_cv_token` run against
  the Peerly 10DLC mock (a wrong PIN is the real 422, default PIN `123456`), and compliance-state
  reports the mock's CV status. The `internalTestingAt` marker path short-circuits
  `submitCampaignVerifyToken` and mints a synthetic token in `retrieveCampaignVerifyToken`. Status
  advancement guards on this so a non-prod record isn't promoted for a usecase that doesn't exist.
- This is a sub-feature dir wired into `CampaignsModule`, not its own Nest module (see
  `src/campaigns/CLAUDE.md`).

## Related

- `packages/gp-webapp/app/dashboard/pro-upgrade/CLAUDE.md` — the wizard that feeds these endpoints.
- `src/payments/CLAUDE.md` — the paid-invoice webhook that triggers deferred dispatch.
- `src/jobs/AGENTS.md` — the pg-boss jobs and schedules that run the kickoff, the
  sweeps, the CV scans, the nightly report and the vendor escalation.
- `src/agentExperiments/CLAUDE.md` — the read-only `experiment_run` history.
- `packages/runbooks/books/recover-rejected-10dlc-compliance.md` — the operator
  procedure for clearing a rejected record.
- Epic plan (local): `~/.claude/plans/86ah2ezny-plan.md` — full task-by-task history.
