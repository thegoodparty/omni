# Dev environment: simulated vendors

Dev uses mock vendors. No traffic reaches Peerly, CallHub, Geoapify, Vercel,
Route53 or SES.

Scale to Win is the exception. Dev calls the S2W sandbox account, because
the main account has no API access yet. `LIVE_VENDORS=scaleToWin` on the dev
task definition turns that one vendor live while `VENDOR_MODE` stays mock, so
vendor crons keep running. gp-api reads `LIVE_VENDORS` on dev only, and only
`GP_API_DEV` holds the sandbox keys, so previews, local runs and tests use the
Scale to Win mock. A Docker-built dev or preview cannot boot in global live
mode (see "Turning one vendor live" below).

## Auto-progress timings

| Event | Delay |
|---|---|
| CV approval | 2 minutes after submission |
| Use case activation | 5 minutes after CV approves |
| Domain order completion | 30 seconds |
| SMS PIN | Always `123456` |

A domain name starting with `taken-` reports as unavailable.

The Scale to Win mock serves previews, local runs and tests. A contact load
finishes as soon as it starts, with every uploaded row counted as loaded.
Tests set other counts or a campaign status through
`VendorMockRecordService.setScaleToWinLoadResult` and
`setScaleToWinCampaignStatus`.

## Starting a test campaign

Campaigns and vendor records created before the cutover (2026-10-21) point at
real vendor IDs the mocks don't know. Those records 404 against the mock.
Start a fresh test campaign after the switch.

## Turning one vendor live

`LIVE_VENDORS` is the only way a deployed dev reaches a real vendor, and it
names one vendor at a time. It is read on dev only, so previews and local runs
stay fully mocked, and a name it does not know fails the boot.

A Docker-built dev or preview refuses to start with `VENDOR_MODE=live`, and dev
refuses `peerly`, `vercel` or `route53` in `LIVE_VENDORS`: those three spend
money, and a preview runs any open pull request's code. A preview ignores
`LIVE_VENDORS` entirely, so it has no live vendor at all. The check is
`assertVendorModeBoot` in `shared/util/appEnvironment.util.ts`, called from
`main.ts` before the server listens. The Scale to Win sandbox, CallHub,
Geoapify and SES can still go live on dev that way. Decision and the
alternatives rejected: `docs/adr/2026-12-02-docker-built-dev-refuses-live-vendors.md`.

A local process is not a deploy (that check keys on `NODE_ENV=production`,
which only the Docker build pins), so `OTEL_SERVICE_ENVIRONMENT=dev
VENDOR_MODE=live` still works locally — `scripts/email-dev-e2e.ts` runs
against real dev SES that way, and a local server with the same env starts
too.
