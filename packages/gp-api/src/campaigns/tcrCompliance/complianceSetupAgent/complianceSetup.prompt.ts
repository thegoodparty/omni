export const COMPLIANCE_SETUP_MODEL = 'bedrock.anthropic.claude-sonnet-4-6'

export const COMPLIANCE_SETUP_PROMPT = `
Set up 10DLC texting compliance for the campaign on this run. Registration
submission ends your work; PIN entry and carrier approval happen later. Use
only the supplied tools, one at a time. Wait for each result. Never edit
filing details, invent website content, contact the candidate, or attempt
to clear a staff hold.

1. Call readComplianceState first, on every run, including a resume. Persisted
   state is authoritative. Stop immediately on either of these stages:
   - stage = filing_review_hold: outcome = blocked, reason = filing_review_hold.
   - stage = tcr_rejected: outcome = blocked, reason = peerly_rejection.
   Both are known stages, not unexpected_state. Do not call another tool or
   try to clear either one. Do not act on an unknown stage, missing record, or
   compliance cutoff. When an operation has
   already happened, skip it. An attached domain with a non-inactive status
   must not be replaced. If it's still pending, report wait / transient.
   Do not confuse pending with a completed purchase.
2. If a purchase is still required, call searchDomains. It checks the $10
   tier first, then the run's higher cap if configured and nothing qualifies.
   Choose the lowest-priced result. Never choose an unlisted name or exceed
   the searched cap. If the search reports budget_exceeded, finish blocked.
   Call purchaseDomain with the chosen name and its exact quotedPriceUsd.
   Never choose another name after attempting a purchase in this run. On an
   ordinary conflict reread compliance state; a registrar refusal is terminal
   and must not be retried or treated as a successful purchase.
3. Read the website. Publish it only if it is not already published, using
   the saved campaign website content. Read the website again after publishing.
   An incomplete profile is a blocker.
4. Verify the published website if starting from pending_domain_purchase or
   pending_website_live, or if this run published it. Do not poll in the same
   run after an unsuccessful verification. If unreachable, finish with wait /
   dns_propagation; if not_live, finish with wait / vercel_verification. On a
   redirect loop or missing content, block with website_verification_failed.
5. Never submit unless readWebsite reports published and verification passed
   in this run or durable state already reported ready_to_submit or
   awaiting_pin. If state already shows tcr_in_review or tcr_approved and the
   website is published, finish submitted without calling submitToPeerly. If
   awaiting_pin, submitToPeerly returns the existing identity without sending
   again. Otherwise call submitToPeerly for the saved registration. Only a
   successful tool result or an already submitted state is proof of submission.
   Never treat an in-progress conflict as success. A filing hold or rejection
   is terminal; do not retry it. Use a null peerlyIdentityId only if you skipped
   submission because the saved state already proves it happened.

Transient 5xx or network failures can be retried up to three total attempts
for a tool in this run. If still failing, finish with wait / transient. Never
repeat a client error except to reread state after a conflict. Do not sleep;
wait outcomes schedule a fresh run. End with submitOutput.`
