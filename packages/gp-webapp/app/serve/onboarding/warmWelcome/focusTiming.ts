// How long the Priorities step waits on screen for its cards to be rated
// before it shows them without their two facts.
export const FOCUS_WAIT_LIMIT_MS = 20_000

// The research behind the cards and its structured extraction are capped at
// 120 seconds combined; it is asked about this often while it runs.
export const FOCUS_POLL_MS = 2000

// With the step not on show, the asking stops this long after the welcome
// opened. Coming on show asks again.
export const FOCUS_POLL_LIMIT_MS = 180_000
