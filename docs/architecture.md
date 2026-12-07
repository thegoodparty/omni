# Architecture

How the pieces fit together. For per-package detail, read that package's `AGENTS.md`.

## Shape of the system

A Next.js frontend, a NestJS API monolith, an admin console, and a typed
SDK/contracts layer. Boring, deliberately: Postgres,
Vercel, Next.js, NestJS, background workers on SQS. We spend novelty only when
nothing boring would work.

```
                 ┌──────────────┐        ┌──────────────┐
                 │  gp-webapp   │        │  gp-admin    │
                 │  (Vercel)    │        │  (Vercel)    │
                 └──────┬───────┘        └──────┬───────┘
                        │ JWT cookie            │ SDK + Clerk M2M
                        ▼                       ▼
                       ┌────────────────────────────┐
                     │            gp-api            │
                     │      (NestJS, ECS Fargate)   │
                     └───┬───────────┬──────────┬───┘
           Statement API  │           │ Prisma   │ S3 / events
             (voter data) ▼           ▼          ▼
                ┌─────────────┐ ┌──────────────┐ ┌────────────────┐
                │ Databricks  │ │ election-db  │ │  gp-ai (ECS)   │
                │(mart_gp_api)│ │ (Aurora PG)  │ │serve+autopilot │
                └─────────────┘ └──────────────┘ └────────────────┘
```

- **gp-webapp -> gp-api:** all authenticated user requests. JWT in an HTTP-only
  cookie, `credentials: 'include'`.
- **gp-admin -> gp-api:** via its own client (`packages/gp-admin/src/shared/gpApi/`), authenticated with
  gp-admin's Vercel OIDC token (no cookie flow). One Vercel deploy fronts
  dev/prod by switching the active Clerk org.
- **gp-api -> Databricks:** the `mart_gp_api` schema over the Statement Execution
  API (`packages/gp-api/src/peopleDb/databricks/`) for voter queries,
  demographics, door-knocking targeting, and CSV exports.
- **gp-api -> election-db:** a second Prisma client
  (`packages/gp-api/src/electionDb/`) against the election Aurora cluster, for
  election/race data and the precomputed voter-density heat-map cells, which
  live beside the `District` they are keyed on. ETL owns these tables; gp-api
  only reads them.
- **gp-api -> gp-ai:** S3 objects and S3 event notifications, not HTTP. gp-api
  drops a CSV into the bucket the `serve` pipeline polls and uploads agenda
  files into the bucket autopilot reads; each service picks up its own prefix.
  Every AI **agent** runs inside gp-api (a background run is a pg-boss job,
  `docs/cap.md`), so nothing in the agent path crosses this boundary.

## Auth flows

| Flow                        | Mechanism                | Notes                                                   |
| --------------------------- | ------------------------ | ------------------------------------------------------- |
| User -> gp-webapp -> gp-api | JWT cookie               | HTTP-only cookie, `credentials: 'include'`              |
| Staff -> gp-admin -> gp-api | Clerk org + OIDC         | Active Clerk org selects env                            |
| gp-api -> Databricks        | OAuth M2M (SP)           | `PEOPLE_DATABRICKS_*`; see `peopleDbx.config.ts`        |
| gp-api -> election-db       | Prisma (in process)      | Second client; ETL-owned, read-only                     |
| M2M caller -> gp-api        | Bearer `mt_*` token      | `ClerkM2MAuthGuard`                                     |
| Vercel site -> gp-api       | Bearer Vercel OIDC token | Read-only service reader; gp-marketing, candidate-sites |
| gp-admin -> gp-api          | Bearer Vercel OIDC token | Full M2M caller; prod takes only its production deploy  |
| GitHub workflow -> gp-api   | Bearer GitHub OIDC token | Read-only service reader; gp-marketing sitemap workflow |
| External -> gp-webapp       | Public                   | Public election/candidate pages                         |

gp-api runs three global guards in order: `NonProdDeployGuard` (404s routes
marked `@NonProdDeployOnly()` on prod, before auth), `SessionGuard`,
`RolesGuard`. Detail and decorators: `packages/gp-api/src/authentication/AGENTS.md`.

## Contracts — the cross-service source of truth

`@goodparty_org/contracts` (`packages/contracts`) holds the Zod schemas and types
for anything that crosses a service boundary: S2S fetch payloads, SQS message
bodies, webhook bodies, and shared API response shapes. The SDK is built on top of
it; gp-admin consumes the SDK.

Rule: when you change a cross-boundary shape, update the contract in the **same PR**
as the producer and consumer. Read both code paths first and confirm every field the
producer sends is read and every field the consumer expects is sent. gp-webapp
currently keeps some of its own hand-rolled types in `packages/gp-webapp/gpApi` +
`helpers/types.ts`; prefer contracts for new cross-service shapes.

**In-tree, not published.** `@goodparty_org/contracts` is an in-tree workspace
package, not a live npm-registry package — despite the scoped name. Consumers depend on them via a `"*"` workspace dependency
and a node_modules symlink, so a change is live the moment it builds: no version
bump, no publish, no install. That is why a cross-boundary change goes in one PR
rather than through a release. npm publishing is **intentionally disabled** in omni
(see the "publish ... not enabled in omni yet" note in
`.github/workflows/contracts.yml`). It was published pre-monorepo; don't
assume the scoped name implies a registry release.

## Data and schemas

Each backend owns its own Postgres database, managed by Prisma with modular
`prisma/schema/*.prisma` files.

- **gp-api:** user, campaign, pathToVictory, website, outreach, payments,
  etc. See `packages/gp-api/prisma/AGENTS.md`. Voter data — ~200M+ L2 records —
  is read from Databricks and is restricted. See
  `packages/gp-api/src/peopleDb/AGENTS.md`.
- **election-db:** Race, Place, District, Position, Candidacy, ProjectedTurnout,
  and the precomputed voter-density heat-map cells. Its own Aurora cluster,
  reached through `packages/gp-api/src/electionDb/`.

Never edit an applied migration under `prisma/schema/migrations/<timestamp>/`.

### Voter / people data path (unified)

Both products that surface voter data — Serve (elected office) and Win (campaign) —
read it through gp-api, via the same `/dashboard/contacts` experience in
gp-webapp. The browser calls gp-api (`GET /v1/contacts`, the voter-file filter
endpoints, and the contact-engagement endpoints); gp-api runs its own queries
against the `mart_gp_api` voter tables in Databricks, in-process via
`src/peopleDb/`. Which store answers and how the SQL is built are internal
gp-api implementation details, not something gp-webapp talks to.

- **Serve** has been on this contacts path from the start.
- **Win** is now on it too, gated by the `win-voter-data` flag + `campaign.isPro`.
  This replaces the older Win voter-file experience at `dashboard/voter-records/`,
  which read the older `voters.voterFile.*` endpoints. That page is now just a
  redirect stub to `dashboard/contacts/`; all Win voter work goes there.

Adoption of the unified path is measured via the `Contacts` analytics events, which
carry a `context: 'win' | 'serve'` property. Detail:
`packages/gp-webapp/app/dashboard/contacts/AGENTS.md`.

## External repos (not in omni)

Some systems live outside this monorepo. Consult them when:

- **gp-marketing** (`thegoodparty/gp-marketing`) — the public marketing site. It
  moved out of gp-webapp; `gp-webapp` is the product app for candidates & elected
  officials, not the marketing site. Marketing changes go there, not here.
- **ops** (`thegoodparty/ops`) — operational scripts and the Delegate agent
  framework. **Relevant to code reviews** — the review automation and agent dispatch
  logic live here, so consult it when changing or debugging review flows.
