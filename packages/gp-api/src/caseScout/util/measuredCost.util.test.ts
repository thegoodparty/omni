import type { LanguageModelUsage } from 'ai'
import { describe, expect, it } from 'vitest'
import { measuredCostUsd } from './measuredCost.util'

const usage = ({
  noCache = 0,
  cacheWrite = 0,
  cacheRead = 0,
  output = 0,
}: {
  noCache?: number
  cacheWrite?: number
  cacheRead?: number
  output?: number
}): LanguageModelUsage => ({
  inputTokens: noCache + cacheWrite + cacheRead,
  inputTokenDetails: {
    noCacheTokens: noCache,
    cacheWriteTokens: cacheWrite,
    cacheReadTokens: cacheRead,
  },
  outputTokens: output,
  outputTokenDetails: { textTokens: output, reasoningTokens: undefined },
  totalTokens: noCache + cacheWrite + cacheRead + output,
})

describe('measuredCostUsd', () => {
  it('prices each kind of token at its own Opus 4.7 rate', () => {
    // $5 input, $6.25 cache write, $0.50 cache read, $25 output per million.
    expect(
      measuredCostUsd(
        usage({ noCache: 3_000, cacheWrite: 14_000, output: 800 }),
      ),
    ).toBeCloseTo(0.1225, 10)
    expect(
      measuredCostUsd(
        usage({ noCache: 3_000, cacheRead: 14_000, output: 800 }),
      ),
    ).toBeCloseTo(0.042, 10)
  })

  it('counts a token count the API did not report as zero', () => {
    expect(
      measuredCostUsd({
        inputTokens: undefined,
        inputTokenDetails: {
          noCacheTokens: undefined,
          cacheWriteTokens: undefined,
          cacheReadTokens: undefined,
        },
        outputTokens: undefined,
        outputTokenDetails: {
          textTokens: undefined,
          reasoningTokens: undefined,
        },
        totalTokens: undefined,
      }),
    ).toBe(0)
  })
})
