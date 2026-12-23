import {
  BadGatewayException,
  BadRequestException,
  forwardRef,
  GatewayTimeoutException,
  HttpException,
  Inject,
  Injectable,
} from '@nestjs/common'
import { subMinutes } from 'date-fns'
import { PinoLogger } from 'nestjs-pino'
import { z } from 'zod'
import {
  Campaign,
  Organization,
  PhoneListBuildStatus,
  User,
} from '../../../generated/prisma'
import { CampaignTcrComplianceService } from '../../../campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import { MAX_RESOLVED_ID_SET_SIZE } from '@/contactInteraction/resolvedIdSetCap.const'
import { ContactInteractionTextService } from '@/contactInteraction/services/contactInteractionText.service'
import {
  ContactsFilterResolutionInput,
  ContactsService,
} from '@/contacts/services/contacts.service'
import {
  MAX_INTERACTIVE_RESOLUTION_MS,
  PhoneAudiencePerson,
  resolveFilterAudience,
} from '@/contacts/utils/audienceResolution.util'
import { csvEscape } from '@/shared/util/csv.util'
import { phoneDigitsKey } from '@/shared/util/strings.util'
import type { JobRun, ScheduleData } from '@/jobs/jobs.registry'
import { JobShutdownError, JobsService } from '@/jobs/jobs.service'
import { OrganizationsService } from '../../../organizations/services/organizations.service'
import {
  P2pPhoneListRequestSchema,
  p2pPhoneListRequestSchema,
} from '../schemas/p2pPhoneListRequest.schema'
import { OutreachP2pSmsCaptureService } from '@/outreach/services/outreachP2pSmsCapture.service'
import { PeerlyPhoneListCaptureService } from './peerlyPhoneListCapture.service'
import { PeerlyPhoneListService } from './peerlyPhoneList.service'
import { PhoneListState } from '../peerly.types'
import { peerlyScrubCounts } from '../utils/peerlyScrubCounts.util'
import { VoterFileFilterService } from '@/voters/services/voterFileFilter.service'
import { WIN_SMS_HOLD_BILLING_FLAG } from '@/shared/util/winSmsHold.util'
import { FeaturesService } from '@/features/services/features.service'
import { VOTER_QUERY_TIMEOUT_ERROR_CODE } from '@/shared/constants/voterData.consts'

// Mirrors outreachMaterialization.service.ts's paging shape. Not shared as an
// export — each contacts-pipeline consumer keeps its own copy (see that
// file's SEGMENT_PAGE_SIZE for the sibling constant).
const SEGMENT_PAGE_SIZE = 1000
const MAX_PHONE_LIST_RECIPIENTS = 200_000

const CSV_HEADER_ROW = 'first_name,last_name,lead_phone,state,city,zip'

const isVoterQueryTimeout = (err: unknown): boolean => {
  if (!(err instanceof GatewayTimeoutException)) return false
  const response = err.getResponse()
  return (
    typeof response === 'object' &&
    response !== null &&
    'errorCode' in response &&
    response.errorCode === VOTER_QUERY_TIMEOUT_ERROR_CODE
  )
}

type PhoneListRecipient = { personId: string; phone: string }

// The validated request minus the list name — what both resolveFilterInput
// call sites (the live HTTP body, and a snapshot re-parsed off the build row)
// actually have in hand. Derived from the same schema both use, so a
// snapshot round-trip can never drift from the live request's shape.
type P2pPhoneListFilterInput = Omit<
  z.infer<typeof p2pPhoneListRequestSchema>,
  'name'
>

// A `building` row whose updatedAt is older than this is assumed abandoned
// (the job crashed, was OOM-killed, or its task stopped before it finished)
// and is reclaimed by the p2pPhoneListBuildStaleSweep schedule. A healthy run
// is never this stale however large its audience: buildPhoneList bumps
// updatedAt every BUILD_HEARTBEAT_RECIPIENTS while it resolves (a
// 200k-recipient resolution can run ~17 minutes at the slow end of prod's
// page times), and what follows resolution is bounded on its own — a 60s
// Peerly upload timeout (peerlyBaseConfig's PEERLY_UPLOAD_TIMEOUT_MS) and
// recordUpload's transaction timeout.
const P2P_PHONE_LIST_BUILD_STALE_MINUTES = 20
// ~10 pages, ~15-25s of resolution: far inside the stale window above, and
// rare enough that the extra writes don't matter.
const BUILD_HEARTBEAT_RECIPIENTS = 10_000
// How many times the reaper will re-queue a stuck build before giving up and
// marking it permanently failed. Bounds a build that fails the same way on
// every retry (e.g. a persistently broken filter) rather than re-queuing it
// forever.
const P2P_PHONE_LIST_BUILD_MAX_ATTEMPTS = 3
// A `processing` row untouched for this long is assumed stranded: the
// candidate's browser poll — which would otherwise stamp it `ready` — has
// stopped (the tab closed). Comfortably exceeds the browser poll interval so
// the finisher never races a live poll: a still-loading list under active
// poll keeps a fresh updatedAt (isLeadsLoadedStable writes each unstable
// read) and so stays out of the sweep until the browser gives up.
const P2P_PHONE_LIST_FINISH_STALE_MINUTES = 10
// Caps the Peerly reads one sweep issues (up to 2 per row), so a backlog of
// stranded rows can't make a single pass hammer the rate-limited vendor or
// overrun the cron cadence; the remainder are finished on the next pass,
// oldest first.
const P2P_PHONE_LIST_FINISH_BATCH_SIZE = 100
// Deploys the finisher runs on. dev as well as prod — unlike the robocall
// sweeps it moves no money and sends nothing, only advancing a build to
// `ready`, and the project's sendless dev validation needs it running on dev,
// which a strict prod-only guard would silently prevent. NOT an exclusion of
// `preview`: OTEL_SERVICE_ENVIRONMENT is `preview` on every PR-preview stack
// at once (~25), so an ungated vendor sweep would fire ~25 identical passes
// against one shared Peerly budget (docs/scheduled-jobs.md § Not prod-only).
// Fail-closed: an absent/unexpected value (local, vitest) isn't in the set, so
// it skips.
const P2P_PHONE_LIST_FINISH_DEPLOY_ENVIRONMENTS = new Set(['dev', 'prod'])

// Peerly needs state, city, and zip for geo-targeting; null fields
// produce blank CSV cells it counts as malformed leads. The people
// response is a cast, not a parse, so address itself can be absent.
const hasGeoTargetableAddress = (person: PhoneAudiencePerson) =>
  Boolean(
    person.address &&
    person.address.state &&
    person.address.city &&
    person.address.zip,
  )

@Injectable()
export class P2pPhoneListUploadService {
  constructor(
    private readonly contactsService: ContactsService,
    private readonly organizationsService: OrganizationsService,
    private readonly peerlyPhoneListService: PeerlyPhoneListService,
    private readonly peerlyPhoneListCapture: PeerlyPhoneListCaptureService,
    private readonly tcrComplianceService: CampaignTcrComplianceService,
    private readonly voterFileFilterService: VoterFileFilterService,
    private readonly contactInteractionTextService: ContactInteractionTextService,
    private readonly jobs: JobsService,
    // forwardRef: OutreachModule and PeerlyModule import each other, so the
    // capture provider is resolved through that cycle.
    @Inject(forwardRef(() => OutreachP2pSmsCaptureService))
    private readonly p2pSmsCapture: OutreachP2pSmsCaptureService,
    private readonly features: FeaturesService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(P2pPhoneListUploadService.name)
  }

  async uploadPhoneList(
    user: User,
    campaign: Campaign,
    request: P2pPhoneListRequestSchema,
  ): Promise<{ token: string | null; listName: string; buildId: string }> {
    const { name: listName, ...filterInput } = request

    // ENTRY: the requesting user always resolves here (an authenticated
    // upload request), so the async build — the whole reason hold-billing
    // exists (pay-before-ready needs a build that can still be running when
    // checkout happens) — is gated on the SAME managed flag, evaluated once,
    // right here.
    const asyncBuildEnabled = await this.features.isFeatureEnabled({
      user,
      feature: WIN_SMS_HOLD_BILLING_FLAG,
    })
    if (asyncBuildEnabled) {
      // Nothing is validated beyond the request's own shape (already done by
      // the controller's ZodValidationPipe) before the row exists — TCR
      // compliance, organization, filter resolution, opt-out scrub, CSV
      // generation, and the Peerly upload all move onto the queue, so a
      // setup problem (no TCR identity, a deleted filter) surfaces as a
      // `failed` build status rather than a synchronous 400. See
      // handleQueuedBuild.
      const build = await this.peerlyPhoneListCapture.createQueuedBuild({
        organizationSlug: campaign.organizationSlug,
        campaignId: campaign.id,
        voterFileFilterId: filterInput.voterFileFilterId ?? null,
        requestSnapshot: { ...request },
      })

      // AFTER the row commits (never queue before the thing the job will
      // look up exists). A failed send throws, so a request nothing will
      // ever build is never accepted.
      await this.enqueueBuild(build.id, 0)
      this.logger.debug(
        `P2P phone list build ${build.id} enqueued for campaign ${campaign.id}`,
      )
      return { token: null, listName, buildId: build.id }
    }

    // --- Synchronous (switch off) path — unchanged S2 behavior. ---
    const tcrCompliance = await this.tcrComplianceService.fetchByCampaignId(
      campaign.id,
    )
    if (!tcrCompliance || !tcrCompliance.peerlyIdentityId) {
      throw new BadRequestException(
        'TCR compliance record does not have a Peerly identity ID',
      )
    }

    const organization = await this.organizationsService.findFirst({
      where: { slug: campaign.organizationSlug },
    })
    if (!organization) {
      throw new BadRequestException('Organization not found for campaign')
    }

    // Texting is a Pro feature — PII exposure stays bounded by the Pro gate
    // (isProAccess, enforced inside findContactsForFilter below).
    // Product decision (Tomer, 2026-07-18): ENG-10741.
    const resolvedFilterInput = await this.resolveFilterInput(
      filterInput,
      campaign.organizationSlug,
    )
    if (resolvedFilterInput === null) {
      throw new BadRequestException('Voter file filter not found')
    }

    const excludePersonIds = await this.resolveOptOutScrub(
      campaign.organizationSlug,
    )

    // Created BEFORE the build so a build-status poller has a row to find
    // from the moment the request is accepted (`queued`, the schema
    // default) — everything above this line is request validation (bad
    // input 400s before any row exists); everything below is "the build",
    // and any throw in it must park this same row `failed` rather than
    // leave it orphaned.
    const build = await this.peerlyPhoneListCapture.createQueuedBuild({
      organizationSlug: campaign.organizationSlug,
      campaignId: campaign.id,
      voterFileFilterId: filterInput.voterFileFilterId ?? null,
      requestSnapshot: { ...request },
    })

    const token = await this.runBuild({
      buildId: build.id,
      campaignId: campaign.id,
      organization,
      peerlyIdentityId: tcrCompliance.peerlyIdentityId,
      listName,
      resolvedFilterInput,
      excludePersonIds,
      isInteractive: true,
    })

    return { token, listName, buildId: build.id }
  }

  // The p2pPhoneListBuild job's worker. Returns to complete the job; throws
  // to retry it. The claim CAS below (queued-only) makes a retry or a
  // reaper-driven re-send safe either way.
  async handleQueuedBuild(job: JobRun<{ buildId: string }>): Promise<void> {
    const { buildId } = job.data
    const claimed = await this.peerlyPhoneListCapture.claimForBuild(buildId)
    if (!claimed) {
      // Another job already owns this build, or it has already advanced past
      // `queued` (processing/ready/failed) — idempotent no-op.
      this.logger.info(
        { buildId },
        'p2pPhoneListBuild: claim missed (already owned or advanced); ' +
          'completing',
      )
      return
    }

    const build = await this.peerlyPhoneListCapture.findFirst({
      where: { id: buildId },
    })
    if (!build) {
      // Can't happen in the normal flow (the claim above just matched this
      // row by id) — but a retry racing a hard-delete elsewhere must not
      // fail the job.
      this.logger.error(
        { buildId },
        'p2pPhoneListBuild: claimed row vanished; completing',
      )
      return
    }

    const snapshot = p2pPhoneListRequestSchema.safeParse(build.requestSnapshot)
    if (!snapshot.success) {
      this.logger.error(
        { buildId, error: snapshot.error },
        'p2pPhoneListBuild: stored request snapshot missing or invalid',
      )
      await this.markBuildFailed(
        buildId,
        new BadRequestException('Missing or invalid build request'),
      )
      return
    }
    const { name: listName, ...filterInput } = snapshot.data

    const tcrCompliance = await this.tcrComplianceService.fetchByCampaignId(
      build.campaignId,
    )
    if (!tcrCompliance?.peerlyIdentityId) {
      await this.markBuildFailed(
        buildId,
        new BadRequestException(
          'TCR compliance record does not have a Peerly identity ID',
        ),
      )
      return
    }

    const organization = await this.organizationsService.findFirst({
      where: { slug: build.organizationSlug },
    })
    if (!organization) {
      await this.markBuildFailed(
        buildId,
        new BadRequestException('Organization not found for campaign'),
      )
      return
    }

    const resolvedFilterInput = await this.resolveFilterInput(
      filterInput,
      build.organizationSlug,
    )
    if (resolvedFilterInput === null) {
      await this.markBuildFailed(
        buildId,
        new BadRequestException('Voter file filter not found'),
      )
      return
    }

    const excludePersonIds = await this.resolveOptOutScrub(
      build.organizationSlug,
    )

    try {
      await this.runBuild({
        buildId,
        campaignId: build.campaignId,
        organization,
        peerlyIdentityId: tcrCompliance.peerlyIdentityId,
        listName,
        resolvedFilterInput,
        excludePersonIds,
        isInteractive: false,
        existingToken: build.token ?? undefined,
        signal: job.signal,
      })
    } catch (error) {
      if (error instanceof HttpException) {
        // Every permanent rejection has already moved the row off `building`
        // (markBuildFailed). A Peerly upload failure the vendor layer wrapped
        // as a 502 hasn't: the row is still `building`. The first is handed
        // back for an immediate retry, and one on the last attempt parks the
        // build now. Any other is left to the stale-building reaper, which
        // spaces attempts 20 minutes apart, so a short Peerly outage cannot
        // use up every attempt of a paid list in a few minutes.
        const row = await this.peerlyPhoneListCapture.findFirst({
          where: { id: buildId },
          select: { buildStatus: true, buildAttempts: true },
        })
        if (
          row?.buildStatus === PhoneListBuildStatus.building &&
          (row.buildAttempts <= 1 ||
            row.buildAttempts >= P2P_PHONE_LIST_BUILD_MAX_ATTEMPTS)
        ) {
          await this.reclaimStaleBuild(buildId, new Date())
        }
        return
      }
      // The signal also aborts when the attempt times out. That attempt is
      // spent, so its row is left `building` for the stale-building reaper,
      // as a transient fault's is: handed back `queued`, a last attempt's
      // timeout would leave it with no job to build it.
      if (job.signal.reason instanceof JobShutdownError) {
        // A deploy is stopping this task mid-resolution, before anything was
        // uploaded. JobsService puts this job back in its queue without
        // spending an attempt, so give the row back the same way: `queued`,
        // with this run's claim taken off its attempt count, for the
        // requeued job to claim on another task.
        await this.peerlyPhoneListCapture.releaseBuildingClaim(buildId)
        throw error
      }
      // Transient (people-db, S3, a Peerly 5xx/network, or anything
      // unclassified): rethrow so the job retries. The claim is single-owner
      // and queued-only, so a retry of this job lands on a `building` row and
      // completes; the actual rebuild is driven by the stale-building reaper
      // resetting the row back to `queued`.
      throw error
    }
  }

  // Stale-building reaper, the p2pPhoneListBuildStaleSweep schedule's
  // worker: a row claimed (queued -> building) by some job that never
  // finished gets re-queued, or parked `failed` once it has used up its
  // retry budget. Per-record CAS (reclaimStaleBuilding/failStaleBuilding):
  // a run retried after a partial pass, or racing an immediate hand-back,
  // can SELECT the same stale candidate, but only one CAS matches (the
  // other's `updatedAt < staleCutoff` predicate loses once the winner bumps
  // it), so a build is never re-queued twice for one attempt. Not fanned
  // out: each record's work is that CAS and one job send, and the
  // p2pPhoneListBuild job it sends is the per-build job.
  async sweepStaleBuilding(): Promise<void> {
    const staleCutoff = subMinutes(
      new Date(),
      P2P_PHONE_LIST_BUILD_STALE_MINUTES,
    )
    const candidates =
      await this.peerlyPhoneListCapture.findStaleBuilding(staleCutoff)

    for (const { id: buildId } of candidates) {
      try {
        await this.reclaimStaleBuild(buildId, staleCutoff)
      } catch (err) {
        // Per-record isolation: one build's failure must not abort
        // reclaiming the rest. The next sweep retries it.
        this.logger.error(
          { err, buildId },
          'p2pPhoneListBuild stale-building reclaim failed; continuing sweep',
        )
      }
    }
  }

  private async reclaimStaleBuild(
    buildId: string,
    staleCutoff: Date,
  ): Promise<void> {
    const row = await this.peerlyPhoneListCapture.findFirst({
      where: { id: buildId },
      select: { buildAttempts: true },
    })
    if (!row) return

    if (row.buildAttempts >= P2P_PHONE_LIST_BUILD_MAX_ATTEMPTS) {
      await this.peerlyPhoneListCapture.failStaleBuilding(
        buildId,
        staleCutoff,
        'Phone list build exceeded its retry limit',
      )
      return
    }

    const reclaimed = await this.peerlyPhoneListCapture.reclaimStaleBuilding(
      buildId,
      staleCutoff,
    )
    // count 0: another replica already reclaimed/failed it, or it advanced
    // (a healthy run finished between the SELECT and here) — not ours.
    if (!reclaimed) return

    try {
      await this.enqueueBuild(buildId, row.buildAttempts)
    } catch (err) {
      // Undo the reclaim so the row doesn't strand at `queued` with nothing
      // ever claiming it — the reaper only looks at `building` rows, so a
      // `queued` row with no job would otherwise sit forever.
      await this.peerlyPhoneListCapture.revertReclaimedBuilding(buildId)
      throw err
    }
  }

  // Server-side build finisher. Today a `processing` build only reaches
  // `ready` (stable leads_loaded + the numeric Peerly list id stamped) when
  // the candidate's browser polls the status route (p2p.controller.ts
  // resolveListStatus). If the tab closes mid-build nothing finishes it and
  // the list strands at `processing` forever. This sweep does the same Peerly
  // read + stamp headless.
  //
  // The p2pPhoneListFinishSweep schedule's worker. The stamp is a
  // single-owner CAS (stampPeerlyListId guards on peerlyListId IS NULL), so a
  // retried run and a concurrent browser poll both reading ACTIVE stamp
  // exactly once. Gated to the dev+prod deploys (not every preview stack)
  // because it reads a rate-limited vendor (Peerly); it runs on dev as well
  // as prod since it moves no money and sends nothing, and sendless dev
  // validation depends on it. process.env is read live so a test can stub
  // the gate. Not fanned out: a row Peerly cannot read yet is re-read next
  // pass and only logs, and the batch cap is what bounds the vendor reads.
  //
  // Selection is bounded by a stale-age floor and a batch cap (see the two
  // constants above) so the vendor reads stay bounded per pass. A row whose
  // Peerly list never cleanly resolves (never ACTIVE, or ACTIVE with no
  // list_id) is re-read each pass and left `processing` — the same end state
  // it already has today, and a terminal-failure path for it is intentionally
  // out of this slice's scope (which is producing `ready`), mirroring how the
  // stale-building reaper and this finisher stay separate concerns.
  async sweepUnfinishedBuilds(job: JobRun<ScheduleData>): Promise<void> {
    if (
      !P2P_PHONE_LIST_FINISH_DEPLOY_ENVIRONMENTS.has(
        process.env.OTEL_SERVICE_ENVIRONMENT ?? '',
      )
    ) {
      return
    }

    const staleCutoff = subMinutes(
      new Date(),
      P2P_PHONE_LIST_FINISH_STALE_MINUTES,
    )
    const candidates =
      await this.peerlyPhoneListCapture.findUnfinishedProcessing({
        staleCutoff,
        take: P2P_PHONE_LIST_FINISH_BATCH_SIZE,
      })

    for (const { id: buildId, token } of candidates) {
      if (!token) continue
      // Each build is finished on its own, so a run stopped by a deploy
      // leaves the rest for its retry.
      job.signal.throwIfAborted()
      try {
        await this.finishBuild(buildId, token)
      } catch (err) {
        // Per-record isolation: one build's Peerly failure must not abort
        // finishing the rest. The next sweep retries it.
        this.logger.error(
          { err, buildId },
          'p2pPhoneListBuild finish failed for a build; continuing sweep',
        )
      }
    }
  }

  // Headless counterpart to p2p.controller.ts resolveListStatus: poll Peerly,
  // and once the list is ACTIVE with a stable leads_loaded, stamp the numeric
  // list id + `ready`. A not-yet-ACTIVE or still-loading list is left
  // `processing` for a later pass (isLeadsLoadedStable records the reading so
  // the next pass can compare the same value twice). Reuses the same
  // capture-service helpers the browser route does rather than duplicating the
  // stability/stamp logic.
  private async finishBuild(buildId: string, token: string): Promise<void> {
    const statusResponse =
      await this.peerlyPhoneListService.checkPhoneListStatus(token)
    if (!statusResponse) return
    if (statusResponse.Data.list_state !== PhoneListState.ACTIVE) return

    const listId = statusResponse.Data.list_id
    if (!listId) {
      // ACTIVE with no list_id is the one shape the browser route 502s on;
      // here no caller is waiting, so log and leave it for the next pass.
      this.logger.warn(
        { buildId, token },
        'Peerly reported ACTIVE with no list_id; leaving build processing',
      )
      return
    }

    const details =
      await this.peerlyPhoneListService.getPhoneListDetails(listId)
    const stable = await this.peerlyPhoneListCapture.isLeadsLoadedStable({
      buildId,
      leadsLoaded: details.leads_loaded,
      leadsSupplied: details.leads_supplied,
    })
    if (!stable) return
    this.logger.info(
      { buildId, listId, ...peerlyScrubCounts(details) },
      'Peerly phone list ready',
    )

    // Single-owner CAS (peerlyListId IS NULL): a no-op if a browser poll or
    // another replica stamped it first.
    await this.peerlyPhoneListCapture.stampPeerlyListId(
      token,
      listId,
      details.leads_loaded,
    )

    // FINALIZE edge (b): the list is now `ready`. A p2p draft paid before this
    // build finished was not submitted to Peerly at the webhook (finalize
    // deferred on a null phoneListId); stamp its id onto the draft and submit it
    // now. Runs before the capture edge so the draft's phoneListId is stamped
    // before the capture half reads it. Self-gated + best-effort; the backstop
    // sweep retries on failure.
    try {
      await this.p2pSmsCapture.finalizeDraftsForReadyList(listId)
    } catch (err) {
      this.logger.error(
        { err, buildId, listId },
        'win sms pre-build finalize (build-ready edge) failed; backstop sweep will retry',
      )
    }

    // CAPTURE edge (b): the list is now `ready` with a stable count. If a Win
    // SMS hold is already `authorized` for it, capture it now (the backstop
    // sweep catches it otherwise). Self-gated on the flag, so inert until the
    // cutover. Best-effort — a capture failure must not abort the finisher,
    // which only advances builds to `ready`.
    try {
      await this.p2pSmsCapture.captureHoldsForReadyList(listId)
    } catch (err) {
      this.logger.error(
        { err, buildId, listId },
        'win sms capture (build-ready edge) failed; backstop sweep will retry',
      )
    }
  }

  // Grouped per build, so a build's own jobs serialize rather than racing
  // each other through the claim CAS. Keyed on the build and its attempt:
  // two sends for one attempt (a hand-back racing the reaper) make one job
  // while the first is still queued or running, and a genuine retry after a
  // prior attempt failed is a new key, so it is never collapsed into the old
  // one.
  async enqueueBuild(buildId: string, attempt: number): Promise<void> {
    await this.jobs.sendMany('p2pPhoneListBuild', [
      {
        data: { buildId },
        key: `${buildId}:attempt-${attempt}`,
        group: buildId,
      },
    ])
  }

  // The text's audience as buildPhoneList would load it, counted in the
  // warehouse rather than resolved: cell forced on, the opt-out scrub
  // excluded, and one per geo-targetable cell number. Peerly's own
  // suppression can still trim the uploaded list below this.
  async countPhoneList(
    campaign: Campaign,
    voterFileFilterId: number | undefined,
  ): Promise<number> {
    const resolvedFilterInput = await this.resolveFilterInput(
      { voterFileFilterId },
      campaign.organizationSlug,
    )
    if (resolvedFilterInput === null) {
      throw new BadRequestException('Voter file filter not found')
    }
    const organization = await this.organizationsService.findFirst({
      where: { slug: campaign.organizationSlug },
    })
    if (!organization) {
      throw new BadRequestException('Organization not found for campaign')
    }
    const [excludePersonIds, optedOutPhoneKeys] = await Promise.all([
      this.resolveOptOutScrub(organization.slug),
      this.resolveOptedOutPhoneKeys(organization.slug),
    ])
    const query = () =>
      this.contactsService.findContactsForFilter(
        { ...resolvedFilterInput, hasCellPhone: true },
        {
          resultsPerPage: 1,
          page: 1,
          distinctGeoTargetableCellPhone: true,
          excludeCellPhoneKeys: [...optedOutPhoneKeys],
        },
        organization,
        excludePersonIds,
      )

    // A 504 from the 10-second inline voter-read wait is usually queue time,
    // not a bad filter: the same read succeeds on immediate retry. Retry once,
    // then return the 504 so the user can narrow the audience or retry again.
    // A 502 (warehouse unreachable) and a 500 still fail immediately.
    for (let attempt = 1; ; attempt++) {
      try {
        const { pagination } = await query()
        return pagination.totalResults
      } catch (err) {
        if (!isVoterQueryTimeout(err)) throw err
        if (attempt < 2) continue
        throw err
      }
    }
  }

  // Resolves a persisted voterFileFilterId into the full saved-segment
  // criteria, inline fields overriding — mirroring how getListDetail resolves
  // a persisted filter. Without this the id would be captured while the list
  // silently ran against the whole district. Returns null (never throws) so
  // each caller decides how to surface "not found": a synchronous 400 before
  // any row exists on the sync path, a `failed` build after the row exists
  // on the async path.
  private async resolveFilterInput(
    filterInput: P2pPhoneListFilterInput,
    organizationSlug: string,
  ): Promise<ContactsFilterResolutionInput | null> {
    if (!filterInput.voterFileFilterId) return filterInput
    const filter =
      await this.voterFileFilterService.findByIdAndOrganizationSlug(
        filterInput.voterFileFilterId,
        organizationSlug,
      )
    if (!filter) return null
    return { ...filter, ...filterInput }
  }

  // The shared build+upload tail: resolve → CSV → Peerly upload → record.
  // Called from the synchronous request path (isInteractive: true) and from
  // the queued build handler (isInteractive: false, and possibly carrying
  // existingToken from a prior incomplete attempt).
  private async runBuild(params: {
    buildId: string
    campaignId: number
    organization: Organization
    peerlyIdentityId: string
    listName: string
    resolvedFilterInput: ContactsFilterResolutionInput
    excludePersonIds: Set<string>
    isInteractive: boolean
    existingToken?: string
    // The queued path's job signal; see buildPhoneList.
    signal?: AbortSignal
  }): Promise<string> {
    const {
      buildId,
      campaignId,
      organization,
      peerlyIdentityId,
      listName,
      resolvedFilterInput,
      excludePersonIds,
      isInteractive,
      existingToken,
      signal,
    } = params

    // HARD SEND CAP (Win SMS hold, team decision 2 — never oversend): the
    // uploaded list must not exceed what was billed, even if re-resolving the
    // filter here yields a larger audience than the pre-pay estimate. Caps the
    // recipients at the paid count the hold covers.
    //
    // ORDER-INDEPENDENT (slice D2b): the cap is persisted on the build at
    // checkout-session creation (resolveSendCapForBuild reads that
    // `sendCapTexts` field), which always precedes the completed payment — and
    // thus the payment-webhook hold link. So the cap is present here whether this
    // resolve runs before or after the hold link, closing the race where the
    // first async build pass beat the webhook and uploaded uncapped. The only
    // ordering with no persisted cap is a resolve that runs before the user even
    // reaches checkout (resolve-before-estimate); there the pre-pay estimate is a
    // genuine upper bound of this already-smaller resolve, so uncapped is safe.
    const sendCap = await this.p2pSmsCapture.resolveSendCapForBuild(buildId)

    let phoneList: {
      csvBuffer: Buffer
      recipients: PhoneListRecipient[]
      excludedDuplicatePhoneCount: number
    }
    try {
      phoneList = await this.buildPhoneList(
        buildId,
        resolvedFilterInput,
        organization,
        excludePersonIds,
        isInteractive,
        sendCap,
        signal,
      )
    } catch (error) {
      // The row's buildError mirrors whatever is ABOUT TO BE thrown to the
      // caller, never the raw caught `error` — that raw error can carry
      // vendor/internal detail (a people-api message, a stack-bearing
      // Error) this endpoint has never put in a client-facing response,
      // and a future poller reading buildError is still a client.
      if (error instanceof HttpException) {
        this.logger.warn(
          { error },
          `CSV generation rejected for campaign ${campaignId} (HttpException passthrough)`,
        )
        await this.markBuildFailed(buildId, error)
        throw error
      }
      this.logger.error(
        { error },
        `Failed to generate voter data for phone list, campaign ${campaignId}:`,
      )
      if (!isInteractive) {
        // Async path: an unclassified error here (people-db, network) is
        // TRANSIENT — rethrow raw so the job retries rather than parking a
        // build that would have succeeded on retry. The
        // synchronous path below keeps wrapping this as a 400 (unchanged).
        throw error
      }
      const buildError = new BadRequestException(
        'Failed to generate voter data for phone list',
      )
      await this.markBuildFailed(buildId, buildError)
      throw buildError
    }
    const { csvBuffer, recipients, excludedDuplicatePhoneCount } = phoneList
    if (recipients.length === 0) {
      const emptyAudienceError = new BadRequestException(
        'No contacts matched the filter with a valid phone number and ' +
          'complete address — narrow the filter or check your contact data.',
      )
      await this.markBuildFailed(buildId, emptyAudienceError)
      throw emptyAudienceError
    }

    let token: string
    if (existingToken) {
      // A redelivery after Peerly already accepted this exact list (stamped
      // by a prior attempt that didn't finish recordUpload) — never upload
      // it twice.
      token = existingToken
    } else {
      try {
        token = await this.peerlyPhoneListService.uploadPhoneList({
          listName,
          csvBuffer,
          identityId: peerlyIdentityId,
        })
      } catch (error) {
        this.logger.error(
          { error },
          `Failed to upload phone list to Peerly for campaign ${campaignId}:`,
        )
        if (!isInteractive && !(error instanceof BadRequestException)) {
          // Transient: a Peerly 5xx/network error, or anything the vendor
          // layer didn't classify as a 4xx/validation rejection. The sync
          // path below always wraps this as a 502 (unchanged).
          throw error
        }
        const buildError =
          error instanceof BadRequestException
            ? error
            : new BadGatewayException(
                'Failed to upload phone list to Peerly platform',
              )
        await this.markBuildFailed(buildId, buildError)
        throw buildError
      }

      // Stamped BEFORE the (slower) recipients write, so a crash between the
      // two leaves a `building` row that still carries proof Peerly already
      // has this exact list — the existingToken branch above is what reads
      // this back.
      await this.peerlyPhoneListCapture.stampBuildToken(buildId, token)
    }

    // Capture rows are only written once Peerly confirms it has the list.
    //
    // The reported count is the candidate opt-out set size, not a
    // post-composition truth: if this org's support-status "unknown"
    // notIn resolution is itself large, ContactsService may drop the
    // opt-out merge to stay under people-api's id-filter cap
    // (excludePersonIdsFromResolution) — logged loudly there, but this
    // count won't reflect it. Rare (both sets have to be near-cap at
    // once) and acceptable for the observability this column exists for.
    await this.peerlyPhoneListCapture.recordUpload({
      buildId,
      token,
      recipients,
      excludedOptedOutCount: excludePersonIds.size,
      excludedDuplicatePhoneCount,
    })

    this.logger.debug(
      `P2P phone list uploaded successfully for campaign ${campaignId}, token: ${token}, buildId: ${buildId}`,
    )

    return token
  }

  // Best-effort: a DB write failing here must not mask the build/upload
  // error the caller is about to see (that's the one that matters), so this
  // only logs on failure. Callers pass the exact error being thrown to the
  // HTTP caller — never a raw internal one — so `buildError` never carries
  // more detail than the response a client already gets today; truncated
  // regardless, since it's a status field a poller reads, not a log sink.
  private async markBuildFailed(
    buildId: string,
    error: unknown,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error)
    await this.peerlyPhoneListCapture
      .markBuildFailed(buildId, message.slice(0, 500))
      .catch((markError: Error) =>
        this.logger.error(
          { markError, buildId },
          'Failed to mark phone list build as failed; row left in a prior build state',
        ),
      )
  }

  private async buildPhoneList(
    buildId: string,
    filterInput: ContactsFilterResolutionInput,
    organization: Organization,
    excludePersonIds: Set<string>,
    isInteractive: boolean,
    // The Win SMS hold send cap: stop resolving recipients once this many have
    // been collected, so the uploaded list never exceeds the paid count. Null
    // applies no cap (flag off, or no hold authorized for this build yet).
    sendCap: number | null = null,
    // Checked between recipients on the queued path, so a deploy stops a
    // long resolution before anything is uploaded and the job hands the row
    // back for another task.
    signal?: AbortSignal,
  ): Promise<{
    csvBuffer: Buffer
    recipients: PhoneListRecipient[]
    excludedDuplicatePhoneCount: number
  }> {
    const recipients: PhoneListRecipient[] = []
    const rows = [CSV_HEADER_ROW]
    const optedOutPhoneKeys = await this.resolveOptedOutPhoneKeys(
      organization.slug,
    )

    const audience = resolveFilterAudience(this.contactsService, {
      filterInput,
      organization,
      dataset: await this.contactsService.resolvePeopleDataset(organization),
      excludePersonIds,
      pageSize: SEGMENT_PAGE_SIZE,
      maxRecipients: MAX_PHONE_LIST_RECIPIENTS,
      isEligible: hasGeoTargetableAddress,
      limitExceededMessage:
        `This list reaches over ` +
        `${MAX_PHONE_LIST_RECIPIENTS.toLocaleString('en-US')} people, which ` +
        `is more than one text can send to. Narrow your filters ` +
        `and try again.`,
      // Only the interactive (synchronous) path has an official sat in
      // front of it waiting for a token, so only it gets a clock. The
      // queued build has no deadline — it genuinely completes however long
      // it takes — and must skip the page-1 preflight cap too: that cap
      // refuses a filter it projects won't finish inside an HTTP gateway's
      // timeout, which is a regression (not a safety net) for a caller with
      // no gateway in front of it (see audienceResolution.util.ts's
      // `skipPreflightCap` doc).
      ...(isInteractive
        ? {
            // The cap alone did not bound one: 100,000 recipients is 100
            // pages and the gateway hangs up at ~120s, so a filter matching
            // ~82,000 passed every guard, died with no response, and then
            // finished anyway — uploading a phone list to Peerly 45.9s
            // after the browser had already shown a failure (INC-101).
            // Nothing deletes that list, and the retry it invites makes a
            // second one.
            timeBudgetMs: MAX_INTERACTIVE_RESOLUTION_MS,
            budgetExceededMessage: ({
              matchedCount,
              affordableCount,
            }: {
              matchedCount: number
              affordableCount: number
            }) =>
              `This filter matches ${matchedCount} contacts — too many to ` +
              `build a phone list while you wait (about ${affordableCount} ` +
              `right now). Narrow the filter and try again.`,
          }
        : { skipPreflightCap: true }),
    })

    let next = await audience.next()
    while (!next.done) {
      // SEND CAP: stop at the paid count so the uploaded list (and the Peerly
      // send that reads it) never exceeds what the hold authorized. A capped-down
      // send is fine — we charge the hold and send the hold's worth.
      if (sendCap !== null && recipients.length >= sendCap) break
      signal?.throwIfAborted()
      const person = next.value
      const phoneKey = phoneDigitsKey(person.cellPhone)
      if (phoneKey !== null && optedOutPhoneKeys.has(phoneKey)) {
        next = await audience.next()
        continue
      }
      recipients.push({ personId: person.id, phone: person.cellPhone })
      if (recipients.length % BUILD_HEARTBEAT_RECIPIENTS === 0) {
        await this.peerlyPhoneListCapture.touchBuilding(buildId)
      }
      rows.push(
        [
          person.firstName,
          person.lastName,
          person.cellPhone,
          person.address.state,
          person.address.city,
          person.address.zip,
        ]
          .map(csvEscape)
          .join(','),
      )
      next = await audience.next()
    }

    return {
      csvBuffer: Buffer.from(rows.join('\n') + '\n', 'utf-8'),
      recipients,
      // The duplicate-phone tally is only available from the generator's return
      // value, which requires exhausting it. A cap-truncated build breaks early,
      // so that observability count is reported as 0 rather than a partial tally.
      excludedDuplicatePhoneCount: next.done
        ? next.value.excludedDuplicatePhoneCount
        : 0,
    }
  }

  // A STOP applies to the number, so another voter record on an opted-out
  // number is left off the list too.
  private async resolveOptedOutPhoneKeys(
    organizationSlug: string,
  ): Promise<Set<string>> {
    const phones =
      await this.contactInteractionTextService.findOptedOutPhones(
        organizationSlug,
      )
    return new Set(phones.flatMap((phone) => phoneDigitsKey(phone) ?? []))
  }

  // ENG-10800: a person who opted out of a past text/p2p send in this org
  // must not land on the next phone list — the inbound sweep records the
  // opt-out but nothing consumed it at send time before this. The scrub is
  // best-effort against people-api's id-filter cap: an org with more
  // opt-outs than the cap must still be able to send, so a set that large
  // skips the scrub (logged loudly) rather than 400ing the send.
  private async resolveOptOutScrub(
    organizationSlug: string,
  ): Promise<Set<string>> {
    const optedOutIds =
      await this.contactInteractionTextService.findOptedOutPersonIds(
        organizationSlug,
      )
    if (optedOutIds.length === 0) return new Set()
    if (optedOutIds.length > MAX_RESOLVED_ID_SET_SIZE) {
      this.logger.warn(
        { organizationSlug, optedOutCount: optedOutIds.length },
        'Opt-out scrub set exceeds the people-api id-filter cap — skipping ' +
          'the scrub for this phone-list build rather than blocking the send',
      )
      return new Set()
    }
    return new Set(optedOutIds)
  }
}
