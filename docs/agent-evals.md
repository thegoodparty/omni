# Writing agent evals

## Pick the test that answers your question

| What are you testing?                                                                       | Use                                                                                                | What it needs                                                                                  |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Does one version give a known right answer? Examples: a PII gate, classifier, or guardrail. | Expected-result suite                                                                              | Runs in process, without a deployment. Needs a judge model only if `judge` calls `judgeModel`. |
| Did a prompt change, model swap or tool change make the agent better or worse than main?    | Pairwise suite (the universal judge)                                                               | Two running gp-api instances, normally deployed dev and a PR preview.                          |
| Is deterministic code correct without a model?                                              | Plain unit test, not an eval                                                                       | See [testing](testing.md).                                                                     |
| Did a change make a chat agent better or worse than main?                                   | Pairwise suite that drives the chat routes (`chatTurns`)                                           | Two running instances, as for any pairwise suite. See [Chat suites](#chat-suites).             |
| Does a chat prompt meet a behavioral contract against a real LLM?                           | [Chat prompt evals](../packages/gp-api/src/chats/evals/README.md)                                  | Opt-in Vitest tests for existing chat contracts.                                               |
| Is the Chief of Staff meeting an existing golden benchmark?                                 | [Chief of Staff golden bench](../packages/gp-api/src/chats/general/chief-of-staff/evals/README.md) | Use its curated conversation cases and rubric for that benchmark.                              |

## Expected-result suites

Put the suite in a `*.eval.ts` file. Export `defineExpectedResultEvalSuite(name, { run, judge, cases })` as the default. `run` defines the input and output types. `judge` takes that output and defines the judgment type. Cases must supply an `input` and `expected` that match those types; they do not influence inference.

Use a deterministic `judge` when the output has a value you can check directly. Otherwise, call `ctx.judgeModel(schema, prompt)` for a structured judgment. The judge also receives `ctx.input`. Each case runs three times and every judgment must equal `expected`. Use `await ctx.annotate(message, type)` in `run` to show useful intermediate results in Vitest. Model judging adds prompt and judgment annotations.

```ts
import { defineExpectedResultEvalSuite } from '@goodparty_org/judge'
import { classifyMessage } from './classifyMessage'

export default defineExpectedResultEvalSuite('message_classifier', {
  run: async (input: string) => classifyMessage(input),
  judge: async (output) => output.label,
  cases: [{ id: 'thanks', input: 'Thank you!', expected: 'gratitude' }],
})
```

See [the case scout gate suite](../packages/gp-api/src/caseScout/caseScoutGate.eval.ts) for a full example. Omni is public. Never commit private or real data. Load it at run time from a private location and keep it out of annotations and shared reports. Annotations reach a public job summary, so a suite must not print a token, key or test-user secret: nothing on the judge side scrubs one back out, and a report is printed as the case wrote it.

## Pairwise suites

Default-export `definePairwiseAgentEvalSuite<Input>(name, { mode, profile, run, cases })`. `mode` is `win` or `serve`. `profile` sets the test identity and its campaign race and election state, or its elected office and term. A Win suite that writes campaign details should name the race its profile binds (by default Cheyenne City Council - Ward 1, WY): `query_constituent_data` states that district's scope every turn, so a record naming another place shows the agent two races (see `campaign_assistant`). Each attempt on each side gets a fresh test user and org. Leave `profile` empty unless a case reads the candidate's name: the name is also the campaign slug, and gp-api gives up after 100 suffixes on a shared dev database, so a suite that reuses one name fails every run at test-user `POST /v1/campaigns` once that namespace fills. A case supplies an `id`, `input`, optional async `setup(ctx)`, and optional `grading`. Set up state through the signed-in API or another agent, not by writing database rows. Return the text to grade from `run(input, ctx)`.

Use `ctx.runAgent(name, input)` for background agents. It starts a run and polls the run routes, which exist only in dev and previews. Every registered agent runs in gp-api, so the route needs no engine choice. Read the returned status and artifact.

| Field         | When to add it                                                    | Example                                                                                                                   |
| ------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `condition`   | The grader needs context that the output does not show.           | The district had no public meetings in the requested period.                                                              |
| `handledWhen` | There is a concrete pass/fail requirement for each output.        | Each reported issue includes a dated source from the supplied material, or the reply says there is insufficient evidence. |
| `dimensions`  | A case needs an observable quality criterion beyond the defaults. | `specificity`: Does the reply name the decision, not just the topic?                                                      |

The grader cannot verify that a cited source is real. Use `handledWhen` for grounding rules the grader can check against the material it sees. Use independent verification when you need to establish that a source exists.

The judge compares blinded outputs in both orders for each of three attempts per case. Both orders must identify the same criterion and direction, and the change must recur on the same case: a regression in at least two of the three attempts, an improvement in all three. Write grading dimensions that describe observable behavior, not preferences about wording or length. A confirmed regression on one case makes the suite **WORSE** even if other cases improve. See [the trending issues suite](../packages/gp-api/src/communityIssues/trendingIssuesAgent/trending_issues.eval.ts).

A prompt, model or tool change is judged on its own PR, and that verdict is the change's proof. Both arms run the same code path, so a case is comparable as written: `handledWhen` states the requirement in terms of the artifact. A suite whose cases are all thin-data or otherwise unscoreable ties on both arms and proves nothing.

### Chat suites

A chat agent has no run route to poll. The turn streams and the reply is the SSE
body, so a chat suite posts each turn to the conversation it opened as the case's
own test user and returns the transcript.

`chatTurns(ctx, { scope, turns, ... })` drives every chat scope. It opens the
conversation, then posts each turn to `POST /v1/chats/:conversationId/messages`.
The input is typed by scope: `ordinance_flow` and `priority_flow` need an
`anchor`, and `briefing_annotation` needs a `meetingDate` and a briefing
`anchor`. A briefing chat opens on `POST /v1/briefing-chats`, because its
conversation is created together with the annotation it hangs off; every other
scope opens on `POST /v1/chats`.

It returns the turns as `User: …\nAssistant: …` blocks, which is the text the
grader reads, and annotate each turn so a failed attempt shows the replies. A
turn that streamed an `error` frame, or that ended without its `done` frame,
throws rather than returning the text so far: a truncated answer is not a
comparable output. An `ask_clarify_question` call goes into the reply as a
`[Question card]` block where it streamed, because the webapp shows that
question as a card and never as text. As in the webapp, a card the tool refused
is removed and a question written right above a card is dropped. Every other
`tool_call` and `tool_result`, and `ping` frames, are ignored.

`ordinance_flow` and `priority_flow` refuse a conversation with no anchor, so a
suite creates the resource through the product's own route in `setup` and passes
its anchor. Those suites also set the office through `profile`, because the
constituent-data tools resolve the district from it.

The five chat suites are
[campaign_assistant](../packages/gp-api/src/chats/general/campaign-manager/campaign_assistant.eval.ts),
[chief_of_staff](../packages/gp-api/src/chats/general/chief-of-staff/chief_of_staff.eval.ts),
[ordinance_flow](../packages/gp-api/src/chats/general/ordinance-flow/ordinance_flow.eval.ts),
[priority_flow](../packages/gp-api/src/chats/general/priority-flow/priority_flow.eval.ts),
and
[briefing_annotation](../packages/gp-api/src/chats/briefing-chats/briefing_annotation.eval.ts).
They replaced the old judge's chat case lists, case for case: an old list's
`question` is the suite's one turn, `caseId` is the case `id`, and a case the old
list marked `scored: false` is a normal case whose `condition` starts with
`Control:`. Run one with `/judge-eval <file stem>`.

The five `cases/<agent>.json` files those lists were are still in
`packages/gp-api/src/chats/evals/judge/cases/`, but nothing judges them. The
case scout reads case ids and conditions from the `campaign_assistant` and
`chief_of_staff` suites themselves, by parsing their source off main, and
reads the JSON only for its fixture note and as a fallback; the scout's bench
reads both the same way from its own checkout. A change to one changes no
verdict. A case in those two
suites keeps its `id` and `grading.condition` as string literals (several
joined by `+` is fine), or the scout's reader test fails: see
`packages/gp-api/src/caseScout/AGENTS.md`.

## Compliance setup

`compliance_setup` uses the pairwise runner with synthetic campaigns. It reads
website and registration state after each arm runs through the existing Vercel
and Peerly mocks in dev and previews. Run it with `/judge-eval compliance_setup`.
The run routes remain unavailable in production.

## What a background eval can see

A background agent's suite grades the artifact: the run routes expose no
transcript. Test trace-only behavior (for example a tool-call budget) in the
code that enforces it. The `find_existing_ordinances` PDF-only case grades
whether `code_found` is true and the output cites the town-hosted code PDF.
Cases that need a staged agenda packet require input-file support before they
can compare `meeting_briefing` meaningfully.

## Run evals

Evals never run in `npm test` or `npm run verify`: only `vitest.evals.config.ts` picks up `*.eval.ts`. From the repo root:

```sh
npm run eval -w packages/gp-api
npm run eval -w packages/gp-api -- caseScoutGate.eval.ts
```

A pairwise run prints its verdict table only with the judge's reporter. Add it next to Vitest's default reporter:

```sh
npm run eval -w packages/gp-api -- trending_issues --reporter=default --reporter=../judge/src/reporter.ts
```

| Suite           | Environment                                                                                                                                                                                                                                                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Expected result | Set the agent's own credentials if needed. If `judge` calls `judgeModel`, also set `JUDGE_MODEL` and the judge provider's key.                                                                                                                                                                                              |
| Pairwise        | Set `JUDGE_BASE_URL` and `JUDGE_CANDIDATE_URL` to the arm roots, `CLERK_SECRET_KEY` for dev Clerk, and `JUDGE_MODEL` plus the judge provider's key. The candidate may be a locally running API with the required routes. Missing arm URLs skip pairwise suites unless `JUDGE_REQUIRE_PAIRWISE=true`, which makes them fail. |

`JUDGE_MODEL` is a provider/model ID. For example, `anthropic/claude-sonnet-5-5` uses `ANTHROPIC_API_KEY`. An unmapped prefix falls back to the AI SDK gateway and uses `AI_GATEWAY_API_KEY`. The [judge resolver](../packages/judge/src/model.ts) does not expose a base-URL setting for Bifrost.

On a PR, comment `/judge-eval <suite>` using the pairwise file stem, for example `/judge-eval trending_issues`. The [workflow](../.github/workflows/judge-eval.yml) compares dev and the PR preview. The verdict table is in the job summary, in the job log, and in the upserted PR comment; the per-case reasoning is in the `judge-eval-results` artifact (`gh run download <id> -n judge-eval-results`). A WORSE, VOID or CAN'T JUDGE verdict fails the check. So does an unknown suite or another test or workflow error. A possible regression does not fail the check on its own.

## Run the agentic pairwise judge locally

`JUDGE_PAIRWISE=agentic` runs existing pairwise suites without changing their
definitions. One case runs once on each arm. The judge receives the two full
outputs in a blind order and can use Amazon Bedrock AgentCore Web Search to
check public facts. The grader has up to 15 steps and cannot search on the
last one. It does not read the case's `grading` fields. There is no second
round or suite-level vote.

Each case is one Vitest test. **Worse** fails; **Better** and **No difference**
pass. If an arm or the grader fails, the test fails without a verdict. The
reporter prints one row per case and, with `JUDGE_PAIRWISE_REPORT` set, writes
the same Markdown for use as a PR comment. The required guard is unchanged.

| Case | Result | Verdict | Why |
| --- | --- | --- | --- |
| meeting briefing / fee schedule | Fail | Worse | The candidate gives the wrong re-roof permit fee. |

### Grade saved outputs

Run the fixture suite without starting gp-api or provisioning test users. The
fixtures stay out of git, but the model still receives the outputs. Only use
synthetic or cleared outputs. Do not post fixture reports to public PRs.

Set `JUDGE_MODEL` and the provider's key. A model authentication failure is
reported separately from an invalid verdict. The judge validates the final
JSON block separately if the provider sends it after a prose block. For
AgentCore Web Search, set
`AWS_PROFILE=gp-engineer` locally; in CI the runner uses the CI role. Search
defaults to `us-west-2` unless `AWS_REGION` is set.

```sh
AWS_PROFILE=gp-engineer JUDGE_MODEL=anthropic/claude-sonnet-5-5 \
  JUDGE_FIXTURE_DIR="$PWD/scratch/eval-fixtures/fixtures" \
  npm run eval:pairwise -w packages/judge
```

If you are in a worktree, use the absolute path to the fixtures in the main
checkout. Each agent directory holds four JSON files: `original`, `same`,
`worse`, and `better`. The runner compares each variant to the original in both
orders. Each test passes only when the actual verdict matches the label. To
run just the Meeting Briefing regression cases, add
`-- -t 'meeting_briefing.*worse'`.

### Compare two running builds

Also set `JUDGE_BASE_URL`, `JUDGE_CANDIDATE_URL`, and `CLERK_SECRET_KEY` for dev
Clerk. Use only suites that produce synthetic or cleared outputs.

```sh
AWS_PROFILE=gp-engineer JUDGE_PAIRWISE=agentic \
  JUDGE_PAIRWISE_REPORT=/tmp/pairwise-results.md \
  npm run eval -w packages/gp-api -- meeting_briefing.eval.ts \
  --reporter=default --reporter=../judge/src/pairwise/reporter.ts
```

### Check a statement

For a known-answer test, ask a yes/no question in plain English. Use the
existing Vitest `expect` for pass/fail; the judge just returns the answer and a
short reason.

```ts
const { holds, reason } = await judgeStatement(
  'The briefing cites a concrete dollar figure from the budget.',
  { on: briefing },
)
expect(holds, reason).toBe(true)
```

`judgeStatement` is exported by `@goodparty_org/judge`. It needs `JUDGE_MODEL`
and its provider key. It does not use web search.

## The PR guard

`judge-guard.yml` judges a PR's agent changes without a comment. It runs on every
non-draft, same-repository PR as a `pull_request` workflow, but only while the
repository variable `JUDGE_GUARD_ENABLED` is `true`; with it unset the workflow
does nothing. Its one job is the check "Universal judge". The check fails when a
suite reads WORSE and on nothing else; see [When the guard fails](#when-the-guard-fails).

1. **The floor.** A suite is reached when the diff touches its `*.eval.ts` file
   or any path under that file's directory (`.github/scripts/judge-path-floor.sh`).
   A renamed eval file reaches the suite under its new name; a deleted one
   reaches nothing.
2. **The picker, inside a bound.** Code gives each changed file a menu of the
   suites it may add (`packages/judge/src/guard/reach.ts`). A file outside what
   the preview is built from (anything but `packages/gp-api/`,
   `packages/contracts/`, `packages/nest-common/`, `patches/` and the root
   package files) has an empty menu, and so do tests, docs and eval files. A
   file a `codeMap.ts` row covers gets that row's suites; a file under a suite
   directory gets none, because the floor already ran it; any other build input
   gets every suite. When no file has a menu, the model is not called. Otherwise
   one call (`anthropic/claude-sonnet-5-5`, through `generateObject`) reads each
   menu-bearing file's diff, keyed rows first, within a per-file and a total
   byte budget. It must cite a file it was shown for every suite it adds, and is
   told to leave a suite out when unsure. Code drops any addition that is not on
   its file's menu, cites a file not shown, or, for a keyed row like the agent
   registry, names a suite not on a changed line. At most 5 additions run; the
   rest are named. It never removes a suite. If it fails, the floor runs alone.
3. **Suites the guard cannot run.** A suite with no eval file at the PR head,
   that is not pairwise, or whose `runAgent` name is missing from the `AGENTS`
   registry (`packages/gp-api/src/agents/agents.registry.ts`) is dropped and
   named. Every registered agent runs in previews, so a name the registry does
   not have is an agent no preview can start. The guard reads that registry
   file and fails the run when it cannot parse it, rather than running a
   comparison it knows nothing about.
4. **The base check.** The candidate is main as of the preview's build plus the
   PR; the base is whatever main dev serves. A planned suite whose own directory
   differs between those two mains is skipped, with a note to update the
   branch. One a code map row reaches still runs, with a caution.
5. **The run.** The job waits for the preview, then runs the suites inline with
   the same environment as `judge-eval.yml`. The runner records the commit each
   arm serves at the start, before every arm run and at the end. A candidate that
   changes mid-run starts no more agent runs, and the suite is VOID. The same
   reporter writes the full per-attempt results file that `judge-eval.yml`
   uploads, and the job uploads it as the `guard-results` artifact.
6. **The verdict.** If dev moved mid-run, git decides: a move whose diff reaches
   the suite (its directory or a row naming it), or one git cannot read, makes
   the suite VOID; any other move is noted and the verdict stands. The worst
   verdict (BETTER, NO DIFFERENCE FOUND, CAN'T JUDGE, VOID, WORSE or judge
   crashed) goes in the job summary and one upserted PR comment, with the suites
   skipped and why, each arm's commits, and each suite's count of possible
   regressions. When pairs went unjudged, the comment says how many because
   this PR's preview failed to answer, how many because dev failed to answer,
   and how many the judge failed to grade, so a finding about the PR reads
   apart from a judge failure. For the judge it adds a count of how its last try
   ended across those pairs, for example `(last try: 2 length)`. Those counts never change the verdict. A PR that reaches no suite, or that
   is the case scout's own (only `*.eval.ts` files, authored by its bot), writes
   "No suite reached" to the summary and stops. The comment links the
   `guard-results` artifact when the reporter wrote one.
7. **Close or merge.** A closed PR joins the run's concurrency group and cancels
   it; the comment then reads "Stopped".

### When the guard fails

The job's last step fails it when any suite's own verdict is WORSE, after the
comment and the job summary are written, so the evidence is on the PR it blocks.
The rule reads each suite, not the headline: when a crash in another suite
outranks the WORSE in the comment's headline, the check still fails and the
comment names the WORSE suite. `failsCheck` in
`packages/judge/src/guard/resultMapping.ts`, applied per suite in
`guardVerdict.ts`, is the rule. Everything else stays green: BETTER, NO
DIFFERENCE FOUND, possible regressions, CAN'T JUDGE, VOID, no suite reached,
suites skipped, a preview that was not ready, and a judge crash. Those say the
run could not compare two builds, not that the PR made an agent worse. Two
exceptions keep a WORSE green: a suite a base move voided reads VOID, and a
stop makes the whole run CAN'T JUDGE, since a run that could not finish is not
a comparison of two builds. Decision record:
`docs/adr/2026-12-07-a-required-guard-blocks-only-on-worse.md`.

**What to do on WORSE.** The PR comment and the job summary carry these steps
when the check fails, and the job's error points to them.

1. Save the evidence before you push anything else. Every push re-runs the
   guard and overwrites the PR comment:
   `gh run download <id> -n guard-results -D /tmp/guard-<id>`. When the run
   uploaded no results file, save its job log instead:
   `gh run view <id> --log > /tmp/guard-<id>.log`.
2. Can you point to the line in this PR's diff that produces the behavior the
   evidence quotes?
   - Yes: it is a real regression. Fix the code, or, if the behavior change is
     intended, update or retire the case in this PR.
   - No: stop. Do not edit or retire the case, do not add it to the noise list
     (`packages/judge/src/noiseList.ts`), and do not push to re-roll the guard.
     Hand a person the suite, the case and the evidence; it is their call. The
     check stays red until they decide.

**An intended behavior change.** The guard runs the eval files from the PR's
own checkout against both arms, so a case changed in the PR is the case both
dev and the preview are judged on. When a PR means to change what a case
checks, update or retire that case in the same PR. Editing its eval file also
puts the suite on the floor, so the next push judges the new case.

A PR runs its own copy of the guard and can change it, as with every CI workflow.

A `codeMap.ts` row is a bound, not a hint: a changed file it covers can reach
those suites and no others. Its test fails when a pairwise suite has no row of
its own. The rows for agent tools and cross-agent imports, and the list of
preview build inputs in `reach.ts`, are kept by hand: a new importer, or a new
`COPY` in gp-api's Dockerfile, needs its entry there. `.github/workflows/judge.yml`
runs the judge's unit tests and the guard's script fixtures on any PR that
touches them.

## The case stability check

A new case joins a suite only once it reads NO DIFFERENCE FOUND on identical
code 10 times, like a flaky end-to-end test kept out until it holds still. A
case that reads WORSE or BETTER with nothing changed raises false alarms on
every PR the guard judges, so any counted WORSE or BETTER fails it. A possible
regression or a possible improvement does not. Decision record:
`docs/adr/2026-12-07-a-suite-is-better-only-when-an-improvement-holds-in-all-three-pairs.md`.

**Locally.** From a worktree with the new case in its eval file, with the
pairwise environment set (two arm URLs, `CLERK_SECRET_KEY`, `JUDGE_MODEL` and
its key). Set both URLs to `https://gp-api-dev.goodparty.org`, as CI does: the
case runs from your checkout, so neither arm needs your branch. It spends a full
case run per run, so up to 15 per case:

```sh
npm run eval:stability -w packages/judge -- chief_of_staff <case id> [<case id>...] [--runs 10] [--out <dir>]
```

Each case runs on its own, one run after another, through `npm run eval` with
`-t '^<suite> > <case id>$'` and a fresh `JUDGE_VERDICTS_FILE` and
`JUDGE_RESULTS_FILE`. Before each run it reads both arms' `/v1/version`. With
one URL on both arms that is only a liveness check. With two different servers
it also applies the guard's base check (`planForBaseSkew`) to the two commits:
if they differ in the suite's directory or a code map row that reaches it, the
case stops as unchecked before spending.

| A run is    | When                                                                                                                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Counted     | NO DIFFERENCE FOUND, WORSE or BETTER, each arm served one commit, and those commits agree for the suite                           |
| Not counted | CAN'T JUDGE, VOID, no verdict, the case never ran, or an arm changed mid-run (a dev deploy). Run again, up to 5 extra runs a case |

| Verdict   | Means                                                                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stable    | 10 counted runs, all NO DIFFERENCE FOUND. A possible regression or a possible improvement is reported in the tally and the comment but does not count against the case |
| flaky     | Any counted run read WORSE or BETTER. The case stops at the first one                                                                                                  |
| unchecked | Fewer than 10 counted runs after the extra allowance, or the check stopped (arms differ, unknown case id)                                                              |

It exits non-zero unless every case is stable. `--out` (default: a new
directory under the OS temp dir) holds `summary.md`, `summary.json`, and per
run:

| File                   | Holds                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `run-NN.replies.md`    | With `--replies` only: every attempt's whole output from both arms (a chat suite's `User:` / `Assistant:` transcript), then the grader's reading |
| `run-NN.results.json`  | The reporter's results file: the verdict, and both grading orders' reasoning and `handledWhen` answers for each attempt                          |
| `run-NN.verdicts.json` | The label and the commits each arm served, which decide whether the run counts                                                                   |
| `run-NN.log`           | Vitest's output and the verdict table. A failed case's annotations print here, with an excerpt of each reply, so CI does not upload it           |

To audit a flaky verdict, rerun the case locally with `--replies` and read the
run's `replies.md`: it puts what each arm said next to why the grader read a
difference, so no arm's logs are needed. Only this check writes it
(`JUDGE_REPLIES_FILE`); the eval and guard artifacts carry no replies. The logic
is `packages/judge/src/stability/`.

**Replies stay off anything public.** A reply can carry individual voter
records: the Campaign Assistant and Chief of Staff read names, home addresses
and phone numbers through `query_people_data`, scoped to the test user's real
district ([the people-data ADR](adr/2026-12-03-agents-share-scoped-people-data-tools.md)).
Omni is public, so any signed-in GitHub user can download a CI run's artifact
for its 14 days, and nothing on the judge side scrubs a reply. So the CI
workflow never passes `--replies` and leaves every `run-NN.log` out of its
artifact. Keep a local `replies.md` or log on your machine: never paste one
into a PR, an issue or a public channel.

**In CI.** `.github/workflows/judge-case-stability.yml` runs on same-repository
PRs from a `case-scout/` branch, drafts included, on open, push and reopen (not
on ready for review, which would pay for every case again), and skips every
other PR. That includes a dev batch, titled `[dev] ...`: Delegate opens it as a
draft that never merges, so checking it would only double the spend. Closing the PR cancels a run in progress. Setting the repository
variable `JUDGE_CASE_STABILITY_ENABLED` to exactly `false` turns it off. It
lists the cases the PR adds at its head against the merge base
(`.github/scripts/judge-added-cases.ts`, which reuses the case scout's suite
reader), then runs one job per case, one at a time, with dev on both arms. Dev
against a preview was tried first and abandoned: dev lags main through the
release train, so the preview's main usually differs from dev in code the chat
suites reach. The "Case stability" job upserts one PR comment (marker `<!-- case-stability -->`)
with the summary and its JSON in a fenced block, writes the job summary, and
fails unless every new case is stable. Each case job uploads its out directory
as a `case-stability-<n>` artifact:

```sh
gh run download <run> -p 'case-stability-*'
```

It is not a required check, and the guard still does nothing on these PRs.

## Pass rule consistency

A flaky case is not always the judge. When the assistant breaks a case's
`handledWhen` rule in every reply, or meets it in only some, that is a problem
in the agent, and the backlog for improving it. Every results file already holds
both grading orders' reading of both replies, so this costs no run:

```sh
gh run download <run> -p 'case-stability-*'   # or -n guard-results
npm run eval:consistency -w packages/judge -- $(find <dir> -name '*results.json')
```

It prints one row per case: replies read, met, partly, not met and mixed. A
reply is the value both grading orders agree on, else mixed. Re-check attempts
count, and every saved run counts, VOID and CAN'T JUDGE ones included. Base and
candidate replies are pooled only when both arms served the same commits, as in
the stability check. When they differ, as in a guard run (dev against a PR
preview), only base replies, from dev, are counted: pooled, a clean regression
would read as an assistant that meets the rule half the time. Rows are sorted by
the share of replies that met the rule, lowest first, so cases that never meet
it and cases that meet it only some of the time come before cases that always
do. There is no pass threshold. Cases a run did not select are skipped, and so
is a case none of whose attempts was graded (the results file keeps only graded
attempts); cases with no `handledWhen` are listed under **No pass rule**. The
guard and stability artifacts expire after 14 days (`judge-eval-results` after
30), so download the runs you want to compare before then.

## Get results as an agent

The job summary is not in the API, and `gh run view --log` does not include it. The reporter prints the same verdict table to stdout, so read it from the log:

```bash
gh run view <run> --log | grep -A100 "Pairwise eval verdicts"
```

This works for `/judge-eval` runs and for `Universal judge guard` runs that reached a suite. If the grep prints nothing, no verdict table was produced: the guard reached no suite, the preview wait failed, or the judge crashed. For a guard run, read its PR comment with `gh pr view <pr> --comments` (marker `<!-- universal-judge-guard -->`). Never tell a reader to open the Summary tab; an agent cannot.

The verdict table is a summary: it shortens each confirmed change's evidence to 300 characters and leaves out the per-attempt grading reasoning entirely. The full evidence is the reporter's results file, uploaded as an artifact by both workflows whenever the judge ran:

| Workflow          | Artifact             | Retention |
| ----------------- | -------------------- | --------: |
| `judge-eval.yml`  | `judge-eval-results` |   30 days |
| `judge-guard.yml` | `guard-results`      |   14 days |

```bash
gh run download <run> -n guard-results
```

The file is the same JSON in both cases: per suite, the verdict, and per case, every attempt with both grading orders' reasoning, `handledWhen` answers and per-criterion evidence, and each order's `tries` (more than 1 is a retry that recovered), `finishReason` and token `usage`, plus the not-judged attempts and `notJudgedBy`, their count by side (`base`, `candidate`, `grader`, and `notRun` for attempts a stop never ran). A grader's not-judged attempt carries `failedTries`, each try's failure, finish reason and token counts, and `notJudgedBy.graderLastTry` counts how the last try ended. It is written even when the verdict is WORSE, CAN'T JUDGE, VOID or a crash: any run that judged anything has one, and a run that produced no results file has an empty artifact list. Guard runs also link the artifact from the PR comment when it exists.

## Read the results

Start with Vitest annotations. They show the evidence for an individual attempt, such as intermediate results, excerpts, and grading. For expected results, compare the expected judgment with the actual one. For pairwise suites, look at the verdict table first and then inspect the attempts behind it.

| Verdict             | Meaning                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------- |
| WORSE               | At least one case confirmed a material regression on the same criterion in two passes.       |
| BETTER              | At least one case read an improvement in all three first-pass attempts and nothing is WORSE. |
| NO DIFFERENCE FOUND | Neither was confirmed. This does not prove equivalence.                                      |

**What WORSE needs.** A case whose complete first pass confirms a regression (both grading orders, at least two of its three attempts) is run again: the re-check. The suite is WORSE only when the re-check confirms a regression on the same criterion, at least 5 of the 6 attempts read it worse and none reads it better, and that case and criterion are not on the noise list (`packages/judge/src/noiseList.ts`, readings that already repeated on runs where nothing changed). At most 4 cases a suite are re-checked; a re-check never runs against a candidate or a base that changed since the case's first pass. Improvements on other cases never offset a regression.

**A possible regression** is a first-pass regression the re-check did not confirm: not repeated, repeated weakly (under 5 of 6, or an attempt read it better), on the noise list, or not re-checked (over the cap, or the re-check could not run). The **Possible regressions** table lists each with its attempt counts. It is not WORSE, and it is not a pass either: read its attempts before deciding. A re-check that could not run, for any reason but the cap, makes the suite CAN'T JUDGE.

**What BETTER needs.** Nothing re-checks an improvement, so it counts only when both grading orders read it on the same criterion in all three first-pass attempts. **A possible improvement** is one read in two of the three: the **Possible improvements** table lists each with its attempt counts and evidence, and the results file carries it as `verdict.possibleImprovements`. It is never BETTER, so a suite with only possible improvements reads NO DIFFERENCE FOUND. A re-check's attempts never count toward an improvement.

The two passes are not independent. They share the web, the grader and the moment, so a grader leaning or a steady difference between dev and a preview can repeat; the noise list is how a repeat like that is kept out of WORSE once it has been seen. A real regression that shows in about half of attempts usually reads as a possible regression, not WORSE. The false rate behind this rule (roughly 2% to 8% of no-change suites of 9 to 13 cases and up to about 12% at 20, against 16 of 23 measured under the single-pass rule) is an estimate replayed from 23 suite comparisons, not a measurement.

A change must be observable in the outputs, not a preference about presentation. Read the cited case and evidence before deciding what to fix. A tie means both grading orders found no material difference. A disagreement between orders is reported separately.

**VOID** means an arm changed under the suite while it ran: the candidate served a new commit, or dev deployed a change that reaches the suite. Nothing was compared; run it again on a still preview. The job summary's **Arm versions** table lists the commits each arm served.

**CAN'T JUDGE** is an execution failure, not a quality verdict. One unjudged pair in either pass fails the suite, even when another case confirms a regression. A pair is unjudged if either arm cannot produce usable output or either grading order fails after its retries. A grading call whose answer does not parse, leaves out a criterion or meets a rate limit is tried up to 3 times, waiting as long as a rate limit's own `retry-after` header asks; any other grading error gets only the AI SDK's own retries. A judged tie is not a missing judgment. **Why pairs were not judged** counts, per suite, the attempts the base or the candidate failed to answer, the pairs the judge failed to grade, and the attempts a stop never ran: an arm that failed to answer is about that build, a judge that failed to grade is not. Read **Not judged attempts** for the case, attempt, side, run IDs and error. A grader error that used all 3 tries names each try's finish reason and input/output tokens: `length` is an answer cut off at the judge's output cap (128,000 tokens, thinking included) or, rarely, the context window, `content-filter` a model refusal, `stop` a finished answer that still did not parse or left out a criterion. A grader error that was never retried counts as `other error`. Fix the cause and run again.

A first pass that judges no pairs, or a grader whose provider refuses its
credentials, stops the invocation before it schedules more work. The
**Stopped early** table names the side, the case and a fixed reason. A partial
case fails its suite but does not stop the invocation. Neither a WORSE verdict
nor a failure that recovers on retry stops it.

## Code reference

| Export from `@goodparty_org/judge` | Source                                                       | Use                                                                         |
| ---------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `defineExpectedResultEvalSuite`    | [expectedResult.ts](../packages/judge/src/expectedResult.ts) | Define and register known-answer cases.                                     |
| `ExpectedResultEvalCase`           | [expectedResult.ts](../packages/judge/src/expectedResult.ts) | Type an expected-result fixture.                                            |
| `ExpectedResultEvalSuite`          | [expectedResult.ts](../packages/judge/src/expectedResult.ts) | Type a defined expected-result suite.                                       |
| `ExpectedResultRunContext`         | [expectedResult.ts](../packages/judge/src/expectedResult.ts) | Type a run callback's context.                                              |
| `ExpectedResultJudgeContext`       | [expectedResult.ts](../packages/judge/src/expectedResult.ts) | Type the judge context with input and model helper.                         |
| `Annotate`                         | [annotation.ts](../packages/judge/src/annotation.ts)         | Type an annotation callback.                                                |
| `JudgeModel`                       | [judgeModel.ts](../packages/judge/src/judgeModel.ts)         | Type a schema-based model judgment call.                                    |
| `definePairwiseAgentEvalSuite`     | [pairwise.ts](../packages/judge/src/pairwise.ts)             | Define and register a comparison suite.                                     |
| `chatTurns`                        | [chatTurns.ts](../packages/judge/src/chatTurns.ts)           | Drive a scoped chat conversation and return its transcript.                 |
| `ChatTurnsInput`                   | [chatTurns.ts](../packages/judge/src/chatTurns.ts)           | Type a chat suite's input; each scope requires its own fields.              |
| `ChatScope`                        | [chatTurns.ts](../packages/judge/src/chatTurns.ts)           | Every chat scope `chatTurns` drives.                                        |
| `BriefingChatAnchor`               | [chatTurns.ts](../packages/judge/src/chatTurns.ts)           | Point a briefing chat at a passage, or at all nulls for the whole briefing. |
| `PairwiseAgentEvalSuiteDefinition` | [suite.ts](../packages/judge/src/suite.ts)                   | Type a pairwise definition before registration.                             |
| `PairwiseAgentEvalSuite`           | [suite.ts](../packages/judge/src/suite.ts)                   | Type a defined pairwise suite.                                              |
| `isPairwiseAgentEvalSuite`         | [suite.ts](../packages/judge/src/suite.ts)                   | Identify a pairwise suite export.                                           |
| `EvalCase`                         | [suite.ts](../packages/judge/src/suite.ts)                   | Type a pairwise fixture.                                                    |
| `CaseGrading`                      | [suite.ts](../packages/judge/src/suite.ts)                   | Type case-specific instructions for the grader.                             |
| `EvalMode`                         | [suite.ts](../packages/judge/src/suite.ts)                   | Select a Win or Serve identity.                                             |
| `SuiteProfile`                     | [suite.ts](../packages/judge/src/suite.ts)                   | Describe the test identity and its starting state.                          |
| `EvalContext`                      | [suite.ts](../packages/judge/src/suite.ts)                   | Type setup and run context for the current arm.                             |
| `EvalApi`                          | [suite.ts](../packages/judge/src/suite.ts)                   | Type the signed-in API client.                                              |
| `AgentRunResult`                   | [suite.ts](../packages/judge/src/suite.ts)                   | Read a background run's status, artifact, or error.                         |
| `AgentRunStatus`                   | [suite.ts](../packages/judge/src/suite.ts)                   | Type a run's lifecycle state.                                               |
