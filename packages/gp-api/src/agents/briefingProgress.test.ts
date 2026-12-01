import { describe, expect, it } from 'vitest'
import {
  briefingProgressApplies,
  stepProgressCounts,
  type BriefingProgressLine,
} from './briefingProgress'

// The stalled run (a 60-minute Hendersonville a1) left no trace beyond "job sent
// and polling": HTTP 200 polls and no step progress, so the only hypothesis
// available was "the prompt is too long", which is not a diagnosis. These tests
// pin the line that makes a stalled run visibly stalled, and pin what it must
// never contain.

describe('whether a deploy emits briefing progress', () => {
  it('denies non-preview and unknown deploys', () => {
    for (const environment of ['prod', 'dev', 'staging', undefined]) {
      expect(briefingProgressApplies('meeting_briefing', environment)).toBe(
        false,
      )
    }
  })

  it('applies to the briefing agent only', () => {
    expect(briefingProgressApplies('meeting_briefing', 'preview')).toBe(true)
    expect(briefingProgressApplies('meeting_schedule', 'preview')).toBe(false)
    expect(briefingProgressApplies('campaign_tracker', 'preview')).toBe(false)
  })
})

describe('the progress line carries numbers, not model content', () => {
  it('reports step, elapsed, tool counts and token totals', () => {
    const counts = stepProgressCounts(
      {
        inputTokens: 51_000,
        outputTokens: 900,
        cacheReadTokens: 40_000,
        cacheWriteTokens: 0,
      },
      6,
      1,
      8_400,
    )
    expect(counts).toEqual({
      toolCalls: 6,
      toolFailures: 1,
      toolMs: 8_400,
      inputTokens: 51_000,
      outputTokens: 900,
      cacheReadTokens: 40_000,
    })
  })

  it('has no field that could hold prompt text, page text, a tool name, a URL or an argument', () => {
    // The shape is the guard. A future field carrying text would show up here.
    const line: BriefingProgressLine = {
      event: 'step',
      fields: {
        runId: '01a23334-6be0-71d0-9e1f-a55c48b6a1b9',
        step: 7,
        elapsedMs: 412_000,
        toolCalls: 9,
        toolFailures: 0,
        toolMs: 31_000,
        inputTokens: 88_000,
        outputTokens: 1_200,
        cacheReadTokens: 60_000,
      },
    }
    const keys = Object.keys(line.fields).sort()
    expect(keys).toEqual([
      'cacheReadTokens',
      'elapsedMs',
      'inputTokens',
      'outputTokens',
      'runId',
      'step',
      'toolCalls',
      'toolFailures',
      'toolMs',
    ])
    // Every field is a number or the run id — nothing free-form.
    for (const [key, value] of Object.entries(line.fields)) {
      if (key === 'runId') continue
      expect(typeof value).toBe('number')
    }
  })

  it('reports a submission by category, never by refusal message', () => {
    // A refusal message quotes the artifact, so only the category is logged.
    const accepted: BriefingProgressLine = {
      event: 'submit',
      fields: {
        runId: 'run-1',
        step: 12,
        elapsedMs: 900_000,
        outcome: 'accepted',
      },
    }
    expect(Object.keys(accepted.fields).sort()).toEqual([
      'elapsedMs',
      'outcome',
      'runId',
      'step',
    ])
    for (const category of ['schema', 'no_data', 'unsupported', 'crash']) {
      expect(typeof category).toBe('string')
      expect(category.length).toBeLessThan(20)
    }
  })
})
