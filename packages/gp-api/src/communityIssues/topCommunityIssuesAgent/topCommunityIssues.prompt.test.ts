import { describe, expect, it } from 'vitest'
import { TOP_COMMUNITY_ISSUES_PROMPT } from './topCommunityIssues.prompt'

describe('community issues modeled evidence instructions', () => {
  it('uses fixed district signals instead of model-authored warehouse SQL', () => {
    expect(TOP_COMMUNITY_ISSUES_PROMPT).toContain('get_district_issue_signals')
    expect(TOP_COMMUNITY_ISSUES_PROMPT).toContain('insufficient_signal')
    expect(TOP_COMMUNITY_ISSUES_PROMPT).not.toContain('queryDatabricks')
    expect(TOP_COMMUNITY_ISSUES_PROMPT).not.toContain('mart_gp_api')
    expect(TOP_COMMUNITY_ISSUES_PROMPT).not.toMatch(/\bhs_[a-z_]+\b/)
  })
})
