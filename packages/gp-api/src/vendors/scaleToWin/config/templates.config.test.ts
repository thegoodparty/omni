import { describe, expect, it } from 'vitest'
import {
  prodTemplateCampaignIdByZone,
  resolveTemplateCampaignId,
  sandboxTemplateCampaignIdByZone,
} from './templates.config'

describe('resolveTemplateCampaignId', () => {
  it("copies the main account's template on prod", () => {
    expect(resolveTemplateCampaignId('US/Central', true)).toBe(
      prodTemplateCampaignIdByZone['US/Central'],
    )
  })

  it("copies the sandbox's template everywhere else", () => {
    expect(resolveTemplateCampaignId('US/Central', false)).toBe(
      sandboxTemplateCampaignIdByZone['US/Central'],
    )
  })

  it('never shares an id between the two accounts', () => {
    const sandboxIds = new Set(Object.values(sandboxTemplateCampaignIdByZone))
    for (const id of Object.values(prodTemplateCampaignIdByZone)) {
      expect(sandboxIds.has(id)).toBe(false)
    }
  })

  it('returns null for a zone that is not a send window', () => {
    expect(resolveTemplateCampaignId('America/Chicago', true)).toBeNull()
  })
})
