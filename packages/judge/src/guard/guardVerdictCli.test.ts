import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main, parseRows } from './guardVerdictCli'
import { resolveGuardVerdict } from './guardVerdict'
import { worseSteps } from './resultMapping'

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

describe('the guard reads why pairs went unjudged', () => {
  const unjudged = (notJudgedBy: object) =>
    JSON.stringify([
      {
        suite: 'a',
        label: "CAN'T JUDGE",
        arms: { base: [SHA_A], candidate: [SHA_B] },
        possible: 0,
        notJudgedBy,
      },
    ])

  it('says the preview failed to answer, apart from the judge', () => {
    const verdict = resolveGuardVerdict(
      ['a'],
      parseRows(unjudged({ base: 0, candidate: 2, grader: 0, notRun: 0 })),
    )
    expect(verdict.outcome).toBe("CAN'T JUDGE")
    expect(verdict.note.split('\n')[0]).toBe(
      "CAN'T JUDGE: not every pair the suite needed was judged. This PR's preview failed to answer 2 attempts.",
    )
    expect(verdict.note).toContain(
      "Not judged: this PR's preview failed to answer 2 attempts.",
    )
    expect(verdict.note).not.toContain('the judge failed')
  })

  it('says the judge failed to grade, apart from the arms', () => {
    const verdict = resolveGuardVerdict(
      ['a'],
      parseRows(unjudged({ base: 1, candidate: 0, grader: 1, notRun: 3 })),
    )
    expect(verdict.outcome).toBe("CAN'T JUDGE")
    expect(verdict.note.split('\n')[0]).toBe(
      "CAN'T JUDGE: not every pair the suite needed was judged. Dev (the base) failed to answer 1 attempt; the judge failed to grade 1 pair after retries; 3 attempts never ran because the run stopped.",
    )
    expect(verdict.note).not.toContain('preview failed')
  })

  it("says how the judge's last try ended, and echoes only plain words", () => {
    const verdict = resolveGuardVerdict(
      ['a'],
      parseRows(
        unjudged({
          base: 0,
          candidate: 0,
          grader: 3,
          notRun: 0,
          graderLastTry: {
            length: 2,
            'rate limited': 1,
            '[pwned](https://example.invalid)': 1,
          },
        }),
      ),
    )
    expect(verdict.note.split('\n')[0]).toBe(
      "CAN'T JUDGE: not every pair the suite needed was judged. The judge failed to grade 3 pairs after retries (last try: 2 length, 1 rate limited).",
    )
    expect(verdict.note).toContain(
      'Not judged: the judge failed to grade 3 pairs after retries (last try: 2 length, 1 rate limited).',
    )
    expect(verdict.note).not.toContain('pwned')
  })

  it('still reads a row whose last-try counts it cannot read', () => {
    const verdict = resolveGuardVerdict(
      ['a'],
      parseRows(
        unjudged({
          base: 0,
          candidate: 0,
          grader: 2,
          notRun: 0,
          graderLastTry: { length: -1 },
        }),
      ),
    )
    expect(verdict.outcome).toBe("CAN'T JUDGE")
    expect(verdict.note).toContain(
      'Not judged: the judge failed to grade 2 pairs after retries.',
    )
  })

  it('changes no outcome', () => {
    const rows = parseRows(
      JSON.stringify([
        {
          suite: 'a',
          label: 'VOID',
          arms: { base: [SHA_A], candidate: [SHA_B] },
          possible: 0,
          notJudgedBy: { base: 0, candidate: 0, grader: 4, notRun: 0 },
        },
      ]),
    )
    const verdict = resolveGuardVerdict(['a'], rows)
    expect(verdict.outcome).toBe('VOID')
    expect(verdict.note.split('\n')[0]).toBe(
      'VOID: an arm changed under this suite while it ran, so nothing was compared.',
    )
    expect(verdict.note).toContain(
      'Not judged: the judge failed to grade 4 pairs after retries.',
    )
  })
})

describe('the guard step writes whether the check fails', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const run = (
    rows: readonly object[],
    previewReady = 'true',
    suites = 'a',
    resultsUploaded = true,
  ): Record<string, string> => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-verdict-'))
    const verdicts = join(dir, 'verdicts.json')
    const output = join(dir, 'output')
    writeFileSync(verdicts, JSON.stringify(rows))
    writeFileSync(output, '')
    vi.stubEnv('GUARD_SUITES', suites)
    vi.stubEnv('GUARD_VERDICTS_FILE', verdicts)
    vi.stubEnv('GUARD_EVAL_FILES_FILE', join(dir, 'missing'))
    vi.stubEnv('GUARD_PREVIEW_READY', previewReady)
    vi.stubEnv('GITHUB_OUTPUT', output)
    vi.stubEnv('GITHUB_RUN_ID', '12345')
    const results = join(dir, 'results.json')
    writeFileSync(results, '{}')
    vi.stubEnv('GUARD_RESULTS_FILE', results)
    vi.stubEnv('GUARD_RESULTS_UPLOADED', String(resultsUploaded))
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    main()
    const written: Record<string, string> = {}
    const pattern = /^(\w+)<<(ghadelim_\w+)\n([\s\S]*?)\n\2$/gm
    for (const [, key, , value] of readFileSync(output, 'utf8').matchAll(
      pattern,
    )) {
      if (key !== undefined && value !== undefined) written[key] = value
    }
    return written
  }

  const row = (label: string) => ({
    suite: 'a',
    label,
    arms: { base: [SHA_A], candidate: [SHA_B] },
    possible: 0,
  })

  it('fails on WORSE', () => {
    expect(run([row('WORSE')])).toMatchObject({
      outcome: 'WORSE',
      fails: 'true',
    })
  })

  it.each(['BETTER', 'NO DIFFERENCE FOUND', 'VOID', "CAN'T JUDGE"])(
    'stays green on %s',
    (label) => {
      expect(run([row(label)])).toMatchObject({
        outcome: label,
        fails: 'false',
      })
    },
  )

  it('stays green on a possible regression', () => {
    expect(run([{ ...row('NO DIFFERENCE FOUND'), possible: 2 }])).toMatchObject(
      { outcome: 'NO DIFFERENCE FOUND', fails: 'false' },
    )
  })

  it('stays green when the preview was not ready', () => {
    expect(run([], 'false')).toMatchObject({
      outcome: 'preview not ready',
      fails: 'false',
    })
  })

  it('stays green when a stop outranks a WORSE', () => {
    const stopped = {
      ...row("CAN'T JUDGE"),
      suite: 'b',
      stopped: { side: 'suite', caseId: 'b1', reason: 'no pair' },
    }
    expect(run([row('WORSE'), stopped], 'true', 'a,b')).toMatchObject({
      outcome: "CAN'T JUDGE",
      fails: 'false',
    })
  })

  it('fails on WORSE when another suite crashed', () => {
    expect(run([row('WORSE')], 'true', 'a,b')).toMatchObject({
      outcome: 'judge crashed',
      fails: 'true',
    })
  })

  it('fails on WORSE when the headline is preview not ready', () => {
    expect(run([row('WORSE')], 'false')).toMatchObject({
      outcome: 'preview not ready',
      fails: 'true',
    })
  })

  it('stays green when the judge wrote no verdict', () => {
    expect(run([])).toMatchObject({ outcome: 'judge crashed', fails: 'false' })
  })

  it('tells the author what to do on WORSE', () => {
    const { note } = run([row('WORSE')])
    expect(note).toContain(worseSteps('12345', true))
    expect(note).toContain(
      '`gh run download 12345 -n guard-results -D /tmp/guard-12345`',
    )
    expect(note).toContain('do not add it to the noise list')
    expect(note).toContain('The check stays red until they decide.')
  })

  it('points at the job log when the results were not uploaded', () => {
    const { note } = run([row('WORSE')], 'true', 'a', false)
    expect(note).toContain(worseSteps('12345', false))
    expect(note).toContain('`gh run view 12345 --log > /tmp/guard-12345.log`')
    expect(note).not.toContain('gh run download')
  })

  it('tells the author what to do when a crash outranks the WORSE', () => {
    expect(run([row('WORSE')], 'true', 'a,b').note).toContain(
      worseSteps('12345', true),
    )
  })

  const noSteps = (note: string | undefined) => {
    expect(note).toBeDefined()
    expect(note).not.toContain(worseSteps('12345', true))
    expect(note).not.toContain(worseSteps('12345', false))
  }

  it.each(['BETTER', 'NO DIFFERENCE FOUND', 'VOID', "CAN'T JUDGE"])(
    'gives no WORSE steps on %s',
    (label) => {
      noSteps(run([row(label)]).note)
    },
  )

  it('gives no WORSE steps when a stop outranks a WORSE', () => {
    const stopped = {
      ...row("CAN'T JUDGE"),
      suite: 'b',
      stopped: { side: 'suite', caseId: 'b1', reason: 'no pair' },
    }
    noSteps(run([row('WORSE'), stopped], 'true', 'a,b').note)
  })
})
