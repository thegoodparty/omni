# scaleToWin

Vendor wrapper for Scale to Win (S2W), the peer-texting platform Serve texts
(civic panel waves included) go through. It copies a template campaign, loads contacts from a CSV,
previews, starts and sends. No HTTP routes of its own; the in-process mock is
`src/vendorMocks/scaleToWin/`. The caller is the `s2wPanelWaveSweep`
schedule (`src/outreach/services/s2wPanelWaveSweep.service.ts`). A 429
fails its run at once. A `ScaleToWinApiError` with no `vendorStatus` (a
timeout) or a 5xx skips that row and fails the run after the rest, both for
a pg-boss retry. Any other status stops the row for a person with reason
`<apiStep>_<code>`.

## Key files

| File                                     | Role                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `scaleToWin.module.ts`                   | Exports the campaign, contacts and key services                        |
| `config/scaleToWinBaseConfig.ts`         | Base URL, basic-auth keys and subaccount, each asserted at first use   |
| `config/sendingNumbers.config.ts`        | Sending number per organization, then per state, then a toll-free one  |
| `config/templates.config.ts`             | Template campaign per send-window zone, and each zone's IANA name      |
| `services/scaleToWinHttp.service.ts`     | Basic auth, retry, `ScaleToWinApiError`, enforce-mode response parsing |
| `services/scaleToWinCampaign.service.ts` | `copy`, `get`, `previewMessages`, `start`, `getStartJob`, `sendFull`   |
| `services/scaleToWinContacts.service.ts` | `presignedPut`, `putCsv`, `putMedia`, `csvUpload`, `getLoadJob`        |
| `services/scaleToWinKey.service.ts`      | `testKey` (`GET /test-key`: key id and scopes), `hasKeys`              |
| `schemas/`                               | Request and response Zod schemas, plus the mock's stored state         |

## Gotchas

- **Dev calls the S2W sandbox account, prod calls the main account.**
  `LIVE_VENDORS=scaleToWin` on dev makes `isVendorLive('scaleToWin')` true
  while `VENDOR_MODE` stays mock; prod is live through `VENDOR_MODE=live`.
  Previews, local runs and tests use the in-process mock and its fixed
  credentials. `S2W_API_KEY_ID`, `S2W_API_KEY_SECRET` and
  `S2W_SUBACCOUNT_ID` exist in `GP_API_DEV` (sandbox) and `GP_API_PROD`
  (main account), never on previews. A missing key throws on first use,
  never at boot. `isConfigured` says whether they would resolve; the sweep
  checks it once a run and skips the run when they would not. ADR:
  `docs/adr/2026-12-07-prod-calls-the-scale-to-win-main-account.md`.
- **Schemas follow the OpenAPI spec**
  (`https://shared.app-api.scaletowin.com/api/v1-docs`). Response schemas
  require only the fields we read and leave the rest nullish
  (`src/vendors/README.md`). Request schemas carry the spec's limits, so a
  bad body fails here, not as a 400.
- **Preview and send need the `campaigns:send` scope**, which S2W grants on
  request. The drift probe's `/test-key` check names any scope the key lacks.
- **One rate limit, 60 requests a minute, shared by the whole account.**
  Never fan calls out in parallel. 429s are retried with backoff.
- **5xx is retried on GETs only.** A POST that 5xxed may have copied a
  campaign or started a send, so it is surfaced, not repeated.
- **A POST with no body sends `{}`**, so every POST carries a JSON body.
- **Errors are `{ message, code, issues? }`.** The HTTP service maps them to
  `ScaleToWinApiError` (a 502) carrying `vendorStatus` and `code`. A 409 on
  `csv-upload` means a load or start job is already running.
- **The presigned PUT is a credential.** `putCsv` and `putMedia` send no auth
  header and no base URL, stream the body with an explicit `Content-Length`,
  and never retry (a stream cannot be replayed). Never log the URL, the
  upload token or the auth header. Recipient phone numbers go only in the CSV
  body.
- **MMS media is an `MMS_MEDIA` upload, then a token on the copy.**
  `presignedPut` takes `{ type, contentType, fileName }`; for `MMS_MEDIA` the
  schema allows only jpeg, jpg, png and gif (S2W also takes mp4 and vcard).
  `putMedia` must send the same `contentType` as `presignedPut`, or the copy
  fails with a 400. The 5 MB cap (`S2W_MMS_MEDIA_MAX_BYTES`) is checked by S2W
  only when the media is used, so the caller enforces it. Pass the token as
  `copy`'s `mediaUploadToken`; one token can back several copies. An unknown
  token is a 400 `No upload with the given token`.
  The sweep's `buildCampaign` does this for every send with an
  `Outreach.imageUrl`: it streams the object from S3 (content type and length
  from the object), validates both before presigning, and uploads fresh on
  every attempt, never caching a token. `loadContacts` then stops
  `media_missing` if the copy's `scriptVariants[0].mediaUrl` is empty.
- **Contact load and start are background jobs.** `csvUpload` and `start`
  return at once. Poll `getLoadJob` and `getStartJob` until `DONE` or
  `FAILED`, and read the skip counts from the load result.

## Known debt

- **Sending numbers are hand-maintained.** The S2W API cannot list a
  subaccount's numbers, so `sendingNumbers.config.ts` is copied from the S2W
  dashboard. A number added or released there must be changed here by hand.
  Those are the prod subaccount's numbers. Dev sets `S2W_SENDING_NUMBER` to
  the sandbox's one number (`deploy/index.ts`), which every wave then copies
  from instead.
- **Template campaign ids are hand-copied per account.**
  `templates.config.ts` holds four sets of seven drafts (28 ids): the
  `{Serve-Civic Panel} TEMPLATE <zone>` ones for panel waves and
  confirmations, and the `{Serve} TEMPLATE <zone>` ones for every other send,
  each in the sandbox and the main account. `resolveTemplateCampaignId` and
  `resolveServeTemplateCampaignId` pick by `IS_PROD_DEPLOY`. A template
  recreated in either dashboard must be changed here by hand. The `{Serve}`
  ids are empty until those drafts exist, and a non-panel send in a zone
  with an empty id stops `no_template_for_zone`.
- **The preview needs `S2W_PREVIEW_PHONE`** (a +1 number) set per
  environment. Unset, the sweep skips the preview and says so in the
  "built" notice.
- **The template GET probe is skipped until `DRIFT_PROBE_S2W_CAMPAIGN_ID` is
  set.** The `/test-key` probe runs wherever S2W is live and the keys are set
  (dev and prod) and posts failures to `#bot-dev`.
