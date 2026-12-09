# Judge

`@goodparty_org/judge` — a small eval framework for background agents, like
Vitest for agents. It brings a base URL and a candidate URL into comparable runs
and grades the pairs.

For choosing, writing, and running suites, see [Writing agent evals](../../docs/agent-evals.md).
For the opt-in runner in `src/pairwise/`, see [Run the agentic pairwise judge locally](../../docs/agent-evals.md#run-the-agentic-pairwise-judge-locally).
The PR guard still uses the runner described below.

## Rules, enforced by construction

- **Every case runs 3 times on each side.** `ATTEMPTS_PER_PASS`, not
  configurable. A case whose completed first pass confirms a regression runs 3
  more, the re-check, at most `MAX_RECHECKS` (4) cases a suite.
- **Every run gets a new test user**, and so a new org, through
  `@goodparty_org/test-users`. A case's three attempts share the suite's
  `profile`, so only the identity is new. Leave `profile` empty unless a case
  reads the name: it is also the campaign slug, and gp-api stops after 100
  suffixes on a shared dev database, so a suite reusing one name fails every
  run at test-user setup once that namespace fills.
- **Output is a non-blank string**: the exact text the judge reads. A background suite
  serializes its artifact.
- **Setup goes through public routes, or runs another agent.** Never writes rows.
- **No page replay, no pinned data version.** Both arms run at once, so the web
  and the voter mart are the same for both.
- **A suite never writes an org.** It writes the input shape the run route takes
  (`organization_slug` included, from `ctx.org.slug`) for both arms.

## Implementation

Vitest runs three attempts per case, and three more for a case it re-checks
(attempts 4 to 6). Pairwise attempts grade both output orders. A single unjudged
pair in either pass fails the case and the suite. The run routes do not expose
engine identity today; annotations say `not reported` when it is missing.

| File                              | What                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/pairwise.ts`                 | Suite registration, per-case execution, and verdict                                      |
| `src/suite.ts`                    | Suite definition types and validation                                                    |
| `src/arm.ts` and `src/apiRoot.ts` | Test-user context, API-root discovery, and run-route preflight                           |
| `src/runAgent.ts`                 | Agent run and polling routes                                                             |
| `src/chatTurns.ts`                | Chat turns: opens the conversation, posts each turn, reads SSE                           |
| `src/grade.ts` and `src/stats.ts` | Blinded grading and case-level verdicts                                                  |
| `src/noiseList.ts`                | Case criteria that regress with no change, so never make WORSE                           |
| `src/armVersion.ts`               | Reads each arm's `/v1/version` commit and watches the candidate                          |
| `src/stop.ts`                     | What ends the invocation early, and the reason it reports                                |
| `src/reporter.ts`                 | Markdown verdict table, arm versions, the results JSON, and the replies file             |
| `src/guard/`                      | The PR guard's picker, code map and verdict mapping                                      |
| `src/guard/reach.ts`              | What a changed path can reach: the preview's build inputs, the code map's bound          |
| `src/guard/diffFiles.ts`          | The picker's diff, per file, within a byte budget                                        |
| `src/guard/baseDrift.ts`          | Whether a base change reaches a suite: the skew skip and the VOID rule                   |
| `src/stability/`                  | The case stability check: one new case run until it settles (stable, flaky or unchecked) |
| `src/caseConsistencyCli.ts`       | How consistently each case's replies meet its pass rule, read from saved results files   |

## The grader

One pair per attempt, three pairs per case. The grader reads the pair in both
orders without knowing which output is the candidate. It identifies concrete
behavior changes, not differences in style. A tie means both orders found no
material difference. Disagreements are recorded separately. The `handledWhen`
rule is another source of evidence: one output fully meets it and the other
does not.

Each grading order is retried on its own, up to `GRADING_TRIES` (3) tries,
when its answer does not parse (`NoObjectGeneratedError`), does not read each
criterion once (`IncompleteGradingError` from `readSlotVerdict`), or meets a
429 the AI SDK's own retries did not clear. The wait is the 429's
`retry-after-ms` or `retry-after` header, capped at a minute, else backoff
(2 s and 4 s; 15 s and 30 s for a rate limit). Every other error is thrown on
its first try, so a refused credential still stops the run. A try that returns
a usable reading is final: the other order is never re-asked, and only the
successful call's usage is counted.

Each order keeps its `tries` and the answering call's `finishReason` and token
usage, and the results file carries them, so a retry that recovered is visible.
When every try fails, `GradingFailedError` carries each try's failure, finish
reason and token counts (`failedTries`, also on the not-judged attempt), and its
message lists them before the last error, because the report shortens it.

`generateObject` from `ai` with a Zod schema — never a provider SDK — so
`JUDGE_MODEL` is the only thing naming a provider. `src/model.ts` maps a known prefix (`anthropic`) to that provider,
so `anthropic/claude-sonnet-5-5` needs `ANTHROPIC_API_KEY`; a prefix it does not
know goes to the AI SDK's default provider, the gateway, which needs
`AI_GATEWAY_API_KEY`. The call sets its own output cap,
`GRADING_MAX_OUTPUT_TOKENS` (128,000, `claude-sonnet-5-5`'s maximum): thinking
counts against it and cannot be turned off, and a provider whose model table
lacks the id sends its own fallback instead (4,096 in `@ai-sdk/anthropic`
3.0.86, which cut gradings off before they parsed).

The verdict does not pool votes across cases. Both grading orders must
identify the same criterion and direction, and the change must recur on the
same case: a regression in at least two attempts (`CONFIRMING_ATTEMPTS`), an
improvement in all three first-pass attempts (`ATTEMPTS_PER_PASS`), since
nothing re-checks one. A suite is **WORSE** only when some case
also passes a re-check: a second pass of that case confirms a regression on the
same criterion, at least 5 of the 6 attempts read it worse and none better
(`REPEAT_ATTEMPTS`), and the case and criterion are not on the noise list.
Every other first-pass regression is a **possible regression**: listed, never
WORSE. A re-check that could not run (the base or candidate changed or the base
commit could not be read) does not count; one skipped for the cap does not
invalidate the suite. A suite with any unjudged pair is **CAN'T JUDGE**, even if
another case confirmed a regression. Otherwise, if nothing is WORSE, a confirmed
improvement makes it **BETTER**. An improvement read in two of the three
first-pass attempts is a **possible improvement** (`possibleImprovements` on the
case tally and the suite verdict): listed, never BETTER. Pass 2 never counts
toward an improvement. With neither, it is **NO DIFFERENCE FOUND**. Improvements on
other cases never offset a regression. `readRecheckedCase` in `src/stats.ts`
holds the rule; `src/recheckReplay.test.ts` replays it on the noise audit's
run pairs, so the rule and its published false rate cannot drift apart.

The runner reads each arm's commit at suite start, before every arm run and at
suite end. A candidate that serves a new commit, or stops answering, mid-run
starts no more agent runs, and the suite is **VOID** whatever its pairs say.
Base commits are only recorded; the guard decides with git whether a base
change reached the suite.

## Adding to the noise list

`src/noiseList.ts` is keyed by suite, case id and criterion, and lives here
rather than in the eval files, because an eval-file edit puts the suite on the
guard's floor and buys a run. The bar for an entry: the same case regressed on
the same criterion on two runs whose diff could not reach the suite. Name both
runs. Its test fails when a listed suite or case id no longer exists. Keep it
short: each entry is a criterion the judge is blind to on that case.

## An unjudged pair fails the suite

The judge compares two usable outputs. A thrown run, a completed agent run
with no artifact, or a blank or non-string output never reaches the grader. Do
not substitute `[the run failed: ...]`:
that lets the grader reward the arm that happened to run (PR #3926).

If either arm cannot produce output, or grading either order still fails after
its retries, the case throws and the suite reports **CAN'T JUDGE**. This applies
to attempts 1 to 3 and re-check attempts 4 to 6. A fully judged tie counts as a
judged pair. The report keeps partial evidence and lists the case, attempt, side,
run IDs and error for every failure. The suite's counts include both passes;
if both arms fail on one attempt, that is one unjudged pair.

The preflight asks each arm for a run ID no arm can hold
(`GET .../v1/agents/runs/<random uuid>`). Its guard answers 401, or its handler
answers 404 for the missing run. Nest's `Cannot GET ...` 404 instead fails the
suite before a single agent run or grading call is spent.

## A run that cannot judge stops the invocation

A configuration failure ends the invocation at the case that met it, instead of
letting the sweep finish and then reporting what was left. Two qualify, and only
these:

- **The grader's credentials are refused.** `src/stop.ts` reads the AI SDK's own
  error: a missing provider key (`LoadAPIKeyError`), or a provider answering
  401/403. Nothing later can be graded, so no later attempt, test user or
  grading call is started.
- **A case produced no first-pass judgments.** None of its three first-pass
  attempts could be judged, so the invocation stops. The reason names the
  sides that failed (the base, the candidate, the grader).

A stopped run is **CAN'T JUDGE** whatever it had already graded: `readVerdict`
takes the stop before it reads any case, so a WORSE or BETTER reading from an
invocation that could not finish is not reported as a comparison of two builds.
The evidence stays in the report and the artifact; the label does not invite a
rollout on a region the run never reached.
What it did grade stays in the report as evidence. The failure that stopped it
goes in the job summary's **Stopped early** table, naming the arm or grader and
the case, as a fixed phrase per cause: never the provider's message, a case
input, an artifact or a credential.

What does not stop it:

- **A WORSE verdict.** A regression a case repeats is a real finding, so the
  remaining cases and suites run and the ordinary gate applies.
- **A partial case.** A single unjudged pair fails its suite without stopping
  other cases or suites. A failure that recovers on retry is not unjudged.

How far a stop reaches: each case dispatches its attempts at once, so attempts
already in flight finish, and a background run already started is not cancelled
because the run routes have no cancel. What a stop prevents is new dispatch.
`JUDGE_STOP_FILE` is where a stopped worker writes the reason, at the moment it
identifies the cause rather than at the end of its run: a sibling's queued file
reads it at registration, which can happen while the stopping worker still has
attempts in flight. A suite file that reads it starts no case and fails rather
than skips, and the guard makes CAN'T JUDGE the headline even when another suite
finished WORSE.

## Debugging a CAN'T JUDGE

1. Read the job summary's **Why pairs were not judged** table first: per
   suite, attempts the base or candidate failed to answer, pairs the grader
   failed to grade, and attempts a stop never ran. An arm that failed to
   answer is about that build; a grader failure is about the judge. Then the
   **Not judged attempts** table: each row names the case and attempt, which
   side failed (`base`, `candidate`, or `grader`), its run IDs with status,
   and the error.
2. `base`/`candidate` with no runs: the arm failed before `runAgent`, so at
   test-user setup. Search that arm's gp-api logs for the 500 (e.g. `POST
/v1/elected-office`).
3. `base`/`candidate` with a run: look the run ID up in that arm's logs or its
   `AgentRun` row. `superseded` means the run was replaced, for example after
   its definition changed. A 401 while the run is still going means the arm's
   token passed its hour:
   `src/arm.ts` renews it from the same Clerk session before that, so a 401 here
   means the renewal itself failed, not that the attempt ran too long.
4. `grader`: the judge model's answer failed the grading schema or the call
   errored. `The grader failed 3 tries` means a retryable failure (unparseable,
   incomplete or rate limited) recurred on every try; any other error was not
   retried. After 3 failed tries the message lists each try's finish reason
   and input/output tokens: `length` is an answer cut off at the output cap
   (or, rarely, the context window), `content-filter` a refusal, `stop` a
   finished answer that still failed the schema, and `rate limited` a try that
   got no answer. The guard comment counts how the last try ended across the
   pairs the judge failed to grade, with `other error` for one never retried. Rerun one case locally (`-t <case>`) with base and candidate both set
   to the same URL to separate the grader from the arms, and catch
   `NoObjectGeneratedError` for `.text` and `.cause` to see the raw answer.
5. Full per-run records are the `pairwise-run` annotations. Vitest's default
   reporter prints them only for a failed test (`--reporter=verbose` prints
   them for every test), and CI keeps none of them. Their `output` is an
   excerpt; the whole replies are in a local stability run's
   `run-NN.replies.md` (`--replies`).
6. The **Re-check** column explains why a re-check did not run or did not count.
   A base or candidate change between passes is fixed by running again; pass 2's
   failed attempts are in the not-judged table as attempts 4 to 6.

## Debugging a VOID

1. Read the job summary's **Arm versions** table: the commits each arm served,
   in order.
2. Two candidate commits: a push or a merge reached the preview mid-run. Run
   again once the preview is still.
3. Two base commits, from the guard: dev deployed a change that reaches the
   suite, or git could not read the diff between them. The guard comment's
   per-suite line says which. Run again, or update the branch.

## Reading a verdict from CI

The job summary is a page the GitHub API does not expose, so an agent reads the
verdicts from the run's artifact instead:

```bash
gh run download <run id> -n judge-eval-results
```

That file holds the verdict, the evidence behind confirmed changes, and both
grading orders' reasoning and `handledWhen` answers for each attempt. Get the
run ID from `gh run list --workflow judge-eval.yml` or the check run's link. The
verdict table is also printed to stdout and posted in the PR's judge-eval
comment.

Run evals from a worktree, not the main checkout: `vite-tsconfig-paths` walks
every `.worktrees/*` tsconfig there and fails to resolve them.

## Signing in

`@goodparty_org/test-users` creates the user, the campaign or elected office, and
the org through the API before anything else. `CLERK_SECRET_KEY` is the dev Clerk
instance secret; Clerk's Backend API budget is 100 requests per 10 seconds per
instance, shared with the e2e suite and gp-api's own lookups, so use Vitest's worker and concurrency limits when sharing that budget.

## Chat agents

A chat agent has no run route, so `ctx.runAgent` does not reach it. `chatTurns`
posts the case's turns to the conversation it opened as the case's own test user
and returns the transcript, for every scope. Only the opening differs:
`briefing_annotation` opens on `POST /v1/briefing-chats`, because its
conversation is created with the annotation it hangs off. The turn's reply is the SSE body, so `ctx.postEventStream` reads it as
text: through `ctx.api.post` axios would try the whole body as JSON and hand back
an object for any single frame that happened to parse. A reply that streamed an
`error` frame or ended without `done` is a thrown turn, not a subject for
grading.

The transcript is what the user saw: the turn's text, plus each
`ask_clarify_question` call as a `[Question card]` block (question, option
labels, pick one or any) where it streamed, since the tool keeps the question
out of the text. As in the webapp, args that fail `ChatClarifyQuestionSchema`
draw no card, a card whose `tool_result` is a refusal (`isToolRefusal`) is
removed, and a question written right above a card is dropped
(`withoutTrailingQuestion`, copied from `turnBlocks.tsx`). Every other tool call
is left out.

## The PR guard

`.github/workflows/judge-guard.yml` runs `src/guard/` and the suites inline; see [Writing agent evals](../../docs/agent-evals.md#the-pr-guard).
The picker chooses only inside a bound code computes: a path outside the
preview's build inputs, or a test, doc or eval file, can add no suite, and a
path a `src/guard/codeMap.ts` row covers can add only that row's suites. A row
is a bound, not a hint, so widen it only for a real dependency.
`reporter.ts` writes `{ suite, label, arms, possible, notJudgedBy, stopped }`
rows to `JUDGE_VERDICTS_FILE` when set, which the guard maps to a verdict,
checks for base drift, and notes possible regressions from. `notJudgedBy` is
reporting only: the comment names the preview or dev failing to answer apart
from the judge failing to grade, and the outcome never reads it. It also writes
the full per-case results to
`JUDGE_RESULTS_FILE` and the verdict table to `JUDGE_TABLE_FILE` (which
becomes the PR comment).

The check fails when any suite's own outcome is WORSE and on nothing else:
`failsCheck` in `src/guard/resultMapping.ts`, applied per suite by
`resolveGuardVerdict` (`worseSuites`), so a crash that outranks the WORSE in the
headline cannot hide it. The verdict step writes it as `fails`, read by the
job's last step after the comment. A stopped run fails nothing. CAN'T JUDGE,
VOID, a crash and every other outcome stay green. When it fails,
`guardVerdictCli.ts` appends `worseSteps` (`resultMapping.ts`) to the comment:
save the evidence before pushing anything else (the `guard-results` artifact
into a temp directory, or the job log when the upload failed). When a line of
this PR's diff produces what the evidence quotes, fix the code, or, if the
behavior change is intended, update or retire the case. When none does, do not
edit or retire the case, do not add it to the noise list, and do not push to
re-roll the guard; hand a person the suite, the case and the evidence. The check
stays red until they decide. See
[When the guard fails](../../docs/agent-evals.md#when-the-guard-fails).

Both workflows set `JUDGE_RESULTS_FILE`; only `judge-eval.yml` sets
`JUDGE_TABLE_FILE` because the guard renders its own comment, and only the
guard sets `JUDGE_VERDICTS_FILE` because that file exists for its verdict
switch. `JUDGE_RESULTS_FILE` is the only record of a
suite's per-attempt evidence and both grading orders' reasoning: the verdict
table truncates evidence to 300 characters, and CI's `github-actions` reporter
prints no attempt readings at all. `judge-eval.yml` uploads it as the
`judge-eval-results` artifact and `judge-guard.yml` as `guard-results`, so a
guard run keeps the same evidence a requested run does. Read either with
`gh run download <run id> -n <artifact>`.

`JUDGE_REPLIES_FILE` is the replies file: every attempt's whole output from
both arms, next to the grader's reading of that pair, rendered from the
`pairwiseReplies` each case test leaves in its Vitest meta. Test meta rather
than an annotation, because the default reporter prints a failed test's
annotations into the log. Only the case stability check sets it, and only
with `--replies`, so no CI artifact carries replies: a reply can hold the
voter records `query_people_data` reads, and the artifacts are public.

## The case stability check

`npm run eval:stability -w packages/judge -- <suite> <case id>...` runs each
new case alone through `npm run eval`, run after run, until it settles:
**stable** (10 counted runs, all NO DIFFERENCE FOUND; a possible regression or a
possible improvement is reported but, as on the guard, never fails the case),
**flaky** (any counted WORSE or BETTER) or **unchecked**.
`src/stability/stabilityReplay.test.ts` replays the 151 counted runs of
2026-12-03's Campaign Assistant rounds and holds each run's outcome. `src/stability/stability.ts` holds the rule and the report;
`stabilityCli.ts` the loop, which between two different servers applies the
guard's base check to the commits they serve before every run;
`stabilityReportCli.ts` folds the CI jobs' summaries into one.
`.github/workflows/judge-case-stability.yml` runs it on the case scout's PRs
with dev on both arms: the case is in the eval file the runner executes, so
neither arm needs the PR's code. Each run keeps its verdicts and results file.
A local run with `--replies` also writes `run-NN.replies.md`, so a flaky case
is audited without the arms' logs. The artifact is public and a reply can
carry voter records, so CI never passes `--replies` and does not upload
`run-NN.log`, which prints a failed case's reply excerpts. See [Writing agent evals](../../docs/agent-evals.md#the-case-stability-check).

## Pass rule consistency

`npm run eval:consistency -w packages/judge -- <results.json>...` reads saved
results files (`guard-results.json`, a stability run's `run-NN.results.json`)
and prints, per case, how often the assistant's replies met the case's
`handledWhen` rule. It is the list of cases where the assistant itself always
fails or is inconsistent, as opposed to the judge. Each grading order reads both
replies of its pair, so a reply is the value both orders agree on (yes, partly,
no), else mixed. Both arms are pooled only when they served the same commits
(the stability check); otherwise (a guard run) only base, dev, counts, since
pooling two builds would read a regression as an inconsistent assistant. It
spends nothing and changes no verdict. See [Writing agent evals](../../docs/agent-evals.md#pass-rule-consistency).

## Tests

`src/**/*.test.ts`, Vitest, run in CI by `.github/workflows/judge.yml`. A fake model (`generateObjectFn`, or a
`MockLanguageModelV3` for the real `generateObject`) and fake transports stand in
for the provider and the two arms; nothing here touches a network.

`src/expectedResult.test.ts` drives the expected-result helper through fake
Vitest globals and a fake model, so it covers the registration, the three
attempts, the annotations and the `JUDGE_MODEL` failure without a provider.
