import { describe, expect, it } from 'vitest'
import { completionResponse } from './logger-module'

// A machine read refused by the election read cap answers 503 with a
// `Retry-After`, and the completion line is the only line left that says so
// once the response is written. The route alerts exclude exactly that mark, so
// this field is the difference between one crawl wave paging eleven routes and
// paging none (ENG-11848).
describe('the completion line', () => {
  const headers = (extra: Record<string, string> = {}) => ({
    'content-length': '82',
    ...extra,
  })

  it('marks an answer that told the caller when to come back', () => {
    expect(
      completionResponse({
        statusCode: 503,
        headers: headers({ 'retry-after': '10' }),
      }),
    ).toEqual({ statusCode: 503, bytes: 82, retryAfter: '10' })
  })

  // Absent, not null and not empty: a filter reading `response_retryAfter = ""`
  // has to match every ordinary answer, and a key that is present with an empty
  // value would still match — the point is that nothing is written at all.
  it('leaves an answer without a retry hint unmarked', () => {
    const completion = completionResponse({
      statusCode: 500,
      headers: headers(),
    })

    expect(completion).toEqual({ statusCode: 500, bytes: 82 })
    expect(Object.keys(completion)).not.toContain('retryAfter')
  })
})
