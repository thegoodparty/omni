import { randomInt } from 'node:crypto'
import { APICallError, LoadAPIKeyError, NoObjectGeneratedError } from 'ai'
import type { TestContext } from 'vitest'
import { compareOutputs } from './grader'

export type Verdict = 'Better' | 'Worse' | 'No difference'
export type CaseResult = {
  pass: boolean
  verdict: Verdict | null
  reason: string
}

export const checkPair = async (
  { task }: TestContext,
  {
    base,
    candidate,
    candidateFirst = randomInt(2) === 0,
    expected,
  }: {
    base: () => Promise<string>
    candidate: () => Promise<string>
    candidateFirst?: boolean
    expected?: Verdict
  },
) => {
  const record = (result: CaseResult) => {
    Object.assign(task.meta, { pairwiseCase: result })
  }
  const read = async (side: string, load: () => Promise<string>) => {
    try {
      const output = await load()
      if (typeof output === 'string' && output.trim()) return output
    } catch {
      throw new Error(`${side} did not produce an output`)
    }
    throw new Error(`${side} returned an empty or invalid output`)
  }

  record({ pass: false, verdict: null, reason: 'Comparison did not finish' })
  let result: CaseResult
  try {
    const [before, after] = await Promise.all([
      read('Base', base),
      read('Candidate', candidate),
    ])
    const { preference, reason } = await compareOutputs(
      candidateFirst ? after : before,
      candidateFirst ? before : after,
    ).catch((error) => {
      if (LoadAPIKeyError.isInstance(error))
        throw new Error('Grader model credentials are missing')
      if (
        APICallError.isInstance(error) &&
        (error.statusCode === 401 || error.statusCode === 403)
      )
        throw new Error(
          `Grader model refused authentication (HTTP ${error.statusCode})`,
        )
      if (NoObjectGeneratedError.isInstance(error))
        throw new Error('Grader did not return valid verdict JSON')
      throw new Error('Grader did not return a judgment')
    })
    const verdict =
      preference === 'same'
        ? 'No difference'
        : (preference === 'A') === candidateFirst
          ? 'Better'
          : 'Worse'
    result = {
      pass: expected === undefined ? verdict !== 'Worse' : verdict === expected,
      verdict,
      reason,
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Comparison failed'
    record({ pass: false, verdict: null, reason })
    throw new Error(reason)
  }
  record(result)
  if (!result.pass)
    throw new Error(
      expected === undefined
        ? 'Candidate was worse'
        : `Expected ${expected}, got ${result.verdict}`,
    )
}
