import { generateText } from 'ai'
import { createBifrost } from './provider'

// The live check CI runs with BIFROST_API_KEY in the environment: one real call
// through the gateway, proving the wire shape, the key and the model all agree.
// Fireworks DeepSeek is the default because its key has no budget cap.
const DEFAULT_SMOKE_MODEL =
  'fireworks/accounts/fireworks/models/deepseek-v4p1-flash-1214-us'

const main = async () => {
  const model = process.env.BIFROST_SMOKE_MODEL ?? DEFAULT_SMOKE_MODEL
  const gateway = createBifrost()
  const startedAt = Date.now()
  const { text, usage } = await generateText({
    model: gateway.languageModel(model),
    prompt: 'Reply with the single word: ok',
    maxOutputTokens: 64,
    maxRetries: 0,
  })
  console.log(
    `Bifrost smoke ok via ${gateway.baseURL} in ${Date.now() - startedAt}ms: ` +
      `model=${model} input=${usage.inputTokens} output=${usage.outputTokens} ` +
      `text=${JSON.stringify(text.trim())}`,
  )
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
