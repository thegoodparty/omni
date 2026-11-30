import { describe, expect, it } from 'vitest'
import { editShare } from './smsDraftEdits.util'

describe('editShare', () => {
  it('is 0 for a draft sent as written', () => {
    expect(editShare('Vote Tuesday.', ' Vote Tuesday. ')).toBe(0)
  })

  it('is 1 for a full rewrite', () => {
    expect(editShare('abc', 'xyz')).toBe(1)
  })

  it('is the share of characters changed', () => {
    expect(editShare('Vote on Tuesday', 'Vote on Monday!')).toBe(0.33)
  })
})
