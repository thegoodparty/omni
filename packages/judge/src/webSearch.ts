import { tool, type ToolSet } from 'ai'
import { z } from 'zod'

// The grader's optional web search, off unless JUDGE_WEB_SEARCH=1. The guard
// job holds no AWS credentials, so the default grader path never imports the
// AgentCore client or requires a role.
export const WEB_SEARCH_STEPS = 15

export const webSearchEnabled = (env: NodeJS.ProcessEnv = process.env) =>
  env.JUDGE_WEB_SEARCH === '1'

export const createWebSearchTools = async (): Promise<ToolSet> => {
  const { BedrockAgentCoreClient, InvokeWebSearchCommand } = await import(
    '@aws-sdk/client-bedrock-agentcore'
  )
  const client = new BedrockAgentCoreClient({
    region: process.env.AWS_REGION ?? 'us-west-2',
  })
  return {
    web_search: tool({
      description: 'Search for a public fact using short, public terms only.',
      inputSchema: z.object({ query: z.string().trim().min(1).max(160) }),
      execute: async ({ query }, { abortSignal }) => {
        if (/[\r\n@]|https?:|www\.|(?:\d[\s().-]*){9}/iu.test(query))
          throw new Error(
            'Search requires a public query without identifiers or links',
          )
        const timeout = AbortSignal.timeout(10_000)
        const { results } = await client.send(
          new InvokeWebSearchCommand({
            webSearchId: 'web-search.v1',
            searchQuery: query,
            maxResults: 4,
          }),
          {
            abortSignal: abortSignal
              ? AbortSignal.any([abortSignal, timeout])
              : timeout,
          },
        )
        return (results ?? []).slice(0, 4).map((item) => ({
          title: item.title?.slice(0, 160),
          url: item.url,
          snippet: item.text?.slice(0, 400),
        }))
      },
    }),
  }
}
