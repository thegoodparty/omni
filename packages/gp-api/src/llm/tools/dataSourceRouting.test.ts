import { describe, expect, it } from 'vitest'
import {
  DATA_SOURCE_ROUTING_RULES,
  dataSourceRoutingRules,
} from './dataSourceRouting'

describe('dataSourceRoutingRules', () => {
  it('reserves the upload count tool for a Serve overlay with uploads', () => {
    const base = { base: 'constituents' } as const
    const withOverlay = dataSourceRoutingRules({
      ...base,
      overlayOrgSlug: 'eo-office',
      overlayUploads: true,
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
      overlayUploads: true,
    })
    expect(withOverlay).toContain('newContactsCount')
    expect(DATA_SOURCE_ROUTING_RULES).not.toContain('newContactsCount')
    // The Win people read joins those imports but has no column to tell them
    // apart, so the rule must forbid reading its count as a voter count.
    expect(withOverlay).toContain(
      'Never report a query_people_data count as a count of voters',
    )
    expect(DATA_SOURCE_ROUTING_RULES).not.toContain('query_people_data count')
  })

  // The resident layer and the import overlay are separate flags, so the
  // rules have to be told which one this read has.
  it('never claims uploads an office does not read', () => {
    const residentsOnly = dataSourceRoutingRules({
      base: 'constituents',
      overlayOrgSlug: 'eo-office',
      residentLayer: true,
    })
    expect(residentsOnly).not.toContain('get_uploaded_contact_counts')
    expect(residentsOnly).not.toContain('newContactsCount')
    expect(residentsOnly).not.toContain('imported contacts')
  })

  it('names the resident sign-up only when the layer joins it', () => {
    const withResidents = dataSourceRoutingRules({
      base: 'constituents',
      overlayOrgSlug: 'eo-office',
      residentLayer: true,
    })
    expect(withResidents).toContain('residentSignup')
    expect(dataSourceRoutingRules({ base: 'constituents' })).not.toContain(
      'residentSignup',
    )
  })
})
