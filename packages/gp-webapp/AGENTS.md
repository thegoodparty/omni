# AGENTS.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Scope

Only do exactly what is asked. Do not fix adjacent issues, tackle the "next item," or make unrequested improvements. If you notice something else worth fixing, mention it — but do not act on it unless explicitly asked.

The analytics events that measure a new page, or a new choice that changes what the product produces, are part of the task, not an unrequested improvement. Add them with `.claude/skills/instrument-analytics-event/SKILL.md` and assert them with `expectEvent` (`e2e-tests/AGENTS.md`).

## Commands

```bash
npm run dev              # Dev server on :4000 with local API (localhost:3000)
npm run dev-dev          # Dev server on :4000 with remote dev API
npm run build            # next typegen + tsc (TS 7) type gate, then production build (next build skips its own type check)
npm run lint             # Oxlint + ESLint + Prettier check
npm run lint:fix         # Auto-fix lint issues
npm run test             # Vitest (single run)
npm run test:watch       # Vitest in watch mode
npm run test:e2e         # Playwright E2E tests
npm run types            # TypeScript type check
```

## Verify

Reproduce the CI **Validate (gp-webapp)** job (`.github/workflows/gp-webapp.yml`) before opening a PR. The typecheck steps run raw commands (not npm scripts), so run them in the workspace via `npm exec`. From the repo root:

```bash
npm run build -w packages/contracts                                            # build @goodparty_org/contracts dist (typecheck/build resolve it from there)
npm exec -w packages/gp-webapp -- next typegen                                  # generate Next route types
npm exec -w packages/gp-webapp -- tsc --noEmit                                  # typecheck app
npm exec -w packages/gp-webapp -- tsc --noEmit --project e2e-tests/tsconfig.json  # typecheck e2e
npm run lint -w packages/gp-webapp                                              # oxlint --quiet + eslint --quiet + prettier --check
npm run check:server-fetch -w packages/gp-webapp                                # pages/layouts calling serverRequest ratchet — see scripts/check-server-fetch-count.mjs
npm run test -w packages/gp-webapp                                              # vitest run
```

Lint is two tools. Oxlint (`.oxlintrc.json`) runs every rule it implements,
including the type-aware `no-unsafe-assignment`, which needs `next typegen`
first or page props read as error types. ESLint (`eslint.config.js`) runs
without type information and keeps only what Oxlint lacks: the E2E
`no-restricted-syntax` guards, `react/no-deprecated`, unused `_`-prefixed
imports, and `@next/next/no-html-link-for-pages`, whose Oxlint version flags
every internal `<a>` rather than only links to `pages/` routes. The React
Compiler `config` and `gating` rules are off: the app does not enable the
compiler, and either rule makes ESLint run the compiler's analysis on every
file. Oxlint honors `eslint-disable` comments, so suppress either tool's rules
the same way.

## Architecture

Next.js 16 App Router (Turbopack) deployed on Vercel. Calls gp-api (NestJS backend on ECS) for data. Full overview: `docs/architecture.md`.

### Deployment

Single trunk: `main` is the one long-lived branch and the default branch; all PRs target it. Vercel auto-deploys on push.

- `main` → `dev.goodparty.org` (API: `gp-api-dev.goodparty.org`)
- PR branches → Vercel preview environments
- `goodparty.org` (API: `api.goodparty.org`) is reached only by the release train (`release.yml`): it deploys the commit to dev, runs the E2E, then promotes the same commit to prod. There is no manual promotion and no `qa` / `master` branch.

### Environment Config

`appEnv.ts` exports all env-derived constants: `API_ROOT`, `APP_BASE`, `APP_SHARE_BASE`, `IS_PROD`, `IS_LOCAL`, etc. Defaults point to dev API when env vars are unset.

**`APP_BASE` vs `APP_SHARE_BASE`.** In prod they are different hosts. `APP_BASE` is the marketing origin (`goodparty.org`) — correct for canonical/OG metadata (`metadataBase`), and nothing else. `APP_SHARE_BASE` is the origin this app is served from (`app.goodparty.org`), and is what any link back into our own routes must use — the marketing host is a separate deployment that does not serve them. Both are build-time constants that read `undefined` on dev when `NEXT_PUBLIC_VERCEL_BRANCH_URL` is unset, so a URL handed to a third party (Stripe `return_url`) must be built from `window.location.origin` at call time. This matters most for `/api/v1/*` URLs, which only `middleware.ts` on the app origin proxies to gp-api.

(Auth, providers, API clients, and module shape live in `docs/architecture.md` and the per-area `AGENTS.md` files — see the pointer table below.)

## Testing

Vitest + React Testing Library + jsdom. Test globals enabled (no imports needed for `describe`, `it`, `expect`, `vi`).

Most files run in the `vm` project (`pool: 'vmForks'`): a fresh jsdom and module graph per file, inside a long-lived worker, which is what keeps per-file overhead low. There the global object is jsdom's own window, so `window.location` and `document` cannot be redefined. `vitest.config.ts` sends any file that does `Object.defineProperty(window, 'location' | 'document', ...)` or `vi.stubGlobal('location' | 'document', ...)` to the `forks` project, where they can be. Node globals that jsdom's window lacks (web streams, `PerformanceObserver`) are added in `vitest.vm-globals.ts`.

In tests, `vitest.direct-imports.ts` rewrites named imports from `@styleguide`, `@goodparty_org/contracts` and `date-fns` to the module that defines each name, so a file no longer loads the whole barrel. So mock the defining module, never the barrel: `vi.mock('@styleguide/components/ui/calendar')`, not `vi.mock('@styleguide')`. A barrel mock fails the run with that message.

After refactoring a component, run `npm run test` locally and update any tests that reference old selectors (e.g. library-specific CSS classes like `.Mui-error`), old copy, or old component APIs before pushing. Do not rely on CI to catch these — fix them first.

### Targeted runs

```bash
npx vitest run path/to/file.test.tsx     # single file
npx vitest run -t "creates a poll"       # by name pattern
npx vitest --watch path/to/file.test.tsx # single file in watch mode
```

Full guide: `docs/testing.md`.

### API Mocking

MSW-based via `helpers/test-utils/api-mocking.ts`. Routes must match keys in `APIEndpoints`:

```typescript
import { api } from 'helpers/test-utils/api-mocking'

api.mock('GET /v1/polls', {
  status: 200,
  data: { results: [], pagination: { nextCursor: undefined } },
})
```

Other patterns (`mockOrdered`, dynamic handlers): `docs/testing.md`.

### Test Utilities

- `helpers/test-utils/render.tsx` - Custom render wrapping `QueryClientProvider`
- `helpers/test-utils/router-mocking.ts` - Mocked `useRouter()` (auto-applied in `vitest.setup.ts`)
- `vitest.setup.ts` - Loads jest-dom matchers, clears React Query cache between tests, mocks `next/navigation`

## Boundaries

- `gpApi/api-endpoints.ts` is a cross-repo contract with `gp-api`: keep its request and response shapes in sync with the API.
- **Load gp-api data in the browser by default** (React Query + `clientRequest`). A page's server render calls gp-api only to decide access or a 404, or for a cheap shell field like a title, never for data a section shows or a read that does real work: `docs/state-management.md` § Load gp-api data in the browser. `check:server-fetch` holds the line.
- **Never** commit env files. `.env.example` only.
- **Never** push to `main` directly — open a PR.
- **Ask first** before adding new utilities to `helpers/` (it is already a 50+ file dumping ground; check whether the helper exists). See `gpApi/AGENTS.md` for fetch-helper rules.
- **A WebGL map is optional, and one browser that cannot draw it must cost the map and not the page.** Build the instance through `createMap` (`app/dashboard/shared/mapCanvas.ts`), which answers null instead of throwing, and render `MAP_UNAVAILABLE_MESSAGE` in its place. Where the browser refuses a WebGL context (a GPU path that is off or sandboxed), a bare `new maplibregl.Map()` started from an effect throws in React's commit phase and the route's error boundary replaces the whole page: that is how the civic panel list went down (ENG-11720). The refusal is counted as a `reportClientInterruption` warning log line with the surface name, never as an exception, because no change of ours turns that GPU path back on and the exception stream is what the front-end error alerts page on (ENG-11869). The serve onboarding basemap is the one surface that loads maplibre dynamically instead, so it keeps its construction inside a promise it catches.
- **Deploys** are automatic via Vercel on push to `main` (dev); prod is reached only via the release train (`release.yml`). There is no manual deploy command.
- **Never** add a tracker, analytics call or third-party script that runs on `/email/*`. `app/layout.tsx` renders those pages without them because their URLs carry a token that holds the recipient's address (`docs/adr/2026-10-29-email-public-pages-render-without-trackers.md`).
- **Never** add a third-party script, tracker or session replay to `/join/*` or `/resident/*`. Resident pages keep only first-party Segment events (`isResidentPath`, `docs/adr/2026-12-22-resident-pages-load-no-marketing-trackers.md`).

## Navigation

When the active step or view changes in a multi-step flow, always reset scroll position to the top (`window.scrollTo(0, 0)`) via a `useEffect` that watches the active step identifier.

## Observability

- **Frontend errors → Grafana Frontend Observability (Faro).** Browser errors from product routes, through the `/fx` relay, as `{service_name="gp-webapp-prod", kind="exception"}` (or `gp-webapp-dev`) log lines; Faro does not start in automated browsers (`navigator.webdriver` or the E2E `gp-e2e` user-agent marker). Server-side request errors as `{service_name="gp-webapp-server"}` log lines. Report a caught error with `reportClientError` (`app/shared/observability/reportClientError.tsx`). How to find them and which alerts watch them: `docs/observability.md` (repo root).
- **Backend logs → Grafana Cloud Loki.** `{service_name="gp-api", deployment_environment_name="dev|prod"}`. https://goodparty.grafana.net.
- Recipe for reproducing a front-end error locally: `docs/debugging.md`.

## Pointer table — when in doubt

| Doing                                                        | Read                                                                             |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Overall architecture / stack / module shape                  | `docs/architecture.md`                                                           |
| Auth (cookie/JWT, server vs client, impersonation)           | `docs/architecture.md` § Auth                                                    |
| Adding or migrating an API call                              | `docs/api-clients.md` + `gpApi/AGENTS.md`                                        |
| **Writing any user-facing copy**                             | **`docs/product-copy.md`** (repo root)                                           |
| Writing a unit/component test                                | `docs/testing.md`                                                                |
| Reproducing a front-end error locally                        | `docs/debugging.md`                                                              |
| State / providers / React Query patterns                     | `docs/state-management.md`                                                       |
| Changing how an organization switch affects client state     | `docs/adr/2026-11-23-switching-organization-remounts-and-clears-client-state.md` |
| Adding or removing a feature flag                            | `docs/feature-flags.md`                                                          |
| Adding or changing analytics instrumentation                 | `.claude/skills/instrument-analytics-event/SKILL.md` (repo root)                 |
| Working inside a dashboard feature                           | `app/dashboard/<feature>/AGENTS.md`                                              |
| Know Your Opponent (opposition research)                     | `app/dashboard/race-opponent/AGENTS.md`                                          |
| Working in `app/admin/`, `app/onboarding/`, or `app/shared/` | nested `AGENTS.md` in that dir                                                   |
| Working with helpers                                         | `helpers/AGENTS.md`                                                              |
| Working in `gpApi/`                                          | `gpApi/AGENTS.md`                                                                |
| Writing or running E2E tests                                 | `e2e-tests/AGENTS.md` (and `e2e-tests/README.md`)                                |
| Website feature internals                                    | `app/dashboard/website/README.md`                                                |

## Code Style

- No semicolons, single quotes, trailing commas (Prettier)
- `@shared/*` path alias maps to `app/shared/*`
- Strict TypeScript: `noImplicitAny`, `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`
- Oxlint's `no-unused-vars` rejects unused imports

## Styleguide

The design system is the `@goodparty_org/styleguide` package (in `packages/styleguide`), consumed here via the `@styleguide` alias and `transpilePackages: ['@goodparty_org/styleguide']` in `tsconfig.json`. All component, token, and icon authoring happens in the package, not in an in-app folder.

Before building UI, read three files:

- **`packages/styleguide/COMPONENTS.md`**: every component and when to use it. Pick from it before you write markup.
- **`docs/design-memory/learned.md`**: design rules earned from real corrections (no overlines, borders not shadows, 14px body text, one badge per card, and more). Designers' sessions follow it, so build to it too.
- **`docs/product-design.md`**: how flows, pages, states, layout, color and mobile work, the whole file. §7 is the order to pick in (reuse the earlier solution for the same job, then a component as it ships, then a new component the designer decides in its PR, which #design-system-changes hears about). No new components, no hand-rolled UI, no restyled components.

`npm run check:design-system` fails when a change adds a raw `<button>`, `<input>`, `<select>` or `<textarea>`, a hex color class like `bg-[#2563eb]`, a file importing straight from `lucide-react`, or a styleguide component restyled through `className` (color, border, radius, shadow, type, or a sized control's height and padding; layout is fine). Existing uses are grandfathered at their count. When you remove some, lower the baseline in `scripts/check-design-system-count.mjs`. `--list-restyled` lists every restyled component.

### Components

Always use styleguide components (`Button`, `Input`, `Label`, etc.) imported from `@styleguide` instead of raw HTML elements (`<button>`, `<input>`, `<label>`). Raw elements are only acceptable inside styleguide component definitions themselves (in `packages/styleguide/src/components/ui/`).

Before implementing a pattern manually (wrapper divs, absolute positioning, ad-hoc layout), check whether the primitive component should support it as a prop instead. Build capability at the component level so it is reusable, but propose the new prop first, per `docs/product-design.md` §7.

### Toggle and Selection

Use Radix `ToggleGroup` (`@radix-ui/react-toggle-group`) for filter pills and any toggleable selection UI. Never use `Button` with `aria-pressed` for this pattern — `ToggleGroup` provides correct semantics, roving focus, and controlled state out of the box.

Always pass a defined `value` to controlled Radix components — never use `value={someState || undefined}` to express "nothing selected." That pattern toggles the component between controlled and uncontrolled modes on every deselect, causing internal state desync. Use `value={someState}` and let `""` mean nothing selected.

### Icons

Always use `lucide-react` for icons. Never use `react-icons` or other icon libraries. Check `lucide-react` for an equivalent before considering any alternative.

**Approved-icons gate.** New icon usage must go through `packages/styleguide/src/components/ui/icons.tsx`, not directly from `lucide-react`. That file is the curated set of icons the team has approved for use in the design system; importing from it (rather than `lucide-react`) keeps the catalog auditable and consistent. If the icon you need isn't there, add it to `icons.tsx` first (using the existing `Foo as FooIcon` alias pattern), then import from it. The full lucide catalog is at lucide.dev.

### Animations and illustrations

**An animation is a design decision, not a default.** Before adding one, work
down this list and stop at the first thing that does the job: a motion token
(`--animate-*` in `packages/styleguide/src/tailwind-theme.css`), a styleguide component, a static icon from
the approved set. Only then a Lottie, and only when a designer has asked for it.

`npm run check:animation-assets` enforces the Lottie half mechanically, as a
count ratchet that refuses additions. Raising its baseline is the escape hatch,
and it belongs in the same PR with a note saying who asked for the animation and
what it does that a static icon cannot. Static illustrations (SVG, PNG) are not
counted, because a rule over every image in the package would fire on icons and
logos and get ignored; the same judgment applies to them by convention.

The rule exists because nine Lottie files accumulated over eighteen months, one
every six weeks. Five ended up with no callers at all and nobody noticed, and a
2.4MB file decorated an empty state a user sees once. Nobody made a bad call; a
large JSON blob in a PR diff looks like every other collapsed blob, so there was
never a moment where the question got asked.

**Empty states are where this kept going wrong.** Use the `EmptyState`
component rather than inventing one — it is the pattern that kept being
hand-rolled (a `Card` with one centred, muted sentence) with the title and CTA
that were always meant to sit with it made part of it.

```tsx
<EmptyState
  title="No scripts yet"
  message="Create one to start collecting answers at the door."
  action={<Button onClick={create}>Create script</Button>}
/>
```

Both `title` and `action` are optional. An archive with nothing in it has no
button that would help, and a one-line row in a table has no room for a
heading, so neither slot is one every caller fills.

Copy follows `docs/product-copy.md` rule 8: what happened, then what to do, in
that order. `OutreachHistoryTable` is the reference implementation.

### Design Tokens

- Never use raw hex colors, hardcoded pixel values, or Tailwind default color palette (e.g. `blue-600`, `slate-300`) in component code. Always reference a design token.
- Check `packages/styleguide/src/design-tokens.css` for available tokens and `packages/styleguide/src/tailwind-theme.css` for their Tailwind utility class names.
- Colors in `tailwind-theme.css` are registered as `--color-*` and have a corresponding Tailwind utility (e.g. `--color-components-input-active` → `border-components-input-active`). **Never** use CSS variable bracket syntax (e.g. `bg-[--some-variable]`, `border-[--some-variable]`) — it does not reliably render in Tailwind v4. Always use the registered utility class name.
- Never modify shared CSS variables (`--input`, `--border`, etc.) to fix a single component's appearance — these affect borders, backgrounds, and focus rings globally. Fix at the component level using the correct token.

### Figma

When implementing or matching a Figma design, read the generated code structure — not just the screenshot. The code shows exact token names, sizing, and state logic. The screenshot can mislead.

### Component authoring

When authoring a new styleguide component that wraps a Radix primitive (or similar), the consumer's `className` must land on the element the public TS prop signature references. If the signature is `React.ComponentProps<typeof X>`, `className` must merge onto `X` — not onto a wrapper div, an inner padding div, or a portal. Inner styling that doesn't belong to the consumer (padding, layout-only spacing) goes in fixed class strings on the inner elements; consumers should never need to "reach past" a wrapper to override styles on the typed-by-signature element. Sibling components in the same file must be consistent: if `AccordionItem` and `AccordionTrigger` merge `className` onto their primitive, `AccordionContent` must too.

`data-slot` attributes only forward through real DOM elements. Radix `Portal` wraps `React.createPortal` and accepts only `container`, `forceMount`, and `children` — any other prop (including `data-slot`) is silently dropped. Put `data-slot` on the Content/Trigger/Item primitives, not on Portal.

### Component color tokens

Every color in a component — background, border, text, focus ring — must come from a theme semantic token. Never use raw palette tokens (`brand-midnight-*`, `brand-blue-*`, `tw-slate-*`), hardcoded hex, or Tailwind default colors directly in component `className` strings.

The theme token families are: `primary`, `secondary`, `tertiary`, `destructive`, `success`, `info`. Each has base, `-light`, `-dark`, `-foreground`, and `-focus` variants. Pick the family whose base color matches the component's visual role.

- **Selected/active state:** use the `-dark` variant — `bg-tertiary-dark`, `border-tertiary-dark`, `text-tertiary-foreground`
- **Hover on a colored state:** apply opacity to the base token, not a separate token — `hover:bg-tertiary-dark/90`
- **Focus ring:** use the `-focus` variant of the same family — `ring-tertiary-focus`. Never use `ring-ring` — it is a shadcn default with no semantic meaning in this system (resolves to neutral-500 in dark mode).
- **Adding a missing focus utility:** if `ring-{family}-focus` doesn't exist yet, add `--color-{family}-focus: var(--theme-{family}-focus)` to `tailwind-theme.css` alongside the other entries for that family before using it.
