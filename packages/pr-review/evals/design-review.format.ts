import { wrapLanguageModel } from 'ai'
import type { reviewModel } from '../src/model'

export const withPromptedJson = (config: ReturnType<typeof reviewModel>) => ({
  ...config,
  model: wrapLanguageModel({
    model: config.model,
    middleware: {
      specificationVersion: 'v3',
      transformParams: async ({ params }) => {
        const format = params.responseFormat
        if (format?.type !== 'json' || !format.schema)
          throw new Error('The format replay requires a JSON schema')

        return {
          ...params,
          responseFormat: { type: 'text' },
          prompt: params.prompt.map((message) =>
            message.role === 'system'
              ? {
                  ...message,
                  content: `${message.content}\n\nReply with only one JSON object matching this schema. Include every required field and no Markdown fences or surrounding prose.\n${JSON.stringify(format.schema)}`,
                }
              : message,
          ),
        }
      },
    },
  }),
})
