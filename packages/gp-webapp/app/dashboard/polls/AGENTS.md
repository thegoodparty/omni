# app/dashboard/polls/

Custom polling. Campaigns commission AI-assisted polls of their district, pay (Stripe), and view results. Public poll-share pages live separately under `app/polls/`.

## Key files

| File | Role |
|------|------|
| `page.tsx` | Polls list — `PollsPage` + `PollsTable`. An unpaid poll draft (`status: 'draft'`) is left off; it resumes from the Serve outreach history |
| `create/` | Multi-step poll creation flow |
| `results/[outreachId]/` | Results page for a self-serve poll (an outreach row, not a legacy `Poll`). The UI lives in `outreach/v2/poll/results/`; Gather more feedback in `outreach/v2/poll/gather/`. Polls-list rows for outreach polls link here |
| `[id]/` | Poll detail + extension flows (`expand/`, `expand-payment/`, `expand-payment-success/`, `expand-review/`, `issue/`) |
| `components/` | List-page widgets (`PollPreview`, `PollImageUpload`, `StatusBadge`, scheduled-date selector) |
| `shared/components/` + `shared/hooks/` | Reused across create + detail (form fields, validation hooks) |

## Patterns

- **`[id]/expand*` are payment sub-flows**, not separate pages — a campaign extends an existing poll's reach by paying more. Each step (review → payment → success) is its own route.
- **Status badge** semantics live in `components/StatusBadge.tsx` — single source of truth for status colors / labels.
- **Image upload** pattern (`PollImageUpload`) is poll-specific; for general uploads use shared inputs from `app/shared/inputs/`.
- Stripe checkout-session redirect pattern (not Stripe Elements) — payment flows hand off to gp-api, return via `expand-payment-success`.
- **Polls own the sampling methodology, and it lives in contracts** (`outreach/SampleSizing.const.ts`): 83 target replies, a 3% default reply rate, the high-confidence bar (`isHighConfidence`, also used by gp-api's poll analysis), and the per-text price. `calculateRecommendedPollSize` wraps `recommendedSampleSize`. Priority checks size their samples from the same module, so a change there changes both.

## Gotchas

- The public poll-results page (`/polls/[slug]`) lives at `app/polls/`, NOT here. Don't conflate dashboard poll detail with the public share view.
- `shared/` here is poll-feature-shared, not app-wide shared. App-wide stuff is at `app/shared/`.
- Poll status transitions (draft → scheduled → running → complete) are gp-api-driven; the dashboard reflects state, doesn't drive it.
- **Polls blocks entirely when the org has no constituent data.** Polls is Serve-only and Serve has no Pro gate (`canUseProFeatures` is always true for an `eo-` org), so this gate is the only protection. `calculateRecommendedPollSize` was turning the missing total into `NaN` via `MAX_CONSTITUENTS_PER_RUN - undefined` — straight into the audience options and cost preview. A poll against an unknown audience can't be priced, so the product call was to block: `polls/onboarding/OnboardingPage` renders a terminal state (mirroring `NotEnoughConstituents`) and both `CreatePoll` and `ExpandPollPage` branch on `useTotalConstituentsWithCellPhone().isUnavailable`. All of them route to `/dashboard/contacts`, which already explains the problem and offers support — polls deliberately does not repeat the handoff.
- **"Unavailable" is the request's outcome, not a prediction.** There are two ways `GET /v1/contacts/stats` can fail this way and `useDistrictResolution`'s `district === null` predicate only models one: an org with no resolvable district (~74 of 1,879 Serve orgs, mostly write-in office names), **and** a district that resolves but has no `DistrictStats` row (51 of 1,665 Serve districts). Both return 400 + `VOTER_DATA_UNAVAILABLE`; only the second is invisible to the predicate, and those orgs sailed past the gate into the `NaN` flow. So `isUnavailable` is `isUnresolvable || query.isError`, and the predicate survives *only* as an `enabled` flag that skips a call we already know is doomed. Don't reintroduce a gate that branches on `isUnresolvable` alone. `districtStatsQueryOptions` sets `retry: false` for the same reason — both states are permanent for the org, so the global `retry: 2` just triples a doomed request.
- **`useTotalConstituentsWithCellPhone` returns `isUnavailable`, and you must branch on it before any `status !== 'success'` check.** Both consumers render a spinner on non-success, and a district-gated query is neither success nor error — so `enabled: false` alone spins forever. Same reason `ConfidenceAlert` gates by *not calling* `prefetchQuery`, which ignores `enabled` entirely.
- The `< 500` viability guard in `OnboardingPage` requires `statsQuery.data`, so it never fired for an unresolvable org — they fell straight through it. The district check runs before it.

## Related

- `app/polls/` — public poll-share pages.
- `app/shared/inputs/` — generic form inputs the create flow uses.
- **The results page never recomputes anything the server owns.** Confidence, the 20-response floor and theme ranking arrive from `poll-results`. It refetches every 15s only while the poll is in progress or a run is in flight (`pollRefetchInterval`). A reply is marked read only when opened, never on render.
- **Gather more feedback has no Back off review.** The expansion row is written when the official leaves "when", and an unpaid one holds the next off (gp-api answers 409), so editing the size after that would meet its own leftover.
