import { describe, expect, it } from 'vitest'
import { parseRows } from './guardVerdictCli'
import { resolveGuardVerdict } from './guardVerdict'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

// The reporter's own shape: what `JUDGE_VERDICTS_FILE` holds after a suite
// stopped. A row built by hand in the resolver's own test would pass even if
// this schema dropped the field, which is exactly what it did.
const verdictsFile = JSON.stringify([
  {
    suite: 'a',
    label: "CAN'T JUDGE",
    arms: { base: [SHA_A], candidate: [SHA_B] },
    possible: 0,
    stopped: {
      side: 'grader',
      caseId: 'a1-baseline',
      reason: "the grader's provider refused its credentials (401)",
    },
  },
])

describe('the guard reads the stop reason from the verdicts file', () => {
  it('keeps the field the reporter wrote', () => {
    const rows = parseRows(verdictsFile)
    expect(rows?.[0]?.stopped).toEqual({
      side: 'grader',
      caseId: 'a1-baseline',
      reason: "the grader's provider refused its credentials (401)",
    })
  })

  it('names it in the PR comment', () => {
    const verdict = resolveGuardVerdict(['a'], parseRows(verdictsFile))
    expect(verdict.outcome).toBe("CAN'T JUDGE")
    expect(verdict.note).toContain(
      "The run stopped at grader on `a1-baseline`: the grader's provider refused its credentials (401), so the rest of the invocation never ran.",
    )
  })

  it("makes CAN'T JUDGE the headline even when another suite finished WORSE", () => {
    const both = JSON.stringify([
      {
        suite: 'a',
        label: 'WORSE',
        arms: { base: [SHA_A], candidate: [SHA_B] },
        possible: 0,
      },
      {
        suite: 'b',
        label: "CAN'T JUDGE",
        arms: { base: [SHA_A], candidate: [SHA_B] },
        possible: 0,
        stopped: {
          side: 'suite',
          caseId: 'b1',
          reason: 'no pair could be judged for this case',
        },
      },
    ])
    // A stop is about the invocation: the region suite b never reached is
    // uncompared, so the regression suite a found is not the headline.
    expect(resolveGuardVerdict(['a', 'b'], parseRows(both)).outcome).toBe(
      "CAN'T JUDGE",
    )
  })

  it('still reads a row written before the field existed', () => {
    const legacy = JSON.stringify([
      {
        suite: 'a',
        label: 'BETTER',
        arms: { base: [SHA_A], candidate: [SHA_B] },
        possible: 1,
      },
    ])
    expect(parseRows(legacy)?.[0]?.stopped).toBeUndefined()
    expect(resolveGuardVerdict(['a'], parseRows(legacy)).outcome).toBe('BETTER')
  })
})
