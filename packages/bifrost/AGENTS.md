# Bifrost

`@goodparty_org/bifrost` — an AI SDK model provider for GoodParty's self-hosted
Bifrost gateway, with rollover-aware retries. Private workspace package: it is
never published. The gateway itself and its virtual keys belong to
`thegoodparty/ops` (`docs/bifrost-gateway.md`, `docs/bifrost-virtual-keys.md`).

## What it does

- **One endpoint, every model.** The OpenAI-compatible `/v1/chat/completions`
  shape against the gateway, so any model the gateway allows is reachable by its
  provider-qualified id. The Anthropic shape (`/anthropic/v1/messages`) works
  too, but it carries one provider's native shape; the OpenAI shape routes
  Bedrock and Fireworks alike.
- **One key.** A Bifrost virtual key from `BIFROST_API_KEY` (or an explicit
  `apiKey`). `BIFROST_BASE_URL` overrides the gateway address, whose default is
  `https://bifrost.workbench.goodparty.org/v1`.
- **Downtime the gateway actually has.** Bifrost OSS is a single node, and a
  deploy replaces its task behind the load balancer, which answers `503` for
  about three minutes. `createRetryingFetch` wraps the provider's own fetch: a
  `503`, or a connection-level failure, is a rollover only while the gateway's
  open `/health` route is red. It then waits on that probe (every 5s, green
  exactly when inference works again) and retries up to a deadline of 4 minutes.
  A `503` from a gateway whose `/health` is already green is an upstream
  provider failing, so it goes back to the SDK's own bounded backoff instead of
  being replayed. Anything else is thrown on its first attempt:
  `401`/`403` need a re-minted key, `402` is an exhausted budget, and `429` and
  other `5xx` are the AI SDK's own retries' business, not a rollover. When the
  deadline passes the wrapper throws an `APICallError` with `isRetryable: false`,
  because the SDK would otherwise retry a 503 or a network error and start a
  fresh 4-minute wait per attempt.

## Using it

```ts
import { generateText } from 'ai'
import { createBifrost } from '@goodparty_org/bifrost'

const gateway = createBifrost()
await generateText({
  model: gateway.languageModel('bedrock/global.anthropic.claude-sonnet-5-5'),
  prompt: 'hello',
})
```

| File              | What                                                              |
| ----------------- | ----------------------------------------------------------------- |
| `src/provider.ts` | `createBifrost`: key, base URL, OpenAI-compatible provider wiring |
| `src/retry.ts`    | Rollover detection, health probe, the retrying fetch              |
| `src/smoke.ts`    | One live call, run by CI against the gateway                      |

`createRetryingFetch` takes injectable `now`, `sleep`, `probe` and `fetch` so
unit tests drive a four-minute rollover with no clock and no socket.

## Tests and the live check

`src/**/*.test.ts` are Vitest unit tests on fakes; no network. `.github/workflows/bifrost.yml`
runs them, then one live smoke through the gateway when `BIFROST_API_KEY` is
set. The smoke calls `BIFROST_SMOKE_MODEL`, default Fireworks DeepSeek (its
provider has no budget cap), and skips with a notice if the secret is absent.
