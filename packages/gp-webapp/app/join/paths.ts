/** A resident's own shell for one office, keyed by the office's org slug. */
export const residentPath = (officeSlug: string): string =>
  `/resident/${encodeURIComponent(officeSlug)}`

/** Where both sign-up paths land once the membership is recorded. */
export const joinDonePath = (officeSlug: string): string =>
  `/join/${encodeURIComponent(officeSlug)}/done`

/** The sign-up form itself, reached from the office's landing page. */
export const joinStartPath = (officeSlug: string): string =>
  `/join/${encodeURIComponent(officeSlug)}/start`

/** The address and consent step a resident completes after joining. */
export const joinAddressPath = (officeSlug: string): string =>
  `/join/${encodeURIComponent(officeSlug)}/address`

/** The match step: "Is this you?", answered before the shell. */
export const joinMatchPath = (officeSlug: string): string =>
  `/join/${encodeURIComponent(officeSlug)}/match`
