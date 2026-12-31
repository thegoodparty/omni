# Secrets

**You do not need AWS access to add, rotate, or wire up a secret.** Every secret
change is a code change in a PR. If you are about to ask a human for AWS
credentials, console access, or an IAM grant, stop and read this file — the answer
is in here, and the answer is never "get access".

## Never ask for AWS access

Agents must not ask for AWS credentials, an IAM user, a console login, or a
role grant, and must not ask a human to paste a secret value into chat, a PR, or a
ticket. No task in this repo requires holding a prod secret. Standing access to
prod secrets is the one thing we deliberately don't hand out — malware, a confused
agent, and a fat-fingered `update-secret` all do the same damage, and the point of
the setup below is that none of them can.

What to do instead: open the PR that does the declaring and the wiring (that is
95% of every secret change), then hand off the one step that needs an admin. The
[handoff](#the-one-step-that-needs-an-admin) is a single Slack message with a
fixed shape.

## Where secrets live

Each row is **one** AWS Secrets Manager secret holding a flat JSON object of
string keys. There is no per-key secret and no SSM parameter for app secrets.

| Secret                               | Consumed by                              | Environments         |
| ------------------------------------ | ---------------------------------------- | -------------------- |
| `GP_API_PROD` / `GP_API_DEV`         | gp-api ECS tasks                         | prod / dev + preview |
| `AI_SECRETS_PROD` / `AI_SECRETS_DEV` | gp-ai Terraform roots (Fargate + Lambda) | prod / dev           |
| `LOCAL_DEV_ENV`                      | laptops, via `POST /v1/dev-env/bundle`   | dev only             |

Preview stacks share the `*_DEV` secrets. gp-api omits the Grafana token,
Case Scout webhook credentials, and the Scale to Win secret from previews.
Previews use the dev Fireworks key for agent evals. Deployed gp-api calls
Claude on Bedrock using the ECS task role, so its secret allowlist does not
inject the direct Anthropic key. Local and separate eval callers still manage
their own keys.

A key in `GP_API_DEV` or `GP_API_PROD` is a credential. Everything else (hosts,
URLs, bucket names, vendor ids, Slack channel ids, publishable keys, flags) is
a task definition env var in `packages/gp-api/deploy/index.ts`
(`docs/adr/2026-12-18-gp-api-secrets-hold-credentials-only.md`).

### `LOCAL_DEV_ENV`

The one blob that leaves the account by design. `npm run setup`'s GitHub
device-flow default (`docs/development.md`) calls the dev-only vending
endpoint, `POST /v1/dev-env/bundle` (`packages/gp-api/src/devEnv/AGENTS.md`),
which hands a verified `thegoodparty` GitHub org member the values for a
fresh laptop checkout — dev-grade only, never a prod credential, with one
read-only exception. It is keyed by package
(`{ "gp-api": { … }, "gp-webapp": { … }, "mcp": { … } }`). `mcp` holds the
Grafana MCP's Viewer token (`docs/mcp.md`), the one vended value that reads
prod data: Grafana's logs cover every environment. It is read-only, and the
vending audit line names who fetched it.

It is vendable **by construction**, not by a filter that could get it wrong:
the endpoint reads only this one secret, and `DECLARED_ENV_VARS` rejects any
key the blob holds that isn't declared in that package's env contract
(`ENV_VAR_CONTRACT` in `env.schema.ts`) — there is no code path that can leak
a key nobody meant to vend. Adding a vendable key is a reviewed edit to both
the secret and the receiving package's env contract, like any other secret
change.

**A key that lives in both `GP_API_DEV` and `LOCAL_DEV_ENV` rotates in both
places** — accepted tech debt, deliberately traded for that guarantee.

### The delegate swarm

The swarm that drives Scale to Win for agent-handled panel waves keeps its
secrets outside AWS, as global config in the swarm dashboard
(Settings > Secrets), and holds no gp-api credential.

| Key                                             | Used by                              |
| ----------------------------------------------- | ------------------------------------ |
| `S2W_USERNAME`, `S2W_PASSWORD`, `S2W_TOTP_SEED` | the Scale to Win login and 2FA       |
| `SLACK_BOT_TOKEN`                               | the hand-off scripts read #tevyn-api |

A person enters or rotates these in the dashboard. The Scale to Win login, TOTP
seed and backup codes are also kept in the team vault, which is where to recover
them. The swarm's S3 write to `agent-replies/` uses its EC2 instance role
(granted in the ops repo), not a stored key.

## How a secret reaches running code

The ECS task definition carries a `secrets` block whose `valueFrom` is
`<secret-arn>:<KEY>::`. ECS resolves it at task start and injects it as an
environment variable, so the value lives only in the running container: not in an
image, not in a `.env`, not in Pulumi or Terraform state.

The two stacks differ in how a key gets into that block, which decides whether
adding one needs a code change:

- **gp-api needs a one-line change.** The Pulumi program never reads the
  secret's value. It wires the keys listed per environment in
  `packages/gp-api/deploy/gp-api-secret-keys.ts`, so a pull request's
  `pulumi preview` needs no `GetSecretValue`. Every dev and prod deploy checks
  the live secret against that list (`infra-cli.ts`) and stops on a declared
  key the secret lacks. The ECS agent reads
  those values through the execution role, which may read only the secrets the
  task definition names (`executionRoleSecretArns` in
  `packages/gp-api/deploy/components/service.ts`, derived from the
  `valueFrom` entries). A key in `GP_API_<ENV>` is covered already; a
  container secret drawn from any other secret gets its grant by being added
  to `containerSecrets` in `deploy/index.ts`, and an SSM parameter as a
  source fails the deploy.
- **gp-ai needs a Terraform edit.** Each key is listed explicitly in the module's
  `secrets` array, so a new one means a new `valueFrom` entry plus an
  `AI_SECRETS_<ENV>` resource in the task role's IAM policy.

`SECRETS_MANAGER_KEYS` lists the same container variable names and drives log redaction
(`packages/nest-common/src/observability/log-redaction.ts`), so a key added to the
blob is automatically scrubbed from logs. That only covers the Node services —
gp-ai does its own redaction.

**Never read a secret value in IaC.** A `data "aws_secretsmanager_secret_version"`
writes the whole blob to state in **plaintext** and makes every plan need
`GetSecretValue`, and a managed `aws_secretsmanager_secret_version` is refreshed
on every plan the same way. Never add one, a `TF_VAR_*`, or a Pulumi config value
that carries a secret value — use `valueFrom` and let the runtime resolve it.

The one exception is `SERVE_API_KEY` in gp-ai's `shared-infra` roots. Its ALB
listener rules match the `x-api-key` header against a literal, so the value sits
in the rule and in state whatever supplies it. It arrives as
`TF_VAR_serve_api_key` from `ci-apply-root.sh` (Secrets Manager) and
`ci-plan-root.sh` (the root's own state), which keeps the rest of
`AI_SECRETS_<ENV>` out of state and lets a plan run with no secret access.

## Adding or rotating a secret

Do everything except the value write, in one PR.

1. **Check whether it needs to be a secret at all.** A hostname, a bucket name, an
   ARN, a feature flag, or anything already public is an environment variable, not
   a secret. Put it in `environmentVariables` (gp-api) or a
   Terraform variable and skip the rest of this.
2. **Name it** in `SCREAMING_SNAKE_CASE`, matching whatever the vendor calls it
   (`SERVE_API_KEY`, not `SERVE_KEY`). The same name is used in every
   environment; the environment is the secret, not the key.
3. **Wire it in code.**
   - gp-api: add the key to `packages/gp-api/deploy/gp-api-secret-keys.ts`
     (the shared list, or `dev` or `prod` only), read it via
     `process.env.YOUR_KEY`, and add it to whatever env validation the service
     does at boot.
   - gp-ai: add the `valueFrom` entry to the module's `secrets` array and extend
     the task role's `secretsmanager:GetSecretValue` statement. Both live in
     `packages/gp-ai/infrastructure/modules/<service>/main.tf`.
4. **Declare the key where a human can see it.** If the secret is
   Terraform-managed, add the key to the description list on the container so an
   operator populating it knows every key it needs; otherwise say it in the PR
   body.
5. **Handle the missing-value case gracefully.** gp-api is the exception: its
   deploy stops on a declared key the secret lacks, so the value has to be
   written before the PR merges. Elsewhere, your PR merges and deploys before
   the value exists, so the code must not crash-loop on a missing key — the ECS
   circuit breaker will roll the service back and the deploy looks like an
   unrelated failure. Fail the specific feature, not boot, unless the secret is
   genuinely required for the service to serve traffic.
6. **Then do the handoff, below.**

Rotating is the same minus the code: the key already exists, so it is only the
handoff step. Removing is the code change plus a handoff to delete the key.

### gp-api Postgres rotation

`DB_PASSWORD` goes with the primary host, user, and database in the task
definition. `ELECTION_DATABASE_URL` supplies those details and the credential
for the separate election database. A healthy task can still be using a session
opened before rotation; health checks and the deploy's secret-key presence
check do not prove that new connections can authenticate.

1. Rehearse the cutover and recovery with synthetic credentials and disposable
   Postgres. Have the database and release owners review the intended endpoints,
   database names, roles, migration and runtime grants, and other clients that
   share the login. Prefer an overlapping candidate login when approved and
   supported. Today the primary `DB_USER` comes from the cluster's master
   username; staging a separate login needs a task configuration change.
   An in-place password change cannot keep both passwords valid; plan for
   the gap before touching a shared environment.
2. With the owners' approval, use ECS to start one **standalone** task from the
   exact candidate task definition revision and image, with the service's
   roles, subnets, and security groups. Override only the gp-api container's
   command to `["check-db-credentials"]`. Do not put credentials in command or
   environment overrides. The task uses the existing ECS secret injection.
   The release train does not yet stage a candidate revision separately from
   the service update. Before using this as a gate, release owners need to
   approve how the train stages the candidate and deploys the tested revision.
3. Require exit `0` from that container and a `passed` line for both `primary`
   and `election`. The check uses a new, unpooled Postgres connection per
   database, verifies the connected database and authenticated login, and
   exits without running migrations, starting workers, or taking traffic. It
   does not verify object grants or catch a valid election URL aimed at the
   wrong environment; confirm the intended destination as part of review.
   The probe allows 15 seconds per database. Missing results, timeouts, and
   nonzero exits all block cutover.
4. Repeat after any change to the candidate definition, DB login, or secret
   version. ECS injects the current version at each launch unless the task
   definition pins a version. Record the tested task revision, image digest, and
   secret version metadata without values. Owners must either hold the DB login
   and secret version fixed from probe start through rollout or approve a design
   that pins the tested secret version and keeps its DB login valid.
5. Roll out through the [release train](deployment.md#the-release-train-releaseyml).
   Verify the intended revision is serving, replacements are healthy, and
   primary and election-backed requests work. Keep an overlapping login
   valid until prior tasks have drained and other consumers have switched.

If the probe fails, keep the service on its serving revision and have the
owners correct the candidate pairing before rechecking. If an in-place change
has already broken fresh connections, the DB and secret owners must restore a
matching login and secret version with an uncompromised credential. Changing
the secret alone does not change the database password or refresh a running
container. If an ECS update already landed, inspect which revision is actually
serving and recover through the current release train with a verified credential
pairing. gp-api has automatic ECS rollback disabled.

### The one step that needs an admin

Writing the value. Post this in `#devs-only`, one message:

> Secret value write needed for <PR link>.
> Secret: `GP_API_PROD`
> Key: `VENDOR_API_KEY`
> Where the value comes from: <vendor dashboard / who issued it>
> Needs to land: before/after the PR merges

Send the value itself through 1Password, not Slack. Tomer, Dan, Swain or Jeff
writes it.

Nobody holds standing AWS admin, including them. Whoever does the write first
gets temporary admin: run `/breakglass` in Slack, give the PR link as the reason,
and wait for a different approver to approve it in `#sensitive-access-requests`.
Then sign in again and pick `AdministratorAccess` (the `gp-admin` profile from
`packages/gp-api/scripts/aws-setup.sh`). Access ends on its own after 1 to 4
hours. How it works: `docs/sheriff.md` in the `ops` repo.

That handoff is a stopgap. The write-only path that removes it — an engineer
encrypts a value against a public key committed to this repo, CI decrypts and
writes it, nobody gains read access — is planned in
`docs/secrets-iac-plan.md`. When it lands, this section gets replaced by it.

## You cannot read a prod value, and you don't need to

Every real reason for wanting one has a better answer:

| You want the value because                    | Do this instead                                                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A prod call is 401/403ing                     | Read the failure in Loki via the Grafana MCP. The response body says whether the key is missing, malformed, expired, or scoped wrong — enough to act on. See `docs/observability.md`. |
| You need to confirm a key is set              | `aws secretsmanager describe-secret` and the `SECRETS_MANAGER_KEYS` env var both list key **names** without values; an admin (via `/breakglass`) can confirm presence in a sentence.  |
| You're testing an integration locally         | Use your own sandbox credential from the vendor, in your gitignored `.env`. Never a prod one.                                                                                         |
| You're reproducing a prod-only bug            | Reproduce against dev with a dev credential. If it only reproduces with the prod key, the bug is in the key's configuration at the vendor, not in the code.                           |
| A vendor call needs to run once, against prod | Ask an admin to run it, or add it as a one-shot script the deployed service runs with its task role.                                                                                  |

## Local development

Local secrets live in a gitignored `.env` per package (`.env.example` lists the
keys). Fill it with dev or personal sandbox credentials. Never put a prod value in
a `.env`, a test fixture, a snapshot, a commit message, or a PR comment — a prod
value that touches a developer laptop is a rotation, not a shortcut.

## Rules

- **Never commit a plaintext secret.** If you do, it is burned: rotate it, don't
  just amend the commit. Git history and every CI log that saw it keep the value.
- **Never print a secret.** No `console.log`, no debug print, no dumping
  `process.env` in a test.
- **Never pass a secret through Terraform or Pulumi.** No data sources, no
  `TF_VAR_*`, no `pulumi config set`. It lands in state, which is a wider-read
  surface than the secret itself.
- **One key, every environment.** Same name in dev and prod, different values.
- **A secret that leaves the account is rotated, not reused.**
