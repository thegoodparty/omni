/**
 * The one public resident page: an office's landing page, keyed by the office's
 * org slug. Everything a resident does past it lives under `/resident`, which
 * is authenticated by its absence from `@shared/auth/publicPaths`.
 */
export const joinPath = (officeSlug: string): string =>
  `/join/${encodeURIComponent(officeSlug)}`

/** A resident's own shell for one office, keyed by the office's org slug. */
export const residentPath = (officeSlug: string): string =>
  `/resident/${encodeURIComponent(officeSlug)}`

/**
 * The resident's onboarding steps for one office. One page, one step at a
 * time — the address and consent today, the voter-file match next.
 */
export const residentSetupPath = (officeSlug: string): string =>
  `/resident/setup/${encodeURIComponent(officeSlug)}`
