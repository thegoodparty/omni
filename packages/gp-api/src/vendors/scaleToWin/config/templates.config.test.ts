import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  prodServeTemplateCampaignIdByZone,
  prodTemplateCampaignIdByZone,
  resolveServeTemplateCampaignId,
  resolveTemplateCampaignId,
  sandboxServeTemplateCampaignIdByZone,
  sandboxTemplateCampaignIdByZone,
  SEND_WINDOW_ZONES,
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

describe('resolveServeTemplateCampaignId', () => {
  const sandboxBefore = { ...sandboxServeTemplateCampaignIdByZone }
  const prodBefore = { ...prodServeTemplateCampaignIdByZone }

  beforeEach(() => {
    Object.assign(sandboxServeTemplateCampaignIdByZone, {
      'US/Central': 'sandbox-serve-central',
      'US/Pacific': '',
    })
    Object.assign(prodServeTemplateCampaignIdByZone, {
      'US/Central': 'prod-serve-central',
    })
  })

  afterEach(() => {
    Object.assign(sandboxServeTemplateCampaignIdByZone, sandboxBefore)
    Object.assign(prodServeTemplateCampaignIdByZone, prodBefore)
  })

  it("copies the main account's {Serve} template on prod", () => {
    expect(resolveServeTemplateCampaignId('US/Central', true)).toBe(
      'prod-serve-central',
    )
  })

  it("copies the sandbox's {Serve} template everywhere else", () => {
    expect(resolveServeTemplateCampaignId('US/Central', false)).toBe(
      'sandbox-serve-central',
    )
  })

  it('does not read the panel tables', () => {
    expect(resolveServeTemplateCampaignId('US/Central', false)).not.toBe(
      resolveTemplateCampaignId('US/Central', false),
    )
  })

  it('returns null for a zone whose {Serve} id is empty', () => {
    expect(resolveServeTemplateCampaignId('US/Pacific', false)).toBeNull()
  })

  it('returns null for a zone that is not a send window', () => {
    expect(resolveServeTemplateCampaignId('America/Chicago', true)).toBeNull()
  })
})

describe('the {Serve} template tables', () => {
  it('cover every send window zone', () => {
    for (const zone of SEND_WINDOW_ZONES) {
      expect(sandboxServeTemplateCampaignIdByZone).toHaveProperty(zone)
      expect(prodServeTemplateCampaignIdByZone).toHaveProperty(zone)
    }
  })

  it('resolve a non-empty id for every zone in both environments', () => {
    for (const zone of SEND_WINDOW_ZONES) {
      expect(resolveServeTemplateCampaignId(zone, true)).toBeTruthy()
      expect(resolveServeTemplateCampaignId(zone, false)).toBeTruthy()
    }
  })

  it('never repeat an id across the four template tables', () => {
    const ids = [
      sandboxTemplateCampaignIdByZone,
      prodTemplateCampaignIdByZone,
      sandboxServeTemplateCampaignIdByZone,
      prodServeTemplateCampaignIdByZone,
    ].flatMap((table) => Object.values(table))
    expect(ids).toHaveLength(SEND_WINDOW_ZONES.length * 4)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
