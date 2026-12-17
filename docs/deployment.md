# Deployment and CI

## Branch -> environment model

Single trunk. One long-lived branch, `main` (the default branch).

| Branch | Environment | Notes                                                      |
| ------ | ----------- | ---------------------------------------------------------- |
| `main` | dev         | Every PR targets it; each push deploys dev and runs CI     |
| `main` | prod        | Same commit, promoted to prod automatically once dev green |

All PRs open against `main`. A push to `main` deploys the dev environment and runs
full CI (including the post-merge Playwright E2E against the dev deploy). Prod is
never pushed to directly; it is reached only by automated promotion of the same
commit once its dev checks pass. See [The release train](#the-release-train-releaseyml)
below. There is no `qa` or `master` branch and no manual promotion PR.

### Concurrency: never `cancel-in-progress: true`

Every workflow's concurrency group uses `cancel-in-progress: false`. Canceling a
started run can kill `pulumi up` mid-deploy, which orphans the stack's S3 state
lock and permanently fails every later deploy of that stack until someone runs
`pulumi cancel` by hand. Queued (not yet started) runs are still superseded by
newer ones within a concurrency group, so rapid pushes don't pile up — the
trade-off is only that an in-flight stale run finishes before the newest one
starts.

### Serialize deploys, not checks

The per-service **check** workflows are scoped **per PR only**. On `main` they key
off `github.run_id`, which is unique per run, so pushes to `main` never share a
group at workflow level. Lint, typecheck, and tests share nothing across commits,
so a workflow-level group on `main` bought no safety and cost real time: a second
merge sat fully idle — no checkout, no jobs — until the first commit's entire run
finished, then paid its own full cycle (~20 min, observed 2026-08-05). So checks
run per-commit, unqueued.

The **deploys** serialize, but in one place: the release train
([below](#the-release-train-releaseyml)). Its `release-train` concurrency group
runs one train at a time, so all the shared-state deploys (ECR tags, Pulumi
stacks, ECS services, Vercel aliases) happen inside a single serialized run
rather than in per-service deploy jobs racing each other. Coalescing is intentional
and lives there too: when commits land close together, the train finishes the one
in flight and then jumps to the newest queued commit (`main` is linear, so the
older commit's code is already in the newer tree).

## Frontends (Vercel)

gp-webapp, gp-admin, and candidate-sites deploy to Vercel imperatively via the
Vercel CLI (no git integration), driven by GitHub Actions and the shared
`.github/actions/vercel-deploy` composite action.

- Each app is its own Vercel project; the build uses `rootDirectory=packages/<app>`.
- The dev deploy (the train's dev stage on push to `main`) hits Vercel's
  **preview** target with environment-scoped env vars, then aliases the result to
  `dev.goodparty.org`.
- PR previews run in the per-service workflow on `pull_request`, not in the
  train, and deploy with `VERCEL_PREVIEW_TOKEN`. That token belongs to
  `vercel-preview-user@goodparty.org`, a Vercel account with the **Developer**
  role, which can deploy previews but not production, so a pull request cannot
  reach production. Developer also cannot assign aliases, so a PR preview has
  only its generated URL (new on every push), which its deploy job writes into
  the PR's preview comment. Never raise that account's role or add a PR alias
  back: either one gives every pull request a token that can deploy
  production. The production token (`VERCEL_TOKEN`) lives only in the
  `production` environment, which only `main` can use.
- gp-ui's, candidate-sites' and gp-marketing's deployment protection,
  protection exceptions, deployment retention and firewall are owned by the
  Pulumi stack in `packages/vercel-config`. Change them there, never in the
  dashboard. candidate-sites previews are protected too, with
  `candidates-dev.goodparty.org` exempt; gp-marketing's are not (see that
  package's `AGENTS.md`).
- Vercel deletes preview deployments 30 days after they are created (each
  project's Deployment Retention Policy; gp-ui's, candidate-sites' and
  gp-marketing's are in `packages/vercel-config`, the rest are set in the
  dashboard). The
  policy skips any preview with a custom alias, so a PR alias keeps that build
  public forever. That is how bots reached over a thousand old previews in
  November 2026 and flooded GA4 with fake logins. `dev.goodparty.org` is the
  only preview alias we keep.
- gp-webapp's PR previews (`*-good-party.vercel.app`) are behind Vercel
  Authentication: only members of the Vercel team can open them. Bots scraping
  public preview URLs drove up Vercel costs in Nov 2026. Production is not
  protected, and `dev.goodparty.org` stays public through a Deployment
  Protection Exception on the gp-ui project. Both are in
  `packages/vercel-config`. CI gets through with
  the project's Protection Bypass for Automation secret (repo secret
  `VERCEL_AUTOMATION_BYPASS_SECRET`): the Playwright global setup trades it
  for Vercel's bypass cookie, scoped to the webapp host, and Node clients of
  the webapp's `/api` proxy send it as `x-vercel-protection-bypass`. Never
  set it in `extraHTTPHeaders`: that also sends it cross-origin to gp-api,
  Clerk and Stripe, whose CORS preflight rejects the unknown header.
- The prod deploy runs the same way but targets the production target; it is the
  train's prod stage for the same commit (see below), not a push to a prod branch.
- The build step runs with `NODE_OPTIONS: --max-old-space-size=6144`: `next
build` peaks near Node's default ~4GB heap and started OOMing intermittently
  on the runners (2026-06-12). The cap is per process and propagates to every
  worker the build spawns, so raise it cautiously — several workers at a
  bigger cap can trip the kernel OOM killer instead.
- The deploy step runs `vercel deploy --prebuilt --archive=tgz`: Vercel's
  `api-upload-paid` quota counts **uploaded files**, not deploys, and caps the
  account at 40,000 per 24h. A Next.js `.vercel/output` is tens of thousands of
  files (each `.func` bundle carries its own traced `node_modules`), so the
  parallel-agent PR volume exhausted the account-wide quota on 2026-08-25 and
  every preview deploy in the repo failed. `--archive=tgz` uploads the output as
  one compressed file, making each deploy cost ~1 against the quota. It changes
  only the upload transport, so preview and prod both use it.
- The action retries its network-only calls 3 times with backoff: the CLI
  install, `vercel pull`, `vercel deploy` of the prebuilt output, and
  `vercel alias set`. Each is safe to repeat. `vercel build` is not retried:
  it runs locally and fails for code, token or heap reasons.
- Each PR has **one** preview comment listing every app.
  `pr-preview-comment.yml` creates it and writes the gp-api row
  (`pr-<N>.preview.goodparty.org`); each Vercel app's deploy job fills in its
  own row with its latest URL and commit (`preview-name` on `vercel-deploy`).
  On a PR with no app code, gp-api and gp-webapp skip their deploys (see
  [PRs with no app code](#prs-with-no-app-code)), so neither of those rows is
  a preview of that commit.
- PR deploys are tagged with `prNumber` deployment metadata.
  The 3-hourly preview cleanup (`gp-api-cleanup-preview.yml`, run from
  `main`) deletes the previews of closed PRs, so a merged PR's builds stop being public within
  hours instead of at the 30-day retention cutoff. It uses `VERCEL_TOKEN` in
  the `production` environment because the preview token may not be allowed
  to delete deployments. Vercel caps deletes per window; a rate-limited run
  stops and the next one continues.

### Full-stack PR previews (gp-webapp <-> gp-api)

On every PR that touches app code, gp-api deploys a per-PR preview stack,
gp-webapp deploys a per-PR preview, and the Playwright e2e runs against that
full-stack pair — so the e2e always exercises the exact full-stack version
proposed in the PR.

- `NEXT_PUBLIC_API_BASE` is baked at build time, so the deploy job overrides it
  (via the `api-base` input on `vercel-deploy`) to the deterministic per-PR backend
  `https://pr-<N>.preview.goodparty.org` on every PR.
- `vercel pull` does not supply `NEXT_PUBLIC_VERCEL_TARGET_ENV`, so
  `vercel-deploy` writes it (`preview` or `production`, from its `target`
  input) into the pulled env before every build. gp-webapp's observability
  environment reads it with `NEXT_PUBLIC_API_BASE`: `production` is `prod`, a
  preview against `*.preview.goodparty.org` is `preview`, any other preview
  is `dev`.
- Coordinating the two independent workflows: a dedicated `e2e-wait` gate job
  polls gp-api's existing Deploy job (via the Actions API, scoped to the gp-api
  run for this commit) and waits for it to finish, proceeding on success and
  failing fast otherwise. This beats a blind timer, since gp-api's
  validate+build+ECS path is much slower than the webapp deploy. pulumi waits for
  ECS steady state, so a successful Deploy job means the new tasks are serving.
  The gp-api run is keyed to the source commit (PR head, or the pushed commit),
  which on a PR differs from `github.sha` (the merge commit) that the image is
  tagged with. The gate is a separate job so the parallel test shards don't each
  repeat the multi-minute poll.
- gp-api also exposes its deployed commit at `GET /v1/version` (`{ commit }`), set
  from the `GIT_SHA` build arg. After the status clears, `e2e-wait` confirms the
  edge is serving the expected `github.sha` via that endpoint (liveness alone is
  not enough on branch builds, where dev is always up on the prior commit).
- The suite itself is sharded across runners: `e2e-shard` fans the Playwright
  tests over a 6-way matrix, balanced by duration rather than Playwright's
  count-based `--shard`. Each shard lists the suite and runs the `file:line`
  slice `e2e-tests/scripts/plan-shards.mjs` assigns it from the last run's
  durations, which the `E2E` job records to the Actions cache
  (`e2e-durations-v1-*`; a PR reads its own latest, else main's). The `E2E`
  summary job merges the per-shard blob reports into one HTML report +
  `results.json`, publishes to S3, comments on the PR, and is the single
  required status check (red iff any shard failed, change detection failed, or
  a PR with app code got no preview URL from the webapp deploy). It never skips
  for a failed deploy, because the ruleset treats a skipped required check as
  passing; it skips only when a newer push cancelled the run first. `E2E` keeps
  that exact name because the `main` ruleset gates on it. This is the pre-merge
  E2E against the PR's own full-stack preview; after merge the release train
  runs a second E2E against dev before promoting the commit to prod (see
  below).

## Backends (Docker + ECR + Pulumi -> ECS Fargate)

gp-api builds a production Docker image, pushes it to ECR
(tagged with the commit SHA), and deploys to ECS Fargate via Pulumi. A push to
`main` runs the release train, whose dev stage deploys the dev environment and
whose prod stage promotes the same image (see below), not a push to a prod branch.
Both stages call the same composite deploy action, only with different env inputs.

- ECR tags are **immutable**. Deploy jobs check whether the SHA's tag already
  exists and skip the build/push if so — this is what makes re-running a deploy
  job possible after the image was pushed (same SHA, same source, same image).
- Per-PR **preview stacks** are ephemeral; stale ones are cleaned up
  (`gp-api-cleanup-preview.yml`). Stale means the PR is closed or has been idle
  for `PREVIEW_IDLE_DAYS` days (repo variable, default 21; `0` retires every
  open PR's stack); pushing a commit to an open PR brings its preview back.
- PR preview deploys and their teardown assume `github-actions-preview-deploy`
  (owned by `thegoodparty/ops`, ARN written in both workflows), never the
  admin deploy role. It is trusted by `pull_request` runs only, reaches
  `gp-pr-*`/`pr-*`-named or preview-tagged resources, reads only `GP_API_DEV`,
  and can create a role only with the preview permissions boundary. A preview
  that needs a new kind of AWS resource needs that role widened in ops first.
  The scheduled cleanup runs from `main` and keeps `vars.AWS_ROLE_ARN`.
- `gp-api-infrastructure-diffs.yml` posts a Pulumi diff on infra-touching PRs.
  It assumes the same `github-actions-preview-deploy` (ARN in the workflow),
  whose diff grants are reads only, each named: gp-api's current dev and prod
  state, the state passphrase, the two Grafana tokens, and the lookups the
  program makes today. A program change that adds an AWS lookup, or reads a
  secret value or SSM parameter while previewing, fails that diff with
  AccessDenied. Widen the role in ops first for a lookup; read a secret at
  deploy time instead, as `infra-cli.ts` does for the secret keys.
- CI must run `prisma generate` before the Docker build or the image fails at
  runtime with missing native engines.
- Infra detail and the `npm run infra <diff|deploy> <env>` wrapper:
  `packages/gp-api/deploy/AGENTS.md`.

## The release train (release.yml)

Prod is reached only by the release train, never by a direct push. `release.yml`
rides the `push: main` event and runs one **serialized** pipeline per commit:
deploy every service to dev, run E2E against dev, then promote the same commit to
prod. It is the whole post-merge deploy path — per-service workflows on `main`
run only their checks and image builds; the train owns the shared-env deploys,
the E2E, and the promotion.

A push that only changes `docs/**` or root-level `*.md` files starts no
release, because it deploys nothing. The next push that changes code releases
everything since the last release. Markdown under `packages/` is not skipped:
runbooks and prompts there are read at runtime.

Serialization is the point. The `release-train` concurrency group runs one train
at a time (`cancel-in-progress: false`) and GitHub keeps only the latest queued
run, so a burst of merges queues to a single waiting run and the train always
finishes a commit before jumping to the newest waiting one. Because every dev
deploy happens inside one run, `main` cannot move underneath a deploy or the E2E:
one fixed SHA flows dev -> E2E -> prod. That is what removes the deploy/E2E/promote
races the old per-push topology hit under load (a validated commit could be built
and green on dev yet never promoted because it was no longer the tip).

Find the phase that died before triaging a red run: a failed `Dev <service>`
job **skips** the E2E shards, so the run's red gate job is named `E2E` even when
nothing e2e-related ran. Cancelled runs are the train coalescing a merge burst,
not failures.

A run that fails only because GitHub lost a hosted runner ("The hosted runner
lost communication with the server"), because GitHub could not fetch a job's
`production` environment ("Unable to fetch the information for the environment",
a job with zero steps and no log, ENG-11600), or because a job hit its `timeout-minutes`
before running a step (a dead runner cut off by the timeout), is re-run
automatically by `release-retry.yml`, at most twice (ENG-11537). A timed-out
job, and its run, conclude `cancelled`, so the retry also looks at cancelled
runs; a manual or superseding cancel is never retried. It never retries a real
failure, never once a newer release run exists (that run ships the same
changes, and re-running the old one could promote an older SHA over it), and
never a Pulumi or Terraform job that lost its runner mid-run, because that can
leave a state lock and a half-applied stack. Those still need a person: check
the lock, then "Re-run failed jobs". The rules are in
`.github/scripts/release-retry.sh`. GitHub's job list can lag a run's own
conclusion, so the script reads it again with backoff and, when a red run still
lists no red job, fails instead of reporting "nothing to retry" (ENG-11879).
The one exception is a run GitHub superseded while it was still queued: it
concludes `cancelled` without starting a job, so nothing ran and there is
nothing to retry.

The stages:

1. **`await-checks`.** Waits for this commit's per-service check workflows
   (gp-api, gp-webapp, gp-admin, candidate-sites, gp-ai) to go green on dev. A
   red check stops the train
   for that SHA; a later merge forms the next train. When `main` has already
   moved past the SHA, the run first waits for the newer commit's runs of the
   red checks. If they all pass there, the run cancels itself instead of
   failing, because the newer commit fixed the problem and a merge burst
   should not raise a false alert. If any fails there too, the run fails.
   The cancel happens before any deploy starts, so it cannot strand a Pulumi
   lock.
2. **Dev stage.** Deploys every service to dev at the SHA (backends build +
   push the SHA-tagged image then Pulumi/Terraform apply; frontends deploy to
   Vercel and alias `dev.goodparty.org`).
3. **E2E stage.** Confirms `gp-api-dev` is serving the SHA (the serialized deploy
   just put it there and nothing else can move dev mid-run), then runs the
   Playwright suite sharded 4 ways against `dev.goodparty.org`. There is no
   `e2e-wait` poll here — the dev deploys are `needs`, so they are already done.
4. **Prod stage.** Deploys the **same** SHA to prod via the same composite
   actions with prod inputs (same images, prod env). Backends repoint prod at the
   image the dev stage already built; `packages/gp-ai` applies its prod Terraform
   roots pinned to the SHA-tagged images — nothing is rebuilt. gp-webapp,
   gp-admin, and candidate-sites promote only after the gp-api promotion job
   succeeds, including on break-glass runs. Keep existing routes compatible
   with the old frontends during the API-first rollout.
5. **`finalize`.** Records a GitHub **Deployment** (environment `production`) at
   the promoted SHA, once every prod deploy succeeded. That deployment history is
   the source of truth for "what is in prod" and is what the daily release summary
   (`post_release_summary.py`) reads. `.github/scripts/record-prod-deployment.sh`
   looks the record up by SHA and this run's id before writing one, so a re-run
   of the same run marks its existing record instead of creating a second
   deployment, while a later promotion of the same SHA (a rollback) still writes
   a fresh one: keying on the SHA alone would leave the commit prod rolled back
   from as the newest record, and the summary would report it as live. It
   verifies by reading the statuses back, and it looks the record up once more
   after the retries before judging it. It fails only on a positive finding (the
   read worked and the record is still missing or unmarked); a reply it cannot read
   is a lost diagnostic, so it warns and the run stays green. The latest read
   decides: a later readable answer overrides an earlier unreadable one, so one
   bad attempt cannot turn a proven absence into a warning.

A backend deploy job's exit code is not on its own a statement about what the
service is running (ENG-11609). `Deploy (Pulumi)` waits for ECS steady state
under a 10-minute timeout, and it writes the service's new spec _before_ it
waits, so a timed-out wait can leave the stack pointing at a task definition ECS
never scheduled a task for — the service is then still on the previous revision
while the only statement the run made was
`timeout while waiting for state to become 'tfSTABLE' (last state: 'tfPENDING',
timeout: 10m0s)`, which is word for word what a genuine crash-on-boot produces.
`Dev gp-api` and `Promote gp-api` therefore both end in a read of the deployed
state, `packages/gp-api/deploy/scripts/verify-deployed.sh`, on `always()` so a
timed-out deploy is still followed by it. It exits non-zero only on a positive
finding about the service (never scheduled a task, started and never healthy, or
no deployment referencing the revision at all) and warns without failing when
the ECS API or a task definition cannot be read, because a lost diagnostic is
not evidence about the commit. Its verdicts are scoped to the deployment under
test, so a healthy service is not reported as a stall: serving means the
promoted image tag with at least one task up rather than a snapshot of
`runningCount == desiredCount`, and "did any task run" comes from the tasks'
`startedBy` and the deployment's own `rolloutState`, not from the service's
`events` — those are service-wide, so a replacement on the previous deployment
carries the same "has started" wording. It is diagnosis, not recovery: a rollout
ECS never started needs a new task definition or a forced deployment, and the
train does neither on its own.

### gp-ai specifics

The Python AI services deploy by Terraform apply, not by repointing a service at
an image, so their dev and prod stages look slightly different from the
TypeScript ones:

- **Most roots apply in parallel.** `shared-infra` applies last so it can read
  the Lambda outputs the earlier roots just wrote. `autopilot-bot` still
  applies in parallel with `autopilot-agent-fargate`, whose state it reads.
- **Terraform deletes and replacements ship through reviewed PRs.** The PR
  plan flags destructive changes in dev only. The release train makes a fresh
  plan in each environment after merge and applies it, including deletes and
  replacements Terraform allows. Check both environments and deploy any changes
  that remove dependent references before deleting the resource or output they
  use. For example, [gp-api's deploy](../packages/gp-api/deploy/index.ts) references
  the `case-scout` and `serve-analyze-data` buckets by name. A Terraform plan will
  not flag those gp-api references. Terraform resource protections still apply.
- **A convergence pass follows.** Every root is re-planned after the applies and
  must come back clean. That is what catches a stale cross-root read — an apply
  that consumed a value another apply then changed.
- **Deploy verification is a hard gate.** A successful apply does _not_ prove the
  code is running: an apply that registers a task definition for an image that
  cannot boot still reports success. `ci-verify-deployed.sh` reads the newest
  `ACTIVE` revision of every RunTask family and fails the stage if any is not on
  the SHA.
- **Image build stays in `gp-ai.yml`.** Its `build` matrix produces the
  SHA-tagged images (a check the train waits on); the train's dev/prod stages
  only apply Terraform pinned to those tags. A `prod-gp-ai-images` guard verifies
  the full four-image set exists before the prod apply and refuses a partial set.
- **Every main commit builds every gp-ai image**, even unchanged services.
  Terraform pins `<service>-<sha>`, so a service without an image at that commit
  would point at a tag that was never pushed. Unchanged services are cache hits.

Details worth knowing:

- **Freeze switch.** `vars.PROMOTION_FROZEN=true` holds prod: the dev stage and
  E2E still run, only the prod stage is skipped. This is also how the train is
  cut over safely — merge with it frozen, watch one full dev + E2E cycle run
  serialized without touching prod, then flip the variable.
- **Manual trigger.** `workflow_dispatch` runs the train on demand; an optional
  `sha` input targets a specific commit.
- **Break glass (`force`).** `workflow_dispatch` with `force=true` skips the
  checks gate, the E2E, **and** the freeze switch, and promotes the target SHA
  straight to prod (loud warning in the run; write access required). Use it when
  the pipeline itself is broken or a hotfix can't wait. It only works if the SHA's
  images were already built — if the dev _build_ failed there is nothing to
  promote, so that case is fix-forward. First resort for a flaky pipeline is to
  re-run the failed check, not force.
- **Forward-only.** There is no manual rollback. A crash-on-boot image is reverted
  automatically by the ECS deployment circuit breaker; to move forward, land a fix
  on `main` and let the next train promote it. Do not rerun a pre-native gp-api
  release or target its SHA with the manual trigger, even in break glass.

## CI layout

Workflows live in `.github/workflows/`, one per package; every package's
workflow runs on every PR (no path filters, except the infra-diffs workflow).
Each package's primary job is named **"Validate (<package>)"**, e.g.
`Validate (gp-api)`. Shared steps are factored into `.github/actions/`
(setup-node-workspace, vercel-deploy, pulumi-deploy, detect-app-changes).

### Required checks

The `main` ruleset requires every check below to pass before a PR can merge:

- `Validate (gp-api)`, `Validate (gp-webapp)`, `Validate (gp-admin)`,
  `Validate (candidate-sites)`, `Validate (contracts)`, `Validate (styleguide)`,
  `Validate (gp-ai)`
- `Dependency Review`, `Check AGENTS.md Symlinks`
- `Analytics Intent`, `Analytics Approval`, `Analytics Governance Tests`,
  `Runbooks Tests`
- `E2E` and `pr-reviewer` (delegate's verdict)

Every required check needs a name no other job that runs on a PR uses, in title case. (`release.yml` also has an `E2E` job, but it runs only on pushes to `main`, so it never reports on a PR.) The ruleset matches a
check by job name alone, not by workflow. When several workflows each had a job
named `Validate`, one passing `Validate` satisfied the rule while gp-api's tests
were still running or had failed, and red PRs merged. A required job must also
run on every PR: a path-filtered workflow never reports, so a PR that does not
touch its paths could never merge. Add a new gate to the ruleset when you add a
workflow that runs on every PR.

Not required, on purpose: the Vercel preview `Deploy` jobs (`E2E` already fails
when the webapp preview fails, and Dependabot PRs cannot deploy), path-filtered
workflows (infra diffs, setup-smoke, `@dev-only` drift, `judge.yml`'s judge
unit tests), Cursor Bugbot, and the [advisory design system review](design-review.md).

### PRs with no app code

`gp-api.yml` and `gp-webapp.yml` skip their heavy work on a PR whose every
changed path is in `docs/`, `.claude/`, `packages/gp-admin/`,
`packages/prototypes/`, a root-level `*.md`, or `.mcp.json`. Checks, test
shards, both previews and the E2E shards are skipped, so the PR finishes in
about a minute instead of ~13. `Validate (gp-api)`, `Validate (gp-webapp)` and `E2E` still run
and pass. They fail if change detection itself did not succeed, because a
skipped required check counts as satisfied.

- The list lives in one place, `.github/actions/detect-app-changes/classify.sh`,
  and each workflow's `changes` job runs its fixture self-test before
  classifying. Anything not on the list is app code, including new top-level
  paths, nested `AGENTS.md` files, `.github/`, `scripts/` and root config. Change the list and its fixtures together.
- The diff is the PR's test-merge commit against its first parent, with
  renames split into delete + add, so moving a file out of app code still
  counts. If that diff cannot be produced, the PR gets the full run.
- This is PR-only. A push to `main` always runs everything, because the release
  train gates on those runs. Skipping per app (gp-api tests on a webapp-only PR)
  is deliberately not done: gp-api's tests read files in gp-webapp, runbooks
  and gp-ai.

### CI AWS roles

omni CI has two AWS roles, both owned by `thegoodparty/ops`:

- **Pull-request role**, `github-actions-preview-deploy` (ARN written in the
  workflow). Every `pull_request` job that needs AWS assumes it, and so does
  any job that runs pull request code, whatever ref starts it.
- **Deploy role**, `github-actions-pulumi-deploy` (`vars.AWS_ROLE_ARN`). Every
  other job that runs from `main`, including jobs in the `production`
  environment, assumes it. It carries `AdministratorAccess`, so it must never
  hold credentials while pull request code runs.

A new workflow assumes one of these. If it needs more access, widen that
role's policy in ops. Never propose or add a role per workflow. The judge jobs
(`.github/workflows/judge-guard.yml` and `judge-eval.yml`) assume no AWS role:
they run the grader and its web search on Anthropic's API with
`ANTHROPIC_API_KEY`. Records:
`docs/adr/2026-11-12-ci-assumes-shared-pull-request-or-deploy-role.md` and
`docs/adr/2026-11-12-ci-jobs-running-pr-code-assume-pull-request-role.md`.

The [advisory design system review](design-review.md) runs trusted `main`
code and uses the deploy role via GitHub OIDC. Its session policy grants only
Bedrock invocation through US Claude profiles, and only the inference step
receives the temporary AWS credentials.

### Credentials and the `production` environment

A job that runs only from `main` (push, schedule or dispatch) and holds a
credential that can change production declares the `production` GitHub
environment, with `deployment: false` so it stays out of the deployment history
`finalize` writes. Today that is the train's six Vercel deploy jobs (dev and
prod alike, since `VERCEL_TOKEN` can deploy every target),
`dependabot-merge.yml`, and `vercel-config.yml`, which applies Vercel settings
with `VERCEL_TOKEN`. A secret that only those jobs read can live in the environment
rather than at repo scope, where (once the environment is limited to `main`)
a pull request run cannot read it.

Two things to check before adding the environment to a job. It changes the
job's OIDC subject from `ref:refs/heads/main` to `environment:production`, so
every role or federation policy the job authenticates to must accept that
subject (the pull-request role's trust in `thegoodparty/ops`, and the
Databricks federation policy in `analytics-governance.yml`, are pinned to the
ref and do not). And a secret the
job reads must not also be read on a pull request, or moving it breaks that run.

PR preview deploys read only `VERCEL_PREVIEW_TOKEN`, with no fallback: it
cannot deploy production, and `VERCEL_TOKEN` lives only in the `production`
environment.

### Base images

Every Dockerfile `FROM`, and the buildx builder image, pulls from ECR Public
(`public.ecr.aws/docker/library/<image>:<tag>`), never Docker Hub. Anonymous
pulls from either are limited per IP, and shared GitHub runners kept failing
with `429 Too Many Requests`. Logged-in ECR Public pulls are limited per AWS
account, so every job that builds an image logs in to ECR Public first
(`aws-actions/amazon-ecr-login` with `registry-type: public`). Main runs log
in with `vars.AWS_ROLE_ARN`. On a pull request, a job whose only AWS call is
that login (gp-ai's image build, gp-api's test shards pulling the testcontainers
Postgres image, gp-api's checks starting the shadow database) assumes the
pull-request role instead, which can mint that login token. A job that needs
a Postgres starts it in a step, never a `services:` container: those are pulled
during job initialization, before any login can run. Local builds need no login.

A logged-in pull can still fail on the network, so the train retries the pulls
it controls. It pre-pulls the buildx builder image with retries; buildx falls
back to that local copy when its own one-shot pull fails. Pulumi and Terraform applies are never retried: they hold state
locks, and a retry on top of a half-applied run is not idempotent (see
[Concurrency](#concurrency-never-cancel-in-progress-true)).
`terraform init` is the exception: it holds no lock, it is retried up to 3 times
and only for a network failure fetching a provider, so a reset from
`releases.hashicorp.com` no longer holds prod back while a real config error still
fails on the first attempt (`packages/gp-ai/infrastructure/README.md` § CI: a
transient provider download is retried).

### Analytics guard

`Analytics Intent` runs the deterministic TypeScript guard from `main`. It reads the
PR's Git objects without checking out or running PR code. It requires a new
human-confirmed [intent file](analytics-intents/README.md) for each detected event change
and retains the existing OKR and dead-listing protections. Missing documentation and
evaluation errors are failures. The guard puts the result in its job summary and
comments on the PR when it has warnings or blocks. When the guard itself cannot run, the
comment says so and cc's `ANALYTICS_GUARD_ALERT`.

`Analytics Governance Tests` and `Runbooks Tests` run in the PR's own workflow
(`analytics-guard.yml`), because they test the PR's code. Both are required checks.
The scheduled Python monitoring workflow and its report builders are independent of
these checks.

### Analytics approval

The default-branch approval workflow evaluates PRs to `main` on open and update. An
unprivileged review signal requests reevaluation on approval or dismissal; the workflow
reads the actual reviews from GitHub and counts only designated reviewers on the current
commit. Ordinary changes pass without an extra review. `ANALYTICS_APPROVERS` lists the
approved GitHub logins. A PR opened by one of them, on a branch in this repository
that only they have pushed to, passes without a second approval, since GitHub never lets
an author approve their own PR; Delegate still reviews it. The check reads the branch's
push activity from its creation; a push by anyone else, a fork, or an incomplete history
brings the approval back.

The repository Actions policy permits `pull_request_target` for the two default-branch
workflows. This keeps PR edits from changing an evaluator or its workflow definition for
that PR. GitHub's required status rules still identify a check by its name and provider,
not its workflow file. Ordinary review must catch another workflow using the same name.

To enable Slack notices, set `ANALYTICS_APPROVAL_SLACK_CHANNEL` to the destination's Slack
channel ID and `ANALYTICS_APPROVAL_SLACK_USERS` to a JSON object mapping each designated
GitHub login to their Slack user ID. The workflow uses the existing `SLACK_APP_BOT_TOKEN`.
It reserves one notification per PR in a bot-authored PR comment before posting, then
records the Slack message ID there. Later commits and retries do not tag reviewers again.
If a send has an ambiguous result, the workflow retains the reservation rather than risk
a duplicate ping.

### Dependency caching

`setup-node-workspace` caches the root workspace install under a single
app-independent key (`workspace-node-modules-v3-...`). Do not scope that key per
app: `npm ci` at the root installs every workspace, so the tree is identical for
every caller, and the per-app copies we used to write were ~890MB each. GitHub
caps a repo at 10GB and evicts LRU, so nine duplicates plus per-PR scopes kept
the base-branch entries evicted and left most jobs doing a cold 2m install. The
same reasoning applies to the Prisma clients and package `dist/` output the
cache incidentally picks up: the steps that produce them run unconditionally, so
they are never load-bearing on a hit.

`~/.npm` is cached separately, and only saved by a job that actually ran
`npm ci`. Cache keys are immutable, so a job that saves an empty `~/.npm` poisons
that lockfile hash until the lockfile changes.

`~/.cache/prisma` is cached per Prisma version and generate script, because
`prisma generate` downloads the schemas' musl `binaryTargets` there whenever
the restored `node_modules` lacks them, and a dropped connection mid-download
crashes the CLI. It is saved only when a generate actually put a musl engine in
it, for the same immutable-key reason. Generate itself retries three times with
backoff for the cache-miss path.

## Dependency updates (Dependabot)

Policy for npm: **security updates only** — no version-bump PRs. Version
updates are disabled in `.github/dependabot.yml` (`open-pull-requests-limit:
0`); security PRs are driven by Dependabot alerts (enabled in repo settings) and
target `main` (`--base main`). Docker base images and GitHub Actions do get
version updates; the comments in `.github/dependabot.yml` say why and how.

Every third-party `uses:` is pinned to a full commit SHA with its tag as a
trailing comment (`actions/checkout@<sha> # v5`), so a moved tag cannot change
what CI runs. Pin a new one the same way: resolve the tag with
`gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`. Dependabot's weekly
`github-actions` PR moves the SHA and the comment together. Local `./` actions
are not pinned.

Dependabot PRs merge themselves, whatever the ecosystem: the
`dependabot-merge.yml` workflow sweeps every 30 minutes and squash-merges any
Dependabot PR that is approved (delegate reviews every PR), has all checks
green, and whose last commit is at least 24 hours old. A commit pushed by anyone other than Dependabot disqualifies the PR
from auto-merge. Merges authenticate as the `omni-automation` GitHub App
(`AUTOMATION_APP_ID` var + `AUTOMATION_APP_PRIVATE_KEY` secret) so the merge
push triggers the dev deploy workflows like any other merge. Auto-merge stops
at `main`; from there a security fix reaches prod through automated promotion
like any other commit.
