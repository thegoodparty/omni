import axios from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetResolvedApiRoots } from './apiRoot'
import { createArmWatch, readArmCommit } from './armVersion'

vi.mock('@goodparty_org/test-users', () => ({
  vercelBypassHeaders: () => ({}),
}))

const urls = { base: 'https://base.invalid', candidate: 'https://pr.invalid' }

const reader = (answers: Record<string, (string | undefined)[]>) => {
  const calls: Record<string, number> = {}
  return async (url: string) => {
    const index = calls[url] ?? 0
    calls[url] = index + 1
    const list = answers[url] ?? []
    return list[Math.min(index, list.length - 1)]
  }
}

describe('createArmWatch', () => {
  it('records each commit once, in the order seen', async () => {
    const watch = createArmWatch(
      urls,
      reader({
        [urls.base]: ['b1', 'b1', 'b2', undefined],
        [urls.candidate]: ['c1'],
      }),
    )
    await watch.start()
    await watch.observe('base')
    await watch.observe('base')
    await watch.observe('base')
    await watch.observe('candidate')
    expect(watch.seen()).toEqual({
      base: ['b1', 'b2', 'unreadable'],
      candidate: ['c1'],
    })
    expect(watch.candidateMoved()).toBe(false)
  })

  it('reports a candidate that served a new commit as moved', async () => {
    const watch = createArmWatch(
      urls,
      reader({ [urls.base]: ['b1'], [urls.candidate]: ['c1', 'c2'] }),
    )
    await watch.start()
    expect(await watch.observe('candidate')).toBe('c2')
    expect(watch.candidateMoved()).toBe(true)
  })

  it('reports a candidate that stopped answering as moved', async () => {
    const watch = createArmWatch(
      urls,
      reader({ [urls.base]: ['b1'], [urls.candidate]: ['c1', undefined] }),
    )
    await watch.start()
    await watch.observe('candidate')
    expect(watch.candidateMoved()).toBe(true)
  })

  it('cannot tell a move when the candidate never reported a commit', async () => {
    const watch = createArmWatch(
      urls,
      reader({ [urls.base]: ['b1'], [urls.candidate]: [undefined, 'c1'] }),
    )
    await watch.start()
    await watch.observe('candidate')
    expect(watch.candidateMoved()).toBe(false)
  })
})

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
