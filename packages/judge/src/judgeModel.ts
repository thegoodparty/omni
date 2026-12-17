import type { FlexibleSchema, InferSchema, LanguageModel } from 'ai'
import { generateJudgment, type JudgmentResult } from './grade'
import { resolveJudgeModel } from './model'

// Every suite kind that needs a model goes through the same judgment layer, so
// the provider options and retry policy are written once. JUDGE_MODEL is the
// only thing naming a provider.
export const JUDGE_MODEL_VARIABLE = 'JUDGE_MODEL'

export type JudgeModel = <Schema extends FlexibleSchema>(
  schema: Schema,
  prompt: string,
) => Promise<InferSchema<Schema>>

export type JudgeGenerateFn = (request: {
  model: LanguageModel
  schema: FlexibleSchema
  prompt: string
  timeout?: number
}) => Promise<JudgmentResult<unknown>>

export type JudgeModelOptions = {
  // A test's stand-in for the judgment call.
  generate?: JudgeGenerateFn
  env?: NodeJS.ProcessEnv
  resolveModel?: (judgeModel: string) => LanguageModel
}

const defaultGenerate: JudgeGenerateFn = async (request) =>
  generateJudgment({
    model: request.model,
    schema: request.schema,
    prompt: request.prompt,
    ...(request.timeout === undefined ? {} : { timeout: request.timeout }),
  })

// The model is resolved when a call is made, never at import: a suite whose
// judge never calls it runs with no JUDGE_MODEL and no provider key.
export const createJudgeModel = ({
  generate = defaultGenerate,
  env = process.env,
  resolveModel = resolveJudgeModel,
}: JudgeModelOptions = {}): JudgeModel => {
  const judgeModel: JudgeModel = async (schema, prompt) => {
    const judgeModelName = env[JUDGE_MODEL_VARIABLE]
    if (!judgeModelName) {
      throw new Error(
        `JUDGE_MODEL is not set, and this case's judge calls the model. ` +
          `Set it to an AI SDK model id such as anthropic/claude-sonnet-5-5, ` +
          `and put that provider's own key in its environment variable ` +
          `(ANTHROPIC_API_KEY for anthropic).`,
      )
    }
    const { output } = await generate({
      model: resolveModel(judgeModelName),
      schema,
      prompt,
      timeout: 60_000,
    })
    return output as InferSchema<typeof schema>
  }
  return judgeModel
}
