import type { TestContext } from 'vitest'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { z } from 'zod'
import { annotateWith } from './annotation'
import {
  defineExpectedResultEvalSuite,
  registerSuite,
  vitestGlobals,
  type ExpectedResultEvalCase,
  type VitestGlobals,
} from './expectedResult'
import { judgeModel, judgeStatement } from './general-grader'

vi.mock('./general-grader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./general-grader')>()),
  judgeStatement: vi.fn(),
}))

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
  const annotations: { message: string; type: string }[] = []
  const context = {
    annotate: async (message: string, type: string) => {
      annotations.push({ message, type })
      return { message, type }
    },
  } as TestContext
  return {
    globals: { describe: describeFn, it },
    tests,
    suites,
    context,
    annotations,
  }
}

const noModel = judgeModel({
  generate: async () => {
    throw new Error('the judge model is not stubbed in this test')
  },
})
const judge = vi.mocked(judgeStatement)

describe('defineExpectedResultEvalSuite', () => {
  it('refuses a suite with no name, no cases, or a duplicate id', () => {
    const run = async () => 'out'
    const theCase = { id: 'a', input: {}, check: () => undefined }
    expect(() =>
      defineExpectedResultEvalSuite('', { run, cases: [theCase] }),
    ).toThrow(/needs a name/)
    expect(() =>
      defineExpectedResultEvalSuite('empty', { run, cases: [] }),
    ).toThrow(/has no cases/)
    expect(() =>
      defineExpectedResultEvalSuite('dupes', {
        run,
        cases: [theCase, theCase],
      }),
    ).toThrow(/two cases with id 'a'/)
  })

  it('allows a skipped suite with no cases', () => {
    const suite = defineExpectedResultEvalSuite('skipped', {
      skip: true,
      run: async () => 'out',
      cases: [],
    })
    expect(suite.skip).toBe(true)
    expect(suite.cases).toEqual([])
  })

  it('returns the case and infers its input and its check output from run', () => {
    expect(vitestGlobals()).toBeUndefined()
    type Input = { date: string }
    type Output = { briefingDate: string }
    const build = (cases: ExpectedResultEvalCase<Input, Output>[]) =>
      defineExpectedResultEvalSuite('briefing', {
        run: async (input: Input) => ({ briefingDate: input.date }),
        cases,
      })
    const suite = build([
      {
        id: 'date',
        input: { date: '2026-12-08' },
        check: ({ output }) => {
          expectTypeOf(output).toEqualTypeOf<Output>()
        },
      },
    ])
    expect(suite.isExpectedResultEvalSuite).toBe(true)
    expectTypeOf(suite.cases[0]!.input).toEqualTypeOf<Input>()
    build([
      {
        id: 'wrong-input',
        // @ts-expect-error -- a case's input is the run's own input type
        input: { notADate: 1 },
        check: () => undefined,
      },
    ])
  })
})

describe('registerSuite', () => {
  it('registers a skipped suite without calling its agent or judge', () => {
    const { globals, tests } = fakeVitest()
    const skip = vi.fn((_name: string, body: () => void) => body())
    const run = vi.fn(async () => 'out')
    registerSuite(
      defineExpectedResultEvalSuite('paused', {
        skip: true,
        run,
        cases: [{ id: 'first', input: null, check: () => undefined }],
      }),
      { ...globals, describe: Object.assign(globals.describe, { skip }) },
      noModel,
    )

    expect(skip).toHaveBeenCalledWith('paused', expect.any(Function))
    expect(tests.map(({ id }) => id)).toEqual(['first'])
    expect(run).not.toHaveBeenCalled()
  })

  it('registers one test per case and starts three attempts in parallel without a model for exact checks', async () => {
    const { globals, tests, suites, context } = fakeVitest()
    const release = Promise.withResolvers<void>()
    const run = vi.fn(async (input: string) => {
      await release.promise
      return { briefingDate: input }
    })
    const check = vi.fn(({ output }: { output: { briefingDate: string } }) => {
      expect(output.briefingDate).toBe('2026-12-08')
    })
    judge.mockReset()
    registerSuite(
      defineExpectedResultEvalSuite('briefing', {
        run,
        cases: [{ id: 'date', input: '2026-12-08', check }],
      }),
      globals,
      noModel,
    )

    expect(suites).toEqual(['briefing'])
    expect(tests.map(({ id }) => id)).toEqual(['date'])
    const execution = tests[0]!.run(context)
    try {
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3), {
        timeout: 500,
      })
    } finally {
      release.resolve()
      await execution
    }
    expect(check).toHaveBeenCalledTimes(3)
    expect(judge).not.toHaveBeenCalled()
  })

  it('binds expectResult to each output and fails the case when one statement is false', async () => {
    const { globals, tests, context } = fakeVitest()
    const statement = 'references a concrete budget figure'
    judge.mockReset().mockImplementation(async (_statement, { on }) => {
      const holds = !on.includes('discussion only')
      return {
        holds,
        reason: holds ? 'It names the fee.' : 'The fee is missing.',
      }
    })
    let attempt = 0
    registerSuite(
      defineExpectedResultEvalSuite('briefing', {
        run: async () => ({
          summary: ++attempt === 2 ? 'discussion only' : 'fee: $125',
        }),
        cases: [
          {
            id: 'fee',
            input: null,
            check: ({ expectResult }) => {
              expectResult(statement)
            },
          },
        ],
      }),
      globals,
      noModel,
    )

    await expect(tests[0]!.run(context)).rejects.toThrow(
      'attempt 2: references a concrete budget figure\nThe fee is missing.',
    )
    expect(judge).toHaveBeenCalledTimes(3)
    expect(judge).toHaveBeenCalledWith(statement, {
      on: JSON.stringify({ summary: 'discussion only' }, null, 2),
    })
  })

  it('fails the case when an exact check fails on just one attempt', async () => {
    const { globals, tests, context } = fakeVitest()
    let attempt = 0
    const check = vi.fn(({ output }: { output: string }) => {
      expect(output, 'briefing status').toBe('ready')
    })
    registerSuite(
      defineExpectedResultEvalSuite('briefing', {
        run: async () => (++attempt === 2 ? 'waiting' : 'ready'),
        cases: [{ id: 'status', input: null, check }],
      }),
      globals,
      noModel,
    )

    await expect(tests[0]!.run(context)).rejects.toMatchObject({
      errors: [
        {
          message: expect.stringContaining('attempt 2: briefing status'),
          cause: { actual: 'waiting', expected: 'ready' },
        },
      ],
    })
    expect(check).toHaveBeenCalledTimes(3)
  })

  it('records the run and structured judge evidence', async () => {
    const { globals, tests, context, annotations } = fakeVitest()
    registerSuite(
      defineExpectedResultEvalSuite('gate', {
        run: async (input: string, ctx) => {
          await ctx.annotate(`step for ${input}`, 'step')
          return `ran ${input}`
        },
        cases: [
          {
            id: 'clean',
            input: 'draft',
            check: async ({ output, judgeModel }) => {
              const { answer } = await judgeModel(
                z.object({ answer: z.string() }),
                `Is this clean? ${output}`,
              )
              expect(answer).toBe('clean')
            },
          },
        ],
      }),
      globals,
      judgeModel({
        model: 'judge-model',
        generate: async () => ({
          output: { answer: 'clean' },
          usage: { inputTokens: 1, outputTokens: 1 },
          finishReason: 'stop',
          tries: 1,
        }),
      }),
    )
    await tests[0]!.run(context)
    expect(annotations.filter(({ type }) => type === 'attempt')).toHaveLength(3)
    expect(annotations.map(({ message }) => message)).toEqual(
      expect.arrayContaining(
        [1, 2, 3].flatMap((attempt) => [
          `attempt ${attempt}: step for draft`,
          `attempt ${attempt}: run output: ran draft`,
          `attempt ${attempt}: judge prompt: Is this clean? ran draft`,
          `attempt ${attempt}: judge answer: {\n  "answer": "clean"\n}`,
        ]),
      ),
    )
  })
})

it('writes the annotation a case hands it unchanged', async () => {
  const { context, annotations } = fakeVitest()
  const message = 'case triangulation-distinctive-group-under-thin-context'
  await annotateWith(context)(message, 'step')
  expect(annotations[0]!.message).toBe(message)
})
