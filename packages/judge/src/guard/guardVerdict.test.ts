import { describe, expect, it } from 'vitest'
import { resolveGuardVerdict } from './guardVerdict'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)

const row = (suite: string, label: string, base = [SHA_A]) => ({
  suite,
  label,
  arms: { base, candidate: [SHA_C] },
})

describe('resolveGuardVerdict', () => {
  it('reads a missing verdicts file as a crash', () => {
    expect(resolveGuardVerdict(['a'], undefined).outcome).toBe('judge crashed')
    expect(resolveGuardVerdict(['a'], []).outcome).toBe('judge crashed')
  })

  it('reads no requested suite as no suite reached', () => {
    expect(resolveGuardVerdict([], undefined)).toEqual({
      outcome: 'no_suite_reached',
      worseSuites: [],
      note: 'No suite ran.',
    })
  })

  it('maps each label', () => {
    for (const label of [
      'BETTER',
      'NO DIFFERENCE FOUND',
      'WORSE',
      'VOID',
      "CAN'T JUDGE",
    ]) {
      expect(resolveGuardVerdict(['a'], [row('a', label)]).outcome).toBe(label)
    }
  })

  it('collapses several suites to the worst and lists each with its arms', () => {
    const verdict = resolveGuardVerdict(
      ['a', 'b'],
      [row('a', 'BETTER'), row('b', 'WORSE')],
    )
    expect(verdict.outcome).toBe('WORSE')
    expect(verdict.note).toContain(
      '- `a`: BETTER (base aaaaaaa, candidate ccccccc).',
    )
    expect(verdict.note).toContain('- `b`: WORSE')
  })

  it('fails on a WORSE suite that a crash elsewhere outranks', () => {
    const verdict = resolveGuardVerdict(['a', 'b'], [row('a', 'WORSE')])
    expect(verdict.outcome).toBe('judge crashed')
    expect(verdict.worseSuites).toEqual(['a'])
    expect(verdict.note.split('\n')[0]).toBe(
      'The judge crashed or reported no verdict. This check fails because `a` was WORSE.',
    )
  })

  it('fails on a WORSE suite when the headline is preview not ready', () => {
    const verdict = resolveGuardVerdict(['a'], [row('a', 'WORSE')], false)
    expect(verdict.outcome).toBe('preview not ready')
    expect(verdict.worseSuites).toEqual(['a'])
    expect(verdict.note).toContain('This check fails because `a` was WORSE.')
  })

  it('does not repeat the failure when the headline is WORSE', () => {
    const verdict = resolveGuardVerdict(
      ['a', 'b'],
      [row('a', 'WORSE'), row('b', 'VOID')],
    )
    expect(verdict.outcome).toBe('WORSE')
    expect(verdict.worseSuites).toEqual(['a'])
    expect(verdict.note).not.toContain('because')
  })

  it('does not fail on a WORSE suite that a base move voided', () => {
    const verdict = resolveGuardVerdict(
      ['a'],
      [row('a', 'WORSE', [SHA_A, SHA_B])],
      true,
      new Map([['a', { kind: 'moved_under_suite', from: SHA_A, to: SHA_B }]]),
    )
    expect(verdict.outcome).toBe('VOID')
    expect(verdict.worseSuites).toEqual([])
  })

  it("names the failure that stopped the run, and stays CAN'T JUDGE", () => {
    const verdict = resolveGuardVerdict(
      ['a'],
      [
        {
          ...row('a', "CAN'T JUDGE"),
          stopped: {
            side: 'grader',
            caseId: 'a1-baseline',
            reason: "the grader's provider refused its credentials (401)",
          },
        },
      ],
    )
    expect(verdict.outcome).toBe("CAN'T JUDGE")
    expect(verdict.note).toContain(
      "The run stopped at grader on `a1-baseline`: the grader's provider refused its credentials (401), so the rest of the invocation never ran.",
    )
  })

  it('never echoes a commit that is not a SHA', () => {
    const verdict = resolveGuardVerdict(
      ['a'],
      [
        {
          suite: 'a',
          label: 'BETTER',
          arms: { base: [SHA_A], candidate: ['[x](https://evil.example)'] },
        },
      ],
    )
    expect(verdict.note).toContain('candidate not a commit')
    expect(verdict.note).not.toContain('evil')
  })

  it('voids a suite the base moved under, and notes a move elsewhere', () => {
    const verdict = resolveGuardVerdict(
      ['a', 'b'],
      [row('a', 'WORSE', [SHA_A, SHA_B]), row('b', 'BETTER', [SHA_A, SHA_B])],
      true,
      new Map([
        ['a', { kind: 'moved_under_suite', from: SHA_A, to: SHA_B }],
        ['b', { kind: 'moved_elsewhere', from: SHA_A, to: SHA_B }],
      ]),
    )
    expect(verdict.outcome).toBe('VOID')
    expect(verdict.note).toContain('- `a`: VOID')
    expect(verdict.note).toContain('that change reaches this suite')
    expect(verdict.note).toContain('- `b`: BETTER')
    expect(verdict.note).toContain('so the verdict stands')
  })

  it('voids a suite when git could not say what the base changed', () => {
    expect(
      resolveGuardVerdict(
        ['a'],
        [row('a', 'BETTER', [SHA_A, SHA_B])],
        true,
        new Map([['a', { kind: 'unknown', from: SHA_A, to: SHA_B }]]),
      ).outcome,
    ).toBe('VOID')
  })

  it('names possible regressions under the suite without changing its outcome', () => {
    const verdict = resolveGuardVerdict(
      ['a', 'b', 'c'],
      [
        { ...row('a', 'NO DIFFERENCE FOUND'), possible: 2 },
        { ...row('b', 'BETTER'), possible: 1 },
        { ...row('c', 'BETTER'), possible: 0 },
      ],
    )
    expect(verdict.outcome).toBe('NO DIFFERENCE FOUND')
    expect(verdict.note).toContain(
      '- `a`: NO DIFFERENCE FOUND (base aaaaaaa, candidate ccccccc). 2 possible regressions: confirmed once, not by the re-check, so not WORSE.',
    )
    expect(verdict.note).toContain('ccccccc). 1 possible regression:')
    expect(verdict.note.split('\n').at(-1)).toBe(
      '- `c`: BETTER (base aaaaaaa, candidate ccccccc).',
    )
  })

  it('reads a requested suite with no row as a crash', () => {
    expect(resolveGuardVerdict(['a', 'b'], [row('a', 'BETTER')]).outcome).toBe(
      'judge crashed',
    )
  })

  it('reads an unknown label as a crash', () => {
    expect(resolveGuardVerdict(['a'], [row('a', 'MAYBE')]).outcome).toBe(
      'judge crashed',
    )
  })

  it('reports a preview that never served the commit as not ready, not a crash', () => {
    expect(
      resolveGuardVerdict(['chief_of_staff'], undefined, false).outcome,
    ).toBe('preview not ready')
  })
})
