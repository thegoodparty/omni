import { describe, expect, it, vi } from 'vitest'
import type { Organization } from '../../../generated/prisma'
import type { ContactsService } from '@/contacts/services/contacts.service'
import type { DistrictResolverService } from '@/chats/briefing-chats/services/districtResolver.service'
import type { FeaturesService } from '@/features/services/features.service'
import type { LlmTool } from '@/llm/services/llm.service'
import {
  DATA_SOURCE_ROUTING_RULES,
  dataSourceRoutingRules,
} from '@/llm/tools/dataSourceRouting'
import {
  PeopleDatasetService,
  SERVE_CONSUMER_DATA_FLAG,
} from '@/peopleDb/services/peopleDataset.service'
import type { PositionsService } from '@/electionDb/positions/positions.service'
import type { PrismaService } from '@/prisma/prisma.service'
import { SERVE_IMPORT_CONTACTS_FLAG } from '@goodparty_org/contracts'
import { ChiefOfStaffHandler } from './chiefOfStaff.handler'
import type { ChiefOfStaffBriefingsService } from './services/chiefOfStaffBriefings.service'
import type { ChiefOfStaffContextService } from './services/chiefOfStaffContext.service'
import type { PrioritiesToolPort } from './services/prioritiesPort'
import type { VoterFileFilterService } from '@/voters/services/voterFileFilter.service'

const descriptionOf = (tool: LlmTool | undefined): string => {
  if (!tool || !('description' in tool)) {
    throw new Error('expected a tool with a description')
  }
  return tool.description
}

// With the local placeholder Amplitude key every flag reads ON, so the flag
// is stubbed explicitly here rather than inherited from the environment.
const peopleDatasetsWithFlag = (enabled: boolean, importContacts = false) =>
  new PeopleDatasetService(
    {
      isFeatureEnabled: vi.fn(({ feature }: { feature: string }) =>
        Promise.resolve(
          feature === SERVE_CONSUMER_DATA_FLAG
            ? enabled
            : feature === SERVE_IMPORT_CONTACTS_FLAG && importContacts,
        ),
      ),
    } as unknown as FeaturesService,
    {} as PositionsService,
    {
      contactUploadMatch: {
        findFirst: vi.fn(() => Promise.resolve({ id: 'match-1' })),
      },
    } as unknown as PrismaService,
    {} as never,
  )

const buildChiefOfStaff = (
  peopleDatasets: PeopleDatasetService,
  resolvedDistrict: { state: string } | null = {
    state: 'MI',
  },
) => {
  const slug = 'eo-lansing'
  const context = {
    load: vi.fn(() =>
      Promise.resolve({
        conversationId: 'c1',
        electedOfficeId: 'office-1',
        organizationSlug: slug,
        organization: {
          slug,
          ownerId: 9,
          overrideDistrictId: 'district-1',
          positionId: null,
        } as Organization,
        userFirstName: 'Jordan',
        userLastName: 'Lee',
        officeTitle: 'Council Member',
        jurisdiction: null,
        swornInDate: null,
        party: null,
        electedDate: null,
        termStartDate: null,
        termEndDate: null,
        priorities: [],
        isFirstConversation: false,
        anchor: null,
        peopleDataset: { base: 'voters' },
      }),
    ),
  } as unknown as ChiefOfStaffContextService
  const resolver = {
    resolveByOrgSlug: vi.fn(() =>
      Promise.resolve(
        resolvedDistrict && {
          ...resolvedDistrict,
          l2DistrictType: 'City',
          l2DistrictName: 'Lansing',
        },
      ),
    ),
  } as unknown as DistrictResolverService
  const port = {
    listActive: vi.fn(() => Promise.resolve([])),
  } as unknown as PrioritiesToolPort
  return new ChiefOfStaffHandler(
    context,
    {
      forElectedOffice: vi.fn(() => ({})),
    } as unknown as ChiefOfStaffBriefingsService,
    port,
    undefined,
    resolver,
    undefined,
    {
      getFilterDimensions: vi.fn(() => []),
    } as unknown as ContactsService,
    {} as VoterFileFilterService,
    undefined,
    undefined,
    undefined,
    peopleDatasets,
  )
}

describe('CRM tools use the organization people dataset', () => {
  it('gives the CRM tools the routing rules for the turn dataset', async () => {
    const handler = buildChiefOfStaff(peopleDatasetsWithFlag(true))
    const tools = handler.buildTools(await handler.loadContext('c1', 7))

    for (const name of [
      'describe_filter_dimensions',
      'count_contacts',
      'crud_saved_filters',
    ]) {
      expect(descriptionOf(tools[name])).toContain(
        dataSourceRoutingRules({ base: 'constituents' }),
      )
      expect(descriptionOf(tools[name])).not.toContain(
        DATA_SOURCE_ROUTING_RULES,
      )
    }
  })

  it('keeps the CRM tools on the voters routing rules with the flag off', async () => {
    const handler = buildChiefOfStaff(peopleDatasetsWithFlag(false))
    const tools = handler.buildTools(await handler.loadContext('c1', 7))

    for (const name of [
      'describe_filter_dimensions',
      'count_contacts',
      'crud_saved_filters',
    ]) {
      expect(descriptionOf(tools[name])).toContain(DATA_SOURCE_ROUTING_RULES)
    }
  })

  it('resolves the dataset for the CRM tools when the district does not', async () => {
    const handler = buildChiefOfStaff(peopleDatasetsWithFlag(true), null)
    const ctx = await handler.loadContext('c1', 7)

    expect(ctx.peopleDataset).toEqual({ base: 'constituents' })
    expect(handler.buildTools(ctx).query_people_data).toBeUndefined()
    expect(descriptionOf(handler.buildTools(ctx).count_contacts)).toContain(
      dataSourceRoutingRules({ base: 'constituents' }),
    )
  })
})
