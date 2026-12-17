# Judge

`@goodparty_org/judge` — a small eval framework for background agents, like
Vitest for agents. It brings a base URL and a candidate URL into comparable runs
and grades the pairs.

For choosing, writing, and running suites, see [Writing agent evals](../../docs/agent-evals.md).

Expected-result suites use their own checks on one output. Set `skip: true`
to register the suite as skipped. Pairwise suites currently register as
skipped; the comparison runner below is retained for when they resume.

## Pairwise runner rules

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
(attempts 4 to 6). Each attempt is one graded pair, with the presentation order
alternating across attempts. A single unjudged pair in either pass fails the
case and the suite.

| File                              | What                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/pairwise.ts`                 | Suite registration, per-case execution, and verdict                                      |
| `src/suite.ts`                    | Suite definition types and validation                                                    |
| `src/arm.ts` and `src/apiRoot.ts` | Test-user context, API-root discovery, and run-route preflight                           |
| `src/runAgent.ts`                 | Agent run and polling routes                                                             |
| `src/previewContext.ts`           | Signs an expected-result suite's `run` in to the preview (`JUDGE_CANDIDATE_URL`)         |
| `src/chatTurns.ts`                | Chat turns: opens the conversation, posts each turn, reads SSE                           |
| `src/grade.ts` and `src/stats.ts` | The general grader's one holistic verdict, and case-level verdicts                       |
| `src/webSearch.ts`                | The grader's optional web search, off unless `JUDGE_WEB_SEARCH=1`                        |
| `src/noiseList.ts`                | Cases that regress with no change, so never make WORSE                                   |
| `src/armVersion.ts`               | Reads each arm's `/v1/version` commit                                                    |
| `src/reporter.ts`                 | Markdown verdict table, arm versions, and the results JSON                               |
| `src/guard/`                      | The PR guard's picker, code map and verdict mapping                                      |
| `src/guard/reach.ts`              | What a changed path can reach: the preview's build inputs, the code map's bound          |
| `src/guard/diffFiles.ts`          | The picker's diff, per file, within a byte budget                                        |
| `src/guard/baseDrift.ts`          | Whether a base change reaches a suite: the skew skip and the VOID rule                   |

## The general grader

The grader is one model call per pair: the general grader compares two outputs
and returns `{ preference: 'A' | 'B' | 'same', reason }` (`comparisonSchema` in
`src/grade.ts`). It never learns which arm is the candidate. The case's grading
fields (`condition`, `handledWhen`, `dimensions`) are passed as prompt context,
not as per-criterion schema slots. One blind presentation order per attempt:
attempts 1 and 3 show the base as A, attempt 2 shows the candidate as A, and
the re-check mirrors the first pass. The runner orients the answer back to the
arms.

The model call goes through one judgment layer, `generateJudgment` in
`src/grade.ts`, built on `generateText` + `Output.object` with a prose-block
recovery path (Bedrock can put the JSON answer in a second text block). It holds
the model resolution (`src/model.ts`, `JUDGE_MODEL`), the output cap
`GRADING_MAX_OUTPUT_TOKENS` (128,000, `claude-sonnet-5-5`'s maximum),
`structuredOutputMode: 'outputFormat'` and the retry policy. `compareOutputs`,
`judgeStatement` and `createJudgeModel` all go through it. A try is retried, up
to `GRADING_TRIES` (3), when the answer does not parse
(`NoObjectGeneratedError`) or meets a 429 the AI SDK's own retries did not
clear; the wait is the 429's `retry-after-ms` or `retry-after` header, capped
at a minute, else backoff (2 s and 4 s; 15 s and 30 s for a rate limit). Every
other error is thrown on its first try, so a refused credential still fails the
run. When every try fails, `GradingFailedError` carries each try's failure,
finish reason and token counts (`failedTries`, also on the not-judged attempt).

Web search is optional and off by default: set `JUDGE_WEB_SEARCH=1` to give the
general grader the AgentCore search tool (`src/webSearch.ts`). The default path
imports no AWS SDK and needs no AWS credentials, which is what lets the PR guard
run without a role. When enabled, the model gets at most 15 steps and the last
step is reserved for the verdict.

`generateText` from `ai` with a Zod schema — never a provider SDK — so
`JUDGE_MODEL` is the only thing naming a provider. `src/model.ts` maps a known
prefix (`anthropic`) to that provider, so `anthropic/claude-sonnet-5-5` needs
`ANTHROPIC_API_KEY`; a prefix it does not know goes to the AI SDK's default
provider, the gateway, which needs `AI_GATEWAY_API_KEY`.

The verdict does not pool votes across cases. A regression is confirmed when at
least two of a case's three first-pass attempts prefer the base
(`CONFIRMING_ATTEMPTS`); an improvement only when all three prefer the
candidate (`ATTEMPTS_PER_PASS`). A suite is **WORSE** only when some case also
passes a re-check: a second pass of that case confirms the regression, at least
5 of the 6 attempts prefer the base and none prefers the candidate
(`REPEAT_ATTEMPTS`), and the case is not on the noise list. A re-check that was
not run because of the cap is reported but does not fail the suite. A suite
with any unjudged pair is **CAN'T JUDGE**, even if another case confirmed a
regression. Otherwise, if nothing is WORSE, a confirmed improvement makes it
**BETTER**. Pass 2 never counts toward an improvement. With neither, it is
**NO DIFFERENCE FOUND**. Improvements on other cases never offset a regression.
`readRecheckedCase` in `src/stats.ts` holds the rule; `src/recheckReplay.test.ts`
replays it on the noise audit's run pairs.

The runner reads the candidate's commit at suite start and suite end. A
candidate that serves a new commit mid-run voids the suite, which is **VOID**
whatever its pairs say. Base commits are only recorded; the guard decides with
git whether a base change reached the suite.

## Adding to the noise list

`src/noiseList.ts` is a flat set of `suite/case` keys and lives here rather
than in the eval files, because an eval-file edit puts the suite on the guard's
floor and buys a run. The bar for an entry: the same case regressed on two runs
whose diff could not reach the suite. Its test fails when a listed suite or
case id no longer exists. Keep it short: each entry is a case the judge is
blind to.

## An unjudged pair fails the suite

The judge compares two usable outputs. A thrown run, a completed agent run
with no artifact, or a blank or non-string output never reaches the grader. Do
not substitute `[the run failed: ...]`:
that lets the grader reward the arm that happened to run (PR #3926).

If either arm cannot produce output, or the grader's call still fails after its
retries, the case throws and the suite reports **CAN'T JUDGE**. This applies to
attempts 1 to 3 and re-check attempts 4 to 6. A judged `same` counts as a
judged pair. The report keeps partial evidence and lists the case, attempt,
side, run IDs and error for every failure. The suite's counts include both
passes; if both arms fail on one attempt, that is one unjudged pair.

The preflight asks each arm for a run ID no arm can hold
(`GET .../v1/agents/runs/<random uuid>`). Its guard answers 401, or its handler
answers 404 for the missing run. Nest's `Cannot GET ...` 404 instead fails the
suite before a single agent run or grading call is spent.

## Debugging a CAN'T JUDGE

1. Read the job summary's **Why pairs were not judged** table first: per
   suite, attempts the base or candidate failed to answer and pairs the grader
   failed to grade. An arm that failed to answer is about that build; a grader
   failure is about the judge. Then the **Not judged attempts** table: each row
   names the case and attempt, which side failed (`base`, `candidate`, or
   `grader`), its run IDs with status, and the error.
2. `base`/`candidate` with no runs: the arm failed before `runAgent`, so at
   test-user setup. Search that arm's gp-api logs for the 500 (e.g. `POST
   /v1/elected-office`).
3. `base`/`candidate` with a run: look the run ID up in that arm's logs or its
   `AgentRun` row. `superseded` means the run was replaced, for example after
   its definition changed. A 401 while the run is still going means the arm's
   token passed its hour:
   `src/arm.ts` renews it from the same Clerk session before that, so a 401 here
   means the renewal itself failed, not that the attempt ran too long.
4. `grader`: the judge model's answer failed the comparison schema or the call
   errored. `The grader failed 3 tries` means a retryable failure (unparseable
   or rate limited) recurred on every try; any other error was not retried.
   After 3 failed tries the message lists each try's finish reason and
   input/output tokens: `length` is an answer cut off at the output cap (or,
   rarely, the context window), `content-filter` a refusal, `stop` a finished
   answer that still failed the schema, and `rate limited` a try that got no
   answer. The guard comment counts how the last try ended across the pairs the
   judge failed to grade, with `other error` for one never retried. Rerun one
   case locally (`-t <case>`) with base and candidate both set to the same URL
   to separate the grader from the arms, and catch `NoObjectGeneratedError` for
   `.text` and `.cause` to see the raw answer.
5. Full per-run records are the `pairwise-run` annotations. Vitest's default
   reporter prints them only for a failed test (`--reporter=verbose` prints
   them for every test), and CI keeps none of them. Each attempt's grader
   verdict and reason is the `pairwise-decision` annotation and the results
   file's `cases[].attempts`.
6. The **Re-check** column explains why a re-check did not run: `not repeated`
   or `did not run: over the re-check cap`. Pass 2's failed attempts are in the
   not-judged table as attempts 4 to 6.

## Debugging a VOID

1. Read the job summary's **Arm versions** table: the commits each arm served
   at the start and end of the run.
2. Two candidate commits: a push or a merge reached the preview mid-run. Run
   again once the preview is still.
3. Two base commits, from the guard: dev deployed a change that reaches the
   suite, or git could not read the diff between them.

## Reading a verdict from CI

The job summary is a page the GitHub API does not expose, so an agent reads the
verdicts from the run's artifact instead:

```bash
gh run download <run id> -n judge-eval-results
```

That file holds the verdict, the evidence behind confirmed changes, and each
attempt's preference and reason. Get the run ID from `gh run list --workflow
judge-eval.yml` or the check run's link. The verdict table is also printed to
stdout and posted in the PR's judge-eval comment.

Run evals from a worktree, not the main checkout: `vite-tsconfig-paths` walks
every `.worktrees/*` tsconfig there and fails to resolve them.

## Signing in

`@goodparty_org/test-users` creates the user, the campaign or elected office, and
the org through the API before anything else. `CLERK_SECRET_KEY` is the dev Clerk
instance secret; Clerk's Backend API budget is 100 requests per 10 seconds per
instance, shared with the e2e suite and gp-api's own lookups, so use Vitest's worker and concurrency limits when sharing that budget.

An expected-result suite's `run` gets only `{ annotate }`. To reach the PR
preview it calls `createPreviewContext({ mode, annotate, profile })`, which
wraps `createArmContext` on `JUDGE_CANDIDATE_URL` and returns a signed-in
`EvalContext` for `chatTurns` or `ctx.runAgent`. Call it inside `run`, so each
attempt gets its own user. It throws, naming the variable and never its value,
when `JUDGE_CANDIDATE_URL` or `CLERK_SECRET_KEY` is missing.

Neither runner deletes its test users. A preview's own `sweepTestUsers` never
runs, because the sweep is gated to the dev and prod deploys. Dev's hourly sweep
deletes them from the shared dev Clerk instance after 3 hours, and the preview's
database rows go when its database is dropped at PR close.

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

[`.github/workflows/judge-guard.yml`](../../.github/workflows/judge-guard.yml) uses the PR diff to select suites. The picker is bounded by
`src/guard/codeMap.ts` and reads no suite source or skip settings. The guard
waits for the PR preview and passes its URL in `JUDGE_CANDIDATE_URL`. Vitest
owns execution, skips, and pass/fail. The guard comment gives counts and
links to the workflow, not raw outputs. See
[Writing agent evals](../../docs/agent-evals.md#the-pr-guard).

## Tests

`src/**/*.test.ts`, Vitest, run in CI by `.github/workflows/judge.yml`. A fake model (`generateTextFn`, or a
`MockLanguageModelV3` for the real `generateText`) and fake transports stand in
for the provider and the two arms; nothing here touches a network.

`src/expectedResult.test.ts` drives the expected-result helper through fake
Vitest globals and a fake model to cover registration, parallel attempts,
per-attempt evidence, and failures without a live provider.
