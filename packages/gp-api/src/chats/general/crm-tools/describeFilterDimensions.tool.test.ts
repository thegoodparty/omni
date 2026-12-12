import { describe, expect, it, vi } from 'vitest'
import type { Organization } from '../../../generated/prisma'
import {
  FILTER_DIMENSION_PROVENANCE_RULES,
  FILTER_DIMENSIONS,
} from '@/contacts/filterDimensions.catalog'
import {
  DATA_SOURCE_ROUTING_RULES,
  dataSourceRoutingRules,
} from '@/llm/tools/dataSourceRouting'
import {
  buildDescribeFilterDimensionsTool,
  registeredFilterConsumers,
  type DescribeFilterDimensionsOutput,
  type FilterConsumerToolName,
} from './describeFilterDimensions.tool'

const ORGANIZATION = { slug: 'eo-council' } as Organization
const CONSUMERS: FilterConsumerToolName[] = [
  'count_contacts',
  'crud_saved_filters',
]

// The instruction line is the first paragraph. The shared routing rules that
// follow it name both filter tools as catalog labels, which is that
// constant's concern, not this line's.
const instructionLine = (description: string): string =>
  description.split('\n\n')[0] ?? ''

const isDescribeFilterDimensionsOutput = (
  value: unknown,
): value is DescribeFilterDimensionsOutput =>
  typeof value === 'object' && value !== null && 'dimensions' in value

describe('buildDescribeFilterDimensionsTool', () => {
  it('returns the catalog for the server-bound organization', async () => {
    const serveDimensions = FILTER_DIMENSIONS.filter((d) => d.modes !== 'win')
    const getFilterDimensions = vi.fn(() => serveDimensions)
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: { base: 'voters' },
      citizenPanels: true,
      state: null,
    })
    const result = await tool.execute({})
    expect(getFilterDimensions).toHaveBeenCalledWith(ORGANIZATION, {
      citizenPanels: true,
      state: null,
      contactOverlay: false,
      residents: false,
    })
    expect(result).toEqual({ dimensions: serveDimensions })
  })

  it('takes no input (empty object schema, extra keys rejected)', () => {
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions: vi.fn(() => []) },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: { base: 'voters' },
      citizenPanels: true,
      state: null,
    })
    expect(tool.inputSchema.safeParse({}).success).toBe(true)
    expect(
      tool.inputSchema.safeParse({ organizationSlug: 'other-org' }).success,
    ).toBe(false)
  })

  // Mirrors the HS_SCORE_SEMANTICS pin on queryConstituentData.tool.ts: the
  // whole constant, not fragments, so partial pastes and drift both fail.
  it('carries the full provenance rules in its description', () => {
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions: vi.fn(() => []) },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: { base: 'voters' },
      citizenPanels: true,
      state: null,
    })
    expect(tool.description).toContain(FILTER_DIMENSION_PROVENANCE_RULES)
  })

  // The D3-05 regression test: fails if a future serializer or `pick` drops
  // the field before it reaches the model.
  it('returns provenance on every dimension it hands the model', async () => {
    const getFilterDimensions = vi.fn(() => [...FILTER_DIMENSIONS])
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: { base: 'voters' },
      citizenPanels: true,
      state: null,
    })
    const result = await tool.execute({})
    if (!isDescribeFilterDimensionsOutput(result)) {
      throw new Error('expected a dimensions payload')
    }
    expect(result.dimensions.length).toBeGreaterThan(0)
    // undefined covers children/languageCodes, deliberately unclassified —
    // see UNCLASSIFIED_PROVENANCE_DIMENSIONS in filterDimensions.catalog.test.ts
    expect(new Set(result.dimensions.map((d) => d.provenance))).toEqual(
      new Set(['observed', 'modeled', 'derived', undefined]),
    )
  })

  // Win and Serve mandate opposite nouns for this data ("voters" vs
  // "constituents"); the shared rule text has to use neither.
  it('states the provenance rules without a mode-specific noun', () => {
    expect(FILTER_DIMENSION_PROVENANCE_RULES).not.toMatch(/voter/i)
    expect(FILTER_DIMENSION_PROVENANCE_RULES).not.toMatch(/constituent/i)
  })

  // The line names the registered tools that take a filter, so a session
  // that has none is never told to prepare for a call it cannot make.
  it('names the filter tools it was given as the ones to prepare for', () => {
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions: vi.fn(() => []) },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: { base: 'voters' },
      citizenPanels: true,
      state: null,
    })
    expect(instructionLine(tool.description)).toContain(
      'before composing any filter for count_contacts or crud_saved_filters',
    )
  })

  it('reads the registered consumers off a tool record, in catalog order', () => {
    expect(
      registeredFilterConsumers({
        crud_saved_filters: {},
        web_search: {},
        count_contacts: {},
      }),
    ).toEqual(['count_contacts', 'crud_saved_filters'])
    expect(registeredFilterConsumers({ web_search: {} })).toEqual([])
  })

  it('names no filter tool when it was given none', () => {
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions: vi.fn(() => []) },
      organization: ORGANIZATION,
      filterConsumers: [],
      peopleDataset: { base: 'voters' },
      citizenPanels: true,
      state: null,
    })
    expect(instructionLine(tool.description)).not.toMatch(
      /count_contacts|crud_saved_filters/,
    )
  })

  it('carries the cross-catalog routing rules in its description', () => {
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions: vi.fn(() => []) },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: { base: 'voters' },
      citizenPanels: true,
      state: null,
    })
    expect(tool.description).toContain(DATA_SOURCE_ROUTING_RULES)
  })

  it('carries the routing rules for the constituents dataset it was given', () => {
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions: vi.fn(() => []) },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: { base: 'constituents' },
      citizenPanels: true,
      state: null,
    })
    expect(tool.description).toContain(
      dataSourceRoutingRules({ base: 'constituents' }),
    )
    expect(tool.description).not.toContain(DATA_SOURCE_ROUTING_RULES)
  })
})

// The state decides how party is marked (ContactsService.getFilterDimensions),
// so the tool has to hand it through.
describe('buildDescribeFilterDimensionsTool: state', () => {
  it('passes the state it was given to the catalog', async () => {
    const getFilterDimensions = vi.fn(() => [])
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: { base: 'voters' },
      citizenPanels: false,
      state: 'MN',
    })
    await tool.execute({})
    expect(getFilterDimensions).toHaveBeenCalledWith(ORGANIZATION, {
      citizenPanels: false,
      state: 'MN',
      contactOverlay: false,
      residents: false,
    })
  })

  it('asks for the source dimension when the dataset joins imported contacts', async () => {
    // Win's own values: the voter file and the imports it could not match.
    // Serve's resident value is the next test.
    const getFilterDimensions = vi.fn(() => [])
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: {
        base: 'voters',
        overlayOrgSlug: 'campaign-1',
        overlayDistrictId: 'district-1',
      },
      citizenPanels: false,
      state: 'MN',
    })
    await tool.execute({})
    expect(getFilterDimensions).toHaveBeenCalledWith(ORGANIZATION, {
      citizenPanels: false,
      state: 'MN',
      contactOverlay: true,
      residents: false,
    })
  })

  it('asks for it on a Serve dataset with residents', async () => {
    const getFilterDimensions = vi.fn(() => [])
    const tool = buildDescribeFilterDimensionsTool({
      contacts: { getFilterDimensions },
      organization: ORGANIZATION,
      filterConsumers: CONSUMERS,
      peopleDataset: {
        base: 'constituents',
        overlayOrgSlug: 'eo-council',
        overlayDistrictId: 'district-1',
        residentLayer: true,
      },
      citizenPanels: false,
      state: 'MN',
    })
    await tool.execute({})
    expect(getFilterDimensions).toHaveBeenCalledWith(ORGANIZATION, {
      citizenPanels: false,
      state: 'MN',
      contactOverlay: true,
      residents: true,
    })
  })
})
