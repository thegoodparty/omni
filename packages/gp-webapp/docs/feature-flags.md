# Feature Flags

Feature flags are powered by **Amplitude Experiment**, resolved **server-side by gp-api**. gp-api evaluates Amplitude server-to-server; gp-webapp embeds the result in the SSR render (the "seed") and the client provider (`app/shared/experiments/FeatureFlagsProvider.tsx`) reads from it and exposes hooks. **The browser never calls Amplitude for flag resolution** — so an ad blocker or blocked network can't affect which gated surfaces render. On an identity change the provider re-resolves through the same-origin `GET /api/feature-flags` (which wraps the server resolver `getFlagVariants`), never Amplitude directly.

## Hooks

```ts
import {
  useFeatureFlags,
  useFlagOn,
} from '@shared/experiments/FeatureFlagsProvider'

// Boolean check — most common use case
const { ready, on } = useFlagOn('my-feature-key')
if (!ready) return <Spinner />
return on ? <NewUI /> : <OldUI />

// Full variant (e.g. multi-arm experiment)
const { ready, variant } = useFeatureFlags()
const v = variant('my-feature-key')
// v.value: undefined | 'control' | 'treatment-a' | ...
```

`useFlagOn(key)` is the right default. Reach for `useFeatureFlags` only when you need the variant payload, all flags at once, or to fire an explicit `exposure()`.

## Components

### `FeatureFlagGuard`

Redirects away from a route if the flag is off. Use as a route-level wrapper:

```tsx
import FeatureFlagGuard from '@shared/experiments/FeatureFlagGuard'

export default function Page() {
  return (
    <FeatureFlagGuard flagKey="my-feature-key" redirectTo="/dashboard">
      <MyFeature />
    </FeatureFlagGuard>
  )
}
```

While the flag is loading, the guard renders a centered spinner. While the flag is off, it returns `null` and triggers a `router.replace`.

## Per-flag wrapper hooks

When a flag is read in many places, wrap it once and export a named hook so the key is centralized. Example: `app/shared/experiments/serveSmsFlag.ts`:

```ts
export const SERVE_SMS_FLAG_KEY = 'serve-sms-outreach'

export const useServeSmsFlag = (trackExposure = true) => {
  const { ready, on } = useFlagOn(SERVE_SMS_FLAG_KEY, { trackExposure })
  return { ready, enabled: on }
}
```

This keeps the key out of feature code and gives you one place to remove the flag when the experiment ends.

## Resolution and re-resolution

The SSR seed is resolved for the authenticated user by gp-api. Client-side, the provider re-resolves through `/api/feature-flags` when the identity changes — keyed on the user's segment-relevant traits (`helpers/buildUserTraits.ts`: email / name / phone / zip) plus id, so a same-session trait edit re-evaluates, not just a login/logout. It does **not** call Amplitude.

**Anonymous visitors get no flags — every flag reads `off` and the client makes no resolution call.** This is by design: the client never talks to Amplitude, and gp-api only resolves for an authenticated user. A flag that must be on for a logged-out / marketing page therefore will not work through this provider — resolve it another way.

## Org-scoped flags

A few flags roll out by organization, not by person: gp-api's `ORGANIZATION_FLAGS` (`packages/gp-api/src/features/services/features.service.ts`): `issue-capture`, `serve-import-contacts`, `win-sms-auto-review` and `win-sms-auto-approve`. Amplitude buckets by user id, so a percentage rollout read per person would split a candidate from their own volunteers. For these, `GET /v1/experiment/variants` returns the value the org's owner gets, for the org the `organization-slug` cookie names (sent as `X-Organization-Slug`). A cookie naming an org the user is not in reads as no org, and the user's own value stands.

A public page has no requester to bucket. The resident sign-up
(`/join/<officeSlug>`) never reads a flag in the browser: gp-api evaluates
`serve-civic-panel-sign-up` for the office's OWNER inside
`packages/gp-api/src/residentJoin/services/residentJoin.service.ts`, and the
page renders only what that lookup returns. It is not in
`ORGANIZATION_FLAGS`, because nothing in the webapp's provider ever asks for
it. `/join` is also the only public resident prefix: `/resident` (the setup
step and the shell) is authenticated by default, see
`app/shared/auth/publicPaths.ts`.

Nothing changes at the call site: `useFlagOn`, the wrapper hooks and `getFlagVariants` already read the org's value, and the override cookie still wins. The provider resolves once per identity and sits above `OrganizationProvider`, so `OrganizationProvider` calls `refresh()` whenever the active org changes (the switcher, the volunteer sidebar's campaign list, the stale-cookie repair). On gp-api, a route gated on one of these flags passes the org's owner to `isFeatureEnabled`, never the requester.

## E2E overrides

Because the browser never fetches Amplitude, an e2e test can't stub a variant. Instead `getFlagVariants` merges an `e2e-flag-overrides` cookie over gp-api's result (`app/shared/experiments/flagOverrides.ts`), so a test can force a flag deterministically. The Playwright helper sets it via `setFlagOverrides(page, { 'issue-capture': 'off' })` (`e2e-tests/src/helpers/campaignStory.helper.ts`).

It's honored on every environment **except production** (`process.env.VERCEL_ENV === 'production'` — Vercel's reserved runtime var, not the unreliable `NEXT_PUBLIC_VERCEL_TARGET_ENV`), read only from a cookie, and schema-validated. Flags gate UX, not authz, so the off-prod blast radius is the requester's own gated UI.

## Server-side flags

The **provider and its hooks are client-only**, so a server component can't call `useFlagOn`. It can, however, call the same resolver that produces the SSR seed: `await getFlagVariants()` returns the variant map (or `null` for an anonymous request or a gp-api failure, in which case every flag reads off). That is the way to gate a route without rendering it at all:

```tsx
// app/dashboard/<feature>/layout.tsx — server component
const variants = await getFlagVariants()
if (variants?.[MY_FLAG_KEY]?.value === 'on') {
  redirect('/somewhere-else')
}
```

Reach for this when the gated surface must not render or fetch — `dashboard/priorities/layout.tsx` redirects a flag-off user away before the priorities and community-issues reads under it run. It costs one extra gp-api call per request, and it emits no `$exposure` (exposure is a client-side analytics event), which is correct for a surface that isn't the experiment's treatment. For the ordinary case — flag off means "don't show this route" — the client `FeatureFlagGuard` is still simpler and free.

## Adding a new flag

1. Create the flag in Amplitude Experiment with a stable key (kebab-case, e.g. `outreach-bulk-send`).
2. If the key is read in more than one component, add a wrapper hook under `app/shared/experiments/`.
3. Use `useFlagOn(key)` (or your wrapper) at the call site.
4. **Removing the flag** (or defaulting it on): delete the wrapper hook + key
   constant, then grep for stragglers. Before merging, run the `@dev-only`
   merge-gate suite against dev with the flag forced via the override cookie
   (`setFlagOverrides`, see E2E overrides above) — those specs never run on
   PRs and pre-merge dev still runs the old code, so this is the only
   pre-merge way to see them against the post-merge state. Skipping this is
   how PR #1773 turned the release train red for two days (ENG-11106):

   ```bash
   cd packages/gp-webapp/e2e-tests
   BASE_URL=https://dev.goodparty.org npx playwright test \
     --config="$PWD/playwright.config.ts" --grep @dev-only --retries=0
   ```

   (with the flag override wired into the affected specs' setup, or the flag
   temporarily targeted on for `@test.goodparty.org` users in dev Amplitude).

## Anti-patterns

- Don't read flags during render without the `ready` check — variant defaults to `undefined` while loading and you'll flash the wrong branch.
- Don't keep flags around forever. Once an experiment ships, delete the gate.
- Don't gate critical security checks behind a feature flag — gate the UX, but enforce auth/permission in `app/dashboard/shared/candidateAccess.ts` (client) / `serveAccess.ts` (server) and at gp-api.

## Related

- `app/shared/experiments/FeatureFlagsProvider.tsx` — provider + hooks.
- `app/shared/experiments/FeatureFlagGuard.tsx` — route-level guard.
- `app/shared/experiments/getFlagVariants.ts` — server resolver (SSR seed).
- `app/api/feature-flags/route.ts` — same-origin endpoint the client refreshes through.
- `helpers/buildUserTraits.ts` — segment traits keying client re-resolution.
