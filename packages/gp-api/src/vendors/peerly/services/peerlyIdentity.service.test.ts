import {
  BadGatewayException,
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import { AxiosError, AxiosHeaders } from 'axios'
import {
  Campaign,
  CommitteeType,
  OfficeLevel,
  TcrCompliance,
  User,
} from '../../../generated/prisma'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { AreaCodeFromZipService } from '../../../ai/util/areaCodeFromZip.util'
import { BallotReadyPositionLevel } from '@goodparty_org/contracts'
import { CampaignsService } from '../../../campaigns/services/campaigns.service'
import { GooglePlacesService } from '../../google/services/google-places.service'
import {
  PeerlyApiErrorContext,
  PeerlyCvVerificationType,
} from '../peerly.types'
import { PeerlyErrorHandlingService } from './peerlyErrorHandling.service'
import { PeerlyHttpService } from './peerlyHttp.service'
import { PeerlyIdentityService } from './peerlyIdentity.service'
import {
  isPeerlyApiError,
  PeerlyBrandProbeException,
} from '../utils/peerlyApiError.util'
import {
  PeerlyBillingException,
  PEERLY_NO_PAYMENT_METHOD_MESSAGE,
} from '../utils/peerlyBillingError.util'
import { PeerlyCvRejectionException } from '../utils/peerlyCvRejection.util'
import { SlackService } from '../../slack/services/slack.service'
import { SlackChannel } from '../../slack/slackService.types'
import { UsersService } from '../../../users/services/users.service'
import {
  createMockLogger,
  userFactory,
  campaignFactory,
  resetAllCounters,
} from '@/shared/test-utils'
import { PinoLogger } from 'nestjs-pino'
import * as vendorSchemaMetrics from '../../shared/vendorSchema.metrics'

/**
 * Create a mock user for peerly identity tests
 * Uses the shared userFactory with peerly-specific defaults
 */
const createMockUser = (overrides: Partial<User> = {}): User => {
  return userFactory({
    id: 1,
    email: 'candidate@example.com',
    phone: '+15551234567',
    firstName: 'Jane',
    lastName: 'Doe',
    name: 'Jane Doe',
    zip: '62701',
    password: null,
    hasPassword: false,
    passwordResetToken: null,
    clerkId: 'user_peerly_test',
    ...overrides,
  })
}

/**
 * Create a mock campaign for peerly identity tests
 * Uses the shared campaignFactory with peerly-specific defaults
 */
const createMockCampaign = (
  overrides: Omit<Partial<Campaign>, 'details'> & {
    details?: PrismaJson.CampaignDetails
  } = {},
): Campaign => {
  const { details, ...rest } = overrides
  return campaignFactory({
    id: 1,
    slug: 'test-campaign',
    formattedAddress: '123 Main St, Springfield, IL 62701',
    placeId: 'test-place-id',
    details: {
      electionDate: '2024-11-05',
      ballotLevel: BallotReadyPositionLevel.FEDERAL,
      ...details,
    },
    userId: 1,
    ...rest,
  })
}

describe('PeerlyIdentityService', () => {
  let service: PeerlyIdentityService
  let module: TestingModule
  let lastSubmittedData: Record<string, unknown>

  const mockPlacesResponse = {
    address_components: [
      { types: ['street_number'], long_name: '123', short_name: '123' },
      { types: ['route'], long_name: 'Main St', short_name: 'Main St' },
      {
        types: ['locality', 'political'],
        long_name: 'Springfield',
        short_name: 'Springfield',
      },
      {
        types: ['administrative_area_level_2', 'political'],
        long_name: 'Sangamon',
        short_name: 'Sangamon',
      },
      {
        types: ['administrative_area_level_1', 'political'],
        long_name: 'Illinois',
        short_name: 'IL',
      },
      { types: ['postal_code'], long_name: '62701', short_name: '62701' },
    ],
  }

  const baseUser = createMockUser()
  const baseDomainName = 'candidate.com'

  beforeEach(async () => {
    resetAllCounters()
    vi.spyOn(
      vendorSchemaMetrics,
      'recordVendorSchemaMismatch',
    ).mockImplementation(() => undefined)

    module = await Test.createTestingModule({
      providers: [
        PeerlyIdentityService,
        { provide: PinoLogger, useValue: createMockLogger() },
        {
          provide: PeerlyHttpService,
          useValue: {
            post: vi
              .fn()
              .mockImplementation(
                (_path: string, data: Record<string, unknown>) => {
                  lastSubmittedData = data
                  return Promise.resolve({
                    data: { message: 'success', verification_id: 'v123' },
                  })
                },
              ),
            validateResponse: vi.fn(),
          },
        },
        {
          provide: PeerlyErrorHandlingService,
          useValue: { handleApiError: vi.fn() },
        },
        {
          provide: GooglePlacesService,
          useValue: {
            getAddressByPlaceId: vi.fn().mockResolvedValue(mockPlacesResponse),
          },
        },
        {
          provide: CampaignsService,
          useValue: { findFirstOrThrow: vi.fn() },
        },
        {
          provide: AreaCodeFromZipService,
          useValue: { getAreaCodeFromZip: vi.fn() },
        },
        {
          provide: SlackService,
          useValue: { message: vi.fn() },
        },
        {
          provide: UsersService,
          useValue: { findByCampaign: vi.fn() },
        },
      ],
    }).compile()

    service = module.get<PeerlyIdentityService>(PeerlyIdentityService)

    const mockLogger = createMockLogger()
    Object.defineProperty(service, 'logger', {
      get: () => mockLogger,
      configurable: true,
    })
  })

  describe('submitCampaignVerifyRequest', () => {
    const testCases = [
      // Federal submissions
      {
        name: 'federal House candidate',
        input: {
          officeLevel: OfficeLevel.federal,
          committeeType: CommitteeType.HOUSE,
          fecCommitteeId: 'C00123456',
          ballotLevel: BallotReadyPositionLevel.FEDERAL,
        },
        expected: {
          verification_type: PeerlyCvVerificationType.Federal,
          committee_type: 'H', // Peerly API expects short code
          fec_committee_id: 'C00123456',
          has_city_county: false,
        },
      },
      {
        name: 'federal Senate candidate',
        input: {
          officeLevel: OfficeLevel.federal,
          committeeType: CommitteeType.SENATE,
          fecCommitteeId: 'C00123456',
          ballotLevel: BallotReadyPositionLevel.FEDERAL,
        },
        expected: {
          verification_type: PeerlyCvVerificationType.Federal,
          committee_type: 'S', // Peerly API expects short code
          fec_committee_id: 'C00123456',
          has_city_county: false,
        },
      },
      {
        name: 'federal Presidential candidate',
        input: {
          officeLevel: OfficeLevel.federal,
          committeeType: CommitteeType.PRESIDENTIAL,
          fecCommitteeId: 'C00123456',
          ballotLevel: BallotReadyPositionLevel.FEDERAL,
        },
        expected: {
          verification_type: PeerlyCvVerificationType.Federal,
          committee_type: 'P', // Peerly API expects short code
          fec_committee_id: 'C00123456',
          has_city_county: false,
        },
      },
      // State submissions
      {
        name: 'state candidate',
        input: {
          officeLevel: OfficeLevel.state,
          committeeType: CommitteeType.CANDIDATE,
          fecCommitteeId: null,
          ballotLevel: BallotReadyPositionLevel.STATE,
        },
        expected: {
          verification_type: PeerlyCvVerificationType.StateLocal,
          committee_type: 'CA', // Peerly API expects short code
          fec_committee_id: undefined,
          has_city_county: false,
        },
      },
      // Local submissions
      {
        name: 'local CITY-level candidate',
        input: {
          officeLevel: OfficeLevel.local,
          committeeType: CommitteeType.CANDIDATE,
          fecCommitteeId: null,
          ballotLevel: BallotReadyPositionLevel.CITY,
        },
        expected: {
          verification_type: PeerlyCvVerificationType.StateLocal,
          committee_type: 'CA', // Peerly API expects short code
          fec_committee_id: undefined,
          has_city_county: true,
          city_county: 'Springfield',
        },
      },
      {
        name: 'local COUNTY-level candidate',
        input: {
          officeLevel: OfficeLevel.local,
          committeeType: CommitteeType.CANDIDATE,
          fecCommitteeId: null,
          ballotLevel: BallotReadyPositionLevel.COUNTY,
        },
        expected: {
          verification_type: PeerlyCvVerificationType.StateLocal,
          committee_type: 'CA', // Peerly API expects short code
          fec_committee_id: undefined,
          has_city_county: true,
          city_county: 'Sangamon',
        },
      },
    ]

    testCases.forEach(({ name, input, expected }) => {
      it(name, async () => {
        const campaign = createMockCampaign({
          details: {
            electionDate: '2024-11-05',
            ballotLevel: input.ballotLevel,
          },
        })

        const tcrComplianceInput = {
          email: 'candidate@example.com',
          ein: '12-3456789',
          phone: '15551234567',
          peerlyIdentityId: 'peerly-123',
          filingUrl: 'https://fec.gov/filing/123',
          officeLevel: input.officeLevel,
          fecCommitteeId: input.fecCommitteeId,
          committeeType: input.committeeType,
        }

        await service.submitCampaignVerifyRequest(
          tcrComplianceInput,
          baseUser,
          campaign,
          baseDomainName,
        )

        expect(lastSubmittedData.verification_type).toBe(
          expected.verification_type,
        )
        expect(lastSubmittedData.committee_type).toBe(expected.committee_type)

        if (expected.fec_committee_id !== undefined) {
          expect(lastSubmittedData.fec_committee_id).toBe(
            expected.fec_committee_id,
          )
        } else {
          expect(lastSubmittedData).not.toHaveProperty('fec_committee_id')
        }

        if (expected.has_city_county) {
          expect(lastSubmittedData.city_county).toBe(expected.city_county)
        } else {
          expect(lastSubmittedData).not.toHaveProperty('city_county')
        }
      })
    })

    it('falls back to city for COUNTY-level candidate when county is missing (e.g. independent city)', async () => {
      // Google Places API returns county data as an `administrative_area_level_2` component.
      // Some locations (e.g. Virginia independent cities) don't have this component,
      // which causes extractAddressComponents() to return county: null.
      // In that case, city_county should fall back to the city (locality) name.
      const placesService = module.get(GooglePlacesService)
      vi.mocked(placesService.getAddressByPlaceId).mockResolvedValue({
        address_components: [
          { types: ['street_number'], long_name: '100', short_name: '100' },
          {
            types: ['route'],
            long_name: 'Church Ave',
            short_name: 'Church Ave',
          },
          {
            // locality means "city" in Google Places
            types: ['locality', 'political'],
            long_name: 'Anytown',
            short_name: 'Anytown',
          },
          // No administrative_area_level_2 component — this is what Google returns
          // for independent cities that aren't part of any county
          {
            // administrative_area_level_1 = state in Google Places
            types: ['administrative_area_level_1', 'political'],
            long_name: 'Virginia',
            short_name: 'VA',
          },
          { types: ['postal_code'], long_name: '24000', short_name: '24000' },
        ],
      })

      const campaign = createMockCampaign({
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.COUNTY,
        },
      })

      await service.submitCampaignVerifyRequest(
        {
          email: 'candidate@example.com',
          ein: '12-3456789',
          phone: '15551234567',
          peerlyIdentityId: 'peerly-123',
          filingUrl: 'https://example.gov/elections',
          officeLevel: OfficeLevel.local,
          fecCommitteeId: null,
          committeeType: CommitteeType.CANDIDATE,
        },
        baseUser,
        campaign,
        baseDomainName,
      )

      expect(lastSubmittedData.city_county).toBe('Anytown')
    })

    it('throws BadRequestException when local candidate has no city or county', async () => {
      const placesService = module.get(GooglePlacesService)
      vi.mocked(placesService.getAddressByPlaceId).mockResolvedValue({
        address_components: [
          { types: ['street_number'], long_name: '100', short_name: '100' },
          { types: ['route'], long_name: 'Elm St', short_name: 'Elm St' },
          {
            types: ['administrative_area_level_1', 'political'],
            long_name: 'Virginia',
            short_name: 'VA',
          },
          { types: ['postal_code'], long_name: '24000', short_name: '24000' },
        ],
      })

      const campaign = createMockCampaign({
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.CITY,
        },
      })

      await expect(
        service.submitCampaignVerifyRequest(
          {
            email: 'candidate@example.com',
            ein: '12-3456789',
            phone: '15551234567',
            peerlyIdentityId: 'peerly-123',
            filingUrl: 'https://example.gov/elections',
            officeLevel: OfficeLevel.local,
            fecCommitteeId: null,
            committeeType: CommitteeType.CANDIDATE,
          },
          baseUser,
          campaign,
          baseDomainName,
        ),
      ).rejects.toThrow(BadRequestException)
    })

    it('resolves the address from placeId when present', async () => {
      const placesService = module.get(GooglePlacesService)
      const campaign = createMockCampaign({
        placeId: 'test-place-id',
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.STATE,
        },
      })

      await service.submitCampaignVerifyRequest(
        {
          email: 'candidate@example.com',
          ein: '12-3456789',
          phone: '15551234567',
          peerlyIdentityId: 'peerly-123',
          filingUrl: 'https://state.gov/filing/123',
          officeLevel: OfficeLevel.state,
          fecCommitteeId: null,
          committeeType: CommitteeType.CANDIDATE,
        },
        baseUser,
        campaign,
        baseDomainName,
      )

      expect(placesService.getAddressByPlaceId).toHaveBeenCalledWith(
        'test-place-id',
      )
    })

    it('throws BadRequestException before the address lookup when placeId is null', async () => {
      const placesService = module.get(GooglePlacesService)
      const campaign = createMockCampaign({
        placeId: null,
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.STATE,
        },
      })

      await expect(
        service.submitCampaignVerifyRequest(
          {
            email: 'candidate@example.com',
            ein: '12-3456789',
            phone: '15551234567',
            peerlyIdentityId: 'peerly-123',
            filingUrl: 'https://state.gov/filing/123',
            officeLevel: OfficeLevel.state,
            fecCommitteeId: null,
            committeeType: CommitteeType.CANDIDATE,
          },
          baseUser,
          campaign,
          baseDomainName,
        ),
      ).rejects.toThrow(BadRequestException)

      expect(placesService.getAddressByPlaceId).not.toHaveBeenCalled()
    })

    it('uses the manual filing address without a Places lookup when the record carries one', async () => {
      const placesService = module.get(GooglePlacesService)
      const campaign = createMockCampaign({
        placeId: null,
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.COUNTY,
        },
      })

      await service.submitCampaignVerifyRequest(
        {
          email: 'candidate@example.com',
          ein: '12-3456789',
          phone: '15551234567',
          peerlyIdentityId: 'peerly-123',
          filingUrl: 'https://example.gov/elections',
          officeLevel: OfficeLevel.local,
          fecCommitteeId: null,
          committeeType: CommitteeType.CANDIDATE,
          filingAddressLine1: 'PO Box 621',
          filingAddressLine2: null,
          filingCity: 'Toledo',
          filingState: 'WA',
          filingZip: '98591',
        },
        baseUser,
        campaign,
        baseDomainName,
      )

      expect(placesService.getAddressByPlaceId).not.toHaveBeenCalled()
      expect(lastSubmittedData.filing_address_line1).toBe('PO Box 621')
      expect(lastSubmittedData).not.toHaveProperty('filing_address_line2')
      expect(lastSubmittedData.filing_city).toBe('Toledo')
      expect(lastSubmittedData.filing_state).toBe('WA')
      expect(lastSubmittedData.filing_zip).toBe('98591')
      // Manual entry carries no county component; county-level offices fall
      // back to the entered city.
      expect(lastSubmittedData.city_county).toBe('Toledo')
    })

    it('prefers the manual filing address over a present placeId', async () => {
      const placesService = module.get(GooglePlacesService)
      const campaign = createMockCampaign({
        placeId: 'stale-place-id',
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.STATE,
        },
      })

      await service.submitCampaignVerifyRequest(
        {
          email: 'candidate@example.com',
          ein: '12-3456789',
          phone: '15551234567',
          peerlyIdentityId: 'peerly-123',
          filingUrl: 'https://state.gov/filing/123',
          officeLevel: OfficeLevel.state,
          fecCommitteeId: null,
          committeeType: CommitteeType.CANDIDATE,
          filingAddressLine1: '1931 State Route 505',
          filingAddressLine2: 'Unit B',
          filingCity: 'Toledo',
          filingState: 'WA',
          filingZip: '98591',
        },
        baseUser,
        campaign,
        baseDomainName,
      )

      expect(placesService.getAddressByPlaceId).not.toHaveBeenCalled()
      expect(lastSubmittedData.filing_address_line1).toBe(
        '1931 State Route 505',
      )
      expect(lastSubmittedData.filing_address_line2).toBe('Unit B')
      expect(lastSubmittedData.state).toBe('WA')
    })

    it('includes verification_method, filing_phone_number, filing_phone_type, and filing_url_instructions when calling Peerly', async () => {
      const campaign = createMockCampaign({
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.STATE,
        },
      })

      const tcrComplianceInput = {
        email: 'candidate@example.com',
        ein: '12-3456789',
        phone: '15551234567',
        peerlyIdentityId: 'peerly-123',
        filingUrl: 'https://state.gov/filing/123',
        officeLevel: OfficeLevel.state,
        fecCommitteeId: null,
        committeeType: CommitteeType.CANDIDATE,
      }

      await service.submitCampaignVerifyRequest(
        tcrComplianceInput,
        baseUser,
        campaign,
        baseDomainName,
      )

      // Verify email is the preferred verification method
      expect(lastSubmittedData.verification_method).toBe('email')

      // Verify fallback instructions are included
      expect(lastSubmittedData.filing_url_instructions).toBe(
        "Deliver the PIN using the first contact information that matches the candidate's election filing, in the following order: email, text, phone call, then postal mail. If only a mailing address can be verified, please reach out to the election authority for alternatives while the PIN is being mailed. If the filing is not publicly available, contact the election authority.",
      )

      // Verify filing phone number and type are included, canonicalized to
      // E.164 rather than passed through in the shape the column happened to
      // hold (this fixture is bare 11 digits).
      expect(lastSubmittedData.filing_phone_number).toBe('+15551234567')
      expect(lastSubmittedData.filing_phone_type).toBe('cell')
    })

    // The column can hold any shape an older write or a hand-entered row left
    // on it, and Peerly CV takes E.164. Every one of these has to leave as
    // `+1…`, which is the boundary conversion the finding said was missing.
    it.each([
      ['E.164', '+15551234567'],
      ['bare 10 digits', '5551234567'],
      ['11 digits with a leading 1', '15551234567'],
      ['a formatted number', '(555) 123-4567'],
      ['dashes', '555-123-4567'],
    ])(
      'sends a stored phone as %s to Peerly as E.164',
      async (_label, phone) => {
        const campaign = createMockCampaign({
          details: {
            electionDate: '2024-11-05',
            ballotLevel: BallotReadyPositionLevel.STATE,
          },
        })

        await service.submitCampaignVerifyRequest(
          {
            email: 'candidate@example.com',
            ein: '12-3456789',
            phone,
            peerlyIdentityId: 'peerly-123',
            filingUrl: 'https://state.gov/filing/123',
            officeLevel: OfficeLevel.state,
            fecCommitteeId: null,
            committeeType: CommitteeType.CANDIDATE,
          },
          baseUser,
          campaign,
          baseDomainName,
        )

        expect(lastSubmittedData.filing_phone_number).toBe('+15551234567')
      },
    )

    it('refuses a stored phone that cannot be converted, without calling Peerly', async () => {
      const campaign = createMockCampaign({
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.STATE,
        },
      })

      await expect(
        service.submitCampaignVerifyRequest(
          {
            email: 'candidate@example.com',
            ein: '12-3456789',
            phone: 'not-a-phone',
            peerlyIdentityId: 'peerly-123',
            filingUrl: 'https://state.gov/filing/123',
            officeLevel: OfficeLevel.state,
            fecCommitteeId: null,
            committeeType: CommitteeType.CANDIDATE,
          },
          baseUser,
          campaign,
          baseDomainName,
        ),
      ).rejects.toBeInstanceOf(BadRequestException)

      expect(module.get(PeerlyHttpService).post).not.toHaveBeenCalled()
    })

    it('uses the persisted candidateName as the CV request name, not the account holder name', async () => {
      const campaign = createMockCampaign({
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.STATE,
        },
      })

      await service.submitCampaignVerifyRequest(
        {
          email: 'candidate@example.com',
          ein: '12-3456789',
          phone: '15551234567',
          peerlyIdentityId: 'peerly-123',
          filingUrl: 'https://state.gov/filing/123',
          officeLevel: OfficeLevel.state,
          fecCommitteeId: null,
          committeeType: CommitteeType.CANDIDATE,
          candidateName: "Ta'Sha Barber",
        },
        // The account holder's name deliberately differs from the
        // candidate's — this is the exact ENG-10964 mismatch (a campaign
        // manager's account signing up under their own name).
        createMockUser({
          firstName: 'Amy',
          lastName: 'McCoy',
          name: 'Amy McCoy',
        }),
        campaign,
        baseDomainName,
      )

      expect(lastSubmittedData.name).toBe("Ta'Sha Barber")
    })

    it('falls back to the account holder name when candidateName is absent (in-flight registrations)', async () => {
      const campaign = createMockCampaign({
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.STATE,
        },
      })

      await service.submitCampaignVerifyRequest(
        {
          email: 'candidate@example.com',
          ein: '12-3456789',
          phone: '15551234567',
          peerlyIdentityId: 'peerly-123',
          filingUrl: 'https://state.gov/filing/123',
          officeLevel: OfficeLevel.state,
          fecCommitteeId: null,
          committeeType: CommitteeType.CANDIDATE,
          candidateName: null,
        },
        baseUser,
        campaign,
        baseDomainName,
      )

      expect(lastSubmittedData.name).toBe('Jane Doe')
    })

    it('throws BadRequestException when federal candidate is missing fecCommitteeId', async () => {
      const campaign = createMockCampaign({
        details: {
          electionDate: '2024-11-05',
          ballotLevel: BallotReadyPositionLevel.FEDERAL,
        },
      })

      const tcrComplianceInput = {
        email: 'candidate@example.com',
        ein: '12-3456789',
        phone: '15551234567',
        peerlyIdentityId: 'peerly-123',
        filingUrl: 'https://fec.gov/filing/123',
        officeLevel: OfficeLevel.federal,
        fecCommitteeId: null,
        committeeType: CommitteeType.HOUSE,
      }

      await expect(
        service.submitCampaignVerifyRequest(
          tcrComplianceInput,
          baseUser,
          campaign,
          baseDomainName,
        ),
      ).rejects.toThrow(BadRequestException)
    })

    it('fires a distinct billing alert and throws PeerlyBillingException on the "No payment method available" 400', async () => {
      const httpService = module.get(PeerlyHttpService)
      const usersService = module.get(UsersService)
      const slackService = module.get(SlackService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.post = vi.fn().mockRejectedValue({
        isAxiosError: true,
        status: 400,
        response: {
          status: 400,
          data: {
            message: 'Campaign Verify API request failed',
            details: { message: PEERLY_NO_PAYMENT_METHOD_MESSAGE },
          },
        },
      })

      await expect(
        service.submitCampaignVerifyRequest(
          {
            email: 'candidate@example.com',
            ein: '12-3456789',
            phone: '15551234567',
            peerlyIdentityId: 'peerly-billing-1',
            filingUrl: 'https://example.gov/elections',
            officeLevel: OfficeLevel.state,
            fecCommitteeId: null,
            committeeType: CommitteeType.CANDIDATE,
          },
          baseUser,
          createMockCampaign(),
          baseDomainName,
        ),
      ).rejects.toBeInstanceOf(PeerlyBillingException)

      expect(slackService.message).toHaveBeenCalledWith(
        expect.objectContaining({ blocks: expect.any(Array) }),
        SlackChannel.bot10DlcCompliance,
      )
      // The generic per-identity error path is bypassed, so the billing outage
      // is not double-alerted as ordinary error noise.
      expect(errorHandling.handleApiError).not.toHaveBeenCalled()
    })

    it('classifies a Campaign Verify data rejection (nested 400) as a 400 carrying the CV reason', async () => {
      const httpService = module.get(PeerlyHttpService)
      const usersService = module.get(UsersService)
      const slackService = module.get(SlackService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      const requestConfig = {
        url: '/v2/tdlc/peerly-cv-400/submit_cv',
        method: 'POST',
        headers: new AxiosHeaders(),
      }
      httpService.post = vi.fn().mockRejectedValue(
        new AxiosError(
          'Request failed with status code 400',
          'ERR_BAD_REQUEST',
          requestConfig as AxiosError['config'],
          {},
          {
            data: {
              Error: 'Campaign Verify API request failed.',
              status_code: 400,
              details:
                '{"error":"FEC filing URLs are not allowed.",' +
                '"errors":["FEC filing URLs are not allowed."]}',
            },
            status: 400,
            statusText: 'Bad Request',
            headers: {},
            config: requestConfig,
          } as AxiosError['response'],
        ),
      )
      // Mirror the real handler's contract: it throws the context's exception
      // class with the custom message, so this asserts what agent callers
      // actually receive (a no-op mock would let the method resolve to null).
      errorHandling.handleApiError = vi
        .fn()
        .mockImplementation((info: { context?: PeerlyApiErrorContext }) => {
          const ExceptionClass =
            info.context?.httpExceptionClass ?? BadGatewayException
          throw new ExceptionClass(
            info.context?.customMessage ?? 'Peerly API ERROR',
          )
        })

      const submission = service.submitCampaignVerifyRequest(
        {
          email: 'candidate@example.com',
          ein: '12-3456789',
          phone: '15551234567',
          peerlyIdentityId: 'peerly-cv-400',
          filingUrl: 'https://docquery.fec.gov/cgi-bin/forms/C1/1/',
          officeLevel: OfficeLevel.state,
          fecCommitteeId: null,
          committeeType: CommitteeType.CANDIDATE,
        },
        baseUser,
        createMockCampaign(),
        baseDomainName,
      )
      await expect(submission).rejects.toBeInstanceOf(BadRequestException)
      await expect(submission).rejects.toThrow(
        'FEC filing URLs are not allowed.',
      )

      expect(errorHandling.handleApiError).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            httpExceptionClass: PeerlyCvRejectionException,
          }),
        }),
      )
      // The rejection is still alerted to the 10DLC channel (once per
      // submission attempt — the 400 stops agent retries).
      expect(slackService.message).toHaveBeenCalledWith(
        expect.objectContaining({ blocks: expect.any(Array) }),
        SlackChannel.bot10DlcCompliance,
      )
    })

    it('routes a transient 500 through handleApiError (still retryable)', async () => {
      const httpService = module.get(PeerlyHttpService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      httpService.post = vi.fn().mockRejectedValue({
        isAxiosError: true,
        status: 500,
        response: { status: 500, data: { message: 'Internal error' } },
      })
      // The real handleApiError is typed Promise<never> and always throws;
      // mock it to reject so this asserts the error actually propagates (a
      // no-op mock would let the method resolve to null and pass vacuously).
      const sentinel = new Error('handleApiError sentinel')
      errorHandling.handleApiError = vi.fn().mockRejectedValue(sentinel)

      await expect(
        service.submitCampaignVerifyRequest(
          {
            email: 'candidate@example.com',
            ein: '12-3456789',
            phone: '15551234567',
            peerlyIdentityId: 'peerly-500',
            filingUrl: 'https://example.gov/elections',
            officeLevel: OfficeLevel.state,
            fecCommitteeId: null,
            committeeType: CommitteeType.CANDIDATE,
          },
          baseUser,
          createMockCampaign(),
          baseDomainName,
        ),
      ).rejects.toThrow(sentinel)

      expect(errorHandling.handleApiError).toHaveBeenCalledTimes(1)
    })
  })

  describe('submit10DlcBrand', () => {
    const baseTcrPayload = {
      phone: '+15551234567',
      websiteDomain: 'https://janedoe.com',
      ein: '12-3456789',
    }

    it('includes jobAreas with didState and didNpaSubset when area codes are resolved', async () => {
      const areaCodeService = module.get(AreaCodeFromZipService)
      vi.mocked(areaCodeService.getAreaCodeFromZip).mockResolvedValue([
        '217',
        '618',
      ])

      const campaign = createMockCampaign({
        details: { campaignCommittee: 'Jane for Springfield' },
      })

      await service.submit10DlcBrand(
        'peerly-123',
        baseTcrPayload as never,
        campaign,
        baseDomainName,
      )

      expect(lastSubmittedData.jobAreas).toEqual([
        {
          didState: 'IL',
          didNpaSubset: ['217', '618'],
        },
      ])
    })

    it('includes jobAreas with didState and empty didNpaSubset when area code lookup returns empty', async () => {
      const areaCodeService = module.get(AreaCodeFromZipService)
      vi.mocked(areaCodeService.getAreaCodeFromZip).mockResolvedValue([])

      const campaign = createMockCampaign({
        details: { campaignCommittee: 'Jane for Springfield' },
      })

      await service.submit10DlcBrand(
        'peerly-123',
        baseTcrPayload as never,
        campaign,
        baseDomainName,
      )

      // didNpaSubset must always be present (empty array) — Peerly rejects its
      // omission and the registration fails to load/finalize.
      expect(lastSubmittedData.jobAreas).toEqual([
        { didState: 'IL', didNpaSubset: [] },
      ])
    })

    it('includes jobAreas with didState and empty didNpaSubset when area code lookup returns null', async () => {
      const areaCodeService = module.get(AreaCodeFromZipService)
      vi.mocked(areaCodeService.getAreaCodeFromZip).mockResolvedValue(null)

      const campaign = createMockCampaign({
        details: { campaignCommittee: 'Jane for Springfield' },
      })

      await service.submit10DlcBrand(
        'peerly-123',
        baseTcrPayload as never,
        campaign,
        baseDomainName,
      )

      expect(lastSubmittedData.jobAreas).toEqual([
        { didState: 'IL', didNpaSubset: [] },
      ])
    })

    it('sends state in both top-level field and jobAreas when geography is resolved', async () => {
      const areaCodeService = module.get(AreaCodeFromZipService)
      vi.mocked(areaCodeService.getAreaCodeFromZip).mockResolvedValue([])

      const campaign = createMockCampaign({
        details: { campaignCommittee: 'Jane for Springfield' },
      })

      await service.submit10DlcBrand(
        'peerly-123',
        baseTcrPayload as never,
        campaign,
        baseDomainName,
      )

      // state at top level from extractAddressComponents
      expect(lastSubmittedData.state).toBe('IL')
      // state also in jobAreas for DID routing
      const jobAreas = lastSubmittedData.jobAreas as Array<{
        didState: string
      }>
      expect(jobAreas[0]?.didState).toBe('IL')
    })

    it('uses a manual filing address without a Places lookup and joins line2 into street', async () => {
      const placesService = module.get(GooglePlacesService)
      const areaCodeService = module.get(AreaCodeFromZipService)
      vi.mocked(areaCodeService.getAreaCodeFromZip).mockResolvedValue([])

      const campaign = createMockCampaign({
        placeId: null,
        details: { campaignCommittee: 'Stickley for Coroner' },
      })

      await service.submit10DlcBrand(
        'peerly-123',
        {
          ...baseTcrPayload,
          manualAddress: {
            addressLine1: 'PO Box 621',
            addressLine2: 'Rear unit',
            city: 'Toledo',
            state: 'WA',
            zip: '98591',
          },
        } as never,
        campaign,
        baseDomainName,
      )

      expect(placesService.getAddressByPlaceId).not.toHaveBeenCalled()
      expect(lastSubmittedData.street).toBe('PO Box 621, Rear unit')
      expect(lastSubmittedData.city).toBe('Toledo')
      expect(lastSubmittedData.state).toBe('WA')
      expect(lastSubmittedData.postalCode).toBe('98591')
      const jobAreas = lastSubmittedData.jobAreas as Array<{
        didState: string
      }>
      expect(jobAreas[0]?.didState).toBe('WA')
    })

    it('throws BadRequestException when there is neither a manual address nor a placeId', async () => {
      const placesService = module.get(GooglePlacesService)
      const campaign = createMockCampaign({
        placeId: null,
        details: { campaignCommittee: 'Jane for Springfield' },
      })

      await expect(
        service.submit10DlcBrand(
          'peerly-123',
          baseTcrPayload as never,
          campaign,
          baseDomainName,
        ),
      ).rejects.toThrow(BadRequestException)
      expect(placesService.getAddressByPlaceId).not.toHaveBeenCalled()
    })

    it('omits jobAreas when geography falls back to USA default', async () => {
      const placesService = module.get(GooglePlacesService)
      vi.mocked(placesService.getAddressByPlaceId).mockResolvedValue({
        address_components: [],
      })
      const areaCodeService = module.get(AreaCodeFromZipService)
      vi.mocked(areaCodeService.getAreaCodeFromZip).mockResolvedValue([])

      const campaign = createMockCampaign({
        details: { campaignCommittee: 'Jane for Springfield' },
      })

      await service.submit10DlcBrand(
        'peerly-123',
        baseTcrPayload as never,
        campaign,
        baseDomainName,
      )

      expect(lastSubmittedData).not.toHaveProperty('jobAreas')
    })

    it('throws BadRequestException when campaignCommittee is missing', async () => {
      const campaign = createMockCampaign({
        details: { electionDate: '2024-11-05' },
      })

      await expect(
        service.submit10DlcBrand(
          'peerly-123',
          baseTcrPayload as never,
          campaign,
          baseDomainName,
        ),
      ).rejects.toThrow(BadRequestException)
    })

    it('resolves the address from placeId when present', async () => {
      const placesService = module.get(GooglePlacesService)
      const areaCodeService = module.get(AreaCodeFromZipService)
      vi.mocked(areaCodeService.getAreaCodeFromZip).mockResolvedValue([])

      const campaign = createMockCampaign({
        placeId: 'test-place-id',
        details: { campaignCommittee: 'Jane for Springfield' },
      })

      await service.submit10DlcBrand(
        'peerly-123',
        baseTcrPayload as never,
        campaign,
        baseDomainName,
      )

      expect(placesService.getAddressByPlaceId).toHaveBeenCalledWith(
        'test-place-id',
      )
    })

    it('throws BadRequestException before the address lookup when placeId is null', async () => {
      const placesService = module.get(GooglePlacesService)
      const campaign = createMockCampaign({
        placeId: null,
        details: { campaignCommittee: 'Jane for Springfield' },
      })

      await expect(
        service.submit10DlcBrand(
          'peerly-123',
          baseTcrPayload as never,
          campaign,
          baseDomainName,
        ),
      ).rejects.toThrow(BadRequestException)

      expect(placesService.getAddressByPlaceId).not.toHaveBeenCalled()
    })

    it('sends correctly formatted brand data fields', async () => {
      const areaCodeService = module.get(AreaCodeFromZipService)
      vi.mocked(areaCodeService.getAreaCodeFromZip).mockResolvedValue(['217'])

      const campaign = createMockCampaign({
        details: { campaignCommittee: 'Jane for Springfield' },
      })

      await service.submit10DlcBrand(
        'peerly-123',
        baseTcrPayload as never,
        campaign,
        baseDomainName,
      )

      expect(lastSubmittedData.ein).toBe('12-3456789')
      expect(lastSubmittedData.is_political).toBe(true)
      expect(lastSubmittedData.state).toBe('IL')
      expect(lastSubmittedData.postalCode).toBe('62701')
      expect(lastSubmittedData.email).toBe('info@candidate.com')
    })
  })

  describe('createCampaignVerifyToken', () => {
    const campaign = campaignFactory({ id: 7 }) as Campaign

    // Timeout-shaped (no response body): the branch that carries the
    // uppercase `Peerly API ERROR` message a real outage produces.
    const createFailure = () => ({
      isAxiosError: true,
      code: 'ECONNABORTED',
      message: 'timeout of 10000ms exceeded',
      config: {
        url: '/v2/tdlc/peerly-final/create_cv_token',
        method: 'post',
      },
    })

    // The usecase sweep mints the token itself. A failure there leaves the
    // record `submitted`, so the next pass retries it: a warn plus the pass
    // total, never a page (ENG-11834).
    it('logs the sweep mint at warn, not the error the alert counts', async () => {
      const httpService = module.get(PeerlyHttpService)
      const logger = service['logger']
      httpService.post = vi.fn().mockRejectedValueOnce(createFailure())
      Object.defineProperty(service, 'peerlyErrorHandling', {
        value: new PeerlyErrorHandlingService(),
        configurable: true,
      })

      await expect(
        service.createCampaignVerifyToken('peerly-final', campaign, {
          backgroundRead: true,
        }),
      ).rejects.toThrow('Peerly API ERROR')

      expect(logger.warn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('Peerly API ERROR'),
      )
      expect(logger.error).not.toHaveBeenCalled()
    })

    // The PIN-entry mint has the candidate waiting on it: it stays at `error`.
    it('keeps the PIN-entry mint failure at error level', async () => {
      const httpService = module.get(PeerlyHttpService)
      const logger = service['logger']
      httpService.post = vi.fn().mockRejectedValueOnce(createFailure())
      Object.defineProperty(service, 'peerlyErrorHandling', {
        value: new PeerlyErrorHandlingService(),
        configurable: true,
      })

      await expect(
        service.createCampaignVerifyToken('peerly-final', campaign),
      ).rejects.toThrow('Peerly API ERROR')

      expect(logger.error).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('Peerly API ERROR'),
      )
      expect(logger.warn).not.toHaveBeenCalled()
    })
  })

  describe('submitCampaignVerifyTokenToBrand', () => {
    const tcr = {
      peerlyIdentityId: 'peerly-final',
      campaignId: 7,
      committeeName: 'Jane for Council',
    } as TcrCompliance

    it('re-opens via /submit then finalizes via /approve when the brand is finalized', async () => {
      const httpService = module.get(PeerlyHttpService)
      const campaignsService = module.get(CampaignsService)
      vi.mocked(campaignsService.findFirstOrThrow).mockResolvedValue(
        campaignFactory({ id: 7 }) as Campaign,
      )
      const getSpy = vi
        .fn()
        .mockResolvedValue({ data: { profile: { status: 'finalized' } } })
      httpService.get = getSpy
      const postSpy = vi
        .fn()
        .mockResolvedValueOnce({ data: { submission_key: 'sk1' } })
        .mockResolvedValueOnce({ data: { status: 'waiting_to_finalize' } })
      httpService.post = postSpy

      await service.submitCampaignVerifyTokenToBrand(tcr, 'cv-token-1')

      // /submit re-opens + attaches the token; /approve then queues the
      // submission. Order matters — approve 400s if the brand is still
      // finalized, so submit must run first.
      expect(postSpy).toHaveBeenNthCalledWith(
        1,
        '/v2/tdlc/peerly-final/submit',
        {
          campaign_verify_token: 'cv-token-1',
        },
      )
      expect(postSpy).toHaveBeenNthCalledWith(
        2,
        '/v2/tdlc/peerly-final/approve',
        expect.objectContaining({ campaign_verify_token: 'cv-token-1' }),
      )
      // /finalize confirms the registration so it reaches the MNOs without an
      // email-link click.
      expect(getSpy).toHaveBeenCalledWith('/v2/tdlc/peerly-final/finalize')
    })

    it('uses /approve when the brand is still pending', async () => {
      const httpService = module.get(PeerlyHttpService)
      const campaignsService = module.get(CampaignsService)
      vi.mocked(campaignsService.findFirstOrThrow).mockResolvedValue(
        campaignFactory({ id: 7 }) as Campaign,
      )
      const getSpy = vi
        .fn()
        .mockResolvedValue({ data: { profile: { status: 'pending' } } })
      httpService.get = getSpy
      const postSpy = vi.fn().mockResolvedValue({ data: { status: 'pending' } })
      httpService.post = postSpy

      await service.submitCampaignVerifyTokenToBrand(tcr, 'cv-token-1')

      expect(postSpy).toHaveBeenCalledWith(
        '/v2/tdlc/peerly-final/approve',
        expect.objectContaining({ campaign_verify_token: 'cv-token-1' }),
      )
      // still finalizes (no /submit needed for a pending brand)
      expect(getSpy).toHaveBeenCalledWith('/v2/tdlc/peerly-final/finalize')
      expect(postSpy).not.toHaveBeenCalledWith(
        '/v2/tdlc/peerly-final/submit',
        expect.anything(),
      )
    })

    it('still approves and finalizes when getIdentityProfile 404s (orphaned identity)', async () => {
      const httpService = module.get(PeerlyHttpService)
      const campaignsService = module.get(CampaignsService)
      vi.mocked(campaignsService.findFirstOrThrow).mockResolvedValue(
        campaignFactory({ id: 7 }) as Campaign,
      )
      // getProfile 404s (orphaned identity); the method swallows it and falls
      // through to approve + finalize rather than attempting /submit.
      const getSpy = vi
        .fn()
        .mockRejectedValueOnce({
          isAxiosError: true,
          status: 404,
          config: { url: '/identities/peerly-final/getProfile', method: 'get' },
          response: { data: {} },
        })
        .mockResolvedValue({ data: {} })
      httpService.get = getSpy
      const postSpy = vi
        .fn()
        .mockResolvedValue({ data: { status: 'approved' } })
      httpService.post = postSpy

      await service.submitCampaignVerifyTokenToBrand(tcr, 'cv-token-1')

      expect(postSpy).toHaveBeenCalledWith(
        '/v2/tdlc/peerly-final/approve',
        expect.objectContaining({ campaign_verify_token: 'cv-token-1' }),
      )
      expect(getSpy).toHaveBeenCalledWith('/v2/tdlc/peerly-final/finalize')
      expect(postSpy).not.toHaveBeenCalledWith(
        '/v2/tdlc/peerly-final/submit',
        expect.anything(),
      )
    })

    it('approves directly (skips profile fetch, /submit, /finalize) when peerlyIdentityId is missing', async () => {
      const httpService = module.get(PeerlyHttpService)
      const campaignsService = module.get(CampaignsService)
      vi.mocked(campaignsService.findFirstOrThrow).mockResolvedValue(
        campaignFactory({ id: 7 }) as Campaign,
      )
      const getSpy = vi.fn()
      httpService.get = getSpy
      const postSpy = vi
        .fn()
        .mockResolvedValue({ data: { status: 'approved' } })
      httpService.post = postSpy

      await service.submitCampaignVerifyTokenToBrand(
        { ...tcr, peerlyIdentityId: null } as TcrCompliance,
        'cv-token-1',
      )

      // no identity → /approve only; no profile fetch, /submit, or /finalize
      expect(postSpy).toHaveBeenCalledWith(
        '/v2/tdlc/null/approve',
        expect.objectContaining({ campaign_verify_token: 'cv-token-1' }),
      )
      expect(getSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('/finalize'),
      )
      expect(postSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('/submit'),
        expect.anything(),
      )
    })

    it('does not fail the operation when /finalize errors (best-effort)', async () => {
      const httpService = module.get(PeerlyHttpService)
      const campaignsService = module.get(CampaignsService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      vi.mocked(campaignsService.findFirstOrThrow).mockResolvedValue(
        campaignFactory({ id: 7 }) as Campaign,
      )
      const getSpy = vi
        .fn()
        .mockResolvedValueOnce({ data: { profile: { status: 'pending' } } })
        .mockRejectedValueOnce({
          isAxiosError: true,
          status: 502,
          config: { url: '/v2/tdlc/peerly-final/finalize', method: 'get' },
          response: { data: {} },
        })
      httpService.get = getSpy
      const postSpy = vi
        .fn()
        .mockResolvedValue({ data: { status: 'approved' } })
      httpService.post = postSpy
      // handleApiError throws in prod; finalizeBrand must swallow it so a
      // transient /finalize failure after a successful /approve does not fail
      // the whole operation.
      vi.mocked(errorHandling.handleApiError).mockRejectedValue(
        new Error('boom'),
      )

      await expect(
        service.submitCampaignVerifyTokenToBrand(tcr, 'cv-token-1'),
      ).resolves.toBeDefined()
      expect(getSpy).toHaveBeenCalledWith('/v2/tdlc/peerly-final/finalize')
    })

    it('refuses to approve (and never finalizes) with an empty CV token', async () => {
      const httpService = module.get(PeerlyHttpService)
      const campaignsService = module.get(CampaignsService)
      vi.mocked(campaignsService.findFirstOrThrow).mockResolvedValue(
        campaignFactory({ id: 7 }) as Campaign,
      )
      const getSpy = vi.fn().mockResolvedValue({ data: { profile: {} } })
      httpService.get = getSpy
      const postSpy = vi.fn()
      httpService.post = postSpy

      await expect(service.approve10DLCBrand(tcr, '')).rejects.toThrow(
        BadRequestException,
      )
      // No /approve call reached Peerly, so no token-less finalization.
      expect(postSpy).not.toHaveBeenCalled()
      expect(getSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('/finalize'),
      )
    })

    // The sweep's probe is the one hop of this method that is a background
    // read: a failure leaves the record `submitted`, so the next pass retries
    // it and the pass total still catches an outage (ENG-11834 B1).
    // The assertion that matters to the alert is the level actually written,
    // so this one runs the real error handler: a single record's probe failure
    // on the sweep writes a `warn` and no `Peerly API ERROR` line at `error`.
    it('logs a single record’s probe failure at warn, not error', async () => {
      const httpService = module.get(PeerlyHttpService)
      const campaignsService = module.get(CampaignsService)
      const logger = service['logger']
      vi.mocked(campaignsService.findFirstOrThrow).mockResolvedValue(
        campaignFactory({ id: 7 }) as Campaign,
      )
      // Un-mock the handler for this one test.
      Object.defineProperty(service, 'peerlyErrorHandling', {
        value: new PeerlyErrorHandlingService(),
        configurable: true,
      })
      httpService.get = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 502,
        config: { url: '/identities/peerly-final/getProfile', method: 'get' },
        response: { data: {} },
      })

      // The class is how the sweep tells a failed probe (skip the record, retry
      // next pass) from a failed write (park it in `error`).
      const thrown = await service
        .submitCampaignVerifyTokenToBrand(tcr, 'cv-token-1', {
          backgroundRead: true,
        })
        .catch((error: unknown) => error)

      expect(thrown).toBeInstanceOf(PeerlyBrandProbeException)
      // Still counted as a Peerly failure by the class the sweeps match on.
      expect(isPeerlyApiError(thrown)).toBe(true)
      expect(logger.warn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('Peerly API ERROR'),
      )
      expect(logger.error).not.toHaveBeenCalled()
    })

    // Same failure on the PIN-entry route: the candidate is waiting on it, so
    // it must keep the error level the alert counts.
    it('keeps the PIN-entry probe failure at error level', async () => {
      const httpService = module.get(PeerlyHttpService)
      const campaignsService = module.get(CampaignsService)
      const logger = service['logger']
      vi.mocked(campaignsService.findFirstOrThrow).mockResolvedValue(
        campaignFactory({ id: 7 }) as Campaign,
      )
      Object.defineProperty(service, 'peerlyErrorHandling', {
        value: new PeerlyErrorHandlingService(),
        configurable: true,
      })
      httpService.get = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 502,
        config: { url: '/identities/peerly-final/getProfile', method: 'get' },
        response: { data: {} },
      })

      await expect(
        service.submitCampaignVerifyTokenToBrand(tcr, 'cv-token-1'),
      ).rejects.toThrow('Peerly API error')

      expect(logger.error).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('Peerly API ERROR'),
      )
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('Peerly API ERROR'),
      )
    })

    // The writes below the probe are one-shot: a failed brand approval marks
    // the record `error`, so nothing retries it and the pass total would be the
    // only trace. The caller's background flag stops at the probe, so an
    // approve failure keeps the error line (and the Slack post) the alert
    // still pages on.
    it('keeps a brand approve failure at error level on the sweep call', async () => {
      const httpService = module.get(PeerlyHttpService)
      const campaignsService = module.get(CampaignsService)
      const logger = service['logger']
      vi.mocked(campaignsService.findFirstOrThrow).mockResolvedValue(
        campaignFactory({ id: 7 }) as Campaign,
      )
      Object.defineProperty(service, 'peerlyErrorHandling', {
        value: new PeerlyErrorHandlingService(),
        configurable: true,
      })
      httpService.get = vi
        .fn()
        .mockResolvedValueOnce({ data: { profile: { status: 'pending' } } })
      httpService.post = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        code: 'ECONNABORTED',
        message: 'timeout of 10000ms exceeded',
        config: { url: '/v2/tdlc/peerly-final/approve', method: 'post' },
      })

      await expect(
        service.submitCampaignVerifyTokenToBrand(tcr, 'cv-token-1', {
          backgroundRead: true,
        }),
      ).rejects.toThrow('Peerly API ERROR')

      expect(logger.error).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('Peerly API ERROR'),
      )
      // Scoped to the error-handler message: the profile body in this fixture
      // also draws a `warn` from response-schema validation.
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('Peerly API ERROR'),
      )
    })
  })

  describe('retrieveCampaignVerifyStatus', () => {
    const campaign = campaignFactory({ id: 1 }) as Campaign

    it('returns null (no Slack alert, no throw) when Peerly reports no CV request', async () => {
      const httpService = module.get(PeerlyHttpService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      // Peerly returns 400 with nested status_code 404 when no CV request exists.
      httpService.get = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 400,
        response: { data: { status_code: 404 } },
      })

      const result = await service.retrieveCampaignVerifyStatus(
        'peerly-no-cv',
        campaign,
      )

      expect(result).toBeNull()
      expect(errorHandling.handleApiError).not.toHaveBeenCalled()
    })

    it('still returns, and counts a schema mismatch, on a malformed body', async () => {
      const httpService = module.get(PeerlyHttpService)
      httpService.get = vi
        .fn()
        .mockResolvedValueOnce({ data: { verification_status: 42 } })

      const result = await service.retrieveCampaignVerifyStatus(
        'peerly-drift',
        campaign,
      )

      expect(result).toBe(42)
      expect(
        vendorSchemaMetrics.recordVendorSchemaMismatch,
      ).toHaveBeenCalledWith('peerly', '/v2/tdlc/:id/retrieve_cv')
    })

    it('routes other errors through handleApiError', async () => {
      const httpService = module.get(PeerlyHttpService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      httpService.get = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 500,
        response: { data: {} },
      })

      await service.retrieveCampaignVerifyStatus('peerly-500', campaign)

      expect(errorHandling.handleApiError).toHaveBeenCalled()
    })
  })

  describe('retrieveCampaignVerifyDetails', () => {
    const campaign = campaignFactory({ id: 1 }) as Campaign

    it('returns the status and derived PIN delivery from the CV payload', async () => {
      const httpService = module.get(PeerlyHttpService)
      httpService.get = vi.fn().mockResolvedValueOnce({
        data: {
          verification_status: 'APPROVED',
          verification_data: {
            verification_method: 'text',
            filing_phone_number: '3126851162',
            filing_email: 'candidate@example.com',
          },
        },
      })

      const result = await service.retrieveCampaignVerifyDetails(
        'peerly-1',
        campaign,
      )

      expect(result).toEqual({
        status: 'APPROVED',
        pinDelivery: { method: 'text', destination: '3126851162' },
      })
    })

    it('returns null PIN delivery when Peerly has not sent the PIN yet', async () => {
      const httpService = module.get(PeerlyHttpService)
      httpService.get = vi
        .fn()
        .mockResolvedValueOnce({ data: { verification_status: 'IN_REVIEW' } })

      const result = await service.retrieveCampaignVerifyDetails(
        'peerly-2',
        campaign,
      )

      expect(result).toEqual({ status: 'IN_REVIEW', pinDelivery: null })
    })

    it('returns a null struct (no alert, no throw) when no CV request exists', async () => {
      const httpService = module.get(PeerlyHttpService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      httpService.get = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 400,
        response: { data: { status_code: 404 } },
      })

      const result = await service.retrieveCampaignVerifyDetails(
        'peerly-no-cv',
        campaign,
      )

      expect(result).toEqual({ status: null, pinDelivery: null })
      expect(errorHandling.handleApiError).not.toHaveBeenCalled()
    })

    it('routes other errors through handleApiError', async () => {
      const httpService = module.get(PeerlyHttpService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      httpService.get = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 500,
        response: { data: {} },
      })

      await service.retrieveCampaignVerifyDetails('peerly-500', campaign)

      expect(errorHandling.handleApiError).toHaveBeenCalled()
    })
  })

  describe('getIdentityProfile', () => {
    const campaign = campaignFactory({ id: 1 }) as Campaign

    it('pages the Slack channel on a non-404 error by default', async () => {
      const httpService = module.get(PeerlyHttpService)
      const usersService = module.get(UsersService)
      const slackService = module.get(SlackService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.get = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 400,
        config: { url: '/identities/peerly-400/getProfile', method: 'get' },
        response: { data: { Error: 'transient Peerly error' } },
      })

      await service.getIdentityProfile('peerly-400', campaign)

      expect(slackService.message).toHaveBeenCalledTimes(1)
    })

    it('suppresses the Slack alert when suppressSlackAlert is set, but still routes the error', async () => {
      const httpService = module.get(PeerlyHttpService)
      const usersService = module.get(UsersService)
      const slackService = module.get(SlackService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.get = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 400,
        response: { data: { Error: 'transient Peerly error' } },
      })

      await service.getIdentityProfile('peerly-400', campaign, {
        suppressSlackAlert: true,
      })

      expect(slackService.message).not.toHaveBeenCalled()
      expect(errorHandling.handleApiError).toHaveBeenCalled()
    })

    // backgroundRead is the one flag behind both surfaces: no Slack notice AND
    // a `warn` instead of the `error` win-peerly-warnings pages on.
    it('passes backgroundRead through and silences the Slack alert', async () => {
      const httpService = module.get(PeerlyHttpService)
      const usersService = module.get(UsersService)
      const slackService = module.get(SlackService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.get = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 400,
        response: { data: { Error: 'transient Peerly error' } },
      })

      await service.getIdentityProfile('peerly-400', campaign, {
        backgroundRead: true,
      })

      expect(slackService.message).not.toHaveBeenCalled()
      expect(errorHandling.handleApiError).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ backgroundRead: true }),
        }),
      )
    })
  })

  describe('reportBackgroundReadPassFailures', () => {
    const logger = () => service['logger']

    // The pass total is the only error-level line a background sweep writes
    // now, so it has to keep the message and context the alert counts.
    it('writes one error-level line when several reads failed in a pass', () => {
      service.reportBackgroundReadPassFailures({
        pass: 'CV status scan',
        scanKey: 'slot',
        failed: 3,
        polled: 35,
      })

      expect(logger().error).toHaveBeenCalledExactlyOnceWith(
        { pass: 'CV status scan', scanKey: 'slot', failed: 3, polled: 35 },
        expect.stringContaining('Peerly API ERROR'),
      )
    })

    it("stays silent for a single record's hiccup", () => {
      service.reportBackgroundReadPassFailures({
        pass: 'CV status scan',
        failed: 1,
        polled: 35,
      })

      expect(logger().error).not.toHaveBeenCalled()
    })
  })

  describe('CampaignVerify PIN rejections', () => {
    const campaign = campaignFactory({ id: 1 }) as Campaign

    // Peerly collapses CV's answer into HTTP 400 with CV's own status nested
    // in `status_code`. These are the exact bodies prod returns.
    const cvPinError = (
      endpoint: string,
      message: string,
      nestedStatus: number,
    ) => ({
      isAxiosError: true,
      status: 400,
      config: { url: `/v2/tdlc/peerly-1/${endpoint}`, method: 'post' },
      response: {
        status: 400,
        data: { Error: message, status_code: nestedStatus },
      },
    })

    const wrongPin = () =>
      cvPinError(
        'verify_pin',
        'Campaign Verify Verify PIN API request failed.',
        422,
      )

    const declinedResend = () =>
      cvPinError(
        'resend_pin',
        'Campaign Verify Resend PIN API request failed.',
        422,
      )

    it('does not page the 10DLC channel when a candidate mistypes their PIN', async () => {
      const httpService = module.get(PeerlyHttpService)
      const usersService = module.get(UsersService)
      const slackService = module.get(SlackService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.post = vi.fn().mockRejectedValueOnce(wrongPin())

      await service.verifyCampaignVerifyPin('peerly-1', '000000', campaign)

      expect(slackService.message).not.toHaveBeenCalled()
      // Still a 422 to the candidate — only the alert is suppressed.
      expect(errorHandling.handleApiError).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            httpExceptionClass: UnprocessableEntityException,
            suppressSlackAlert: true,
            // Separate from the Slack flag on purpose: this is what keeps the
            // `Peerly API ERROR` line at warn, and so what keeps
            // win-peerly-warnings from paging on a typo.
            expectedRejection: true,
          }),
        }),
      )
    })

    it('does not page the 10DLC channel when CampaignVerify declines a resend', async () => {
      const httpService = module.get(PeerlyHttpService)
      const usersService = module.get(UsersService)
      const slackService = module.get(SlackService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.post = vi.fn().mockRejectedValueOnce(declinedResend())

      await service.resendCampaignVerifyPin('peerly-1', campaign)

      expect(slackService.message).not.toHaveBeenCalled()
      // CV refuses a resend within 10 days of mailing a PIN. Same reasoning as
      // the wrong-PIN path above: designed refusal, so warn rather than error.
      expect(errorHandling.handleApiError).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            suppressSlackAlert: true,
            expectedRejection: true,
          }),
        }),
      )
    })

    it('still pages when CampaignVerify itself is down (nested 5xx)', async () => {
      const httpService = module.get(PeerlyHttpService)
      const usersService = module.get(UsersService)
      const slackService = module.get(SlackService)
      const errorHandling = module.get(PeerlyErrorHandlingService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.post = vi
        .fn()
        .mockRejectedValueOnce(
          cvPinError(
            'verify_pin',
            'Campaign Verify Verify PIN API request failed.',
            500,
          ),
        )

      await service.verifyCampaignVerifyPin('peerly-1', '000000', campaign)

      expect(slackService.message).toHaveBeenCalledTimes(1)
      // The half that matters for the alert: CV being down must stay at error
      // level, or fixing the false pages would also remove the real one.
      expect(errorHandling.handleApiError).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            suppressSlackAlert: false,
            expectedRejection: false,
          }),
        }),
      )
    })

    it('still pages on a Peerly 400 that is not a CV passthrough', async () => {
      const httpService = module.get(PeerlyHttpService)
      const usersService = module.get(UsersService)
      const slackService = module.get(SlackService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.post = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 400,
        config: { url: '/v2/tdlc/peerly-1/verify_pin', method: 'post' },
        response: { status: 400, data: { Error: 'Invalid identity id' } },
      })

      await service.verifyCampaignVerifyPin('peerly-1', '000000', campaign)

      expect(slackService.message).toHaveBeenCalledTimes(1)
    })
  })

  describe('Slack error alert payload', () => {
    const campaign = campaignFactory({ id: 1 }) as Campaign
    const peerlyToken = 'JWT header.fake-peerly-token-value.signature'
    const submittedPin = '654321'

    // Mirrors the prod failure shape: the thrown Axios error carries the
    // outbound Authorization header and the submitted PIN on its config.
    const pinVerifyFailure = () => {
      const requestConfig = {
        url: 'https://app.peerly.com/api/v2/tdlc/11540328/verify_pin',
        method: 'post',
        headers: new AxiosHeaders({ Authorization: peerlyToken }),
        data: JSON.stringify({ code: submittedPin }),
      }
      return new AxiosError(
        'Request failed with status code 400',
        'ERR_BAD_REQUEST',
        requestConfig as AxiosError['config'],
        {},
        {
          data: {
            Error: 'Campaign Verify Verify PIN API request failed.',
            // Nested 5xx: CV itself is down, so this one does alert.
            status_code: 500,
          },
          status: 400,
          statusText: 'Bad Request',
          headers: {},
          config: requestConfig,
        } as AxiosError['response'],
      )
    }

    const postedAlert = async () => {
      const usersService = module.get(UsersService)
      const httpService = module.get(PeerlyHttpService)
      const slackService = module.get(SlackService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.post = vi.fn().mockRejectedValueOnce(pinVerifyFailure())

      await service.verifyCampaignVerifyPin('11540328', submittedPin, campaign)

      const call = vi.mocked(slackService.message).mock.calls[0]
      // Guards the negative assertions below from passing vacuously when no
      // alert was posted at all.
      expect(call).toBeDefined()
      return JSON.stringify(call?.[0])
    }

    it('posts the request line and the Peerly response body', async () => {
      const alert = await postedAlert()

      expect(alert).toContain(
        'POST https://app.peerly.com/api/v2/tdlc/11540328/verify_pin → 400',
      )
      expect(alert).toContain('Campaign Verify Verify PIN API request failed.')
      expect(alert).toContain('status_code')
    })

    it('pretty-prints the response body inside a preformatted block', async () => {
      const alert = await postedAlert()

      expect(alert).toContain('rich_text_preformatted')
      // Pretty-printed: newline + two-space indent ahead of each field.
      expect(alert).toContain(
        '{\\n  \\"Error\\": \\"Campaign Verify Verify PIN API request failed.\\"',
      )
      expect(alert).toContain('\\n  \\"status_code\\": 500\\n}')
    })

    it('passes a non-JSON response body through unescaped', async () => {
      const usersService = module.get(UsersService)
      const httpService = module.get(PeerlyHttpService)
      const slackService = module.get(SlackService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.post = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 502,
        config: {
          url: 'https://app.peerly.com/api/v2/tdlc/11540328/verify_pin',
          method: 'post',
        },
        response: { status: 502, data: '<html>Bad Gateway</html>' },
      })

      await service.verifyCampaignVerifyPin('11540328', '000000', campaign)

      const call = vi.mocked(slackService.message).mock.calls[0]
      expect(call).toBeDefined()
      const alert = JSON.stringify(call?.[0])
      // Not re-stringified into a quote-wrapped blob.
      expect(alert).toContain('<html>Bad Gateway</html>')
      expect(alert).not.toContain('\\"<html>')
    })

    it('truncates an oversized response body with a visible marker', async () => {
      const usersService = module.get(UsersService)
      const httpService = module.get(PeerlyHttpService)
      const slackService = module.get(SlackService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.post = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 502,
        config: {
          url: 'https://app.peerly.com/api/v2/tdlc/11540328/verify_pin',
          method: 'post',
        },
        response: { status: 502, data: 'x'.repeat(5000) },
      })

      await service.verifyCampaignVerifyPin('11540328', '000000', campaign)

      const call = vi.mocked(slackService.message).mock.calls[0]
      expect(call).toBeDefined()
      const alert = JSON.stringify(call?.[0])
      expect(alert).toContain('(truncated)')
      expect(alert.length).toBeLessThan(3000)
    })

    it('survives a response body that cannot be serialized', async () => {
      const usersService = module.get(UsersService)
      const httpService = module.get(PeerlyHttpService)
      const slackService = module.get(SlackService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      const circular: { Error: string; self?: object } = { Error: 'circular' }
      circular.self = circular
      httpService.post = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        status: 400,
        config: {
          url: 'https://app.peerly.com/api/v2/tdlc/11540328/verify_pin',
          method: 'post',
        },
        response: { status: 400, data: circular },
      })

      await service.verifyCampaignVerifyPin('11540328', '000000', campaign)

      const call = vi.mocked(slackService.message).mock.calls[0]
      expect(call).toBeDefined()
      expect(JSON.stringify(call?.[0])).toContain(
        'unserializable response body',
      )
    })

    it('never posts the Peerly bearer token, headers, or the PIN', async () => {
      const alert = await postedAlert()

      expect(alert).not.toContain('Authorization')
      expect(alert).not.toContain('fake-peerly-token-value')
      expect(alert).not.toContain('headers')
      expect(alert).not.toContain(submittedPin)
      expect(alert).not.toContain('ERR_BAD_REQUEST')
    })

    it('falls back to the error message on an empty response body', async () => {
      const usersService = module.get(UsersService)
      const httpService = module.get(PeerlyHttpService)
      const slackService = module.get(SlackService)
      usersService.findByCampaign = vi.fn().mockResolvedValue(baseUser)
      httpService.post = vi.fn().mockRejectedValueOnce(
        Object.assign(new Error('socket hang up'), {
          isAxiosError: true,
          config: {
            url: 'https://app.peerly.com/api/v2/tdlc/11540328/verify_pin',
            method: 'post',
          },
          response: { status: 502, data: '' },
        }),
      )

      await service.verifyCampaignVerifyPin('11540328', '000000', campaign)

      const call = vi.mocked(slackService.message).mock.calls[0]
      expect(call).toBeDefined()
      const alert = JSON.stringify(call?.[0])
      expect(alert).toContain('→ 502')
      expect(alert).toContain('socket hang up')
      // An empty bullet makes Slack reject the whole message.
      expect(alert).not.toContain('"text":""')
    })
  })
})
