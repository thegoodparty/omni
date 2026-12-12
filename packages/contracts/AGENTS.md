# Contracts (`@goodparty_org/contracts`)

Shared Zod schemas and TypeScript types consumed by `gp-api`, `gp-webapp`, and `gp-admin`. Anything that crosses a service boundary (request/response shapes, public enums) belongs here. Detailed guide: `docs/contracts.md`.

**In-tree, not published.** Despite the scoped `@goodparty_org/contracts` name, this is an in-tree workspace package, not a live npm-registry package. Consumers depend on it via a `"*"` workspace dependency and a node_modules symlink, so a change is live as soon as it's built — no version bump, no publish, no install. npm publishing is intentionally disabled in omni (see the "publish ... not enabled in omni yet" note in `.github/workflows/contracts.yml`). It was published pre-monorepo; don't assume the scoped name implies a registry release.

## Key files

| Path                             | Purpose                                                                       |
| -------------------------------- | ----------------------------------------------------------------------------- |
| `package.json`                   | npm metadata; `name: "@goodparty_org/contracts"`, dual CJS/ESM build via tsup |
| `tsup.config.ts`                 | Build config — emits `dist/index.{js,mjs,d.ts}`                               |
| `src/index.ts`                   | Public surface; everything reachable from here is exported                    |
| `src/<feature>/`                 | Per-domain schemas (`campaigns/`, `users/`, `elections/`)                     |
| `src/shared/`                    | Cross-domain primitives (pagination, enums, util types)                       |
| `src/generated/`                 | Output of `scripts/generate-enums.ts` (Prisma → Zod enum mirrors)             |
| `scripts/generate-enums.ts`      | Generates Zod enums from Prisma enums to keep them in sync                    |
| `scripts/ensure-built.ts`        | Rebuilds `dist/` only when it is missing or older than the sources            |
| `scripts/ensure-built.cli.ts`    | CJS entry for the above, called from consumers' npm scripts via `tsx`         |
| `scripts/vitest-global-setup.ts` | ESM entry for the above, listed in every consumer's vitest `globalSetup`      |
| `CHANGELOG.md`                   | Historical changelog from the pre-monorepo package                            |
| `dist/`                          | Local build output                                                            |

## Patterns

- **Build pipeline is two stages**: `npm run generate-enums` → `tsup`. Both run via `npm run build`. `scripts/ensure-built.ts` short-circuits when every source file is older than `dist/index.js`.
- **Prisma enums are the source of truth for enum values** — never hand-write a Zod enum that mirrors a Prisma one; let `generate-enums.ts` do it. Add the Prisma enum first, then regenerate.
- **Adding a public schema**: create the Zod schema in `src/<feature>/`, export from `src/<feature>/index.ts`, then re-export from `src/index.ts`. If it isn't reachable from the root index, it doesn't ship.
- **Consumer updates are part of the contract change.** Because consumers use the workspace package directly, update affected apps in the same PR instead of relying on a version bump.
- **The rebuild is automatic in every consumer**, so you generally don't run `cd contracts && npm run build` by hand. Each consumer's `build` and typecheck scripts call `ensure-built.cli.ts`, and each one's vitest config lists `scripts/vitest-global-setup.ts`. The vitest hook is deliberately on the config rather than the `test` script: `npx vitest run <path>` never reads package.json, and that is the invocation that used to leave people staring at a stale `dist`.

## Gotchas

- **Never bypass `@goodparty_org/contracts` for cross-service shapes** (root `AGENTS.md`, "Never" list). Don't redeclare a schema in `gp-api/src/` if it's already in contracts.
- **Don't use `.passthrough()` on input schemas** (Rule from root `AGENTS.md`). Use `.strict()` or the default behaviour.
- **A phone is stored as E.164.** `PhoneSchema` is the write schema: it accepts E.164, bare 10 digits, 11 digits with a leading 1, and formatted NANP input, and transforms all of them to E.164 through `libphonenumber-js`. It strips only the separators a formatted number carries, so free text or an extension passes through unchanged and fails the shape check instead of collapsing into a different number. Bare digits carry no country code, so only the two North American shapes are placed; a foreign number has to name its own country with a `+`, and one whose country cannot be inferred is rejected rather than guessed at. `StoredPhoneSchema` is the read schema: it accepts whatever a stored value can already hold, including Clerk's own verified number and rows written before this rule, and never asks `libphonenumber-js` whether the number is real. Reach for `PhoneSchema` for a request body and `StoredPhoneSchema` for a value read back or returned — validating a response with the write schema 500s the whole route through `ZodResponseInterceptor` on any row that predates or bypasses it. Both are exported from the package root.
- `dist/` should never be edited by hand — it's regenerated on every build.
- `gp-admin`, `gp-webapp`, and `gp-api` consume this in-tree via the `"*"` workspace dependency (node_modules symlink), not over the npm registry. A breaking change is live the moment it's built — coordinate the producer and every consumer in the **same PR** rather than relying on a version bump.

## Verify

Reproduce the CI **Validate (contracts)** job (`.github/workflows/contracts.yml`) before opening a PR. From the repo root:

```bash
npm run lint -w packages/contracts
npm run typecheck -w packages/contracts
npm run test -w packages/contracts    # vitest; CI runs it too
npm run build -w packages/contracts   # generate-enums + tsup
```
