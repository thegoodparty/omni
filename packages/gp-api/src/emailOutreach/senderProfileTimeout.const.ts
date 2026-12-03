// How long the sender view waits for the owner's public profile link before
// answering without it. The lookup reads election-db in process, and a slow
// read there must not hold up opening the email editor.
//
// Its own module so src/test-app-env-mock.ts can lower it per test through
// appEnvOverrides.SENDER_PROFILE_TIMEOUT_MS.
export const SENDER_PROFILE_TIMEOUT_MS = 1500
