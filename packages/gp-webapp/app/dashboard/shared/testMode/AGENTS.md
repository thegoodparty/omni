# testMode/

Staff-only "Test mode" sidebar item and sheet. Creates test organizations
owned by the signed-in staff member, rewrites the active one into other
product states (one family at a time), and deletes them. The API side, its
guard and every exclusion live in `gp-api/src/testMode/AGENTS.md`; read that
before changing what a preset does.

## Files

| File                   | Role                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `TestModeMenuItem.tsx` | Sidebar button, rendered in the `DashboardMenu` footer (desktop only)                                                    |
| `TestModeSheet.tsx`    | Create form (campaign or elected office, both on a real race), org list, family presets                                  |
| `useTestMode.ts`       | React Query hooks over `GET/POST/DELETE /v1/test-mode*` (including `useTestModeAccess`) and the post-mutation navigation |

## Gates

- gp-api decides who may use Test mode. The item renders only when
  `GET /v1/test-mode/access` answers `allowed: true`, and that route runs
  `TestModeGuard`'s own check (`canUseTestMode`). Do not add a client-side
  rule that can show the item when the API would refuse it: an email check
  alone showed it during an impersonation of a `@goodparty.org` account, and
  every read then 403'd (ENG-11800). The same check keeps the item hidden in
  prod: gp-api allows Test mode only on non-prod deploys.
- The email check (`@goodparty.org`) only narrows. It keeps candidates from
  sending the access read, and keeps `@test.goodparty.org` accounts out of
  the item, though `TestModeGuard` would let them through (`isInternalUser`
  covers both domains).
- `TestModeSheet` stays mounted while closed, so `useTestMode` reads
  `GET /v1/test-mode` only while the sheet is open.
- A refused read or write renders in the sheet as an alert, never as an empty
  list: `query.isError` and each mutation's `isError` have their own message.
  Starting any mutation resets all three, so the alert names the action that
  just failed, not an older one.

## Gotchas

- Keep the item in its own component, never as an `id:` entry in
  `DashboardMenu.tsx`. CI scrapes those ids into the assistants' product map,
  and Test mode is not a product feature.
- Every mutation runs a full `invalidateQueries()`. A create or delete changes
  the org list and eligibility, which `setSelectedSlug` alone does not
  refresh.
- Create reads the new slug from `data.active.slug`: the response is the
  whole `TestModeState`, not the created org.
- Create navigates to `/post-auth-redirect` (or `/serve/onboarding` for a
  not-onboarded elected office) so routing decides the landing page from the
  new org's state. Apply clears the election-result dismissal so a
  `passed_*` preset shows the result screen again.
- `data-testid`s on the org row (`test-mode-org-<slug>`) and family row
  (`test-mode-family-<family>`) are the e2e contract
  (`e2e-tests/tests/app/dashboard/test-mode/`).
