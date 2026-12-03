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

  it('keeps abbreviations in an office it no longer matches', () => {
    expect(
      pollQuestionFromMessage(
        composePollMessage(
          'Is the park clean?',
          'Jane Doe',
          'U.S. Representative',
        ),
        'Jane Doe',
        'Governor',
      ),
    ).toBe('Is the park clean?')
    expect(
      pollQuestionFromMessage(
        composePollMessage(
          'Is the park clean?',
          'Jane Doe',
          'Mayor of St. Louis',
        ),
        'Jane Doe',
        'Governor',
      ),
    ).toBe('Is the park clean?')
  })

  it('ends an intro it no longer matches at a state code', () => {
    expect(
      pollQuestionFromMessage(
        composePollMessage(
          'Is the park clean?',
          'Jane Doe',
          'Mayor of Washington, DC',
        ),
        'Jane Doe',
        'Governor',
      ),
    ).toBe('Is the park clean?')
  })

  it('ends an intro it no longer matches at a dotted abbreviation', () => {
    expect(
      pollQuestionFromMessage(
        composePollMessage(
          'Is the park clean? Tell us.',
          'Jane Doe',
          'Mayor of Washington, D.C.',
        ),
        'Jane Doe',
        'Governor',
      ),
    ).toBe('Is the park clean? Tell us.')
  })

  it('keeps a middle initial inside an intro it no longer matches', () => {
    expect(
      pollQuestionFromMessage(
        composePollMessage('Do you support X?', 'Jane Q. Doe', 'Mayor'),
        'Jane Doe',
        'Governor',
      ),
    ).toBe('Do you support X?')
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
})
