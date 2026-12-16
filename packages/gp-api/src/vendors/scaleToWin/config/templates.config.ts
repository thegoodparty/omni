import { IS_PROD_DEPLOY } from '@/shared/util/appEnvironment.util'

// The send-window zones resolveSendWindowTimeZone returns
// (shared/util/sendWindowTimeZone.util.ts). Each has its own template
// campaign, whose texting hours are set to that zone.
export const SEND_WINDOW_ZONES = [
  'US/Eastern',
  'US/Central',
  'US/Mountain',
  'US/Arizona',
  'US/Pacific',
  'US/Alaska',
  'US/Hawaii',
] as const
export type SendWindowZone = (typeof SEND_WINDOW_ZONES)[number]

// The S2W sandbox's template campaigns (`{Serve-Civic Panel} TEMPLATE <zone>`,
// #1 to #7), each a never-started DRAFT with texting hours 8 AM to 9 PM in its
// zone. Dev and every non-prod process copy these. An empty id stops the row
// with `no_template_for_zone` rather than copying.
export const sandboxTemplateCampaignIdByZone: Readonly<
  Record<SendWindowZone, string>
> = {
  'US/Eastern': '01a23ea6-f7d7-7f9f-a28b-a440144fd1e8',
  'US/Central': '01a23ea7-9e32-7ce1-8db2-a22815a318ff',
  'US/Mountain': '01a23ea8-4553-7fe2-a542-c1f07674fae2',
  'US/Arizona': '01a23ea8-7dc6-7a06-b363-fc26ab98bf3e',
  'US/Pacific': '01a23ea8-ba7d-7fb0-8e25-a54496e9421e',
  'US/Alaska': '01a23ea8-f128-7a32-9445-dc3fcaec8cb3',
  'US/Hawaii': '01a23ea9-28be-74fb-a105-acf06a1cacee',
}

// The main account's templates (Good Party subaccount, #6365 to #6371), copied
// from the team's `{Serve-Civic Panel} TEMPLATE test` so they keep its response
// scripts. Same names and 8 AM to 9 PM hours as the sandbox's. Prod only.
export const prodTemplateCampaignIdByZone: Readonly<
  Record<SendWindowZone, string>
> = {
  'US/Eastern': '01a252a3-5016-75c9-abc7-dea91ed2ca51',
  'US/Central': '01a252a3-af2a-7c71-9f80-fe2e237554ae',
  'US/Mountain': '01a252a4-35e6-77a6-9dfb-79e4bf2ad305',
  'US/Arizona': '01a252a4-9579-71fd-a0ac-0f7ce1ad3606',
  'US/Pacific': '01a252a4-dd3e-70ad-afa9-b48df06dafba',
  'US/Alaska': '01a252a5-51fa-7ba8-a2b8-3a7d930484e1',
  'US/Hawaii': '01a252a5-c6d7-776a-9df2-1bdf5c1566c6',
}

// The sandbox's `{Serve} TEMPLATE <zone>` drafts, for every send that is not a
// panel wave or its confirmation. Same shape as the panel tables. An empty id
// stops the row with `no_template_for_zone` rather than copying.
export const sandboxServeTemplateCampaignIdByZone: Readonly<
  Record<SendWindowZone, string>
> = {
  'US/Eastern': '',
  'US/Central': '',
  'US/Mountain': '',
  'US/Arizona': '',
  'US/Pacific': '',
  'US/Alaska': '',
  'US/Hawaii': '',
}

// The main account's `{Serve} TEMPLATE <zone>` drafts. Prod only.
export const prodServeTemplateCampaignIdByZone: Readonly<
  Record<SendWindowZone, string>
> = {
  'US/Eastern': '',
  'US/Central': '',
  'US/Mountain': '',
  'US/Arizona': '',
  'US/Pacific': '',
  'US/Alaska': '',
  'US/Hawaii': '',
}

// Scale to Win reports a campaign's textingHoursTimezone as an IANA name.
// Kept as an explicit table: string-matching `US/Central` against
// `America/Chicago` would never match, and a near miss must stop the row.
export const textingHoursZoneBySendWindowZone: Readonly<
  Record<SendWindowZone, string>
> = {
  'US/Eastern': 'America/New_York',
  'US/Central': 'America/Chicago',
  'US/Mountain': 'America/Denver',
  'US/Arizona': 'America/Phoenix',
  'US/Pacific': 'America/Los_Angeles',
  'US/Alaska': 'America/Anchorage',
  'US/Hawaii': 'Pacific/Honolulu',
}

const isSendWindowZone = (zone: string): zone is SendWindowZone =>
  (SEND_WINDOW_ZONES as readonly string[]).includes(zone)

// Null when the zone isn't one of ours or its template id isn't set yet. Prod
// copies the main account's templates; everywhere else, the sandbox's.
export const resolveTemplateCampaignId = (
  zone: string,
  isProdDeploy: boolean = IS_PROD_DEPLOY,
): string | null => {
  if (!isSendWindowZone(zone)) return null
  const ids = isProdDeploy
    ? prodTemplateCampaignIdByZone
    : sandboxTemplateCampaignIdByZone
  return ids[zone] || null
}

// The panel resolver's twin for every other send: null when the zone isn't
// one of ours or its `{Serve}` template id isn't set yet.
export const resolveServeTemplateCampaignId = (
  zone: string,
  isProdDeploy: boolean = IS_PROD_DEPLOY,
): string | null => {
  if (!isSendWindowZone(zone)) return null
  const ids = isProdDeploy
    ? prodServeTemplateCampaignIdByZone
    : sandboxServeTemplateCampaignIdByZone
  return ids[zone] || null
}

export const expectedTextingHoursZone = (zone: string): string | null =>
  isSendWindowZone(zone) ? textingHoursZoneBySendWindowZone[zone] : null
