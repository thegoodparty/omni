# Writing agent evals

## Pick the test that answers your question

| What are you testing?                                                                       | Use                                                                                                | What it needs                                                                                  |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Does one version give a known right answer? Examples: a PII gate, classifier, or guardrail. | Expected-result suite                                                                              | Runs one build, in process or against a preview. Needs a judge model only if a check calls `expectResult` or `judgeModel`. |
| Did a prompt change, model swap or tool change make the agent better or worse than main?    | Pairwise suite (the universal judge)                                                               | Two running gp-api instances, normally deployed dev and a PR preview.                          |
| Is deterministic code correct without a model?                                              | Plain unit test, not an eval                                                                       | See [testing](testing.md).                                                                     |
| Did a change make a chat agent better or worse than main?                                   | Pairwise suite that drives the chat routes (`chatTurns`)                                           | Two running instances, as for any pairwise suite. See [Chat suites](#chat-suites).             |
| Does a chat prompt meet a behavioral contract against a real LLM?                           | [Chat prompt evals](../packages/gp-api/src/chats/evals/README.md)                                  | Opt-in Vitest tests for existing chat contracts.                                               |
| Is the Chief of Staff meeting an existing golden benchmark?                                 | [Chief of Staff golden bench](../packages/gp-api/src/chats/general/chief-of-staff/evals/README.md) | Use its curated conversation cases and rubric for that benchmark.                              |

## Expected-result suites

Put the suite in a `*.eval.ts` file. Export `defineExpectedResultEvalSuite(name, { run, cases })` as the default. Each case supplies `id`, `input`, and `check`. Up to five cases run concurrently in a suite. Each starts three attempts in parallel and fails if any attempt fails. Use `await ctx.annotate(message, type)` inside `run` to add evidence labeled by attempt to the Vitest report.

```ts
import { defineExpectedResultEvalSuite } from '@goodparty_org/judge'
import { expect } from 'vitest'
import { classifyMessage } from './classifyMessage'

export default defineExpectedResultEvalSuite('message_classifier', {
  run: async (input: string) => classifyMessage(input),
  cases: [
    {
      id: 'thanks',
      input: 'Thank you!',
      check: ({ output }) => {
        expect(output.label).toBe('gratitude')
      },
    },
  ],
})
```

See [the case scout gate suite](../packages/gp-api/src/caseScout/caseScoutGate.eval.ts) for a full example. The automated SMS review's model half is the `sms_review` suite ([cases](../packages/gp-api/src/outreach/sms_review.cases.ts)); it needs `ANTHROPIC_API_KEY` and an `AI_MODELS` that names a catalog model, and its injection cases sit in the same file. Omni is public. Never commit private or real data. Load it at run time from a private location and keep it out of annotations and shared reports. Annotations reach a public job summary, so a suite must not print a token, key or test-user secret: nothing on the judge side scrubs one back out, and a report is printed as the case wrote it.

### Chat assertion suites

A chat agent's assertion suite keeps its cases in `<suite>.cases.json` beside the eval file, checked by `AssertionCaseListSchema` from `@goodparty_org/contracts`. A case is fictional `turns`, a `condition` for people, and 1 to 4 `statements`. Each statement is judged alone against the transcript and never sees the condition, so it must stand on its own. Write one observable fact per statement, with no examples, no UI nouns the reply might not use, and no vague verbs like "explains". The file has two lists. `active` runs everywhere, including the PR guard. `knownFailing` holds cases that reproduce a failure the agent still has, and runs only with `JUDGE_KNOWN_FAILING=1`. Move a case to `active` in the PR that fixes the agent. Examples: [chief_of_staff_checks](../packages/gp-api/src/chats/general/chief-of-staff/chief_of_staff_checks.eval.ts) and [campaign_assistant_checks](../packages/gp-api/src/chats/general/campaign-manager/campaign_assistant_checks.eval.ts), whose `run` seeds the race on record and sets Pro unless a case says `"plan": "free"`. Decision: [ADR](adr/2026-12-11-chat-assertion-cases-live-in-a-json-list-with-a-known-failing-side.md).

### Run against the preview

An expected-result `run` gets only `{ annotate }`, with no signed-in user. To
exercise the PR preview, create one inside `run` with `createPreviewContext`.
It signs a new test user in to `JUDGE_CANDIDATE_URL` and returns the same
`EvalContext` a pairwise suite gets, so `chatTurns` and `ctx.runAgent` work
unchanged. Pass `annotate` so each turn lands on the attempt, and `profile` when
the agent reads the office.

```ts
import { chatTurns, createPreviewContext } from '@goodparty_org/judge'

run: async (input: string, { annotate }) => {
  const ctx = await createPreviewContext({ mode: 'serve', annotate })
  return chatTurns(ctx, { scope: 'chief_of_staff', turns: [input] })
},
```

Each call makes a new user, so every attempt starts clean. It needs
`JUDGE_CANDIDATE_URL` and `CLERK_SECRET_KEY`, which the PR guard sets, and
fails the attempt naming whichever is missing. For what removes the test users
afterwards, see [Signing in](../packages/judge/AGENTS.md#signing-in).

### Write checks in a case

Import Vitest's `expect` for exact values. Use `expectResult('…')` for a
statement that must be true of the attempt's output. The runner supplies the
output to the model and evaluates those statements after `check` returns, so
`expectResult` doesn't need `await`.

```ts
import { defineExpectedResultEvalSuite } from '@goodparty_org/judge'
import { expect } from 'vitest'

export default defineExpectedResultEvalSuite('meeting_briefing', {
  run: runMeetingBriefing,
  cases: [
    {
      id: 'fee-schedule',
      input: feeScheduleMeeting,
      check: ({ output, expectResult }) => {
        expect(output.briefing_status).toBe('briefing_ready')
        expectResult('references a concrete budget figure')
      },
    },
  ],
})
```

`runMeetingBriefing` is the suite's own adapter. The runner gives it the
case input on every attempt.

A false statement fails the attempt and shows the judge's reason. A provider
error or invalid response fails the attempt without a true/false judgment.
`expectResult` checks what the output says, not whether it is true in the
world. It makes one model call with a 60-second deadline and no search. For
structured evidence, such as checking a quoted span, use
`judgeModel(schema, prompt)` in `check` and assert on the returned object.
Only cases that use either model helper need `JUDGE_MODEL` and the provider's
credentials.

## Pairwise suites

Pairwise suites are paused. Their helper registers every case as skipped,
including in local Vitest runs and `/judge-eval`. Keep the cases for when
pairwise comparisons are ready to resume.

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
`Control:`. The comparison suites are paused.

The five `cases/<agent>.json` files those lists were are still in
`packages/gp-api/src/chats/evals/judge/cases/`, but nothing judges them. The
case scout reads case ids and conditions from an agent's assertion case list
(`chief_of_staff_checks.cases.json`, `campaign_assistant_checks.cases.json`) when it has one, and from the JSON only
for an agent without one; the scout's bench reads them the same way from its
own checkout. See `packages/gp-api/src/caseScout/AGENTS.md`.

## Compliance setup

`compliance_setup` uses the pairwise runner with synthetic campaigns. It reads
website and registration state after each arm runs through the existing Vercel
and Peerly mocks in dev and previews. The run routes remain unavailable in
production.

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

Set the agent's own credentials if needed. If a check calls `expectResult` or
`judgeModel`, also set `JUDGE_MODEL` and that model provider's key. For
example, `JUDGE_MODEL=anthropic/claude-sonnet-5-5` uses `ANTHROPIC_API_KEY`.

Set `skip: true` in an expected-result suite to pause all its cases. SMS
Review and Priority Focus Rating are skipped. They stay visible in Vitest's
report when selected, but make no model calls.

## The PR guard

[`judge-guard.yml`](../.github/workflows/judge-guard.yml) runs the **AI Evals**
check on ready, same-repository PRs when `JUDGE_GUARD_ENABLED=true`.
Make `AI Evals` required in the `main` ruleset only after the workflow with
that name is on `main`.

1. **Select suites.** A change to an eval file or any path in its directory
   selects that suite. For shared code, the model picker can add at most five
   suites allowed by [the code map](../packages/judge/src/guard/codeMap.ts).
   It cannot remove a direct match. If the picker fails, the direct matches
   still run. The picker doesn't read suite type or skip settings.
2. **Wait for the preview.** When any suite is selected, the guard waits until
   the preview serves the PR head or merge commit. It gives evals the preview
   URL in `JUDGE_CANDIDATE_URL`. A suite that exercises a deployed agent signs
   in to it with `createPreviewContext` in its `run` adapter. In-process suites
   use the PR checkout. The guard does not compare against dev.
3. **Run Vitest.** The suite definitions control skips. The guard runs one
   suite file at a time with up to five cases in flight. Each expected-result
   case still needs three passing attempts. A failing eval, missing preview,
   or preview that changes during the run fails the check. A run that reaches
   no suite or only intentionally skipped suites does not fail.

The PR comment lists selected files and counts for passed, failed, and
skipped cases. It links to the workflow for failure details. Find the failed
case and attempt there before deciding whether to fix the output or change an
assertion. Only change an assertion if the behavior change is intended.

## The case stability check

The pairwise case stability workflow is paused. Leave
`JUDGE_CASE_STABILITY_ENABLED` unset or false until pairwise runs resume. Case
Scout cases are assertion cases now and need no stability verdict: a prod
case lands in `active` only in a PR whose fix makes it pass, or the reviewer
moves it to `knownFailing`.

## Pass rule consistency

A flaky case is not always the judge. When the assistant breaks a case's
`handledWhen` rule in every reply, or meets it in only some, that is a problem
in the agent, and the backlog for improving it. Every results file already holds
both grading orders' reading of both replies, so this costs no run:

```sh
gh run download <saved pairwise run> -p 'case-stability-*'
npm run eval:consistency -w packages/judge -- $(find <dir> -name '*results.json')
```

It prints one row per case: replies read, met, partly, not met and mixed. A
reply is the value both grading orders agree on, else mixed. Re-check attempts
count, and every saved run counts, VOID and CAN'T JUDGE ones included. Base and
candidate replies are pooled only when both arms served the same commits, as in
the stability check. When the saved run used different builds, only base replies are counted: pooled, a clean regression
would read as an assistant that meets the rule half the time. Rows are sorted by
the share of replies that met the rule, lowest first, so cases that never meet
it and cases that meet it only some of the time come before cases that always
do. There is no pass threshold. Cases a run did not select are skipped, and so
is a case none of whose attempts was graded (the results file keeps only graded
attempts); cases with no `handledWhen` are listed under **No pass rule**. Saved stability artifacts expire after 14 days (`judge-eval-results` after
30), so download the runs you want to compare before then.

## Get results as an agent

Read the guard's comment with `gh pr view <pr> --comments` (marker
`<!-- universal-judge-guard -->`). Use `gh run view <run> --log` for
Vitest failure output. The comment shows counts, not raw model outputs.

## Read the results

Start with Vitest annotations. They show the evidence for an individual attempt, such as intermediate results, excerpts, and grading. For expected results, read the failed check and its attempt number. For saved pairwise runs, look at the verdict table first and then inspect the attempts behind it.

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
| `ExpectedResultCheckContext`       | [expectedResult.ts](../packages/judge/src/expectedResult.ts) | Type a case's output and model helpers.                                    |
| `Annotate`                         | [annotation.ts](../packages/judge/src/annotation.ts)         | Type an annotation callback.                                                |
| `JudgeModel`                       | [judgeModel.ts](../packages/judge/src/judgeModel.ts)         | Type a schema-based model judgment call.                                    |
| `definePairwiseAgentEvalSuite`     | [pairwise.ts](../packages/judge/src/pairwise.ts)             | Define and register a comparison suite.                                     |
| `createPreviewContext`             | [previewContext.ts](../packages/judge/src/previewContext.ts) | Sign an expected-result `run` in to the PR preview as a new test user.      |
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
