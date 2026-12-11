import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APICallError, LoadAPIKeyError } from 'ai'
import {
  forgetStop,
  noPairsStop,
  readStop,
  readStopFile,
  stopRun,
  suiteStopped,
} from './stop'

afterEach(() => {
  forgetStop()
  vi.unstubAllEnvs()
})

const refusal = (statusCode: number) =>
  new APICallError({
    message: `invalid x-api-key: sk-ant-${statusCode}`,
    url: 'https://api.anthropic.test/v1/messages',
    requestBodyValues: { messages: 'the case input' },
    statusCode,
    isRetryable: false,
  })

describe('readStop', () => {
  it('reads a missing provider key as the grader refusing credentials', () => {
    expect(
      readStop(new LoadAPIKeyError({ message: 'no key' }), 'a1'),
    ).toMatchObject({
      side: 'grader',
      caseId: 'a1',
      reason: 'the grader could not load its provider API key',
    })
  })

  it.each([401, 403])(
    'reads a %i from the grader as refused credentials',
    (status) => {
      const stop = readStop(refusal(status), 'a1')
      expect(stop?.side).toBe('grader')
      expect(stop?.reason).toBe(
        `the grader's provider refused its credentials (${status})`,
      )
    },
  )

  it('never carries the provider message, the case input or the key', () => {
    const stop = readStop(refusal(401), 'a1')
    const printed = JSON.stringify(stop)
    expect(printed).not.toContain('sk-ant')
    expect(printed).not.toContain('the case input')
    expect(printed).not.toContain('api.anthropic.test')
  })

  it('leaves a retryable or server error to the case', () => {
    expect(readStop(refusal(529), 'a1')).toBeUndefined()
    expect(readStop(refusal(500), 'a1')).toBeUndefined()
    expect(readStop(new Error('timeout'), 'a1')).toBeUndefined()
  })
})

describe('the stop state', () => {
  it('keeps the first cause and ignores a later one', () => {
    stopRun(noPairsStop('a1'))
    stopRun({ side: 'grader', caseId: 'a2', reason: 'later' })
    expect(suiteStopped()).toMatchObject({ caseId: 'a1' })
  })

  it('writes the reason the moment it is recorded, not at the end of the run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'judge-stop-'))
    try {
      const path = join(dir, 'stop.json')
      vi.stubEnv('JUDGE_STOP_FILE', path)
      // A sibling's queued file reads this at registration, while this worker
      // still has attempts in flight, so the file has to exist now.
      stopRun(noPairsStop('a1'))
      expect(readStopFile(path)).toEqual(noPairsStop('a1'))
      expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
        side: 'suite',
        caseId: 'a1',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('records the stop even with no file to write', () => {
    vi.stubEnv('JUDGE_STOP_FILE', undefined)
    stopRun(noPairsStop('a1'))
    expect(suiteStopped()).toMatchObject({ caseId: 'a1' })
  })
})

describe('noPairsStop', () => {
  it('names each side that failed, once, in a fixed order', () => {
    expect(noPairsStop('a1', ['grader', 'candidate', 'grader']).reason).toBe(
      'no pair could be judged for this case (the candidate failed to answer, the grader failed to grade)',
    )
    expect(noPairsStop('a1').reason).toBe(
      'no pair could be judged for this case',
    )
  })
})
