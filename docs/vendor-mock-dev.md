# Dev environment: simulated vendors

Dev uses mock vendors. No traffic reaches Peerly, CallHub, Geoapify, Vercel,
Route53 or SES.

Scale to Win is the exception. Dev calls the S2W sandbox account, because
the main account has no API access yet. `LIVE_VENDORS=scaleToWin` on the dev
task definition turns that one vendor live while `VENDOR_MODE` stays mock, so
vendor crons keep running. gp-api reads `LIVE_VENDORS` on dev only, and only
`GP_API_DEV` holds the sandbox keys, so previews, local runs and tests use the
Scale to Win mock.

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

## Rolling back to live vendors

Set `VENDOR_MODE=live` on the dev ECS task definition (one-line change in
`packages/gp-api/deploy/index.ts`). This restores real-vendor traffic on dev
with no other code change. Ask in `#engineering` or `#cs-internal` if you
need it done urgently.
