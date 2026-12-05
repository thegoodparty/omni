# `src/vendors/`

Thin wrappers around third-party SDKs. Each subdirectory is a Nest module that owns the auth + retry + error-mapping for one vendor.

- `aws/` — S3, SSM, Route53 (etc.)
- `braintrust/` — LLM eval logging
- `callhub/` — robocall / voice broadcast: caller-ID number rental, media upload, phonebooks, bulk contact import, account DNC scrub, campaign status + post-run report/CDR reads
- `clerk/` — Clerk auth (M2M token verification lives in `SessionGuard`) + team invitations (`ClerkInvitationsService`)
- `contentful/` — CMS content
- `forwardEmail/` — domain email forwarding
- `google/` — Maps, OAuth, Sheets
- `peerly/` — SMS sending
- `scaleToWin/`: Scale to Win peer texting (copy a template campaign, load contacts from a CSV, preview, start, send)
- `segment/` — analytics
- `slack/` — bot + alerts
- `stripe/` — billing
- `vercel/` — site deploys

Convention: vendor calls happen in services here. Application code injects the vendor service rather than calling the SDK directly. Wrap external calls in try/catch and throw `BadGatewayException` on failure.

Peerly's login gates every other call, so `POST /token-auth` takes the same retry policy as a normal request and a finite timeout. A refresh that fails while the current token still has time on it serves that cached token with a warn — the next call tries the refresh again — instead of failing the caller; a cold start with no token still throws, so a wrong credential keeps failing loudly (`peerlyHttp.service.ts`).

Vendor response schemas (`<vendor>/schemas/`, parsed through `shared/parseVendorResponse.ts`) require only the fields gp-api reads. Every other field is nullish with its honest type, so a vendor omitting or nulling a field nothing uses does not fire the schema-mismatch alert, while a wrong type on a field we read still does. Check a new schema against the vendor's rendered docs and against what callers actually read. The vendor mock builds its bodies from the same schemas, so make it emit the absent shapes too.

`vendorDriftProbe.service.ts` (with `vendorDriftProbe.schemas.ts`) is the nightly live-vendor drift probe: read-only calls through the real clients, parsed with the shared schemas via `parseVendorResponse(..., { mode: 'enforce' })`, Slack only on failure (`#bot-dev` on dev). It probes only vendors live where it runs: all of them on prod, the `LIVE_VENDORS` ones on dev. A new vendor read endpoint that prod traffic rarely hits belongs in its `buildProbes()` list. Never add a write endpoint, and never `retrieve_cv` (Peerly limits it to 1 call a minute). It runs daily on the `vendorDriftProbe` pg-boss schedule (`src/jobs/jobs.registry.ts`), with one attempt, since a retry would repeat the billed Geoapify call.
