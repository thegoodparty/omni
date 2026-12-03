import { describe, expect, it } from 'vitest'
import {
  DATA_SOURCE_ROUTING_RULES,
  dataSourceRoutingRules,
} from './dataSourceRouting'

describe('dataSourceRoutingRules', () => {
  it('separates the scoped fields, CRM counts and modeled district topics', () => {
    expect(DATA_SOURCE_ROUTING_RULES).toContain('describe_people_data')
    expect(DATA_SOURCE_ROUTING_RULES).toContain('count_contacts')
    expect(DATA_SOURCE_ROUTING_RULES).toContain('get_district_issue_signals')
    expect(DATA_SOURCE_ROUTING_RULES).not.toContain('query_constituent_data')
  })

  it('names the broader Serve base without describing personal opinions', () => {
    const rules = dataSourceRoutingRules({ base: 'constituents' })
    expect(rules).toContain('whether or not they are registered to vote')
    expect(rules).toContain('not an opinion poll')
    expect(rules).not.toMatch(/\bconstituents\b|\bvoters\b/i)
  })

  it('routes Serve upload questions to the fixed aggregate', () => {
    const rules = dataSourceRoutingRules({
      base: 'constituents',
      overlayOrgSlug: 'eo-office',
    })
    expect(rules).toContain('get_uploaded_contact_counts')
    expect(rules).toContain('uploaded email addresses')
  })

  it('separates new contacts and voter count for Win', () => {
    const rules = dataSourceRoutingRules({
      base: 'voters',
      overlayOrgSlug: 'campaign',
    })
    expect(rules).toContain('newContactsCount')
    expect(rules).toContain('subtract it from count for the voter count')
  })
})
