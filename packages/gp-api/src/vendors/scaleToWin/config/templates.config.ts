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
// zone. Production gets its own ids once the main account is API-enabled. An
// empty id stops the row with `no_template_for_zone` rather than copying.
export const templateCampaignIdByZone: Readonly<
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

// Null when the zone isn't one of ours or its template id isn't set yet.
export const resolveTemplateCampaignId = (zone: string): string | null =>
  (isSendWindowZone(zone) && templateCampaignIdByZone[zone]) || null

export const expectedTextingHoursZone = (zone: string): string | null =>
  isSendWindowZone(zone) ? textingHoursZoneBySendWindowZone[zone] : null
