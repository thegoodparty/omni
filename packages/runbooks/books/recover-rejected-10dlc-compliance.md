Clear a candidate's rejected 10DLC / CampaignVerify compliance record so the
`compliance_setup` agent can resubmit, after the data that caused the rejection has
been corrected.

A candidate's `compliance_setup` agent keeps failing and their `tcr_compliance` row is
`rejected`. The rejection was caused by data we control (wrong `filing_url`, committee
name mismatch) and the data has since been corrected — but re-dispatching the agent
does nothing except cost money. This is how to actually clear it.

## Prerequisites

**Tools**: read/write access to the gp-api production Postgres (VPN + `gp-admin` AWS
profile for the DB secret, which needs a `/breakglass` grant in Slack first), gp-admin access with the `write_agent_runs` permission (or
an `mt_*` Clerk M2M token for the target environment).

**Written 2026-08 after campaign 325819 (William Bayer).** CampaignVerify rejected the
submission because we sent a `goodparty.org/candidate/...` filing URL. We corrected
`tcr_compliance.filing_url` and hit Retry in gp-admin. The run re-dispatched, burned
$0.43, completed only `compliance_state_read`, and failed — identically to the run
before it, with nothing in the UI saying why. The missing step was a database write
nobody had written down.

## Why a data fix alone does nothing

Three layers disagree about whether `rejected` is recoverable:

| Layer                                                | Treats `rejected` as       | Evidence                                                                        |
| ---------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------- |
| gp-api `createAgentic`                               | retryable                  | `error`/`rejected` → delete + recreate the row                                  |
| Staff resubmit / retry                                | blocked                    | 409 until the filing is cleared and the campaign is Pro                         |
| The `compliance_setup` agent                         | terminal                   | `complianceSetupAgent/complianceSetup.prompt.ts` Step 1, `tcr_rejected`        |

The agent is following its instructions correctly, and the instruction is right in
the general case: resubmitting an uncorrected record just re-fails and spams the
vendor. What was missing is the operator path once the data _has_ been corrected.

The mechanism, in gp-api:

1. `deriveComplianceStage` (`campaigns/tcrCompliance/services/complianceState.service.ts`)
   maps **both** `rejected` and `error` to stage `tcr_rejected`, and it does so
   _before_ any domain/website check. Nothing about a corrected `filing_url` changes
   the derived stage.
2. `submitToPeerlyForAgent` refuses with 422 unless the derived stage is
   `ready_to_submit` (or `filing_review_hold`, which it lets through only so the
   pre-submission gate can return the specific hold reasons).
3. The dispatch and worker gates refuse `rejected` and `error` filings before
   they can start another paid attempt.

So the record has to leave `rejected` for anything to move. The status is the lock,
not the filing URL.

## Step 0 — classify the rejection: is it ours to fix?

Two different failures both land on `status = 'rejected'`, and only one of them is
recoverable on our side. **`peerly_identity_id` is the discriminator.**

```sql
SELECT id, campaign_id, status, filing_url, peerly_identity_id,
       peerly_cv_verification_id, peerly_cv_status, internal_testing_at,
       kickoff_sent_at, agentic_run_id, updated_at
FROM tcr_compliance
WHERE campaign_id = <campaign_id>;
```

**`peerly_identity_id IS NULL` → recoverable here.** CampaignVerify rejected the
submission synchronously; `submitToPeerlyForAgent`'s rollback stamped `rejected` and
never persisted the identity (`rejection_source: cv_submit`). No CV request exists at
Peerly, so a clean resubmit is possible. Continue to Step 1.

**`peerly_identity_id IS NOT NULL` → stop; this is a Peerly-side problem.** The CV was
accepted at submit and later flipped `REJECTED`/`WITHDRAWN`, and
the CV status scan's `applyCvDetection` stamped the record
(`rejection_source: cv_status_check`).
A status reset here is a **no-op**: `submitToPeerlyForAgent` short-circuits on a
non-null `peerly_identity_id` and returns the persisted response without calling
Peerly at all. Nulling the identity column doesn't rescue it either — the resubmit
finds the same identity by `identity_name`, then `getCampaignVerifyRequest` returns
the existing rejected CV with a `verification_status`, so the helper **skips** CV
submission entirely and the corrected filing URL never reaches CampaignVerify. The CV
request has to be withdrawn/recreated on Peerly's side: escalate in the shared Slack
Connect channel (`SlackChannel.sharedGoodpartyPeerly10Dlc`), same channel the nightly
report's vendor escalations use.

As of 2026-08 all three currently-`rejected` prod rows are the second kind. Do not
assume the incident's shape is the common one.

Also bail out if `internal_testing_at` is set — that's a synthetic staff row (admin
checkbox or Test mode), not a real registration, and it never reaches `rejected` legitimately.

### Finding the rejection reason

There is **no rejection-reason column**, and `ComplianceStateOutput` carries no
`rejection_reason` field. For a synchronous rejection, look for `rejection_reason`
on the `ComplianceRejected` Segment event (`rejection_source: cv_submit`) or the
`bot-10dlc-compliance` Slack alert for the failed Peerly request.

A late `cv_status_check` event identifies the Peerly identity, not the reason.
Ask Peerly using that identity. For `status = 'error'`, look up the kickoff logs
by `campaignId` and `tcrComplianceId` to identify which pre-submit check failed.
A failed agent run may have no artifact.

Data-fixable reasons look like: `"FEC filing URLs are not allowed."`, a filing URL
pointing at `goodparty.org` or the candidate's own campaign site, a committee-name or
candidate-name mismatch against the state filing. Genuinely terminal reasons look
like: the candidate isn't in the state's filing record at all, or CampaignVerify
disputes the candidate's identity. When in doubt, ask in
`bot-10dlc-compliance` before spending a run.

## Step 1 — correct the underlying data first

Never reset the status before the data is right — you'll just re-fail and burn a
second run. Fix `filing_url` (and `committee_name` / `fec_committee_id` if those were
the mismatch) on `tcr_compliance`.

`filing_url` must be an **official election-authority filing page**. gp-api re-applies
its guards to the persisted value at submit time (`submitToPeerlyFilingSchema`), so a
bad value 400s rather than reaching Peerly: no `goodparty.org` host, no URL with
credentials, no `fec.gov` URL for a non-federal office (federal _requires_ one), and
not the candidate's own registered domain.

## Step 2 — clear the rejection

`rejected` and `error` both derive `tcr_rejected`, but they do **not** take the same
fix. Run the block that matches the record's `status`.

```sql
-- status = 'rejected' — CampaignVerify rejected at submit time.
UPDATE tcr_compliance
SET status = 'submitted'
WHERE campaign_id = <campaign_id>
  AND status = 'rejected'
  AND peerly_identity_id IS NULL;
```

```sql
-- status = 'error' — the kickoff handler rejected the record before Peerly.
-- `kickoff_sent_at` must also be cleared: sweepStrandedAgenticKickoffs only
-- re-dispatches records with status = 'submitted' AND kickoff_sent_at IS NULL,
-- so a status reset alone leaves the record stranded with no dispatcher.
UPDATE tcr_compliance
SET status = 'submitted',
    kickoff_sent_at = NULL
WHERE campaign_id = <campaign_id>
  AND status = 'error'
  AND peerly_identity_id IS NULL;
```

Preconditions, all enforced in the `WHERE` clauses above so a wrong-shaped record is a
0-row update rather than a bad write:

- currently `rejected` or `error`, matching the block you ran;
- `peerly_identity_id IS NULL`, per Step 0;
- the data from Step 1 is already corrected and committed.

A 0-row update means the record is not the shape you assumed — re-check Step 0 rather
than loosening the `WHERE`.

`submitted` is the right target, not `pending`/`approved`: those derive
`tcr_in_review`/`tcr_approved` and would make the agent skip submission entirely.
`submitted` + registered domain + published live site + no Peerly identity derives
`ready_to_submit`, which is exactly the precondition `submit-to-peerly` enforces.
(`awaiting_pin` is the same situation _after_ a Peerly identity exists — it is not a
reset target.)

Side effects of returning to `submitted`, all intended: the record re-enters
the twice-daily CV status scan (so the PIN gets detected and `CompliancePinSent`
fires), and it becomes eligible again for the nightly 10DLC report's stuck sections.

## Step 3 — verify the derived stage before spending a run

```
GET /v1/campaigns/tcr-compliance/admin/<campaignId>/compliance-state
```

`AdminOrM2MGuard` — reachable from gp-admin's user page 10DLC widget, or directly
with an `mt_*` M2M token. Expect:

- `stage: "ready_to_submit"` — the reset worked; proceed.
- `stage: "filing_review_hold"` — the reset landed, but the pre-submission check is
  holding the record on its filing URL. Correct the filing data (or apply the admin
  CV-validation override) before re-dispatching; a run now would fail at Step 6.
- `stage: "tcr_rejected"` — the update didn't land (0 rows, or you're on the wrong
  environment). Re-check Step 2.
- `stage: "pending_domain_purchase"` / `"pending_website_live"` — the rejection was
  masking a separate problem: the domain or the live site. The agent will now do that
  work itself on re-dispatch, which is fine, just expect a longer, pricier run.

`peerlyCvStatus` will read `null` here, and that is expected rather than
informative: `resolvePeerlyCvState` fires a live Peerly `retrieve_cv` only at
`awaiting_pin` — which by definition requires a Peerly identity, and the
recoverable case in Step 0 is precisely the one with no identity. So there is no
CV at Peerly to read, and a null is not evidence of anything either way. The same
null appears at `tcr_rejected` for the same reason.

If the record you are resetting **does** have a `peerly_identity_id`, you are in
the Step 0 second case and should not be resetting it at all — escalate to Peerly
instead of re-dispatching.

## Step 4 — queue a new compliance run

On the latest **Failed** native compliance run in gp-admin
(`/dashboard/agent-runs/<runId>`), choose **Retry compliance run** after fixing
its blocker. This also works for non-filing fixes, such as DNS, without editing
the filing or clearing an unrelated hold. Requires `write_agent_runs`.

For the same action over HTTP, use the staff machine credentials for the target
environment and send `{}`:

```
POST /v1/campaigns/tcr-compliance/admin/<campaignId>/agent-runs/<runId>/retry
```

If there is only retired run history or no native failed run yet, use
`POST /v1/campaigns/tcr-compliance/admin/<campaignId>/resubmit-agentic` with
`{}` after clearing the rejection. Neither route queues while the campaign is
unpaid, the filing still has status `rejected` or `error`, or a native run is active.
If the response names a recent dispatch claim but there is no active run, wait
5 minutes and try again. Do not clear the claim by hand.

**Verify the run:** HTTP 201 returns `{ "status": "queued", "runId": "…" }`.
Gp-admin opens that new run after **Retry compliance run**. For an API call or a
filing edit, take the returned or displayed ID to
`/dashboard/agent-runs/<runId>`. Confirm it is a new run for the campaign and
watch it move from Queued to Running or a terminal outcome. Queued does not mean
submitted to Peerly. A 409 means this request did not queue a new run.

## Step 5 — confirm the resubmit actually reached Peerly

A successful native run leaves `outcome: "submitted"` on the artifact. On the record:

```sql
SELECT status, peerly_identity_id, peerly_cv_verification_id, peerly_cv_status,
       pin_delivery_method, updated_at
FROM tcr_compliance WHERE campaign_id = <campaign_id>;
```

`peerly_identity_id` and a **new** `peerly_cv_verification_id` should now be
populated. The identity is expected to be one Peerly already had: the submit helper
looks up identities by `identity_name` and reuses a match, so the orphan minted during
the failed submission is adopted rather than duplicated. A second identity appearing
for the same committee means the identity name changed between attempts — flag it,
Peerly has to clean those up by hand.

Then the normal flow resumes: Peerly issues the PIN, the CV status scan
records the channel and fires `CompliancePinSent`, and the candidate enters the PIN in
the app.

## Known gaps

- **No admin endpoint resets the status.** Step 2 is a direct production database
  write, done by hand, with no audit trail and no guard rails beyond the `WHERE`
  clause. A `POST /v1/campaigns/tcr-compliance/admin/:campaignId/clear-rejection`
  (M2M-guarded, enforcing the `peerly_identity_id IS NULL` precondition) is the
  obvious fix and does not exist.
- **The filing row does not store the rejection reason.** Use the sources in
  Step 0 to diagnose it.

## Related

- `packages/gp-api/src/campaigns/tcrCompliance/AGENTS.md` — the compliance flow,
  stage derivation, sweeps, and the Peerly submit invariants.
- `packages/gp-api/src/campaigns/tcrCompliance/complianceSetupAgent/complianceSetup.prompt.ts`
  — the agent's own Step 1 stage table, including why it refuses at
  `tcr_rejected`.
