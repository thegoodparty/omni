import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common'
import { SmsComplianceWindow } from '@goodparty_org/contracts'
import { isAxiosError } from 'axios'
import { CampaignsService } from 'src/campaigns/services/campaigns.service'
import {
  SMS_COMPLIANCE_CUTOFF_ERROR_CODE,
  smsComplianceWindow,
} from 'src/campaigns/util/eligibility.util'
import {
  ContactsFilterResolutionInput,
  ContactsService,
} from 'src/contacts/services/contacts.service'
import { MAX_AUDIENCE_RECIPIENTS } from 'src/contacts/utils/audienceResolution.util'
import { OrganizationsService } from 'src/organizations/services/organizations.service'
import { PurchaseHandler } from 'src/payments/purchase.types'
import { outreachPaymentDescription } from 'src/payments/util/outreachPaymentDescription.util'
import { FREE_TEXTS_OFFER } from 'src/shared/constants/freeTextsOffer'
import {
  calcTextAmountInCents,
  maxTextsForAmountInCents,
} from 'src/shared/util/textPricing.util'
import { PeerlyPhoneListCaptureService } from 'src/vendors/peerly/services/peerlyPhoneListCapture.service'
import { PeerlyPhoneListService } from 'src/vendors/peerly/services/peerlyPhoneList.service'
import { p2pPhoneListRequestSchema } from 'src/vendors/peerly/schemas/p2pPhoneListRequest.schema'
import { VoterFileFilterService } from 'src/voters/services/voterFileFilter.service'
import { WIN_SMS_HOLD_MIN_CENTS } from 'src/shared/util/winSmsHold.util'
import { z } from 'zod'
import {
  OutreachStatus,
  OutreachType,
  PeerlyPhoneList,
  PhoneListBuildStatus,
} from '../../generated/prisma'
import { OutreachPurchaseMetadata } from '../types/outreach.types'
import { OutreachService } from './outreach.service'
import { OutreachP2pSmsHoldService } from './outreachP2pSmsHold.service'
import { OutreachP2pSmsCaptureService } from './outreachP2pSmsCapture.service'
import { PinoLogger } from 'nestjs-pino'
import { StripeService } from 'src/vendors/stripe/services/stripe.service'
import { OutreachCreditsService } from 'src/outreachCredits/services/outreachCredits.service'

// Stripe hands metadata values back as strings.
const P2pDraftIdSchema = z.coerce.number().int().positive()

type P2pDraftAudience = {
  phoneListId: number | null
  voterFileFilterId: number | null
}

@Injectable()
export class OutreachPurchaseHandlerService implements PurchaseHandler<OutreachPurchaseMetadata> {
  constructor(
    private readonly campaignsService: CampaignsService,
    private readonly outreachService: OutreachService,
    private readonly peerlyPhoneListService: PeerlyPhoneListService,
    private readonly peerlyPhoneListCapture: PeerlyPhoneListCaptureService,
    private readonly contactsService: ContactsService,
    private readonly organizationsService: OrganizationsService,
    private readonly voterFileFilterService: VoterFileFilterService,
    private readonly p2pSmsHold: OutreachP2pSmsHoldService,
    private readonly p2pSmsCapture: OutreachP2pSmsCaptureService,
    private readonly credits: OutreachCreditsService,
    private readonly stripe: StripeService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OutreachPurchaseHandlerService.name)
  }

  async validatePurchase({
    contactCount,
    outreachType,
    campaignId,
  }: OutreachPurchaseMetadata): Promise<void> {
    // p2p is priced off the draft's own list, where a Peerly-confirmed 0 is a
    // valid $0 send. Only types priced off the request's count need one here.
    if (outreachType !== 'p2p' && !contactCount) {
      throw new BadRequestException('contactCount is required')
    }

    // Win text purchases always carry a campaign (Serve texts use
    // SERVE_TEXT). An organization without one has no general election date,
    // which the SMS cutoff rule reads as open, so there is nothing to check.
    if (!campaignId) {
      return
    }
    const campaign = await this.campaignsService.findUnique({
      where: { id: campaignId },
      include: {
        tcrCompliance: {
          select: {
            kickoffSentAt: true,
            internalTestingAt: true,
            peerlyIdentityId: true,
          },
        },
      },
    })
    const { smsCompliance } = smsComplianceWindow({
      electionDate: campaign?.details?.electionDate,
      tcrCompliance: campaign?.tcrCompliance ?? null,
      now: new Date(),
    })
    if (smsCompliance === SmsComplianceWindow.closed) {
      throw new ConflictException({
        message:
          'Texting is closed for this race because it is too close to ' +
          'the general election to finish verification.',
        errorCode: SMS_COMPLIANCE_CUTOFF_ERROR_CODE,
      })
    }
  }

  async calculateAmount({
    contactCount,
    campaignId,
    outreachType,
    outreachId,
    phoneListBuildId,
    winSmsHoldBillingEnabled,
  }: OutreachPurchaseMetadata): Promise<number> {
    if (outreachType !== 'p2p') {
      return calcTextAmountInCents(contactCount)
    }

    // A p2p draft always belongs to a campaign, so a p2p purchase with none is
    // a client-supplied contradiction — reject it rather than reading a draft
    // or a phone list unscoped.
    if (!campaignId) {
      throw new BadRequestException(
        'A campaign is required to bill a p2p purchase',
      )
    }

    const draft = await this.findPayableDraft(outreachId, campaignId)

    // Win SMS hold billing: the checkout places an authorization HOLD on the
    // UNDISCOUNTED amount, so a later capture (slice C1) can apply the
    // free-texts discount and never exceed the hold even if the campaign's
    // eligibility changes between hold and capture. Sub-50c is below Stripe's
    // authorization floor, so it is forgiven (amount 0 -> the free path, no
    // hold placed) rather than blocking checkout for a tiny campaign.
    //
    // winSmsHoldBillingEnabled is resolved ONCE by PurchaseService at entry
    // (for the paying user) and passed in — never read live here, so this
    // can't disagree with the manual-capture decision the SAME request made
    // for the Stripe session.
    //
    // PAY-BEFORE-BUILD (slice D2a): when the Peerly list is NOT yet built there
    // is no final leads_loaded to bill against, so the hold is sourced from the
    // pre-pay match-count estimate (getListDetail reachability.sms) — a true
    // upper bound of the eventual leads_loaded — instead. Once the build is
    // ready the current leads_loaded basis (resolveBilledContactCount) is used
    // unchanged. Capture (C1) clamps to the authorized hold, so an estimate
    // >= leads_loaded means capture is never clamped down.
    if (winSmsHoldBillingEnabled) {
      return this.resolveWinSmsHoldAmount(
        draft,
        phoneListBuildId,
        campaignId,
        contactCount,
      )
    }

    const billedContactCount = await this.resolveBilledContactCount(
      draft,
      campaignId,
      contactCount,
    )

    const hasOffer =
      await this.campaignsService.checkFreeTextsEligibility(campaignId)

    if (hasOffer) {
      const discountedContactCount = Math.max(
        0,
        billedContactCount - FREE_TEXTS_OFFER.COUNT,
      )
      const discountedAmount = calcTextAmountInCents(discountedContactCount)
      // A send just over the free allowance leaves a remainder of a few
      // cents (5,001-5,014 contacts) — non-zero but under Stripe's 50c
      // minimum, so createCheckoutSession's session is rejected and the
      // candidate can't submit. Forgive it the same way the hold path does
      // (amount 0 -> the free path) rather than block a free-texts send.
      const finalAmount =
        discountedAmount < WIN_SMS_HOLD_MIN_CENTS ? 0 : discountedAmount

      this.logger.info(
        `Campaign ${campaignId}: applying free texts discount (${billedContactCount} contacts, ${discountedContactCount} billable, amount: ${finalAmount})`,
      )

      return finalAmount
    }

    const undiscounted = calcTextAmountInCents(billedContactCount)
    if (
      !(await this.campaignsService.isPerCampaignPricingEnabled(campaignId))
    ) {
      return undiscounted
    }

    // Plan credit comes off the same way free texts do. A remainder under
    // Stripe's 50c minimum is forgiven so the send never mints a session
    // Stripe would reject.
    const creditCents = await this.reservableCreditCents(
      campaignId,
      undiscounted,
    )
    const remainder = undiscounted - creditCents
    return remainder < WIN_SMS_HOLD_MIN_CENTS && creditCents > 0 ? 0 : remainder
  }

  // The texts this checkout pays for. A hold covers exactly the texts its
  // amount buys (the same count the send cap is set to); otherwise it is the
  // send's whole count, free texts and credit included.
  async getProductName(
    metadata: OutreachPurchaseMetadata,
    amountInCents: number,
  ): Promise<string> {
    const { contactCount, campaignId, outreachType, outreachId } = metadata
    const count =
      outreachType !== 'p2p'
        ? contactCount
        : metadata.winSmsHoldBillingEnabled
          ? maxTextsForAmountInCents(amountInCents)
          : campaignId
            ? await this.resolveBilledContactCount(
                await this.findPayableDraft(outreachId, campaignId),
                campaignId,
                contactCount,
              )
            : contactCount
    return outreachPaymentDescription('text', count)
  }

  // What reserve() would take for this send: min(balance, estimate), and
  // nothing once the plan has ended.
  private async reservableCreditCents(
    campaignId: number,
    estimateCents: number,
  ): Promise<number> {
    const campaign = await this.campaignsService.findUnique({
      where: { id: campaignId },
      select: { outreachCreditCents: true, planEndedAt: true },
    })
    if (!campaign || campaign.planEndedAt) {
      return 0
    }
    return Math.min(campaign.outreachCreditCents, estimateCents)
  }

  // The full, undiscounted cost of a draft's send, the estimate credit is
  // reserved against, read off what checkout already stamped on the build so
  // the webhook recomputes nothing live: the hold's send cap (hold checkouts,
  // pre-build or ready), else the count the ready build went ready with, else
  // billing's own count. A pre-build send with no cap reserves nothing and
  // the card pays in full.
  private async estimateUndiscountedCents(
    build: PeerlyPhoneList | null,
    campaignId: number,
  ): Promise<number> {
    if (!build || build.buildStatus === PhoneListBuildStatus.failed) {
      return 0
    }
    if (build.sendCapTexts !== null) {
      return calcTextAmountInCents(build.sendCapTexts)
    }
    if (build.buildStatus !== PhoneListBuildStatus.ready) {
      return 0
    }
    const count =
      build.leadsLoaded ??
      (await this.billedCountFromCapturedList(build, 0, campaignId))
    return calcTextAmountInCents(count)
  }

  // The Win SMS hold amount (cents) for a p2p checkout. One build-row lookup
  // drives both branches:
  //  - READY build: bill the current server-derived leads_loaded (the unchanged
  //    B1 basis) — see resolveReadyHoldAmount for the free-texts/forgiveness
  //    rules.
  //  - PRE-BUILD (slice D2a): no final leads_loaded yet, so source the hold from
  //    the pre-pay match-count estimate — see resolvePreBuildHoldAmount. This
  //    estimate is ALWAYS undiscounted (the free-texts offer is never consulted
  //    pre-build, see resolvePreBuildHoldAmount's zero-amount guard): a covered
  //    send that isn't yet ready must wait rather than take the free path,
  //    because a free send places no hold/link for the build-ready recovery
  //    edge to find. The webapp mirrors this — it defers creating the draft
  //    (and so the checkout) for a free-texts-covered send until the build is
  //    ready, so FE and BE can never disagree pre-build.
  private async resolveWinSmsHoldAmount(
    draft: P2pDraftAudience,
    phoneListBuildId: string | undefined,
    campaignId: number,
    clientContactCount: number,
  ): Promise<number> {
    const build = await this.findDraftBuild(draft, phoneListBuildId, campaignId)
    if (!build) {
      throw new BadRequestException('No phone list found for this purchase')
    }

    // A FAILED build never reaches `ready`, so no build-ready edge would ever
    // finalize or capture a hold placed on it — the hold would strand (reserved,
    // shows Scheduled, silently released with no send). Refuse checkout; the list
    // must be rebuilt first. Only an in-progress build (queued/building/
    // processing) takes the pre-build estimate path.
    if (build.buildStatus === PhoneListBuildStatus.failed) {
      throw new BadRequestException(
        'This phone list failed to build — rebuild it before paying',
      )
    }

    let amount: number
    if (build.buildStatus !== PhoneListBuildStatus.ready) {
      amount = await this.resolvePreBuildHoldAmount(build)
    } else {
      const builtContactCount = await this.billedCountFromCapturedList(
        build,
        clientContactCount,
        campaignId,
      )
      amount = await this.resolveReadyHoldAmount(builtContactCount, campaignId)
    }

    // HARD send cap (slice D2b — never oversend): persist the paid text count
    // this hold covers onto the build NOW, at session-creation, so the async
    // build-upload caps to it even when its resolve runs before the payment
    // webhook links the hold (the race D2a's satellite-link cap could not
    // close). The paid session's amount equals the authorized hold, so this
    // value is exactly `maxTextsForAmountInCents(authorizedAmountInCents)`. Only
    // a real hold (amount > 0) caps — a forgiven/free amount places no hold and
    // sends nothing to cap (and a pre-build $0 is refused upstream anyway).
    //
    // Awaited, fail-closed on purpose: if the cap cannot be persisted, checkout
    // is blocked rather than letting a hold be authorized with no cap in place —
    // the safe posture for the money gate this slice exists to guarantee.
    if (amount > 0) {
      await this.peerlyPhoneListCapture.persistSendCap(
        build.id,
        maxTextsForAmountInCents(amount),
      )
    }
    return amount
  }

  // The READY-build hold amount (cents): the same free-texts rule the non-hold
  // path applies, so a send the offer fully covers is $0 — the free path, no
  // hold — exactly like non-hold billing. PROD BUG this fixes: before this
  // check existed, a fully-covered send still priced the undiscounted amount
  // here, so the client (which shows "Free" the same way the non-hold path
  // would) called complete-free-purchase and the server's nonzero amount threw
  // its "only allowed for zero-amount purchases" 400 — the candidate could
  // never send. A send the offer only PARTIALLY covers still holds the full
  // UNDISCOUNTED count (unchanged): the discount is applied at capture
  // (OutreachP2pSms.freeTextsApplied), clamped to this hold, never exceeding
  // it.
  private async resolveReadyHoldAmount(
    builtContactCount: number,
    campaignId: number,
  ): Promise<number> {
    const hasOffer =
      await this.campaignsService.checkFreeTextsEligibility(campaignId)
    if (hasOffer && builtContactCount <= FREE_TEXTS_OFFER.COUNT) {
      return 0
    }

    const undiscounted = calcTextAmountInCents(builtContactCount)
    return undiscounted < WIN_SMS_HOLD_MIN_CENTS ? 0 : undiscounted
  }

  // The pre-build hold amount: the has-cell match count of the EXACT filter the
  // build will resolve, priced undiscounted.
  //
  // UPPER-BOUND PROOF (money-safety): the build resolves the request snapshot
  // MERGED over the saved filter (resolveFilterInput: `{ ...savedFilter,
  // ...snapshotFilterInput }`) with hasCellPhone forced, then subtracts
  // (incomplete address, duplicate phones, org opt-outs) and Peerly runs its DNC
  // scrub. This estimate counts that SAME merged filter with hasCellPhone forced
  // (and WITHOUT the opt-out subtraction, so it is if anything larger) — so it is
  // provably >= the eventual leads_loaded regardless of what the client round-
  // trips. Pricing off the saved filter ALONE would break the bound: the FE
  // round-trips the whole row, and a saved narrowing (e.g. `search`) that the
  // snapshot overrides to null (search is nullish) would make the build resolve a
  // WIDER audience than a saved-filter-only count saw.
  private async resolvePreBuildHoldAmount(build: {
    organizationSlug: string
    requestSnapshot: unknown
  }): Promise<number> {
    const mergedFilter = await this.resolveBuildMergedFilter(build)

    const matchCount = await this.countSmsReachable(
      mergedFilter,
      build.organizationSlug,
    )

    // OVER THE BUILD LIMIT (conservative, fail-closed): the async build caps on
    // RESOLVED recipients (matchCount minus incomplete-address/duplicate/opt-out
    // rows), not this matched has-cell count, so matchCount is an UPPER bound of
    // what the build would resolve. Refusing when it exceeds the cap can turn away
    // a filter the build could still complete (matched over the cap but resolving
    // under it) — the safe error: it never places a hold on a filter whose build
    // would overrun the cap and strand it. A precise check would need the full
    // resolution, which is the build's job, not the estimate's.
    if (matchCount > MAX_AUDIENCE_RECIPIENTS) {
      throw new BadRequestException(
        `This list reaches over ${MAX_AUDIENCE_RECIPIENTS.toLocaleString(
          'en-US',
        )} people, which is more than one text campaign can send to. ` +
          'Narrow your filters and try again.',
      )
    }

    const estimate = calcTextAmountInCents(matchCount)

    // ZERO-AMOUNT PRE-BUILD GUARD: a $0 send places no hold and seeds no
    // satellite link, so R1's build-ready recovery edges (which find a paid
    // pre-build draft through that link) could never find it — it would strand
    // unsent. Refuse it; it must wait for the build, where the ready-path
    // finalize has a phoneListId and cannot strand. A sub-50c estimate reads as
    // $0 (below Stripe's auth floor), the same forgiveness the ready path applies.
    if (estimate < WIN_SMS_HOLD_MIN_CENTS) {
      throw new BadRequestException(
        'This text send is free — wait for the list to finish building, then ' +
          'schedule it.',
      )
    }
    return estimate
  }

  // Rebuilds the EXACT filter the queued build will resolve, from the build's own
  // stored request snapshot — mirroring P2pPhoneListUploadService.resolveFilterInput
  // (`{ ...savedFilter, ...snapshotFilterInput }`) so the estimate and the build
  // can never diverge. Fail-closed: an absent/invalid snapshot (the async build
  // itself would reject it and park `failed`) and a missing saved list both throw
  // rather than estimating off a different filter. A SAVED voter list is required
  // (the pre-build flow is saved-list based) so the estimate is never the whole
  // district's has-cell count.
  private async resolveBuildMergedFilter(build: {
    organizationSlug: string
    requestSnapshot: unknown
  }): Promise<ContactsFilterResolutionInput> {
    const parsed = p2pPhoneListRequestSchema.safeParse(build.requestSnapshot)
    if (!parsed.success) {
      throw new BadRequestException(
        'The phone list build request is missing or invalid; cannot estimate',
      )
    }
    const { name: _name, ...filterInput } = parsed.data
    if (!filterInput.voterFileFilterId) {
      throw new BadRequestException(
        'A saved voter list is required to pay before the phone list is built',
      )
    }
    const filter =
      await this.voterFileFilterService.findByIdAndOrganizationSlug(
        filterInput.voterFileFilterId,
        build.organizationSlug,
      )
    if (!filter) {
      throw new BadRequestException('Voter list not found for this purchase')
    }
    // EXACTLY the build's merge order — snapshot fields override the saved row.
    return { ...filter, ...filterInput }
  }

  // Counts the has-cell-phone set of a resolved filter the SAME way the build
  // does: findContactsForFilter with hasCellPhone forced, read as the page-1
  // total. This is the build's own matched count (resolveFilterAudience forces
  // the same constraint and pages off the same total); the build then only
  // subtracts from it, so this is a true upper bound of leads_loaded. The opt-out
  // scrub is deliberately NOT applied here — omitting it can only make the count
  // larger, which keeps the bound. Money code: a missing org fails closed.
  private async countSmsReachable(
    mergedFilter: ContactsFilterResolutionInput,
    organizationSlug: string,
  ): Promise<number> {
    const organization = await this.organizationsService.findFirst({
      where: { slug: organizationSlug },
    })
    if (!organization) {
      throw new BadRequestException('Organization not found for this purchase')
    }
    const { pagination } = await this.contactsService.findContactsForFilter(
      { ...mergedFilter, hasCellPhone: true },
      { resultsPerPage: 1, page: 1 },
      organization,
    )
    return pagination.totalResults
  }

  // p2p purchases bill the list the DRAFT sends to, never a count or list
  // handle from the checkout metadata, which the client controls. The send
  // goes to `Outreach.phoneListId`, so that is the list priced here; pricing
  // any other list would let the billed and the sent audience differ.
  // Preference order within that list: Peerly's own leads_loaded (the vendor's
  // count of what actually got uploaded), falling back to the captured
  // recipient rows if Peerly can't be reached. Either source missing entirely
  // means there's nothing to bill against, so this throws before the caller
  // ever calls Stripe.
  //
  // This does a live Peerly fetch on every call, so PurchaseService's
  // free-purchase recheck (a second calculateAmount call before granting a
  // $0 purchase) can see a different leads_loaded than the one that produced
  // the original $0 checkout session, and reject a since-legitimate purchase
  // rather than risk under-billing. That's the same tradeoff
  // DomainsService.calculateAmount already accepts (it re-fetches live
  // vendor pricing on every call) — failing the recheck closed on drift, not
  // trusting a stale amount, is intentional here too.
  private async resolveBilledContactCount(
    draft: P2pDraftAudience,
    campaignId: number,
    clientContactCount: number,
  ): Promise<number> {
    // Flag off, a draft is only ever created against a built list, so one
    // with no list id has nothing it could be sent to and is refused rather
    // than priced off a list the checkout names.
    if (draft.phoneListId === null) {
      throw new BadRequestException(
        'The outreach draft has no phone list to bill',
      )
    }
    const capturedList = await this.findDraftBuild(draft, undefined, campaignId)
    if (!capturedList) {
      throw new BadRequestException('No phone list found for this purchase')
    }

    return this.billedCountFromCapturedList(
      capturedList,
      clientContactCount,
      campaignId,
    )
  }

  // The p2p draft this checkout pays for, scoped to the server-validated
  // campaign. Only an unpaid draft is priced: once finalize has claimed it
  // there is nothing left to buy, and minting a session for it (a client retry
  // of a timed-out create, say) would charge again for a send already
  // scheduled. The zero-amount recheck runs before finalize, so it still reads
  // the draft at pending_payment.
  private async findPayableDraft(
    outreachId: number | undefined,
    campaignId: number,
  ): Promise<P2pDraftAudience> {
    const draftId = P2pDraftIdSchema.safeParse(outreachId)
    if (!draftId.success) {
      throw new BadRequestException(
        'An outreach draft is required to bill a p2p purchase',
      )
    }
    const draft = await this.outreachService.findFirst({
      where: {
        id: draftId.data,
        campaignId,
        outreachType: OutreachType.p2p,
        status: OutreachStatus.pending_payment,
      },
      select: { phoneListId: true, voterFileFilterId: true },
    })
    if (!draft) {
      throw new BadRequestException('No outreach draft found for this purchase')
    }
    return draft
  }

  // The PeerlyPhoneList a p2p draft sends to, which is the only list it may be
  // billed, capped, or linked against. Every lookup is scoped to the
  // server-validated campaign.
  //
  // A draft that names its Peerly list (`Outreach.phoneListId`) resolves to
  // that list, whatever the checkout names. A draft paid before its build
  // finished names no list yet: the build-ready edge later stamps it from the
  // build this hold is linked to, so that build is what it sends to and what
  // is billed. The checkout's build id is the only handle to it, so it is held
  // to the draft's own saved voter list as well as the campaign.
  private async findDraftBuild(
    draft: P2pDraftAudience,
    phoneListBuildId: string | undefined,
    campaignId: number,
  ): Promise<PeerlyPhoneList | null> {
    if (draft.phoneListId !== null) {
      return this.peerlyPhoneListCapture.findFirst({
        where: { peerlyListId: draft.phoneListId, campaignId },
      })
    }
    if (!phoneListBuildId || draft.voterFileFilterId === null) return null
    return this.peerlyPhoneListCapture.findFirst({
      where: {
        id: phoneListBuildId,
        campaignId,
        voterFileFilterId: draft.voterFileFilterId,
      },
    })
  }

  // The server-derived billable count for a captured list the caller already
  // fetched: Peerly's own leads_loaded (the vendor's count of what got
  // uploaded), falling back to the captured recipient rows when Peerly can't be
  // reached. Split out of resolveBilledContactCount so the Win SMS hold path can
  // reuse the SAME build row it looked up to decide ready-vs-pre-build, rather
  // than hitting the DB a second time.
  private async billedCountFromCapturedList(
    capturedList: {
      id: string
      peerlyListId: number | null
      token: string | null
    },
    clientContactCount: number,
    campaignId: number,
  ): Promise<number> {
    // The list's OWN token is what Peerly's status route is keyed on. A
    // `ready` build always carries a token (stamped at upload before ready); a
    // tokenless row here is a data anomaly we refuse rather than bill off the
    // pre-scrub captured rows.
    const phoneListToken = capturedList.token
    if (!phoneListToken) {
      throw new BadRequestException('No phone list found for this purchase')
    }
    const peerlyLeadsLoaded = await this.fetchLeadsLoadedFromPeerly(
      phoneListToken,
      capturedList.peerlyListId,
    )
    const serverContactCount =
      peerlyLeadsLoaded ??
      (await this.peerlyPhoneListCapture.countRecipients(capturedList.id))

    // A Peerly-confirmed 0 (e.g. every contact scrubbed to DNC) is a valid
    // answer and must bill $0, not fail — only reject when neither Peerly
    // nor the captured rows produced any count at all.
    if (peerlyLeadsLoaded === null && !serverContactCount) {
      throw new BadRequestException(
        'No billable contacts found for this purchase',
      )
    }

    if (serverContactCount !== clientContactCount) {
      this.logger.warn(
        { campaignId, phoneListToken, clientContactCount, serverContactCount },
        'p2p contactCount mismatch between client and server; billing the server-derived count',
      )
    }

    return serverContactCount
  }

  // checkPhoneListStatus/getPhoneListDetails re-throw a non-2xx Peerly
  // response as BadGatewayException with the original axios error as
  // `cause` (PeerlyErrorHandlingService.handleApiError). A 4xx means Peerly
  // understood the request and refused it — there's no reason to expect a
  // retry would fix it, and billing off the pre-scrub captured rows in that
  // state risks the same overbill this file exists to prevent. A 5xx or
  // network failure carries no such signal, so the reasonable-estimate
  // fallback still applies there.
  private isPeerlyClientError(error: unknown): boolean {
    const cause = error instanceof Error ? error.cause : undefined
    const status = isAxiosError(cause) ? cause.response?.status : undefined
    return status !== undefined && status >= 400 && status < 500
  }

  // Returns null (rather than throwing) on a genuine fetch failure so the
  // caller can fall back to the captured recipient count. A still-processing
  // list is different: `checkPhoneListStatus` resolves null (not a thrown
  // error) specifically for that case, and falling back there would bill the
  // pre-scrub captured rows before Peerly's DNC scrub has run — an overbill,
  // not a degraded-but-reasonable estimate. Reject instead so the client
  // retries once the list goes active.
  private async fetchLeadsLoadedFromPeerly(
    phoneListToken: string,
    capturedListId: number | null,
  ): Promise<number | null> {
    let status
    try {
      status =
        await this.peerlyPhoneListService.checkPhoneListStatus(phoneListToken)
    } catch (error) {
      if (this.isPeerlyClientError(error)) {
        throw new BadRequestException(
          'Peerly rejected the phone list request; the purchase cannot proceed',
        )
      }
      this.logger.warn(
        { error, phoneListToken },
        'Failed to fetch leads_loaded from Peerly; falling back to captured recipient count',
      )
      return null
    }

    if (status === null) {
      throw new BadRequestException(
        'Phone list is still being processed by Peerly; try again shortly',
      )
    }

    // `list_id` is Zod-optional, so a successfully-parsed status response can
    // still omit it (not yet assigned, or a Peerly inconsistency). Fall back
    // to the DB's own peerlyListId — stamped durably once by an earlier
    // successful poll — before treating this as unresolved; either way,
    // falling back further to captured rows would hit the same pre-scrub
    // overbill the null-status check above exists to prevent.
    const listId = status.Data.list_id ?? capturedListId
    if (listId === null) {
      throw new BadRequestException(
        'Phone list has no list_id yet; try again shortly',
      )
    }

    try {
      return (await this.peerlyPhoneListService.getPhoneListDetails(listId))
        .leads_loaded
    } catch (error) {
      if (this.isPeerlyClientError(error)) {
        throw new BadRequestException(
          'Peerly rejected the phone list details request; the purchase cannot proceed',
        )
      }
      this.logger.warn(
        { error, phoneListToken },
        'Failed to fetch leads_loaded from Peerly; falling back to captured recipient count',
      )
      return null
    }
  }

  async calculateDiscount(
    contactCount: number,
    campaignId?: number,
    outreachType?: string,
  ): Promise<number> {
    if (!campaignId || outreachType !== 'p2p') {
      return 0
    }

    const hasOffer =
      await this.campaignsService.checkFreeTextsEligibility(campaignId)

    if (hasOffer) {
      const freeTexts = Math.min(contactCount, FREE_TEXTS_OFFER.COUNT)
      return calcTextAmountInCents(freeTexts)
    }

    return 0
  }

  async executePaymentFailed(
    sessionId: string,
    rawMetadata: unknown,
  ): Promise<void> {
    if (
      !rawMetadata ||
      typeof rawMetadata !== 'object' ||
      !('outreachId' in rawMetadata) ||
      !('campaignId' in rawMetadata)
    ) {
      return
    }

    const outreachId = Number(rawMetadata.outreachId)
    const campaignId = Number(rawMetadata.campaignId)
    if (!outreachId || !campaignId) {
      return
    }

    await this.outreachService.failOutreachPurchase(
      outreachId,
      campaignId,
      sessionId,
    )
    this.logger.info(
      `Outreach ${outreachId} marked failed: payment ${sessionId} never settled`,
    )
  }

  // Reserves plan credit for a Win p2p send. A campaign still holding the
  // free-texts offer keeps that path instead, so the two never stack.
  private async reserveCredit(
    outreachId: number,
    campaignId: number,
    phoneListBuildId: string | undefined,
    checkoutSessionId: string,
  ): Promise<void> {
    const isFreePurchase = !checkoutSessionId.startsWith('cs_')
    if (
      !(await this.campaignsService.isPerCampaignPricingEnabled(campaignId))
    ) {
      return
    }
    if (await this.campaignsService.checkFreeTextsEligibility(campaignId)) {
      return
    }
    const draft = await this.outreachService.findFirst({
      where: { id: outreachId, campaignId },
      select: { phoneListId: true, voterFileFilterId: true },
    })
    if (!draft) {
      return
    }
    const build = await this.findDraftBuild(draft, phoneListBuildId, campaignId)
    const estimateCents = await this.estimateUndiscountedCents(
      build,
      campaignId,
    )
    const reservedCents = await this.outreachService.client.$transaction((tx) =>
      this.credits.reserve(tx, campaignId, outreachId, estimateCents),
    )

    // The checkout charged the estimate less the balance at session time. If a
    // concurrent send drained part of it since, the reserve comes up short and
    // the send is capped to the texts credit plus card actually pay for, rather
    // than sent unpaid. A hold is exempt: it is undiscounted and capture bills
    // the difference.
    const shortfallCents = estimateCents - reservedCents
    if (!build || shortfallCents < WIN_SMS_HOLD_MIN_CENTS) {
      return
    }
    let paidCents = 0
    if (!isFreePurchase) {
      const session =
        await this.stripe.retrieveCheckoutSession(checkoutSessionId)
      if (session.metadata?.winSmsHoldBilling === 'true') {
        return
      }
      // Before any promotion code: a code discounts what the card pays, not
      // the texts the session bought.
      paidCents = session.amount_subtotal ?? 0
    }
    if (shortfallCents - paidCents >= WIN_SMS_HOLD_MIN_CENTS) {
      await this.peerlyPhoneListCapture.persistSendCap(
        build.id,
        maxTextsForAmountInCents(reservedCents + paidCents),
      )
    }
  }

  async executePostPurchase(
    paymentIntentId: string,
    rawMetadata: unknown,
  ): Promise<void> {
    if (
      !rawMetadata ||
      typeof rawMetadata !== 'object' ||
      !('outreachType' in rawMetadata) ||
      !('campaignId' in rawMetadata)
    ) {
      return
    }

    const { outreachType, campaignId: rawCampaignId } = rawMetadata
    const campaignId = rawCampaignId ? Number(rawCampaignId) : undefined

    if (!campaignId || outreachType !== 'p2p') {
      return
    }

    // Stripe metadata values round-trip as strings; Number handles both the
    // free-purchase path (number) and the checkout-session path (string).
    const rawOutreachId =
      'outreachId' in rawMetadata ? rawMetadata.outreachId : undefined
    const outreachId = rawOutreachId ? Number(rawOutreachId) : undefined

    // Win SMS hold billing: record the authorization hold on the satellite
    // BEFORE finalizing the send. The hold is already placed by Stripe at
    // checkout; recording first means a later finalize failure (which reverts
    // and lets the webhook retry) never leaves held money unrecorded. Scoped to
    // the paid checkout path (a `cs_` id) — a sub-50c forgiven campaign takes
    // the free path (`free_confirmed_*`) and places no hold.
    //
    // NOT flag-gated — recordHold runs on EVERY paid p2p checkout. A flag
    // flip between session-creation and this webhook must never skip
    // recording a hold Stripe already placed (that would strand an
    // authorization with nothing tracking it). recordHold itself determines
    // durably, off the live PI's capture_method, whether this was a
    // hold-model checkout at all — a no-op for an immediate-charge one.
    // isHoldModelCheckout is that durable signal, reused below instead of the
    // flag for the per-send free-texts stamp and the post-hold capture
    // attempt. CAS-idempotent, so a webhook retry re-runs it safely.
    let isHoldModelCheckout = false

    // Plan credit is reserved BEFORE the hold is recorded: recordHold makes
    // the send capturable, and a capture that ran first would bill the card
    // in full with the credit never settled against it. Idempotent, so a
    // webhook retry re-runs it safely.
    if (outreachId) {
      const phoneListBuildId =
        'phoneListBuildId' in rawMetadata &&
        typeof rawMetadata.phoneListBuildId === 'string'
          ? rawMetadata.phoneListBuildId
          : undefined
      await this.reserveCredit(
        outreachId,
        campaignId,
        phoneListBuildId,
        paymentIntentId,
      )
    }

    if (outreachId && paymentIntentId.startsWith('cs_')) {
      // The satellite is linked to the list the draft sends to, resolved the
      // same way calculateAmount priced it, so the build-ready edge finds a
      // pre-build draft through the build it was billed for. A lookup that
      // finds nothing leaves the hold unlinked rather than skipping it.
      const phoneListBuildId =
        'phoneListBuildId' in rawMetadata &&
        typeof rawMetadata.phoneListBuildId === 'string'
          ? rawMetadata.phoneListBuildId
          : undefined
      const draft = await this.outreachService.findFirst({
        where: { id: outreachId, campaignId },
        select: { phoneListId: true, voterFileFilterId: true },
      })
      const build = draft
        ? await this.findDraftBuild(draft, phoneListBuildId, campaignId)
        : null
      isHoldModelCheckout = await this.p2pSmsHold.recordHold({
        outreachId,
        checkoutSessionId: paymentIntentId,
        peerlyPhoneListId: build?.id,
      })
    }

    // Finalize before redeeming: a throw here must reach the caller so the
    // idempotency marker is never stamped and Stripe retries the webhook.
    // Sessions without an outreachId predate draft-first — for those the
    // campaign was (or will be) created by the client's own POST /outreach.
    if (outreachId) {
      const outcome = await this.outreachService.finalizeOutreachPurchase(
        outreachId,
        campaignId,
        paymentIntentId,
      )
      // A refused duplicate was canceled and its payment released by the
      // guard: nothing is left to record, redeem or capture.
      if (outcome === 'duplicate_refused') {
        await this.credits.release(outreachId)
        this.logger.warn(
          { outreachId, campaignId, paymentIntentId },
          'Outreach refused as a duplicate send; payment released',
        )
        return
      }
      const finalized = outcome === 'finalized'
      // Under the hold flag a pre-build draft defers (finalized === false): the
      // send is submitted later from the build-ready edge, so don't log it as
      // finalized here or the operational trail reads a false confirmation.
      this.logger.info(
        finalized
          ? `Outreach ${outreachId} finalized after payment ${paymentIntentId}`
          : `Outreach ${outreachId} payment recorded; finalize deferred to the build-ready edge (${paymentIntentId})`,
      )
      // Durable record of what funded this send. The first arg is the
      // checkout session id on the paid path and a synthetic
      // free_confirmed_* marker on the zero-amount path, so each lands in
      // its own column: the Stripe session is what cancel-before-send
      // resolves a refund from, and the free marker is what tells the CAS
      // approval gate a zero-amount send was actually granted rather than
      // never purchased. Additive: a failure here must not undo the
      // finalize above, and the webhook retry re-runs this write.
      if (paymentIntentId.startsWith('cs_')) {
        await this.outreachService.recordCheckoutSession(
          outreachId,
          campaignId,
          paymentIntentId,
        )
      } else {
        await this.outreachService.recordFreePurchase(
          outreachId,
          campaignId,
          paymentIntentId,
        )
      }
    }

    try {
      const hasOffer =
        await this.campaignsService.checkFreeTextsEligibility(campaignId)
      if (hasOffer) {
        if (outreachId) {
          // Stamp BEFORE redeeming, and let any failure propagate: the
          // idempotency marker is then never written, Stripe redelivers,
          // and the retry re-runs whatever is left. Ordering makes the
          // invariant one-directional — a consumed promo always has a
          // stamped row, so the cancel path's restore can trust the
          // count. An unstampable row (missing, or no textCount) skips
          // redemption the same way the legacy branch does: the offer
          // stays with the candidate — the safe direction — rather than
          // being consumed unstamped or retry-storming the webhook over
          // a permanent data anomaly.
          const stamped = await this.outreachService.markFreeTextsConsumed(
            outreachId,
            campaignId,
          )
          if (stamped) {
            // Win SMS hold billing: the per-send, server-authoritative "this
            // send redeemed the offer" signal (OutreachP2pSms.freeTextsApplied,
            // the ONLY thing the capture reads for the discount) must mean
            // "this send WON the campaign's one-time offer" — never merely
            // "this send was eligible". Two concurrent eligible sends on the
            // SAME campaign both reach this line; only one can win the CAS
            // inside redeemFreeTexts. Passing outreachId lets redeemFreeTexts
            // stamp the satellite in the SAME transaction as the CAS win, so a
            // losing send's stamp is never set — it throws before the stamp
            // runs, and the catch below surfaces the failure so Stripe
            // retries (which then sees hasOffer=false and no-ops, idempotent).
            // isHoldModelCheckout (durable, from recordHold above) replaces the
            // flag here: it is true only when THIS send actually got a hold
            // recorded, so capture — the only reader of the stamp — will
            // always find it, and a flag flip can't desync the two.
            if (isHoldModelCheckout) {
              await this.campaignsService.redeemFreeTexts(
                campaignId,
                outreachId,
              )
            } else {
              await this.campaignsService.redeemFreeTexts(campaignId)
            }
            this.logger.info(
              `Free texts offer redeemed for campaign ${campaignId} after payment ${paymentIntentId}`,
            )
          } else {
            this.logger.warn(
              `Free texts offer left unredeemed for campaign ${campaignId}: ` +
                `outreach ${outreachId} could not be stamped`,
            )
          }
        } else {
          // Pre-draft-first sessions carry no outreachId. Consuming the
          // offer with no row to stamp would silently defeat the cancel
          // path's restore, so the offer is left with the candidate.
          this.logger.warn(
            `Free texts offer left unredeemed for campaign ${campaignId}: ` +
              `payment ${paymentIntentId} has no outreachId to stamp`,
          )
        }
      }
    } catch (error) {
      this.logger.error(
        { error },
        `Failed to redeem free texts offer for campaign ${campaignId} after payment ${paymentIntentId}:`,
      )
      throw error
    }

    // CAPTURE edge (a): attempt the capture only AFTER finalize and the
    // free-texts redemption have run — the discount is read at capture from the
    // per-send stamp (`OutreachP2pSms.freeTextsApplied`) that `redeemFreeTexts`
    // writes in the block above, so capturing earlier would miss an eligible
    // campaign's discount and overcharge. If the build is already `ready` (the
    // common ordering — the list is built before checkout), this captures now;
    // otherwise it no-ops and the build-ready edge or the backstop sweep fires
    // once the list finishes. Best-effort: a capture failure must not fail the
    // webhook (finalize already ran, and the backstop re-captures), and it runs
    // last so it can never strand the send setup. Gated on isHoldModelCheckout
    // (durable — see above), not the flag: a hold that was actually placed
    // always gets its capture attempt regardless of a later flag flip.
    if (isHoldModelCheckout && outreachId) {
      try {
        await this.p2pSmsCapture.captureHold(outreachId)
      } catch (error) {
        this.logger.error(
          { error, outreachId },
          'win sms capture (post-hold edge) failed; backstop sweep will retry',
        )
      }
    }
  }
}
