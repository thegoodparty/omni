import { describe, it, expect } from 'vitest'
import { isResidentPath } from './isResidentPath'

describe('isResidentPath', () => {
  it('matches the sign-up and the resident pages', () => {
    expect(isResidentPath('/join/eo-maplewood')).toBe(true)
    expect(isResidentPath('/join/eo-maplewood/sso-callback')).toBe(true)
    expect(isResidentPath('/resident/eo-maplewood')).toBe(true)
    expect(isResidentPath('/resident/setup/eo-maplewood')).toBe(true)
  })

  it('leaves every other page alone', () => {
    expect(isResidentPath(null)).toBe(false)
    expect(isResidentPath('/')).toBe(false)
    expect(isResidentPath('/dashboard')).toBe(false)
    expect(isResidentPath('/joined')).toBe(false)
    expect(isResidentPath('/residents')).toBe(false)
  })
})
