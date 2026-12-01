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

const observedDistrict = (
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
    scope: 'district',
  },
})

const artifactWithMean = (
  column: string,
  meanScore: number,
  voterCount: number,
  detail: Record<string, unknown> | null = null,
  withDisplay = true,
): unknown => ({
  items: [
    {
      id: 'item_001',
      research: { full_treatment: detail ? { haystaq_detail: detail } : null },
      display: {
        summary: 'A vote.',
        constituent_sentiment: withDisplay
          ? {
              summary: 'A modeled lean.',
              haystaq_column: column,
              mean_score: meanScore,
              voter_count: voterCount,
              score_direction: 'supports it',
              haystaq_status: 'ok',
              source_ids: [],
            }
          : null,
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
          research: { full_treatment: null },
          display: { summary: 'A vote.', constituent_sentiment: null },
        },
      ],
    }
    expect(validate(artifact, [])).toBeNull()
  })

  it('accepts a district detail that matches a district-scoped result', () => {
    expect(
      validate(
        artifactWithMean('hs_gun_control_support', 54.3, 812, {
          haystaq_status: 'ok',
          haystaq_column: 'hs_gun_control_support',
          district_mean_score: 54.3,
          district_voter_count: 812,
          city_mean_score: null,
          city_voter_count: null,
        }),
        [observedDistrict('hs_gun_control_support', 54.3, 812)],
      ),
    ).toBeNull()
  })

  it('refuses a district figure no district-scoped query returned', () => {
    // The scope rule: a state mean must not be recorded as a district figure.
    const refusal = validate(
      artifactWithMean('hs_gun_control_support', 54.3, 812, {
        haystaq_status: 'ok',
        haystaq_column: 'hs_gun_control_support',
        district_mean_score: 54.3,
        district_voter_count: 812,
        city_mean_score: null,
        city_voter_count: null,
      }),
      [observed('hs_gun_control_support', 54.3, 812)],
    )
    expect(refusal).toContain('district-scoped')
  })

  it('refuses a research mean the query did not return', () => {
    const refusal = validate(
      artifactWithMean('hs_gun_control_support', 54.3, 812, {
        haystaq_status: 'ok',
        haystaq_column: 'hs_gun_control_support',
        district_mean_score: 46,
        district_voter_count: 5000,
        city_mean_score: null,
        city_voter_count: null,
      }),
      [observedDistrict('hs_gun_control_support', 54.3, 812)],
    )
    expect(refusal).toContain('district_mean_score')
  })

  it.each([
    { withDisplay: false, status: 'ok' },
    { withDisplay: true, status: 'no_match' },
  ])(
    'checks research with $status and display=$withDisplay',
    ({ withDisplay, status }) => {
      const refusal = validate(
        artifactWithMean(
          'hs_gun_control_support',
          54.3,
          812,
          {
            haystaq_status: status,
            haystaq_column: 'hs_gun_control_support',
            district_mean_score: 46,
            district_voter_count: 812,
          },
          withDisplay,
        ),
        [observedDistrict('hs_gun_control_support', 54.3, 812)],
      )
      expect(refusal).toContain('district_mean_score')
    },
  )

  it('refuses a deprecated city figure', () => {
    // `city_*` has no source under the inline-catalog model: it stays null.
    const refusal = validate(
      artifactWithMean('hs_gun_control_support', 54.3, 812, {
        haystaq_status: 'ok',
        haystaq_column: 'hs_gun_control_support',
        city_mean_score: 51.2,
        city_voter_count: 400,
        district_mean_score: 54.3,
        district_voter_count: 812,
      }),
      [observedDistrict('hs_gun_control_support', 54.3, 812)],
    )
    expect(refusal).toContain('deprecated city')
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
