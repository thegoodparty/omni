# `src/features/`

Feature-flag service. Wraps Amplitude Experiment for runtime feature toggles.

`services/features.service.ts` is the public surface. Inject it; ask it whether a flag is on for a user. Don't read `process.env` for feature toggles — go through this service so flags can be changed without redeploys.

gp-api evaluates through its own `gp-api` server deployment in each Amplitude project, keyed by `AMPLITUDE_EXPERIMENT_DEPLOYMENT_KEY`. A flag serves here only when that deployment is attached to it; the `amplitude-flag` skill resolves the deployment by label and attaches it at create time, and `scripts/check-amplitude-flag-deployments.ts` audits active flags. A configured key that returns an empty variant map logs a warning naming the user and the deployment-attachment check, because an emptied map reads as every flag off.

## Flags that roll out by organization

`ORGANIZATION_FLAGS` (`issue-capture`, `serve-import-contacts`, `win-sms-auto-review`, `win-sms-auto-approve`) follow the org, not the person. Amplitude buckets by user id, so a percentage or cohort rollout read per person would split a candidate from their own volunteers. Two rules keep them consistent:

- A route gated on one passes the org's owner, `isFeatureEnabled({ user: organization.ownerId, feature })`, never the requester (`constituentFeedback.controller.ts`).
- `GET /v1/experiment/variants` takes the request's org (`@UseOrganization({ continueIfNotFound: true })`, `@AllowVolunteer()`), and `getAllVariants(user, organization)` returns these flags from the owner's evaluation and every other flag from the user's. A slug the user is no member of reads as no org — which includes a civic panel member, who holds no organization membership row, so a panel office reads as no org here and every flag in the session keeps its own value. A failed owner evaluation leaves the flag out, which reads off. The webapp re-resolves on an org switch (gp-webapp `docs/feature-flags.md`, Org-scoped flags).

Adding a flag to the set changes who it is evaluated for on every surface at once, so add it before its first rollout, not during one.

A third case is the same rule with no route to carry it: a flag a PUBLIC page
reads has no requester identity to bucket. `serve-civic-panel-sign-up` (the
resident sign-up page) is read for the office's owner inside
`src/residentJoin/services/residentJoin.service.ts`, and a logged-out visitor
is never passed to `isFeatureEnabled` at all.
