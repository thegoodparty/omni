// The Statement Execution API rejects a statement over 16 MiB, and every
// variant inlines its own id sets (~40 bytes per id). Leave headroom below
// that ceiling so a large district's override sets cannot push several
// variants' columns over it and fail every counted card at once.
//
// Its own module so src/test-app-env-mock.ts can lower it per test through
// appEnvOverrides.RECOMMENDED_LIST_STATEMENT_BUDGET_BYTES instead of building
// huge id arrays.
export const RECOMMENDED_LIST_STATEMENT_BUDGET_BYTES = 12 * 1024 * 1024
