// The explorer page renders this JSON and nothing else, so every value in it has to be
// JSON-safe. The assembler hands back real dates and nulls where the Google Sheet handed
// back strings; that difference broke the build the first time the page read the pipeline
// instead of the sheet, silently for every column a future change adds.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import * as aeh from './analytics-event-health'
import * as ees from './event-explorer-snapshot'
import * as esa from './event-state-assembler'
import * as sem from './sem-anchors'

type Row = Record<string, unknown>

const assemblerRow = (over: Row = {}): Row => {
  const row: Row = Object.fromEntries(esa.columns.map((c) => [c, '']))
  Object.assign(row, {
    event: 'Voter Data - List Exported',
    event_type: 'Voter Data - List Exported',
    status: 'active',
    event_count_30d: 12,
    event_count: 340,
    last_seen_date: new Date('2026-09-23T00:00:00Z'),
    first_seen_date: null,
    tags: 'product:win',
    questions: 'How many candidates export a voter file each week?',
    ...over,
  })
  return row
}

const flatten = (row: Row): Row =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, ees.cell(v)]))

describe('cell', () => {
  test('flattens to JSON-safe values', () => {
    expect(ees.cell(null)).toBe('')
    expect(ees.cell(undefined)).toBe('')
    expect(ees.cell(new Date('2026-09-24T00:00:00.000Z'))).toBe(
      '2026-09-24T00:00:00.000Z',
    )
    expect(ees.cell(7)).toBe(7)
    expect(ees.cell('Voter Data - List Exported')).toBe(
      'Voter Data - List Exported',
    )
  })
})

describe('buildEvents', () => {
  test('every event field survives a JSON round trip', () => {
    const events = ees.buildEvents([flatten(assemblerRow())], {}, {})
    expect(JSON.parse(JSON.stringify(events))).toEqual(events)
    const [e] = events
    expect(e.last_seen).toBe('2026-09-23T00:00:00.000Z')
    expect(e.first_seen).toBe('')
    expect(e.count_30d).toBe(12)
    expect(e.tags).toEqual(['product:win'])
  })

  test('a new assembler column cannot smuggle in a date', () => {
    const row = flatten(
      assemblerRow({ intent_date: new Date('2026-01-02T00:00:00Z') }),
    )
    const values = Object.values(row)
    expect(values.every((v) => ['string', 'number'].includes(typeof v))).toBe(
      true,
    )
  })

  test('carries the okr legs', () => {
    const okr = {
      'Voter Data - List Exported': [
        {
          metric: 'win_product_output_users',
          qualifier: '',
          historical: false,
        },
      ],
    }
    const [event] = ees.buildEvents([flatten(assemblerRow())], {}, {}, okr)
    expect((event.okr_metrics as Row[])[0].metric).toBe(
      'win_product_output_users',
    )
    expect(() => JSON.stringify(event)).not.toThrow()
  })
})

describe('areaOf', () => {
  test('a declared surface tag files the event', () => {
    // DATA-2532: an event's name and its filing are separate facts.
    expect(
      ees.areaOf("Onboarding - Office Step: Click Can't See Office", [
        'surface:campaign-details',
      ]),
    ).toBe('Campaign Details')
    expect(
      ees.areaOf("Onboarding - Office Step: Click Can't See Office", []),
    ).toBe('Onboarding')
  })

  test('the prefix still files the events nobody has tagged', () => {
    expect(ees.areaOf('Voter Data - List Exported', ['product:win'])).toBe(
      'Voter Data',
    )
    expect(ees.areaOf('page', [])).toBe('Uncategorised')
    expect(ees.areaOf('pro_upgrade_complete', ['surface:pro-upgrade'])).toBe(
      'Pro Upgrade',
    )
  })

  test('an empty or malformed surface tag falls back rather than blanking the area', () => {
    expect(ees.areaOf('Voter Data - List Exported', ['surface:'])).toBe(
      'Voter Data',
    )
    expect(ees.areaOf('Voter Data - List Exported', ['surface: '])).toBe(
      'Voter Data',
    )
  })

  test('a slug is capitalised without being title-cased', () => {
    expect(ees.areaOf('X - Y', ['surface:10dlc-compliance'])).toBe(
      '10dlc Compliance',
    )
    expect(ees.areaOf('X - Y', ['surface:onboarding-v2'])).toBe('Onboarding V2')
  })

  test('the first surface tag wins and other namespaces are ignored', () => {
    expect(
      ees.areaOf('X - Y', ['product:win', 'flag:beta', 'surface:dashboard']),
    ).toBe('Dashboard')
  })

  test('the tag reaches the card through buildEvents', () => {
    const row = flatten(
      assemblerRow({
        event: "Onboarding - Office Step: Click Can't See Office",
        event_type: "Onboarding - Office Step: Click Can't See Office",
        tags: 'product:win, surface:campaign-details',
      }),
    )
    const [card] = ees.buildEvents([row], {}, {})
    expect(card.area).toBe('Campaign Details')
    expect(card.tags).toContain('surface:campaign-details')
  })
})

describe('okrLegs', () => {
  test('keeps every metric an event feeds', () => {
    // The three shapes the dormancy mapping drops: a qualified leg, an event in two
    // metrics, and a historical leg.
    const map: sem.AnchorMap = {
      win_activated_users: [
        new sem.Leg('Voter Outreach - Campaign Completed', null, null, [
          ['method', ['manual']],
        ]),
        new sem.Leg('Voter Outreach - Campaign Scheduled'),
        new sem.Leg('Outreach - Phone Banking: Complete', null, 'historical'),
      ],
      win_product_output_users: [
        new sem.Leg('Voter Outreach - Campaign Completed', null, null, [
          ['method', ['manual']],
        ]),
        new sem.Leg('Voter Outreach - Campaign Scheduled'),
      ],
      win_active_candidates_30d: [new sem.Leg('Viewed', '/dashboard')],
    }
    const legs = ees.okrLegs(map)
    const completed = legs['Voter Outreach - Campaign Completed']
    expect(completed.map((m) => m.metric)).toEqual([
      'win_activated_users',
      'win_product_output_users',
    ])
    expect(completed[0].qualifier).toBe('excluding method=manual')
    expect(legs['Voter Outreach - Campaign Scheduled']).toHaveLength(2)
    expect(legs['Outreach - Phone Banking: Complete'][0].historical).toBe(true)
    expect(legs['Viewed'][0].qualifier).toBe('on /dashboard')
  })
})

describe('buildQuestions and buildAreas', () => {
  test('sort by coverage first, then question text', () => {
    const questions = Object.entries(ees.answers).map(([id]) => id)
    expect(questions).toHaveLength(3)
    expect(
      ees.buildAreas([
        { area: 'Outreach', status: 'active' },
        { area: 'Outreach', status: 'dormant' },
        { area: 'Profile', status: 'active' },
      ]),
    ).toEqual([
      { name: 'Outreach', total: 2, counts: { active: 1, dormant: 1 } },
      { name: 'Profile', total: 1, counts: { active: 1 } },
    ])
  })
})

describe('fetchSeries', () => {
  test('densifies a silent week into a zero rather than dropping it', async () => {
    // The week axis is the union across events, exactly as the monitor's series query
    // hands it back: a week one event has and another does not becomes an explicit 0.
    const rows = [
      { event_type: 'A', week_start: '2026-08-24', n: 4 },
      { event_type: 'A', week_start: '2026-09-07', n: 9 },
      { event_type: 'B', week_start: '2026-08-31', n: 7 },
    ]
    const { weeks, series } = await ees.fetchSeries(async () => rows)
    expect(weeks).toEqual(['2026-08-24', '2026-08-31', '2026-09-07'])
    expect(series.A).toEqual([4, 0, 9])
    expect(series.B).toEqual([0, 7, 0])
  })
})

describe('buildDocument', () => {
  test('wires the assembler, anchors, areas and questions into one document', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-'))
    const anchorsPath = path.join(dir, 'event_anchors.json')
    fs.writeFileSync(
      anchorsPath,
      JSON.stringify({
        'Voter Data or Search - Click Export': {
          disposition: 'accepted',
          fires_on: 'Voter contacts list, Download button.',
          url: '/dashboard/contacts',
        },
      }),
    )
    const rows = [
      {
        event_type: 'Voter Data or Search - Click Export',
        govern_display_name: 'Voter Data or Search - Click Export',
        family: 'win_voter_data',
        first_seen_date: '2026-01-01',
        last_seen_date: '2026-09-20',
        event_count: 100,
        event_count_30d: 12,
        govern_description: '',
        govern_tags: ['product:win', 'surface:campaign-details'],
      },
    ]
    const doc = await ees.buildDocument({
      runQuery: async () => rows as unknown as Record<string, aeh.QueryValue>[],
      anchorsPath,
      semRead: () => {
        throw new Error('no semantic layer in this test')
      },
    })
    const events = doc.events as Row[]
    // The committed provenance CSV also contributes rows, so find this event rather than
    // asserting on the whole catalog.
    const event = events.find(
      (e) => e.event_type === 'Voter Data or Search - Click Export',
    ) as Row
    expect(event).toBeDefined()
    expect(event.area).toBe('Campaign Details')
    expect(event.fires_on).toBe('Voter contacts list, Download button.')
    expect(event.fires_on_source).toBe('anchor')
    expect(event.count_30d).toBe(12)
    expect(doc.source).toBe(
      'assembled event state + accepted anchors + question registry',
    )
    expect(Array.isArray(doc.areas)).toBe(true)
    expect(Array.isArray(doc.questions)).toBe(true)
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc)
  })
})

test('exports the CLI entry points', () => {
  expect(typeof ees.main).toBe('function')
  expect(ees.surfaceTag).toBe('surface:')
  expect(ees.provenanceCols).toHaveLength(6)
})
