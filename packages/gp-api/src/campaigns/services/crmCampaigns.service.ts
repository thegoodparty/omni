import { forwardRef, Inject, Injectable } from '@nestjs/common'
import usStates from 'states-us'
import { HubSpot } from '../../crm/crm.types'
import {
  ApiException,
  SimplePublicObject,
  SimplePublicObjectBatchInput,
} from '@hubspot/api-client/lib/codegen/crm/companies'
import { HubspotService } from '../../crm/hubspot.service'
import { AssociationLabelsService } from '../../crm/associationLabels.service'
import { CampaignsService } from './campaigns.service'
import { Campaign, Prisma, User } from '../../generated/prisma'
import { getUserFullName, isTestUser } from '../../users/util/users.util'
import { formatDateForCRM } from '../../crm/util/cms.util'
import { CrmUsersService } from '../../users/services/crmUsers.service'
import { UsersService } from '../../users/services/users.service'
import {
  AssociationSpec,
  AssociationSpecAssociationCategoryEnum,
} from '@hubspot/api-client/lib/codegen/crm/associations/v4/models/AssociationSpec'
import { AssociationTypes } from '@hubspot/api-client'
import { OrganizationsService } from '../../organizations/services/organizations.service'
import { VoterFileDownloadAccessService } from '../../shared/services/voterFileDownloadAccess.service'
import {
  CRMCompanyProperties,
  CRMCompanyPropertiesSchema,
} from 'src/crm/schemas/CRMCompanyProperties.schema'
import { filterPropertiesForUpdate } from '../util/crmCompanyProperties.util'
import { WrapperType } from 'src/shared/types/utility.types'
import {
  CampaignCreatedBy,
  OnboardingStep,
  planEndsAt,
} from '@goodparty_org/contracts'
import { PinoLogger } from 'nestjs-pino'
import { chunk, uniq } from 'es-toolkit'
import { JobsService } from '@/jobs/jobs.service'

const HUBSPOT_COMPANY_PROPERTIES = Object.values(HubSpot.IncomingProperty)

// HubSpot's batch read cap per request.
const COMPANY_BATCH_READ_SIZE = 100
const OWNER_PAGE_SIZE = 500
const HUBSPOT_ID = /^\d+$/

const formatOwnerName = ({
  firstName,
  lastName,
}: {
  firstName?: string
  lastName?: string
}) => `${firstName ? `${firstName} ` : ''}${lastName ? lastName : ''}`

@Injectable()
export class CrmCampaignsService {
  constructor(
    @Inject(forwardRef(() => CampaignsService))
    private readonly campaigns: WrapperType<CampaignsService>,
    @Inject(forwardRef(() => UsersService))
    private readonly users: WrapperType<UsersService>,
    private readonly hubspot: HubspotService,
    private readonly associationLabels: AssociationLabelsService,
    @Inject(forwardRef(() => CrmUsersService))
    private readonly crmUsers: WrapperType<CrmUsersService>,
    private readonly organizations: OrganizationsService,
    private readonly voterFile: VoterFileDownloadAccessService,
    private readonly jobs: JobsService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(this.constructor.name)
  }

  async getCrmCompanyById(hubspotId: string) {
    try {
      return await this.hubspot.client.crm.companies.basicApi.getById(
        hubspotId,
        HUBSPOT_COMPANY_PROPERTIES,
      )
    } catch (error) {
      this.logger.error({ error }, 'hubspot error - get-company-by-id')
      return undefined
    }
  }

  private async getCompanyOwner(companyOwnerId: number) {
    try {
      return await this.hubspot.client.crm.owners.ownersApi.getById(
        companyOwnerId,
      )
    } catch (error) {
      this.logger.error({ error }, 'hubspot error - get-company-owner')
      return undefined
    }
  }

  async getCrmCompanyOwner(crmCompanyId: string) {
    const crmCompany = await this.getCrmCompanyById(crmCompanyId)
    if (!crmCompany?.properties) {
      this.logger.error('no properties found for crm company')
      return
    }
    const ownerId = crmCompany.properties.hubspot_owner_id
    if (!ownerId || !HUBSPOT_ID.test(ownerId)) {
      return undefined
    }
    try {
      return await this.getCompanyOwner(parseInt(ownerId))
    } catch (e) {
      this.logger.error({ e }, 'error getting crm company owner')
      return undefined
    }
  }

  async getCrmCompanyOwnerName(crmCompanyId: string) {
    const crmCompanyOwner = await this.getCrmCompanyOwner(crmCompanyId)

    return formatOwnerName(crmCompanyOwner || {})
  }

  // Batched for HubSpot's 190 requests / 10s limit: a page of companies
  // costs one call per 100 plus the owner directory, not two per company.
  // A key PRESENT means that id's read succeeded: the owner's name, or null
  // when the company has no owner, the owner is not in the directory, or
  // the company is gone. A key ABSENT means its read failed and the caller
  // must not treat it as ownerless. Rejects only when the whole read fails.
  async getCrmCompanyOwnerNames(
    hubspotIds: string[],
  ): Promise<Map<string, string | null>> {
    const ids = uniq(hubspotIds)
    const names = new Map<string, string | null>()
    if (!this.hubspot.isConfigured) {
      for (const id of ids) names.set(id, null)
      return names
    }
    // A malformed id would 400 the whole batch of 100 it rides in.
    for (const id of ids) {
      if (!HUBSPOT_ID.test(id)) names.set(id, null)
    }
    const readable = ids.filter((id) => HUBSPOT_ID.test(id))
    if (readable.length === 0) return names

    const [ownerNames, ...ownerIdChunks] = await Promise.all([
      this.getOwnerDirectory(),
      ...chunk(readable, COMPANY_BATCH_READ_SIZE).map((idChunk) =>
        this.getCompanyOwnerIds(idChunk),
      ),
    ])
    for (const ownerIds of ownerIdChunks) {
      for (const [companyId, ownerId] of ownerIds ?? []) {
        names.set(companyId, ownerId ? (ownerNames.get(ownerId) ?? null) : null)
      }
    }
    return names
  }

  // Null when the batch read failed, so its ids stay absent upstream.
  private async getCompanyOwnerIds(
    ids: string[],
  ): Promise<Map<string, string | null> | null> {
    let results: SimplePublicObject[]
    try {
      const response = await this.hubspot.client.crm.companies.batchApi.read({
        inputs: ids.map((id) => ({ id })),
        properties: ['hubspot_owner_id', 'hs_merged_object_ids'],
        propertiesWithHistory: [],
      })
      results = response.results
    } catch (err) {
      this.logger.warn(
        { err, companyCount: ids.length },
        'HubSpot company batch read failed',
      )
      return null
    }
    const requested = new Set(ids)
    const ownerIds = new Map<string, string | null>()
    for (const { id, properties } of results) {
      const ownerId = properties.hubspot_owner_id || null
      // A merged-away id answers with the surviving record under its own
      // id; the id we asked for is only in hs_merged_object_ids.
      const mergedIds = properties.hs_merged_object_ids?.split(';') ?? []
      for (const resolvedId of [id, ...mergedIds]) {
        if (requested.has(resolvedId)) ownerIds.set(resolvedId, ownerId)
      }
    }
    // Absent from a successful batch: not found or deleted, so ownerless.
    for (const id of ids) {
      if (!ownerIds.has(id)) ownerIds.set(id, null)
    }
    return ownerIds
  }

  private async getOwnerDirectory(): Promise<Map<string, string | null>> {
    const names = new Map<string, string | null>()
    let after: string | undefined
    do {
      const page = await this.hubspot.client.crm.owners.ownersApi.getPage(
        undefined,
        after,
        OWNER_PAGE_SIZE,
      )
      for (const owner of page.results) {
        names.set(owner.id, formatOwnerName(owner).trim() || null)
      }
      after = page.paging?.next?.after
    } while (after)
    return names
  }

  private async createCompany(companyObj: CRMCompanyProperties) {
    let crmCompany: SimplePublicObject | null = null
    try {
      crmCompany = await this.hubspot.client.crm.companies.basicApi.create({
        properties: companyObj,
      })
    } catch (error) {
      // Not rethrown on purpose: a create whose response was lost may already
      // have made the company, and a retry would make a second one. The next
      // sync for this campaign tries again.
      this.logger.error({ error }, 'error creating company')
      return
    }

    if (!crmCompany) {
      this.logger.error(
        { candidateName: companyObj.candidate_name },
        'error creating company: no response from hubspot',
      )
      return
    }

    this.logger.debug(crmCompany, 'CRM Company created:')

    return crmCompany
  }

  private async updateCrmCompany(
    hubspotId: string,
    crmCompanyProperties: CRMCompanyProperties,
  ) {
    let crmCompany: SimplePublicObject

    try {
      crmCompany = await this.hubspot.client.crm.companies.basicApi.update(
        hubspotId,
        {
          properties: crmCompanyProperties,
        },
      )
    } catch (e) {
      if (e instanceof ApiException && e.code === 404) {
        this.logger.warn(
          { hubspotId },
          'hubspot company not found, clearing the stale hubspotId',
        )

        const campaign = await this.campaigns.findByHubspotId(hubspotId)

        campaign &&
          (await this.campaigns.updateJsonFields(campaign.id, {
            data: {
              hubspotId: null,
            },
          }))
      } else {
        this.logger.error({ e, hubspotId }, 'error updating crm')
        // Rethrow so the crmCampaignSync job spends an attempt on it and, when
        // the attempts run out, dead-letters and pages. Logged and forgotten
        // was how a stalled write went unnoticed (ENG-11842). A PATCH that
        // sends every property is safe to repeat.
        throw e
      }
      return
    }
    return crmCompany
  }

  private async calculateCRMCompanyProperties(campaign: Campaign) {
    const {
      data: campaignData,
      details: campaignDetails,
      isActive,
      isPro,
      id: campaignId,
    } = campaign || {}
    // These lookups are independent, so fetch them concurrently. The org
    // district/ballot-level and position-name context share the same org row
    // and election-api position, so a single combined resolver deduplicates
    // what were previously two round-trips each re-fetching the same data.
    const [userResult, liveMetrics, orgContext, tcrCompliance] =
      await Promise.all([
        this.users.findByCampaign(campaign),
        this.campaigns.fetchLiveRaceTargetMetrics(campaign),
        campaign.organizationSlug
          ? this.organizations.getCrmCompanyOrgContextByOrgSlug(
              campaign.organizationSlug,
            )
          : Promise.resolve({
              district: null,
              ballotLevel: null,
              positionName: null,
              ballotReadyPositionId: null,
            }),
        this.campaigns.client.tcrCompliance.findUnique({
          where: { campaignId },
          select: {
            email: true,
            phone: true,
            filingUrl: true,
            pinDeliveryMethod: true,
            pinDeliveryDestination: true,
            pinSentDetectedAt: true,
            peerlyIdentityId: true,
          },
        }),
      ])

    const user: User =
      // HubSpot SDK types are loosely typed — properties bag is Record<string, string>
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      userResult || ({} as User)

    const winNumber = liveMetrics?.winNumber
    const voterContactGoal = liveMetrics?.voterContactGoal

    const {
      lastStepDate,
      currentStep,
      reportedVoterGoals,
      createdBy,
      adminUserEmail,
    } = campaignData || {}

    let adminEmail = adminUserEmail
    if (adminEmail === '') {
      adminEmail = undefined
    }

    const {
      zip,
      party,
      ballotLevel,
      state,
      pledged,
      district: candidateDistrict,
      city,
      runForOffice,
      electionDate,
      primaryElectionDate,
      filingPeriodsStart,
      filingPeriodsEnd,
      isProUpdatedAt,
    } = campaignDetails || {}

    const {
      district,
      ballotLevel: authoritativeBallotLevel,
      positionName,
      ballotReadyPositionId,
    } = orgContext
    const canDownloadVoterFile = this.voterFile.canDownload(
      campaign,
      district,
      authoritativeBallotLevel,
    )

    const lastPortalVisit = formatDateForCRM(user.metaData?.lastVisited)
    const sessionCount = user.metaData?.sessionCount
    const name = getUserFullName(user as User)
    const electionDateMs = formatDateForCRM(electionDate)

    const primaryElectionDateMs = formatDateForCRM(primaryElectionDate)
    const isProUpdatedAtMs = formatDateForCRM(isProUpdatedAt)
    const filingStartMs = formatDateForCRM(filingPeriodsStart)
    const filingEndMs = formatDateForCRM(filingPeriodsEnd)
    const lastStepDateMs = formatDateForCRM(lastStepDate)

    const longState = usStates.find(
      (usState) => usState.abbreviation === state?.toUpperCase(),
    )?.name

    // TODO: need to figure out what to do with this in HS
    const proSubscriptionStatus = campaign.isPro
      ? HubSpot.ProSubStatus.ACTIVE
      : HubSpot.ProSubStatus.INACTIVE

    const fieldsToSync: Record<
      HubSpot.OutgoingProperty,
      string | number | undefined
    > = {
      // voter contact numbers
      calls_made: reportedVoterGoals?.calls,
      direct_mail_sent: reportedVoterGoals?.directMail,
      event_impressions: reportedVoterGoals?.events,
      doors_knocked: reportedVoterGoals?.doorKnocking || undefined,
      online_impressions: reportedVoterGoals?.digitalAds || undefined,
      yard_signs_impressions: reportedVoterGoals?.yardSigns || undefined,
      // p2p_texts: reportedVoterGoals?.text, TODO: we need a new field in HS for sms text contact numbers!!!

      // candidate details
      candidate_district: candidateDistrict,
      candidate_email: user?.email,
      candidate_name: name,
      name: name,
      candidate_office: positionName ?? undefined,
      office_level: ballotLevel,
      candidate_party: party,
      candidate_state: longState,
      state: longState,
      city: city ?? undefined,
      zip: zip ?? undefined,
      created_by_admin:
        createdBy === CampaignCreatedBy.ADMIN
          ? HubSpot.CreatedByAdmin.YES
          : HubSpot.CreatedByAdmin.NO,
      admin_user: adminEmail,
      pledge_status: pledged
        ? HubSpot.PledgeStatus.YES
        : HubSpot.PledgeStatus.NO,
      pro_candidate: isPro ? HubSpot.ProCandidate.YES : HubSpot.ProCandidate.NO,
      pro_subscription_status: proSubscriptionStatus,
      pro_upgrade_date: isProUpdatedAtMs,
      win_plan: campaign.planEndedAt ? 'free' : campaign.plan,
      win_plan_pricing_model:
        campaign.planEndedAt || campaign.plan === 'free'
          ? ''
          : (campaign.planPricingModel ?? ''),
      win_plan_ends_at:
        campaign.planEndedAt || campaign.plan === 'free'
          ? ''
          : (formatDateForCRM(planEndsAt(campaign)?.getTime()) ?? ''),
      running: runForOffice ? HubSpot.Running.YES : HubSpot.Running.NO,

      // 10DLC compliance filing details
      n10_dlc_filing_email: tcrCompliance?.email,
      n10_dlc_filing_phone: tcrCompliance?.phone,
      n10_dlc_filing_url: tcrCompliance?.filingUrl,
      n10_dlc_pin_delivery_method:
        tcrCompliance?.pinDeliveryMethod ?? undefined,
      n10_dlc_pin_sent_at: formatDateForCRM(
        tcrCompliance?.pinSentDetectedAt?.toISOString(),
      ),
      n10_dlc_pin_delivery_destination:
        tcrCompliance?.pinDeliveryDestination ?? undefined,
      // String on purpose: the event-side property is number-typed, which
      // HubSpot renders with thousands separators and breaks id lookups.
      peerly_identity_id: tcrCompliance?.peerlyIdentityId ?? undefined,

      // election details
      br_position_id: ballotReadyPositionId ?? undefined,
      br_race_id: campaignDetails?.raceId ?? undefined,
      election_date: electionDateMs,
      filing_deadline: filingEndMs, // TODO: is this different than filing_end?
      filing_start: filingStartMs,
      filing_end: filingEndMs,
      primary_date: primaryElectionDateMs,

      // usage details
      last_portal_visit: lastPortalVisit,
      last_step: isActive ? OnboardingStep.complete : String(currentStep ?? ''),
      last_step_date: lastStepDateMs,
      product_sessions: sessionCount,
      voter_files_created: campaignData?.customVoterFiles?.length,
      voter_data_adoption: canDownloadVoterFile
        ? HubSpot.VoterDataAdoption.UNLOCKED
        : HubSpot.VoterDataAdoption.LOCKED,

      // live race-target metrics
      votegoal: voterContactGoal ? Number(voterContactGoal) : undefined,
      win_number: winNumber ? Number(winNumber) : undefined,
    }

    const validated = CRMCompanyPropertiesSchema.transform((obj) =>
      Object.fromEntries(
        // remove undefined values, just to be safe
        Object.entries(obj).filter(([, v]) => v !== undefined),
      ),
    ).safeParse(fieldsToSync)

    if (!validated.success) {
      // Handle validation errors
      const msg = `CRM Push cancelled - validation failed for campaign slug: ${campaign.slug}.`
      this.logger.error(
        {
          errors: validated.error.issues,
          fields: fieldsToSync,
        },
        msg,
      )
      return null
    }

    return validated.data
  }

  private async associateCompanyWithContact(
    crmContactId?: string,
    crmCompanyId?: string,
  ) {
    if (!crmContactId) {
      // this should not happen since the contact id should have been created
      this.logger.error('no CRM contact id given')
      return
    }
    if (!crmCompanyId) {
      this.logger.error('no CRM company id given')
      return
    }

    // Primary flag and label are orthogonal (ENG-11031) — keep the primary
    // type regardless of whether the Candidate label resolves; existing
    // automations key on primary, and a missing label must not regress it.
    const types: AssociationSpec[] = [
      {
        associationCategory:
          AssociationSpecAssociationCategoryEnum.HubspotDefined,
        associationTypeId: AssociationTypes.primaryCompanyToContact,
      },
    ]

    const candidateLabelId = await this.associationLabels.resolveLabelId(
      HubSpot.AssociationLabelName.CANDIDATE,
    )
    if (candidateLabelId !== undefined) {
      types.push({
        associationCategory: AssociationSpecAssociationCategoryEnum.UserDefined,
        associationTypeId: candidateLabelId,
      })
    }

    try {
      await this.hubspot.client.crm.associations.v4.batchApi.create(
        '0-2',
        '0-1',
        {
          inputs: [
            {
              _from: { id: crmCompanyId },
              to: { id: crmContactId },
              types,
            },
          ],
        },
      )
    } catch (error) {
      this.logger.error({
        message: `failure to associate company to contact w/ ids, respectively: ${crmCompanyId} and ${crmContactId}`,
        error,
      })
    }
  }

  // Queues the sync for a caller that must not wait on HubSpot. The save path
  // used to await trackCampaign, so one stalled outbound call held the
  // candidate's response past the gateway's 120s idle timeout and the browser
  // got no status (ENG-11842). The crmCampaignSync job runs the same
  // trackCampaign behind the queue's retries.
  //
  // One group per campaign, so that campaign's syncs run one at a time in
  // order. trackCampaign creates the company when the campaign has no
  // hubspotId yet and writes the id back at the end, so two syncs running
  // side by side would both read an empty id and both create a company.
  async scheduleCampaignTrack(campaignId: number) {
    await this.jobs.send(
      'crmCampaignSync',
      { campaignId },
      { group: `crm-campaign:${campaignId}` },
    )
  }

  async trackCampaign(campaignId: number) {
    if (!this.hubspot.isConfigured) {
      this.logger.debug(
        `HubSpot not configured — skipping trackCampaign for ${campaignId}`,
      )
      return
    }

    const campaign = await this.campaigns.findUniqueOrThrow({
      where: { id: campaignId },
    })

    const { data: campaignData, userId } = campaign
    const { hubspotId: existingHubspotId } = campaignData

    const user = await this.users.findByCampaign(campaign)
    if (!user) {
      this.logger.error(`No user found for campaign ${campaignId}`)
      return
    }
    if (isTestUser({ email: user.email })) {
      this.logger.debug(
        { campaignId, email: user.email },
        'skipping HubSpot company sync for a test campaign',
      )
      return
    }

    const org = await this.organizations.findUnique({
      where: { slug: campaign.organizationSlug },
      select: { testModeCreatedAt: true },
    })
    if (org?.testModeCreatedAt) {
      this.logger.debug(
        { campaignId },
        'skipping HubSpot company sync for a test-mode organization',
      )
      return
    }

    const crmCompanyProperties =
      await this.calculateCRMCompanyProperties(campaign)

    if (!crmCompanyProperties) {
      return
    }

    this.logger.debug(crmCompanyProperties, 'CRM Company Properties:')

    let crmCompany: SimplePublicObject | undefined
    if (existingHubspotId) {
      crmCompany = await this.updateCrmCompany(
        existingHubspotId,
        crmCompanyProperties,
      )

      return existingHubspotId
    } else {
      crmCompany = await this.createCompany(crmCompanyProperties)
    }

    if (!crmCompany) {
      return //no throw or error here to keep execution from stopping
    }

    const { metaData } = user
    let { hubspotId: crmContactId } = metaData || {}

    if (!crmContactId) {
      this.logger.debug(`No hubspot id found for user ${userId}`)
      try {
        const crmContact = await this.crmUsers.trackUserUpdate(campaign.userId)
        crmContactId = crmContact?.id
      } catch (error) {
        this.logger.error(
          { error },
          `Error tracking user for campaign ${campaignId} in hubspot`,
        )
        return
      }
    }

    const crmCompanyId = crmCompany.id

    // make sure we refresh campaign object so we have hubspotId.
    // first reload campaign data to avoid race conditions
    const { data: updatedCampaignData } =
      await this.campaigns.findUniqueOrThrow({
        where: { id: campaignId },
        select: {
          data: true,
        },
      })

    await this.campaigns.update({
      where: { id: campaignId },
      data: {
        data: {
          ...updatedCampaignData,
          hubspotId: crmCompanyId,
          name: crmCompanyProperties.candidate_name,
        },
      },
    })

    // associate the Contact with the Company in Hubspot
    try {
      await this.associateCompanyWithContact(crmContactId, crmCompanyId)
    } catch (e) {
      this.logger.error(
        { e },
        `Error associating user ${userId}. hubspot id: ${crmContactId} to campaign ${campaign.id} in hubspot`,
      )
    }

    return crmCompanyId
  }

  /** Pushes campaign data to Hubspot record
   *
   * @param campaignId - The unique identifier of the campaign to refresh. If provided, only that campaign is processed;
   *                     otherwise, all campaigns with a Hubspot ID are refreshed.
   */
  async refreshCompanies(campaignId?: number) {
    let updated = 0
    const failures: number[] = []

    const runRefresh = async (campaignId: number) => {
      try {
        await this.trackCampaign(campaignId)
        updated++
      } catch (error) {
        failures.push(campaignId)
        this.logger.error({ error, campaignId }, 'error updating campaign')
      }
    }

    if (campaignId) {
      await runRefresh(campaignId)
    } else {
      const campaigns = await this.campaigns.findMany({
        select: {
          id: true,
        },
        where: {
          data: {
            path: ['hubspotId'],
            not: Prisma.AnyNull,
          },
        },
      })

      for (const campaign of campaigns) {
        await runRefresh(campaign.id)
      }
    }

    return {
      message: 'ok',
      updated,
      failures,
    }
  }

  /**
   * Updates Hubspot company records for all campaigns with a Hubspot ID.
   *
   * @param fields - An array of property names to refresh. Pass ['all'] to refresh all properties.
   * @param batchSize - Number of campaigns to process per batch (default: 100)
   */
  async massRefreshCompanies(
    fields: Array<keyof CRMCompanyProperties | 'all'>,
    batchSize: number = 100,
  ) {
    const HUBSPOT_BATCH_LIMIT = 100
    const actualBatchSize = Math.min(batchSize, HUBSPOT_BATCH_LIMIT)

    let totalUpdated = 0
    let offset = 0
    let hasMore = true

    while (hasMore) {
      const campaigns = await this.fetchCampaignBatch(actualBatchSize, offset)

      if (campaigns.length === 0) {
        hasMore = false
        break
      }

      this.logBatchProgress(offset, actualBatchSize, campaigns.length)

      const companyUpdateObjects = await this.processCampaignBatch(
        campaigns,
        fields,
      )

      const updatedCount =
        await this.updateHubSpotCompaniesBatch(companyUpdateObjects)
      totalUpdated += updatedCount

      hasMore = campaigns.length >= actualBatchSize
      offset += actualBatchSize

      await this.performBatchCleanup()
    }

    return {
      message: `OK: ${totalUpdated} companies updated in total`,
      totalUpdated,
    }
  }

  private async fetchCampaignBatch(batchSize: number, offset: number) {
    return this.campaigns.findMany({
      where: {
        data: {
          path: ['hubspotId'],
          not: Prisma.AnyNull,
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
      take: batchSize,
      skip: offset,
    })
  }

  private logBatchProgress(offset: number, batchSize: number, count: number) {
    const batchNumber = Math.floor(offset / batchSize) + 1
    this.logger.info(`Processing batch ${batchNumber}: ${count} campaigns`)
  }

  private async processCampaignBatch(
    campaigns: Campaign[],
    fields: Array<keyof CRMCompanyProperties | 'all'>,
  ): Promise<SimplePublicObjectBatchInput[]> {
    const companyUpdateMap = new Map<string, SimplePublicObjectBatchInput>()

    for (const campaign of campaigns) {
      try {
        const updateObject = await this.processSingleCampaignForBatchUpdate(
          campaign,
          fields,
        )
        if (updateObject) {
          companyUpdateMap.set(updateObject.id, updateObject)
        }
      } catch (error) {
        this.logger.error(
          { error },
          `Error processing campaign ${campaign.id}:`,
        )
      }
    }

    return Array.from(companyUpdateMap.values())
  }

  private async processSingleCampaignForBatchUpdate(
    campaign: Campaign,
    fields: Array<keyof CRMCompanyProperties | 'all'>,
  ): Promise<SimplePublicObjectBatchInput | null> {
    // HubSpot SDK types are loosely typed — properties bag is Record<string, string>
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const id = campaign.data.hubspotId as string
    const crmCompanyProperties =
      await this.calculateCRMCompanyProperties(campaign)

    if (!crmCompanyProperties) {
      return null
    }

    const properties = filterPropertiesForUpdate(crmCompanyProperties, fields)

    // HubSpot SDK types are loosely typed — properties bag is Record<string, string>
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    return { id, properties } as SimplePublicObjectBatchInput
  }

  private async updateHubSpotCompaniesBatch(
    companyUpdateObjects: SimplePublicObjectBatchInput[],
  ): Promise<number> {
    if (companyUpdateObjects.length === 0) {
      return 0
    }

    try {
      const updates = await this.hubspot.client.crm.companies.batchApi.update({
        inputs: companyUpdateObjects,
      })
      const updatedCount = updates?.results?.length || 0
      this.logger.info(`Batch completed: ${updatedCount} companies updated`)
      return updatedCount
    } catch (error) {
      this.logger.error(
        { error, companyCount: companyUpdateObjects.length },
        'Error updating batch in HubSpot:',
      )
      return 0
    }
  }

  private async performBatchCleanup() {
    if (global.gc) {
      global.gc()
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
