import type { TestContext } from 'vitest'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { z } from 'zod'
import { annotateWith } from './annotation'
import {
  ATTEMPTS_PER_CASE,
  defineExpectedResultEvalSuite,
  registerSuite,
  vitestGlobals,
  type ExpectedResultEvalSuite,
  type VitestGlobals,
} from './expectedResult'
import { createJudgeModel, type JudgeGenerateObjectFn } from './judgeModel'
import { judgeStatement } from './judgeStatement'

vi.mock('./judgeStatement', () => ({ judgeStatement: vi.fn() }))

// Fake `describe`/`it`: they collect what the helper registers instead of
// running anything, so a test drives one case's callback itself.
const fakeVitest = () => {
  const tests: { id: string; run: (context: TestContext) => Promise<void> }[] =
    []
  const suites: string[] = []
  const it = {
    concurrent: (id: string, run: (context: TestContext) => Promise<void>) => {
      tests.push({ id, run })
    },
  } as unknown as VitestGlobals['it']
  const describeFn = ((name: string, body: () => void) => {
    suites.push(name)
    body()
  }) as unknown as VitestGlobals['describe']
  return { globals: { describe: describeFn, it }, tests, suites }
}

// A test's `annotate` and `expect`, recording rather than throwing, so a
// failure is readable as "which attempt disagreed".
const recordingContext = () => {
  const annotations: { message: string; type: string }[] = []
  const failures: string[] = []
  const context = {
    annotate: async (message: string, type: string) => {
      annotations.push({ message, type })
      return { message, type }
    },
    expect: ((actual: unknown, message?: string) => ({
      toEqual: (expected: unknown) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${message}: ${JSON.stringify(actual)}`)
        }
      },
    })) as unknown as TestContext['expect'],
  } as TestContext
  return { context, annotations, failures }
}

const modelAnswering =
  (answer: unknown): JudgeGenerateObjectFn =>
  async () => ({ object: answer, usage: { inputTokens: 1, outputTokens: 1 } })

const judgeModelWith = (generateObjectFn: JudgeGenerateObjectFn) =>
  createJudgeModel({
    env: { JUDGE_MODEL: 'anthropic/claude-sonnet-5-5' },
    resolveModel: () => 'judge-model',
    generateObjectFn,
  })

describe('defineExpectedResultEvalSuite', () => {
  it('refuses a suite with no name, no cases, or a duplicate id', () => {
    const run = async () => 'out'
    const judge = async () => ({ passed: true })
    expect(() =>
      defineExpectedResultEvalSuite('', {
        run,
        judge,
        cases: [{ id: 'a', input: {}, expected: { passed: true } }],
      }),
    ).toThrow(/needs a name/)
    expect(() =>
      defineExpectedResultEvalSuite('empty', { run, judge, cases: [] }),
    ).toThrow(/has no cases/)
    expect(() =>
      defineExpectedResultEvalSuite('dupes', {
        run,
        judge,
        cases: [
          { id: 'a', input: {}, expected: { passed: true } },
          { id: 'a', input: {}, expected: { passed: true } },
        ],
      }),
    ).toThrow(/two cases with id 'a'/)
  })

  it('returns the suite and registers nothing outside Vitest', () => {
    expect(vitestGlobals()).toBeUndefined()
    const suite = defineExpectedResultEvalSuite('outside-vitest', {
      run: async () => 'out',
      judge: async () => ({ passed: true }),
      cases: [{ id: 'a', input: {}, expected: { passed: true } }],
    })
    expect(suite.name).toBe('outside-vitest')
    expect(suite.isExpectedResultEvalSuite).toBe(true)
  })

  it('infers Input from run and Judgment from judge, so a mismatched case fails to compile', () => {
    type Input = { draft: string }
    type Judgment = { passed: boolean; reason: string }
    const build = (
      cases: { id: string; input: Input; expected: Judgment }[],
    ): ExpectedResultEvalSuite<Input, string, Judgment> =>
      defineExpectedResultEvalSuite('inferred', {
        run: async (input: Input) => input.draft,
        judge: async (output: string) => ({
          passed: output.length > 0,
          reason: output,
        }),
        cases,
      })
    const suite = build([
      {
        id: 'a',
        input: { draft: 'x' },
        expected: { passed: true, reason: 'x' },
      },
    ])
    expectTypeOf(suite.cases[0]!.input).toEqualTypeOf<Input>()
    expectTypeOf(suite.cases[0]!.expected).toEqualTypeOf<Judgment>()
    // The two calls below are the type-level assertion: `tsc` fails on this
    // file if either `@ts-expect-error` stops being an error.
    build([
      {
        id: 'b',
        // @ts-expect-error -- a case's input is the run's own input type
        input: { notADraft: 1 },
        expected: { passed: true, reason: 'x' },
      },
    ])
    build([
      {
        id: 'c',
        input: { draft: 'x' },
        // @ts-expect-error -- a case's expected is the judge's return type
        expected: { passed: 'yes' },
      },
    ])
  })
})

describe('registerSuite', () => {
  it('registers one concurrent test per case under the suite name', () => {
    const { globals, tests, suites } = fakeVitest()
    registerSuite(
      {
        name: 'gate',
        isExpectedResultEvalSuite: true,
        run: async () => 'out',
        judge: async () => ({ passed: true }),
        cases: [
          { id: 'clean', input: {}, expected: { passed: true } },
          { id: 'leak', input: {}, expected: { passed: false } },
        ],
      },
      globals,
      judgeModelWith(modelAnswering('clean')),
    )
    expect(suites).toEqual(['gate'])
    expect(tests.map(({ id }) => id)).toEqual(['clean', 'leak'])
  })

  it('starts all three attempts before any finish and passes when each reproduces the expected', async () => {
    const { globals, tests } = fakeVitest()
    const release = Promise.withResolvers<void>()
    const run = vi.fn(async () => {
      await release.promise
      return 'out'
    })
    registerSuite(
      {
        name: 'gate',
        isExpectedResultEvalSuite: true,
        run,
        judge: async () => ({ passed: true }),
        cases: [{ id: 'clean', input: {}, expected: { passed: true } }],
      },
      globals,
      judgeModelWith(modelAnswering('clean')),
    )
    const { context, failures } = recordingContext()
    const execution = tests[0]!.run(context)
    try {
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3), {
        timeout: 500,
      })
    } finally {
      release.resolve()
      await execution
    }
    expect(failures).toEqual([])
  })

  it('fails the case when any attempt disagrees, naming the attempt', async () => {
    const { globals, tests } = fakeVitest()
    let attempt = 0
    registerSuite(
      {
        name: 'gate',
        isExpectedResultEvalSuite: true,
        run: async () => 'out',
        judge: async () => ({ passed: ++attempt !== 2 }),
        cases: [{ id: 'clean', input: {}, expected: { passed: true } }],
      },
      globals,
      judgeModelWith(modelAnswering('clean')),
    )
    const { context, failures, annotations } = recordingContext()
    await tests[0]!.run(context)
    expect(failures).toEqual(['attempt 2: {"passed":false}'])
    expect(annotations.some(({ type }) => type === 'expected-vs-actual')).toBe(
      true,
    )
  })

  it('records every step of an attempt: run step, attempt, output, prompt, answer, judgment', async () => {
    const { globals, tests } = fakeVitest()
    registerSuite(
      {
        name: 'gate',
        isExpectedResultEvalSuite: true,
        run: async (input: string, ctx) => {
          await ctx.annotate(`step for ${input}`, 'step')
          return `ran ${input}`
        },
        judge: async (output, ctx) => ({
          passed:
            (
              await ctx.judgeModel(
                z.object({ answer: z.string() }),
                `Is this clean? ${output}`,
              )
            ).answer === 'clean',
        }),
        cases: [{ id: 'clean', input: 'draft', expected: { passed: true } }],
      },
      globals,
      judgeModelWith(modelAnswering({ answer: 'clean' })),
    )
    const { context, annotations, failures } = recordingContext()
    await tests[0]!.run(context)
    expect(failures).toEqual([])
    const types = new Set(annotations.map(({ type }) => type))
    for (const type of [
      'step',
      'attempt',
      'run-output',
      'judge-prompt',
      'judge-answer',
      'judgment',
    ]) {
      expect(types).toContain(type)
    }
    expect(annotations.filter(({ type }) => type === 'attempt')).toHaveLength(
      ATTEMPTS_PER_CASE,
    )
  })

  it('truncates a long run output in the record', async () => {
    const { globals, tests } = fakeVitest()
    registerSuite(
      {
        name: 'long',
        isExpectedResultEvalSuite: true,
        run: async () => 'a long answer. '.repeat(1_000),
        judge: async () => ({ passed: true }),
        cases: [{ id: 'long', input: {}, expected: { passed: true } }],
      },
      globals,
      judgeModelWith(modelAnswering('clean')),
    )
    const { context, annotations } = recordingContext()
    await tests[0]!.run(context)
    const output = annotations.find(({ type }) => type === 'run-output')!
    expect(output.message.length).toBeLessThan(5_000)
    expect(output.message).toContain('more characters')
  })

  it('runs a suite that never calls judgeModel with no JUDGE_MODEL set', async () => {
    const { globals, tests } = fakeVitest()
    registerSuite(
      {
        name: 'deterministic',
        isExpectedResultEvalSuite: true,
        run: async () => 'out',
        judge: async () => ({ passed: true }),
        cases: [{ id: 'clean', input: {}, expected: { passed: true } }],
      },
      globals,
      createJudgeModel({ env: {} }),
    )
    const { context, failures } = recordingContext()
    await tests[0]!.run(context)
    expect(failures).toEqual([])
  })

  it('fails the test with a sentence naming JUDGE_MODEL when it is unset', async () => {
    const { globals, tests } = fakeVitest()
    registerSuite(
      {
        name: 'needs-model',
        isExpectedResultEvalSuite: true,
        run: async () => 'out',
        judge: async (_output, ctx) => {
          await ctx.judgeModel(z.object({}), 'prompt')
          return { passed: true }
        },
        cases: [{ id: 'clean', input: {}, expected: { passed: true } }],
      },
      globals,
      createJudgeModel({ env: {} }),
    )
    const { context } = recordingContext()
    await expect(tests[0]!.run(context)).rejects.toThrow(/JUDGE_MODEL is not/)
  })
})

describe('case checks', () => {
  it('binds expectThat to each fresh output and fails if any of the three judgments is false', async () => {
    const { globals, tests } = fakeVitest()
    const { context } = recordingContext()
    Object.assign(context, { expect })
    const statement = 'The briefing names the permit fee.'
    const judge = vi.mocked(judgeStatement)
    judge.mockReset()
    judge.mockResolvedValueOnce({ holds: true, reason: 'It names the fee.' })
    judge.mockResolvedValueOnce({ holds: false, reason: 'The fee is missing.' })
    judge.mockResolvedValueOnce({ holds: true, reason: 'It names the fee.' })
    let attempt = 0

    vi.stubGlobal('describe', globals.describe)
    vi.stubGlobal('it', globals.it)
    try {
      defineExpectedResultEvalSuite('briefing', {
        run: async (meetingDate: string) => ({
          meetingDate,
          attempt: ++attempt,
        }),
        cases: [
          {
            id: 'fee',
            input: '2026-12-08',
            check: async ({ output, expect, expectThat }) => {
              expectTypeOf(output).toEqualTypeOf<{
                meetingDate: string
                attempt: number
              }>()
              expect(output.meetingDate).toBe('2026-12-08')
              await expectThat(statement)
            },
          },
        ],
      })
    } finally {
      vi.unstubAllGlobals()
    }

    expect(tests.map(({ id }) => id)).toEqual(['fee'])
    await expect(tests[0]!.run(context)).rejects.toThrow(
      'attempt 2: The briefing names the permit fee.\nThe fee is missing.',
    )
    expect(judge.mock.calls).toEqual(
      [1, 2, 3].map((n) => [
        statement,
        {
          on: JSON.stringify(
            { meetingDate: '2026-12-08', attempt: n },
            null,
            2,
          ),
        },
      ]),
    )
  })

  it('runs a deterministic case check three times without using a model', async () => {
    const { globals, tests } = fakeVitest()
    const { context } = recordingContext()
    Object.assign(context, { expect })
    const judge = vi.mocked(judgeStatement)
    judge.mockReset()
    const run = vi.fn(async () => ({ claims: [] }))

    vi.stubGlobal('describe', globals.describe)
    vi.stubGlobal('it', globals.it)
    try {
      defineExpectedResultEvalSuite('no-meeting', {
        run,
        cases: [
          {
            id: 'no-claims',
            input: null,
            check: ({ output, expect }) =>
              expect(output.claims).toHaveLength(0),
          },
        ],
      })
    } finally {
      vi.unstubAllGlobals()
    }

    await tests[0]!.run(context)
    expect(run).toHaveBeenCalledTimes(3)
    expect(judge).not.toHaveBeenCalled()
  })
})

describe('annotateWith', () => {
  it('writes the message a case hands it, unchanged', async () => {
    const { context, annotations } = recordingContext()
    const message = 'case triangulation-distinctive-group-under-thin-context'
    await annotateWith(context)(message, 'step')
    expect(annotations[0]!.message).toBe(message)
  })

  // Every string a whole case records comes back as the case wrote it, at every
  // depth: the run's own annotate, the prompt a judge model was given, its
  // answer, and the judgment.
  it('keeps every annotation a whole case records exactly as it was written', async () => {
    const prompt = 'Judge with a prompt the case wrote'
    const answer = 'the model answer, verbatim'
    const { globals, tests } = fakeVitest()
    registerSuite(
      {
        name: 'verbatim',
        isExpectedResultEvalSuite: true,
        run: async (_input, ctx) => {
          await ctx.annotate('a step the case wrote', 'step')
          return { body: 'the run output' }
        },
        judge: async (_output, ctx) => ({
          answer: (
            await ctx.judgeModel(z.object({ answer: z.string() }), prompt)
          ).answer,
        }),
        cases: [{ id: 'verbatim', input: {}, expected: { answer: 'x' } }],
      },
      globals,
      judgeModelWith(modelAnswering({ answer })),
    )
    const { context, annotations } = recordingContext()
    // The case fails on the mismatch, which is what makes it record the
    // expected-vs-actual annotation too.
    await tests[0]!.run(context).catch(() => undefined)
    const messages = annotations.map(({ message }) => message)
    expect(messages).toContain('a step the case wrote')
    expect(messages).toContain('run output: {\n  "body": "the run output"\n}')
    expect(messages).toContain(`judge prompt: ${prompt}`)
    expect(messages).toContain(`judge answer: {\n  "answer": "${answer}"\n}`)
    const mismatch = annotations.find(
      ({ type }) => type === 'expected-vs-actual',
    )!
    expect(mismatch.message).toContain(`actual: {\n  "answer": "${answer}"\n}`)
  })
})
