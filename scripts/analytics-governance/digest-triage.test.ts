import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import * as dt from './digest-triage'

type Rec = Record<string, unknown>

const rec = (event: string, over: Rec = {}): Rec => ({
  event_type: event,
  status: 'active',
  rank: 99,
  okr: null,
  on_watchlist: false,
  elevated: false,
  anomaly: null,
  event_count_30d: 100,
  last_seen_date: '2026-07-28',
  instrumented_pr: null,
  divergence: null,
  gpmeta: null,
  ...over,
})

const result = (flagged: Rec[]): Rec => ({
  run_date: '2026-08-04',
  flagged,
  proposals: [],
})

const noChanges = { new: [], escalated: [], resolved: [], still_open: [] }

const tmpFile = (name: string, body: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-'))
  const file = path.join(dir, name)
  fs.writeFileSync(file, body)
  return file
}

const rubricFile = (body = 'RUBRIC-BODY'): string => tmpFile('rubric.md', body)

class FakeClient {
  calls: Record<string, unknown>[] = []
  constructor(
    private readonly responder: (
      kwargs: Record<string, unknown>,
    ) => unknown = () => ({
      content: [{ type: 'tool_use', input: { results: [] } }],
      stop_reason: 'tool_use',
    }),
  ) {}
  messages = {
    create: (kwargs: Record<string, unknown>) => {
      this.calls.push(kwargs)
      return this.responder(kwargs)
    },
  }
}

const verdict = (id: string, tier: string, over: Rec = {}): Rec => ({
  id,
  tier,
  headline: 'h',
  action: 'a',
  reason: 'r',
  ...over,
})

describe('rulesTier', () => {
  test('an OKR break is red', () => {
    expect(
      dt.rulesTier({
        okr: 'Active Candidates',
        rank: 6,
        on_watchlist: true,
        change: 'new',
      }),
    ).toBe('red')
  })

  test('rank 5 on an OKR event is metadata drift, not a break', () => {
    expect(
      dt.rulesTier({
        okr: 'Active Candidates',
        rank: 5,
        on_watchlist: true,
        change: 'new',
      }),
    ).toBe('yellow')
  })

  test('a watched rank-2 event is red without an OKR', () => {
    expect(
      dt.rulesTier({
        okr: null,
        rank: 2,
        on_watchlist: true,
        change: 'escalated',
      }),
    ).toBe('red')
  })

  test('an unwatched rank-1 event is yellow', () => {
    expect(
      dt.rulesTier({ okr: null, rank: 1, on_watchlist: false, change: 'new' }),
    ).toBe('yellow')
  })

  test('resolved is fyi even on the watchlist', () => {
    expect(
      dt.rulesTier({
        okr: null,
        rank: 99,
        on_watchlist: true,
        change: 'resolved',
      }),
    ).toBe('fyi')
  })

  test('a plain transition is fyi', () => {
    expect(
      dt.rulesTier({
        okr: null,
        rank: 8,
        on_watchlist: false,
        elevated: false,
        change: 'new',
      }),
    ).toBe('fyi')
  })

  test('an anomaly outside the watchlist is yellow', () => {
    expect(
      dt.rulesTier({
        okr: null,
        rank: 4,
        on_watchlist: false,
        elevated: false,
        change: null,
        anomaly: { current: 0, baseline: 292.0 },
      }),
    ).toBe('yellow')
  })
})

describe('buildItems', () => {
  test('covers every transition and every newly anomalous event', () => {
    const flagged = [
      rec('A', { status: 'dormant', rank: 8 }),
      rec('B', { rank: 4, anomaly: { current: 10, baseline: 200.0 } }),
    ]
    const items = dt.buildItems(
      result(flagged),
      { new: ['A'], escalated: [], resolved: ['Gone'], still_open: ['B'] },
      {
        priorState: { B: 'active', Gone: 'dormant' },
        priorAnomalous: new Set(),
      },
    )
    const byId = Object.fromEntries(items.map((i) => [String(i.id), i]))
    expect(byId.A.change).toBe('new')
    expect(byId.Gone.change).toBe('resolved')
    expect(byId.Gone.status).toBeNull()
    expect((byId.B.anomaly as Rec).baseline).toBe(200.0)
  })

  test('persists an OKR break with no change at all', () => {
    const flagged = [
      rec('D', {
        status: 'dormant',
        rank: 6,
        okr: 'Active Candidates',
        on_watchlist: true,
        elevated: true,
        event_count_30d: 0,
      }),
    ]
    const items = dt.buildItems(result(flagged), noChanges, {
      priorState: { D: 'dormant' },
      priorAnomalous: new Set(),
    })
    expect(items.map((i) => i.id)).toEqual(['D'])
    expect(items[0].change).toBe('still_open')
    expect(dt.rulesTier(items[0])).toBe('red')
  })

  test('does not persist a non-OKR still-open item', () => {
    expect(
      dt.buildItems(
        result([rec('E', { status: 'dormant', rank: 8 })]),
        noChanges,
        {
          priorState: { E: 'dormant' },
          priorAnomalous: new Set(),
        },
      ),
    ).toEqual([])
  })

  test('suppresses an anomaly when the prior anomalous set is unknown', () => {
    const flagged = [
      rec('B', { rank: 4, anomaly: { current: 10, baseline: 200.0 } }),
    ]
    expect(
      dt.buildItems(result(flagged), noChanges, {
        priorState: null,
        priorAnomalous: null,
      }),
    ).toEqual([])
  })
})

describe('fallback text', () => {
  test('renders an anomaly drop and every transition shape', () => {
    expect(
      dt.fallbackHeadline({ anomaly: { current: 0, baseline: 292.0 } }),
    ).toBe('-100% WoW (292 → 0)')
    expect(
      dt.fallbackHeadline({
        anomaly: null,
        change: 'escalated',
        prior_status: 'dormant',
        status: 'orphaned_firing',
      }),
    ).toBe('dormant → orphaned_firing')
    expect(
      dt.fallbackHeadline({ anomaly: null, change: 'new', status: 'dormant' }),
    ).toBe('newly flagged (dormant)')
    expect(dt.fallbackHeadline({ anomaly: null, change: 'resolved' })).toBe(
      'resolved',
    )
    expect(
      dt.fallbackHeadline({
        anomaly: null,
        change: 'still_open',
        status: 'dormant',
      }),
    ).toBe('still dormant')
  })

  test('sanitize strips newlines and pipes and caps the line', () => {
    expect(dt.sanitize('a\nb\r\nc')).toBe('a b c')
    expect(dt.sanitize('a | b')).toBe('a b')
    expect(dt.sanitize('x'.repeat(500))).toHaveLength(200)
    expect(dt.sanitize(null)).toBe('')
  })
})

describe('judge', () => {
  test('a max_tokens stop is reported as truncation, not a schema complaint', async () => {
    const client = new FakeClient(() => ({
      content: [],
      stop_reason: 'max_tokens',
    }))
    await expect(
      dt.judgeItems([{ id: '/a' }], 'RUBRIC', { client, model: 'm' }),
    ).rejects.toThrow(/truncated/)
  })

  test('the output budget scales with the batch and stays bounded', () => {
    expect(dt.triageMaxTokens(1)).toBeLessThan(dt.triageMaxTokens(25))
    expect(dt.triageMaxTokens(25)).toBeGreaterThanOrEqual(10_000)
    expect(dt.triageMaxTokens(10_000)).toBeLessThanOrEqual(32_000)
  })

  test('judgeItems sends the derived budget', async () => {
    const client = new FakeClient(() => ({
      content: [
        { type: 'tool_use', input: { results: [verdict('/a', 'fyi')] } },
      ],
      stop_reason: 'tool_use',
    }))
    await dt.judgeItems([{ id: '/a' }], 'RUBRIC', { client, model: 'm' })
    expect(client.calls[0].max_tokens).toBe(dt.triageMaxTokens(1))
  })

  test('clampTier moves one step and the red floor holds', () => {
    expect(dt.clampTier('fyi', 'red', false)).toBe('yellow')
    expect(dt.clampTier('yellow', 'fyi', false)).toBe('fyi')
    expect(dt.clampTier('red', 'yellow', true)).toBe('red')
    expect(dt.clampTier('red', 'fyi', false)).toBe('yellow')
    expect(dt.clampTier('yellow', 'yellow', false)).toBe('yellow')
  })

  test('hasRed reads the rules tier, before any judge call', () => {
    expect(
      dt.hasRed(
        dt.buildItems(
          result([
            rec('D', {
              status: 'dormant',
              rank: 6,
              okr: 'A',
              on_watchlist: true,
            }),
          ]),
          { new: ['D'], escalated: [], resolved: [], still_open: [] },
          { priorState: {}, priorAnomalous: new Set() },
        ),
      ),
    ).toBe(true)
    expect(dt.hasRed([])).toBe(false)
  })
})

const okrItems = (): Rec[] =>
  dt.buildItems(
    result([
      rec('D', {
        status: 'dormant',
        rank: 6,
        okr: 'Active Candidates',
        on_watchlist: true,
        elevated: true,
        event_count_30d: 0,
      }),
    ]),
    { new: ['D'], escalated: [], resolved: [], still_open: [] },
    { priorState: {}, priorAnomalous: new Set() },
  )

describe('runTriage', () => {
  test('applies verdicts and stamps the rules tier', async () => {
    const client = new FakeClient(() => ({
      content: [
        {
          type: 'tool_use',
          input: {
            results: [
              verdict('D', 'red', {
                headline: 'quiet 6d; OKR reads zero',
                action: 'check PR #1124',
              }),
            ],
          },
        },
      ],
      stop_reason: 'tool_use',
    }))
    const out = await dt.runTriage(okrItems(), {
      apiKey: 'k',
      rubricPath: rubricFile(),
      clientFactory: () => client,
    })
    expect(out.status).toBe('ok')
    expect(out.items[0].tier).toBe('red')
    expect(out.items[0].rules_tier).toBe('red')
    expect(out.items[0].headline).toBe('quiet 6d; OKR reads zero')
    expect(out.items[0].action).toBe('check PR #1124')
  })

  test('the red floor blocks demotion of an OKR break', async () => {
    const client = new FakeClient(() => ({
      content: [
        { type: 'tool_use', input: { results: [verdict('D', 'fyi')] } },
      ],
      stop_reason: 'tool_use',
    }))
    const out = await dt.runTriage(okrItems(), {
      apiKey: 'k',
      rubricPath: rubricFile(),
      clientFactory: () => client,
    })
    expect(out.items[0].tier).toBe('red')
  })

  test('drops a hallucinated id', async () => {
    const client = new FakeClient(() => ({
      content: [
        {
          type: 'tool_use',
          input: {
            results: [verdict('NotARealEvent', 'fyi'), verdict('D', 'red')],
          },
        },
      ],
      stop_reason: 'tool_use',
    }))
    const out = await dt.runTriage(okrItems(), {
      apiKey: 'k',
      rubricPath: rubricFile(),
      clientFactory: () => client,
    })
    expect(out.status).toBe('ok')
    expect(out.items).toHaveLength(1)
    expect(out.items[0].tier).toBe('red')
  })

  test('a missing key falls back to the rules tier', async () => {
    const out = await dt.runTriage(okrItems(), { apiKey: null })
    expect(out.status).toBe('skipped: ANTHROPIC_API_KEY unset')
    expect(out.items[0].tier).toBe('red')
    expect(out.items[0].headline).toBe('newly flagged (dormant)')
  })

  test('an API error falls back instead of raising', async () => {
    const out = await dt.runTriage(okrItems(), {
      apiKey: 'k',
      rubricPath: rubricFile(),
      clientFactory: () => {
        throw new Error('api down')
      },
    })
    expect(out.status).toBe('failed: api down')
    expect(out.items[0].tier).toBe('red')
  })

  test('an unreadable rubric falls back instead of raising', async () => {
    const out = await dt.runTriage(okrItems(), {
      apiKey: 'k',
      rubricPath: path.join(os.tmpdir(), 'definitely-missing-rubric.md'),
    })
    expect(out.status).toBe('skipped: rubric unavailable')
    expect(out.items[0].tier).toBe('red')
  })

  test('no items is its own status', async () => {
    expect(await dt.runTriage([], { apiKey: 'k' })).toEqual({
      status: 'no-items',
      items: [],
    })
  })

  test('a mass-flag run is chunked into bounded calls', async () => {
    let calls = 0
    const client = new FakeClient((kwargs) => {
      calls += 1
      const content = String((kwargs.messages as Rec[])[0].content)
      const ids = (JSON.parse(content.split('\n\n')[1]) as Rec[]).map((i) =>
        String(i.id),
      )
      return {
        content: [
          {
            type: 'tool_use',
            input: { results: ids.map((id) => verdict(id, 'fyi')) },
          },
        ],
        stop_reason: 'tool_use',
      }
    })
    const items = Array.from({ length: 30 }, (_, i) => ({
      id: `E${i}`,
      event_type: `E${i}`,
      rank: 99,
      okr: null,
      change: 'new',
      status: 'dormant',
    }))
    const out = await dt.runTriage(items, {
      apiKey: 'k',
      rubricPath: rubricFile(),
      clientFactory: () => client,
    })
    expect(calls).toBe(2)
    expect(out.status).toBe('ok')
    expect(new Set(out.items.map((i) => i.id))).toEqual(
      new Set(items.map((i) => i.id)),
    )
    expect(out.items.every((i) => i.tier === 'fyi')).toBe(true)
  })
})

describe('triageSystemPrompt', () => {
  test('includes the gotchas book when it is available', () => {
    const sp = dt.triageSystemPrompt('RUBRIC-BODY', 'GOTCHAS-BODY-MARKER')
    expect(sp).toContain('RUBRIC-BODY')
    expect(sp).toContain('GOTCHAS-BODY-MARKER')
  })

  test('omits the gotchas section when the book is missing', () => {
    const sp = dt.triageSystemPrompt('RUBRIC-BODY', '')
    expect(sp).toContain('RUBRIC-BODY')
    expect(sp).not.toContain('Known gotchas')
  })

  test('runTriage pastes the book into the judge prompt', async () => {
    const book = tmpFile('book.md', 'GOTCHAS-BODY-MARKER')
    const seen: string[] = []
    const client = new FakeClient((kwargs) => {
      seen.push(String(kwargs.system))
      throw new Error('stop after prompt assembly')
    })
    const out = await dt.runTriage([{ id: 'x', rank: 5 }], {
      apiKey: 'k',
      rubricPath: rubricFile(),
      gotchasPath: book,
      clientFactory: () => client,
    })
    expect(out.status).toBe('failed: stop after prompt assembly')
    expect(seen[0]).toContain('RUBRIC-BODY')
    expect(seen[0]).toContain('GOTCHAS-BODY-MARKER')
  })

  test('an unreadable book never costs the digest its deterministic tiers', async () => {
    const seen: string[] = []
    const client = new FakeClient((kwargs) => {
      seen.push(String(kwargs.system))
      throw new Error('stop')
    })
    const out = await dt.runTriage([{ id: 'x', rank: 5 }], {
      apiKey: 'k',
      rubricPath: rubricFile(),
      gotchasPath: path.join(os.tmpdir(), 'definitely-missing-gotchas.md'),
      clientFactory: () => client,
    })
    expect(out.items[0].tier).toBe(out.items[0].rules_tier)
    expect(seen[0]).not.toContain('Known gotchas')
  })
})
