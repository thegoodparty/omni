# Judge

`@goodparty_org/judge` — a small eval framework for background agents, like
Vitest for agents. It brings a base URL and a candidate URL into comparable runs
and grades the pairs.

For choosing, writing, and running suites, see [Writing agent evals](../../docs/agent-evals.md).

Expected-result suites use their own checks on one output. Set `skip: true`
to register the suite as skipped. Pairwise suites currently register as
skipped; the comparison runner below is retained for when they resume.

## Pairwise runner rules

- **Every case runs 3 times on each side.** `RUNS_PER_ARM`, not configurable.
  One judge call then reads all three base runs against all three candidate
  runs and returns one verdict. There is no re-check pass and no confirm step:
  the judge weighs a group's three runs itself.
- **Every run gets a new test user**, and so a new org, through
  `@goodparty_org/test-users`. A case's six runs share the suite's `profile`,
  so only the identity is new. Leave `profile` empty unless a case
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

Vitest runs three runs per arm per case, six agent runs in parallel, then one
judge call for the case. Any arm run that produces no usable output, or a
judge call that still fails after its retries, fails the case loudly: the test
throws, naming the case, the failed side(s) and the error.

| File                          | What                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `src/general-grader.ts`       | The grader: comparison schema, prompt, judgment call and retries, web search,   |
|                               | the hardcoded judge model (`expectedResult.ts` uses it too)                     |
| `src/generalGrader.eval.ts`   | The grader's own expected-result suite over private labeled pairs               |
| `scripts/buildGraderCases.ts` | Builds that suite's cases JSONL from a corpus and labeler files                 |
| `src/pairwise.ts`             | The pairwise eval: suite definition, arm runs and verdict tallying              |
| `src/arm.ts`                  | Arm reaching: test-user context, API-root probe, commit read, preview context   |
| `src/chatTurns.ts`            | The agent driver (`runAgentThroughRoutes`) and the chat turn helpers            |
| `src/reporter.ts`             | The verdict tables, results file and `PairwiseReporter`                         |
| `src/expectedResult.ts`       | The expected-result runner                                                      |
| `src/guard/`                  | The PR guard's picker, code map and verdict mapping                             |
| `src/guard/reach.ts`          | What a changed path can reach: the preview's build inputs, the code map's bound |
| `src/guard/diffFiles.ts`      | The picker's diff, per file, within a byte budget                               |
| `src/guard/baseDrift.ts`      | Whether a base change reaches a suite: the skew skip and the VOID rule          |

## The general grader

The grader is one model call per case: it compares two groups of three runs
and returns `{ preference: 'A' | 'B' | 'same', reason }` (`comparisonSchema` in
`src/general-grader.ts`). It never learns which arm is the candidate, and cases
carry no grading fields. The prompt presents Group A with its three outputs
labelled Run 1 to Run 3 and Group B with its three outputs the same way. The
runner alternates which arm is Group A across cases: the first case shows the
base as Group A, the second the candidate, and so on, so position bias is not
systematic. The runner orients the answer back to the arms.

The model is hardcoded: `JUDGE_MODEL = anthropic('claude-sonnet-5-5')` in
`src/general-grader.ts`, on the direct Anthropic API with `ANTHROPIC_API_KEY`.
There is no `JUDGE_MODEL` env var, no provider map and no gateway fallback.
`compareOutputs`, `judgeStatement` and `judgeModel` (which `expectedResult.ts`
and the guard picker use) all default to this constant; tests inject a fake
model or `generateTextFn` instead.

The model call goes through one judgment layer, `generateJudgment` in
`src/general-grader.ts`, built on `generateText` + `Output.object` with a
prose-block recovery path (a provider can put the JSON answer in a second text
block). It holds
the output cap `GRADING_MAX_OUTPUT_TOKENS` (128,000, `claude-sonnet-5-5`'s
maximum), `structuredOutputMode: 'outputFormat'` and the retry policy.
`compareOutputs`, `judgeStatement` and `judgeModel` all go through it. A try
is retried, up to `GRADING_TRIES` (3), when the answer does not parse
(`NoObjectGeneratedError`) or meets a 429 the AI SDK's own retries did not
clear; the wait is the 429's `retry-after-ms` or `retry-after` header, capped
at a minute, else backoff (2 s and 4 s; 15 s and 30 s for a rate limit). Every
other error is thrown on its first try, so a refused credential still fails the
run. When every try fails, `GradingFailedError` carries each try's failure,
finish reason and token counts (`failedTries`).

Web search is always on: the general grader gets Anthropic's server-side web
search tool (`createWebSearchTools` in `src/general-grader.ts`,
`anthropic.tools.webSearch_20250305`), which runs on the same
`ANTHROPIC_API_KEY` as the model call and needs no other credential. The model
gets at most 15 steps and the last step is reserved for the verdict.

`generateText` from `ai` with a Zod schema — never a provider SDK — and no
Bedrock path: the judge uses the Anthropic key for both the model and its web
search.

The verdict does not pool runs across cases. One case's judgment is its
verdict: a preference for the base is **WORSE**, for the candidate is
**BETTER**, and `same` is **NO DIFFERENCE FOUND**. Any case WORSE makes the
suite **WORSE**; else any case BETTER makes it **BETTER**; else it is **NO
DIFFERENCE FOUND**. Improvements on other cases never offset a regression.
`readCaseVerdict` and `readVerdict` in `src/pairwise.ts` hold the rule.

The runner reads the candidate's commit at suite start and suite end. A
candidate that serves a new commit mid-run voids the suite, which is **VOID**
whatever its pairs say. Base commits are only recorded; the guard decides with
git whether a base change reached the suite.

## Grading the grader

The general grader's own expected-result suite lives beside it at
`src/generalGrader.eval.ts` (`defineExpectedResultEvalSuite('general_grader', …)`).
Its cases are real base/candidate pairs with human labels: each row is
`{ id, agent, task, base, candidate, expectedVerdict: 'base' | 'candidate' | 'tie',
reasoning }`. `run` calls `compareOutputs` once with each arm as one output and
web search on, annotates the grader's reason, and `check` maps the grader's
preference (`A` → `base`, `B` → `candidate`, `same` → `tie`) against
`expectedVerdict`, failing with both reasons.

**The cases are private prod data and are never committed.** The suite reads
them from `JUDGE_GRADER_CASES`, a path outside this public repo. Unset, missing
or empty, the suite registers with `skip: true` and logs one line, so CI and
`npm test` never need the file. Build the file from a corpus JSONL
(`{ id, agent, task, baseArtifact, candidateArtifact }`) and one or more labeler
JSON files (`{ labeler, labels: [{ id, expectedVerdict, reasoning }] }`) with
`scripts/buildGraderCases.ts`, which refuses to write inside the repo. A pair
whose labelers disagree is dropped with a warning; the first labeler's label
wins when they agree.

```sh
npx tsx scripts/buildGraderCases.ts --corpus /tmp/grader-corpus/corpus.jsonl \
  --labels ~/Downloads/grader-labels.json --out /tmp/grader/cases.jsonl
JUDGE_GRADER_CASES=/tmp/grader/cases.jsonl npm run eval:grader -w packages/judge
```

The suite runs under its own config (`vitest.grader.config.ts`, globals on,
one worker, 180 s timeout) and needs `ANTHROPIC_API_KEY` for the grader model
and its web search; `npm test` only picks up `src/**/*.test.ts` and ignores
`*.eval.ts`. Its unit tests in `src/generalGrader.test.ts` drive the suite
through a fake `generateTextFn` and never call the model.

## A missing arm output or grader failure fails the case

The judge compares two usable groups of runs. A thrown run, a completed agent
run with no artifact, or a blank or non-string output never reaches the
grader. Do not substitute `[the run failed: ...]`:
that lets the grader reward the arm that happened to run (PR #3926).

If either arm cannot produce all three outputs, the case throws, naming the
case, the failed side(s) and the error excerpt. If the grader's call still
fails after its retries, the case throws, naming the case and keeping the
`GradingFailedError` detail (each try's finish reason and token counts). The
thrown error fails the test and the suite. A `same` reading is a verdict like
any other: **NO DIFFERENCE FOUND**.

The preflight asks each arm for a run ID no arm can hold
(`GET .../v1/agents/runs/<random uuid>`). Its guard answers 401, or its handler
answers 404 for the missing run. Nest's `Cannot GET ...` 404 instead fails the
suite before a single agent run or grading call is spent.

## Debugging a failed case

1. Read the failed test's error: a missing arm output names the case, the
   failed side(s) (`base` or `candidate`) and the error excerpt; a grader
   failure names the case and carries the grader's error.
2. `base`/`candidate` with no runs: the arm failed before `runAgent`, so at
   test-user setup. Search that arm's gp-api logs for the 500 (e.g. `POST
/v1/elected-office`).
3. `base`/`candidate` with a run: look the run ID up in that arm's logs or its
   `AgentRun` row. `superseded` means the run was replaced, for example after
   its definition changed. A 401 while the run is still going means the arm's
   token passed its hour: `createArmContext` in `src/arm.ts` renews it from
   the same Clerk session before that, so a 401 here means the renewal itself
   failed, not that the run ran too long.
4. `grader`: the judge model's answer failed the comparison schema or the call
   errored. `The grader failed 3 tries` means a retryable failure (unparseable
   or rate limited) recurred on every try; any other error was not retried.
   After 3 failed tries the message lists each try's finish reason and
   input/output tokens: `length` is an answer cut off at the output cap (or,
   rarely, the context window), `content-filter` a refusal, `stop` a finished
   answer that still failed the schema, and `rate limited` a try that got no
   answer. Rerun one case locally (`-t <case>`) with base and candidate both
   set to the same URL to separate the grader from the arms, and catch
   `NoObjectGeneratedError` for `.text` and `.cause` to see the raw answer.
5. Full per-run records are the `pairwise-run` annotations, one per run per arm
   (`run` 1 to 3). Vitest's default reporter prints them only for a failed test
   (`--reporter=verbose` prints them for every test), and CI keeps none of
   them. Each case's one grader verdict and reason is the `pairwise-decision`
   annotation and the results file's `cases[].grading`.

## Debugging a VOID

1. Read the results file's `arms`: the commits each arm served at the start
   and end of the run.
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
case's preference and reason. Get the run ID from `gh run list --workflow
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
run gets its own user. It throws, naming the variable and never its value,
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

`src/generalGrader.test.ts` drives the grader's own eval suite (`generalGrader.eval.ts`)
through a fake `generateTextFn`: skipped with no `JUDGE_GRADER_CASES`, the
JSONL loader, the `A`/`B`/`same` → `base`/`candidate`/`tie` mapping, a matching
reading passing and a mismatching one failing with both reasons.
