import { describe, expect, it } from 'vitest'
import {
  DATA_SOURCE_ROUTING_RULES,
  dataSourceRoutingRules,
} from './dataSourceRouting'

describe('dataSourceRoutingRules', () => {
  it('reserves the upload count tool for a Serve overlay', () => {
    const base = { base: 'constituents' } as const
    const withOverlay = dataSourceRoutingRules({
      ...base,
      overlayOrgSlug: 'eo-office',
    })
    expect(withOverlay).toContain('get_uploaded_contact_counts')
    expect(dataSourceRoutingRules(base)).not.toContain(
      'get_uploaded_contact_counts',
    )
    expect(DATA_SOURCE_ROUTING_RULES).not.toContain(
      'get_uploaded_contact_counts',
    )
  })

  it('uses the separate new contacts count only with a Win overlay', () => {
    const withOverlay = dataSourceRoutingRules({
      base: 'voters',
      overlayOrgSlug: 'campaign',
    })
    expect(withOverlay).toContain('newContactsCount')
    expect(DATA_SOURCE_ROUTING_RULES).not.toContain('newContactsCount')
  })
})
