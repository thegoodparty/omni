// The cache's size caps, in their own module so a test can lower them through
// `appEnvOverrides` instead of filling the cache past 200 entries — the
// `writing-tests.md` "Limits and caps" rule, and the same shape
// `contactInteraction/resolvedIdSetCap.const.ts` uses. A module mock only
// changes what importers see, so a constant read inside `agendaPacketCache.ts`
// itself would keep the real value; a getter in `test-app-env-mock.ts` is what
// makes the lowered cap real.
//
// The time bounds stay in the cache module: nothing needs to shorten them, and
// a test that does use fake timers.

// How many runs' parsed packets are held at once, fleet-wide per task. An entry
// is a page map, not the PDF bytes: a 300-page packet is a few MB of text. 200
// keeps a whole meeting-day cohort warm without letting a burst grow unbounded.
export const MAX_CACHED_RUNS = 200
