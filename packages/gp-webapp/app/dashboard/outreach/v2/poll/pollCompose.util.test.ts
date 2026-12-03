import { describe, expect, it } from 'vitest'
import { composePollMessage, pollQuestionFromMessage } from './pollCompose.util'

describe('pollQuestionFromMessage', () => {
  it('cuts the question out of a poll this official sent', () => {
    const message = composePollMessage(
      'Should the city fix Main St. first?',
      'Jane Q. Doe',
      'Mayor of Washington, D.C.',
    )

    expect(
      pollQuestionFromMessage(
        message,
        'Jane Q. Doe',
        'Mayor of Washington, D.C.',
      ),
    ).toBe('Should the city fix Main St. first?')
  })

  it('matches a poll sent before the office loaded', () => {
    expect(
      pollQuestionFromMessage(
        composePollMessage('Should Main St. be repaved?', 'Jane Doe', ''),
        'Jane Doe',
        'Mayor',
      ),
    ).toBe('Should Main St. be repaved?')
  })

  it('leaves the question empty for one sent under another name or office', () => {
    for (const [name, office] of [
      ['Jane Q. Doe', 'Mayor'],
      ['Jane Doe', 'Council Member, Ward A'],
      ['Jane Doe', 'Mayor of Washington, D.C.'],
    ]) {
      expect(
        pollQuestionFromMessage(
          composePollMessage('Is the park clean? Tell us.', name!, office!),
          'Jane Doe',
          'Governor',
        ),
      ).toBe('')
    }
  })
})
