/** A resident's own shell for one office, keyed by the office's org slug. */
export const residentPath = (officeSlug: string): string =>
  `/resident/${encodeURIComponent(officeSlug)}`

/** Where both sign-up paths land once the membership is recorded. */
export const joinDonePath = (officeSlug: string): string =>
  `/join/${encodeURIComponent(officeSlug)}/done`
