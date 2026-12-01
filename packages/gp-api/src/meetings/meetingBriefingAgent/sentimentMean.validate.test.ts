import { describe, expect, it } from 'vitest'
import type { ObservedToolResult } from '@/agents/aiSdkLoop'
import { unsupportedMeanRefusal } from './meetingBriefing.agent'

// The submit-time guard behind `sentimentMean`.
//
// The tool makes a real mean available; on its own it does not stop the model
// typing a different one, which is exactly what the eval caught — a mean the
// run's own decision trail admitted was "estimated" from threshold counts. So
// every reported `mean_score` is checked against the results the run actually
// saw, in the loop, where a refusal is a fixable message rather than a dead run.
const observed = (
  column: string,
  meanScore: number,
  voterCount: number,
): ObservedToolResult => ({
  toolName: 'sentimentMean',
  value: {
    ok: true,
    column,
    mean_score: meanScore,
    voter_count: voterCount,
    scope: 'state',
  },
})

const artifactWithMean = (
  column: string,
  meanScore: number,
  voterCount: number,
): unknown => ({
  items: [
    {
      id: 'item_001',
      display: {
        summary: 'A vote.',
        constituent_sentiment: {
          summary: 'A modeled lean.',
          haystaq_column: column,
          mean_score: meanScore,
          voter_count: voterCount,
          score_direction: 'supports it',
          haystaq_status: 'ok',
          source_ids: [],
        },
      },
    },
  ],
})

// The check itself, which the agent's `validateOutput` delegates to. Its engine
// wiring is proved end to end in agents.service.test.ts; this file is about
// which means it accepts and which it refuses.
type Checkable = Parameters<typeof unsupportedMeanRefusal>[0]

const validate = (artifact: unknown, results: ObservedToolResult[]) =>
  unsupportedMeanRefusal((artifact as { items: Checkable }).items, results)

describe('the briefing agent refuses a mean no query returned', () => {
  it('accepts a mean that matches a sentimentMean result', () => {
    expect(
      validate(artifactWithMean('hs_gun_control_support', 54.3, 812), [
        observed('hs_gun_control_support', 54.3, 812),
      ]),
    ).toBeNull()
  })

  it('refuses a typed mean that no query returned', () => {
    // The a9 regression: 46 "estimated" from threshold-count proportions. No
    // sentimentMean result carries it.
    const refusal = validate(
      artifactWithMean('hs_gun_control_support', 46, 5000),
      [observed('hs_gun_control_support', 54.3, 812)],
    )
    expect(refusal).toContain('46')
    expect(refusal).toContain('no sentimentMean result')
  })

  it('refuses a real mean attributed to the wrong column', () => {
    // A figure copied from another item's query is still a fabrication for this
    // item.
    const refusal = validate(
      artifactWithMean('hs_gun_control_support', 54.3, 812),
      [observed('hs_tax_cuts_support', 54.3, 812)],
    )
    expect(refusal).not.toBeNull()
  })

  it('refuses when the run made no sentiment query at all', () => {
    expect(
      validate(artifactWithMean('hs_gun_control_support', 54.3, 812), []),
    ).not.toBeNull()
  })

  it('accepts an artifact with no sentiment section', () => {
    const artifact = {
      items: [
        {
          id: 'item_001',
          display: { summary: 'A vote.', constituent_sentiment: null },
        },
      ],
    }
    expect(validate(artifact, [])).toBeNull()
  })

  it('ignores a failed sentimentMean result', () => {
    // A refusal value is not evidence of a mean: only a successful result counts.
    expect(
      validate(artifactWithMean('hs_gun_control_support', 54.3, 812), [
        {
          toolName: 'sentimentMean',
          value: { ok: false, reason: 'suppressed' },
        },
      ]),
    ).not.toBeNull()
  })
})
