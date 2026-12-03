import { describe, expect, it } from 'vitest'
import { composePollMessage, pollQuestionFromMessage } from './pollCompose.util'

describe('pollQuestionFromMessage', () => {
  it('cuts the question out of a poll this official sent', () => {
    const message = composePollMessage(
      'Should the city fix Main St. first?',
      'Jane Doe',
      'Mayor of St. Louis',
    )

    expect(
      pollQuestionFromMessage(message, 'Jane Doe', 'Mayor of St. Louis'),
    ).toBe('Should the city fix Main St. first?')
  })

  it('drops the first sentence of one sent under another office', () => {
    const message = composePollMessage(
      'Is the park clean?',
      'Jane Doe',
      'Mayor',
    )

    expect(pollQuestionFromMessage(message, 'Jane Doe', 'Governor')).toBe(
      'Is the park clean?',
    )
  })
})
