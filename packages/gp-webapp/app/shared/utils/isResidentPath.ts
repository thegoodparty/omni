// The resident sign-up and the resident's own page. These render the
// official's frame with no site navigation, and load none of the marketing
// or session-recording scripts the rest of the app carries
// (docs/adr/2026-12-22-resident-pages-load-no-marketing-trackers.md).
export const isResidentPath = (pathname: string | null): boolean =>
  !!pathname &&
  (pathname.startsWith('/join/') || pathname.startsWith('/resident/'))
