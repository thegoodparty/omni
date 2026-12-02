import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { load } from 'js-yaml'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_FILE,
  Refused,
  addEvent,
  dismiss,
  insertRow,
  keep,
  main,
  removeEvent,
  writeChecked,
} from './monitored-events-edit'
import { loadVendoredAnchors } from './sem-anchors'

const PYTHON_DIR = resolve(__dirname, '../../packages/runbooks/scripts/python')

const FIXTURE = `# header banner that a YAML dumper would strip
watched_families:
  - win_onboarding

events:
  # ---- Win · onboarding ----
  - {event: "Sign Up Clicked", product: win, family: win_onboarding, floor: null, owner: TBD}
  # ---- Serve ----
  - {event: "Serve Onboarding - Welcome Viewed", product: serve, family: serve, floor: null, owner: TBD}

# behaviors banner
behaviors:
  - id: voter_file_exported
    surfaces:
      - path: app/x.tsx
        label: export
        instrumented_by: "Voter File - Exported"

# dismissed banner
dismissed:
  - {event: "Briefing Assistant - Attachment Clicked", reason: "micro-interaction", date: "2026-08-06"}

# intents banner
intents:
`

let dir: string
let path: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'monitored-events-edit-'))
  path = join(dir, 'monitored_events.yaml')
  writeFileSync(path, FIXTURE)
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const doc = () => load(readFileSync(path, 'utf8')) as Record<string, any>
const text = () => readFileSync(path, 'utf8')

describe('add-event', () => {
  it('appends a proposal-shaped row and keeps the comments', () => {
    expect(
      main([
        '--file',
        path,
        'add-event',
        '--event',
        'Pro Upgrade - Done',
        '--family',
        'win_pro_upgrade',
      ]),
    ).toBe(0)
    expect(text()).toContain('# header banner')
    expect(text()).toContain('# ---- Serve ----')
    expect(doc().events.at(-1)).toEqual({
      event: 'Pro Upgrade - Done',
      product: 'win',
      family: 'win_pro_upgrade',
      floor: null,
      owner: 'TBD',
    })
    // Lands at the end of events:, not after the next section's banner.
    expect(text().indexOf('Pro Upgrade - Done')).toBeLessThan(
      text().indexOf('# behaviors banner'),
    )
  })

  it('is a no-op the second time', () => {
    for (let i = 0; i < 2; i += 1) {
      addEvent(path, 'Sign Up Clicked', 'win_onboarding')
    }
    expect(
      (doc().events as { event: string }[]).filter(
        (r) => r.event === 'Sign Up Clicked',
      ),
    ).toHaveLength(1)
    expect(addEvent(path, 'Sign Up Clicked', 'win_onboarding')).toContain(
      'skipped',
    )
  })

  it('skips a behavior instrument', () => {
    const before = text()
    expect(addEvent(path, 'Voter File - Exported', 'win_voter_data')).toMatch(
      /^skipped/,
    )
    expect(text()).toBe(before)
  })

  it('does not let a page_path surface claim the bare event', () => {
    // The monitor watches it as "Viewed[path=/dashboard]", not site-wide "Viewed".
    const p = join(dir, 'm.yaml')
    writeFileSync(
      p,
      'events:\n  - {event: "A", product: win, family: f, floor: null, owner: TBD}\n' +
        'behaviors:\n  - id: b\n    surfaces:\n      - path: x.tsx\n' +
        '        instrumented_by: Viewed\n        page_path: /dashboard\n',
    )
    expect(addEvent(p, 'Viewed', 'win_dashboard')).toMatch(/^added/)
    expect(addEvent(p, 'Viewed[path=/dashboard]', 'win_dashboard')).toMatch(
      /^skipped/,
    )
  })

  it('quotes a name that carries quotes', () => {
    addEvent(path, 'Poll - "Quick" Sent', 'serve')
    expect(doc().events.at(-1).event).toBe('Poll - "Quick" Sent')
  })
})

describe('dismiss', () => {
  it('keeps membership per metric', () => {
    dismiss(path, {
      event: 'Robocall - Scheduled',
      metric: 'win_activated_users',
      reason: 'draft "create", not pay',
      date: '2026-11-30',
    })
    dismiss(path, {
      event: 'Robocall - Scheduled',
      metric: 'win_activated_users',
      reason: 'again',
      date: '2026-11-30',
    })
    expect(
      (doc().dismissed as Record<string, unknown>[]).filter(
        (r) => r.event === 'Robocall - Scheduled',
      ),
    ).toEqual([
      {
        metric: 'win_activated_users',
        event: 'Robocall - Scheduled',
        reason: 'draft "create", not pay',
        date: '2026-11-30',
      },
    ])
    // The same event without a metric is a different (Queue B) dismissal.
    dismiss(path, {
      event: 'Robocall - Scheduled',
      reason: 'noise',
      date: '2026-11-30',
    })
    expect(
      (doc().dismissed as Record<string, unknown>[]).filter(
        (r) => r.event === 'Robocall - Scheduled',
      ),
    ).toHaveLength(2)
  })

  it('writes into a placeholder list', () => {
    const p = join(dir, 'm.yaml')
    writeFileSync(
      p,
      'events:\n  - {event: "A", product: win, family: f, floor: null, owner: TBD}\n' +
        'dismissed: []\n\n# next\nintents:\n',
    )
    dismiss(p, { event: 'B', reason: 'r', date: '2026-11-30' })
    expect(
      (load(readFileSync(p, 'utf8')) as Record<string, any>).dismissed,
    ).toEqual([{ event: 'B', reason: 'r', date: '2026-11-30' }])
    expect(readFileSync(p, 'utf8')).toContain('# next')
  })
})

describe('keep', () => {
  it('creates the section once', () => {
    keep(path, {
      event: 'Old Event',
      reason: 'still wanted',
      date: '2026-11-30',
    })
    keep(path, {
      event: 'Old Event',
      reason: 'still wanted',
      date: '2026-11-30',
    })
    expect(doc().kept).toEqual([
      { event: 'Old Event', reason: 'still wanted', date: '2026-11-30' },
    ])
  })
})

describe('remove-event', () => {
  it('deletes one row only', () => {
    removeEvent(path, 'Sign Up Clicked', new Set())
    expect((doc().events as { event: string }[]).map((r) => r.event)).toEqual([
      'Serve Onboarding - Welcome Viewed',
    ])
    expect(doc().behaviors[0].id).toBe('voter_file_exported')
    expect(text()).toContain('# ---- Win · onboarding ----')
    expect(removeEvent(path, 'Sign Up Clicked', new Set())).toMatch(/^skipped/)
  })

  it('refuses an OKR leg', () => {
    const before = text()
    expect(() =>
      removeEvent(path, 'Sign Up Clicked', new Set(['Sign Up Clicked'])),
    ).toThrow(Refused)
    expect(text()).toBe(before)
  })

  it('reads OKR legs from the committed semantic layer', () => {
    const { anchors } = loadVendoredAnchors()
    const leg = Object.values(anchors).flatMap((legs) => legs)[0].event
    const p = join(dir, 'm.yaml')
    writeFileSync(
      p,
      `events:\n  - {event: ${JSON.stringify(leg)}, product: win, family: f, ` +
        'floor: null, owner: TBD}\n',
    )
    expect(() => removeEvent(p, leg)).toThrow(Refused)
  })

  it('refuses a row split across lines', () => {
    const p = join(dir, 'm.yaml')
    writeFileSync(
      p,
      'events:\n  - {event: "A", product: win,\n' +
        '     family: f, floor: null, owner: TBD}\n',
    )
    expect(() => removeEvent(p, 'A', new Set())).toThrow(Refused)
  })
})

describe('write safety', () => {
  it('round-trips the committed registry through every command', () => {
    const p = join(dir, 'monitored_events.yaml')
    writeFileSync(
      p,
      readFileSync(join(PYTHON_DIR, 'monitored_events.yaml'), 'utf8'),
    )
    const before = load(readFileSync(p, 'utf8')) as Record<string, any>
    addEvent(p, 'Zz Test - Event', 'serve')
    dismiss(p, { event: 'Zz Dismissed', reason: 'r', date: '2026-11-30' })
    keep(p, { event: 'Zz Kept', reason: 'r', date: '2026-11-30' })
    removeEvent(p, 'Zz Test - Event', new Set())
    const after = load(readFileSync(p, 'utf8')) as Record<string, any>
    expect(after.events).toEqual(before.events)
    expect(after.dismissed.at(-1).event).toBe('Zz Dismissed')
    const strip = (d: Record<string, any>) =>
      Object.fromEntries(
        Object.entries(d).filter(([k]) => k !== 'dismissed' && k !== 'kept'),
      )
    expect(strip(after)).toEqual(strip(before))
    // The committed file's comments and banners survive the round trip.
    expect(readFileSync(p, 'utf8')).toContain(
      '# ---- Win · onboarding funnel ----',
    )
  })

  it('refuses a write that touches another section', () => {
    const before = text()
    const beforeDoc = load(before) as Record<string, any>
    const tampered = insertRow(
      before,
      'dismissed',
      '  - {event: "X", reason: "r", date: "2026-11-30"}',
    ).replace('  - win_onboarding\n', '  - serve\n')
    expect(() =>
      writeChecked(path, beforeDoc, tampered, 'dismissed', 1),
    ).toThrow(/changed a section other than/)
    expect(text()).toBe(before)
  })

  it('refuses a write that does not change the target section by the expected rows', () => {
    const before = text()
    expect(() =>
      writeChecked(
        path,
        load(before) as Record<string, any>,
        before,
        'dismissed',
        1,
      ),
    ).toThrow(/exactly 1 row/)
    expect(text()).toBe(before)
  })
})

describe('CLI shape', () => {
  it('defaults the file to the committed watchlist', () => {
    expect(DEFAULT_FILE).toBe(join(PYTHON_DIR, 'monitored_events.yaml'))
  })

  it('exits 2 on a refusal and prints the reason', () => {
    const p = join(dir, 'm.yaml')
    writeFileSync(
      p,
      'events:\n  - {event: "A", product: win,\n     family: f, floor: null, owner: TBD}\n',
    )
    expect(main(['--file', p, 'remove-event', '--event', 'A'])).toBe(2)
  })

  it('exits 2 on a missing required argument', () => {
    expect(main(['--file', path, 'add-event', '--event', 'X'])).toBe(2)
    expect(main(['--file', path])).toBe(2)
    expect(main(['--file', path, 'nope', '--event', 'X'])).toBe(2)
  })

  it('exits 0 on a write and on an already-present skip', () => {
    const run = (argv: string[]) => main(['--file', path, ...argv])
    expect(run(['add-event', '--event', 'Zz', '--family', 'serve'])).toBe(0)
    expect(run(['add-event', '--event', 'Zz', '--family', 'serve'])).toBe(0)
    expect(
      run([
        'dismiss',
        '--event',
        'Zz',
        '--reason',
        'r',
        '--date',
        '2026-11-30',
      ]),
    ).toBe(0)
    expect(
      run(['keep', '--event', 'Zz', '--reason', 'r', '--date', '2026-11-30']),
    ).toBe(0)
    expect(run(['remove-event', '--event', 'Zz'])).toBe(0)
  })
})
