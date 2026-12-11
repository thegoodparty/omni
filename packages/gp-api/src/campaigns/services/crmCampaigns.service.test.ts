import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { HubspotService } from '@/crm/hubspot.service'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CrmCampaignsService } from './crmCampaigns.service'
import { CampaignsService } from './campaigns.service'

describe('CrmCampaignsService.trackCampaign', () => {
  const findUniqueOrThrow = vi.fn()
  const send = vi.fn()

  const buildService = (isConfigured: boolean) =>
    new CrmCampaignsService(
      { findUniqueOrThrow } as unknown as CampaignsService,
      {} as never,
      { isConfigured } as unknown as HubspotService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { send } as never,
      createMockLogger(),
    )

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('skips all HubSpot work when HubSpot is not configured', async () => {
    const result = await buildService(false).trackCampaign(123)

    expect(result).toBeUndefined()
    expect(findUniqueOrThrow).not.toHaveBeenCalled()
  })

  it('proceeds to load the campaign when HubSpot is configured', async () => {
    findUniqueOrThrow.mockRejectedValueOnce(new Error('stop here'))

    await expect(buildService(true).trackCampaign(123)).rejects.toThrow(
      'stop here',
    )
    expect(findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 123 } })
  })

  // The save path calls this instead of trackCampaign: the HubSpot work has to
  // run behind the queue, never inside the request that saved the campaign
  // (ENG-11842). The per-campaign group is what keeps a create from racing the
  // save that follows it.
  it('queues the sync instead of doing it, one group per campaign', async () => {
    await buildService(true).scheduleCampaignTrack(123)

    expect(send).toHaveBeenCalledWith(
      'crmCampaignSync',
      { campaignId: 123 },
      { group: 'crm-campaign:123' },
    )
    expect(findUniqueOrThrow).not.toHaveBeenCalled()
  })
})

describe('CrmCampaignsService 10DLC filing properties', () => {
  const campaign = {
    id: 5,
    userId: 1,
    isActive: true,
    isPro: true,
    organizationSlug: null,
    data: { hubspotId: 'hs-1' },
    details: {},
  }
  const user = {
    id: 1,
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane@example.com',
    metaData: {},
  }

  const findUniqueOrThrow = vi.fn().mockResolvedValue(campaign)
  const tcrFindUnique = vi.fn()
  const companyUpdate = vi.fn().mockResolvedValue({ id: 'hs-1' })

  const buildService = () =>
    new CrmCampaignsService(
      {
        findUniqueOrThrow,
        fetchLiveRaceTargetMetrics: vi.fn().mockResolvedValue(null),
        client: { tcrCompliance: { findUnique: tcrFindUnique } },
      } as unknown as CampaignsService,
      { findByCampaign: vi.fn().mockResolvedValue(user) } as never,
      {
        isConfigured: true,
        client: { crm: { companies: { basicApi: { update: companyUpdate } } } },
      } as unknown as HubspotService,
      {} as never,
      {} as never,
      {
        findUnique: vi.fn().mockResolvedValue({ testModeCreatedAt: null }),
      } as never,
      { canDownload: vi.fn().mockReturnValue(false) } as never,
      {} as never,
      createMockLogger(),
    )

  beforeEach(() => {
    vi.clearAllMocks()
    findUniqueOrThrow.mockResolvedValue(campaign)
    companyUpdate.mockResolvedValue({ id: 'hs-1' })
  })

  it('syncs TCR filing and PIN delivery fields to the HubSpot company', async () => {
    tcrFindUnique.mockResolvedValue({
      email: 'filing@example.com',
      phone: '5555551234',
      filingUrl: 'https://sos.example.gov/filing/jane',
      pinDeliveryMethod: 'email',
      pinDeliveryDestination: 'treasurer@example.com',
      pinSentDetectedAt: new Date('2026-07-21T04:08:04Z'),
      peerlyIdentityId: '11540255',
    })

    await buildService().trackCampaign(5)

    expect(tcrFindUnique).toHaveBeenCalledWith({
      where: { campaignId: 5 },
      select: {
        email: true,
        phone: true,
        filingUrl: true,
        pinDeliveryMethod: true,
        pinDeliveryDestination: true,
        pinSentDetectedAt: true,
        peerlyIdentityId: true,
      },
    })
    expect(companyUpdate).toHaveBeenCalledWith('hs-1', {
      properties: expect.objectContaining({
        n10_dlc_filing_email: 'filing@example.com',
        n10_dlc_filing_phone: '5555551234',
        n10_dlc_filing_url: 'https://sos.example.gov/filing/jane',
        n10_dlc_pin_delivery_method: 'email',
        n10_dlc_pin_delivery_destination: 'treasurer@example.com',
        n10_dlc_pin_sent_at: String(Date.UTC(2026, 6, 21)),
        peerly_identity_id: '11540255',
      }),
    })
  })

  it('omits PIN delivery fields when the PIN has not been detected yet', async () => {
    tcrFindUnique.mockResolvedValue({
      email: 'filing@example.com',
      phone: '5555551234',
      filingUrl: 'https://sos.example.gov/filing/jane',
      pinDeliveryMethod: null,
      pinDeliveryDestination: null,
      pinSentDetectedAt: null,
      peerlyIdentityId: null,
    })

    await buildService().trackCampaign(5)

    expect(companyUpdate).toHaveBeenCalledTimes(1)
    const properties = companyUpdate.mock.calls.at(0)?.[1].properties
    expect(properties).not.toHaveProperty('n10_dlc_pin_delivery_method')
    expect(properties).not.toHaveProperty('n10_dlc_pin_sent_at')
    expect(properties).not.toHaveProperty('n10_dlc_pin_delivery_destination')
    expect(properties).not.toHaveProperty('peerly_identity_id')
  })

  it('omits the filing properties when no TCR record exists', async () => {
    tcrFindUnique.mockResolvedValue(null)

    await buildService().trackCampaign(5)

    expect(companyUpdate).toHaveBeenCalledTimes(1)
    const properties = companyUpdate.mock.calls.at(0)?.[1].properties
    expect(properties).not.toHaveProperty('n10_dlc_filing_email')
    expect(properties).not.toHaveProperty('n10_dlc_filing_phone')
    expect(properties).not.toHaveProperty('n10_dlc_filing_url')
  })
})

// associateCompanyWithContact is private; accessed the same way as other
// private-method tests in this codebase (e.g.
// campaignTcrCompliance.service.test.ts) rather than driving the full
// trackCampaign flow, which would require mocking calculateCRMCompanyProperties'
// entire dependency graph to reach a call this test doesn't otherwise touch.
describe('CrmCampaignsService association labels (ENG-11031)', () => {
  const associationsCreate = vi.fn()
  const resolveLabelId = vi.fn()
  const logger = createMockLogger()

  const buildService = () =>
    new CrmCampaignsService(
      {} as never,
      {} as never,
      {
        isConfigured: true,
        client: {
          crm: {
            associations: {
              v4: { batchApi: { create: associationsCreate } },
            },
          },
        },
      } as unknown as HubspotService,
      { resolveLabelId } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      logger,
    )

  const associate = (service: CrmCampaignsService) =>
    (
      service as unknown as {
        associateCompanyWithContact: (
          crmContactId?: string,
          crmCompanyId?: string,
        ) => Promise<void>
      }
    ).associateCompanyWithContact('contact-1', 'company-1')

  beforeEach(() => {
    vi.clearAllMocks()
    associationsCreate.mockResolvedValue(undefined)
  })

  it('writes the primary type and the Candidate label together', async () => {
    resolveLabelId.mockResolvedValue(777)

    await associate(buildService())

    expect(resolveLabelId).toHaveBeenCalledWith('Candidate')
    expect(associationsCreate).toHaveBeenCalledWith('0-2', '0-1', {
      inputs: [
        {
          _from: { id: 'company-1' },
          to: { id: 'contact-1' },
          types: [
            { associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 2 },
            { associationCategory: 'USER_DEFINED', associationTypeId: 777 },
          ],
        },
      ],
    })
  })

  it('keeps writing the primary association when the Candidate label is missing', async () => {
    resolveLabelId.mockResolvedValue(undefined)

    await associate(buildService())

    expect(associationsCreate).toHaveBeenCalledWith('0-2', '0-1', {
      inputs: [
        {
          _from: { id: 'company-1' },
          to: { id: 'contact-1' },
          types: [
            { associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 2 },
          ],
        },
      ],
    })
  })

  // The v4 create is idempotent for an existing (from, to, type) triple —
  // HubSpot's SDK response processor treats 207 as a normal (non-throwing)
  // HttpInfo result, not an ApiException, so a duplicate/retry response
  // never reaches this try/catch as a rejection.
  it('treats a duplicate-association (207) response as success', async () => {
    resolveLabelId.mockResolvedValue(777)
    associationsCreate.mockResolvedValue({
      status: 'COMPLETE',
      results: [],
      errors: [{ status: 'error', category: 'DUPLICATE' }],
    })

    await associate(buildService())

    expect(logger.error).not.toHaveBeenCalled()
  })

  it('logs and does not throw when the association call rejects', async () => {
    resolveLabelId.mockResolvedValue(777)
    associationsCreate.mockRejectedValue(new Error('hubspot down'))

    await expect(associate(buildService())).resolves.toBeUndefined()

    expect(logger.error).toHaveBeenCalled()
  })
})

describe('CrmCampaignsService.trackCampaign test-user guard', () => {
  const findUniqueOrThrow = vi.fn()
  const findByCampaign = vi.fn()
  const companyCreate = vi.fn()
  const companyUpdate = vi.fn()
  const organizationFindUnique = vi.fn()

  const buildService = () =>
    new CrmCampaignsService(
      { findUniqueOrThrow } as unknown as CampaignsService,
      { findByCampaign } as never,
      {
        isConfigured: true,
        client: {
          crm: {
            companies: {
              basicApi: { create: companyCreate, update: companyUpdate },
            },
          },
        },
      } as unknown as HubspotService,
      {} as never,
      {} as never,
      { findUnique: organizationFindUnique } as never,
      {} as never,
      {} as never,
      createMockLogger(),
    )

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('skips company sync entirely for a test-mode organization', async () => {
    findUniqueOrThrow.mockResolvedValue({
      id: 9,
      userId: 3,
      organizationSlug: 'campaign-9',
      data: {},
      details: {},
    })
    findByCampaign.mockResolvedValue({ id: 3, email: 'staff@goodparty.org' })
    organizationFindUnique.mockResolvedValue({
      testModeCreatedAt: new Date('2026-10-01T00:00:00Z'),
    })

    const result = await buildService().trackCampaign(9)

    expect(result).toBeUndefined()
    expect(organizationFindUnique).toHaveBeenCalledWith({
      where: { slug: 'campaign-9' },
      select: { testModeCreatedAt: true },
    })
    expect(companyCreate).not.toHaveBeenCalled()
    expect(companyUpdate).not.toHaveBeenCalled()
  })

  it('skips company sync entirely for a test-user campaign', async () => {
    findUniqueOrThrow.mockResolvedValue({
      id: 9,
      userId: 3,
      data: {},
      details: {},
    })
    findByCampaign.mockResolvedValue({
      id: 3,
      email: 'test-1790009-abcde@test.goodparty.org',
    })

    const result = await buildService().trackCampaign(9)

    expect(result).toBeUndefined()
    expect(companyCreate).not.toHaveBeenCalled()
    expect(companyUpdate).not.toHaveBeenCalled()
  })
})

// updateCrmCompany is private; accessed the same way as associateCompanyWithContact
// above rather than driving the whole trackCampaign flow to reach one catch block.
describe('CrmCampaignsService.updateCrmCompany', () => {
  const companyUpdate = vi.fn()
  const logger = createMockLogger()

  const buildService = () =>
    new CrmCampaignsService(
      {} as never,
      {} as never,
      {
        isConfigured: true,
        client: { crm: { companies: { basicApi: { update: companyUpdate } } } },
      } as unknown as HubspotService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      logger,
    )

  const updateCompany = (service: CrmCampaignsService) =>
    (
      service as unknown as {
        updateCrmCompany: (
          hubspotId: string,
          properties: unknown,
        ) => Promise<unknown>
      }
    ).updateCrmCompany('hs-1', {})

  beforeEach(() => {
    vi.clearAllMocks()
  })

  // A failed company write used to be logged and forgotten, so the queue's
  // attempts never ran. It has to reach the job, which dead-letters and pages
  // once the attempts are spent (ENG-11842).
  it('rethrows a failed update so the queued sync spends an attempt', async () => {
    companyUpdate.mockRejectedValue(new Error('hubspot down'))

    await expect(updateCompany(buildService())).rejects.toThrow('hubspot down')
    expect(logger.error).toHaveBeenCalled()
  })
})

describe('CrmCampaignsService.getCrmCompanyOwnerName', () => {
  const companyGetById = vi.fn()
  const ownerGetById = vi.fn()
  const logger = createMockLogger()

  const buildService = () =>
    new CrmCampaignsService(
      {} as unknown as CampaignsService,
      {} as never,
      {
        isConfigured: true,
        client: {
          crm: {
            companies: { basicApi: { getById: companyGetById } },
            owners: { ownersApi: { getById: ownerGetById } },
          },
        },
      } as unknown as HubspotService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      logger,
    )

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('looks the owner up when the company has a numeric owner id', async () => {
    companyGetById.mockResolvedValue({
      properties: { hubspot_owner_id: '12345' },
    })
    ownerGetById.mockResolvedValue({ firstName: 'Ada', lastName: 'Lovelace' })

    const name = await buildService().getCrmCompanyOwnerName('99')

    expect(ownerGetById).toHaveBeenCalledWith(12345)
    expect(name).toBe('Ada Lovelace')
  })

  it.each([
    ['missing', {}],
    ['null', { hubspot_owner_id: null }],
    ['empty', { hubspot_owner_id: '' }],
    ['not numeric', { hubspot_owner_id: 'abc' }],
  ])(
    'skips the owner lookup when the owner id is %s',
    async (_label, properties) => {
      companyGetById.mockResolvedValue({ properties })

      await buildService().getCrmCompanyOwnerName('99')

      expect(ownerGetById).not.toHaveBeenCalled()
      expect(logger.error).not.toHaveBeenCalled()
    },
  )
})
