// Where an outreach lives is one answer per organisation type, and the two
// hubs are not interchangeable: an elected office has no campaign, so the
// campaign hub has nothing to show it and used to hand it to the marketing
// page. Every surface that links to a send's detail, or that decides which hub
// to land on, reads the answer here instead of retyping the branch
// (ENG-11900).
export const CAMPAIGN_OUTREACH_HUB = '/dashboard/outreach'
export const SERVE_OUTREACH_HUB = '/dashboard/constituent-outreach'
const DASHBOARD_HOME = '/dashboard'

// The hub itself, for a surface that lands on the hub rather than on one send.
export const outreachHubPath = (isWin: boolean): string =>
  isWin ? CAMPAIGN_OUTREACH_HUB : SERVE_OUTREACH_HUB

// A hub deep link that opens that send's own row on arrival. Both hubs read
// `?outreachId=`; an id belonging to the other org type matches no loaded row
// and opens nothing, which both hubs already tolerate.
export const outreachHubHref = (
  outreachId: number | null | undefined,
  isWin: boolean,
): string => {
  const hub = outreachHubPath(isWin)
  return outreachId ? `${hub}?outreachId=${outreachId}` : hub
}

// A campaign-less org is not "not a customer". An elected office has no
// campaign by design, so the campaign hub is the wrong destination for it
// rather than a door to the marketing site (ENG-11900). Whether a genuinely
// campaign-less Win account should still be sold the marketing pitch is a
// product question, and it is now this one line rather than a page guard.
export const noCampaignOutreachHref = (ownsElectedOffice: boolean): string =>
  ownsElectedOffice ? SERVE_OUTREACH_HUB : DASHBOARD_HOME
