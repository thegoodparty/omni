import axios from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetResolvedApiRoots } from './apiRoot'
import { readArmCommit } from './armVersion'

vi.mock('@goodparty_org/test-users', () => ({
  vercelBypassHeaders: () => ({}),
}))

describe('readArmCommit', () => {
  const adapter = axios.defaults.adapter
  const axiosEnv = axios.defaults.env

  afterEach(() => {
    axios.defaults.adapter = adapter
    axios.defaults.env = axiosEnv
    forgetResolvedApiRoots()
  })

  const serve = (answers: (object | number)[]) => {
    let call = 0
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      const answer = answers[Math.min(call++, answers.length - 1)]
      return typeof answer === 'number'
        ? new Response('', { status: answer })
        : Response.json(answer)
    })
    axios.defaults.adapter = 'fetch'
    axios.defaults.env = { ...axiosEnv, fetch }
    return fetch
  }

  it('reads the commit /v1/version serves', async () => {
    serve([{ commit: 'abc' }])
    expect(await readArmCommit('https://arm.invalid', 0)).toBe('abc')
  })

  it('reads `unknown` as no commit, after one retry', async () => {
    const fetch = serve([{ commit: 'unknown' }])
    expect(await readArmCommit('https://arm.invalid', 0)).toBeUndefined()
    expect(fetch.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('retries once after a failure', async () => {
    serve([{ commit: 'abc' }, 502, { commit: 'abc' }])
    expect(await readArmCommit('https://arm.invalid', 0)).toBe('abc')
  })
})
