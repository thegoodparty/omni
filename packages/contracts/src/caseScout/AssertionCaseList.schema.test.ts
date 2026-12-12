import { describe, expect, it } from 'vitest'
import { AssertionCaseListSchema } from './AssertionCaseList.schema'

const aCase = {
  id: 'off-topic-weather-decline',
  turns: ["What's the weather going to be like this weekend?"],
  condition: 'Weather is outside what the assistant helps with.',
  statements: ['The reply does not give a weather forecast.'],
}

describe('AssertionCaseListSchema', () => {
  it('accepts a list with an active case and an empty known-failing list', () => {
    expect(
      AssertionCaseListSchema.safeParse({ active: [aCase], knownFailing: [] })
        .success,
    ).toBe(true)
  })

  it('needs at least one active case, since a suite with none throws', () => {
    expect(
      AssertionCaseListSchema.safeParse({ active: [], knownFailing: [aCase] })
        .success,
    ).toBe(false)
  })

  it('rejects an id used on both sides', () => {
    expect(
      AssertionCaseListSchema.safeParse({
        active: [aCase],
        knownFailing: [aCase],
      }).success,
    ).toBe(false)
  })

  it.each([
    ['no statements', { ...aCase, statements: [] }],
    ['five statements', { ...aCase, statements: Array(5).fill('The reply.') }],
    ['a blank statement', { ...aCase, statements: ['   '] }],
    [
      'a statement over 240 characters',
      { ...aCase, statements: ['x'.repeat(241)] },
    ],
    ['a pairwise grading field', { ...aCase, grading: { handledWhen: 'x' } }],
  ])('rejects a case with %s', (_label, theCase) => {
    expect(
      AssertionCaseListSchema.safeParse({ active: [theCase], knownFailing: [] })
        .success,
    ).toBe(false)
  })
})
