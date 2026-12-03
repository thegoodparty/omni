import { z } from 'zod'
import { ScaleToWinLoadResult } from '@/vendors/scaleToWin/schemas/scaleToWinContacts.schema'

// The most of a wave's list Scale to Win may drop (invalid, duplicate,
// opted out, landline, ...) before a person has to look. Tuned in ENG-11751.
export const S2W_MAX_SKIPPED_SHARE = 0.25

export const S2wLoadSkipsSchema = z.object({
  nInvalid: z.number().int(),
  nDuplicates: z.number().int(),
  nOptOuts: z.number().int(),
  nNotSubscribed: z.number().int(),
  nLandlines: z.number().int(),
  nFilteredOut: z.number().int(),
})

export type S2wLoadSkips = z.infer<typeof S2wLoadSkipsSchema>

export type S2wCountCheckFailure =
  | 'count_over'
  | 'count_mismatch'
  | 'skips_over_ceiling'

export type S2wCountCheckResult =
  | { ok: true; loadedCount: number; skips: S2wLoadSkips }
  | { ok: false; reason: S2wCountCheckFailure; loadedCount: number }

/**
 * The gate before anything can send: every row of the CSV is either loaded
 * or skipped for a named reason, nothing extra was loaded, and the skips stay
 * under the ceiling.
 */
export const checkS2wLoadCounts = (
  result: ScaleToWinLoadResult,
  recipientCount: number,
): S2wCountCheckResult => {
  const skips: S2wLoadSkips = {
    nInvalid: result.nInvalid,
    nDuplicates: result.nDuplicates,
    nOptOuts: result.nOptOuts,
    nNotSubscribed: result.nNotSubscribed,
    nLandlines: result.nLandlines,
    nFilteredOut: result.nFilteredOut,
  }
  const loadedCount = result.nContacts
  const skipped = Object.values(skips).reduce((sum, n) => sum + n, 0)

  if (loadedCount > recipientCount) {
    return { ok: false, reason: 'count_over', loadedCount }
  }
  if (loadedCount + skipped !== recipientCount) {
    return { ok: false, reason: 'count_mismatch', loadedCount }
  }
  if (
    loadedCount === 0 ||
    recipientCount - loadedCount > recipientCount * S2W_MAX_SKIPPED_SHARE
  ) {
    return { ok: false, reason: 'skips_over_ceiling', loadedCount }
  }
  return { ok: true, loadedCount, skips }
}
