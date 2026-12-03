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

// PLACEHOLDERS: the template campaigns don't exist yet. They wait on Scale to
// Win giving the sandbox its sending numbers (see ../AGENTS.md). An empty id
// stops the row with `no_template_for_zone` rather than copying anything.
export const templateCampaignIdByZone: Readonly<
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

// Null when the zone isn't one of ours or its template id isn't set yet.
export const resolveTemplateCampaignId = (zone: string): string | null =>
  (isSendWindowZone(zone) && templateCampaignIdByZone[zone]) || null

export const expectedTextingHoursZone = (zone: string): string | null =>
  isSendWindowZone(zone) ? textingHoursZoneBySendWindowZone[zone] : null
