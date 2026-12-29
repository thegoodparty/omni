import { describe, expect, it, vi } from 'vitest'
import type { Comparison, GenerateTextFn } from './general-grader'
import suite, {
  checkGraderCase,
  loadCases,
  runGraderCase,
  verdictFor,
  type GraderCase,
} from './generalGrader.eval'

const fakeGrader =
  (preference: Comparison['preference'], reason: string) =>
  (): GenerateTextFn =>
    vi.fn<GenerateTextFn>(async () => ({
      output: { preference, reason },
      finishReason: 'stop',
      totalUsage: { inputTokens: 1, outputTokens: 1 },
    }))

const aCase: GraderCase = {
  id: 'mb-01',
  agent: 'meeting_briefing',
  task: 'Brief the meeting.',
  base: 'base output',
  candidate: 'candidate output',
  expectedVerdict: 'candidate',
  reasoning: 'The candidate found the agenda packet.',
}

describe('general_grader eval suite', () => {
  it('registers every committed case under the suite name', () => {
    expect(suite.name).toBe('general_grader')
    expect(suite.skip).toBeUndefined()
    expect(suite.cases.length).toBeGreaterThanOrEqual(4)
    expect(suite.cases.map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        'mb-real-03',
        'mb-real-05',
        'mb-real-08',
        'cm-real-04',
      ]),
    )
  })

  it('validates the cases file shape with a Zod schema', () => {
    expect(() => loadCases({ cases: [] })).toThrow()
    expect(() =>
      loadCases({
        cases: [{ ...aCase, expectedVerdict: 'neither' }],
      }),
    ).toThrow()
    expect(loadCases({ fixture: 'f', cases: [aCase] })).toEqual([aCase])
  })
})

describe('verdictFor', () => {
  it.each([
    ['A', 'base'],
    ['B', 'candidate'],
    ['same', 'tie'],
  ] as const)('maps preference %s to %s', (preference, expected) => {
    expect(verdictFor(preference)).toBe(expected)
  })
})

describe('checkGraderCase', () => {
  it('passes when the grader preference matches the expected verdict', () => {
    checkGraderCase(aCase)({
      output: { preference: 'B', reason: 'B is better.' },
    })
    checkGraderCase({ ...aCase, expectedVerdict: 'base' })({
      output: { preference: 'A', reason: 'A is better.' },
    })
    checkGraderCase({ ...aCase, expectedVerdict: 'tie' })({
      output: { preference: 'same', reason: 'No difference.' },
    })
  })

  it('fails when the grader preference mismatches, showing both reasons', () => {
    expect(() =>
      checkGraderCase(aCase)({
        output: { preference: 'A', reason: 'A is better.' },
      }),
    ).toThrow(
      /preferred A \(base\), expected candidate\. Grader reason: A is better\. Human reasoning: The candidate found the agenda packet\./,
    )
  })
})

describe('runGraderCase', () => {
  it('grades one pair with a fake model and annotates the grader reason', async () => {
    const generateTextFn = fakeGrader('B', 'B found the agenda packet.')()
    const annotations: { message: string; type: string }[] = []
    const annotate = async (message: string, type: string) => {
      annotations.push({ message, type })
    }

    const output = await runGraderCase(aCase, { annotate, generateTextFn })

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
    expect(() => checkGraderCase(aCase)({ output })).not.toThrow()
  })

  it('fails a mismatching fake reading through the same check', async () => {
    const generateTextFn = fakeGrader('A', 'A is better.')()
    const output = await runGraderCase(aCase, {
      annotate: async () => {},
      generateTextFn,
    })
    expect(() => checkGraderCase(aCase)({ output })).toThrow(/human reasoning/i)
  })
})
