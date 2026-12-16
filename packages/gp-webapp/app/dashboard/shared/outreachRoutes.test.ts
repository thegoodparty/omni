import { describe, expect, it } from 'vitest'
import {
  CAMPAIGN_OUTREACH_HUB,
  SERVE_OUTREACH_HUB,
  noCampaignOutreachHref,
  outreachHubHref,
  outreachHubPath,
} from './outreachRoutes'

describe('outreachHubPath', () => {
  it('answers the campaign hub for a Win org', () => {
    expect(outreachHubPath(true)).toBe(CAMPAIGN_OUTREACH_HUB)
  })

  it('answers the Serve hub for an elected office', () => {
    expect(outreachHubPath(false)).toBe(SERVE_OUTREACH_HUB)
  })
})

describe('outreachHubHref', () => {
  it('deep-links a Win send into the campaign hub', () => {
    expect(outreachHubHref(77, true)).toBe('/dashboard/outreach?outreachId=77')
  })

  it('deep-links a Serve send into the Serve hub', () => {
    expect(outreachHubHref(77, false)).toBe(
      '/dashboard/constituent-outreach?outreachId=77',
    )
  })

  it('drops the query for a row with no send behind it', () => {
    expect(outreachHubHref(null, true)).toBe('/dashboard/outreach')
    expect(outreachHubHref(undefined, false)).toBe(
      '/dashboard/constituent-outreach',
    )
  })
})

// The campaign hub's guard ran the marketing pitch whenever the campaign
// lookup failed, which an elected office always answers (ENG-11900).
describe('noCampaignOutreachHref', () => {
  it('lands an elected office on its own hub, never the marketing page', () => {
    expect(noCampaignOutreachHref(true)).toBe(SERVE_OUTREACH_HUB)
  })

  it('lands an account that is neither on the dashboard', () => {
    expect(noCampaignOutreachHref(false)).toBe('/dashboard')
  })
})
