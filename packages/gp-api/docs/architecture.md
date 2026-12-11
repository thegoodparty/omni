# Architecture

A pointer-heavy doc. Detailed conventions live in `CLAUDE.md` and `.cursor/rules/rules.mdc`.

## Stack

- NestJS 11 on Fastify (not Express)
- Prisma ORM on Postgres
- Zod for input/output validation everywhere
- SQS (FIFO) for async work
- OpenTelemetry + Pino for observability
- Pulumi for infra; ECS Fargate for runtime

## Module shape

Every feature module follows the same skeleton (enforced by `.cursor/rules/rules.mdc` Rule 7):

```
src/<feature>/
├── <feature>.module.ts
├── <feature>.controller.ts        # HTTP only, no business logic
├── services/
│   └── <feature>.service.ts       # extends createPrismaBase(...)
└── schemas/
    └── <action><Entity>.schema.ts # Zod
```

`src/users/` is a clean reference module — start there if you need a pattern to copy.

## Auth chain

Two global guards run on every request, in order:

1. `NonProdDeployGuard` — 404s routes marked `@NonProdDeployOnly()` (the test-fixture controllers) on a prod deploy, before any auth. It does nothing on unmarked routes.
2. `SessionGuard` — accepts user JWTs from cookies, and verifies Clerk M2M (`mt_*`) tokens.

Route decorators:

- `@PublicAccess()` — skip JWT enforcement
- `@ReqUser()` — extract `request.user`

There is no role tier. Admin surfaces are `@UseGuards(M2MOnly)` and reachable only by a machine
token, which is how gp-admin calls them. Anything about a person's standing inside a campaign or
elected office is `OrganizationRole`, never a global user role.

## Queue (SQS FIFO)

One queue, many message types. Producer at `src/queue/producer/`. Consumer at `src/queue/consumer/queueConsumer.service.ts` — a single switch on `QueueType`. The consumer module is excluded when `NODE_ENV === 'test'`.

The consumer file is large (~1100 lines). A future refactor will split per-`QueueType` handler.

## Cross-service edges

- `gp-webapp` -> `gp-api`: JWT cookie
- `gp-api` -> Databricks: voter reads over the Statement Execution API (`src/peopleDb/`)
- `gp-api` -> election database: Postgres, in process (`src/electionDb/`)
- `gp-api` -> `gp-ai`: HTTP

Shared types between `gp-api` and `gp-webapp`/`gp-admin` flow through `@goodparty_org/contracts` (see `docs/contracts.md`).

## Bootstrap

`src/app.ts` exports `bootstrap()` used by both `main.ts` and `src/test-service.ts`. Global prefix is `/v1`. Fastify plugins: helmet, CORS, cookies, multipart (10MB).
