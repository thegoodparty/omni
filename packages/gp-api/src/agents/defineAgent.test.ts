import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { defineAgent, type AgentDefinition } from './defineAgent'

const definition = {
  input: z.object({ organizationSlug: z.string() }),
  output: z.object({}),
  prompt: 'Test agent',
  tools: {
    query_people_data: {
      description: 'Read synthetic people data',
      input: z.object({}),
      execute: async () => ({}),
    },
  },
  onArtifact: async () => undefined,
  allowDeadLetterRedrive: false,
} satisfies Omit<AgentDefinition, 'model'>

describe('defineAgent', () => {
  it('rejects private people tools with Fireworks', () => {
    expect(() =>
      defineAgent({
        ...definition,
        model: 'fireworks.deepseek-v4p1-flash-1017',
      }),
    ).toThrow('Agents with private people tools must use a Claude model')
  })

  it('keeps private people tools on Claude agents', () => {
    const agent = defineAgent({
      ...definition,
      model: 'bedrock.anthropic.claude-sonnet-4-6',
    })

    expect(agent.tools.query_people_data).toBe(
      definition.tools.query_people_data,
    )
  })
})
