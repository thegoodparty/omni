import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AgentDefinition } from './defineAgent'
import { agentManifest, manifestShapeHash } from './manifest'

const agent = {
  input: z.object({ organizationSlug: z.string() }),
  output: z.object({ summary: z.string() }),
}

const shapeHash = (tools: AgentDefinition['tools']) =>
  manifestShapeHash(agentManifest({ ...agent, tools }))

const search = {
  description: 'Search for a topic.',
  input: z.object({ criteria: z.object({ query: z.string() }) }),
  execute: async () => ({ found: true }),
}

const describeData = {
  description: 'Describe the data.',
  input: z.object({}),
  execute: async () => ({ fields: [] }),
}

describe('background agent manifest tool contracts', () => {
  it('changes the hash when the registered tool key changes', () => {
    expect(shapeHash({ search })).not.toBe(shapeHash({ lookup: search }))
  })

  it('changes the hash when a tool is added or removed', () => {
    const original = shapeHash({ search })
    expect(shapeHash({ search, describeData })).not.toBe(original)
    expect(shapeHash({})).not.toBe(original)
  })

  it('changes the hash when tool input constraints or fields change', () => {
    const original = shapeHash({ search })
    const constrained = z.object({
      criteria: z.object({ query: z.string().min(1) }),
    })
    const addedField = z.object({
      criteria: z.object({ query: z.string(), description: z.string() }),
    })

    expect(shapeHash({ search: { ...search, input: constrained } })).not.toBe(
      original,
    )
    expect(shapeHash({ search: { ...search, input: addedField } })).not.toBe(
      original,
    )
  })

  it('ignores tool registration order', () => {
    expect(shapeHash({ search, describeData })).toBe(
      shapeHash({ describeData, search }),
    )
  })

  it('ignores tool descriptions and nested input annotations', () => {
    const annotated = z
      .object({
        criteria: z.object({
          query: z.string().meta({
            $comment: 'Only used for documentation.',
            description: 'A topic to search for.',
            deprecated: true,
            examples: ['roads'],
            readOnly: true,
            title: 'Topic',
            writeOnly: true,
          }),
        }),
      })
      .describe('Search criteria.')

    expect(
      shapeHash({
        search: { ...search, description: 'Find a topic.', input: annotated },
      }),
    ).toBe(shapeHash({ search }))
  })

  it('ignores the default value when accepted arguments are unchanged', () => {
    const withDefault = (value: string) => ({
      ...search,
      input: z.object({ query: z.string().default(value) }),
    })

    expect(shapeHash({ search: withDefault('roads') })).toBe(
      shapeHash({ search: withDefault('transit') }),
    )
  })
})
