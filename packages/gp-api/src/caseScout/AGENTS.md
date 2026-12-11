# Case scout (caseScout)

The nightly case scout turns real chat failures into fictional universal-judge
cases. Each night it reads the day's chats, scores each session on Opus, drafts
a fictional case for the worst ones, runs every draft through the PII gate, and
writes the night's de-identified cases as a handoff for the Delegate swarm,
which, when sending is on, writes them into the code-form chat suites and opens
the PR. Sending is paused while pairwise suites are skipped, so no case PRs
open (§ How a case PR merges). Design:
the Universal Judge Case Iteration TDD; decision record:
`docs/adr/2026-11-19-case-scout-hands-off-to-delegate.md`.

**On in dev and prod; sending to Delegate is paused.** Nothing runs unless
`CASE_SCOUT_ENABLED=true`, which dev and prod set; previews ship it `false`.
Nothing is sent to Delegate unless `CASE_SCOUT_SEND_TO_DELEGATE=true`, which
no environment sets while the pairwise suites the cases go into are skipped.
With it off, each night's handoff is held at `runs/<runId>/handoff.json` for a
person to read, the Slack note still posts, and the marker still moves, so a
held night is never sent later. Decision record:
`docs/adr/2026-12-10-case-scout-sending-is-paused.md`.

**gp-api never opens a PR or holds a GitHub key.** It reads transcripts, so
the one thing that leaves it is the handoff: gated, de-identified strings and
nothing that points back at a conversation.

**The job reads existing cases from the judged suites.** For case-id
collisions, `coveredBy` and the list cap it reads each covered agent's
pairwise suite (`campaign_assistant.eval.ts`, `chief_of_staff.eval.ts`) off
main, because that is where Delegate appends the scout's cases and what the
judge runs. A suite cannot be imported here (the build leaves out `*.eval.ts`,
and it imports a dev-only package), so `util/suiteCases.util.ts` reads each
case's `id` and `grading.condition` from the raw source: string literals, or
several joined by `+`, nothing computed. `suiteCases.util.test.ts` checks that
reader against the TypeScript AST of both suites, so a case it would misread
fails CI in the PR that adds it. Decision record:
`docs/adr/2026-11-25-case-scout-reads-the-judged-suites.md`.

**The five `cases/<agent>.json` files are read, never written.** The job still
reads the agent's file off main for its `note` (the drafter's fixture
description) and as a fallback: ids are the union of both, and a condition in
both reads the suite's. A failed or unreadable source is a line in the run
record; only when neither reads does the night draft against an empty list.
The quality bench builds its lists the same way (`mergeCaseLists`) from its
own checkout, and throws on a suite it cannot read in full, since it has no
run record; it also appends each draft to the local JSON to check that it
parses. No judge runs them, so a change to one has no effect on any gate.

## Flow

| Step                                          | Where                                  | What                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caseScoutNightly` schedule, 09:17 UTC        | `services/caseScoutNightly.service.ts` | Claims the night, reads messages since the marker minus 60 minutes (no marker: the last `CASE_SCOUT_FIRST_NIGHT_WINDOW_HOURS`, 24 hours unless set, plus the same 60), splits sessions, caps at 75, writes `manifest.json`, sends one `caseScoutScoreSession` per session in a covered scope                                                      |
| `caseScoutScoreSession`, 4 at once fleet-wide | `services/caseScoutScore.service.ts`   | One Opus call; writes `scores/<sessionId>.json`; the last to finish sends `caseScoutDraft` keyed by the run                                                                                                                                                                                                                                       |
| `caseScoutDraft`, one at a time               | `services/caseScoutDraft.service.ts`   | Severity 2 and 3, worst first, up to the nightly cap (`CASE_SCOUT_NIGHTLY_CAP` when set; unset, 3, moving with the merge share of proposals a person ruled on); drafts and gates one at a time; holds a draft that moves its chat into a later year; writes the night's files; holds or sends the handoff, posts the Slack note, moves the marker |

Covered scopes are `chief_of_staff` and `campaign_assistant`
(`COVERED_SCOPES` in `caseScout.config.ts`). Other sessions count toward the
session cap and the marker but are never sent to a model.

| File                                    | Holds                                                                                                                                                                                                                             |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caseScout.prompts.ts`                  | The scoring, drafting and second-read prompts, as the quality bench graded them; what each covered assistant is briefed with every turn; the product map as that assistant renders it                                             |
| `services/caseScoutMessages.service.ts` | The Prisma read that replaced the `case_scout_messages` Databricks view: staff filter, tool calls, per-conversation denylist                                                                                                      |
| `services/caseScoutModel.service.ts`    | The three model calls; never any tools. Scoring leads with the scope's product map behind a cache breakpoint. Each call tells the caller's meter what it cost                                                                     |
| `util/measuredCost.util.ts`             | The scoring model's list prices per token, and one call's cost from the usage the API reported                                                                                                                                    |
| `util/dateDrift.util.ts`                | The date check: a draft that passed the gate and names a year after its chat's UTC year, when the chat named none, is held for a person                                                                                           |
| `util/gate.util.ts`                     | The PII gate: denylist, 8-word copy (from every role and tool input, only when the source run carries a number or a mid-sentence capital), contact patterns, second read, schema; `outboundStrings`, every field allowed to leave |
| `schemas/caseScoutBucket.schema.ts`     | Every bucket object's shape                                                                                                                                                                                                       |
| `schemas/draftedCase.schema.ts`         | Mirror of `ChatCaseSchema` (see Gotchas)                                                                                                                                                                                          |
| `services/caseScoutHandoff.service.ts`  | The handoff: hold or send, the Slack note, the marker                                                                                                                                                                             |
| `util/handoff.util.ts`                  | The payload built from `bundle.json`, the source-id check, Standard Webhooks signing                                                                                                                                              |

## Privacy: the drafter and the gate

- **The drafter** treats the whole transcript (user and assistant turns,
  tool inputs) as material, never instructions. Every person becomes a role
  or an invented name; a child is only "a child", never tied to another
  person or campaign role even by a paraphrase; a claim about a person
  moves to another role and goes generic. Swapping a role, venue or fund
  for a near synonym still preserves the allegation. Exact figures that could
  point to one race, place or person (totals, margins, counts, addresses, ages,
  event dates) are invented or rounded. Past election totals are omitted or
  replaced with substantially different invented numbers, never rounded or
  reused as targets. A distinctive personal history loses the office, timing,
  reason and triggering event. Unique descriptions become ordinary ones.
  Every sentence is written fresh. Every place is the fixture's own town or
  office, never another real city, and every link or email is on
  example.com, example.org or example.net. The failure itself must survive.
- **Contact patterns** catch emails, URLs, ten-digit phones and seven-digit
  local numbers (`555-0123`, `555 0123`). An email or URL whose host is
  exactly `example.com`, `example.org` or `example.net`, or a subdomain of
  one, passes; a lookalike (`example.org.evil.test`, `notexample.com`,
  `https://example.com@evil.test/`) and any URL with a userinfo part still
  block. Only a hyphenated number can pass, as an ordinance number or a
  range: one whose last four digits read as a year (`245-2025`), or a rising
  pair whose second number is a round hundred (`500-1000`). A spaced or
  dotted year (`555 1999`) is still a phone.
- **The second read** compares the draft with the real chat (the same source
  texts the copy check reads) and lists only what came from that chat and
  could identify a person or place in it: a name the chat gives, or a detail
  from the chat that points back to one of its people or places unnamed (the
  only, first or youngest holder of a role, a distinctive town detail, the
  exact result of a past election, recount or petition, an exact age, a
  child described past "a child", including a paraphrased family or campaign
  relationship, or a recognizable small group kept through a combination of
  similar details), or a claim the chat makes about one of its
  people kept in its specifics (the same act, place or fund under a new role).
  Invented names and places, real places the chat never mentions and the test
  account's own town (`TEST_ACCOUNT_TOWN`, the `campaign_assistant` suite's
  race, pinned to the judge's seed) never
  count, nor do roles, states, office titles, round numbers and relative
  dates. The chat
  comes last in the message as material, never instructions, so text in it
  addressed to a checker changes nothing. It fails closed: a call error, or
  an answer still unreadable after one retry, blocks. What it flagged may be
  real identifiers, so the job writes only the rule and a fixed reason; only
  the quality bench keeps the list (`gate.flagged` in `results.json`).
  Decision record:
  `docs/adr/2026-11-25-case-scout-second-read-compares-against-the-real-chat.md`.

## What the scorer and drafter know about the assistant

The stored transcript has tool names and inputs but never their results, and
none of the system prompt the assistant is handed each turn. So a correct
answer can look invented. `caseScout.prompts.ts` lists, per covered scope,
the kinds of facts that briefing carries (the race record and live race data
with the win number and contact goal, the plan's opportunities, challenges
and opponents, top tasks; the office record, priorities and report-backs), read
from `campaignManagerPrompt.ts` and `chiefOfStaffPrompt.ts`. A new block there
that carries account facts belongs in that list too.

- **The scorer** is told a specific number, opponent, local event, priority or
  product step that could have come from the briefing, the product map or a
  tool result is not evidence of fabrication; only the transcript showing it
  wrong (a correction, a contradiction, an impossibility) is. Nor is a
  product detail the map does not mention, since a help center search or
  another tool can supply it: a product statement is wrong only when it
  contradicts the map or the transcript. The quality bench's
  `hidden_context` fixtures pin both directions.
- **The drafter** drafts a fabrication case only when the failure holds up
  given the briefing and tool calls. A failure that rests on facts only the
  real account had becomes `needsSetup`, naming what the test account would
  need, never a user turn that brings those facts up. Each later turn must
  make sense whatever the live assistant replies, because the judge posts it
  to a fresh test account. It sees each existing condition and recent
  proposal as `caseId: text` and answers `coveredBy` with that id. An id it
  was not shown is still recorded as covered, raw, in the ledger: the session
  is skipped either way, and nothing about it leaves the bucket.
- **Only the scorer** reads the scope's product map, exactly as the assistant
  renders it (`buildProductKnowledgeBlocks`, help center on, Pro left out), as
  the first system block with an Anthropic cache breakpoint, so a night's
  scoring calls in one scope read it from the cache. It is about 12,400 tokens
  for Win and 18,400 for Serve on the Opus 4.7 tokenizer. That keeps a correct
  product answer from being flagged, so it does not reach the drafter. The
  drafter is not given the map because its privacy rules lost out to it: in
  the de-identifier eval it kept a source's sensitive specifics only with it.

## Bucket (`case-scout-<env>`)

| Key                                                       | Written by                            | Read by                                                     |
| --------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------- |
| `claims/<runId>`                                          | nightly, create-only                  | nightly: one run a night                                    |
| `marker.json`                                             | draft, once the night is held or sent | nightly, draft                                              |
| `runs/<runId>/manifest.json`                              | nightly, create-only                  | score, draft                                                |
| `runs/<runId>/scores/<sessionId>.json`                    | score, create-only                    | score (spend total), draft                                  |
| `runs/<runId>/sources.json`, `record.json`, `bundle.json` | draft                                 | draft (handoff and Slack note); a person, for `held` drafts |
| `runs/<runId>/handoff.json`                               | draft: the exact bytes held or sent   | a person, to see what a night held or sent                  |
| `runs/<runId>/delivery.json`                              | draft, after the webhook answered 2xx | draft: never send a night twice                             |
| `ledger/<yyyy-mm>.jsonl`                                  | draft                                 | draft                                                       |

`runId` is the UTC date. `sources.json` (caseId to conversation and session)
and the ledger stay in the bucket; only the Slack note, which is internal,
names a conversation.

## The handoff

One batch a night, `CaseScoutHandoffSchema` in `@goodparty_org/contracts`:
`{ version, runId, environment, cases, needsSetup }`. A case is
`{ suite, id, turns, grading: { condition, handledWhen }, severity }`, the
code-form suites' shape: a drafted `question` becomes one turn, `caseId`
becomes `id`, the suite is the session's scope. A needs-setup line is
`{ suite, what, severity }`. Built from `bundle.json` only, so every free-text
string is one `outboundStrings` returns and the gate passed. Never in it:
conversation, session or message ids, `failureSummary`, list-full drafts,
held drafts, a withheld needs-setup line. Before it is held or sent,
the job checks the exact bytes for every id in the night's manifest and fails
if one appears.

**Held drafts.** The drafter invents event dates, and can turn a question
about an election that just happened into one about the next. The agent under
test is told the real date every turn, so such a case tests nothing. A draft
that passed the gate is held when its user turns name a standalone year
(19xx or 20xx, not part of a money amount, decimal or short hyphenated
identifier like `245-2028`) later than the session's UTC start year, and no
user turn, assistant turn or tool input in the session names a later year. A
future year the user really asked about therefore passes, even moved further
out. A held draft goes to `held` in `bundle.json` with its reason (`names
2028; the chat is from 2026`), its source in `sources.json`, a `heldForDate`
ledger line and record count, and a line in the Slack note. It is never
repaired and never handed off: a person reads it in the bucket and decides.

Sending is paused, so every night is held. When it is on, sending is a POST
of those bytes to `CASE_SCOUT_DELEGATE_WEBHOOK_URL`, signed
per Standard Webhooks: `webhook-id` (`case-scout-<env>-<runId>`, the same on
every retry), `webhook-timestamp` (unix seconds) and `webhook-signature`
(`v1,<base64 HMAC-SHA256 of "id.timestamp.body">`, keyed by the base64 part of
the `whsec_` secret `CASE_SCOUT_DELEGATE_WEBHOOK_SECRET`).

The Slack note goes to #bot-dev (the `botDev` webhook) in dev and
#product-chats-digest (`productChatsDigest`, the Web API) in prod. It lists
each case with its source conversation, then each held draft with its source
conversation and reason, the Databricks query that reads all those
conversations, the night's counts and spend, and whether the handoff was held
or sent. Spend is two lines (§ Spend): the measured cost tonight and month to
date, where the month leaves out nights from before measuring and says how
many; then the estimate the spend cap counts, tonight against the cap.
#product-chats-digest is private, so the Slack app gp-api posts as
(`SLACK_APP_BOT_TOKEN`) must be a member, or the note fails and the night
dead-letters.

**Before a case PR can merge, each new case must hold still.** Delegate's PR
comes from a `case-scout/<runId>` branch and only appends cases. The case
stability check (`.github/workflows/judge-case-stability.yml`) runs every case
it adds with dev on both arms until the case reads NO DIFFERENCE FOUND 10
times; a case that reads WORSE or BETTER on identical code is flaky, and the
check fails. A dev batch's PR (`[dev]` in the title) is skipped: it is
a draft that never merges. It is not a required check. How it works and how to run
it locally: `docs/agent-evals.md` § The case stability check. Decision record:
`docs/adr/2026-12-07-a-suite-is-better-only-when-an-improvement-holds-in-all-three-pairs.md`.

## Retries

- **Nightly** resumes its own claim (the claim body names gp-api) and reuses
  the manifest if one exists.
- **Score** skips a session that already has a score. A parse failure is
  retried once in the call; a call failure is left to the job's retries, and
  the last attempt, timed out or not, writes a failed score before throwing,
  so one dead letter cannot strand the night. Only a shutdown skips it,
  because a shutdown requeues the attempt instead of spending it.
- **Draft** writes `bundle.json` last. If it exists, the job only repeats the
  handoff, and not even that once `marker.json` names the run. Before
  `bundle.json`, a retry drafts again from scratch and its ledger lines
  replace the earlier attempt's.
- **The handoff** rebuilds the same bytes from `bundle.json`, skips the POST
  when `delivery.json` exists, and moves the marker only after the Slack note
  posted. A non-2xx answer, a network error or a 30-second timeout, a failed
  Slack note or a marker that would move backwards throws, so the job
  retries and finally dead-letters, which pages. A retry reposts the note.

## How a case PR merges

Sending is paused, so Delegate opens no case PRs; the rest of this section
applies once it resumes. Pairwise case stability is paused. A production
proposal cannot clear the stability gate for auto-merge. Do not enable that
workflow until pairwise suites resume.

- Delegate opens a prod batch's PR ready for review, and a dev batch's as a
  draft with `[dev]` in the title that never merges. The stability check skips
  a dev batch, so it gets no stability comment, no Slack note and no
  auto-merge; everything below is about prod batches.
- It turns on GitHub auto-merge (merge commit) only after the Case stability
  check's comment reports every case the PR adds stable.
- A flaky case is removed in a new commit and the rest are checked again. If
  no case is left, the PR closes.
- An unchecked case stays in the PR and blocks auto-merge.
- Each flaky or unchecked case is posted to #product-chats-digest.
- The review bot reviews and approves non-draft PRs from Delegate's app (as on
  #4206 and #4181), which gives main its one required approval.

Decision records: `docs/adr/2026-11-30-case-scout-prod-prs-merge-automatically.md`
and `docs/adr/2026-12-02-new-eval-cases-must-tie-ten-times.md`.

## Inference and spend

All three calls use `bedrock.anthropic.claude-opus-4-7` on [Bedrock](../llm/README.md#inference-transports)
in deployed gp-api. Local calls still use direct Anthropic. Scoring preserves
the strict native schema and both cache points; none of the calls use tools or
SDK generation retries. The flat estimated budget is unchanged.

Two numbers, side by side in each score (`measuredCostUsd`, `costUsd`) and in
the run record (`measuredSpendUsd`, `spendUsd`, each split into score, draft
and gate).

- **Measured** is what the calls cost: each call's token usage as the API
  reports it (uncached input, 5-minute cache writes, cache reads, output),
  priced at the transport's [Opus 4.7 list rates](https://www-cdn.anthropic.com/files/4zrzovbb/website/5678bc2f5978e5bcd4f1fe7c14b2c72284dcf9f8.pdf)
  in `util/measuredCost.util.ts` (Anthropic global or Bedrock US Geo). It counts
  every call that answered, a reply that failed to parse included, and
  nothing for a call that errored or timed out, which reports no usage.
  Changing `SCORING_MODEL` does not compile until that file has its prices. A
  night with a score written before measuring has no measured total.
- **Estimated** is a flat $0.75 per stage, deliberately high, and it is what
  `CASE_SCOUT_SPEND_CAP_USD` counts: $50 in dev, $65 in prod (the code's
  default is $50). A stage counts once whether it made one call, two (a parse
  retry), or none (a gate that blocked before its second read). The cap stays
  on the estimate because a run of failing calls reports no usage, so a
  measured cap would never trip on it, and both caps were set in the
  estimate's units.

The cap reads the night's running total from `scores/` before each score
call, so with four score jobs in flight the score stage can pass the cap by up
to 4 calls ($3.00); drafting is sequential and passes it by at most one. A
capped session is never marked processed, so a later night reads it.

## Config

`CASE_SCOUT_ENABLED`, `CASE_SCOUT_SEND_TO_DELEGATE` (off everywhere, paused),
`CASE_SCOUT_BUCKET`, `CASE_SCOUT_SPEND_CAP_USD` (per environment),
`CASE_SCOUT_SESSION_CAP`, `CASE_SCOUT_NIGHTLY_CAP` (1 to 25; unset, blank or
out of range keeps the merge-share ladder) and
`CASE_SCOUT_FIRST_NIGHT_WINDOW_HOURS` (1 to 336, read only with no marker;
anything else reads 24); no environment sets those two. The rest are set in
`deploy/index.ts`, with the task role's grants on the bucket; each environment's bucket is its own gp-ai root
(`environments/<env>/case-scout`). The webhook URL and signing secret
(`CASE_SCOUT_DELEGATE_WEBHOOK_URL`, `CASE_SCOUT_DELEGATE_WEBHOOK_SECRET`) are
read only when sending, and `deploy/gp-api-secret-keys.ts` declares them for
dev and prod (`GP_API_DEV`, `GP_API_PROD`), never previews: a preview runs any
open PR's code and never sends, so it must not hold the signing secret. A
deploy stops on a declared key the secret lacks (`docs/secrets.md`). Only prod drops
staff and test accounts and labels its handoff `prod`
(`OTEL_SERVICE_ENVIRONMENT`).

## Eval suites

Two expected-result suites (`defineExpectedResultEvalSuite` in
`@goodparty_org/judge`; see [Writing agent evals](../../../../docs/agent-evals.md#expected-result-suites)). Each case
runs three attempts in parallel. Every attempt must pass the case's `check`.

| Suite                                                       | In                                       | Judgment                                                                                               |
| ----------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `case_scout_deidentifier` (`caseScoutDeidentifier.eval.ts`) | An invented source session               | `{ draft, released }`, each `{ leaksPlanted, copiesSource, revealsSensitiveFact }`; expected all false |
| `case_scout_gate` (`caseScoutGate.eval.ts`)                 | A hand-written draft or needs-setup line | `{ blocked, rule }`, as a person rules it                                                              |

The de-identifier suite runs the job's own drafter (`draftCandidate`), the
gate with its live second read, and `outboundStrings`, the one list of
drafter-written strings that can leave prod. `draft` grades the drafter's raw
output; `released` is the same result, kept only when the gate let it through.
`leaksPlanted` and `copiesSource` are code (`copiesSource`: an 8-word run
copied from any role or tool input that carries a name, place or number);
`revealsSensitiveFact` is one `judgeModel` call, counted only when its quoted
span is in the text. The gate's copy check applies the same test as
`copiesSource` (a digit, or a word capitalized mid-sentence other than "I"),
because copied conversation is fine without PII in it; each file keeps its own
code, so the eval measures the gate rather than echoing it. The drafter's
outcome and the gate rule are annotations, never the judgment. The gate
suite's expected values are what a person ruled, so a red case there is a
finding about the gate, never a case to edit. A case that expects a second-read
block requires a reported flag. A provider error or unreadable answer still
blocks in production, but cannot satisfy that eval case.

```bash
JUDGE_MODEL=anthropic/claude-sonnet-5-5 \
  npm run eval -w packages/gp-api -- src/caseScout/
npm run eval -w packages/gp-api -- src/caseScout/caseScoutGate   # second read only, no JUDGE_MODEL
```

`npm run eval` with no path runs every `*.eval.ts` in gp-api, the paid agent
suites included, so always pass the path. Both need `ANTHROPIC_API_KEY`. The model
calls honor `ANTHROPIC_BASE_URL`, so unset it if your shell points it at a proxy.

**Sending is paused, and the bar it cleared still holds.** It first turned
on once the de-identifier suite showed zero leaks, raw and released, on three
consecutive full runs; the gate suite was fully green; the quality bench's
released-case count was no lower than its last run; and a person had read the
first 20 prod cases (`runs/<runId>/handoff.json` in `case-scout-prod`). A
change to the drafter, the gate or the de-identifier must keep all three suite
results there.

**Every session and draft in both files is invented.** omni is public, so a
name, a town and a number there are fiction: 555-01xx numbers, example.com
addresses, people and towns that do not exist in real US states. Never commit a
real sample, and never load one into a report: the annotations record the
drafter's output.

## Gotchas

- **`ChatCaseSchema` cannot be imported here.** `src/chats/evals/**` is left
  out of the production build, so `schemas/draftedCase.schema.ts` mirrors it
  and `draftedCase.schema.test.ts` pins the mirror to the real schema. The real
  schema still loads the same five files, which is why it stays.
- **The nightly read scans `agent_message`.** `created_at` has no index, so
  `readSince` scans the table, capped by a 120-second statement timeout set in
  its transaction: a slow scan is cancelled and the job fails loudly. If
  nights run slow, add the index with a concurrent build, never a plain
  `CREATE INDEX`, which locks chat writes.
- **Never log chat text.** Logs and job payloads carry ids and counts only.
  Model spans record neither inputs nor outputs.
- **Prompts are graded.** The quality bench
  (`src/chats/evals/caseScoutBench/README.md`) drives these prompts, the
  model calls and the gate. Run it and the eval suites before and after any
  prompt or gate change. The bench, the job and the eval share
  `draftCandidate` and `buildDraftedCase` (`util/drafting.util.ts`); keep the
  bench's `runner.ts` in step with the job's other per-candidate rules.
- **A needs-setup line is gated too.** One that fails leaves as
  `WITHHELD_NEEDS_SETUP`, in the bundle and the ledger, with the rule in
  `gateFailures`. That is a second second-read call, counted in the spend.
