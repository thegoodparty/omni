# ecr-lifecycle

Retention for the console-managed `gp-ai-projects` ECR repository. One resource:
an `aws_ecr_lifecycle_policy`. Applied by `prod/shared-infra`, because it is the
account-wide kind of resource no single environment owns.

## The depth figures are a stall budget

`gp-ai.yml` pushes one image per main commit and the release train pins the
newest. A frozen or failing train leaves prod on an older tag while new ones keep
arriving, and nothing caps that stall — so a rule's `countNumber` is how long prod
may sit on an old SHA before its pinned image expires and the next task launch
fails with `CannotPullContainerError`. It is not a rollback budget.

| Prefix | Kept | Roughly |
| --- | --- | --- |
| `autopilot-agent-` | 400 | ~200 base + ~200 Playwright, ~10 days of main pushes |
| `serve-analyze-` | 300 | ~18 days |
| `ddhq-matcher-` | 300 | ~18 days |
| `pmf-engine-`, `broker-`, `engineer-agent-`, `case-scout-` | 5 | rollback copy for a torn-down service |

`autopilot-agent-` covers both variants with one rule because it is a prefix of
`autopilot-agent-playwright-`, and ECR rejects duplicate prefixes in one storage
class.

`ddhq-matcher` has not run since 2026-04, but `gp-ai.yml` still pushes it on
every main commit and a prod task definition pins the newest, so its depth is the
same stall budget rather than a measure of use.

## Descriptions are capped at 255 characters

ECR rejects the **entire** policy if any one rule's `description` exceeds 255,
which fails the apply rather than the PR that wrote it — that is what blocked
`prod/shared-infra` on 2026-12-08, at 578, 302 and 261 characters. Rule
descriptions are therefore short and point here.

`ci-check-ecr-retention.sh` enforces three properties of this policy from the
files alone, with no AWS: every prefix `gp-ai.yml` builds has a rule, every live
prefix keeps at least `MIN_KEPT` images, and no description exceeds 255
characters. It runs in `gp-ai.yml`.
