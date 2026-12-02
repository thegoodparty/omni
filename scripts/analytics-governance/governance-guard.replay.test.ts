import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import {
  GitTree,
  REPO_ROOT,
  buildSnapshot,
  evaluate,
  gitRenames,
  renderMarkdown,
  type AnchorLeg,
} from './governance-guard'
import { loadVendoredAnchors } from './sem-anchors'

vi.setConfig({ testTimeout: 20_000 })

const has = (sha: string) =>
  execFileSync(
    'git',
    ['-C', REPO_ROOT, 'cat-file', '-e', `${sha}^1^{commit}`],
    {
      stdio: 'pipe',
    },
  )

const replay = (sha: string, extra: Record<string, string> = {}) => {
  has(sha)
  const { anchors, refreshed: date } = loadVendoredAnchors()
  const withLegs: Record<string, AnchorLeg[]> = {}
  for (const [metric, legs] of Object.entries(anchors))
    withLegs[metric] = [...legs]
  for (const [event, metric] of Object.entries(extra)) {
    withLegs[metric] = [...(withLegs[metric] ?? []), { event, watched: true }]
  }
  const base = buildSnapshot(new GitTree(REPO_ROOT, `${sha}^1`))
  const head = buildSnapshot(new GitTree(REPO_ROOT, sha))
  return evaluate(
    base,
    head,
    withLegs,
    date,
    gitRenames(REPO_ROOT, `${sha}^1`, sha),
  )
}

const hits = (report: ReturnType<typeof replay>, rule: string) =>
  new Set(
    report.blocks
      .filter((item) => item.rule === rule)
      .map((item) => item.event),
  )

const warnings = (report: ReturnType<typeof replay>, rule: string) =>
  new Set(
    report.warns.filter((item) => item.rule === rule).map((item) => item.event),
  )

describe('governance guard replays the breaks that motivated DATA-2432', () => {
  it('flags the TaskFlow delete and the dead listings', () => {
    const report = replay('278df5131', {
      'Voter Outreach - Campaign Completed': 'win_activated_users',
      'Voter Data - List Exported': 'win_product_output_users',
    })
    expect(
      hits(report, 'okr_call_site_lost').has(
        'Voter Outreach - Campaign Completed',
      ),
    ).toBe(true)
    expect(
      hits(report, 'okr_call_site_lost').has('Voter Data - List Exported'),
    ).toBe(true)
    expect(
      hits(report, 'dead_listing').has(
        'Schedule Text Campaign - Audience: Check Age',
      ),
    ).toBe(true)
  })

  it('flags the campaign plan events on the flag removal', () => {
    const report = replay('0dfc79022', {
      'Dashboard - Campaign Plan Viewed': 'win_active_candidates_30d',
    })
    expect(
      hits(report, 'dead_listing').has(
        'Dashboard - Campaign Plan Generation Completed',
      ),
    ).toBe(true)
    expect(
      hits(report, 'okr_call_site_lost').has(
        'Dashboard - Campaign Plan Viewed',
      ),
    ).toBe(true)
  })

  it('flags the voter-data nav click on the voter-records removal', () => {
    expect(
      hits(replay('db838077b'), 'dead_listing').has(
        'Navigation - Dashboard: Click Voter Data',
      ),
    ).toBe(true)
  })

  it('fires on the first dashboard-view break', () => {
    const report = replay('88aedb541', {
      'Dashboard - Candidate Dashboard Viewed': 'win_active_candidates_30d',
    })
    expect(
      hits(report, 'okr_call_site_lost').has(
        'Dashboard - Candidate Dashboard Viewed',
      ),
    ).toBe(true)
  })

  it('warns that the office events moved when onboarding became a redirect', () => {
    const moved = warnings(replay('d4687047d'), 'surface_moved')
    expect(moved.has('Onboarding - Office Step: Office Selected')).toBe(true)
    expect(moved.has('Onboarding - Office Step: Click Next')).toBe(false)
  })

  it('warns when Running Against came off the profile page', () => {
    expect(
      warnings(replay('93cb4a414'), 'surface_moved').has(
        'Profile - Running Against: Click Save',
      ),
    ).toBe(true)
  })

  it('blocks a changed event with no intent row (the rule this port adds)', () => {
    const report = replay('83411b1a79')
    expect(hits(report, 'missing_intent')).toEqual(
      new Set(['Outreach - Draft Resumed', 'Outreach - Draft Saved']),
    )
    expect(report.examined.changed_events).toEqual([
      'Outreach - Draft Resumed',
      'Outreach - Draft Saved',
    ])
  })

  it('asks for nothing on a PR that touches no event', () => {
    const report = replay('0bbe16a6cf')
    expect(report.examined.changed_events).toEqual([])
    expect(hits(report, 'missing_intent').size).toBe(0)
  })

  it('does not ask twice for an event a dead listing already explains', () => {
    const report = replay('278df5131', {
      'Voter Outreach - Campaign Completed': 'win_activated_users',
      'Voter Data - List Exported': 'win_product_output_users',
    })
    const explained = new Set(
      report.blocks
        .filter((item) => item.rule !== 'missing_intent')
        .map((item) => item.event),
    )
    expect(hits(report, 'missing_intent').size).toBeGreaterThan(0)
    for (const event of hits(report, 'missing_intent')) {
      expect(explained.has(event)).toBe(false)
    }
  })

  it('renders a report the CI comment shape can carry', () => {
    const markdown = renderMarkdown(replay('83411b1a79'), 60_000)
    expect(markdown.startsWith('<!-- analytics-guard -->')).toBe(true)
    expect(markdown).toContain('#### New event changed with no intent')
    expect(markdown).toContain('_Examined ')
  })
})
