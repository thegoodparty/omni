import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useFlagOn } from './FeatureFlagsProvider'
import {
  SERVE_EMAIL_PHOTO_LETTER_EDITOR_FLAG_KEY,
  WIN_EMAIL_PHOTO_LETTER_EDITOR_FLAG_KEY,
  useEmailPhotoLetterEditorFlag,
} from './emailPhotoLetterEditorFlag'

vi.mock('./FeatureFlagsProvider', () => ({
  useFlagOn: vi.fn(),
}))

const mockUseFlagOn = vi.mocked(useFlagOn)

describe('useEmailPhotoLetterEditorFlag', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reads the Win key on Win and tracks exposure by default', () => {
    mockUseFlagOn.mockReturnValue({ ready: true, on: true })

    const { result } = renderHook(() => useEmailPhotoLetterEditorFlag(false))

    expect(result.current).toEqual({ ready: true, enabled: true })
    expect(mockUseFlagOn).toHaveBeenCalledWith(
      'win-email-photo-letter-editor',
      { trackExposure: true },
    )
    expect(WIN_EMAIL_PHOTO_LETTER_EDITOR_FLAG_KEY).toBe(
      'win-email-photo-letter-editor',
    )
  })

  it('reads the Serve key on Serve', () => {
    mockUseFlagOn.mockReturnValue({ ready: true, on: false })

    const { result } = renderHook(() =>
      useEmailPhotoLetterEditorFlag(true, false),
    )

    expect(result.current.enabled).toBe(false)
    expect(mockUseFlagOn).toHaveBeenCalledWith(
      SERVE_EMAIL_PHOTO_LETTER_EDITOR_FLAG_KEY,
      { trackExposure: false },
    )
    expect(SERVE_EMAIL_PHOTO_LETTER_EDITOR_FLAG_KEY).toBe(
      'serve-email-photo-letter-editor',
    )
  })
})
