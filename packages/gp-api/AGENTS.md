# AGENTS.md

Guidance for Claude Code and other AI agents working in `gp-api`. Keep this file short — push detail into `docs/`.

## Project

NestJS/Fastify backend on Postgres via Prisma. Provides APIs for campaign management, voter outreach, AI-powered campaign planning, candidate websites, and payment processing.

## Commands (most-used first)

```bash
npm run start:dev              # Dev server (:3000) — auto-builds contracts, checks pending migrations
npm run verify                 # lint + tsc --noEmit + vitest run
npm test                       # vitest only
npx vitest run src/path/to/file.test.ts                # single file
npx vitest run --testNamePattern "name"                # by test name

npm run migrate:dev            # create/apply a migration
npm run migrate:reset          # reset DB + migrate + seed (LOCAL ONLY)
npm run generate               # regenerate Prisma client + route types

npm run lint                   # Oxlint + ESLint + prettier --check
npm run lint:fix               # auto-fix
npm run build                  # production build (builds contracts first)

npm run infra diff <env>       # preview infra changes (dev|prod|preview)
npm run infra deploy <env>     # deploy via Pulumi
```

`--legacy-peer-deps` is set in `.npmrc`; plain `npm install` and `npm ci` work.

## Verify

Before opening a PR, run the full gate locally. From the repo root:

```bash
npm run verify -w packages/gp-api    # lint + tsc --noEmit + vitest run
```

**If you added or renamed a controller, run `npm run generate` first.**
`src/generated/route-types.ts` is gitignored and built by
`scripts/generate-route-types.ts`, and the route alerting tests read
`CONTROLLER_NAMES` from it. CI always generates fresh, so a stale local copy
makes those tests pass here and fail there.

In CI (`.github/workflows/gp-api.yml`) the same work is split for speed: a
`Checks` job runs lint, typecheck, and `prisma migrate diff ... --exit-code`
against a shadow DB; a `Test` job fans the vitest suite across 4 shards
(`--shard=N/4`, no coverage), one runner each, because each runner's 4 cores
are saturated by its own workers plus Postgres; and an empty `Validate (gp-api)` gate
`needs` both so the branch-protection-required `Validate (gp-api)` check is green only
when all of them pass. A PR that touches no app code skips them and passes
`Validate (gp-api)` on change detection alone (root `docs/deployment.md` § PRs with no
app code).
The local `npm run verify` is unchanged — it runs the whole suite in one pass.

`start:dev` sets a 6 GB Node heap itself: its watch-mode type check peaks
right at Node's default ~4 GB and dies with a heap-out-of-memory crash
(exit 134) without it.

Lint is two tools. Oxlint (`.oxlintrc.json`) runs every rule it implements,
type-aware ones included through tsgolint, so it owns `no-explicit-any`, the
`no-unsafe-*` family, `no-unused-vars` and the typescript-eslint recommended
set. ESLint (`eslint.config.js`) runs without type information and keeps only
what Oxlint lacks: `naming-convention`, the four sonarjs rules, and unused
`_`-prefixed imports. Oxlint honors `eslint-disable` comments, the
`@typescript-eslint/` prefix included, so suppress either tool's rules the same
way. A new rule goes in `.oxlintrc.json` when Oxlint implements it;
`eslint-plugin-oxlint` turns off any ESLint rule that file enables. tsgolint
only discovers files named `tsconfig.json`, which is why the scripts project
lives at `scripts/tsconfig.json`.

The unit-test DB is provisioned by cloning a schema template, not by replaying
every migration per suite. `vitest.config.ts` runs `src/test-global-setup.ts`
once, which builds the full schema into a template database; each
`useTestService` suite then does `CREATE DATABASE ... TEMPLATE` (a near-instant
Postgres copy) instead of re-running all 258 migrations. `src/test-postgres.ts`
owns the container config that both paths share — keep it identical in both or
testcontainers' reuse hash stops matching and suites get a fresh, template-less
container.

Most of a test file's cost is importing the app graph (~1,200 modules for
anything that boots `AppModule`), so `vitest.config.ts` runs two projects. The
`shared-modules` project runs with `isolate: false`, so each worker imports the
graph once and reuses it across files. Any file that calls `vi.mock`,
`vi.doMock`, `vi.unmock` or `vi.resetModules` is detected by a scan of the test
files at config load and goes to `fresh-modules`, which keeps `isolate: true`,
because a module mock in a shared graph either misses a copy an earlier file
cached or leaks into the next file. A `fresh-modules` file costs ~5s of
imports, so prefer `vi.spyOn` on an `app.get()` instance or a module namespace.
To vary `IS_NON_PROD_DEPLOY`, `VENDOR_MODE`, `VENDOR_CRONS_ENABLED`, `APP_ROOT`
or `WEBAPP_ROOT`, don't `vi.mock` `appEnvironment.util`:
`src/test-app-env-mock.ts` already mocks it for every `shared-modules` file
with getters, so set
`appEnvOverrides` in a test, or call `useAppEnvOverrides({...})` at the top of
the file for a file-wide default (`src/shared/test-utils/appEnvOverrides.ts`).
Overrides reset after every test and file. They only reach code that reads the
constant when it runs, not a value captured at import (`vercel.service.ts` and
`peerlyBaseConfig.ts` resolve `vendorBaseUrl` at import), which still needs a
`vi.mock`. Between files vitest restores mocks, and
`src/test-file-cleanup.ts` also restores real timers, undoes
`vi.stubEnv`/`vi.stubGlobal`, and resets `process.env` to the worker's
starting env. A file that left fake timers on used to hang the next file's
`app.close()` until its hook timed out. Anything else a test leaves behind (a
mutated singleton) still reaches the next file in its worker, so clean it up in
`afterEach`/`afterAll`.

Vitest's `fsModuleCache` keeps each module's swc output in
`.vitest-fs-module-cache/` (gitignored) and reuses it on later runs, which
roughly halves a single-file run once warm. The first run after a lockfile,
Node or `vitest.config.ts` change is cold. Vitest's own key misses tsconfig and
`.swcrc` edits and an unchanged import that now resolves to another file, so
the `fs-module-cache-key` plugin in `vitest.config.ts` adds both; keep it.
CI restores the cache per shard in `gp-api.yml`. If a run ever executes code
that is no longer in the source, run `npx vitest --clearCache` and say so in
the PR.

One container serves every checkout on the machine, and three things are what
make that safe. The template is named for a digest of the migrations it holds
(`gp_api_tmpl_<hash>`), so every checkout on the same migrations shares one warm
copy while a checkout on any other set gets its own. It is built under a scratch
name and published with a rename, because `CREATE DATABASE` makes a database
visible before the migrations finish replaying into it — a run killed mid-replay
would otherwise leave a half-built template that every later run would clone.
And a published template has `ALLOW_CONNECTIONS false`, the way `template0`
does, because Postgres refuses to copy a database while any session is connected
to it. `globalSetup` also sweeps abandoned scratch databases, superseded
templates, and clones left behind by killed runs.

Set `OMNI_TEST_POSTGRES_URL` to run these suites against a Postgres the
harness did not start — that is how a sandbox with no Docker socket (an ECS
Fargate task with a Postgres sidecar) runs them at all, since testcontainers
cannot start anything there. It must be a loopback host and its maintenance
database must be named `postgres`, because every per-database URL is derived
by swapping that suffix; anything else throws rather than quietly falling back
to a container. Start that server with the same flags `test-postgres.ts` sets
(`fsync`/`synchronous_commit`/`full_page_writes` off, a raised
`max_connections`) — the harness cannot set them on a server it did not start,
and the sweep's `pg_stat_file()` needs superuser, so it has to be a server we
own rather than a managed cluster. Unset, nothing changes.

In gp-pi, that server is a sidecar started from the host with
`scripts/gp-pi-testdb.sh`; set `OMNI_TEST_POSTGRES_URL` to
`postgresql://test_user:test_password@127.0.0.1:55432/postgres`. See
`docs/testing.md` § In gp-pi.

Two things about that container and the per-test reset are load-bearing, not
incidental. It runs with `fsync`/`synchronous_commit`/`full_page_writes` off,
because every test commits many small writes and the container is thrown away,
so durability only costs time. And the reset is a `DELETE` from the test tables
in one `DO` block under `session_replication_role = replica`, not a `TRUNCATE`:
TRUNCATE swaps in a new relation file per table, which invalidates every pooled
connection's cached view of it and cost ~55ms a test, against ~5ms for deleting
a handful of rows. Replica mode skips foreign key checks, so table order does
not matter. Each suite then drops its own clone in `afterAll` so a reused
container doesn't accumulate one database per suite forever. The test tables
are empty and user `123` exists after each reset. The retained reporting table
`experiment_run` is untouched.

If you touched `prisma/`, make sure there are no undeclared schema changes (the
migration-diff step in `Checks` will fail otherwise — see `npm run migrate:dev`).

## Pointer table — when in doubt

| Doing                                        | Read                                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Writing or editing code**                  | **`.cursor/rules/*.mdc` — read first, every time**                                        |
| Adding an endpoint                           | `docs/architecture.md` § Module shape                                                     |
| Adding or changing analytics instrumentation | `.claude/skills/instrument-analytics-event/SKILL.md` (repo root)                          |
| Touching contracts                           | `docs/contracts.md`                                                                       |
| Writing or fixing a test                     | `docs/writing-tests.md`                                                                   |
| Adding/debugging an alert                    | `docs/observability.md`                                                                   |
| Adding a background job                      | `src/jobs/AGENTS.md` (pg-boss)                                                            |
| Reproducing a reported bug                   | `docs/debugging.md`                                                                       |
| First-time setup                             | root `docs/development.md` (the one path); `docs/getting-started.md` for gp-api specifics |

## Cursor rules (`alwaysApply: true`) — read before writing code

Every file in `.cursor/rules/` carries `alwaysApply: true`. They override the rest of this file when they conflict. Read them before writing code, not after the review comes back.

| File                                          | Enforces                                                                                                                                     |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `.cursor/rules/rules.mdc`                     | Rules 0–28: type safety, PrismaBase pattern, exception types, services/ layout, strict scope, library enums, date-fns, JSON columns, …       |
| `.cursor/rules/prettier-conformance.mdc`      | **80-char max line width**. Write Prettier-conformant on first write — no post-hoc formatting.                                               |
| `.cursor/rules/no-underscore-unused-vars.mdc` | Delete unused variables. Do **not** rename to `_foo`. Underscore is only OK for required-by-signature callback params and ignored iterators. |
| `.cursor/rules/no-clickup-mutations.mdc`      | Read-only ClickUp by default. Ask before any mutating MCP call.                                                                              |
| `.cursor/rules/no-unprompted-questions.mdc`   | Don't ask "how would you like to proceed?" — only ask when genuinely blocked or ambiguous.                                                   |
| `.cursor/rules/plans-must-show-diffs.mdc`     | Plans that change code must present every edit as a unified `diff` block.                                                                    |

## Code style

- **No semicolons**, single quotes, trailing commas (`.prettierrc`)
- **Max 80-char lines.** Break long arg lists onto separate lines (prettier-conformance.mdc)
- **Default to writing no comments.** Only add one when the WHY is non-obvious: a hidden constraint, a subtle invariant, a workaround for a specific bug, behavior that would surprise a reader (rules.mdc Rule 4). Don't explain WHAT the code does — rename identifiers or extract functions instead.
- `@typescript-eslint/no-explicit-any` is an **error** — never use `any`. **Also never use `unknown`** in new code (rules.mdc Rule 0) — use proper types, generics, unions, or type guards.
- `unused-imports/no-unused-imports` is an **error**
- Delete unused variables; **don't `_`-prefix them** (no-underscore-unused-vars.mdc)
- Path alias: `@/*` → `src/*`
- Arrow functions over `function` declarations
- Bias to WET over premature DRY
- **Prefer ternaries** for single-value assignment/return (rules.mdc Rule 12)
- **No redundant variables for direct returns.** `return someAsync()`, not `const x = await someAsync(); return x` (rules.mdc Rule 13)
- **Strict scope.** Only the lines necessary for the request. No refactors, no surrounding cleanup, no "while I'm here" tweaks (rules.mdc Rule 5)

## Library constants over magic strings (rules.mdc Rule 26)

Before writing any string or numeric literal as an argument, check the owning library for an enum/constant. Examples:

- Prisma: `Prisma.QueryMode.insensitive`, `Prisma.SortOrder.desc` — not `'insensitive'` / `'desc'`
- NestJS: `HttpStatus.OK`, `HttpStatus.NO_CONTENT` — not `200` / `204`
- MIME types: `http-constants-ts` `MediaType.APPLICATION_JSON` (rules.mdc Rule 8)
- Project enums: `DomainStatus.registered`, `WebsiteStatus.published`, `QueueType.X`, etc.

## Date handling — date-fns (rules.mdc Rule 28)

Use `date-fns` for parse / format / arithmetic / compare / diff / start-or-end-of-period. Never use raw `Date` getters/setters or millisecond math. `new Date()` is only acceptable when fetching "now" to immediately pass into a `date-fns` function (or as a literal value into Prisma).

## Module pointers

Per-area `AGENTS.md` files cover purpose, key files, patterns, and gotchas for the dirs you'll touch most:

| Working in                                               | Read                                                 |
| -------------------------------------------------------- | ---------------------------------------------------- |
| Campaigns / plans / tasks                                | `src/campaigns/AGENTS.md`                            |
| Organizations, roles/guards, team accounts               | `src/organizations/AGENTS.md`                        |
| Elected offices, dormant win offices, the pledge         | `src/electedOffice/AGENTS.md`                        |
| The CRM (contacts, saved filters, write-back, assistant) | `src/contacts/AGENTS.md` (system-level doc)          |
| Contact interactions (per-channel models)                | `src/contactInteraction/contactInteraction.types.ts` |
| Door knocking (turfs, routes, the served walk)           | `docs/door-knocking.md`                              |
| Campaign plan PDF sharing                                | `src/campaignPlanShares/AGENTS.md`                   |
| Voter file / L2 lookups                                  | `src/voters/AGENTS.md`                               |
| Resident comments on the Serve welcome's map             | `src/residentVoices/AGENTS.md`                       |
| Recommended lists (the audience picker's cards)          | `docs/features/recommended-lists.md`                 |
| Candidate ideology classifier (feeds those cards)        | `docs/features/recommended-lists.md`                 |
| Stripe payments / pro upgrades                           | `src/payments/AGENTS.md`                             |
| Voter outreach (Peerly texting, social, AI compose)      | `src/outreach/AGENTS.md`                             |
| Campaign websites / domains                              | `src/websites/AGENTS.md`                             |
| Opposition research (Know Your Opponent)                 | `src/raceOpponent/AGENTS.md`                         |
| Ordinances / drafting / quality loop                     | `src/ordinances/AGENTS.md`                           |
| Priorities, their results, AI-coded answers              | `src/priorities/AGENTS.md`                           |
| What the chat assistants know about the product          | `src/chats/general/product-knowledge/AGENTS.md`      |
| SQS producer/consumer / async                            | `src/queue/AGENTS.md`                                |
| Auth, JWT, Clerk M2M, roles                              | `src/authentication/AGENTS.md`                       |
| Agent runtime, authoring, and dev/preview run routes | [Background agents](src/agents/AGENTS.md) |
| Chat, evals, product modules, and agent operations | [CAP reading order](../../docs/cap.md) |
| Speech: dictation, text to speech, recordings            | `src/speech/AGENTS.md`                               |
| Schema / migrations                                      | `prisma/AGENTS.md`                                   |
| `@goodparty_org/contracts`                               | `contracts/AGENTS.md` + `docs/contracts.md`          |
| Pulumi / Docker / Grafana                                | `deploy/AGENTS.md`                                   |
| Databricks reading gp-api Postgres (federation)          | `deploy/databricks/federation/README.md`             |
| One-off / build scripts                                  | `scripts/AGENTS.md`                                  |
| Seed data / factories / scenarios                        | `seed/AGENTS.md`                                     |
| QA test-user fixtures (dev/preview only)                 | `src/testFixtures/AGENTS.md`                         |
| Decision models (typed yes/no, choice, score judgments)  | `src/decisionModels/AGENTS.md`                       |
| The nightly case scout (judge cases from real chats)     | `src/caseScout/AGENTS.md`                            |
| Local `.env` vending (dev only, GitHub-gated)            | `src/devEnv/AGENTS.md`                               |

`VoterOutreachActivity` is deprecated: new per-person interaction write paths
target the `ContactInteraction*` models via `ContactInteractionModule` (see
`src/contactInteraction/contactInteraction.types.ts` for the add-a-channel
convention). Segment-derived send-attribution writes were retired in feature 5
of the CRM epic (ENG-10731) and the last remaining write path has since been
deleted, so the model is read-only. Reads (the person activity feed's
legacy-row branch) keep working until the sunset ends and the table/model are
dropped.

## Module shape (enforced by `.cursor/rules/rules.mdc` Rule 7)

```
src/<feature>/
├── <feature>.module.ts
├── <feature>.controller.ts        # HTTP only, no business logic
├── services/
│   └── <feature>.service.ts       # extends createPrismaBase(MODELS.X)
└── schemas/
    └── <action><Entity>.schema.ts # Zod
```

`src/users/` is a clean reference to copy.

## PrismaBase pattern

Services backed by a Prisma model **must** extend `createPrismaBase(MODELS.ModelName)`:

```ts
@Injectable()
export class CampaignsService extends createPrismaBase(MODELS.Campaign) {
  constructor() {
    super()
  }
}
```

Provides `this.model`, `this.client`, `this.logger`, bound passthroughs (`findMany`, `findFirst`, `count`, etc.), and `optimisticLockingUpdate`.

## Auth

Two global guards run in order:

1. `NonProdDeployGuard` (`app.module.ts`) — 404s `@NonProdDeployOnly()` test-fixture routes on prod, before any auth
2. `SessionGuard` — accepts user JWTs from cookies, and verifies Clerk M2M (`mt_*`) tokens

Decorators: `@PublicAccess()`, `@ReqUser()`. Route-level guards: `M2MOnly`, `ServiceReadGuard`.
There are no user roles. Staff access is a machine token (gp-admin over Vercel OIDC) or nothing;
per-person permissions inside a campaign come from `OrganizationRole`.

## Zod validation

Use `@ResponseSchema(zodSchema)` on controller methods + the global `ZodResponseInterceptor` to validate outgoing responses at runtime. Never use `.passthrough()` on input schemas.

## Queue (SQS FIFO)

An inbox for messages other systems send, one queue, switch on `QueueType` enum. The consumer (`src/queue/consumer/`) forwards each message to the pg-boss job of the same name; gp-api sends nothing to it. Background work, scheduled work included, runs on pg-boss (`src/jobs/AGENTS.md`). The `QueueConsumerModule` is excluded when `NODE_ENV === 'test'`.

## Testing

- Framework: **Vitest** with SWC (required for NestJS decorator metadata)
- Test file pattern: `*.test.ts` only (NOT `.spec.ts`)
- Loads `.env.test`; `clearMocks: true`
- Every test is a unit test. There is no separate integration or e2e tier.

Test through the API wherever you can. Code behind an HTTP route gets a route test: `useTestService()` boots the real app against a Postgres container, and the test calls the route with `service.client`. Never test a controller by building it with mocks. Calling a service method on the booted app is fine for detailed behavior inside a service. Direct instantiation and `Test.createTestingModule` are for pure logic and code no route reaches.

Full guide and worked examples: `docs/writing-tests.md`.

## Exception handling (rules.mdc Rule 3)

- `BadRequestException` (400) — invalid input, validation failures, business-rule violations caused by user input
- `BadGatewayException` (502) — third-party / external service failures (Vercel, AWS, Stripe, etc.)
- `InternalServerErrorException` (500) — a request _we_ built wrong while the vendor is working fine (an AWS `$fault: 'client'` such as `PermanentRedirect`). 502 tells the caller to retry, so keep it for failures a retry could fix, and never re-wrap an already-classified vendor exception as 502 on the way out
- `ConflictException` (409) — duplicates, resource-state conflicts
- `NotFoundException` (404) — missing resources
- DB ops rely on Prisma + global `PrismaExceptionFilter` — **do not** wrap them in try/catch
- **Wrap only external service calls in try/catch.** Keep DB operations outside the catch block so they aren't swallowed.
- **Default to letting errors propagate** to the boundary that reports them. Only an error that reaches a boundary pages anyone; a log line on its own reaches nobody. In prod, error lines from log-and-continue catches go unread for weeks (one sweep's catch logged 5,880 a week and hid a logic bug).

  | Entry point                    | What reports an uncaught error                                                                                                       |
  | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
  | HTTP route                     | `HttpExceptionFilter` / `PrismaExceptionFilter`, then the generated route alerts                                                     |
  | pg-boss job (`src/jobs/`)      | Retries, then the dead-letter queue and its `jobs-dead-letter` alert                                                                 |
  | SQS consumer (`src/queue/`)    | Discarded messages and poll-job errors page; a retried message that ends in the SQS DLQ does not. Put new background work on pg-boss |
  | `setInterval` / `void promise` | Nothing: an unhandled rejection crashes the process. Catch once at the call site                                                     |

- **A try/catch must do one of three things**, or delete it:
  - **Translate** an external failure into the right exception (the list above), or rethrow with context lost higher up.
  - **Isolate** one item so it cannot fail a whole batch.
  - **Skip** a side effect the caller genuinely does not need.

  For isolate and skip, the failure must still reach an alert: rethrow after the batch if any item failed, record a metric an alert reads, or log a line an alert matches. Logging alone does not count. Ask: if this fails every time for a week, who finds out? If the answer is "someone searching Loki", let it propagate.

- **Never swallow.** A bare `catch {}`, a catch that returns null/`[]`/a default to hide a failure, or a catch that logs and carries on with no alert on that line is prohibited. A catch that only logs and rethrows the same error adds noise; delete it.
- **Log errors via the injected `PinoLogger` with the raw `{ err }`** — never `@nestjs/common`'s `Logger`, and never hand-extract `.message`/`.status` into strings. Pino serializes the full error incl. provider fields like Clerk's `status`/`errors[]` to stdout, but the OTel log bridge that feeds Loki keeps only the error's code, message and stack, so a provider field you need in Grafana also goes alongside `err` as its own top-level field (rules.mdc Rule 3).
- `@HttpCode(HttpStatus.NO_CONTENT)` methods must **`await`** the service call — never `return` it (rules.mdc Rule 24).

## Design rules — high-cost mistakes

Categories that PR review keeps catching. Each one has caused a real bug. Read these before writing code that crosses a service boundary, persists state, or touches the queue.

- **Cross-service contracts.** Cross-boundary payloads (SQS messages between services, S2S fetches, webhook bodies) live in `@goodparty_org/contracts`. Before changing one: read the consumer code path, confirm every field the producer sends is read and every field the consumer expects is sent. The contract update lands in the same PR — not the next one. Use the `update-contract` skill.
- **Verify before stamping state.** Never write `verifiedAt` / `completedAt` / `registeredAt` / `status='succeeded'` on the strength of a 2xx response. A webhook hit or request body is evidence of _a request_, not _a state_. Fetch back against the source of truth and confirm the external state first.
- **Transaction scoping.** Writes that must succeed or fail together go inside one `prisma.$transaction(...)`. Don't mutate JSON columns or call sibling services _before_ the transaction that creates the matching row — failure mid-transaction leaves orphan state with nothing to roll back. Don't call a service that opens its own `$transaction` from inside an outer one — Prisma rejects nesting. If you need shared scope, accept a `tx` parameter and pass it through. Order writes so failure leaves the pre-change state intact — never `delete` the old row before the replacement `create` succeeds.
- **Idempotency check breadth.** When guarding a retry path, match on `(key, status in (succeeded, in_progress))`. Guarding on `key` alone blocks legitimate retries of terminally-failed records.
- **Secrets in payloads.** Never embed short-lived credentials, impersonation tokens, signing tokens, or `*_url` fields that carry credentials in SQS message bodies, forwarded webhook bodies, log lines, or error responses returned to callers. Pass a stable identifier (user ID, campaign ID, request ID); mint the credential at the consumer side from that identifier when the handler runs.
- **SQS handler semantics.** A stub `case` that returns `true` for an unhandled `QueueType` silently acks and drops the message. New `QueueType` values need a real handler case in the same PR, not a stub. `throw` from a handler triggers infinite redelivery, not DLQ — use the framework's failure-return path. `enqueue` / `sendMessage` defaults to `throwOnError: false`; producers must check the result or opt in. Detail: `src/queue/AGENTS.md`.
- **Verify cross-repo claims from review tools.** When a `Findings`-style review cites a field, endpoint, or contract that _should_ exist in another repo, verify it exists before changing code on that premise: `git log -S<symbol> origin/develop` in the named repo. Codex treats ticket bodies as ground truth and is sometimes confidently wrong about cross-repo state.

## Never

- Never edit a file under `prisma/schema/migrations/<timestamp>/` — applied migrations are immutable.
- Never use `.passthrough()` on input schemas.
- Never use `any` or `unknown` in new code, and never disable `@typescript-eslint/no-explicit-any` without an inline comment justifying it.
- Don't leave `// removed X` markers, "TODO" trails for completed work, or commentary about the current task — those rot fast. Comments are reserved for non-obvious WHYs (rules.mdc Rule 4).
- Never add a JSON column when the data has a known structure or needs to be queried (rules.mdc Rule 25). Use real columns / relations.
- Never use raw `Date` arithmetic / setters / comparison — use `date-fns` (rules.mdc Rule 28).
- Never use a string/number literal where the library exposes an enum or constant (rules.mdc Rule 26).
- Never bypass `@goodparty_org/contracts` for cross-service shapes.
- Never `import 'node:test'` (banned by ESLint — use Vitest).
- Never run a mutating ClickUp MCP tool without explicit user permission (no-clickup-mutations.mdc).
- Never commit when `npm run lint` / `npm run verify` exits non-zero (rules.mdc Rule 27). Fix what you touched; raise pre-existing failures to the user.

## Environment

- Node: the version in `.nvmrc` (also `engines`). Running tests on another major hard-fails — see `contracts/scripts/assert-node-version.ts`.
- npm `>= 10.9.0`
- `--legacy-peer-deps` set in `.npmrc`
- `@typescript-eslint/no-unsafe-assignment` is relaxed in test files only
