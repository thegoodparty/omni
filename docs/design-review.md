# Advisory design system review

Once enabled for a PR, the advisory design review runs when the PR to `main` opens, reopens, receives a push, becomes ready for review, or is retargeted to `main`. That includes drafts and PRs with no webapp changes. The bot updates one PR comment with the reviewed commit and a link to the run. No verdict changes merge eligibility.

| Verdict           | Meaning                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| **Would block**   | The review completed and found at least one new off-system change.                                    |
| **Would allow**   | The review completed and found no new off-system changes.                                             |
| **Out of scope**  | No eligible new lines in production `gp-webapp` TSX or TypeScript hunks with styling class constants. |
| **Not evaluated** | The review could not complete, or the PR came from a fork.                                            |

The pilot looks for raw visual values, overrides to styleguide components, hand-built replacements for available components, and explicit rule breaks such as missing tooltips or the wrong size or variant for a job. It uses the [component catalog](../packages/styleguide/COMPONENTS.md), [product rules](product-design.md), [design memory](design-memory/learned.md), [Tailwind tokens](../packages/styleguide/src/tailwind-theme.css), and [component decisions](product-design-gaps.md#part-4-components) from the trusted checkout. Tests, stories, CSS files, and changes inside styleguide, admin, and candidate sites are outside the pilot. The `.ts` filter looks for class identifiers and Tailwind utility patterns in changed hunks; the model decides whether that code is UI styling.

## Try it before enabling reviews for everyone

Both rollout variables can stay unset. With neither set, automatic UI review skips inference and publication. Same-repository PRs that change design policy or eval expectations still run the policy replay below.

1. Open [PR review (advisory)](https://github.com/thegoodparty/omni/actions/workflows/pr-review.yml) and choose **Run workflow** on `main`. The default **smoke** suite replays three historical cases: [#4040](https://github.com/thegoodparty/omni/pull/4040) should catch a `TeamBadge` sizing override, [#4088](https://github.com/thegoodparty/omni/pull/4088) should allow a surface-token fix, and [#4167](https://github.com/thegoodparty/omni/pull/4167) should skip a styleguide-only diff. Choose **full** to replay every labeled case. Both suites make three attempts per case and post no PR comments.
2. To test publication, set the `DESIGN_REVIEW_PILOT_PR` repository Actions variable to the number of one same-repository draft PR targeting `main`. Push a commit or mark the PR ready for review. Check the advisory comment, exact head SHA, and linked `review.json`. Delete the variable when you finish.
3. Review the findings and replay results before setting `DESIGN_REVIEW_INFERENCE_ENABLED` to `true` for all PRs.

## Turn feedback into an eval

1. Reply on the PR with the reviewed SHA, the file and line, what the bot got wrong or missed, and the rule or exception that applies.
2. A human must confirm the expected verdict and finding in that thread. A bot result or an unconfirmed reply does not become a case.
3. Edit [the case list](../packages/pr-review/evals/design-review.cases.json). Add the PR number, exact `head`, the `mergeBase` from the run record as `base`, and the expected `verdict`. Use `why` for the PR-level reason and a link to the human confirmation. Leave out `base` to compare with `head`'s first parent. Do not copy customer data, credentials, or any other private material into a case.

Start with what you know. In `mustFind`, write a short `finding` that identifies the UI problem and why it breaks the rule. Add the `file`, an identifying snippet of added `code`, and the expected `kind` for the automated check. For example:

```json
{
  "finding": "Undo must use ghostPrimary in size small; the inline link style is for Add it back.",
  "file": "EmailLetterWriteStep.tsx",
  "code": "variant=\"link\"",
  "kind": "rule_break"
}
```

A `would_block` case can name one verified finding. Unlisted findings on it need human review before they count as false positives. To test a tempting false positive, write a separate `would_allow` case. It expects zero findings. For a visual copy allowed by §7, name the existing screen and pin the source of the copy in `slice.previous`. Keep the full-PR cases for integration and give each focused case one judgment to test.

To focus a case on part of a historical PR, add a `slice` with a short `id`, `file`, and `line` from the pinned head. For example, the `4178-missing-audience-prerequisite` case tests whether Continue can wait for a list selection; `4178-silent-autosave-wait` tests the adjacent condition independently. Each slice retains its PR provenance. The selected line must already be an eligible addition in the full snapshot. Nearby source and an optional `previous` location (`file` and `line` from the base) are context only. Review slices in the standard and policy suites; the focused experiments use the original full PRs.

## Change the design policy

- **Review policy:** [design reviewer policy](design-review-policy.md) explains how to apply [product design](product-design.md), [learned rules](design-memory/learned.md), and Part 4 of [component decisions](product-design-gaps.md) to a PR. Design can edit these documents to change what the reviewer requires, prefers, or exempts. A dated exception is policy too.
- **Code evidence:** each case's `base` and `head` fix the code being replayed. The catalog and tokens come from `head` unless the case sets `referenceSha`. Existing fixtures preserve the reference material originally used to label them at [#4702](https://github.com/thegoodparty/omni/pull/4702), including cases that predate the catalog. That reference does not select the rules.
- **Expected behavior:** the case list records human judgment. The standard suite reads current policy so changing a rule can improve the reviewer on existing examples. The controlled **formats**, **evidence**, and **discovery** experiments keep their original policy and exception date fixed.

When a same-repository PR changes policy, the trusted workflow replays the same fixtures with the current and proposed text, holding code evidence, the model, and the exception date fixed. It reports failures already present on `main` and candidate-only differences in the PR check summary. A newly failing assertion in at least two paired trials fails the policy comparison. Individual misses, incomplete trials, and edited or removed cases are visible separately. A change to expectations alone replays just the changed cases. Review the changed rule and the linked evidence before correcting or removing a case; the workflow never changes a label. A candidate-only failure is evidence to investigate, not proof that a rule is contradictory.

For policy that has already changed on `main`, choose **policy** in the manual workflow. It compares the original [#4702](https://github.com/thegoodparty/omni/pull/4702) rulebook with current policy against today's case list and reports the same differences.

```sh
npm ci --ignore-scripts
npm run build -w packages/contracts
npm test -w packages/pr-review
DESIGN_REVIEW_PREFLIGHT=1 npm run eval -w packages/pr-review
npm run eval -w packages/pr-review
```

Use Node from `.nvmrc` and a checkout with the fixture commits. New cases in the policy replay must use refs in trusted `main` history, for example the commit produced by a squash merge. Preflight checks policy inputs, scope and anchors without calling a model. Live replays use your existing AWS credential chain (for example, `AWS_PROFILE`) with access to invoke the Claude inference profile from `us-west-2`. Run one case with `-- -t <PR number>` before spending on the full suite.

## Change the review model

- **New Actions runs:** `gh variable set DESIGN_REVIEW_MODEL --repo thegoodparty/omni --body us.anthropic.claude-opus-4-7` sets a repository override. Use an available US Bedrock Claude inference profile ID. Removing the variable restores the default.
- **One local eval:** `PR_REVIEW_MODEL=us.anthropic.claude-opus-4-7 npm run eval -w packages/pr-review -- -t 4040` changes the model for that command.
- **Versioned default:** edit `modelId` in [`src/model.ts`](../packages/pr-review/src/model.ts). The default is `us.anthropic.claude-sonnet-5-5` and applies when there is no override.

## Run records and pilot measurement

The linked Actions run keeps `review.json` as an artifact for 90 days. It contains the PR, base, head and merge-base SHAs, trusted reviewer/rules SHA, verdict, and findings, plus model, duration, and token usage when available. Canceled or superseded jobs may not produce a record. If an incomplete result contains findings with resolved citations, they remain in the artifact and the comment says **Not evaluated**.

Look for `outputDiagnostics` in `review.json` or the replay's attempt logs for invalid output or a citation repair. It records the model's completion reason when available and distinguishes a structured response failure from rejected findings. Each rejected finding in the initial review contributes one reason: unknown finding kind, unknown added-line ID, unmatched evidence, or a blank cited line in the source-derived replay. When a repair is attempted, its outcome is recorded and available token usage includes both calls. These diagnostics contain no prompt, raw model response, or text from rejected findings.

The full replay allows 30 minutes for evals and reserves time in the job to upload `design-review-eval.jsonl` after a failed assertion or an eval step timeout. The artifact is retained for 90 days. Each completed attempt records its case ID, fixture and reviewer SHAs, `rulesSha`, `reviewDate`, expected and actual verdicts, all resolved findings, and any available diagnostics, duration, and token usage. The grade records missed anchors, wrong kinds, and how many excerpts appear on their cited lines. Count a blocking verdict against a `would_allow` case as a false block. Excerpt matching checks transcription only. Read the finding against the pinned source to judge whether the citation supports it and whether extra findings are valid.

Choose **comparison** in the same manual workflow to replay five cases with both the CI reviewer and the review steps of the [design-check skill at #4702](https://github.com/thegoodparty/omni/blob/58b28de80574f5c26d19f9f96c7a21f326c17784/.claude/skills/design-check/SKILL.md). Both use the same Bedrock model, rules and fixture SHAs. The skill variant can read surrounding UI source at those SHAs and returns proposed findings without CI's eligible-line validation. The JSONL artifact labels each variant; the automated assertions still grade the CI variant. Compare the skill findings with the human-labeled anchors and the CI findings separately from CI's citation diagnostics.

Choose **dispositions** to compare the existing CI reviewer (`ci`), a scan that classifies each candidate as `violation`, `allowed`, or `uncertain` (`dispositions`), and the same scan followed by a batched verifier (`verified`). The experimental arms share the exact scan response. The verifier tries to disprove each lead using the trusted rules and pinned diffs of the candidate files. It may cite another eligible line within eight lines of the original location in the same file. Only explicit violations with exact added-line evidence count as findings. Uncertainty, incomplete coverage, or invalid evidence produces **Not evaluated**. The experimental arms share one two-minute inference deadline and use no separate citation-repair call. Neither arm runs on PRs or publishes comments.

The dispositions replay records the same grades for all three variants, plus each experimental candidate's initial and final disposition and `unraisedAnchors` (required anchors absent from the scan at their exact location). Use them to distinguish a scan miss from a verifier rejection, a nearby anchor, or a bad citation. The artifact includes total latency and usage; the verified arm also records the incremental verification call. Workflow assertions continue to grade the CI reviewer, so the run can fail while still saving all three variants' grades.

Choose **formats** to run the full corpus twice at the same trusted checkout with `us.anthropic.claude-opus-5-5`, low effort, and source-derived citations. In this suite only, the model supplies a line ID and the runner takes up to 250 characters from the nonblank source line; citation repair supplies only a replacement ID. Excerpt matching is guaranteed for those findings and cannot tell whether the selected line supports the issue. The **native** arm sends the JSON schema through Bedrock's response format. The **prompted** arm sends the same schema in the system prompt and uses the same local validation. The arms run one at a time so they don't compete with each other for Bedrock capacity. Compare the `-native` and `-prompted` JSONL artifacts for malformed JSON, schema mismatches, incomplete reviews, verdicts, finding grades, and cost. Each arm records the effort, format, and citation mode and uses the full replay's time budget. This experiment posts no PR comments.

Choose **evidence** to adjudicate the same six leads on [#3478](https://github.com/thegoodparty/omni/pull/3478), [#4119](https://github.com/thegoodparty/omni/pull/4119), and [#4154](https://github.com/thegoodparty/omni/pull/4154) with compact head excerpts and with bounded source from the pinned commits. The first two cases test moved styling, separate tooltip controls, and field guidance; #4154 checks that extra context does not erase the expected Alert. The JSONL pairs arms by `replayId` and records each lead's disposition, kind, canonical or nearby citation, and supporting context. Read those independently of the fixture category, especially for #3478. These are lead-level decisions. The suite has no whole-PR verdict and makes no changes to the answer key.

Choose **discovery** to replay [#4194](https://github.com/thegoodparty/omni/pull/4194) with the full-diff reviewer, the same reviewer on file batches, and the same batches with syntax hints from eligible added lines. Large files get their own batch; the remaining files stay together. Every eligible line belongs to exactly one batch. The two batch arms split the same 6,000 review tokens and 4,000 repair tokens across their calls and each has one two-minute deadline. Use the JSONL batch records to check coverage, format and citation failures, exact-anchor grades, and whether Undo and the upload Alert were identified with supporting evidence. Syntax hints are leads, not findings; the reviewer also scans the rest of the batch. An incomplete batch makes the overall arm **Not evaluated**. The original CI arm supplies the test assertions; its failures do not prevent the comparison rows from being saved.

Choose **source** to compare diff-only review with model-directed source reads on the four evidence and discovery cases. Both arms use the same current policy and output budget. The source arm records its read count, returned bytes, and navigation steps.

The focused Actions suites run three serial trials per PR on low-effort Opus 5.5 with native JSON and exact quotes, without posting PR comments. The artifacts retain parsed drafts separately from validated findings or decisions where available. Use the source pins to audit semantic support and extra findings, and compare supported findings with the ratchet. For a credential-free local check, run `DESIGN_REVIEW_PREFLIGHT=1 DESIGN_REVIEW_EVAL_FOCUS=evidence npm run eval -w packages/pr-review` and repeat with `discovery` or `source`. For a live local replay, use a clean checkout, omit `DESIGN_REVIEW_PREFLIGHT`, set `PR_REVIEW_MODEL=us.anthropic.claude-opus-5-5` to match Actions, and set `DESIGN_REVIEW_EVAL_REPORT` to a fresh JSONL path to save the records.

The review job uses the `production` GitHub environment, which allows only `main`, so GitHub OIDC presents the environment subject trusted by `AWS_ROLE_ARN` on both PR events and manual replays. The job creates no deployment record. Its short-lived AWS session is scoped to Bedrock inference through US Claude profiles and passed only to the review or eval step. No provider API key is needed.

The root Zod dependency supplies the hoisted AI SDK's peer dependency in the reviewer-only production install; the workspace declares the same version range for its own schemas.

Use the newest record per PR head when measuring the pilot. Count human-confirmed false blocks, and have a human review a sample of **Would allow** results for misses. Track incomplete reviews separately. To measure what the reviewer adds, compare each confirmed finding with the [existing design-system ratchet](../packages/gp-webapp/AGENTS.md#styleguide) on the same head. Mark which confirmed findings the ratchet would have caught; a green ratchet alone does not establish that a finding is correct. Save the JSON records before they expire if the pilot runs longer than the retention window.

## Reusing the runner

[`packages/pr-review/src/runner.ts`](../packages/pr-review/src/runner.ts) owns bounded snapshot loading, structured AI SDK output, evidence validation and verdict records. A reviewer supplies its trusted rules, file filters, finding kinds, and verdict rule. Register a new reviewer in `src/cli.ts` and the workflow matrix. Keep privileged jobs pinned to the trusted base; PR commits are fetched as Git objects and never checked out or executed. The publisher checks the live PR head before writing and rejects runs older than the current comment.

The runner labels eligible added lines in the pinned, scoped diff with IDs. A contiguous replacement that differs only in leading indentation, or a uniquely matched block of deleted and added code, is marked `+[unchanged]` and kept as context. Ambiguous matches and copies without a corresponding deletion remain eligible. The labels count toward the diff size limit. Live reviews and the standard replay require the model to supply an eligible ID and an exact excerpt. The runner checks that the excerpt is on the cited line before resolving its path and line from Git.

The source-enabled reviewer may ask for numbered excerpts or literal search results from the pinned base and head. Its tools can read only production webapp and styleguide source through fixed Git operations. They cannot read the host filesystem, answer key, or environment, and cannot run a shell, execute PR code, or make arbitrary network requests. The reviewer gets at most four navigation steps, ten source calls, and 12,000 source bytes inside the existing timeout and review-token budget. The final native structured call has no tools. Extra context cannot make a line eligible for publication.

If a complete review has rejected citations and all findings use allowed kinds, the same model gets one repair call within the original two-minute inference budget. It can supply only a replacement ID and, for live reviews and the standard replay, a corrected quote. All repaired citations must pass the original validation before the verdict is issued. A failed or incomplete repair leaves the result **Not evaluated** and keeps the originally resolved findings in the artifact.
