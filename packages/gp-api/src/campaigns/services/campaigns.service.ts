import {
  LockedCampaignState,
  holdsOneTimePlan,
} from '@/campaigns/plans/planState.util'
import {
  CampaignLaunchStatus,
  CampaignStatus,
  type Eligibility,
  OnboardingStep,
  type ListCampaignsPagination,
  type RaceMilestones,
} from '@goodparty_org/contracts'
import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import {
  Campaign,
  CampaignPlanLevel,
  Prisma,
  User,
} from '../../generated/prisma'
import { formatISO } from 'date-fns'
import { deepmerge as deepMerge } from 'deepmerge-ts'
import { AnalyticsService } from 'src/analytics/analytics.service'
import { BallotReadyService } from 'src/elections/services/ballotReady.service'
import { ElectionsService } from 'src/elections/services/elections.service'
import {
  CampaignStrategyContextResponse,
  FilingFeeByBrHashResult,
  RaceTargetMetrics,
} from 'src/elections/types/elections.types'
import { OrganizationsService } from 'src/organizations/services/organizations.service'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import {
  DEFAULT_PAGINATION_LIMIT,
  DEFAULT_PAGINATION_OFFSET,
  DEFAULT_SORT_BY,
  DEFAULT_SORT_ORDER,
} from 'src/shared/constants/paginationOptions.consts'
import { PaginatedResults, WrapperType } from 'src/shared/types/utility.types'
import { toDateOnlyString } from 'src/shared/util/date.util'
import { identifyPlan } from 'src/shared/util/identifyPlan.util'
import { buildSlug } from 'src/shared/util/slug.util'
import { WIN_PER_CAMPAIGN_PRICING_FLAG } from 'src/shared/util/winPerCampaignPricingFlag.util'
import { getUserFullName } from 'src/users/util/users.util'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { BallotStatusSchema } from '../schemas/ballotStatus.schema'
import { UpdateCampaignFieldsInput } from '../campaigns.types'
import { CreateFollowOnCampaignBody } from '../schemas/updateCampaign.schema'
import { FOLLOW_ON_CAMPAIGN_ADVISORY_LOCK_KEY } from '../campaigns.consts'
import {
  isActiveCampaign,
  isUpcomingElectionDate,
} from '../util/eligibility.util'
import { toCampaignGroupTraits } from '../util/campaignGroupTraits.util'
import { CrmCampaignsService } from './crmCampaigns.service'
import { CampaignTasksService } from '../tasks/services/campaignTasks.service'
import { CampaignTrackerTasksService } from '../campaignTracker/services/campaignTrackerTasks.service'

enum CandidateVerification {
  yes = 'YES',
  no = 'NO',
}

type SetIsProData = Omit<
  Prisma.CampaignUpdateInput,
  'isPro' | 'hasFreeTextsOffer'
>

/** The campaign's race changed under `updateJsonFields`' `expectedRaceId`. */
export class CampaignRaceChangedError extends Error {
  constructor(readonly campaignId: number) {
    super(`Campaign ${campaignId} no longer holds the expected race`)
    this.name = 'CampaignRaceChangedError'
  }
}

@Injectable()
export class CampaignsService extends createPrismaBase(MODELS.Campaign) {
  constructor(
    @Inject(forwardRef(() => CrmCampaignsService))
    private readonly crm: WrapperType<CrmCampaignsService>,
    @Inject(forwardRef(() => AnalyticsService))
    private readonly analytics: WrapperType<AnalyticsService>,
    private readonly elections: ElectionsService,
    private readonly ballotReady: BallotReadyService,
    private readonly organizations: OrganizationsService,
    @Inject(forwardRef(() => CampaignTasksService))
    private readonly campaignTasks: WrapperType<CampaignTasksService>,
    private readonly trackerTasks: CampaignTrackerTasksService,
    private readonly moduleRef: ModuleRef,
  ) {
    super()
  }

  findByUserId<T extends Prisma.CampaignInclude>(
    userId: Prisma.CampaignWhereInput['userId'],
    include?: T,
  ) {
    // Prisma include query — TypeScript cannot narrow the included relations at compile time
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    return this.findFirst({
      where: { userId },
      include,
    }) as Promise<Prisma.CampaignGetPayload<{ include: T }>>
  }

  // The active-aware counterpart to findByUserId for background call sites that
  // have no X-Organization-Slug context (Stripe webhooks, CRM sync). electionDate
  // lives in the details JSON, so the active campaign is filtered in app code via
  // the shared isActiveCampaign predicate rather than a where clause.
  async findActiveByUserId<T extends Prisma.CampaignInclude>(
    userId: Prisma.CampaignWhereInput['userId'],
    include?: T,
  ): Promise<Prisma.CampaignGetPayload<{ include: T }> | null> {
    const campaigns = await this.findMany({ where: { userId }, include })
    const now = new Date()
    const active = campaigns.find((campaign) => isActiveCampaign(campaign, now))
    // Prisma include query — TypeScript cannot narrow the included relations at compile time
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    return (active ?? null) as Prisma.CampaignGetPayload<{ include: T }> | null
  }

  async listCampaigns({
    offset: skip = DEFAULT_PAGINATION_OFFSET,
    limit = DEFAULT_PAGINATION_LIMIT,
    sortBy = DEFAULT_SORT_BY,
    sortOrder = DEFAULT_SORT_ORDER,
    userId,
    slug,
  }: ListCampaignsPagination): Promise<
    PaginatedResults<
      Prisma.CampaignGetPayload<{
        include: {
          organization: {
            select: { customPositionName: true; positionId: true }
          }
        }
      }>
    >
  > {
    const where: Prisma.CampaignWhereInput = {
      ...(userId ? { userId } : {}),
      ...(slug
        ? { slug: { contains: slug, mode: Prisma.QueryMode.insensitive } }
        : {}),
    }

    return {
      data: await this.model.findMany({
        skip,
        take: limit,
        orderBy: { [sortBy]: sortOrder },
        where,
        include: {
          organization: {
            select: { customPositionName: true, positionId: true },
          },
        },
      }),
      meta: {
        total: await this.model.count({ where }),
        offset: skip,
        limit,
      },
    }
  }

  async create(args: Prisma.CampaignCreateArgs) {
    return await this.model.create(args)
  }

  // TODO: Find a way to make these JSON path lookups type-safe

  async findBySubscriptionId(subscriptionId: string) {
    return this.findFirst({
      where: {
        details: {
          path: ['subscriptionId'],
          equals: subscriptionId,
        },
      },
    })
  }
  async findSubscriptionCampaigns(subscriptionId: string) {
    return this.findMany({
      where: { details: { path: ['subscriptionId'], equals: subscriptionId } },
      take: 2,
    })
  }

  // TODO: Find a way to make these JSON path lookups type-safe

  async findByHubspotId(hubspotId: string) {
    return this.findFirst({
      where: {
        data: {
          path: ['hubspotId'],
          equals: hubspotId,
        },
      },
    })
  }
  async createForUser(
    user: User,
    initialData: {
      details: PrismaJson.CampaignDetails
      data?: PrismaJson.CampaignData
    },
    orgPosition?: {
      ballotReadyPositionId?: string
      customPositionName?: string
      // Already-resolved org fields, used by the follow-on "same-office" path
      // to inherit the held office's position without re-resolving BallotReady.
      positionId?: string
      overrideDistrictId?: string
    },
    campaignOverrides?: {
      isPro?: boolean
    },
    // When provided, the org+campaign insert runs inside the caller's
    // transaction (the follow-on path holds a per-user advisory lock around an
    // eligibility re-check). CRM tracking is then the caller's responsibility,
    // after that transaction commits — the row isn't visible to it until then.
    outerTx?: Prisma.TransactionClient,
  ) {
    this.logger.debug(user, 'Creating campaign for user')
    const slug = await this.findSlug(user)

    const baseData: PrismaJson.CampaignData = {
      slug,
    }

    const position = orgPosition?.ballotReadyPositionId
      ? await this.elections.getPositionByBallotReadyId(
          orgPosition.ballotReadyPositionId,
        )
      : null

    const resolvedPositionId = position?.id ?? orgPosition?.positionId ?? null

    const resolvedCustomPositionName = !resolvedPositionId
      ? (orgPosition?.customPositionName ?? null)
      : null

    const insert = async (tx: Prisma.TransactionClient) => {
      const [{ nextval: id }] = await tx.$queryRaw<[{ nextval: bigint }]>`
        SELECT nextval('campaign_id_seq')`

      const campaignId = Number(id)
      const orgSlug = OrganizationsService.campaignOrgSlug(campaignId)

      this.logger.info(
        {
          ballotReadyPositionId: orgPosition?.ballotReadyPositionId,
          position,
          campaignId,
          orgSlug,
        },
        'Creating organization',
      )

      await tx.organization.create({
        data: {
          slug: orgSlug,
          ownerId: user.id,
          positionId: resolvedPositionId,
          overrideDistrictId: orgPosition?.overrideDistrictId ?? null,
          customPositionName: resolvedCustomPositionName,
        },
      })

      const mergedDetails = deepMerge(
        { zip: user.zip } as object,
        initialData.details as object,
      ) as PrismaJson.CampaignDetails

      return tx.campaign.create({
        data: {
          id: campaignId,
          slug,
          organizationSlug: orgSlug,
          isActive: false,
          isPro: campaignOverrides?.isPro ?? false,
          userId: user.id,
          details: mergedDetails,
          data: initialData.data
            ? deepMerge(baseData, initialData.data)
            : baseData,
        },
      })
    }

    const newCampaign = outerTx
      ? await insert(outerTx)
      : await this.client.$transaction(insert)

    this.logger.debug({ newCampaign }, 'Created campaign')

    if (!outerTx) {
      await this.crm.scheduleCampaignTrack(newCampaign.id)
    }

    return newCampaign
  }

  // Creates a follow-on campaign (a re-election or a run for a new office) for
  // a user who already holds office. Reuses createForUser's org+campaign
  // transaction; the new org becomes the active one by derivation (it carries
  // the only active campaign). Eligibility is re-checked here under a per-user
  // advisory lock so two concurrent requests can't both create a campaign.
  async createFollowOn(
    user: User,
    body: CreateFollowOnCampaignBody,
    eligibility: Eligibility,
  ) {
    // Resolve the inherited position + Pro source before taking the lock, so
    // the serialized section is just the eligibility re-check + insert.
    const { orgPosition, isPro, electionDate } =
      await this.resolveFollowOnInputs(user, body, eligibility)

    // For same-office the electionDate is server-authoritative (resolved from
    // election-api, falling back to the term end). Strip any client-supplied
    // electionDate so a direct API caller can't inject one and slip past the
    // guard below when the server resolves none. New-office legitimately
    // carries the picked office's date in body.details, so leave it intact.
    const clientDetails: PrismaJson.CampaignDetails = {
      ...(body.details ?? {}),
    }
    if (body.intent === 'same-office') {
      delete clientDetails.electionDate
    }

    const initialData = {
      details: {
        ...clientDetails,
        ...(electionDate ? { electionDate } : {}),
      } as PrismaJson.CampaignDetails,
      data: body.data as PrismaJson.CampaignData | undefined,
    }

    // A same-office re-election carries no client-supplied office details, so
    // its electionDate must come from resolveFollowOnInputs. Without one,
    // derive-on-read marks the new campaign "past" — mislabeling the switcher
    // and leaving canStartCampaign true (unlimited duplicate re-elections). Fail
    // loudly rather than create that broken campaign.
    if (body.intent === 'same-office' && !initialData.details.electionDate) {
      void this.analytics
        .track(user.id, EVENTS.Campaigns.FollowOnBlocked, {
          intent: body.intent,
          reason: 'unresolved_election_date',
        })
        .catch(() => undefined)
      throw new BadRequestException({
        message: 'Could not determine the next election date for this office',
        errorCode: 'UNRESOLVED_ELECTION_DATE',
      })
    }

    const newCampaign = await this.client.$transaction(async (tx) => {
      // The second concurrent request blocks here until the first commits,
      // then its re-check below sees the freshly-created active campaign.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${FOLLOW_ON_CAMPAIGN_ADVISORY_LOCK_KEY}::integer, ${user.id}::integer)`

      const now = new Date()
      const existing = await tx.campaign.findMany({
        where: { userId: user.id },
      })
      if (existing.some((campaign) => isActiveCampaign(campaign, now))) {
        void this.analytics
          .track(user.id, EVENTS.Campaigns.FollowOnBlocked, {
            intent: body.intent,
            reason: 'concurrent_active_campaign',
          })
          .catch(() => undefined)
        throw new ConflictException(
          'User is not eligible to start a new campaign',
        )
      }

      return this.createForUser(user, initialData, orgPosition, { isPro }, tx)
    })

    await this.crm.scheduleCampaignTrack(newCampaign.id)

    // The new campaign gets its own org-scoped group so its facts don't
    // overwrite the prior campaign's on the user identity.
    void this.analytics
      .group(
        user.id,
        newCampaign.organizationSlug,
        toCampaignGroupTraits(newCampaign.details ?? {}),
      )
      .catch(() => undefined)

    void this.analytics
      .track(user.id, EVENTS.Campaigns.FollowOnCreated, {
        campaignId: newCampaign.id,
        intent: body.intent,
        isPro,
        inheritedFromOrganizationSlug: body.fromOrganizationSlug,
        electionDate,
      })
      .catch(() => undefined)

    return newCampaign
  }

  private async resolveFollowOnInputs(
    user: User,
    body: CreateFollowOnCampaignBody,
    eligibility: Eligibility,
  ): Promise<{
    orgPosition: {
      ballotReadyPositionId?: string
      customPositionName?: string
      positionId?: string
      overrideDistrictId?: string
    }
    isPro: boolean
    electionDate: string | null
  }> {
    // A plan covers one campaign, so under per-campaign pricing a follow-on
    // starts on Free instead of inheriting Pro from the source campaign.
    const startsOnFree = await (
      await this.features()
    ).isFeatureEnabled({
      user,
      feature: WIN_PER_CAMPAIGN_PRICING_FLAG,
    })

    if (body.intent === 'same-office') {
      if (!body.fromOrganizationSlug) {
        throw new BadRequestException(
          'fromOrganizationSlug is required for a same-office follow-on',
        )
      }

      const sourceOrg = await this.organizations.findFirst({
        where: { slug: body.fromOrganizationSlug, ownerId: user.id },
        include: { electedOffice: { include: { campaign: true } } },
      })

      if (!sourceOrg) {
        throw new NotFoundException('Source organization not found')
      }

      // A same-office run inherits the held office; the source must be an
      // elected-office org. Any other owned org (e.g. a campaign-* org) would
      // pass the ownership guard but inherit the wrong position and silently
      // strip isPro (no electedOffice.campaign to read it from).
      if (!sourceOrg.electedOffice) {
        void this.analytics
          .track(user.id, EVENTS.Campaigns.FollowOnBlocked, {
            intent: body.intent,
            reason: 'invalid_source_org',
          })
          .catch(() => undefined)
        throw new BadRequestException(
          'fromOrganizationSlug must reference an elected-office organization',
        )
      }

      // The re-election runs in the position's next upcoming election. Resolve
      // that real date from election-api. The term-end proxy is only a fallback
      // for when election-api can't answer (null = unreachable / no position):
      // a definitive { electionDate: null } means the position has no upcoming
      // general, so honor that null rather than overriding it with the cadence
      // guess — the guard below then refuses to create a campaign with no
      // electionDate (derive-on-read would mark it "past", mislabeling the
      // switcher and leaving canStartCampaign true for unlimited duplicates).
      // Elected-office orgs historically stored a BallotReady position id in
      // positionId; next-election keys on election-api's internal Position id.
      // Resolve to the internal id (newer orgs already store it and pass
      // through) before dating the run and before carrying it onto the new
      // campaign org.
      const internalPositionId = sourceOrg.positionId
        ? await this.elections.resolveInternalPositionId(sourceOrg.positionId)
        : null
      const nextElection = internalPositionId
        ? await this.elections.getNextElectionForPosition(internalPositionId)
        : null

      return {
        orgPosition: {
          positionId: internalPositionId ?? undefined,
          overrideDistrictId: sourceOrg.overrideDistrictId ?? undefined,
          customPositionName: sourceOrg.customPositionName ?? undefined,
        },
        isPro: startsOnFree
          ? false
          : (sourceOrg.electedOffice.campaign?.isPro ?? false),
        electionDate:
          nextElection !== null
            ? nextElection.electionDate
            : (toDateOnlyString(sourceOrg.electedOffice.termEndDate) ?? null),
      }
    }

    return {
      orgPosition: {
        ballotReadyPositionId: body.ballotReadyPositionId ?? undefined,
        customPositionName: body.customPositionName ?? undefined,
      },
      isPro: startsOnFree
        ? false
        : await this.proFromOfficeOrg(
            eligibility.reelectionOfficeSlug,
            user.id,
          ),
      electionDate: null,
    }
  }

  // Reads the Pro state carried by the campaign that won the user a given
  // office org. Used as the isPro source for new-office follow-ons, where the
  // request body has no source org to inherit from.
  private async proFromOfficeOrg(
    slug: string | null,
    ownerId: number,
  ): Promise<boolean> {
    if (!slug) return false

    const org = await this.organizations.findFirst({
      where: { slug, ownerId },
      include: { electedOffice: { include: { campaign: true } } },
    })

    return org?.electedOffice?.campaign?.isPro ?? false
  }

  async update(args: Prisma.CampaignUpdateArgs & { where: { id: number } }) {
    const campaign = await this.client.$transaction(async (tx) => {
      return tx.campaign.update(args)
    })
    const isPro = args?.data?.isPro
    if (isPro) {
      await this.analytics.identify(campaign?.userId, {
        isPro,
        plan: identifyPlan(campaign),
        campaignId: campaign?.id,
      })
    }
    await this.crm.scheduleCampaignTrack(campaign.id)
    return campaign
  }

  // The read below takes the row lock FIRST, and the transaction this runs in
  // is the default READ COMMITTED rather than Serializable. Both halves
  // matter, and neither works without the other.
  //
  // Unlike patchCampaignDetails (#1942) the read was always INSIDE the
  // transaction, so this was never a lost update on its own — Serializable
  // turned the race into an abort instead. Over the 30 days to 2026-09-17 that
  // abort was 10 prod requests and 363 dev ones on PUT /v1/campaigns/mine,
  // every one of them `prisma.campaign.update()` raising P2034, `Transaction
  // failed due to a write conflict or a deadlock`, 13-21ms after the read.
  //
  // In all 10 prod cases the other writer was GET /v1/campaigns/mine/status,
  // which the campaign UI calls in bursts of several per second as the user
  // moves through it, and which stamps `data.lastVisited` on every one of
  // those calls (see getStatus). Prod
  // 2026-08-28T06:02:51Z is the shape of all ten:
  //
  //   51.551  PUT /v1/campaigns/mine        req b32387ca  received
  //   51.560  GET /v1/campaigns/mine/status req d0b40c51  received
  //   51.564  PUT reads the campaign row inside its transaction
  //   51.573  GET completes — its campaign.update has committed
  //   51.577  PUT P2034 on campaign.update -> 400, the save discarded
  //
  // Nine milliseconds between this method's read and the poll's commit. At
  // Serializable (and at REPEATABLE READ) a row that a concurrent committed
  // transaction has updated cannot be updated at all: Postgres raises 40001
  // rather than exposing the newer version. So the candidate's save was thrown
  // away, and nothing retried it. `FOR UPDATE` at READ COMMITTED inverts that
  // — the poll's lock is waited on rather than collided with, and because READ
  // COMMITTED takes a fresh snapshot per statement, the findFirst below then
  // reads the COMMITTED result. Contention becomes a few milliseconds of
  // latency instead of a discarded request.
  //
  // Keeping Serializable alongside the lock would not have worked: at that
  // level `SELECT ... FOR UPDATE` on a concurrently-updated row raises 40001
  // itself instead of blocking, which is the same failure one statement
  // earlier.
  //
  // Not rewritten as an atomic `details || patch` the way patchCampaignDetails
  // was, because this method cannot be expressed as one merge. It deep-merges
  // three jsonb columns through deepmerge-ts, which CONCATENATES arrays —
  // hence the customIssues / runningAgainst overrides below that put the
  // incoming array back — deletes keys conditionally, and derives
  // resetStaleResults and ballotStatusChanged by comparing the request against
  // the row's prior electionDate and ballotStatus. `jsonb ||` is a shallow
  // merge and would silently drop nested keys, and the two derived flags need
  // the committed PRE-write row, which no single merge statement hands you.
  // The lock supplies exactly that.
  //
  // No retry is added. A retry here would genuinely re-read, so unlike one
  // wrapped around the old patchCampaignDetails it would not turn a visible
  // error into a lost update — but it still leaves the conflict to be
  // discovered rather than prevented, and it is impossible on the outerTx path
  // below, where the caller owns the transaction and an abort has already
  // poisoned it.
  //
  // Lock order is campaign-then-organization, the reverse of what this method
  // used to do (the organization.update further down took its lock first,
  // since the findFirst above it took none). Safe because nothing else locks
  // an organization row and then a campaign row: the only other transactional
  // organization.update is in electedOffice.create, which touches
  // electedOffice and organization and never campaign.
  //
  // The outerTx path is NOT fixed. Its one caller, the agentic TCR-compliance
  // kickoff, owns a Serializable transaction, so `FOR UPDATE` there raises
  // 40001 exactly as campaign.update did. That path is 66 dev / 0 prod P2034
  // on POST /v1/campaigns/tcr-compliance/agentic: unchanged, not improved.
  async updateJsonFields(
    id: number,
    body: UpdateCampaignFieldsInput,
    trackCampaign: boolean = true,
    scalarFields?: Prisma.CampaignUpdateInput,
    outerTx?: Prisma.TransactionClient,
    opts: {
      resetStaleElectionResults?: boolean
      resultChangeSkipsReset?: boolean
      // Write only if the locked row still holds this `details.raceId`; throws
      // CampaignRaceChangedError otherwise, writing nothing. For a writer that
      // decided what to write from an earlier, unlocked read.
      expectedRaceId?: string
      // Details keys to remove when this update does not supply them, for a
      // race change whose new race lacks a value the old one had.
      removeDetailsKeys?: string[]
    } = {},
  ): Promise<Campaign | null> {
    const {
      data,
      details,
      formattedAddress,
      placeId,
      canDownloadFederal,
      overrideDistrictId,
      primaryResult,
      ballotStatus,
      signupGoal,
    } = body

    let ballotStatusChanged = false

    const runUpdate = async (tx: Prisma.TransactionClient) => {
      this.logger.debug({ id, body }, 'Updating campaign json fields')
      // Before the read, not after it: everything below derives from this row,
      // and at READ COMMITTED the findFirst that follows only sees the
      // committed latest version because this statement already waited for it.
      // See the header comment for what this replaced and why.
      await tx.$queryRaw`SELECT id FROM campaign WHERE id = ${id} FOR UPDATE`
      const campaign = await tx.campaign.findFirst({
        where: { id },
      })

      // A missing row selects nothing above and reads as null here, which is
      // the same condition the pre-lock shape reported.
      if (!campaign) return false
      if (
        opts.expectedRaceId !== undefined &&
        campaign.details?.raceId !== opts.expectedRaceId
      ) {
        throw new CampaignRaceChangedError(id)
      }

      // A re-running candidate reuses their campaign, so a didWin /
      // primaryResult / details.wonGeneral recorded for the PREVIOUS race
      // would permanently fail isActiveCampaign (and block Pro) on the new
      // one (ENG-10954). When the caller is a user-driven details update
      // that moves electionDate to a different upcoming date, clear that
      // stale result state. Detected here, inside the transaction, against
      // the freshly-read row.
      // Staff forms re-send every field, so a result only counts as recorded
      // by this request when it differs from the stored one.
      const resultChanged =
        (scalarFields?.didWin !== undefined &&
          scalarFields.didWin !== campaign.didWin) ||
        (scalarFields?.primaryResult !== undefined &&
          scalarFields.primaryResult !== campaign.primaryResult) ||
        (details?.wonGeneral !== undefined &&
          details.wonGeneral !== campaign.details?.wonGeneral)
      const newElectionDate = details?.electionDate
      const resetStaleResults = Boolean(
        opts.resetStaleElectionResults &&
        !(opts.resultChangeSkipsReset && resultChanged) &&
        typeof newElectionDate === 'string' &&
        newElectionDate !== campaign.details?.electionDate &&
        isUpcomingElectionDate(newElectionDate, new Date()),
      )

      const campaignUpdateData: Prisma.CampaignUpdateInput = {
        ...scalarFields,
      }
      if (resetStaleResults) {
        campaignUpdateData.didWin = null
        campaignUpdateData.votesReceived = null
      }
      if (data) {
        campaignUpdateData.data = deepMerge(campaign.data as object, data)
      }
      if (formattedAddress !== undefined) {
        campaignUpdateData.formattedAddress = formattedAddress
      }
      if (placeId !== undefined) {
        campaignUpdateData.placeId = placeId
      }
      if (canDownloadFederal !== undefined) {
        campaignUpdateData.canDownloadFederal = canDownloadFederal
      }
      // The reset outranks a caller-supplied primaryResult: when the
      // election date just moved to a new upcoming race, any result in the
      // same request describes a race that hasn't happened yet — persisting
      // it would re-create the dead-campaign state the reset removes.
      if (resetStaleResults) {
        campaignUpdateData.primaryResult = null
      } else if (primaryResult !== undefined) {
        campaignUpdateData.primaryResult = primaryResult
      }
      // The column is the source of truth. details.ballotStatus is only still
      // read here so a pre-cutover frontend's write isn't lost during a
      // deploy; it is stripped from the merged details below either way, so
      // an existing row's stale copy disappears on its next update.
      const legacyBallotStatus = BallotStatusSchema.safeParse(
        details?.ballotStatus,
      ).data
      if (ballotStatus !== undefined) {
        campaignUpdateData.ballotStatus = ballotStatus
      } else if (legacyBallotStatus !== undefined) {
        campaignUpdateData.ballotStatus = legacyBallotStatus
      }
      ballotStatusChanged =
        campaignUpdateData.ballotStatus !== undefined &&
        campaignUpdateData.ballotStatus !== campaign.ballotStatus
      // No legacy details fallback: signupGoal has only ever been a column.
      if (signupGoal !== undefined) {
        campaignUpdateData.signupGoal = signupGoal
      }
      if (details) {
        const mergedDetails = deepMerge(
          campaign.details as object,
          details,
        ) as PrismaJson.CampaignDetails
        if (details?.customIssues) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
          mergedDetails.customIssues = details.customIssues as Array<{
            position: string
            title: string
          }>
        }
        if (details.runningAgainst) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
          mergedDetails.runningAgainst = details.runningAgainst as Array<{
            name: string
            party: string
            description: string
          }>
        }
        // Delete (not null out) the prior race's keys — the details schema
        // types them non-nullable, and a stale passed primaryElectionDate
        // re-opens the primary-result modal. A new value supplied by this
        // update (the newly picked office's own dates) is kept.
        if (resetStaleResults) {
          if (
            details.wonGeneral === undefined ||
            details.wonGeneral === campaign.details?.wonGeneral
          ) {
            delete mergedDetails.wonGeneral
          }
          if (
            details.primaryElectionDate === undefined ||
            (typeof details.primaryElectionDate === 'string' &&
              details.primaryElectionDate ===
                campaign.details?.primaryElectionDate &&
              !isUpcomingElectionDate(details.primaryElectionDate, new Date()))
          ) {
            delete mergedDetails.primaryElectionDate
          }
        }
        for (const key of opts.removeDetailsKeys ?? []) {
          if (!(key in details)) Reflect.deleteProperty(mergedDetails, key)
        }
        Reflect.deleteProperty(mergedDetails, 'ballotStatus')
        campaignUpdateData.details = mergedDetails
      }
      if (overrideDistrictId !== undefined) {
        const orgSlug = OrganizationsService.campaignOrgSlug(campaign.id)
        const districtId = overrideDistrictId ?? null
        await tx.organization.update({
          where: { slug: orgSlug },
          data: { overrideDistrictId: districtId },
        })
      }

      return tx.campaign.update({
        where: { id: campaign.id },
        data: campaignUpdateData,
      })
    }

    // Deliberately the default READ COMMITTED. Serializable is what made the
    // row lock above impossible to use, and the lock is what the transaction
    // needed all along — see the header comment.
    const updatedCampaign = outerTx
      ? await runUpdate(outerTx)
      : await this.client.$transaction(runUpdate)

    // A missing row is the caller's decision, not this method's: it returns
    // null and stops, exactly as `runUpdate` reports it. WEB-4384 (#804) made
    // this a 500 because a null return had been *ignored* and callers went on
    // to track a campaign that was never saved; the null return is what fixes
    // that, and the 500 additionally turned every vanished-row race into an
    // internal error with no honest answer. The user-facing campaign-edit
    // routes already answer their own `NotFoundException` on this null, and
    // `persistCampaignProCancellation` turns it into the acknowledgement a
    // Stripe cancellation for a deleted account deserves (ENG-11832).
    if (!updatedCampaign) return null

    // The tracker's ballot-access rows are otherwise reconciled only by the
    // weekly generation, so a candidate who reports filing would keep seeing
    // the signature tasks until the next Thursday. Best-effort: the campaign
    // row is already committed, and the weekly run repairs a miss.
    if (ballotStatusChanged) {
      await this.trackerTasks
        .reconcileBallotAccessTasks(updatedCampaign)
        .catch((err: unknown) =>
          this.logger.error(
            { err, campaignId: id },
            'ballot-access reconcile after status change failed',
          ),
        )
    }

    if (trackCampaign) {
      if (scalarFields?.isPro) {
        await this.analytics.identify(updatedCampaign.userId, {
          isPro: scalarFields.isPro,
          plan: identifyPlan(updatedCampaign),
          campaignId: updatedCampaign.id,
        })
      }
      // Queued, not awaited: the row is committed, and this route answers as
      // soon as it is. Awaiting the HubSpot write here meant one stalled
      // outbound call held the response past the gateway's 120s idle timeout
      // and the candidate got no status at all (ENG-11842).
      await this.crm.scheduleCampaignTrack(updatedCampaign.id)
    }

    return updatedCampaign
  }

  // One atomic `details = details || patch` statement, not a read, an
  // application-side spread and a write-back.
  //
  // The previous shape read `details` OUTSIDE its transaction and wrote the
  // merged blob inside a Serializable one, so the isolation level protected
  // nothing it was meant to: the snapshot it serialized only began after the
  // read had already happened. Two concurrent patches of the same campaign
  // therefore had two outcomes and only one was visible. When the second
  // transaction BEGAN before the first committed, Postgres caught the
  // write-write overlap and aborted it — P2034, `Transaction failed due to a
  // write conflict or a deadlock`. When it began a moment later there was no
  // overlap left to catch, so the second write silently overwrote every key
  // the first had set, from a snapshot taken before those keys existed, and
  // answered 200. The aborts are the narrow observable edge of a lost update
  // that leaves no log line at all.
  //
  // Measured over the 30 days to 2026-09-17, P2034 raised from this method:
  // 4 in prod, 73 in dev. Prod 2026-09-15T07:42:51Z is the shape of all of
  // them — Stripe delivered `customer.subscription.created` (request
  // 47a77f84) and `checkout.session.completed` (request 97845068) 9ms apart
  // for sub_1UFr0v1taBPnTqn4PH8LMj6R. The first patched
  // `details.subscriptionId`; the second reached here via setIsPro to stamp
  // `details.isProUpdatedAt`, lost the conflict, and 400'd the webhook.
  // Different keys, one blob. Two more (prod campaigns 222443 and 326572)
  // were raised inside notifySlackOnProUpgrade, which catches and logs them,
  // so the `proUpgradeSlackNotifiedAt` stamp was dropped AFTER the Slack
  // message had been sent — leaving those campaigns eligible to be announced
  // again.
  //
  // `details || patch` re-reads the row under its own row lock, so a
  // concurrent writer blocks and then merges onto the committed result instead
  // of onto a stale snapshot. The write becomes order-independent for the
  // disjoint key sets every caller here uses (`subscriptionId`,
  // `isProUpdatedAt`, `proUpgradeSlackNotifiedAt`, `subscriptionCancelAt`,
  // `subscriptionCanceledAt`) and idempotent on re-application, which is
  // exactly what a Stripe redelivery does. No retry is added and none is
  // wanted: there is no transaction left to abort, and a retry around the old
  // shape would have re-run the write from the same stale read.
  //
  // Two deliberate details. `||` is a top-level merge, the same shallow
  // semantics the spread had, so a nested object in `patch` still replaces
  // rather than merges; but an explicitly-`undefined` value now leaves the
  // existing key alone where the spread plus JSON serialization deleted it.
  // No caller passes `undefined` (every one passes a value or `null`), and
  // leaving a key untouched is the correct reading of a patch. And
  // `updated_at` is set by hand because raw SQL does not fire Prisma's
  // `@updatedAt`.
  //
  // The other two contended writers on the `campaign` row that this did not
  // fix have both since been fixed a different way, with a row lock, because
  // neither reduces to one merge: `updateJsonFields` (it deep-merges three
  // columns and derives flags from the pre-write row) and setIsPro (it reads
  // the prior isPro to decide whether the write is a transition). See their
  // comments.
  async patchCampaignDetails(
    campaignId: number,
    details: Partial<PrismaJson.CampaignDetails>,
  ) {
    // Raw SQL because merging into an existing jsonb column has no Prisma
    // equivalent — same reason as compareAndSwapCheckoutSessionId in
    // users.service.ts.
    const updatedCount = await this.client.$executeRaw`
      UPDATE campaign
      SET details = details || ${JSON.stringify(details)}::jsonb,
          updated_at = NOW()
      WHERE id = ${campaignId}
        AND jsonb_typeof(details) = 'object'
    `

    // Zero rows has two causes, and the `!currentCampaign?.details` pre-read
    // this replaced collapsed both into one 500. `details` is NOT NULL with a
    // `{}` default, so the case that actually happens is a campaign id that
    // does not resolve — a 404. A column that is not a JSON object means the
    // row is malformed rather than the request, so it keeps the 500 it had.
    if (updatedCount === 0) {
      const campaign = await this.model.findUnique({
        where: { id: campaignId },
        select: { id: true },
      })
      if (!campaign) {
        throw new NotFoundException(`Campaign ${campaignId} not found`)
      }
      throw new InternalServerErrorException(
        `Campaign ${campaignId} has no details JSON`,
      )
    }

    return this.model.findUniqueOrThrow({ where: { id: campaignId } })
  }

  // Returns whether the campaign row still existed and was un-Pro'd. False
  // means the account (and its campaign) was deleted before this write landed,
  // which is a cancellation with nothing left to un-Pro rather than a failure:
  // the caller acknowledges it instead of 500ing a webhook Stripe retries.
  // Stopping here also keeps `setIsPro` and `patchCampaignDetails` off a row
  // that is gone — both throw on a missing row.
  async persistCampaignProCancellation(campaign: Campaign): Promise<boolean> {
    const updated = await this.updateJsonFields(
      campaign.id,
      {
        details: {
          subscriptionId: null,
          // `cancel_at` is a property of a subscription that no longer exists.
          // Left behind, it re-surfaces on the account page as a pending
          // cancellation as soon as the campaign holds Pro again (the one-time
          // plan bought after a support cancellation, for one). `canceled_at`
          // stays: `campaignWasEverPro` reads it.
          subscriptionCancelAt: null,
        },
      },
      false,
    )
    if (!updated) return false
    // A one-time plan outlives a stray subscription on the same campaign, so
    // the subscription ending must not take the plan's Pro with it.
    await this.setIsPro(campaign.id, false, false, (locked) =>
      holdsOneTimePlan(locked)
        ? null
        : {
            plan: CampaignPlanLevel.free,
            planEndedAt: new Date(),
            outreachCreditCents: 0,
          },
    )
    await this.crm.scheduleCampaignTrack(campaign.id)
    return true
  }

  // Imported and resolved lazily: FeaturesService sits in an import cycle with
  // this class, and a static import here changes module load order enough
  // that Nest reads FeaturesService's constructor metadata as undefined.
  private async features() {
    const { FeaturesService } =
      await import('@/features/services/features.service.js')
    return this.moduleRef.get(FeaturesService, { strict: false })
  }

  async isPerCampaignPricingEnabled(campaignId: number): Promise<boolean> {
    const owner = await this.client.campaign.findUnique({
      where: { id: campaignId },
      select: { userId: true },
    })
    if (!owner) return false
    return (await this.features()).isFeatureEnabled({
      user: owner.userId,
      feature: WIN_PER_CAMPAIGN_PRICING_FLAG,
    })
  }

  // Returns whether this call flipped the campaign from non-Pro to Pro, so a
  // caller can fire a one-time side effect (e.g. auto-dispatching opponent
  // collection) only on the genuine false->true transition and not on a no-op
  // re-write of an already-Pro campaign.
  //
  // `data` is any other scalar the caller wants committed with the flip (the
  // admin console sends isVerified/didWin/tier in the same request). It rides
  // the same statement so a failure anywhere in here leaves neither half
  // written; a second update after the commit would be exactly the partial
  // state this method exists to rule out.
  async setIsPro(
    campaignId: number,
    isPro: boolean = true,
    trackCampaign: boolean = true,
    // A function is decided against the locked row; returning null leaves
    // that row's Pro state as it is. It may be async, and runs inside the
    // transaction, so a rejection rolls the write back.
    data:
      | SetIsProData
      | ((
          locked: LockedCampaignState,
        ) => SetIsProData | null | Promise<SetIsProData | null>) = {},
  ): Promise<{ becamePro: boolean; campaign: Campaign }> {
    // Read outside the transaction: a flag evaluation is a network call and
    // must not run while the row lock is held. Only a Pro grant can offer
    // free texts, so a downgrade skips the lookups.
    const perCampaignPricing = isPro
      ? await this.isPerCampaignPricingEnabled(campaignId)
      : false

    // The transition detection (read prior isPro) and the write must serialize:
    // Stripe delivers webhooks at-least-once, so two concurrent deliveries for
    // the same subscription could otherwise both read isPro=false, both compute
    // becamePro=true, and both fire the one-time Pro-upgrade side effects.
    //
    // The row lock is what serializes them, at the default READ COMMITTED.
    // Serializable did not, whatever this comment used to claim: at that level
    // a row a concurrent committed transaction has already updated cannot be
    // updated at all, so the second delivery raised 40001 / P2034 rather than
    // recomputing becamePro=false, and the gate held only because the failure
    // was loud and Stripe redelivered into a row that was Pro by then.
    // Measured 1 prod and ~679 dev P2034 from this transaction in the 30 days
    // to 2026-09-17, the dev figure inflated by the test-set-pro E2E route.
    //
    // Taking `FOR UPDATE` first makes the second writer block, and READ
    // COMMITTED's per-statement snapshot then lets the read below see the
    // committed isPro=true, so becamePro=false is computed for real instead of
    // being approximated by a failed webhook. Same fix updateJsonFields took;
    // this is the path #1948 deferred, because the transition gates one-time
    // side effects on the payment path and wanted a test of its own. That test
    // is `lets a duplicate delivery succeed with becamePro=false, firing the
    // one-time effects once`, in campaigns.update.integration.test.ts.
    //
    // This transaction locks exactly one row and nothing else, so there is no
    // lock-order pair to deadlock on — and with Serializable gone there is no
    // P2034 left for a retry to catch.
    const { campaign, isBecomingProFirstTime } = await this.client.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM campaign WHERE id = ${campaignId} FOR UPDATE`
        const existingCampaign = await tx.campaign.findUniqueOrThrow({
          where: { id: campaignId },
          select: {
            isPro: true,
            userId: true,
            hasFreeTextsOffer: true,
            freeTextsOfferRedeemedAt: true,
            plan: true,
            planPricingModel: true,
            planEndedAt: true,
            planEndsAtOverride: true,
            details: true,
            outreachCreditCents: true,
          },
        })

        const resolvedData =
          typeof data === 'function' ? await data(existingCampaign) : data
        const nextIsPro = resolvedData === null ? existingCampaign.isPro : isPro
        const isBecomingProFirstTime =
          !existingCampaign.isPro && nextIsPro === true
        const shouldGrantOffer =
          isBecomingProFirstTime &&
          !existingCampaign.freeTextsOfferRedeemedAt &&
          !perCampaignPricing

        const campaign = await tx.campaign.update({
          where: { id: campaignId },
          data: {
            ...resolvedData,
            isPro: nextIsPro,
            ...(shouldGrantOffer && { hasFreeTextsOffer: true }),
          },
        })

        // `isProUpdatedAt` is what the CRM sync publishes as HubSpot's
        // `pro_upgrade_date`, so only a genuine non-Pro -> Pro transition may
        // stamp it. Stamping unconditionally overwrote the real upgrade date
        // with the cancellation date on every downgrade, and re-stamped it on
        // no-op rewrites from at-least-once Stripe webhook deliveries.
        //
        // Stamped in here rather than after the commit, because the failure was
        // not merely a second write that could fail on its own — it was
        // unrecoverable. `isBecomingProFirstTime` is derived from the PRIOR
        // isPro, which this transaction has already committed as true, so the
        // redelivery that should repair a failed stamp instead computes
        // false and skips it. The campaign stayed Pro with no `isProUpdatedAt`
        // and no Slack announcement, permanently, and the CRM sync published it
        // to HubSpot as Pro with no `pro_upgrade_date`. At-least-once delivery
        // cannot heal a state whose own repair path it has already closed.
        // Rolling the flip back with the stamp leaves the transition for the
        // redelivery to re-run.
        //
        // The merge is `patchCampaignDetails`' statement bound to this
        // transaction. It cannot go through that method: a nested call would
        // run on a different connection, outside this row lock. The CASE is
        // what that method's `jsonb_typeof` guard has to become in here — a
        // zero rowcount would silently drop the stamp, and throwing on it would
        // roll back a payment's Pro flip over a column shape that cannot occur
        // (`Json @default("{}")`, NOT NULL).
        if (isBecomingProFirstTime) {
          await tx.$executeRaw`
            UPDATE campaign
            SET details = CASE jsonb_typeof(details)
                  WHEN 'object' THEN details
                  ELSE '{}'::jsonb
                END || ${JSON.stringify({
                  isProUpdatedAt: formatISO(new Date()),
                })}::jsonb,
                updated_at = NOW()
            WHERE id = ${campaignId}
          `
        }

        return { campaign, isBecomingProFirstTime }
      },
    )

    // Deliberately outside the commit boundary, all three of them. Slack,
    // Segment and HubSpot are network calls to third parties: holding the
    // campaign row lock across them would re-create, at seconds rather than
    // milliseconds, exactly the contention this method just stopped causing.
    // None of them is rollback-able either. `notifySlackOnProUpgrade` owns its
    // own idempotency (a `proUpgradeSlackNotifiedAt` stamp) and catches its own
    // failures, so the `void` cannot reject; the CRM sync reconciles on its own
    // schedule. What they needed was not to be inside the transaction but to be
    // unreachable when it rolls back, which they now are.
    if (isBecomingProFirstTime) {
      void this.campaignTasks.notifySlackOnProUpgrade(campaignId)
    }

    if (trackCampaign) {
      const updatedIsPro = campaign?.isPro
      if (updatedIsPro) {
        await this.analytics.identify(campaign?.userId, {
          isPro: updatedIsPro,
          plan: identifyPlan(campaign),
          campaignId: campaign?.id,
        })
      }
      await this.crm.scheduleCampaignTrack(campaignId)
    }

    return { becamePro: isBecomingProFirstTime, campaign }
  }

  async checkFreeTextsEligibility(campaignId: number): Promise<boolean> {
    const campaign = await this.model.findUnique({
      where: { id: campaignId },
      select: { hasFreeTextsOffer: true },
    })
    return campaign?.hasFreeTextsOffer ?? false
  }

  // `winSmsHoldOutreachId`, when given, stamps that send's
  // `OutreachP2pSms.freeTextsApplied` — the per-send, server-authoritative
  // discount signal the Win SMS hold capture reads — IN THE SAME transaction
  // as the campaign CAS win below. Two concurrent eligible sends on one
  // campaign both reach this method; only one `updateMany` can win the CAS
  // (count 1), and the loser throws before this transaction ever reaches the
  // stamp. Stamping here, rather than unconditionally before this call, is
  // what makes the stamp mean "this send won the offer" instead of "this send
  // was merely eligible" — the loser's satellite row is never touched and
  // keeps its default `false`.
  async redeemFreeTexts(
    campaignId: number,
    winSmsHoldOutreachId?: number,
  ): Promise<void> {
    const result = await this.client.$transaction(
      async (tx) => {
        const updatedCampaign = await tx.campaign.updateMany({
          where: {
            id: campaignId,
            hasFreeTextsOffer: true,
          },
          data: {
            hasFreeTextsOffer: false,
            freeTextsOfferRedeemedAt: new Date(),
          },
        })

        if (updatedCampaign.count === 0) {
          throw new BadRequestException(
            'No free texts offer available for this campaign',
          )
        }

        if (winSmsHoldOutreachId !== undefined) {
          await tx.outreachP2pSms.updateMany({
            where: { outreachId: winSmsHoldOutreachId },
            data: { freeTextsApplied: true },
          })
        }

        const campaign = await tx.campaign.findUnique({
          where: { id: campaignId },
          select: { userId: true },
        })

        return campaign?.userId
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    )
    if (result) {
      this.analytics.track(result, EVENTS.Outreach.FreeTextsOfferRedeemed, {
        campaignId,
        redeemedAt: new Date().toISOString(),
      })
    }
  }

  async getStatus(campaign?: Campaign) {
    const timestamp = new Date().getTime()

    if (!campaign) {
      return {
        status: false,
      }
    }

    const {
      data,
      details,
      slug,
      id,
      isActive,
      organizationSlug,
      isVerified: campaignIsVerified,
    } = campaign

    // One atomic single-key merge, not a read-modify-write of the whole blob.
    //
    // This runs on a GET the campaign UI calls in bursts of several per
    // second, and it wrote `data: { ...data, lastVisited }` — the ENTIRE
    // data column,
    // rebuilt from the row the UseCampaign guard read before the handler even
    // started. That had two consequences and only one of them was visible.
    //
    // Visibly, it was the aggressor behind every prod P2034 on
    // PUT /v1/campaigns/mine in the 30 days to 2026-09-17 — all 10, with this
    // write committing 2-13ms before that request's transaction aborted.
    // updateJsonFields now waits on this statement's row lock instead of
    // colliding with it.
    //
    // Invisibly, in the opposite interleaving — guard reads, some other
    // campaign write commits, then this statement runs — the stale blob
    // overwrote that write, with a 200 and no log line. The window is this
    // request's own duration, which prod shows reaching 1017ms (request
    // 47eeaa03, 2026-09-09T15:42:34Z), not the few milliseconds the aborts
    // suggest. `data` is also where campaignUpdateHistory.create accumulates
    // reportedVoterGoals, under an advisory lock this statement never took, so
    // a candidate's reported voter goal is reachable this way too. No
    // confirmed instance of either — a lost update leaves nothing behind to
    // count, which is the point.
    //
    // The CASE reproduces what the spread did to a non-object data column:
    // `{ ...null, lastVisited }` was `{ lastVisited }`. A bare `jsonb ||`
    // does not error on that input, which is worse — concatenating a JSON
    // scalar with an object yields the ARRAY `[null, {"lastVisited":...}]`,
    // and the column comes back through Prisma as `{"0":null,"1":{...}}`.
    // Verified by removing the CASE and watching the JSON-null case in
    // campaigns.update.integration.test.ts read keys `['0','1']` rather than
    // raise. updated_at is set by hand because raw SQL does not fire
    // Prisma's `@updatedAt`, and this write did bump it before.
    const stamped = await this.client.$executeRaw`
      UPDATE campaign
      SET data = CASE WHEN jsonb_typeof(data) = 'object' THEN data ELSE '{}'::jsonb END
                 || jsonb_build_object('lastVisited', ${timestamp}::bigint),
          updated_at = NOW()
      WHERE id = ${id}
    `

    // Preserves the 404 the previous `model.update` produced via Prisma's
    // P2025 when the campaign was deleted between the guard and here.
    if (stamped === 0) {
      throw new NotFoundException(`Campaign ${id} not found`)
    }

    const isVerified =
      campaignIsVerified ||
      data?.hubSpotUpdates?.verified_candidates?.toUpperCase() ===
        CandidateVerification.yes

    if (isActive) {
      return {
        status: CampaignStatus.candidate,
        slug,
        isVerified,
      }
    }
    let step = 1
    const org = organizationSlug
      ? await this.organizations.findUnique({
          where: { slug: organizationSlug },
        })
      : null
    if (org?.positionId || org?.customPositionName) {
      step = 2
    }
    if (details?.party || details?.otherParty) {
      step = 3
    }
    if (details?.pledged) {
      step = 4
    }

    return {
      status: CampaignStatus.onboarding,
      slug,
      step,
    }
  }

  delete(args: Prisma.CampaignDeleteArgs) {
    return this.model.delete(args)
  }

  deleteAll(args: Prisma.CampaignDeleteManyArgs) {
    return this.model.deleteMany(args)
  }

  async launch(campaign: Campaign, opts?: { trackCampaign?: boolean }) {
    const { id, organizationSlug, data: campaignData, isActive } = campaign

    if (
      isActive ||
      campaignData.launchStatus === CampaignLaunchStatus.launched
    ) {
      this.logger.info('Campaign already launched, skipping launch')
      return true
    }

    const org = organizationSlug
      ? await this.organizations.findUnique({
          where: { slug: organizationSlug },
        })
      : null
    if (!org?.positionId && !org?.customPositionName) {
      throw new BadRequestException('Cannot launch campaign, Office not set')
    }

    await this.model.update({
      where: { id },
      data: {
        isActive: true,
        data: {
          ...campaignData,
          launchStatus: CampaignLaunchStatus.launched,
          currentStep: OnboardingStep.complete,
        },
      },
    })

    if (opts?.trackCampaign !== false) {
      await this.crm.scheduleCampaignTrack(id)
    }

    void this.generatePlanOnLaunch(id)

    return true
  }

  // Every onboarding flow converges on launch, so this is the one place a
  // plan is guaranteed to start. The webapp's pre-warm only fires from the
  // first-time flow's story exit; the follow-on flow a returning candidate
  // takes never called it, and that candidate finished signup with no plan,
  // no tracker and no weekly email. Best-effort and not awaited: generation
  // reads the race from election-api before it dispatches, and a refusal
  // (no race yet, election-api down) or a slow upstream must neither fail
  // nor hold the launch that just succeeded. The service's own dedup makes
  // the pre-warm plus this a single run.
  //
  // CampaignStrategyService is resolved lazily via ModuleRef rather than
  // injected: it depends on CampaignTrackerTasksService from this module, so
  // importing CampaignStrategyModule here would close a cycle. The import is
  // lazy too, not just the lookup: a top-level import put this file on an
  // import cycle with the strategy service's own dependencies, and whichever
  // test entry loaded this file first saw one of them as undefined when Nest
  // read the strategy constructor's metadata.
  private async generatePlanOnLaunch(campaignId: number): Promise<void> {
    try {
      const { CampaignStrategyService } =
        await import('@/campaignStrategy/services/campaignStrategy.service.js')
      const strategy = this.moduleRef.get(CampaignStrategyService, {
        strict: false,
      })
      const campaign = await this.model.findUnique({
        where: { id: campaignId },
        include: { user: true },
      })
      if (!campaign) return
      await strategy.getOrGenerateStrategicLandscape(campaign)
    } catch (err) {
      this.logger.warn(
        { err, campaignId },
        'Plan generation at launch did not start',
      )
    }
  }

  async findSlug(user: User, suffix?: string) {
    const name = getUserFullName(user)
    const MAX_TRIES = 100
    const slug = buildSlug(name, suffix)
    const exists = await this.findUnique({ where: { slug } })
    if (!exists) {
      return slug
    }

    for (let i = 1; i < MAX_TRIES; i++) {
      const slug = buildSlug(`${name}${i}`, suffix)
      const exists = await this.findUnique({ where: { slug } })
      if (!exists) {
        return slug
      }
    }

    throw new InternalServerErrorException(
      `Could not find unique slug for user ${user.id} after ${MAX_TRIES} attempts`,
    )
  }

  async updateCampaignAddress(
    campaignId: number,
    formattedAddress: string,
    placeId: string,
  ) {
    return this.model.update({
      where: { id: campaignId },
      data: {
        formattedAddress,
        placeId,
      } as Prisma.CampaignUpdateInput & {
        formattedAddress: string
        placeId: string
      },
    })
  }

  async fetchLiveRaceTargetMetrics(
    campaign: Campaign,
  ): Promise<RaceTargetMetrics | null> {
    const { details, organizationSlug, id: campaignId } = campaign
    const { electionDate } = details ?? {}
    if (!electionDate) return null

    // details is `Prisma.JsonValue` so raceId isn't on its TS shape; the
    // office picker (gp-webapp) writes the BallotReady race hash here.
    let raceId: string | undefined
    if (details && typeof details === 'object' && !Array.isArray(details)) {
      const candidate = (details as Record<string, unknown>).raceId
      if (typeof candidate === 'string' && candidate.length > 0) {
        raceId = candidate
      }
    }

    const org = organizationSlug
      ? await this.organizations.findUnique({
          where: { slug: organizationSlug },
        })
      : null

    if (!org?.overrideDistrictId && !org?.positionId && !raceId) return null

    // Three race-hash-keyed lookups in parallel: civics context (the new
    // unified source for win number, projected turnout, voter counts,
    // candidates, dates), filing fee, and BR campaign-timeline milestones.
    // Milestones come straight from BR GraphQL — election-api doesn't
    // store or expose them. All three return null on failure, letting us
    // degrade gracefully to the position-based path below. The fourth is
    // district-keyed, not race-keyed: it only runs when the org carries a
    // district override, and it wins over anything district-derived below.
    const [contextResult, filingFeeFromRaceHash, milestones, overrideMetrics] =
      await Promise.all([
        raceId
          ? this.elections.fetchCampaignStrategyContext(raceId)
          : Promise.resolve(null),
        raceId
          ? this.elections.fetchFilingFeeByRaceHash(raceId)
          : Promise.resolve(null),
        raceId
          ? this.ballotReady.fetchMilestones(raceId)
          : Promise.resolve(null),
        org?.overrideDistrictId
          ? this.resolveOverrideDistrictMetrics(
              org.overrideDistrictId,
              electionDate,
            )
          : Promise.resolve(null),
      ])

    if (contextResult) {
      const contextMetrics = this.mapContextToRaceTargetMetrics(
        contextResult,
        filingFeeFromRaceHash,
        milestones,
      )
      if (!org?.overrideDistrictId) return contextMetrics

      // An override exists precisely because the race's own district is
      // wrong for this candidate, so every district-derived number on the
      // context was computed against the wrong electorate. Keep the
      // race-level facts (candidates, dates, filing, milestones) and
      // recompute the district-derived ones from the override. Returning
      // null when the override can't be resolved is deliberate: serving
      // the context's numbers here is the bug (DATA-2226).
      if (!overrideMetrics) return null
      return {
        ...contextMetrics,
        ...overrideMetrics,
        // Same for the prediction interval: it brackets the race district's
        // projection, so carrying it over would print a range that does not
        // contain the override district's point values.
        projectedTurnoutLower: null,
        projectedTurnoutUpper: null,
        winNumberLower: null,
        winNumberUpper: null,
      }
    }

    // Fallback path: no raceId, or the context endpoint failed. Use the
    // legacy position / district-based metrics. New fields default to null
    // because the legacy path doesn't surface them.
    if (org?.overrideDistrictId) {
      if (!overrideMetrics) return null

      return {
        ...emptyContextFields(),
        ...overrideMetrics,
        filingFee: filingFeeFromRaceHash?.filingFee ?? null,
        filingRequirementsText:
          filingFeeFromRaceHash?.filingRequirementsText ?? null,
        filingOfficeAddress: filingFeeFromRaceHash?.filingOfficeAddress ?? null,
        filingPhoneNumber: filingFeeFromRaceHash?.filingPhoneNumber ?? null,
        paperworkInstructions:
          filingFeeFromRaceHash?.paperworkInstructions ?? null,
        milestones,
      }
    }

    if (!org?.positionId) return null

    const result = await this.elections
      .getPositionMatchedRaceTargetDetails({
        positionId: org.positionId,
        electionDate,
        includeTurnout: true,
        campaignId,
        officeName: undefined,
      })
      .catch(() => null)

    if (!result || result.projectedTurnout <= 0) return null

    const {
      projectedTurnout,
      winNumber,
      voterContactGoal,
      filingFee,
      filingRequirementsText,
    } = result
    return {
      ...emptyContextFields(),
      projectedTurnout,
      winNumber,
      voterContactGoal,
      filingFee:
        filingFeeFromRaceHash !== null
          ? filingFeeFromRaceHash.filingFee
          : (filingFee ?? null),
      filingRequirementsText:
        filingFeeFromRaceHash !== null
          ? filingFeeFromRaceHash.filingRequirementsText
          : (filingRequirementsText ?? null),
      filingOfficeAddress: filingFeeFromRaceHash?.filingOfficeAddress ?? null,
      filingPhoneNumber: filingFeeFromRaceHash?.filingPhoneNumber ?? null,
      paperworkInstructions:
        filingFeeFromRaceHash?.paperworkInstructions ?? null,
      milestones,
    }
  }

  /**
   * Every field of `RaceTargetMetrics` that is derived from the campaign's
   * district rather than from its race, recomputed against the org's
   * `overrideDistrictId`. Returns null when the override district yields no
   * trustworthy electorate — callers must then return null rather than fall
   * back to numbers computed against the race's own (wrong) district.
   */
  private async resolveOverrideDistrictMetrics(
    districtId: string,
    electionDate: string,
  ): Promise<Pick<
    RaceTargetMetrics,
    | 'winNumber'
    | 'projectedTurnout'
    | 'voterContactGoal'
    | 'registeredVoters'
    | 'uniqueCellphones'
    | 'uniqueLandlines'
  > | null> {
    const [details, district] = await Promise.all([
      this.elections
        .buildRaceTargetDetails({ districtId, electionDate })
        .catch(() => null),
      this.elections.getDistrict(districtId).catch(() => null),
    ])

    const { projectedTurnout, winNumber, voterContactGoal } = details ?? {}
    if (!projectedTurnout || projectedTurnout <= 0) return null

    // A district twin with no constituents can still carry a projected
    // turnout, which renders a confident win number for an electorate that
    // doesn't exist. Only an explicit zero disqualifies: `null` means the L2
    // aggregate was never computed for this district type (84 prod campaigns
    // sit on such districts today), not that the district is empty.
    if (district?.registeredVoters === 0) return null

    return {
      projectedTurnout,
      winNumber: winNumber ?? 0,
      voterContactGoal: voterContactGoal ?? 0,
      registeredVoters: district?.registeredVoters ?? null,
      uniqueCellphones: district?.uniqueCellphones ?? null,
      uniqueLandlines: district?.uniqueLandlines ?? null,
    }
  }

  private mapContextToRaceTargetMetrics(
    context: CampaignStrategyContextResponse,
    filingFeeFromRaceHash: FilingFeeByBrHashResult | null,
    milestones: RaceMilestones | null,
  ): RaceTargetMetrics {
    // win_number_effective prefers BR's calibrated civics number when
    // available, falls back to floor(turnout / 2) + 1 — both computed on
    // election-api. We just trust whatever it returns; null collapses to 0
    // so the downstream type stays `number` for win number / contact goal.
    const winNumber = context.win_number_effective ?? 0
    const projectedTurnout = context.projected_turnout ?? 0
    const voterContactGoal = context.contacts_needed_estimate ?? 0
    return {
      winNumber,
      projectedTurnout,
      voterContactGoal,
      filingFee: filingFeeFromRaceHash?.filingFee ?? null,
      filingRequirementsText:
        filingFeeFromRaceHash?.filingRequirementsText ?? null,
      filingOfficeAddress: filingFeeFromRaceHash?.filingOfficeAddress ?? null,
      filingPhoneNumber: filingFeeFromRaceHash?.filingPhoneNumber ?? null,
      paperworkInstructions:
        filingFeeFromRaceHash?.paperworkInstructions ?? null,
      registeredVoters: context.registered_voters,
      uniqueCellphones: context.unique_cellphones,
      uniqueLandlines: context.unique_landlines,
      projectedTurnoutLower: context.projected_turnout_lower ?? null,
      projectedTurnoutUpper: context.projected_turnout_upper ?? null,
      winNumberLower: context.win_number_lower ?? null,
      winNumberUpper: context.win_number_upper ?? null,
      candidates: context.candidates.map((c) => ({
        gpCandidateId: c.gp_candidate_id,
        firstName: c.first_name,
        lastName: c.last_name,
        fullName: c.full_name,
        email: c.email,
        websiteUrl: c.website_url,
        party: c.party,
        isIncumbent: c.is_incumbent,
      })),
      generalElectionDate: context.general_election_date,
      primaryElectionDate: context.primary_election_date,
      relevantElectionDate: context.relevant_election_date,
      officialOfficeName: context.official_office_name,
      officeLevel: context.office_level,
      officeType: context.office_type,
      numberOfSeats: context.number_of_seats,
      milestones,
    }
  }
}

// Null-filled values for every non-legacy field on RaceTargetMetrics — used
// on the position-based and overrideDistrict fallback paths that don't have
// access to the context endpoint's richer data.
const emptyContextFields = (): Omit<
  RaceTargetMetrics,
  | 'winNumber'
  | 'projectedTurnout'
  | 'voterContactGoal'
  | 'filingFee'
  | 'filingRequirementsText'
  | 'filingOfficeAddress'
  | 'filingPhoneNumber'
  | 'paperworkInstructions'
> => ({
  registeredVoters: null,
  uniqueCellphones: null,
  uniqueLandlines: null,
  projectedTurnoutLower: null,
  projectedTurnoutUpper: null,
  winNumberLower: null,
  winNumberUpper: null,
  candidates: [],
  generalElectionDate: null,
  primaryElectionDate: null,
  relevantElectionDate: null,
  officialOfficeName: null,
  officeLevel: null,
  officeType: null,
  numberOfSeats: null,
  milestones: null,
})
