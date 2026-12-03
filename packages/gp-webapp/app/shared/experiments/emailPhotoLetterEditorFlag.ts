import { useFlagOn } from './FeatureFlagsProvider'

// Gate the photo_letter email editor, one flag per product as the email flow
// itself has. UI-only: gp-api takes a photo_letter email whatever the flag.
export const WIN_EMAIL_PHOTO_LETTER_EDITOR_FLAG_KEY =
  'win-email-photo-letter-editor'
export const SERVE_EMAIL_PHOTO_LETTER_EDITOR_FLAG_KEY =
  'serve-email-photo-letter-editor'

interface UseEmailPhotoLetterEditorFlagResult {
  ready: boolean
  enabled: boolean
}

export const useEmailPhotoLetterEditorFlag = (
  isServe: boolean,
  trackExposure = true,
): UseEmailPhotoLetterEditorFlagResult => {
  const { ready, on } = useFlagOn(
    isServe
      ? SERVE_EMAIL_PHOTO_LETTER_EDITOR_FLAG_KEY
      : WIN_EMAIL_PHOTO_LETTER_EDITOR_FLAG_KEY,
    { trackExposure },
  )
  return { ready, enabled: on }
}
