import { BadGatewayException, BadRequestException } from '@nestjs/common'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { FREE_TEXTS_OFFER } from '@/shared/constants/freeTextsOffer'
import { WIN_SMS_HOLD_MIN_CENTS } from '@/shared/util/winSmsHold.util'
import { PRICE_PER_TEXT_TENTH_CENTS } from '@goodparty_org/contracts'
import {
  calcTextAmountInCents,
  maxTextsForAmountInCents,
} from '@/shared/util/textPricing.util'
import { CampaignsService } from 'src/campaigns/services/campaigns.service'
import { ContactsService } from 'src/contacts/services/contacts.service'
import { MAX_AUDIENCE_RECIPIENTS } from 'src/contacts/utils/audienceResolution.util'
import { OrganizationsService } from 'src/organizations/services/organizations.service'
import { VoterFileFilterService } from 'src/voters/services/voterFileFilter.service'
import { PeerlyPhoneList } from 'src/generated/prisma'
import { PhoneListState } from 'src/vendors/peerly/peerly.types'
import { PeerlyPhoneListCaptureService } from 'src/vendors/peerly/services/peerlyPhoneListCapture.service'
import { PeerlyPhoneListService } from 'src/vendors/peerly/services/peerlyPhoneList.service'
import { firstOrThrow } from 'src/shared/test-utils/arrays.util'
import { OutreachPurchaseMetadata } from '../types/outreach.types'
import { OutreachCreditsService } from 'src/outreachCredits/services/outreachCredits.service'
import { StripeService } from 'src/vendors/stripe/services/stripe.service'
import { OutreachService } from './outreach.service'
import { OutreachP2pSmsHoldService } from './outreachP2pSmsHold.service'
import { OutreachP2pSmsCaptureService } from './outreachP2pSmsCapture.service'
import { OutreachPurchaseHandlerService } from './outreachPurchase.service'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mockCampaignsService = {
  checkFreeTextsEligibility: vi.fn(),
  redeemFreeTexts: vi.fn(),
  isPerCampaignPricingEnabled: vi.fn(),
  findUnique: vi.fn(),
} as unknown as CampaignsService

const mockOutreachService = {
  findFirst: vi.fn(),
  finalizeOutreachPurchase: vi.fn(),
  failOutreachPurchase: vi.fn(),
  recordCheckoutSession: vi.fn(),
  recordFreePurchase: vi.fn(),
  markFreeTextsConsumed: vi.fn(),
  client: { $transaction: vi.fn((fn: (tx: object) => unknown) => fn({})) },
} as unknown as OutreachService

const mockPeerlyPhoneListService = {
  checkPhoneListStatus: vi.fn(),
  getPhoneListDetails: vi.fn(),
} as unknown as PeerlyPhoneListService

const mockPeerlyPhoneListCapture = {
  findFirst: vi.fn(),
  countRecipients: vi.fn(),
  persistSendCap: vi.fn(),
} as unknown as PeerlyPhoneListCaptureService

const mockContactsService = {
  findContactsForFilter: vi.fn(),
} as unknown as ContactsService

const mockOrganizationsService = {
  findFirst: vi.fn(),
} as unknown as OrganizationsService

const mockVoterFileFilterService = {
  findByIdAndOrganizationSlug: vi.fn(),
} as unknown as VoterFileFilterService

const mockP2pSmsHold = {
  recordHold: vi.fn(),
} as unknown as OutreachP2pSmsHoldService

const mockP2pSmsCapture = {
  captureHold: vi.fn(),
} as unknown as OutreachP2pSmsCaptureService

const mockCredits = {
  reserve: vi.fn(),
  release: vi.fn(),
} as unknown as OutreachCreditsService

// A hold checkout by default: the paid immediate-charge cap reads the session
// only to tell the two apart, and holds are exempt from it.
const mockStripe = {
  retrieveCheckoutSession: vi.fn(),
} as unknown as StripeService
vi.mocked(mockStripe.retrieveCheckoutSession).mockResolvedValue({
  metadata: { winSmsHoldBilling: 'true' },
} as never)

const mockLogger = createMockLogger()

const service = new OutreachPurchaseHandlerService(
  mockCampaignsService,
  mockOutreachService,
  mockPeerlyPhoneListService,
  mockPeerlyPhoneListCapture,
  mockContactsService,
  mockOrganizationsService,
  mockVoterFileFilterService,
  mockP2pSmsHold,
  mockP2pSmsCapture,
  mockCredits,
  mockStripe,
  mockLogger,
)

const baseMetadata: OutreachPurchaseMetadata = {
  contactCount: 500,
  outreachType: 'p2p',
  audienceSize: 1000,
  outreachId: 77,
}

// The draft a p2p checkout pays for. It names Peerly list 42, the list
// CAPTURED_LIST_FIXTURE is, so every lookup below resolves through it.
const DRAFT_FIXTURE = { phoneListId: 42, voterFileFilterId: null }
vi.mocked(mockOutreachService.findFirst).mockResolvedValue(
  DRAFT_FIXTURE as never,
)

// A draft paid before its build finished: no Peerly list yet, only the saved
// voter list the build was made from.
const PRE_BUILD_DRAFT_FIXTURE = { phoneListId: null, voterFileFilterId: 55 }
const queuePreBuildDraft = () => {
  vi.mocked(mockOutreachService.findFirst).mockResolvedValueOnce(
    PRE_BUILD_DRAFT_FIXTURE as never,
  )
}

const CAPTURED_LIST_FIXTURE: PeerlyPhoneList = {
  id: 'list-1',
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  organizationSlug: 'org-1',
  campaignId: 1,
  token: 'token-abc',
  peerlyListId: 42,
  voterFileFilterId: null,
  buildStatus: 'ready',
  buildError: null,
  requestSnapshot: null,
  lastSeenLeadsLoaded: null,
  leadsLoaded: null,
  buildAttempts: 0,
  excludedOptedOutCount: 0,
  excludedDuplicatePhoneCount: 0,
  sendCapTexts: null,
}

const PHONE_LIST_DETAILS_FIXTURE = {
  leads_duplicate: 0,
  leads_master_dnc: 0,
  leads_cell_dnc: 0,
  leads_malformed: 0,
  leads_loaded: 0,
  use_nat_dnc: 0,
  suppress_cell_phones: 0,
  account_id: 'acct-1',
  leads_acct_dnc: 0,
  list_name: 'test-list',
  list_state: PhoneListState.ACTIVE,
  list_id: 42,
  leads_cell_suppressed: 0,
  leads_supplied: 0,
  leads_invalid: 0,
  leads_nat_dnc: 0,
  upload_by: 'system',
  shared: 0,
  upload_date: '2026-01-01',
}

// Sets up the "happy path" Peerly fetch: a captured list exists for the
// token, and Peerly reports leadsLoaded for it.
const mockServerLeadsLoaded = (leadsLoaded: number) => {
  vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
    CAPTURED_LIST_FIXTURE,
  )
  vi.mocked(
    mockPeerlyPhoneListService.checkPhoneListStatus,
  ).mockResolvedValueOnce({
    Data: { list_id: 42, list_state: PhoneListState.ACTIVE },
  })
  vi.mocked(
    mockPeerlyPhoneListService.getPhoneListDetails,
  ).mockResolvedValueOnce({
    ...PHONE_LIST_DETAILS_FIXTURE,
    leads_loaded: leadsLoaded,
  })
}

// Sets up the fallback path: a captured list exists, but the Peerly status
// fetch fails, so the captured recipient count is used instead.
const mockServerFallbackCount = (count: number) => {
  vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
    CAPTURED_LIST_FIXTURE,
  )
  vi.mocked(
    mockPeerlyPhoneListService.checkPhoneListStatus,
  ).mockRejectedValueOnce(new Error('Peerly unreachable'))
  vi.mocked(mockPeerlyPhoneListCapture.countRecipients).mockResolvedValueOnce(
    count,
  )
}

// Mirrors what PeerlyErrorHandlingService.handleApiError actually throws: a
// BadGatewayException wrapping the original axios error as `cause`.
const buildPeerlyHttpError = (status: number) =>
  new BadGatewayException('Peerly API error', {
    cause: { isAxiosError: true, response: { status } },
  })

describe('calcTextAmountInCents', () => {
  it('returns 4 cents for 1 text', () => {
    expect(calcTextAmountInCents(1)).toBe(4)
  })

  it('returns 0 for 0 texts', () => {
    expect(calcTextAmountInCents(0)).toBe(0)
  })

  it('returns 1750 cents for 500 texts', () => {
    expect(calcTextAmountInCents(500)).toBe(1750)
  })

  it('uses integer arithmetic consistently', () => {
    expect(calcTextAmountInCents(3)).toBe(
      Math.floor((3 * PRICE_PER_TEXT_TENTH_CENTS + 5) / 10),
    )
  })
})

describe('OutreachPurchaseHandlerService', () => {
  describe('validatePurchase', () => {
    it('throws when contactCount is missing for a type priced off it', async () => {
      await expect(
        service.validatePurchase({
          ...baseMetadata,
          outreachType: 'text',
          contactCount: 0,
        }),
      ).rejects.toThrow(BadRequestException)
    })

    it('passes with valid contactCount', async () => {
      await expect(
        service.validatePurchase(baseMetadata),
      ).resolves.toBeUndefined()
    })

    it('does not require a contactCount for p2p, which is priced off the draft', async () => {
      await expect(
        service.validatePurchase({ ...baseMetadata, contactCount: 0 }),
      ).resolves.toBeUndefined()
    })
  })

  describe('getProductName', () => {
    it('names a non-p2p send by its count', async () => {
      await expect(
        service.getProductName(
          { ...baseMetadata, campaignId: 1, outreachType: 'text' },
          calcTextAmountInCents(500),
        ),
      ).resolves.toBe('Text outreach: 500 texts')
    })

    it('names a p2p send by the texts billed off its list', async () => {
      mockServerLeadsLoaded(1240)

      await expect(
        service.getProductName({ ...baseMetadata, campaignId: 1 }, 0),
      ).resolves.toBe('Text outreach: 1,240 texts')
    })

    it('names a hold by the texts its amount covers', async () => {
      await expect(
        service.getProductName(
          { ...baseMetadata, campaignId: 1, winSmsHoldBillingEnabled: true },
          calcTextAmountInCents(800),
        ),
      ).resolves.toBe('Text outreach: 800 texts')
    })
  })

  describe('calculateAmount', () => {
    it("uses server-side pricing off the draft's own list", async () => {
      mockServerLeadsLoaded(500)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        campaignId: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(500))
      expect(amount).toBeGreaterThan(0)
      // Only an unpaid p2p draft of this campaign is priced, and the list is
      // the one it names.
      expect(mockOutreachService.findFirst).toHaveBeenCalledWith({
        where: {
          id: 77,
          campaignId: 1,
          outreachType: 'p2p',
          status: 'pending_payment',
        },
        select: { phoneListId: true, voterFileFilterId: true },
      })
      expect(mockPeerlyPhoneListCapture.findFirst).toHaveBeenCalledWith({
        where: { peerlyListId: 42, campaignId: 1 },
      })
    })

    it('skips discount check when outreachType is not p2p', async () => {
      const amount = await service.calculateAmount({
        ...baseMetadata,
        campaignId: 1,
        outreachType: 'text',
      })

      expect(amount).toBe(calcTextAmountInCents(500))
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
      expect(mockPeerlyPhoneListCapture.findFirst).not.toHaveBeenCalled()
    })

    it('throws BadRequestException when campaignId is missing for a p2p purchase, without looking up the token', async () => {
      await expect(
        service.calculateAmount({
          ...baseMetadata,
          campaignId: undefined,
        }),
      ).rejects.toThrow(BadRequestException)

      expect(mockPeerlyPhoneListCapture.findFirst).not.toHaveBeenCalled()
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })

    it('applies free texts discount for eligible p2p campaign', async () => {
      const contactCount = 7000
      mockServerLeadsLoaded(contactCount)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount,
        campaignId: 1,
      })

      const billable = contactCount - FREE_TEXTS_OFFER.COUNT
      expect(amount).toBe(calcTextAmountInCents(billable))
    })

    it('returns 0 when contactCount equals FREE_TEXTS_OFFER.COUNT exactly', async () => {
      mockServerLeadsLoaded(FREE_TEXTS_OFFER.COUNT)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: FREE_TEXTS_OFFER.COUNT,
        campaignId: 1,
      })

      expect(amount).toBe(0)
    })

    it('returns 0 when contactCount is below FREE_TEXTS_OFFER.COUNT', async () => {
      mockServerLeadsLoaded(100)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 100,
        campaignId: 1,
      })

      expect(amount).toBe(0)
    })

    it('forgives a sub-Stripe-minimum remainder just over the free allowance (1 text over)', async () => {
      const contactCount = FREE_TEXTS_OFFER.COUNT + 1
      mockServerLeadsLoaded(contactCount)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount,
        campaignId: 1,
      })

      // Sanity: the undiscounted remainder really is non-zero and sub-floor,
      // otherwise this test would pass without the fix.
      expect(calcTextAmountInCents(1)).toBeGreaterThan(0)
      expect(calcTextAmountInCents(1)).toBeLessThan(WIN_SMS_HOLD_MIN_CENTS)
      expect(amount).toBe(0)
    })

    it('forgives a sub-Stripe-minimum remainder at the top of the forgiven range (14 texts over)', async () => {
      const contactCount = FREE_TEXTS_OFFER.COUNT + 14
      mockServerLeadsLoaded(contactCount)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount,
        campaignId: 1,
      })

      expect(calcTextAmountInCents(14)).toBeGreaterThan(0)
      expect(calcTextAmountInCents(14)).toBeLessThan(WIN_SMS_HOLD_MIN_CENTS)
      expect(amount).toBe(0)
    })

    it('still bills normally once the remainder reaches the Stripe minimum (15 texts over)', async () => {
      const contactCount = FREE_TEXTS_OFFER.COUNT + 15
      mockServerLeadsLoaded(contactCount)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount,
        campaignId: 1,
      })

      expect(calcTextAmountInCents(15)).toBeGreaterThanOrEqual(
        WIN_SMS_HOLD_MIN_CENTS,
      )
      expect(amount).toBe(calcTextAmountInCents(15))
    })

    it('does not forgive a no-offer campaign priced below the Stripe minimum', async () => {
      // No offer: a tiny send is priced (and billed) at its real sub-floor
      // amount — forgiveness is a free-texts-only concession, not a general
      // sub-50c waiver.
      mockServerLeadsLoaded(1)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 1,
        campaignId: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(1))
      expect(amount).toBeGreaterThan(0)
      expect(amount).toBeLessThan(WIN_SMS_HOLD_MIN_CENTS)
    })

    it('charges full price when campaign has no offer', async () => {
      mockServerLeadsLoaded(500)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 500,
        campaignId: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(500))
    })

    it('bills the Peerly-derived leads_loaded, not the client contactCount, and logs the mismatch', async () => {
      mockServerLeadsLoaded(80)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 100,
        campaignId: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(80))
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          clientContactCount: 100,
          serverContactCount: 80,
        }),
        expect.stringContaining('mismatch'),
      )
    })

    it('falls back to the captured recipient count when checkPhoneListStatus throws', async () => {
      mockServerFallbackCount(80)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 80,
        campaignId: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(80))
      expect(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).not.toHaveBeenCalled()
      expect(mockPeerlyPhoneListCapture.countRecipients).toHaveBeenCalledWith(
        CAPTURED_LIST_FIXTURE.id,
      )
    })

    it('falls back to the captured recipient count when getPhoneListDetails throws', async () => {
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        CAPTURED_LIST_FIXTURE,
      )
      vi.mocked(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).mockResolvedValueOnce({
        Data: { list_id: 42, list_state: PhoneListState.ACTIVE },
      })
      vi.mocked(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).mockRejectedValueOnce(new Error('Peerly details fetch failed'))
      vi.mocked(
        mockPeerlyPhoneListCapture.countRecipients,
      ).mockResolvedValueOnce(80)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 80,
        campaignId: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(80))
      expect(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).toHaveBeenCalledWith(42)
      expect(mockPeerlyPhoneListCapture.countRecipients).toHaveBeenCalledWith(
        CAPTURED_LIST_FIXTURE.id,
      )
    })

    it('throws BadRequestException, without falling back, when Peerly returns a 4xx', async () => {
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        CAPTURED_LIST_FIXTURE,
      )
      vi.mocked(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).mockRejectedValueOnce(buildPeerlyHttpError(400))

      await expect(
        service.calculateAmount({
          ...baseMetadata,
          campaignId: 1,
        }),
      ).rejects.toThrow(BadRequestException)

      expect(mockPeerlyPhoneListCapture.countRecipients).not.toHaveBeenCalled()
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })

    it('throws BadRequestException, without falling back, when getPhoneListDetails returns a 4xx', async () => {
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        CAPTURED_LIST_FIXTURE,
      )
      vi.mocked(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).mockResolvedValueOnce({
        Data: { list_id: 42, list_state: PhoneListState.ACTIVE },
      })
      vi.mocked(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).mockRejectedValueOnce(buildPeerlyHttpError(400))

      await expect(
        service.calculateAmount({
          ...baseMetadata,
          campaignId: 1,
        }),
      ).rejects.toThrow(BadRequestException)

      expect(mockPeerlyPhoneListCapture.countRecipients).not.toHaveBeenCalled()
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })

    it('falls back to the captured recipient count when Peerly returns a 5xx', async () => {
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        CAPTURED_LIST_FIXTURE,
      )
      vi.mocked(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).mockRejectedValueOnce(buildPeerlyHttpError(500))
      vi.mocked(
        mockPeerlyPhoneListCapture.countRecipients,
      ).mockResolvedValueOnce(80)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 80,
        campaignId: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(80))
      expect(mockPeerlyPhoneListCapture.countRecipients).toHaveBeenCalledWith(
        CAPTURED_LIST_FIXTURE.id,
      )
    })

    it('throws BadRequestException, without falling back, when Peerly reports the list is still processing', async () => {
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        CAPTURED_LIST_FIXTURE,
      )
      vi.mocked(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).mockResolvedValueOnce(null)

      await expect(
        service.calculateAmount({
          ...baseMetadata,
          campaignId: 1,
        }),
      ).rejects.toThrow(BadRequestException)

      expect(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).not.toHaveBeenCalled()
      expect(mockPeerlyPhoneListCapture.countRecipients).not.toHaveBeenCalled()
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })

    it('throws BadRequestException when Peerly omits list_id and no peerlyListId is stamped yet', async () => {
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce({
        ...CAPTURED_LIST_FIXTURE,
        peerlyListId: null,
      })
      vi.mocked(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).mockResolvedValueOnce({
        Data: { list_state: PhoneListState.PROCESSING },
      })

      await expect(
        service.calculateAmount({
          ...baseMetadata,
          campaignId: 1,
        }),
      ).rejects.toThrow(BadRequestException)

      expect(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).not.toHaveBeenCalled()
      expect(mockPeerlyPhoneListCapture.countRecipients).not.toHaveBeenCalled()
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })

    it('falls back to the DB-stamped peerlyListId when Peerly omits list_id', async () => {
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        CAPTURED_LIST_FIXTURE,
      )
      vi.mocked(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).mockResolvedValueOnce({
        Data: { list_state: PhoneListState.ACTIVE },
      })
      vi.mocked(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).mockResolvedValueOnce({
        ...PHONE_LIST_DETAILS_FIXTURE,
        leads_loaded: 500,
      })
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 500,
        campaignId: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(500))
      expect(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).toHaveBeenCalledWith(CAPTURED_LIST_FIXTURE.peerlyListId)
      expect(mockPeerlyPhoneListCapture.countRecipients).not.toHaveBeenCalled()
    })

    it('honors a list_id of 0 rather than treating it as absent', async () => {
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        CAPTURED_LIST_FIXTURE,
      )
      vi.mocked(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).mockResolvedValueOnce({
        Data: { list_id: 0, list_state: PhoneListState.ACTIVE },
      })
      vi.mocked(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).mockResolvedValueOnce({
        ...PHONE_LIST_DETAILS_FIXTURE,
        list_id: 0,
        leads_loaded: 500,
      })
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 500,
        campaignId: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(500))
      expect(
        mockPeerlyPhoneListService.getPhoneListDetails,
      ).toHaveBeenCalledWith(0)
    })

    it('bills $0 without falling back when Peerly confirms a legitimate 0 leads_loaded', async () => {
      mockServerLeadsLoaded(0)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 500,
        campaignId: 1,
      })

      expect(amount).toBe(0)
      expect(mockPeerlyPhoneListCapture.countRecipients).not.toHaveBeenCalled()
    })

    it('applies the free-texts discount to the server-derived count, not an understated client count', async () => {
      const serverContactCount = 7000
      mockServerLeadsLoaded(serverContactCount)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      const amount = await service.calculateAmount({
        ...baseMetadata,
        contactCount: 100,
        campaignId: 1,
      })

      const billable = serverContactCount - FREE_TEXTS_OFFER.COUNT
      expect(amount).toBe(calcTextAmountInCents(billable))
    })

    it('throws BadRequestException before any lookup when the outreachId is missing', async () => {
      await expect(
        service.calculateAmount({
          ...baseMetadata,
          outreachId: undefined,
          campaignId: 1,
        }),
      ).rejects.toThrow(BadRequestException)

      expect(mockOutreachService.findFirst).not.toHaveBeenCalled()
      expect(mockPeerlyPhoneListCapture.findFirst).not.toHaveBeenCalled()
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })

    it('throws BadRequestException when no unpaid draft of this campaign matches', async () => {
      vi.mocked(mockOutreachService.findFirst).mockResolvedValueOnce(null)

      await expect(
        service.calculateAmount({ ...baseMetadata, campaignId: 1 }),
      ).rejects.toThrow(BadRequestException)

      expect(mockPeerlyPhoneListCapture.findFirst).not.toHaveBeenCalled()
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })

    it('throws BadRequestException when the draft names no phone list', async () => {
      queuePreBuildDraft()

      await expect(
        service.calculateAmount({
          ...baseMetadata,
          campaignId: 1,
          phoneListBuildId: 'build-xyz',
        }),
      ).rejects.toThrow(BadRequestException)

      // Flag off, a build id in the checkout never stands in for the draft's
      // missing list.
      expect(mockPeerlyPhoneListCapture.findFirst).not.toHaveBeenCalled()
    })

    it("throws BadRequestException when the draft's list is not this campaign's", async () => {
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        null,
      )

      await expect(
        service.calculateAmount({
          ...baseMetadata,
          campaignId: 1,
        }),
      ).rejects.toThrow(BadRequestException)

      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })

    it('throws BadRequestException when neither Peerly nor the captured rows have a count', async () => {
      mockServerFallbackCount(0)

      await expect(
        service.calculateAmount({
          ...baseMetadata,
          campaignId: 1,
        }),
      ).rejects.toThrow(BadRequestException)

      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })
  })

  describe('calculateDiscount', () => {
    it('returns 0 for non-p2p outreachType', async () => {
      const discount = await service.calculateDiscount(500, 1, 'text')

      expect(discount).toBe(0)
    })

    it('returns 0 when campaignId is missing', async () => {
      const discount = await service.calculateDiscount(500, undefined, 'p2p')

      expect(discount).toBe(0)
    })

    it('returns 0 when campaign has no offer', async () => {
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(false)

      const discount = await service.calculateDiscount(500, 1, 'p2p')

      expect(discount).toBe(0)
    })

    it('caps discount at FREE_TEXTS_OFFER.COUNT when contactCount exceeds it', async () => {
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(true)

      const discount = await service.calculateDiscount(10000, 1, 'p2p')

      expect(discount).toBe(calcTextAmountInCents(FREE_TEXTS_OFFER.COUNT))
    })

    it('discounts actual contactCount when below FREE_TEXTS_OFFER.COUNT', async () => {
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(true)

      const discount = await service.calculateDiscount(200, 1, 'p2p')

      expect(discount).toBe(calcTextAmountInCents(200))
    })
  })

  describe('executePaymentFailed', () => {
    it('fails the draft the session names, scoped to its campaign', async () => {
      await service.executePaymentFailed('cs_failed', {
        ...baseMetadata,
        campaignId: '111',
        outreachId: '123',
      })

      expect(
        mockOutreachService.failOutreachPurchase,
      ).toHaveBeenCalledExactlyOnceWith(123, 111, 'cs_failed')
    })

    it('ignores a session with no draft to unwind', async () => {
      await service.executePaymentFailed('cs_failed', {
        ...baseMetadata,
        outreachId: undefined,
        campaignId: 111,
      })

      expect(mockOutreachService.failOutreachPurchase).not.toHaveBeenCalled()
    })
  })

  describe('executePostPurchase', () => {
    const purchaseMetadata = {
      ...baseMetadata,
      campaignId: 111,
    }

    it('stops after a refused duplicate: nothing recorded, redeemed or captured', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('duplicate_refused')

      await service.executePostPurchase('cs_live_dup', {
        ...purchaseMetadata,
        outreachId: 5,
      })

      expect(mockOutreachService.recordCheckoutSession).not.toHaveBeenCalled()
      expect(mockOutreachService.markFreeTextsConsumed).not.toHaveBeenCalled()
      expect(mockCampaignsService.redeemFreeTexts).not.toHaveBeenCalled()
      expect(mockP2pSmsCapture.captureHold).not.toHaveBeenCalled()
    })

    it('records a real checkout session on the row after finalize', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      await service.executePostPurchase('cs_test_session_1', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      expect(mockOutreachService.recordCheckoutSession).toHaveBeenCalledWith(
        123,
        111,
        'cs_test_session_1',
      )
    })

    it('records the zero-amount marker as a free purchase, not a session', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      await service.executePostPurchase('free_confirmed_abc', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      expect(mockOutreachService.recordCheckoutSession).not.toHaveBeenCalled()
      expect(mockOutreachService.recordFreePurchase).toHaveBeenCalledWith(
        123,
        111,
        'free_confirmed_abc',
      )
    })

    it('finalizes a string outreachId before redeeming free texts', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)
      vi.mocked(
        mockOutreachService.markFreeTextsConsumed,
      ).mockResolvedValueOnce(true)

      await service.executePostPurchase('pi_draft', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      // The third argument is what paid for the send, carried so a finalize
      // failure line names the charge somebody may have to refund.
      expect(mockOutreachService.finalizeOutreachPurchase).toHaveBeenCalledWith(
        123,
        111,
        'pi_draft',
      )
      expect(mockCampaignsService.redeemFreeTexts).toHaveBeenCalledWith(111)

      const finalizeOrder = firstOrThrow(
        vi.mocked(mockOutreachService.finalizeOutreachPurchase).mock
          .invocationCallOrder,
      )
      const redeemOrder = firstOrThrow(
        vi.mocked(mockCampaignsService.redeemFreeTexts).mock
          .invocationCallOrder,
      )
      expect(finalizeOrder).toBeLessThan(redeemOrder)
    })

    it('stamps the row consumed server-side before redeeming', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)
      vi.mocked(
        mockOutreachService.markFreeTextsConsumed,
      ).mockResolvedValueOnce(true)

      await service.executePostPurchase('free_confirmed_xyz', {
        ...purchaseMetadata,
        outreachId: '124',
      })

      expect(mockOutreachService.markFreeTextsConsumed).toHaveBeenCalledWith(
        124,
        111,
      )
      const stampOrder = firstOrThrow(
        vi.mocked(mockOutreachService.markFreeTextsConsumed).mock
          .invocationCallOrder,
      )
      const redeemOrder = firstOrThrow(
        vi.mocked(mockCampaignsService.redeemFreeTexts).mock
          .invocationCallOrder,
      )
      expect(stampOrder).toBeLessThan(redeemOrder)
    })

    it('skips redemption and surfaces the error when the stamp fails', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)
      vi.mocked(
        mockOutreachService.markFreeTextsConsumed,
      ).mockRejectedValueOnce(new Error('db write failed'))

      await expect(
        service.executePostPurchase('free_confirmed_stamp_fail', {
          ...purchaseMetadata,
          outreachId: '126',
        }),
      ).rejects.toThrow('db write failed')

      expect(mockCampaignsService.redeemFreeTexts).not.toHaveBeenCalled()
    })

    it('surfaces a redemption failure so the webhook retries', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)
      vi.mocked(
        mockOutreachService.markFreeTextsConsumed,
      ).mockResolvedValueOnce(true)
      vi.mocked(mockCampaignsService.redeemFreeTexts).mockRejectedValueOnce(
        new Error('serialization conflict'),
      )

      await expect(
        service.executePostPurchase('free_confirmed_redeem_fail', {
          ...purchaseMetadata,
          outreachId: '127',
        }),
      ).rejects.toThrow('serialization conflict')
    })

    it('skips redemption when the row cannot be stamped', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)
      vi.mocked(
        mockOutreachService.markFreeTextsConsumed,
      ).mockResolvedValueOnce(false)

      await service.executePostPurchase('free_confirmed_unstampable', {
        ...purchaseMetadata,
        outreachId: '128',
      })

      expect(mockCampaignsService.redeemFreeTexts).not.toHaveBeenCalled()
    })

    it('does not stamp consumption when no offer was redeemed', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      await service.executePostPurchase('cs_test_session_2', {
        ...purchaseMetadata,
        outreachId: '125',
      })

      expect(mockOutreachService.markFreeTextsConsumed).not.toHaveBeenCalled()
    })

    it('rethrows a finalize failure and skips redemption', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockRejectedValueOnce(new Error('peerly down'))

      await expect(
        service.executePostPurchase('pi_fail', {
          ...purchaseMetadata,
          outreachId: 123,
        }),
      ).rejects.toThrow('peerly down')

      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
      expect(mockCampaignsService.redeemFreeTexts).not.toHaveBeenCalled()
    })

    it('leaves the offer unredeemed for a legacy no-outreachId session', async () => {
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      await service.executePostPurchase('pi_legacy', {
        ...purchaseMetadata,
        outreachId: undefined,
      })

      expect(
        mockOutreachService.finalizeOutreachPurchase,
      ).not.toHaveBeenCalled()
      // Consuming the offer with no row to stamp would defeat the cancel
      // path's restore — legacy sessions leave the offer with the candidate.
      expect(mockCampaignsService.redeemFreeTexts).not.toHaveBeenCalled()
      expect(mockOutreachService.markFreeTextsConsumed).not.toHaveBeenCalled()
    })

    it('does nothing for non-p2p outreachType even with an outreachId', async () => {
      await service.executePostPurchase('pi_text', {
        ...purchaseMetadata,
        outreachType: 'text',
        outreachId: 123,
      })

      expect(
        mockOutreachService.finalizeOutreachPurchase,
      ).not.toHaveBeenCalled()
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
      expect(mockCampaignsService.redeemFreeTexts).not.toHaveBeenCalled()
    })
  })

  describe('Win SMS hold billing (win_sms_hold_billing)', () => {
    // winSmsHoldBillingEnabled is resolved ONCE by PurchaseService at entry
    // and passed in as a plain field — calculateAmount never reads a flag
    // itself. Defaults true for this describe (most cases are "flag ON");
    // the few "flag OFF" cases override it per-call below.
    const purchaseMetadata = {
      ...baseMetadata,
      campaignId: 111,
      winSmsHoldBillingEnabled: true,
      // Read only for a draft with no Peerly list yet; a draft that names its
      // list (the default fixture) ignores it.
      phoneListBuildId: 'build-xyz',
    }
    // executePostPurchase never reads the flag either — recordHold is called
    // unconditionally and its OWN return (durably read off the live PI's
    // capture_method) says whether this was a hold-model checkout. Default
    // true here mirrors the old "flag ON" test expectations; the one
    // non-hold-model test below overrides it per-call.
    vi.mocked(mockP2pSmsHold.recordHold).mockResolvedValue(true)

    it('partial coverage: prices the UNDISCOUNTED amount over FREE_TEXTS_OFFER.COUNT', async () => {
      mockServerLeadsLoaded(6000)
      // Eligible for the offer, but it only covers part of this send — the
      // hold still covers the full undiscounted count; the discount is
      // applied at capture, clamped to this hold.
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(true)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 6000,
      })

      expect(amount).toBe(calcTextAmountInCents(6000))
      expect(amount).not.toBe(
        calcTextAmountInCents(6000 - FREE_TEXTS_OFFER.COUNT),
      )
      expect(mockCampaignsService.checkFreeTextsEligibility).toHaveBeenCalled()
      // HARD send cap (D2b): persisted onto the build at session creation so the
      // upload caps to the paid count regardless of the hold-link timing.
      expect(mockPeerlyPhoneListCapture.persistSendCap).toHaveBeenCalledWith(
        CAPTURED_LIST_FIXTURE.id,
        maxTextsForAmountInCents(amount),
      )
    })

    it('PROD BUG REPRO: fully covered by the free-texts offer on a READY build returns 0 and places no hold', async () => {
      // Real prod failures: contactCounts like 1992/3951/1074/2895/2034, each
      // under FREE_TEXTS_OFFER.COUNT, on a build already ready — the client
      // showed "Free" and called complete-free-purchase, which 400'd because
      // this path priced the undiscounted amount. It must return 0.
      vi.mocked(mockPeerlyPhoneListCapture.persistSendCap).mockClear()
      mockServerLeadsLoaded(1992)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(true)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 1992,
      })

      expect(amount).toBe(0)
      expect(mockCampaignsService.checkFreeTextsEligibility).toHaveBeenCalled()
      // Free path: no hold placed, so no send cap to persist.
      expect(mockPeerlyPhoneListCapture.persistSendCap).not.toHaveBeenCalled()
    })

    it('fully covered at exactly FREE_TEXTS_OFFER.COUNT on a READY build returns 0', async () => {
      mockServerLeadsLoaded(FREE_TEXTS_OFFER.COUNT)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(true)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: FREE_TEXTS_OFFER.COUNT,
      })

      expect(amount).toBe(0)
    })

    it('flag ON: does NOT persist a send cap for a forgiven ($0) amount (no hold, nothing to cap)', async () => {
      // This file has no per-test mock reset, so clear the shared spy before
      // asserting it was never called on THIS path.
      vi.mocked(mockPeerlyPhoneListCapture.persistSendCap).mockClear()
      mockServerLeadsLoaded(10)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(false)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 10,
      })

      expect(amount).toBe(0)
      expect(mockPeerlyPhoneListCapture.persistSendCap).not.toHaveBeenCalled()
    })

    it('flag OFF: still applies the free-texts discount (inert)', async () => {
      mockServerLeadsLoaded(6000)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        winSmsHoldBillingEnabled: false,
        contactCount: 6000,
      })

      expect(amount).toBe(calcTextAmountInCents(6000 - FREE_TEXTS_OFFER.COUNT))
    })

    it('flag ON: forgives a sub-50c undiscounted amount (no hold, amount 0)', async () => {
      // 10 texts = 35c undiscounted, below Stripe's 50c authorization floor.
      mockServerLeadsLoaded(10)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(false)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 10,
      })

      expect(amount).toBe(0)
      // Would otherwise bill the full 35c with no offer.
      expect(calcTextAmountInCents(10)).toBe(35)
    })

    // --- PRE-BUILD estimate (slice D2a): pay before the list is built. ---
    //
    // This file has no per-test mock reset, so an unconsumed `...Once` queue
    // leaks into the next test. These helpers queue exactly what each path
    // consumes, in order: the build-row lookup (carrying the request snapshot the
    // estimate now reads), then the saved-filter lookup, then the has-cell count.

    // A build NOT yet `ready`, carrying the request snapshot the build will
    // re-resolve — the estimate reads THIS, not the row's voterFileFilterId
    // column, so it prices the same merged filter the build resolves.
    const queuePreBuildRow = (
      requestSnapshot: Record<string, unknown> | null,
    ) => {
      queuePreBuildDraft()
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce({
        ...CAPTURED_LIST_FIXTURE,
        buildStatus: 'processing',
        peerlyListId: null,
        requestSnapshot: requestSnapshot as never,
      })
    }

    const queueSavedFilter = (savedFilter: Record<string, unknown> | null) => {
      vi.mocked(
        mockVoterFileFilterService.findByIdAndOrganizationSlug,
      ).mockResolvedValueOnce(savedFilter as never)
    }

    const queueCount = (totalResults: number) => {
      vi.mocked(mockOrganizationsService.findFirst).mockResolvedValueOnce({
        slug: CAPTURED_LIST_FIXTURE.organizationSlug,
      } as never)
      vi.mocked(
        mockContactsService.findContactsForFilter,
      ).mockResolvedValueOnce({
        people: [],
        pagination: { totalResults },
      } as never)
    }

    it('flag ON + build NOT ready: holds the UNDISCOUNTED has-cell count of the merged filter, not a live leads_loaded fetch', async () => {
      queuePreBuildRow({ name: 'x', voterFileFilterId: 55 })
      queueSavedFilter({ id: 55, search: null })
      queueCount(5000)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 4000,
      })

      // Priced off the merged-filter has-cell count, undiscounted — the upper
      // bound the hold authorizes before the list exists.
      expect(amount).toBe(calcTextAmountInCents(5000))
      // HARD send cap (D2b): the pre-build path persists the cap onto the build
      // at session creation — BEFORE the webhook link — so the background build
      // upload caps to it even if it resolves before the hold links.
      expect(mockPeerlyPhoneListCapture.persistSendCap).toHaveBeenCalledWith(
        CAPTURED_LIST_FIXTURE.id,
        maxTextsForAmountInCents(amount),
      )
      // Counted the SAME way the build does: findContactsForFilter with
      // hasCellPhone forced, never a saved-filter-only aggregate.
      expect(mockContactsService.findContactsForFilter).toHaveBeenCalledWith(
        expect.objectContaining({ hasCellPhone: true }),
        { resultsPerPage: 1, page: 1 },
        expect.objectContaining({
          slug: CAPTURED_LIST_FIXTURE.organizationSlug,
        }),
      )
      // No build yet, so the live Peerly leads_loaded fetch is never attempted.
      expect(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).not.toHaveBeenCalled()
    })

    it('flag ON + build NOT ready: estimate reflects a snapshot that WIDENS the saved filter (search null overrides a saved search) — the upper bound holds', async () => {
      // Saved filter is narrowed by a search term; the round-tripped build request
      // sends search: null, so the build resolves a WIDER audience. The estimate
      // must count that merged (wider) filter, not the saved narrowing.
      queuePreBuildRow({ name: 'x', voterFileFilterId: 55, search: null })
      queueSavedFilter({ id: 55, search: 'narrow-term' })
      queueCount(9000)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 4000,
      })

      expect(amount).toBe(calcTextAmountInCents(9000))
      // The count ran against the MERGED filter: the snapshot's null search
      // overrides the saved narrowing, so the wider audience is what was priced.
      expect(mockContactsService.findContactsForFilter).toHaveBeenCalledWith(
        expect.objectContaining({ search: null, hasCellPhone: true }),
        { resultsPerPage: 1, page: 1 },
        expect.anything(),
      )
    })

    it('flag ON + build NOT ready: requires build-ready when the estimate is a free ($0/sub-50c) send', async () => {
      // 10 reachable = 35c, below Stripe's 50c floor: a pre-build free send would
      // place no hold and strand, so it is refused until the build is ready.
      queuePreBuildRow({ name: 'x', voterFileFilterId: 55 })
      queueSavedFilter({ id: 55, search: null })
      queueCount(10)

      await expect(
        service.calculateAmount({ ...purchaseMetadata, contactCount: 10 }),
      ).rejects.toThrow(BadRequestException)
    })

    it('flag ON + build NOT ready: rejects a pre-build pay with no saved voter list in the snapshot', async () => {
      // Snapshot carries no voterFileFilterId: throws BEFORE any filter/count
      // read, so none is queued.
      queuePreBuildRow({ name: 'x' })

      await expect(
        service.calculateAmount({ ...purchaseMetadata, contactCount: 4000 }),
      ).rejects.toThrow(BadRequestException)
      expect(
        mockVoterFileFilterService.findByIdAndOrganizationSlug,
      ).not.toHaveBeenCalled()
      expect(mockContactsService.findContactsForFilter).not.toHaveBeenCalled()
    })

    it('flag ON + build NOT ready: fails closed on a missing/invalid request snapshot', async () => {
      // A null snapshot is what the async build itself would reject (park failed),
      // so the estimate must not fall back to some other filter — it throws.
      queuePreBuildRow(null)

      await expect(
        service.calculateAmount({ ...purchaseMetadata, contactCount: 4000 }),
      ).rejects.toThrow(BadRequestException)
      expect(
        mockVoterFileFilterService.findByIdAndOrganizationSlug,
      ).not.toHaveBeenCalled()
    })

    it('flag ON + build NOT ready: fails closed when the snapshot references a filter this org cannot see', async () => {
      queuePreBuildRow({ name: 'x', voterFileFilterId: 55 })
      queueSavedFilter(null)

      await expect(
        service.calculateAmount({ ...purchaseMetadata, contactCount: 4000 }),
      ).rejects.toThrow(BadRequestException)
      // Never counts off an unresolved filter.
      expect(mockContactsService.findContactsForFilter).not.toHaveBeenCalled()
    })

    it('flag ON + build FAILED: refuses checkout (a hold would strand — no build-ready edge)', async () => {
      queuePreBuildDraft()
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce({
        ...CAPTURED_LIST_FIXTURE,
        buildStatus: 'failed',
        peerlyListId: null,
        voterFileFilterId: 55,
      })

      await expect(
        service.calculateAmount({ ...purchaseMetadata, contactCount: 4000 }),
      ).rejects.toThrow(BadRequestException)
      // Rejected on build status alone — never reaches the estimate (no filter
      // lookup, no count).
      expect(
        mockVoterFileFilterService.findByIdAndOrganizationSlug,
      ).not.toHaveBeenCalled()
      expect(mockContactsService.findContactsForFilter).not.toHaveBeenCalled()
    })

    it('flag ON + build NOT ready: refuses a filter over the phone-list limit (a hold would strand — the build cannot complete)', async () => {
      queuePreBuildRow({ name: 'x', voterFileFilterId: 55 })
      queueSavedFilter({ id: 55, search: null })
      queueCount(MAX_AUDIENCE_RECIPIENTS + 1)

      await expect(
        service.calculateAmount({ ...purchaseMetadata, contactCount: 4000 }),
      ).rejects.toThrow(
        'This list reaches over 200,000 people, which is more than one ' +
          'text campaign can send to. Narrow your filters and try again.',
      )
    })

    it('flag ON + build ready: still bills the final leads_loaded basis, not the match-count estimate', async () => {
      // CAPTURED_LIST_FIXTURE is `ready`, so the ready path runs the live fetch.
      mockServerLeadsLoaded(500)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 500,
      })

      expect(amount).toBe(calcTextAmountInCents(500))
      // The ready path never reaches the pre-build match-count estimate.
      expect(mockContactsService.findContactsForFilter).not.toHaveBeenCalled()
    })

    it('flag ON: records the hold before finalizing a paid (cs_) session', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        CAPTURED_LIST_FIXTURE,
      )

      await service.executePostPurchase('cs_hold_1', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      // Linked to the list the draft names, the one the checkout was priced
      // on — the build id in the metadata is not consulted.
      expect(mockOutreachService.findFirst).toHaveBeenCalledWith({
        where: { id: 123, campaignId: 111 },
        select: { phoneListId: true, voterFileFilterId: true },
      })
      expect(mockPeerlyPhoneListCapture.findFirst).toHaveBeenCalledWith({
        where: { peerlyListId: 42, campaignId: 111 },
      })
      expect(mockP2pSmsHold.recordHold).toHaveBeenCalledWith({
        outreachId: 123,
        checkoutSessionId: 'cs_hold_1',
        peerlyPhoneListId: CAPTURED_LIST_FIXTURE.id,
      })
    })

    it('flag ON: fires the capture edge for a paid (cs_) hold session', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      await service.executePostPurchase('cs_hold_capture', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      expect(mockP2pSmsCapture.captureHold).toHaveBeenCalledWith(123)
    })

    it('flag ON + paid session: passes the outreachId so redeemFreeTexts can stamp the winner atomically', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)
      vi.mocked(
        mockOutreachService.markFreeTextsConsumed,
      ).mockResolvedValueOnce(true)

      await service.executePostPurchase('cs_hold_offer', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      // No separate pre-stamp call: the per-send satellite flag is only ever
      // set by redeemFreeTexts itself, inside the same transaction as the
      // campaign CAS win, so a losing concurrent send can never end up stamped.
      expect(mockCampaignsService.redeemFreeTexts).toHaveBeenCalledWith(
        111,
        123,
      )
    })

    it('flag ON + free (non cs_) session: redeems without a winSmsHoldOutreachId', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)
      vi.mocked(
        mockOutreachService.markFreeTextsConsumed,
      ).mockResolvedValueOnce(true)

      await service.executePostPurchase('free_confirmed_hold_offer', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      // A forgiven/free send never places a hold, so there is no satellite
      // signal to stamp — redeeming must not pass an outreachId.
      expect(mockCampaignsService.redeemFreeTexts).toHaveBeenCalledWith(111)
    })

    // NO FLAG GATE on the webhook: recordHold is ALWAYS attempted for a paid
    // (cs_) session with an outreachId — never skipped on a flag read, so a
    // flag flip between session-creation and this webhook can never strand an
    // already-placed hold. recordHold itself durably determines (off the live
    // PI's capture_method) that an immediate-charge session is not a hold, and
    // its `false` return is what skips the capture attempt here — not a flag.
    it("an immediate-charge (non-hold-model) checkout fires no capture, per recordHold's own durable signal", async () => {
      vi.mocked(mockP2pSmsHold.recordHold).mockResolvedValueOnce(false)
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      await service.executePostPurchase('cs_hold_2', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      // recordHold IS called (no flag short-circuit) — it just reports false.
      expect(mockP2pSmsHold.recordHold).toHaveBeenCalled()
      expect(mockP2pSmsCapture.captureHold).not.toHaveBeenCalled()
    })

    it('flag ON: places no hold and fires no capture on the zero-amount free path', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)

      await service.executePostPurchase('free_confirmed_abc', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      expect(mockP2pSmsHold.recordHold).not.toHaveBeenCalled()
      expect(mockP2pSmsCapture.captureHold).not.toHaveBeenCalled()
    })

    // --- ASYNC build (slice G): a draft paid before its build finished has
    // no Peerly list yet, so the checkout's build id is the only handle to the
    // build. It is held to the server-validated campaign (111 here) AND to the
    // draft's own saved voter list (55). A draft that names its list ignores it.

    it('flag ON + pre-build draft, build since ready: bills leads_loaded and persists the cap, scoped to the campaign and the draft list', async () => {
      // CAPTURED_LIST_FIXTURE is `ready` and carries token 'token-abc'; the
      // build is resolved by id, then billed off the row's OWN token.
      queuePreBuildDraft()
      mockServerLeadsLoaded(500)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 500,
      })

      expect(amount).toBe(calcTextAmountInCents(500))
      expect(mockPeerlyPhoneListCapture.findFirst).toHaveBeenCalledWith({
        where: { id: 'build-xyz', campaignId: 111, voterFileFilterId: 55 },
      })
      expect(mockPeerlyPhoneListCapture.persistSendCap).toHaveBeenCalledWith(
        CAPTURED_LIST_FIXTURE.id,
        maxTextsForAmountInCents(amount),
      )
    })

    it('flag ON + pre-build draft, build NOT ready: bills the merged-filter estimate and persists the cap', async () => {
      queuePreBuildRow({ name: 'x', voterFileFilterId: 55 })
      queueSavedFilter({ id: 55, search: null })
      queueCount(5000)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 4000,
      })

      expect(amount).toBe(calcTextAmountInCents(5000))
      expect(mockPeerlyPhoneListCapture.findFirst).toHaveBeenCalledWith({
        where: { id: 'build-xyz', campaignId: 111, voterFileFilterId: 55 },
      })
      expect(mockPeerlyPhoneListCapture.persistSendCap).toHaveBeenCalledWith(
        CAPTURED_LIST_FIXTURE.id,
        maxTextsForAmountInCents(amount),
      )
    })

    it('flag ON + pre-build draft, build of another campaign or another voter list: refuses, never bills, caps, or checks eligibility', async () => {
      vi.mocked(mockPeerlyPhoneListCapture.persistSendCap).mockClear()
      vi.mocked(mockCampaignsService.checkFreeTextsEligibility).mockClear()
      queuePreBuildDraft()
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce(
        null,
      )

      await expect(
        service.calculateAmount({
          ...purchaseMetadata,
          phoneListBuildId: 'build-foreign',
        }),
      ).rejects.toThrow(BadRequestException)

      expect(mockPeerlyPhoneListCapture.findFirst).toHaveBeenCalledWith({
        where: { id: 'build-foreign', campaignId: 111, voterFileFilterId: 55 },
      })
      expect(mockPeerlyPhoneListCapture.persistSendCap).not.toHaveBeenCalled()
      expect(
        mockCampaignsService.checkFreeTextsEligibility,
      ).not.toHaveBeenCalled()
    })

    it('flag ON + pre-build draft with no build id or no saved voter list: refuses before any list lookup', async () => {
      queuePreBuildDraft()
      await expect(
        service.calculateAmount({
          ...purchaseMetadata,
          phoneListBuildId: undefined,
        }),
      ).rejects.toThrow(BadRequestException)

      vi.mocked(mockOutreachService.findFirst).mockResolvedValueOnce({
        phoneListId: null,
        voterFileFilterId: null,
      } as never)
      await expect(service.calculateAmount(purchaseMetadata)).rejects.toThrow(
        BadRequestException,
      )

      expect(mockPeerlyPhoneListCapture.findFirst).not.toHaveBeenCalled()
    })

    it('flag ON + draft names its list: bills that list, never the build the checkout names', async () => {
      mockServerLeadsLoaded(8000)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 10,
      })

      expect(amount).toBe(calcTextAmountInCents(8000))
      expect(mockPeerlyPhoneListCapture.findFirst).toHaveBeenCalledWith({
        where: { peerlyListId: 42, campaignId: 111 },
      })
      expect(mockPeerlyPhoneListCapture.findFirst).not.toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'build-xyz' }),
        }),
      )
    })

    it("flag OFF: bills the draft's list with the discount and ignores the build id", async () => {
      vi.mocked(mockPeerlyPhoneListCapture.persistSendCap).mockClear()
      mockServerLeadsLoaded(6000)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(true)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        winSmsHoldBillingEnabled: false,
        contactCount: 6000,
      })

      expect(amount).toBe(calcTextAmountInCents(6000 - FREE_TEXTS_OFFER.COUNT))
      expect(mockPeerlyPhoneListCapture.findFirst).toHaveBeenCalledWith({
        where: { peerlyListId: 42, campaignId: 111 },
      })
      expect(mockPeerlyPhoneListCapture.persistSendCap).not.toHaveBeenCalled()
    })

    it("flag ON: links a pre-build draft's hold to its build, resolved the way it was priced", async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)
      queuePreBuildDraft()
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValueOnce({
        ...CAPTURED_LIST_FIXTURE,
        id: 'build-xyz',
      })

      await service.executePostPurchase('cs_hold_bid', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      expect(mockPeerlyPhoneListCapture.findFirst).toHaveBeenCalledWith({
        where: { id: 'build-xyz', campaignId: 111, voterFileFilterId: 55 },
      })
      expect(mockP2pSmsHold.recordHold).toHaveBeenCalledWith({
        outreachId: 123,
        checkoutSessionId: 'cs_hold_bid',
        peerlyPhoneListId: 'build-xyz',
      })
    })

    it('flag ON: still records the hold, unlinked, when the draft cannot be found', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValueOnce(false)
      vi.mocked(mockOutreachService.findFirst).mockResolvedValueOnce(null)

      await service.executePostPurchase('cs_hold_gone', {
        ...purchaseMetadata,
        outreachId: '123',
      })

      expect(mockPeerlyPhoneListCapture.findFirst).not.toHaveBeenCalled()
      expect(mockP2pSmsHold.recordHold).toHaveBeenCalledWith({
        outreachId: 123,
        checkoutSessionId: 'cs_hold_gone',
        peerlyPhoneListId: undefined,
      })
    })
  })

  describe('plan credit (win_per_campaign_pricing)', () => {
    const CREDIT_CENTS = 17500
    const purchaseMetadata = { ...baseMetadata, campaignId: 111 }

    const withCredit = (
      balanceCents: number,
      planEndedAt: Date | null = null,
    ) => {
      vi.mocked(
        mockCampaignsService.isPerCampaignPricingEnabled,
      ).mockResolvedValue(true)
      vi.mocked(mockCampaignsService.findUnique).mockResolvedValue({
        outreachCreditCents: balanceCents,
        planEndedAt,
      } as never)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(false)
    }

    afterEach(() => {
      vi.mocked(mockCampaignsService.isPerCampaignPricingEnabled).mockReset()
      vi.mocked(mockCampaignsService.findUnique).mockReset()
      vi.mocked(mockCampaignsService.checkFreeTextsEligibility).mockReset()
    })

    it('charges $0 when the credit covers the whole send', async () => {
      withCredit(CREDIT_CENTS)
      mockServerLeadsLoaded(2400)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 2400,
      })

      expect(calcTextAmountInCents(2400)).toBe(8400)
      expect(amount).toBe(0)
    })

    it('charges the remainder when the credit covers part of the send', async () => {
      withCredit(CREDIT_CENTS)
      mockServerLeadsLoaded(8572)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 8572,
      })

      expect(amount).toBe(calcTextAmountInCents(8572) - CREDIT_CENTS)
    })

    it('forgives a remainder under the Stripe minimum', async () => {
      withCredit(8390)
      mockServerLeadsLoaded(2400)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 2400,
      })

      expect(amount).toBe(0)
    })

    it('draws no credit once the plan has ended', async () => {
      withCredit(CREDIT_CENTS, new Date('2026-01-01'))
      mockServerLeadsLoaded(2400)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 2400,
      })

      expect(amount).toBe(8400)
    })

    it('leaves the full amount alone with the flag off', async () => {
      mockServerLeadsLoaded(2400)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 2400,
      })

      expect(amount).toBe(8400)
      expect(mockCampaignsService.findUnique).not.toHaveBeenCalled()
    })

    it('keeps the free-texts path for a campaign still holding the offer', async () => {
      withCredit(CREDIT_CENTS)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(true)
      mockServerLeadsLoaded(7000)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 7000,
      })

      expect(amount).toBe(calcTextAmountInCents(7000 - FREE_TEXTS_OFFER.COUNT))
      expect(mockCampaignsService.findUnique).not.toHaveBeenCalled()
    })

    it('with win_sms_hold_billing also on, holds the full undiscounted amount', async () => {
      withCredit(CREDIT_CENTS)
      mockServerLeadsLoaded(2400)

      const amount = await service.calculateAmount({
        ...purchaseMetadata,
        contactCount: 2400,
        winSmsHoldBillingEnabled: true,
      })

      expect(amount).toBe(8400)
      expect(mockCampaignsService.findUnique).not.toHaveBeenCalled()
    })

    it('reserves the credit against the undiscounted estimate before the hold is recorded', async () => {
      withCredit(CREDIT_CENTS)
      vi.mocked(mockCredits.reserve).mockResolvedValueOnce(8400)
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      mockServerLeadsLoaded(2400)

      await service.executePostPurchase('cs_credit_1', {
        ...purchaseMetadata,
        winSmsHoldBillingEnabled: true,
      })

      expect(mockCredits.reserve).toHaveBeenCalledWith({}, 111, 77, 8400)
      expect(
        vi.mocked(mockCredits.reserve).mock.invocationCallOrder[0],
      ).toBeLessThan(
        vi.mocked(mockP2pSmsHold.recordHold).mock.invocationCallOrder[0] ??
          Infinity,
      )
    })

    it('reserves against the hold send cap for a hold checkout, with no live Peerly call', async () => {
      withCredit(CREDIT_CENTS)
      vi.mocked(mockCredits.reserve).mockResolvedValueOnce(CREDIT_CENTS)
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValue({
        ...CAPTURED_LIST_FIXTURE,
        sendCapTexts: 7000,
      })

      await service.executePostPurchase('cs_credit_2', {
        ...purchaseMetadata,
        winSmsHoldBillingEnabled: true,
      })

      expect(mockCredits.reserve).toHaveBeenCalledWith(
        {},
        111,
        77,
        calcTextAmountInCents(7000),
      )
      expect(
        mockPeerlyPhoneListService.checkPhoneListStatus,
      ).not.toHaveBeenCalled()
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockReset()
    })

    it('caps a free send to the texts the reserve pays for when the balance shrank', async () => {
      withCredit(CREDIT_CENTS)
      vi.mocked(mockCredits.reserve).mockResolvedValueOnce(4000)
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValue(
        CAPTURED_LIST_FIXTURE,
      )
      mockServerLeadsLoaded(2400)

      await service.executePostPurchase('free_confirmed_1', purchaseMetadata)

      expect(mockPeerlyPhoneListCapture.persistSendCap).toHaveBeenCalledWith(
        CAPTURED_LIST_FIXTURE.id,
        maxTextsForAmountInCents(4000),
      )
      vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockReset()
    })

    describe('paid immediate checkout whose reserve came up short', () => {
      const arrange = (reservedCents: number, subtotalCents: number) => {
        withCredit(CREDIT_CENTS)
        vi.mocked(mockCredits.reserve).mockResolvedValueOnce(reservedCents)
        vi.mocked(
          mockOutreachService.finalizeOutreachPurchase,
        ).mockResolvedValueOnce('finalized')
        vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockResolvedValue(
          CAPTURED_LIST_FIXTURE,
        )
        vi.mocked(mockP2pSmsHold.recordHold).mockResolvedValueOnce(false)
        vi.mocked(mockStripe.retrieveCheckoutSession).mockResolvedValueOnce({
          metadata: {},
          amount_subtotal: subtotalCents,
        } as never)
        mockServerLeadsLoaded(2400)
      }

      it('caps the send to the texts credit plus card pay for', async () => {
        // Estimate 8400: the card paid 4400 against a balance of 4000 at
        // session time, but only 1000 of it was still there at the webhook.
        arrange(1000, 4400)

        await service.executePostPurchase('cs_short_1', purchaseMetadata)

        expect(mockPeerlyPhoneListCapture.persistSendCap).toHaveBeenCalledWith(
          CAPTURED_LIST_FIXTURE.id,
          maxTextsForAmountInCents(5400),
        )
        vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockReset()
      })

      it('leaves the send uncapped when credit plus card cover it', async () => {
        arrange(4000, 4400)

        await service.executePostPurchase('cs_short_2', purchaseMetadata)

        expect(mockPeerlyPhoneListCapture.persistSendCap).not.toHaveBeenCalled()
        vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockReset()
      })

      it('lets a shortfall under the 50 cent minimum through', async () => {
        arrange(4000 - 49, 4400)

        await service.executePostPurchase('cs_short_3', purchaseMetadata)

        expect(mockPeerlyPhoneListCapture.persistSendCap).not.toHaveBeenCalled()
        vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockReset()
      })

      it('never caps a hold checkout, which bills the difference at capture', async () => {
        arrange(1000, 8400)
        vi.mocked(mockStripe.retrieveCheckoutSession).mockReset()
        vi.mocked(mockStripe.retrieveCheckoutSession).mockResolvedValue({
          metadata: { winSmsHoldBilling: 'true' },
          amount_subtotal: 8400,
        } as never)

        await service.executePostPurchase('cs_short_4', purchaseMetadata)

        expect(mockPeerlyPhoneListCapture.persistSendCap).not.toHaveBeenCalled()
        vi.mocked(mockPeerlyPhoneListCapture.findFirst).mockReset()
      })
    })

    it('reserves nothing for a campaign holding the free-texts offer', async () => {
      withCredit(CREDIT_CENTS)
      vi.mocked(
        mockCampaignsService.checkFreeTextsEligibility,
      ).mockResolvedValue(true)
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')

      await service.executePostPurchase('free_confirmed_2', purchaseMetadata)

      expect(mockCredits.reserve).not.toHaveBeenCalled()
    })

    it('reserves nothing with the flag off', async () => {
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('finalized')

      await service.executePostPurchase('free_confirmed_3', purchaseMetadata)

      expect(mockCredits.reserve).not.toHaveBeenCalled()
    })

    it('returns the reserve when the send is refused as a duplicate', async () => {
      withCredit(CREDIT_CENTS)
      vi.mocked(mockCredits.reserve).mockResolvedValueOnce(8400)
      vi.mocked(
        mockOutreachService.finalizeOutreachPurchase,
      ).mockResolvedValueOnce('duplicate_refused')
      mockServerLeadsLoaded(2400)

      await service.executePostPurchase('free_confirmed_4', purchaseMetadata)

      expect(mockCredits.release).toHaveBeenCalledWith(77)
    })
  })
})
