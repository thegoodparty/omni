import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  Leg,
  GH_FALLBACK_ENV,
  SEM_PATHS,
  TOKEN_ENV,
  isQualifiedKey,
  loadAnchors,
  loadMetricLabels,
  loadVendoredAnchors,
  parseAnchors,
  parseVendoredTexts,
  refreshVendored,
} from './sem-anchors'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = resolve(
  HERE,
  '../../packages/runbooks/scripts/python/fixtures/sem_analytics__users_win.yml',
)
const fixture = () => readFileSync(FIXTURE, 'utf8')

const ENV_KEYS = [TOKEN_ENV, GH_FALLBACK_ENV] as const
let savedEnv: Record<string, string | undefined> = {}
let savedPath: string | undefined

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
  savedPath = process.env.PATH
  for (const key of ENV_KEYS) delete process.env[key]
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  process.env.PATH = savedPath
})

// A stand-in `gh` on PATH, so the fallback runs its real spawn path without network.
const scriptedGh = (body: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'))
  const file = join(dir, 'gh')
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
  process.env.PATH = `${dir}:${savedPath ?? ''}`
  return dir
}

const declared = (body: string) =>
  `metrics:\n  - name: m\n    config:\n      meta:\n        anchored_on:\n${body}`

describe('sem anchors parsing', () => {
  it('parses the dashboard anchor from the real shape', () => {
    const anchors = parseAnchors(fixture())
    expect(anchors.win_active_candidates_30d).toContainEqual(
      new Leg('Viewed', '/dashboard', null),
    )
  })

  it('distinguishes a path leg key from the bare event', () => {
    expect(new Leg('Viewed', '/dashboard', null).key).toBe(
      'Viewed[path=/dashboard]',
    )
    expect(new Leg('Viewed', null, null).key).toBe('Viewed')
  })

  it('keeps the excluding qualifier through the parse', () => {
    // Dropping it is what let the monitor watch the shared outreach terminal wider
    // than win_activated_users counts: the self-report path kept the bare event's
    // counts up after the in-product send stopped firing on 2026-09-08.
    const anchors = parseAnchors(fixture())
    const legs = new Map(
      anchors.win_activated_users.map((leg) => [leg.event, leg]),
    )
    expect(legs.get('Voter Outreach - Campaign Completed')?.excluding).toEqual([
      ['method', ['manual']],
    ])
  })

  it('gives an excluding leg its own series key', () => {
    const leg = new Leg('VO - Completed', null, null, [['method', ['manual']]])
    expect(leg.key).toBe('VO - Completed[excluding method=manual]')
    expect(leg.qualified).toBe(true)
  })

  it('keeps an excluding leg equal to the bare registry surface', () => {
    // An exclusion narrows what the metric counts over one event; it does not
    // change which call site instruments the behavior. A path is the other way.
    const leg = new Leg('VO - Completed', null, null, [['method', ['manual']]])
    expect(leg.registryKey).toBe('VO - Completed')
    expect(new Leg('Viewed', '/dashboard', null).registryKey).toBe(
      'Viewed[path=/dashboard]',
    )
  })

  it('accepts a declared exclusion as one value or a list', () => {
    const leg = parseAnchors(
      declared(
        '          - event: E\n            excluding:\n' +
          '              method: [manual, native]\n',
      ),
    ).m[0]
    expect(leg.excluding).toEqual([['method', ['manual', 'native']]])
    expect(leg.key).toBe('E[excluding method=manual,native]')
  })

  it('normalises excluding values to a stable order', () => {
    // The values are a set. A reorder that means the same thing must not produce a
    // second series key, or the monitor splits one instrument's history in two.
    const leg = (values: string) =>
      parseAnchors(
        declared(
          `          - event: E\n            excluding:\n` +
            `              method: ${values}\n`,
        ),
      ).m[0]
    expect(leg('[native, manual]').key).toBe(leg('[manual, native]').key)
    expect(leg('[native, manual]').key).toBe(
      'E[excluding method=manual,native]',
    )
  })

  it('normalises the excluding property names too', () => {
    const a = parseAnchors(
      declared('          - event: E\n            excluding: {b: 1, a: 2}\n'),
    ).m[0]
    const b = parseAnchors(
      declared('          - event: E\n            excluding: {a: 2, b: 1}\n'),
    ).m[0]
    expect(a.key).toBe(b.key)
    expect([...a.excluding]).toEqual([...b.excluding])
  })

  it('recognises both qualifier shapes as keys', () => {
    expect(isQualifiedKey('Viewed[path=/dashboard]')).toBe(true)
    expect(isQualifiedKey('E[excluding method=manual]')).toBe(true)
    expect(isQualifiedKey('Voter Outreach - Campaign Completed')).toBe(false)
  })

  it('does not watch historical legs', () => {
    expect(
      new Leg('Dashboard - Campaign Plan Viewed', null, 'historical').watched,
    ).toBe(false)
    expect(
      new Leg('Campaign Plan - Campaign Tracker Viewed', null, null).watched,
    ).toBe(true)
  })

  it('keeps a serve exclusion and ignores a unit qualifier', () => {
    // `unit: contact` changes how the mart counts campaigns, not whether the leg
    // fires, so it must not split the series key.
    const anchors = parseAnchors(fixture())
    const legs = new Map(
      anchors.win_activated_users.map((leg) => [leg.event, leg]),
    )
    const door = legs.get('Outreach - Door Knocking Door Logged')
    expect(door?.excluding).toEqual([['product', ['serve']]])
    expect(door?.key).toBe(
      'Outreach - Door Knocking Door Logged[excluding product=serve]',
    )
    expect(door?.registryKey).toBe('Outreach - Door Knocking Door Logged')
  })

  it('rejects a leg with no event', () => {
    expect(() => parseAnchors(declared('          - path: /x\n'))).toThrow(
      /event/,
    )
  })
})

describe('sem anchors reads', () => {
  it('returns empty and says why without a token', async () => {
    // The read disabling itself must never be silent — that is the original bug's
    // shape.
    process.env[GH_FALLBACK_ENV] = '1'
    const { anchors, problems } = await loadAnchors(null)
    expect(anchors).toEqual({})
    expect(problems[0]).toContain('DISABLED')
    expect(problems[0]).toContain(GH_FALLBACK_ENV)
  })

  it('reports when reads succeed but find no anchors', async () => {
    // The live condition while gp-data-platform's Part A PR is unmerged: a real,
    // successful read finds zero anchored_on blocks. That must not come back as a
    // quiet empty result.
    const { anchors, problems } = await loadAnchors(
      'fake-token',
      () => 'metrics: []\n',
    )
    expect(anchors).toEqual({})
    expect(problems[0]).toContain('no anchored_on declarations')
  })

  it('reports a malformed declaration rather than taking the run down', async () => {
    // A bad leg merged in gp-data-platform must not delete omni's governance
    // digest.
    const { anchors, problems } = await loadAnchors('fake-token', () =>
      declared('          - path: /x\n'),
    )
    expect(anchors).toEqual({})
    expect(problems.some((p) => p.includes('malformed'))).toBe(true)
  })

  it('does not let one malformed file cost the other file its anchors', async () => {
    const good = declared('          - event: Some Event\n')
    const { anchors, problems } = await loadAnchors('fake-token', (path) =>
      path === SEM_PATHS[0] ? declared('          - path: /x\n') : good,
    )
    expect(anchors.m).toEqual([new Leg('Some Event', null, null)])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(SEM_PATHS[0])
  })

  it('reports unparseable YAML rather than taking the run down', async () => {
    const { anchors, problems } = await loadAnchors(
      'fake-token',
      () => 'metrics: [unclosed\n',
    )
    expect(anchors).toEqual({})
    expect(problems.some((p) => p.includes('malformed'))).toBe(true)
  })

  it('reports a read that dies mid-body rather than taking the run down', async () => {
    const { anchors, problems } = await loadAnchors('fake-token', () => {
      throw new Error('IncompleteRead')
    })
    expect(anchors).toEqual({})
    expect(problems.some((p) => p.includes('could not read'))).toBe(true)
  })

  it('falls back to gh when the token is unset', async () => {
    const dir = scriptedGh(
      `case "$*" in *users_win*) cat "${FIXTURE}" ;; *) echo "metrics: []" ;; esac`,
    )
    try {
      const { anchors, problems } = await loadAnchors()
      expect(problems).toEqual([])
      expect(anchors.win_active_candidates_30d).toBeDefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports when gh also fails', async () => {
    const dir = scriptedGh('echo "gh: not logged in" >&2; exit 1')
    try {
      const { anchors, problems } = await loadAnchors()
      expect(anchors).toEqual({})
      expect(problems.some((p) => p.includes('gh api'))).toBe(true)
      expect(problems.some((p) => p.includes('DISABLED'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('skips gh when the fallback is disabled', async () => {
    process.env[GH_FALLBACK_ENV] = '1'
    const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'))
    const marker = join(dir, 'ran')
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\ntouch "${marker}"\n`)
    chmodSync(join(dir, 'gh'), 0o755)
    process.env.PATH = `${dir}:${savedPath ?? ''}`
    try {
      const { anchors, problems } = await loadAnchors()
      expect(anchors).toEqual({})
      expect(problems.some((p) => p.includes(TOKEN_ENV))).toBe(true)
      expect(() => readFileSync(marker)).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('vendored sem copy', () => {
  it('round-trips with its refresh date', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vendored-'))
    try {
      const problems = await refreshVendored(dir, {
        read: () => fixture(),
        today: '2026-10-01',
      })
      expect(problems).toEqual([])
      const { anchors, refreshed } = loadVendoredAnchors(dir)
      expect(refreshed).toBe('2026-10-01')
      expect(anchors.win_active_candidates_30d).toContainEqual(
        new Leg('Viewed', '/dashboard', null),
      )
      expect(
        readFileSync(join(dir, 'sem_analytics__users_win.yml'), 'utf8'),
      ).toContain('# Refreshed from thegoodparty/gp-data-platform')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the old copy when a read fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vendored-'))
    const name = join(dir, 'sem_analytics__users_win.yml')
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(name, '# Refreshed from x on 2026-09-01\nmetrics: []\n')
      const problems = await refreshVendored(dir, {
        read: () => {
          throw new Error('offline')
        },
        today: '2026-10-01',
      })
      expect(problems).toHaveLength(2)
      expect(readFileSync(name, 'utf8')).toContain('2026-09-01')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a file with no anchors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vendored-'))
    try {
      const problems = await refreshVendored(dir, {
        read: () => 'metrics: []\n',
        today: '2026-10-01',
      })
      expect(problems.some((p) => p.includes('no anchored_on'))).toBe(true)
      expect(loadVendoredAnchors(dir).anchors).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('loads the committed vendored copy', () => {
    const { anchors, refreshed } = loadVendoredAnchors()
    expect(Object.keys(anchors).length).toBeGreaterThan(0)
    expect(refreshed).not.toBeNull()
  })

  it('parses vendored texts with the oldest refresh date', () => {
    // The guard reads the vendored copy from the merge base through git, so
    // parsing has to work on texts as well as on a directory.
    const { anchors, refreshed } = parseVendoredTexts([
      '# Refreshed from x on 2026-09-28 by sem_anchors.py refresh-vendored.\n' +
        fixture(),
      '# Refreshed from x on 2026-10-01 by sem_anchors.py refresh-vendored.\n' +
        'metrics: []\n',
    ])
    expect(refreshed).toBe('2026-09-28')
    expect(anchors.win_active_candidates_30d).toBeDefined()
  })
})

describe('metric labels', () => {
  it('reads labels best-effort and survives a failed read', async () => {
    const labels = await loadMetricLabels('fake-token', (path) => {
      if (path === SEM_PATHS[0]) throw new Error('offline')
      return (
        'metrics:\n  - name: m\n    label: Readable\n' + '  - name: unlabeled\n'
      )
    })
    expect(labels).toEqual({ m: 'Readable' })
  })
})
