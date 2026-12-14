/**
 * The one public resident page: an office's landing page, keyed by the office's
 * org slug. Everything a resident does past it lives under `/resident`, which
 * is authenticated by its absence from `@shared/auth/publicPaths`.
 */
export const joinPath = (officeSlug: string): string =>
  `/join/${encodeURIComponent(officeSlug)}`

/**
 * A resident's own shell for one office, keyed by the office's org slug.
 *
 * This is the answer to "which path is this org's home" — the org switcher, the
 * post-auth resolver and the dashboard's resident bounce all ask it. It is never
 * `residentSetupPath`: onboarding is a thing a resident goes through once, and a
 * resident who already answered must not land back in the address form just
 * because they switched org.
 */
export const residentPath = (officeSlug: string): string =>
  `/resident/${encodeURIComponent(officeSlug)}`

/**
 * The resident onboarding entry point for one office: address and consent
 * today, the voter-file match next. One page, one step at a time.
 *
 * Reached only by coming out of a join (the landing page or its POST) or by
 * returning to the office's link. It is NOT where an org lives — use
 * `residentPath` for that. The page itself decides whether the resident still
 * owes a step; one that answered is forwarded to their shell, which is why
 * every join path can point here unconditionally.
 */
export const residentSetupPath = (officeSlug: string): string =>
  `/resident/setup/${encodeURIComponent(officeSlug)}`
