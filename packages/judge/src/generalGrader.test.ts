import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Comparison, GenerateTextFn } from './general-grader'
import type { GraderCase } from './generalGrader.eval'

const fakeGrader =
  (preference: Comparison['preference'], reason: string) =>
  (): GenerateTextFn =>
    vi.fn<GenerateTextFn>(async () => ({
      output: { preference, reason },
      finishReason: 'stop',
      totalUsage: { inputTokens: 1, outputTokens: 1 },
    }))

const loadEval = async (casesFile: string | undefined) => {
  vi.resetModules()
  vi.stubEnv('JUDGE_GRADER_CASES', casesFile ?? '')
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const mod = await import('./generalGrader.eval')
  return { mod, info }
}

const writeLines = (lines: string[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'grader-cases-'))
  const file = path.join(dir, 'cases.jsonl')
  writeFileSync(file, `${lines.join('\n')}\n`)
  return file
}

const aCase: GraderCase = {
  id: 'mb-01',
  agent: 'meeting_briefing',
  task: 'Brief the meeting.',
  base: 'base output',
  candidate: 'candidate output',
  expectedVerdict: 'candidate',
  reasoning: 'The candidate found the agenda packet.',
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('general_grader eval suite', () => {
  it('exports a skipped suite and notes why when JUDGE_GRADER_CASES is unset', async () => {
    const { mod, info } = await loadEval(undefined)
    expect(mod.default.skip).toBe(true)
    expect(mod.default.cases).toEqual([])
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('JUDGE_GRADER_CASES'),
    )
  })

  it('exports a skipped suite when the cases file is missing', async () => {
    const { mod, info } = await loadEval('/tmp/does-not-exist-grader-cases')
    expect(mod.default.skip).toBe(true)
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('does not point to an existing file'),
    )
  })

  it('reads the cases JSONL from JUDGE_GRADER_CASES', async () => {
    const { mod, info } = await loadEval(writeLines([JSON.stringify(aCase)]))
    expect(mod.default.skip).toBe(false)
    expect(mod.default.cases.map(({ id }) => id)).toEqual([aCase.id])
    expect(mod.default.cases[0]!.input).toEqual(aCase)
    expect(info).not.toHaveBeenCalled()
  })

  it('refuses a malformed JSONL line', async () => {
    await expect(
      loadEval(writeLines([JSON.stringify(aCase), '{"id":"broken"}'])),
    ).rejects.toThrow(/invalid grader case/)
  })
})

describe('checkGraderCase', () => {
  it.each([
    ['A', 'base'],
    ['B', 'candidate'],
    ['same', 'tie'],
  ] as const)('maps preference %s to %s', async (preference, expected) => {
    const { mod } = await loadEval(undefined)
    expect(mod.verdictFor(preference)).toBe(expected)
  })

  it('passes when the grader preference matches the expected verdict', async () => {
    const { mod } = await loadEval(undefined)
    mod.checkGraderCase(aCase)({
      output: { preference: 'B', reason: 'B is better.' },
    })
    mod.checkGraderCase({ ...aCase, expectedVerdict: 'base' })({
      output: { preference: 'A', reason: 'A is better.' },
    })
    mod.checkGraderCase({ ...aCase, expectedVerdict: 'tie' })({
      output: { preference: 'same', reason: 'No difference.' },
    })
  })

  it('fails when the grader preference mismatches, showing both reasons', async () => {
    const { mod } = await loadEval(undefined)
    expect(() =>
      mod.checkGraderCase(aCase)({
        output: { preference: 'A', reason: 'A is better.' },
      }),
    ).toThrow(
      /preferred A \(base\), expected candidate\. Grader reason: A is better\. Human reasoning: The candidate found the agenda packet\./,
    )
  })
})

describe('runGraderCase', () => {
  it('grades one pair with a fake model and annotates the grader reason', async () => {
    const { mod } = await loadEval(undefined)
    const generateTextFn = fakeGrader('B', 'B found the agenda packet.')()
    const annotations: { message: string; type: string }[] = []
    const annotate = async (message: string, type: string) => {
      annotations.push({ message, type })
    }

    const output = await mod.runGraderCase(aCase, { annotate, generateTextFn })

    expect(output).toEqual({
      preference: 'B',
      reason: 'B found the agenda packet.',
    })
    expect(generateTextFn).toHaveBeenCalledTimes(1)
    const call = vi.mocked(generateTextFn).mock.calls[0]![0]
    expect(call.prompt).toContain(aCase.task)
    expect(call.prompt).toContain(aCase.base)
    expect(call.prompt).toContain(aCase.candidate)
    expect(call.tools).toMatchObject({
      web_search: {
        type: 'provider',
        id: 'anthropic.web_search_20250305',
      },
    })
    expect(annotations).toEqual([
      {
        message: 'grader reason: B found the agenda packet.',
        type: 'grader-reason',
      },
    ])
    expect(() => mod.checkGraderCase(aCase)({ output })).not.toThrow()
  })

  it('fails a mismatching fake reading through the same check', async () => {
    const { mod } = await loadEval(undefined)
    const generateTextFn = fakeGrader('A', 'A is better.')()
    const output = await mod.runGraderCase(aCase, {
      annotate: async () => {},
      generateTextFn,
    })
    expect(() => mod.checkGraderCase(aCase)({ output })).toThrow(
      /human reasoning/i,
    )
  })
})
