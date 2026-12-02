import { describe, expect, it } from 'vitest'
import { diffAnalyticsEvents } from './analytics-event-diff'

const replay = (commit: string) => diffAnalyticsEvents(`${commit}^1`, commit)

const call = (event: string) => ({
  surface: 'webapp',
  event,
  changes: ['call-sites'],
})

const reference = (event: string) => ({
  surface: 'webapp',
  event,
  changes: ['references'],
})

describe('analytics event diff against merged PRs', () => {
  it('finds the deleted outreach calls and shared audience event in #1767', () => {
    expect(replay('278df5131')).toEqual(
      expect.arrayContaining([
        reference('Schedule Text Campaign - Audience: Check Age'),
        call('Voter Data - List Exported'),
        call('Voter Outreach - Campaign Completed'),
      ]),
    )
  })

  it('finds the removed campaign plan calls in #1640', () => {
    expect(replay('0dfc79022')).toEqual(
      expect.arrayContaining([
        call('Dashboard - Campaign Plan Generation Completed'),
        call('Dashboard - Campaign Plan Viewed'),
      ]),
    )
  })

  it('finds the removed voter data navigation call in #886', () => {
    expect(replay('db838077b')).toContainEqual(
      call('Navigation - Dashboard: Click Voter Data'),
    )
  })

  it('names exactly the changed calls when #95 deleted the legacy dashboard', () => {
    expect(replay('88aedb541')).toEqual([
      call('Dashboard - Candidate Dashboard Viewed'),
      call('Dashboard - Path to Victory: Exit Understand Path to Victory'),
      call('Dashboard - Voter Contact Dialog Viewed'),
      call('Dashboard - Voter Contact Recorded'),
      call('Voter Outreach - Campaign Completed'),
    ])
  })

  it('finds the API registry entry and indirect firing site in #3708', () => {
    expect(replay('301e0424cd')).toEqual([
      {
        surface: 'api',
        event: 'Contacts - Civic Panel Milestone Reached',
        changes: ['definition', 'references'],
      },
    ])
  })

  it('finds an API payload change with the same event name and call count', () => {
    const apiChanges = replay('612548acbd').filter(
      ({ surface }) => surface === 'api',
    )
    expect(apiChanges).toEqual([
      {
        surface: 'api',
        event: 'Account - Paid Plan Updated',
        changes: ['definition'],
      },
      {
        surface: 'api',
        event: 'pro_upgrade_complete',
        changes: ['call-sites'],
      },
    ])
  })

  it('names only the two draft events in #4183', () => {
    expect(replay('83411b1a79')).toEqual([
      call('Outreach - Draft Resumed'),
      call('Outreach - Draft Saved'),
    ])
  })

  it('ignores an unrelated change to PDF handling', () => {
    expect(replay('0bbe16a6cf')).toEqual([])
  })
})
