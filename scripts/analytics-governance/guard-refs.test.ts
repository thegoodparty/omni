import { describe, expect, it } from 'vitest'
import { extractRefs, stripComments } from './guard-refs'

const keyPaths = (source: string) =>
  Object.fromEntries(extractRefs(source).keyPaths)
// A Python Counter answers 0 for a missing key, so an absent entry and a zero read alike.
const count = (source: string, key: string) =>
  extractRefs(source).keyPaths.get(key) ?? 0
const literals = (source: string) =>
  Object.fromEntries(extractRefs(source).literals)

describe('guard refs', () => {
  it('counts a plain key path and a quoted name', () => {
    const refs = extractRefs(
      "trackEvent(EVENTS.Outreach.CampaignScheduled)\nfire('Door Knocking - Door Logged')",
    )
    expect(refs.keyPaths.get('EVENTS.Outreach.CampaignScheduled')).toBe(1)
    expect(refs.literals.get('Door Knocking - Door Logged')).toBe(1)
  })

  it('counts a key path wrapped across lines', () => {
    expect(
      keyPaths('trackEvent(\n  EVENTS.Dashboard\n    .CampaignPlan.Viewed,\n)'),
    ).toEqual({ 'EVENTS.Dashboard.CampaignPlan.Viewed': 1 })
  })

  it('counts optional chaining', () => {
    expect(keyPaths('x(EVENTS?.Outreach?.Done)')).toEqual({
      'EVENTS.Outreach.Done': 1,
    })
  })

  it('does not treat a commented-out call as a call site', () => {
    const refs = extractRefs(
      "// trackEvent(EVENTS.A.B)\n/* trackEvent('Old - Event') */",
    )
    expect(refs.keyPaths.size).toBe(0)
    expect(refs.literals.has('Old - Event')).toBe(false)
  })

  it('keeps a // inside a string', () => {
    expect(stripComments("fire('https://goodparty.org/x')")).toBe(
      "fire('https://goodparty.org/x')",
    )
  })

  it('resolves a namespace alias member and not its declaration', () => {
    const source =
      'const planEvents = EVENTS.Dashboard.CampaignPlan\ntrackEvent(planEvents.Viewed)'
    expect(keyPaths(source)).toEqual({
      'EVENTS.Dashboard.CampaignPlan.Viewed': 1,
    })
    expect(count(source, 'EVENTS.Dashboard.CampaignPlan')).toBe(0)
  })

  it('resolves destructured names and does not count the declaration', () => {
    const source =
      'const { Viewed, Shared: share } = EVENTS.Dashboard.CampaignPlan\ntrackEvent(share)'
    expect(keyPaths(source)).toEqual({
      'EVENTS.Dashboard.CampaignPlan.Shared': 1,
    })
    expect(count(source, 'EVENTS.Dashboard.CampaignPlan.Viewed')).toBe(0)
  })

  it('resolves optional chaining in an alias declaration', () => {
    const source =
      'const planEvents = EVENTS?.Dashboard?.CampaignPlan\ntrackEvent(planEvents.Viewed)'
    expect(keyPaths(source)).toEqual({
      'EVENTS.Dashboard.CampaignPlan.Viewed': 1,
    })
    expect(count(source, 'EVENTS.Dashboard.CampaignPlan')).toBe(0)
  })

  it('collects imports', () => {
    const source =
      "import A from './a'\nimport { b } from '@/helpers/b'\nconst c = await import('../c')"
    expect(extractRefs(source).imports).toEqual(['./a', '@/helpers/b', '../c'])
  })

  it('ignores a literal too short or too long to be an event name', () => {
    expect(literals("x('ab')")).toEqual({})
    expect(Object.keys(literals(`x('${'y'.repeat(161)}')`))).toEqual([])
    expect(Object.keys(literals(`x('${'y'.repeat(160)}')`))).toHaveLength(1)
  })

  it('counts code points, not UTF-16 units, when bounding a literal', () => {
    // '🇺🇸' is two code points but eight UTF-16 units; the bound is on code points.
    expect(literals("x('🇺🇸')")).toEqual({})
  })

  it('does not count a literal whose quote spans a line continuation', () => {
    expect(literals("x('a \\\nb')")).toEqual({})
  })

  it('reads a template literal with a line continuation as one token', () => {
    const source = 'const a = `one \\\ntwo`\nfire(EVENTS.A.B)'
    expect(keyPaths(source)).toEqual({ 'EVENTS.A.B': 1 })
  })
})
