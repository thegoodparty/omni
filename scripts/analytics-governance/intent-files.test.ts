import { describe, expect, it } from 'vitest'
import {
  API_REGISTRY,
  PROVENANCE,
  REPO_ROOT,
  WATCHLIST,
  WEB_REGISTRY,
  buildSnapshot,
  deadListings,
  dictTree,
  evaluate,
  intentFix,
  intentRecordFindings,
  missingIntentRows,
} from './governance-guard'
import {
  INTENT_MARKER,
  applyIntents,
  finding,
  intentEra,
  intentFileFindings,
  intentRows,
  parseRecord,
  readRecords,
} from './ledger'

const WEB_REG = `export const EVENTS = {
  Outreach: {
    CampaignScheduled: 'Voter Outreach - Campaign Scheduled',
    CampaignCompleted: 'Voter Outreach - Campaign Completed',
  },
  Settings: {
    Saved: 'Settings - Saved',
  },
}
`
const API_REG = `export const EVENTS = {
  Account: {
    UserDeleted: 'Account - User Deleted',
  },
}
`
const WATCHLIST_YAML = 'events: []\nbehaviors: []\ndismissed: []\nintents: []\n'
const MARKER = `${INTENT_MARKER}`
const RECORD_DIR = 'docs/analytics-intents'
const ADOPTED = {
  [MARKER]: '# Analytics intents\n\nOne record per file.\n',
}

type Options = { watchlist?: string; links?: string[] }

const tree = (extra: Record<string, string>, options: Options = {}) =>
  dictTree(
    {
      [WEB_REGISTRY]: WEB_REG,
      [API_REGISTRY]: API_REG,
      [WATCHLIST]: options.watchlist ?? WATCHLIST_YAML,
      [PROVENANCE]: 'event_type\n',
      ...extra,
    },
    '',
    REPO_ROOT,
    options.links ?? [],
  )

const snap = (extra: Record<string, string>, options: Options = {}) =>
  buildSnapshot(tree(extra, options))

const record = (
  name: string,
  lines: Record<string, string | string[]>,
): Record<string, string> => {
  const body = Object.entries(lines)
    .map(([key, value]) =>
      Array.isArray(value)
        ? `${key}: [${value.join(', ')}]`
        : `${key}: ${JSON.stringify(value)}`,
    )
    .join('\n')
  return { [`${RECORD_DIR}/${name}`]: `${body}\n` }
}

const changed = (name: string, extra: Record<string, string | string[]> = {}) =>
  record(name, {
    event: 'Settings - Saved',
    intent: 'changed',
    reason: 'added a property to the same event',
    date: name.slice(0, 10),
    ...extra,
  })

const SAVED = 'Settings - Saved'
const dead = (event = SAVED) =>
  finding('dead_listing', 'block', event, 'x', 'fix')
const okr = (metrics: string[], event = SAVED) =>
  finding('okr_call_site_lost', 'block', event, 'x', 'fix', metrics)

describe('record file names and contents', () => {
  it('accepts the documented name and reads one record out of it', () => {
    const parsed = parseRecord(
      `${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`,
      'event: "Settings - Saved"\nintent: changed\nreason: "why"\ndate: "2026-12-03"\n',
    )
    expect(parsed.problems).toEqual([])
    expect(parsed.rows).toHaveLength(1)
    expect(parsed.rows[0]).toMatchObject({
      event: SAVED,
      intent: 'changed',
      date: '2026-12-03',
    })
  })

  it('refuses a name without a UTC timestamp or a slug', () => {
    for (const name of [
      'settings-saved.yaml',
      '2026-12-03-settings-saved.yaml',
      '2026-12-03-1015-settings-saved.yaml',
      '2026-12-03-101500-Settings-Saved.yaml',
      '2026-13-03-101500-settings-saved.yaml',
      '2026-12-03-251500-settings-saved.yaml',
      '2026-12-03-101500-settings_saved.yaml',
    ]) {
      expect(
        parseRecord(`${RECORD_DIR}/${name}`, 'event: E\n').problems.length,
      ).toBeGreaterThan(0)
    }
  })

  it('requires the date in the record to be the date in its name', () => {
    const off = parseRecord(
      `${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`,
      'event: "Settings - Saved"\nintent: changed\nreason: "w"\ndate: "2026-12-04"\n',
    )
    expect(off.problems.join(' ')).toContain('does not match')
    expect(off.rows).toEqual([])
  })

  it('holds exactly one mapping', () => {
    const many = parseRecord(
      `${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`,
      '- {event: A}\n- {event: B}\n',
    )
    expect(many.problems.join(' ')).toContain('not one record mapping')
    expect(many.rows).toEqual([])
    const twoDocuments = parseRecord(
      `${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`,
      'event: A\n---\nevent: B\n',
    )
    expect(twoDocuments.rows).toEqual([])
    expect(twoDocuments.problems.length).toBeGreaterThan(0)
  })

  it('refuses an unknown key so the schema cannot drift', () => {
    const parsed = parseRecord(
      `${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`,
      'event: E\nintent: changed\nreason: w\ndate: "2026-12-03"\nowning_team: data\n',
    )
    expect(parsed.problems.join(' ')).toContain('unknown key')
    expect(parsed.rows).toEqual([])
  })
})

describe('the metrics list', () => {
  const at = (body: string) =>
    parseRecord(`${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`, body)
  const base =
    'event: "Settings - Saved"\nintent: retire_activity\nreason: "w"\ndate: "2026-12-03"\n'

  it('expands a non-empty list into one row per metric', () => {
    const parsed = at(
      `${base}metrics: [win_activated_users, win_product_output_users]\n`,
    )
    expect(parsed.problems).toEqual([])
    expect(parsed.rows.map((row) => row.metric)).toEqual([
      'win_activated_users',
      'win_product_output_users',
    ])
  })

  it('refuses an empty, repeated or non-string list', () => {
    for (const list of ['[]', '[a, a]', '[a, ""]', '[a, 1]']) {
      expect(at(`${base}metrics: ${list}\n`).problems.length).toBeGreaterThan(0)
    }
    expect(at(`${base}metrics:\n`).problems.length).toBeGreaterThan(0)
  })

  it('refuses both metric and metrics in one record', () => {
    const parsed = at(`${base}metric: win_activated_users\nmetrics: [other]\n`)
    expect(parsed.problems.join(' ')).toContain('keep one of them')
    expect(parsed.rows).toEqual([])
  })

  it('covers a finding that names several metrics with one file', () => {
    const head = snap({
      ...ADOPTED,
      ...record('2026-12-03-101500-settings-saved.yaml', {
        event: SAVED,
        intent: 'retire_activity',
        reason: 'counted here, not there',
        date: '2026-12-03',
        metrics: ['win_activated_users', 'win_product_output_users'],
      }),
    })
    const applied = applyIntents(
      [okr(['win_activated_users', 'win_product_output_users'])],
      snap(ADOPTED),
      head,
    )
    expect(applied.remaining).toEqual([])
    expect(applied.cleared).toHaveLength(1)
    // Half the list is not enough.
    const half = applyIntents(
      [okr(['win_activated_users', 'win_product_output_users'])],
      snap(ADOPTED),
      snap({
        ...ADOPTED,
        ...record('2026-12-03-101500-settings-saved.yaml', {
          event: SAVED,
          intent: 'retire_activity',
          reason: 'w',
          date: '2026-12-03',
          metric: 'win_activated_users',
        }),
      }),
    )
    expect(half.cleared).toEqual([])
    expect(half.remaining.map((item) => item.rule)).toEqual([
      'okr_call_site_lost',
    ])
  })
})

describe('which ledger a change is judged against', () => {
  const legacyRow =
    '  - {event: "Settings - Saved", intent: not_a_change, reason: "r", date: "2026-12-01"}\n'

  it('keeps the watchlist rows while the marker is absent on both sides', () => {
    const base = snap({})
    const head = snap(
      {},
      { watchlist: `behaviors: []\nintents:\n${legacyRow}` },
    )
    expect(intentEra(base)).toBe('legacy')
    expect(applyIntents([dead()], base, head).cleared).toHaveLength(1)
  })

  it('reads only record files once the marker is on the base', () => {
    const base = snap(ADOPTED)
    const head = snap(
      { ...ADOPTED },
      { watchlist: `behaviors: []\nintents:\n${legacyRow}` },
    )
    expect(intentEra(base)).toBe('files')
    expect(intentRows(head, 'files')).toEqual([])
    expect(intentFileFindings(base, head).map(({ rule }) => rule)).toEqual([
      'legacy_intent_edit',
    ])
    // The frozen row in monitored_events.yaml cannot answer a new change.
    expect(
      applyIntents([dead()], base, head).remaining.map((i) => i.rule),
    ).toEqual(['dead_listing'])
  })

  it('keeps the rows in the watchlist as frozen history, not as current intent', () => {
    const legacy = snap(
      { [MARKER]: '' },
      { watchlist: `behaviors: []\nintents:\n${legacyRow}` },
    )
    expect(intentRows(legacy, 'files')).toEqual([])
    expect(legacy.watchlistError).toBeNull()
  })

  it('keeps the old ledger for a PR that only adds the marker', () => {
    const base = snap(
      {},
      { watchlist: `behaviors: []\nintents:\n${legacyRow}` },
    )
    const head = snap({ ...ADOPTED })
    expect(intentEra(base)).toBe('legacy')
    // A PR that adds the marker and edits no event is judged by the old ledger, so it
    // needs no event records of its own. A fixture tree cannot diff revisions, so the
    // missing-intent half is checked through the snapshot the two eras produce.
    expect(head.hasMarker).toBe(true)
    expect(intentRows(base, 'legacy')).toHaveLength(1)
    expect(intentRows(head, 'files')).toEqual([])
  })
})

describe('the trusted policy base', () => {
  const legacyRow =
    '  - {event: "Settings - Saved", intent: not_a_change, reason: "r", date: "2026-12-01"}\n'
  const withRow = { watchlist: `behaviors: []\nintents:\n${legacyRow}` }

  it('reads the dated ledger when only the trusted base has the marker', () => {
    const base = snap({})
    expect(intentEra(base)).toBe('legacy')
    expect(intentEra(base, { hasMarker: true })).toBe('files')
    expect(intentEra(snap(ADOPTED), { hasMarker: true })).toBe('files')
    expect(intentEra(snap({}), { hasMarker: false })).toBe('legacy')
  })

  it('blocks a legacy row on a branch cut before the switch, and it clears nothing', () => {
    const base = snap({})
    const head = snap({}, withRow)
    expect(
      intentFileFindings(base, head, { hasMarker: true }).map(
        ({ rule }) => rule,
      ),
    ).toEqual(['legacy_intent_edit'])
    expect(
      applyIntents([dead()], base, head, new Map(), new Set(), {
        hasMarker: true,
      }).remaining.map(({ rule }) => rule),
    ).toEqual(['dead_listing'])
  })

  it('accepts a dated record added on that branch', () => {
    const base = snap({})
    const head = snap({
      ...record('2026-12-03-101500-settings-saved.yaml', {
        event: SAVED,
        intent: 'not_a_change',
        reason: 'fired through a dynamic lookup the guard cannot read',
        date: '2026-12-03',
      }),
    })
    expect(
      applyIntents([dead()], base, head, new Map(), new Set(), {
        hasMarker: true,
      }).cleared,
    ).toHaveLength(1)
  })

  it('does not treat the marker or records merged after the merge base as deleted', () => {
    const base = snap({})
    const head = snap({})
    expect(intentFileFindings(base, head, { hasMarker: true })).toEqual([])
    expect(intentFileFindings(base, head)).toEqual([])
  })

  it('keeps the row ledger when the trusted base predates the switch too', () => {
    const base = snap({})
    const head = snap({}, withRow)
    expect(intentEra(base, { hasMarker: false })).toBe('legacy')
    expect(
      applyIntents([dead()], base, head, new Map(), new Set(), {
        hasMarker: false,
      }).cleared,
    ).toHaveLength(1)
    expect(intentFileFindings(base, head, { hasMarker: false })).toEqual([])
  })
})

describe('append-only records', () => {
  const NAME = '2026-12-03-101500-settings-saved.yaml'

  it('counts a newly added valid file once, and only once', () => {
    const resolve = record('2026-12-03-101500-settings-saved.yaml', {
      event: SAVED,
      intent: 'not_a_change',
      reason: 'fired through a dynamic lookup the guard cannot read',
      date: '2026-12-03',
    })
    const base = snap(ADOPTED)
    const head = snap({ ...ADOPTED, ...resolve })
    expect(applyIntents([dead()], base, head).cleared).toHaveLength(1)
    // The same file on both sides answers nothing: it is not this change's decision.
    const stale = snap({ ...ADOPTED, ...resolve })
    const applied = applyIntents([dead()], stale, stale)
    expect(applied.cleared).toEqual([])
    expect(applied.remaining.map((item) => item.rule)).toEqual(['dead_listing'])
  })

  it('accepts a new file for another change of the same kind to the same event', () => {
    const base = snap({ ...ADOPTED, ...changed(NAME) })
    const head = snap({
      ...ADOPTED,
      ...changed(NAME),
      ...changed('2026-12-03-101501-settings-saved.yaml'),
    })
    expect(
      applyIntents([], base, head).remaining.map(({ rule }) => rule),
    ).toEqual(['intent_unused'])
    expect(
      applyIntents([], base, head, new Map(), new Set([SAVED])).remaining,
    ).toEqual([])
  })

  it('blocks a record left on main being edited, deleted or renamed', () => {
    const base = snap({ ...ADOPTED, ...changed(NAME) })
    const edited = snap({
      ...ADOPTED,
      ...changed(NAME, { reason: 'a different story' }),
    })
    expect(
      intentFileFindings(base, edited).map((item) => [item.rule, item.level]),
    ).toEqual([['intent_file_edited', 'block']])
    const deleted = snap(ADOPTED)
    expect(intentFileFindings(base, deleted).map((item) => item.rule)).toEqual([
      'intent_file_removed',
    ])
    const renamed = snap({
      ...ADOPTED,
      ...changed('2026-12-03-101501-settings-saved.yaml'),
    })
    expect(intentFileFindings(base, renamed).map((item) => item.rule)).toEqual([
      'intent_file_removed',
    ])
  })

  it('leaves untouched records alone', () => {
    const files = { ...ADOPTED, ...changed(NAME) }
    expect(intentFileFindings(snap(files), snap(files))).toEqual([])
  })

  it('blocks removing the marker that switches the ledger on', () => {
    const [item] = intentFileFindings(snap(ADOPTED), snap({}))
    expect([item.rule, item.level]).toEqual(['intent_ledger_removed', 'block'])
    expect(intentFileFindings(snap(ADOPTED), snap(ADOPTED))).toEqual([])
  })

  it('refuses a link in place of a record and does not read through it', () => {
    const linked = snap(
      {
        ...ADOPTED,
        ...changed('2026-12-03-101500-settings-saved.yaml', {}),
      },
      { links: [`${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`] },
    )
    expect(linked.intentFiles.size).toBe(0)
    expect(
      intentFileFindings(snap(ADOPTED), linked).map((item) => item.rule),
    ).toEqual(['intent_file_symlink'])
  })

  it('blocks a new broken record and warns about one the base already broke', () => {
    const bad = { [`${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`]: '' }
    const head = snap({ ...ADOPTED, ...bad })
    expect(
      intentRecordFindings(snap(ADOPTED), head).map((item) => [
        item.rule,
        item.level,
      ]),
    ).toEqual([['invalid_intent_file', 'block']])
    const both = snap({ ...ADOPTED, ...bad })
    expect(intentRecordFindings(both, both).map((item) => item.level)).toEqual([
      'warn',
    ])
  })
})

describe('how many records a change needs', () => {
  const change = (event: string) => ({
    surface: 'webapp' as const,
    event,
    changes: ['call-sites' as const],
  })

  it('asks for two independent files when a change touches two events', () => {
    const base = snap(ADOPTED)
    const changes = [
      change(SAVED),
      change('Voter Outreach - Campaign Scheduled'),
    ]
    const both = snap({
      ...ADOPTED,
      ...changed('2026-12-03-101500-settings-saved.yaml'),
      ...record('2026-12-03-101501-voter-outreach-campaign-scheduled.yaml', {
        event: 'Voter Outreach - Campaign Scheduled',
        intent: 'changed',
        reason: 'now fires with a source property',
        date: '2026-12-03',
      }),
    })
    expect(missingIntentRows(base, both, changes, [], new Map())).toEqual([])
    // One file covers one of the two, so the other is still asked for.
    const partial = snap({
      ...ADOPTED,
      ...changed('2026-12-03-101500-settings-saved.yaml'),
    })
    expect(
      missingIntentRows(base, partial, changes, [], new Map()).map(
        (item) => item.event,
      ),
    ).toEqual(['Voter Outreach - Campaign Scheduled'])
  })

  it('does not accept a file whose event is not the changed one', () => {
    const base = snap(ADOPTED)
    const head = snap({
      ...ADOPTED,
      ...changed('2026-12-03-101500-settings-saved.yaml'),
    })
    expect(
      missingIntentRows(
        base,
        head,
        [change('Voter Outreach - Campaign Scheduled')],
        [],
        new Map(),
      ).map((item) => item.event),
    ).toEqual(['Voter Outreach - Campaign Scheduled'])
  })

  it('warns when a new record clears nothing, the same as a row does', () => {
    const base = snap(ADOPTED)
    const head = snap({
      ...ADOPTED,
      ...changed('2026-12-03-101500-settings-saved.yaml'),
    })
    const [item] = applyIntents([], base, head).remaining
    expect([item.rule, item.level]).toEqual(['intent_unused', 'warn'])
    expect(item.fix).toContain('Delete the file')
  })
  it('tells the author to write a file, not a row, once the marker is on main', () => {
    const base = snap(ADOPTED)
    const [item] = missingIntentRows(base, base, [change(SAVED)], [], new Map())
    expect(item.rule).toBe('missing_intent')
    expect(item.fix).toMatch(
      /docs\/analytics-intents\/\d{4}-\d{2}-\d{2}-\d{6}-settings-saved\.yaml/,
    )
    expect(item.fix).toContain('event: "Settings - Saved"')
    expect(item.fix).not.toContain('monitored_events.yaml')
  })

  it('keeps the row wording while the marker is absent', () => {
    const [item] = missingIntentRows(
      snap({}),
      snap({}),
      [change(SAVED)],
      [],
      new Map(),
    )
    expect(item.fix).toContain('monitored_events.yaml')
  })

  it('offers a one-record fix from the OKR rules in the files era', () => {
    const fix = intentFix(
      SAVED,
      ['win_activated_users', 'win_product_output_users'],
      1,
      [],
      'files',
    )
    expect(fix).toMatch(
      /docs\/analytics-intents\/\d{4}-\d{2}-\d{2}-\d{6}-settings-saved\.yaml/,
    )
    expect(fix).toContain(
      'metrics: [win_activated_users, win_product_output_users]',
    )
    expect(fix).not.toContain('monitored_events.yaml')
    const moved = intentFix(SAVED, [], 1, ['packages/x/Hook.tsx'], 'files')
    expect(moved).toContain('intent: moved')
    expect(moved).toContain('to: "packages/x/Hook.tsx"')
    // The legacy wording is untouched.
    expect(intentFix(SAVED, [], 1, [], 'legacy')).toContain(
      'monitored_events.yaml',
    )
  })
})

describe('the guard end to end', () => {
  const send = 'packages/gp-webapp/app/dashboard/outreach/Send.tsx'

  it('clears a dead listing with one record file', () => {
    const base = snap({ ...ADOPTED, [send]: `trackEvent('${SAVED}')` })
    const dead = snap(ADOPTED)
    expect(deadListings(base, dead).map((item) => item.rule)).toEqual([
      'dead_listing',
    ])
    const head = snap({
      ...ADOPTED,
      ...record('2026-12-03-101500-settings-saved.yaml', {
        event: SAVED,
        intent: 'not_a_change',
        reason: 'fired through a dynamic lookup the guard cannot read',
        date: '2026-12-03',
      }),
    })
    expect(
      applyIntents(deadListings(base, dead), base, head).cleared,
    ).toHaveLength(1)
  })

  it('names the record file in the dead-listing fix once the ledger is adopted', () => {
    const base = snap({ ...ADOPTED, [send]: `trackEvent('${SAVED}')` })
    const head = snap(ADOPTED)
    expect(deadListings(base, head)[0].fix).toContain('docs/analytics-intents/')
    const legacy = snap({ [send]: `trackEvent('${SAVED}')` })
    expect(deadListings(legacy, snap({}))[0].fix).toContain('intents: instead')
  })

  it('reports a broken new record as a block', () => {
    const base = snap(ADOPTED)
    const head = snap({
      ...ADOPTED,
      [`${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`]:
        'event: "Settings - Saved"\nintent: changed\nreason: "w"\ndate: "2026-12-01"\n',
    })
    const report = evaluate(
      head,
      head,
      { m: [{ event: 'Some - Okr', watched: true }] },
      '2026-10-01',
      new Map(),
    )
    expect(report.warns.map((item) => item.rule)).toContain(
      'invalid_intent_file',
    )
    const fresh = { ...head, intentFiles: new Map(head.intentFiles) }
    expect(
      intentRecordFindings(base, fresh).map((item) => [item.rule, item.level]),
    ).toEqual([['invalid_intent_file', 'block']])
  })
})

describe('records read in a report', () => {
  it('exposes the parsed problems for the snapshot it was built from', () => {
    const head = snap({
      ...ADOPTED,
      [`${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`]: 'event: [\n',
    })
    expect([...readRecords(head).problems.keys()]).toEqual([
      `${RECORD_DIR}/2026-12-03-101500-settings-saved.yaml`,
    ])
    expect(readRecords(snap(ADOPTED)).problems.size).toBe(0)
  })

  it('keeps relabels in the watchlist, untouched by the record ledger', () => {
    const watch =
      'events: []\nbehaviors: []\ndismissed: []\nintents: []\nrelabels:\n' +
      '  - {event: "Settings - Saved", surface: "outreach", ' +
      'display_name: "Outreach - Settings Saved", reason: "r", date: "2026-12-03"}\n'
    const report = evaluate(
      snap(ADOPTED),
      snap({ ...ADOPTED }, { watchlist: watch }),
      { m: [{ event: 'Some - Okr', watched: true }] },
      '2026-10-01',
      new Map(),
    )
    expect(report.blocks).toEqual([])
  })
})
