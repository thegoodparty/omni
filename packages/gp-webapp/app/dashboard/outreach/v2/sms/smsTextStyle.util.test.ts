import { describe, expect, it } from 'vitest'
import { applySmsStyle, smsStyleTransform } from './smsTextStyle.util'

describe('applySmsStyle', () => {
  it('writes letters and digits as bold lookalikes', () => {
    expect(applySmsStyle('Vote Nov 5!', 'bold')).toBe('𝗩𝗼𝘁𝗲 𝗡𝗼𝘃 𝟱!')
  })

  it('writes letters as italic lookalikes and keeps digits plain', () => {
    expect(applySmsStyle('Vote Nov 5!', 'italic')).toBe('𝘝𝘰𝘵𝘦 𝘕𝘰𝘷 5!')
  })

  it('switches italic words to bold rather than stacking styles', () => {
    expect(applySmsStyle('𝘝𝘰𝘵𝘦', 'bold')).toBe('𝗩𝗼𝘁𝗲')
  })
})

describe('smsStyleTransform', () => {
  it('styles plain words', () => {
    expect(smsStyleTransform('Vote', 'bold')('Vote')).toBe('𝗩𝗼𝘁𝗲')
  })

  it('takes the style off words that already have it', () => {
    expect(smsStyleTransform('𝗩𝗼𝘁𝗲', 'bold')('𝗩𝗼𝘁𝗲')).toBe('Vote')
  })

  it('takes the style off a selection that includes a merge tag', () => {
    expect(smsStyleTransform('𝗛𝗶 {first_name}', 'bold')('𝗛𝗶 ')).toBe('Hi ')
    expect(smsStyleTransform('𝗛𝗶 {{first_name}}', 'bold')('𝗛𝗶 ')).toBe('Hi ')
  })
})
