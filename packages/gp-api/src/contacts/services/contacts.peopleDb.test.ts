import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { VoterFileDownloadAccessService } from '@/shared/services/voterFileDownloadAccess.service'
import {
  ListDetailContactsResponseSchema,
  PersonSchema,
} from '@goodparty_org/contracts'
import { HttpStatus } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import { Organization } from '../../generated/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ContactsService } from './contacts.service'
import { VOTER_DATA_UNAVAILABLE_ERROR_CODE } from '../contacts.types'
import { EXCLUDABLE_VOTER_COLUMNS } from '@/peopleDb/voter.select'
import type { PeopleListResponse, PersonOutput } from '../schemas/person.schema'

// Task 3.2 (superseded): people-db is now the SOLE contacts path — the
// USE_LOCAL_PEOPLE_DB flag and the legacy people-api HTTP client are gone.
// This file asserts (a) each people-facing ContactsService method calls the
// correct ported people-db service (VoterQueryService/VoterDownloadService/
// StatsService) with the transformed DTO, and (b) the returned shape
// validates against the relevant @goodparty_org/contracts schema.
const OVERRIDE_DISTRICT_ID = '11111111-1111-1111-1111-111111111111'

const makeOrganization = (
  overrides: Partial<Organization> = {},
): Organization =>
  ({
    slug: 'eo-office-1',
    ownerId: 100,
    positionId: null,
    overrideDistrictId: OVERRIDE_DISTRICT_ID,
    customPositionName: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }) as Organization

const FIXTURE_PERSON: PersonOutput = {
  id: 'person-1',
  lalVoterId: 'LAL-1',
  firstName: 'Jane',
  middleName: null,
  lastName: 'Doe',
  nameSuffix: null,
  age: 42,
  state: 'CA',
  address: {
    line1: '123 Main St',
    line2: null,
    city: 'Springfield',
    state: 'CA',
    zip: '90210',
    zipPlus4: null,
    latitude: null,
    longitude: null,
  },
  cellPhone: '555-0100',
  landline: null,
  email: null,
  isNewContact: false,
  source: 'l2',
  gender: 'Female',
  politicalParty: 'Democratic',
  registeredVoter: 'Yes',
  estimatedIncomeAmount: 50000,
  voterStatus: 'Super',
  earlyVoteStatus: null,
  maritalStatus: 'Married',
  hasChildrenUnder18: 'No',
  veteranStatus: null,
  homeowner: 'Homeowner',
  businessOwner: null,
  levelOfEducation: 'College Degree',
  ethnicityGroup: 'European',
  language: 'English',
}

const FIXTURE_PAGE: PeopleListResponse = {
  pagination: {
    totalResults: 1,
    currentPage: 1,
    pageSize: 50,
    totalPages: 1,
    hasNextPage: false,
    hasPreviousPage: false,
  },
  people: [FIXTURE_PERSON],
}

const FIXTURE_AGGREGATES = {
  count: 10,
  avgAge: 45,
  avgIncome: 60000,
  sms: 8,
  robocall: 4,
  phoneBanking: 9,
  doorKnocking: 7,
  email: 0,
}

describe('ContactsService — people-db (sole path)', () => {
  let service: ContactsService
  let mockVoterFileFilterService: {
    findByIdAndOrganizationSlug: ReturnType<typeof vi.fn>
    findOutreachesByVoterFileFilterId: ReturnType<typeof vi.fn>
  }
  let mockElectionsService: {
    cleanDistrictName: ReturnType<typeof vi.fn>
    getPositionById: ReturnType<typeof vi.fn>
  }
  let mockCampaignsService: {
    findFirst: ReturnType<typeof vi.fn>
  }
  let mockOrganizationsService: {
    getDistrictAndBallotLevelForOrgSlug: ReturnType<typeof vi.fn>
  }
  let voterFileDownloadAccess: VoterFileDownloadAccessService
  let mockSupportStatusService: {
    statusForPeople: ReturnType<typeof vi.fn>
  }
  let mockContactInteractionTextService: {
    latestOptOutAt: ReturnType<typeof vi.fn>
  }
  let mockActivityConditionResolutionService: {
    resolveIdFilter: ReturnType<typeof vi.fn>
  }
  let mockVoterQueryService: {
    findPeople: ReturnType<typeof vi.fn>
    getListDetailAggregates: ReturnType<typeof vi.fn>
    samplePeople: ReturnType<typeof vi.fn>
    findPerson: ReturnType<typeof vi.fn>
  }
  let mockVoterDownloadService: {
    streamPeopleCsv: ReturnType<typeof vi.fn>
  }
  let mockStatsService: {
    findStats: ReturnType<typeof vi.fn>
  }
  let mockPeopleDatasetService: {
    resolve: ReturnType<typeof vi.fn>
  }

  beforeEach(() => {
    mockVoterFileFilterService = {
      findByIdAndOrganizationSlug: vi.fn().mockResolvedValue(null),
      findOutreachesByVoterFileFilterId: vi.fn().mockResolvedValue([]),
    }
    mockElectionsService = {
      cleanDistrictName: vi.fn((name: string) => name),
      getPositionById: vi.fn().mockResolvedValue(null),
    }
    mockCampaignsService = {
      findFirst: vi.fn().mockResolvedValue(null),
    }
    mockOrganizationsService = {
      getDistrictAndBallotLevelForOrgSlug: vi.fn().mockResolvedValue({
        district: null,
        ballotLevel: null,
      }),
    }
    voterFileDownloadAccess = new VoterFileDownloadAccessService({
      message: vi.fn(),
    } as never)
    ;(voterFileDownloadAccess as unknown as { logger: PinoLogger }).logger =
      createMockLogger()
    mockSupportStatusService = {
      statusForPeople: vi.fn().mockResolvedValue(new Map()),
    }
    mockContactInteractionTextService = {
      latestOptOutAt: vi.fn().mockResolvedValue(null),
    }
    mockActivityConditionResolutionService = {
      resolveIdFilter: vi.fn().mockResolvedValue({ kind: 'none' }),
    }
    mockVoterQueryService = {
      findPeople: vi.fn(),
      getListDetailAggregates: vi.fn(),
      samplePeople: vi.fn(),
      findPerson: vi.fn(),
    }
    mockVoterDownloadService = {
      streamPeopleCsv: vi.fn(),
    }
    mockStatsService = {
      findStats: vi.fn(),
    }
    mockPeopleDatasetService = {
      resolve: vi.fn().mockResolvedValue({ base: 'constituents' }),
    }
    const mockContactStatusService = {
      currentStatusForPeople: vi.fn().mockResolvedValue(new Map()),
      changeStatus: vi.fn(),
    }
    const mockContactsMadeResolutionService = {
      resolveContactsMade: vi.fn().mockResolvedValue({ kind: 'none' }),
      lastReachedAt: vi.fn().mockResolvedValue(null),
    }

    service = new ContactsService(
      mockVoterFileFilterService as never,
      {} as never,
      {} as never,
      mockElectionsService as never,
      mockCampaignsService as never,
      mockOrganizationsService as never,
      voterFileDownloadAccess,
      mockSupportStatusService as never,
      mockContactStatusService as never,
      mockContactInteractionTextService as never,
      mockActivityConditionResolutionService as never,
      mockVoterQueryService as never,
      mockVoterDownloadService as never,
      {} as never,
      mockStatsService as never,
      mockPeopleDatasetService as never,
      { emailAudienceFor: vi.fn().mockResolvedValue(null) } as never,
      mockContactsMadeResolutionService as never,
      { latestEvent: vi.fn().mockResolvedValue(null) } as never,
      {
        resolve: vi.fn().mockResolvedValue('Voter_Independent_Affinity'),
      } as never,
      {
        votedPersonIds: vi.fn().mockResolvedValue([]),
        votedForPeople: vi.fn().mockResolvedValue(new Map()),
      } as never,
      createMockLogger(),
    )
  })

  // fetchListDetailAggregates is private; drive it through getListDetail's
  // universe-detail path (no segment). One people-db call backs the whole
  // payload — demographics and every reachability channel together.
  describe('list-detail aggregates (fetchListDetailAggregates)', () => {
    it('calls VoterQueryService.getListDetailAggregates and validates ListDetailContactsResponse', async () => {
      const org = makeOrganization()
      mockVoterQueryService.getListDetailAggregates.mockResolvedValue(
        FIXTURE_AGGREGATES,
      )

      const result = await service.getListDetail({ segment: undefined }, org)

      expect(
        mockVoterQueryService.getListDetailAggregates,
      ).toHaveBeenCalledOnce()
      expect(
        mockVoterQueryService.getListDetailAggregates,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ districtId: OVERRIDE_DISTRICT_ID }),
        { base: 'constituents' },
        { countNewContacts: false },
      )
      expect(ListDetailContactsResponseSchema.safeParse(result).success).toBe(
        true,
      )
    })
  })

  describe('sampleContacts', () => {
    it('calls VoterQueryService.samplePeople and validates Person[]', async () => {
      const org = makeOrganization()
      mockVoterQueryService.samplePeople.mockResolvedValue([FIXTURE_PERSON])

      const result = await service.sampleContacts(
        { size: 25, excludeIds: [] },
        org,
      )

      expect(mockVoterQueryService.samplePeople).toHaveBeenCalledWith(
        expect.objectContaining({
          districtId: OVERRIDE_DISTRICT_ID,
          size: 25,
          hasCellPhone: true,
        }),
        { base: 'constituents' },
      )
      expect(z.array(PersonSchema).safeParse(result).success).toBe(true)
    })
  })

  // streamPeopleDownload is private; drive it through downloadContacts.
  describe('downloadContacts (streamPeopleDownload)', () => {
    const makeMockReply = () => ({
      raw: {
        headersSent: false,
        flushHeaders: vi.fn(),
        setHeader: vi.fn(),
        on: vi.fn(),
      },
    })

    it('calls VoterDownloadService.streamPeopleCsv with contacts.csv + gp_download cookie', async () => {
      const org = makeOrganization()
      mockVoterDownloadService.streamPeopleCsv.mockResolvedValue(undefined)
      const res = makeMockReply()

      await service.downloadContacts({ segment: 'all' }, res as never, org)

      expect(mockVoterDownloadService.streamPeopleCsv).toHaveBeenCalledWith(
        expect.objectContaining({
          districtId: OVERRIDE_DISTRICT_ID,
          groupByHousehold: false,
          // Serve (eo-) downloads drop party + turnout propensity + vote
          // history columns via projection (ENG-10830).
          excludeColumns: [...EXCLUDABLE_VOTER_COLUMNS],
        }),
        { base: 'constituents' },
        res,
        expect.objectContaining({
          filename: 'contacts.csv',
          extraHeaders: expect.objectContaining({
            'Set-Cookie': expect.stringMatching(/^gp_download=/),
          }),
        }),
      )
    })
  })

  describe('countVoterFilePeople', () => {
    it('calls VoterQueryService.findPeople with the transformed filter shape', async () => {
      const org = makeOrganization()
      mockVoterQueryService.findPeople.mockResolvedValue(FIXTURE_PAGE)

      const count = await service.countVoterFilePeople(
        { hasCellPhone: true },
        false,
        org,
      )

      expect(count).toBe(FIXTURE_PAGE.pagination.totalResults)
      // The DTO's filters field goes through the ported filters.schema
      // transform (raw {hasCellPhone: true} -> {filters, filterOperators,
      // filterValues}), so assert the transformed shape rather than the
      // pre-transform input.
      expect(mockVoterQueryService.findPeople).toHaveBeenCalledWith(
        expect.objectContaining({
          districtId: OVERRIDE_DISTRICT_ID,
          groupByHousehold: false,
          filters: expect.objectContaining({ filters: ['hasCellPhone'] }),
        }),
        { base: 'constituents' },
      )
    })
  })

  // The people table is decided once per call from the organization and
  // handed to every read; a batch caller that already resolved it skips the
  // flag evaluation entirely.
  describe('people dataset', () => {
    it('resolves the dataset from the organization once per call', async () => {
      const org = makeOrganization()
      mockVoterQueryService.findPeople.mockResolvedValue(FIXTURE_PAGE)

      await service.countContacts({}, org)

      expect(mockPeopleDatasetService.resolve).toHaveBeenCalledOnce()
      expect(mockPeopleDatasetService.resolve).toHaveBeenCalledWith(org)
    })

    it('uses a pre-resolved dataset without resolving it again', async () => {
      const org = makeOrganization()
      mockVoterQueryService.findPeople.mockResolvedValue(FIXTURE_PAGE)

      await service.findContactsForFilter(
        {},
        { resultsPerPage: 25, page: 1 },
        org,
        undefined,
        { base: 'voters' },
      )

      expect(mockPeopleDatasetService.resolve).not.toHaveBeenCalled()
      expect(mockVoterQueryService.findPeople).toHaveBeenCalledWith(
        expect.anything(),
        { base: 'voters' },
      )
    })

    it('hands the eligible district back with its dataset', async () => {
      const org = makeOrganization()

      await expect(service.resolveEligibleDistrict(org)).resolves.toEqual({
        districtId: OVERRIDE_DISTRICT_ID,
        dataset: { base: 'constituents' },
      })
    })
  })

  describe('fetchStatsByDistrictId', () => {
    it('throws VOTER_DATA_UNAVAILABLE when the district has no stats row', async () => {
      mockStatsService.findStats.mockResolvedValue(null)

      await expect(
        service.fetchStatsByDistrictId(OVERRIDE_DISTRICT_ID, {
          base: 'constituents',
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        response: { errorCode: VOTER_DATA_UNAVAILABLE_ERROR_CODE },
      })
    })
  })
})
