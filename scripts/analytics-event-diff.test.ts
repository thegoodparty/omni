import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { diffAnalyticsEvents } from './analytics-event-diff'
import historicalReplays from './analytics-event-diff-replays.json'

const replay = (commit: string) => {
  if (
    spawnSync('git', ['cat-file', '-e', `${commit}^1^{commit}`]).status !== 0
  ) {
    throw new Error(
      `Missing ${commit} or its first parent; fetch full history to run this suite`,
    )
  }
  return diffAnalyticsEvents(`${commit}^1`, commit)
}

const withGitDiff = (
  before: Record<string, string>,
  after: Record<string, string>,
) => {
  const cwd = mkdtempSync(join(tmpdir(), 'analytics-event-diff-'))
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, stdio: 'pipe' })
  try {
    git('init', '-q')
    for (const [phase, files] of [
      ['before', before],
      ['after', after],
    ] as const) {
      if (phase === 'after') {
        for (const path of Object.keys(before)) rmSync(join(cwd, path))
      }
      for (const [path, source] of Object.entries(files)) {
        mkdirSync(dirname(join(cwd, path)), { recursive: true })
        writeFileSync(join(cwd, path), source)
      }
      git('add', '-A')
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        phase,
      )
    }
    return diffAnalyticsEvents('HEAD^1', 'HEAD', cwd)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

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

describe('analytics event diff', () => {
  it('finds registry renames, call edits and added or deleted files, but ignores tests', () => {
    const registry = 'packages/gp-webapp/helpers/analyticsHelper.ts'
    const app = 'packages/gp-webapp/app'
    const definitions = (name: string) => `export const EVENTS = {
      Actions: { Rename: '${name}', Update: 'Updated' },
    } as const satisfies Record<string, object>`
    expect(
      withGitDiff(
        {
          [registry]: definitions('Old Name'),
          [`${app}/update.tsx`]: `trackEvent(EVENTS['Actions'].Update, { count: 1 })`,
          [`${app}/delete.ts`]: `trackEvent('Deleted')`,
        },
        {
          [registry]: definitions('New Name'),
          [`${app}/update.tsx`]: `trackEvent(EVENTS.Actions['Update'], { count: 2 })`,
          [`${app}/add.mts`]: `trackEvent('Added')`,
          [`${app}/fixture.test.tsx`]: `trackEvent('Not a product call')`,
        },
      ),
    ).toEqual([
      call('Added'),
      call('Deleted'),
      { surface: 'webapp', event: 'New Name', changes: ['definition'] },
      { surface: 'webapp', event: 'Old Name', changes: ['definition'] },
      call('Updated'),
    ])
  })

  it('finds changes to this.track and this.analytics.track payloads without flagging formatting', () => {
    const service = 'packages/gp-api/src/analytics/analytics.service.ts'
    const worker = 'packages/gp-api/src/worker.ts'
    expect(
      withGitDiff(
        {
          [service]: `this.track(user, 'Tracked', { answer: 1 })`,
          [worker]: `this.analytics.track(user, 'Worker', { answer: 1 })\nthis.analytics.track(user, 'Unchanged', { yes: true })`,
        },
        {
          [service]: `this.track(user, 'Tracked', { answer: 2 })`,
          [worker]: `this.analytics.track(user, 'Worker', { answer: 2 })\nthis.analytics.track(\n  user, // not part of the event\n  'Unchanged',\n  { yes: true },\n)`,
        },
      ),
    ).toEqual([
      { surface: 'api', event: 'Tracked', changes: ['call-sites'] },
      { surface: 'api', event: 'Worker', changes: ['call-sites'] },
    ])
  })
})

describe('analytics event diff against merged PRs', () => {
  it.each(historicalReplays)(
    'detects the known event changes in PR #$pr',
    ({ commit, expected, absent }) => {
      const changes = replay(commit)
      const actual = new Set(
        changes.flatMap(({ surface, event, changes }) =>
          changes.map((kind) => `${surface}:${kind}: ${event}`),
        ),
      )
      const required = Object.entries(expected).flatMap(([key, names]) =>
        (names ?? []).map((event) => `${key}: ${event}`),
      )
      expect(required.filter((entry) => !actual.has(entry))).toEqual([])
      for (const event of absent ?? []) {
        expect(changes.map((change) => change.event)).not.toContain(event)
      }
    },
    15_000,
  )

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
