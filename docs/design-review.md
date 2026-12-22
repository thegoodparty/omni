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

Both rollout variables can stay unset when the workflow lands on `main`. With neither set, automatic jobs skip before installing dependencies, calling Bedrock, or posting to any PR.

1. Open [PR review (advisory)](https://github.com/thegoodparty/omni/actions/workflows/pr-review.yml) and choose **Run workflow** on `main`. The default **smoke** suite replays three historical cases: [#4040](https://github.com/thegoodparty/omni/pull/4040) should catch a `TeamBadge` sizing override, [#4088](https://github.com/thegoodparty/omni/pull/4088) should allow a surface-token fix, and [#4167](https://github.com/thegoodparty/omni/pull/4167) should skip a styleguide-only diff. Choose **full** to replay every labeled case. Both suites make three attempts per case and post no PR comments.
2. To test publication, set the `DESIGN_REVIEW_PILOT_PR` repository Actions variable to the number of one same-repository draft PR targeting `main`. Push a commit or mark the PR ready for review. Check the advisory comment, exact head SHA, and linked `review.json`. Delete the variable when you finish.
3. Review the findings and replay results before setting `DESIGN_REVIEW_INFERENCE_ENABLED` to `true` for all PRs.

## Turn feedback into an eval

1. Reply on the PR with the reviewed SHA, the file and line, what the bot got wrong or missed, and the rule or exception that applies.
2. A human must confirm the expected verdict and finding in that thread. A bot result or an unconfirmed reply does not become a case.
3. Edit [the case list](../packages/pr-review/evals/design-review.cases.json) in GitHub. Add the PR number, exact `head`, the `mergeBase` from the run record as `base`, the full commit SHA of the rulebook used to label it as `rulesSha`, the expected `verdict`, and a `why` with a link to the human confirmation. Use `mustFind` entries like `["Component.tsx", "sm:grid-cols-2", "raw_value"]` and `mustIgnore` entries like `["Component.tsx", "{issues.subject}</p>"]`. A `mustFind` snippet must identify a citable added line; `mustIgnore` can also identify an addition marked as unchanged context. Each path is a filename or path suffix. Omit `base` for a historical case replayed against the commit's first parent. Do not copy customer data, credentials, or any other private material into a case.

The initial cases come from [the design-check skill's human-labeled PRs](../.claude/skills/design-check/evals.md), scoped to gp-webapp and labeled against [the rulebook at #4702](https://github.com/thegoodparty/omni/pull/4702). Every replay variant reads the rules and tokens from the case's `rulesSha` and checks dated exceptions as of that commit's UTC date. The `base` and `head` select the diff. Give new rules new cases with their own `rulesSha` so older answers stay valid. A replay uses the same reviewer as CI and makes three attempts per case through [Judge](agent-evals.md#expected-result-suites).

```sh
npm ci --ignore-scripts
npm run build -w packages/contracts
npm test -w packages/pr-review
DESIGN_REVIEW_PREFLIGHT=1 npm run eval -w packages/pr-review
npm run eval -w packages/pr-review
```

Use Node from `.nvmrc` and a checkout with the fixture commits. A PR's head may not be in the main branch history after a squash merge. If it is missing locally, fetch `refs/pull/<PR number>/head` from `origin` and verify it supplies the exact fixture commit before replaying. Preflight loads the historical rules and verifies scope and anchors without calling a model. Live replays use your existing AWS credential chain (for example, `AWS_PROFILE`) with access to invoke the Claude inference profile from `us-west-2`. Run one case with `-- -t <PR number>` before spending on the full suite.

## Change the review model

- **New Actions runs:** `gh variable set DESIGN_REVIEW_MODEL --repo thegoodparty/omni --body us.anthropic.claude-opus-4-7` sets a repository override. Use an available US Bedrock Claude inference profile ID. Removing the variable restores the default.
- **One local eval:** `PR_REVIEW_MODEL=us.anthropic.claude-opus-4-7 npm run eval -w packages/pr-review -- -t 4040` changes the model for that command.
- **Versioned default:** edit `modelId` in [`src/model.ts`](../packages/pr-review/src/model.ts). The default is `us.anthropic.claude-sonnet-5-5` and applies when there is no override.

## Run records and pilot measurement

The linked Actions run keeps `review.json` as an artifact for 90 days. It contains the PR, base, head and merge-base SHAs, trusted reviewer/rules SHA, verdict, and findings, plus model, duration, and token usage when available. Canceled or superseded jobs may not produce a record. If an incomplete result contains findings with resolved citations, they remain in the artifact and the comment says **Not evaluated**.

Look for `outputDiagnostics` in `review.json` or the replay's attempt logs for invalid output or a citation repair. It records the model's completion reason when available and distinguishes a structured response failure from rejected findings. Each rejected finding in the initial review contributes one reason: unknown finding kind, unknown added-line ID, unmatched evidence, or a blank cited line in the source-derived replay. When a repair is attempted, its outcome is recorded and available token usage includes both calls. These diagnostics contain no prompt, raw model response, or text from rejected findings.

The full replay allows 30 minutes for evals and reserves time in the job to upload `design-review-eval.jsonl` after a failed assertion or an eval step timeout. The artifact is retained for 90 days. Each completed attempt records its fixture and reviewer SHAs, `rulesSha`, `reviewDate`, expected and actual verdicts, all resolved findings, and any available diagnostics, duration, and token usage. The grade records missed anchors, wrong kinds, explicitly forbidden matches, and how many excerpts appear on their cited lines. Excerpt matching checks transcription only. Read the finding against the pinned source to judge whether the citation supports it and whether extra findings are valid.

Choose **comparison** in the same manual workflow to replay five cases with both the CI reviewer and the review steps of the [design-check skill at #4702](https://github.com/thegoodparty/omni/blob/58b28de80574f5c26d19f9f96c7a21f326c17784/.claude/skills/design-check/SKILL.md). Both use the same Bedrock model, rules and fixture SHAs. The skill variant can read surrounding UI source at those SHAs and returns proposed findings without CI's eligible-line validation. The JSONL artifact labels each variant; the automated assertions still grade the CI variant. Compare the skill findings with the human-labeled anchors and the CI findings separately from CI's citation diagnostics.

Choose **dispositions** to compare the existing CI reviewer (`ci`), a scan that classifies each candidate as `violation`, `allowed`, or `uncertain` (`dispositions`), and the same scan followed by a batched verifier (`verified`). The experimental arms share the exact scan response. The verifier tries to disprove each lead using the trusted rules and pinned diffs of the candidate files. It may cite another eligible line within eight lines of the original location in the same file. Only explicit violations with exact added-line evidence count as findings. Uncertainty, incomplete coverage, or invalid evidence produces **Not evaluated**. The experimental arms share one two-minute inference deadline and use no separate citation-repair call. Neither arm runs on PRs or publishes comments.

The dispositions replay records the same grades for all three variants, plus each experimental candidate's initial and final disposition and `unraisedAnchors` (required anchors absent from the scan at their exact location). Use them to distinguish a scan miss from a verifier rejection, a nearby anchor, or a bad citation. The artifact includes total latency and usage; the verified arm also records the incremental verification call. Workflow assertions continue to grade the CI reviewer, so the run can fail while still saving all three variants' grades.

Choose **formats** to run the full corpus twice at the same trusted checkout with `us.anthropic.claude-opus-5-5`, low effort, and source-derived citations. In this suite only, the model supplies a line ID and the runner takes up to 250 characters from the nonblank source line; citation repair supplies only a replacement ID. Excerpt matching is guaranteed for those findings and cannot tell whether the selected line supports the issue. The **native** arm sends the JSON schema through Bedrock's response format. The **prompted** arm sends the same schema in the system prompt and uses the same local validation. The arms run one at a time so they don't compete with each other for Bedrock capacity. Compare the `-native` and `-prompted` JSONL artifacts for malformed JSON, schema mismatches, incomplete reviews, verdicts, finding grades, and cost. Each arm records the effort, format, and citation mode and uses the full replay's time budget. This experiment posts no PR comments.

The review job uses the `production` GitHub environment, which allows only `main`, so GitHub OIDC presents the environment subject trusted by `AWS_ROLE_ARN` on both PR events and manual replays. The job creates no deployment record. Its short-lived AWS session is scoped to Bedrock inference through US Claude profiles and passed only to the review or eval step. No provider API key is needed.

The root Zod dependency supplies the hoisted AI SDK's peer dependency in the reviewer-only production install; the workspace declares the same version range for its own schemas.

Use the newest record per PR head when measuring the pilot. Count human-confirmed false blocks, and have a human review a sample of **Would allow** results for misses. Track incomplete reviews separately. To measure what the reviewer adds, compare each confirmed finding with the [existing design-system ratchet](../packages/gp-webapp/AGENTS.md#styleguide) on the same head. Mark which confirmed findings the ratchet would have caught; a green ratchet alone does not establish that a finding is correct. Save the JSON records before they expire if the pilot runs longer than the retention window.

## Reusing the runner

[`packages/pr-review/src/runner.ts`](../packages/pr-review/src/runner.ts) owns bounded snapshot loading, structured AI SDK output, evidence validation and verdict records. A reviewer supplies its trusted rules, file filters, finding kinds, and verdict rule. Register a new reviewer in `src/cli.ts` and the workflow matrix. Keep privileged jobs pinned to the trusted base; PR commits are fetched as Git objects and never checked out or executed. The publisher checks the live PR head before writing and rejects runs older than the current comment.

The runner labels eligible added lines in the pinned, scoped diff with IDs. A contiguous replacement that differs only in leading indentation, or a uniquely matched block of deleted and added code, is marked `+[unchanged]` and kept as context. Ambiguous matches and copies without a corresponding deletion remain eligible. The labels count toward the diff size limit. Live reviews and the standard replay require the model to supply an eligible ID and an exact excerpt. The runner checks that the excerpt is on the cited line before resolving its path and line from Git.

If a complete review has rejected citations and all findings use allowed kinds, the same model gets one repair call within the original two-minute inference budget. It can supply only a replacement ID and, for live reviews and the standard replay, a corrected quote. All repaired citations must pass the original validation before the verdict is issued. A failed or incomplete repair leaves the result **Not evaluated** and keeps the originally resolved findings in the artifact.
