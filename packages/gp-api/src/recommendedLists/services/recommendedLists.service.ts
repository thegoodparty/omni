import { BadRequestException, Injectable } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import { z } from 'zod'
import {
  encodePrecinctPair,
  RECOMMENDED_LIST_VARIANT_VALUES,
  ROBOCALL_FREE_OFFER_VARIANT,
  type IdOverrides,
  type RecommendedListChannel,
  type RecommendedListIntent,
  type RecommendedListVariant,
} from '@goodparty_org/contracts'
import { ContactsService } from '@/contacts/services/contacts.service'
import { CampaignIdeologyService } from '@/campaignIdeology/services/campaignIdeology.service'
import { RaceContextService } from '@/campaignStrategy/services/raceContext.service'
import { ElectionCode } from '@/elections/types/elections.types'
import { VoterFileFilterService } from '@/voters/services/voterFileFilter.service'
import { VoterRecommendedListsService } from '@/peopleDb/services/voterRecommendedLists.service'
import {
  filtersSchema,
  type FilterData,
} from '@/peopleDb/schemas/filters.schema'
import type { DbxDistrict } from '@/peopleDb/databricks/databricksVoterSql.util'
import type { RecommendedListCountOutcome } from '@/peopleDb/databricks/databricksRecommendedListsSql.util'
import { calcRobocallAmountInCents } from '@/shared/util/robocallPricing.util'
import { calcTextAmountInCents } from '@/shared/util/textPricing.util'
import type { VoterFilterBase } from '@/shared/schemas/voterFilterBase.schema'
import type { Campaign, Organization } from '../../generated/prisma'
import {
  fillCopy,
  variantsForIntent,
  RECOMMENDED_LISTS_REGISTRY,
} from '../recommendedLists.registry'
import { buildVariantFilter } from '../recommendedListsUniverse.util'
import {
  findEquivalentFilter,
  type SavedDedupeFilter,
} from '../recommendedListsDedupe.util'
import { VOTE_GOAL_FLOOR_SHARE } from '../recommendedLists.consts'
import {
  globalVariantOrder,
  isEarlyVoteWindowOpen,
} from '../recommendedListsEarlyVoteWindow.util'
import { BallotReadyService } from '@/elections/services/ballotReady.service'
import { type AffinityColumn } from '@/peopleDb/affinityColumns.const'
import { RobocallFreeOfferService } from '@/robocallFreeOffer/services/robocallFreeOffer.service'

export type Recommendation = {
  variant: RecommendedListVariant
  intent: RecommendedListIntent
  filter: VoterFilterBase
  count: number
  // Both absent rather than null when they don't apply: the share when the
  // race's vote goal could not be resolved, the cost on the two channels
  // that have no per-contact price at all.
  voteGoalShare?: number
  estimatedCostCents?: number
  copy: { title: string; criteriaSummary: string }
  existingFilterId: number | null
}

type VariantDraft = {
  variant: RecommendedListVariant
  filter: VoterFilterBase
}

type SizedDraft = VariantDraft & { count: number }

// A variant that could not be sized at all, kept apart from the `null` a
// variant that was sized and did not qualify returns. Collapsing the two is
// how a warehouse outage comes to read as "nothing qualifies".
type SizeFailure = { error: Error }

type SizeOutcome = SizedDraft | SizeFailure | null

const isSized = (outcome: SizeOutcome): outcome is SizedDraft =>
  outcome !== null && !('error' in outcome)

type ResolvedScope = {
  filters: FilterData
  idOverrides?: IdOverrides
  affinityColumn?: AffinityColumn
}

type ResolvedDraft = { draft: VariantDraft; scope: ResolvedScope }

const isResolved = (
  outcome: ResolvedDraft | SizeFailure | null,
): outcome is ResolvedDraft => outcome !== null && !('error' in outcome)

// Campaign.details is Prisma JSON, so its shadow type can't be trusted at
// runtime. `.catch(null)` matters as much as the shape: without it one
// off-shape value elsewhere in details fails the whole parse and a perfectly
// good raceId reads as absent, which is the bug that bit
// campaignStrategy.service.ts twice.
const CampaignRaceSchema = z.object({
  raceId: z.string().nullable().optional().catch(null),
  electionDate: z.string().nullable().optional().catch(null),
})

// No floor at all, so any non-empty list qualifies.
const NO_FLOOR = 0

// What a variant's contactable count has to clear, and the three things that
// exempt it from clearing anything. A flat sequence of exemptions rather
// than one nested condition because they sit on three unrelated axes --
// channel, variant family, and whether the race even has a resolved vote
// goal -- and which one applied is exactly what a reader is here to work out.
const sizeFloor = (
  channel: RecommendedListChannel | null,
  variant: RecommendedListVariant,
  votesNeededToWin: number | null,
  explicitlyRequested: boolean,
): number => {
  // The candidate already chose this list on the voter data page, where its
  // global count cleared the floor. A channel's cut can take it under (SMS
  // keeps 58%-74% of a list), and dropping it here would open the flow with
  // nothing — the one thing a carried preselection must never do.
  if (explicitlyRequested) return NO_FLOOR
  // Three precincts by construction (DOOR_PRECINCT_COUNT), so a door list
  // is sized by precinct size and not by the race. Judging it against a
  // whole race's vote goal would suppress nearly every one.
  if (channel === 'doorKnocking') return NO_FLOOR
  // Half the district's precincts by construction, and free: its size is
  // whatever the random half holds, not something to judge against the race.
  if (variant === ROBOCALL_FREE_OFFER_VARIANT) return NO_FLOOR
  // Always offered beside a larger recommendation for the same intent, so a
  // small supporter list is additive rather than the candidate's only
  // option.
  if (RECOMMENDED_LISTS_REGISTRY[variant].supporterBased) return NO_FLOOR
  // Nothing to take a share of. The recommendation still ships; it is
  // `voteGoalShare` that goes missing.
  if (votesNeededToWin === null) return NO_FLOOR
  return votesNeededToWin * VOTE_GOAL_FLOOR_SHARE
}

// A count of zero is dropped whatever the floor says, the two exempt
// families included -- a card offering nobody is worse than no card. It is
// not covered by the `resolved.empty` short-circuit below either: that only
// catches a support status that resolved to no people at all, while a
// campaign with real supporters can still count zero once the channel's
// contactability filter is applied.
const qualifies = (
  count: number,
  channel: RecommendedListChannel | null,
  variant: RecommendedListVariant,
  votesNeededToWin: number | null,
  explicitlyRequested: boolean,
): boolean =>
  count > 0 &&
  count >= sizeFloor(channel, variant, votesNeededToWin, explicitlyRequested)

// Per-contact only, and only on the two paid channels.
//
// Robocall's is the calls portion alone: the $2 caller-ID number fee is real
// but is charged once per run rather than per contact, and no pre-purchase
// screen puts it in an estimate either (RobocallReviewStep prices
// reachCount x pricePerContact), so folding it in here would make this card
// the one surface that disagrees with checkout.
//
// Phone banking and door knocking are volunteer-run and map to null, not to
// a zero-cost function, so the field is omitted rather than rendering "$0"
// -- which reads as "free" where the truth is "not applicable".
const COST_IN_CENTS: Record<
  RecommendedListChannel,
  ((count: number) => number) | null
> = {
  sms: calcTextAmountInCents,
  robocall: calcRobocallAmountInCents,
  phoneBanking: null,
  doorKnocking: null,
}

// The offer's universe has no precincts of its own. Without the campaign's
// treatment set it would be every landline in the district, the control
// half included, so it is dropped rather than served that way.
const withOfferPrecincts = (
  variant: RecommendedListVariant,
  filter: VoterFilterBase | null,
  offerPrecincts: string[] | null,
): VoterFilterBase | null => {
  if (variant !== ROBOCALL_FREE_OFFER_VARIANT || filter === null) return filter
  return offerPrecincts?.length
    ? { ...filter, precincts: offerPrecincts }
    : null
}

@Injectable()
export class RecommendedListsService {
  constructor(
    private readonly contacts: ContactsService,
    private readonly ideology: CampaignIdeologyService,
    private readonly voterFileFilters: VoterFileFilterService,
    private readonly reads: VoterRecommendedListsService,
    private readonly raceContextService: RaceContextService,
    private readonly ballotReady: BallotReadyService,
    private readonly freeOffer: RobocallFreeOfferService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RecommendedListsService.name)
  }

  // Three shapes of request share this. A channel with an intent is a flow's
  // audience step. No channel is the voter data page asking for the global
  // universes: every intent, no contactability cut, no price. A variant is a
  // flow the candidate entered from that page carrying one universe, which
  // the purpose they then pick must not hide.
  async recommend(
    organization: Organization,
    campaign: Campaign,
    channel: RecommendedListChannel | null,
    intent: RecommendedListIntent | null,
    variant: RecommendedListVariant | null = null,
  ): Promise<Recommendation[]> {
    // With a channel and no intent there is nothing to recommend: `custom`
    // and social's `issue_update` map to no intent at all.
    const variants = variant
      ? [variant]
      : intent
        ? variantsForIntent(intent)
        : channel === null
          ? [...RECOMMENDED_LIST_VARIANT_VALUES]
          : []
    if (variants.length === 0) return []

    // Win only, and a refusal rather than an empty answer: the endpoint
    // gate is the primary one, and a backstop that returned [] would hand
    // an elected-office organization an empty state instead of a 4xx if
    // that gate were ever missed or reordered. Without any gate here the
    // answer would be worse still — partial — because only the affinity
    // and ideology families are Win-gated inside the shared filter
    // resolution, so the rest of the intent's variants would render.
    if (organization.slug.startsWith('eo-')) {
      throw new BadRequestException(
        'Recommended lists are not available for this organization',
      )
    }

    // `introduce` has no ideology variant, so classifying its campaign is an
    // LLM call whose only possible consumer is absent. Gated on the registry
    // rather than on the intent name so a variant added to any intent picks
    // the call back up on its own.
    const needsIdeology = variants.some(
      (variant) => RECOMMENDED_LISTS_REGISTRY[variant].requiresIdeologyBucket,
    )

    // The global set is the one surface the early-vote window governs (see
    // globalVariantOrder). A purpose or variant that names early voting comes
    // in with an intent or a variant and is never gated.
    const isGlobal = !variant && !intent && !channel

    // The free robocall offer is never one of an intent's recommendations:
    // the robocall flow shows it in a section of its own, asked for by
    // variant, and the voter data page shows it first in the global set.
    // Other channels never get it.
    const offerAsked =
      (variant === ROBOCALL_FREE_OFFER_VARIANT || isGlobal) &&
      (channel === null || channel === 'robocall')

    // Asked for by variant, the offer is settled before anything else: the
    // offer endpoint asks on every page load for every Win campaign, so a
    // campaign without the offer (every one while the coupon is unset) must
    // cost nothing past here, and must not fail on a district it lacks.
    let requestedOfferPrecincts: string[] | null = null
    if (variant === ROBOCALL_FREE_OFFER_VARIANT) {
      if (!offerAsked) return []
      requestedOfferPrecincts = await this.freeOffer.resolveOffer(
        organization,
        campaign,
      )
      if (!requestedOfferPrecincts?.length) return []
    }

    const [
      eligible,
      ideologyBucket,
      savedFilters,
      race,
      earlyVoteWindow,
      offerPrecincts,
    ] = await Promise.all([
      this.contacts.resolveEligibleDistrict(organization),
      // Never throws: a classification failure returns null, which hides
      // the ideology variants. That is the common case, not the edge one.
      needsIdeology ? this.ideology.bucketForCampaign(campaign.id) : null,
      // Loaded with `activityConditions` included, which the dedupe
      // comparison reads straight off the row. Rows without the relation
      // all look condition-free, so two lists differing only in their
      // conditions would compare equal and the candidate would be handed
      // someone else's audience.
      this.voterFileFilters.findByOrganizationSlug(organization.slug),
      // Once per request, and inside this fan-out rather than ahead of it:
      // it gates the size floor and the propensity band so it has to land
      // before the counts, but it is an election-api round-trip and
      // nothing else here waits on it.
      this.raceSizingContext(campaign),
      isGlobal ? this.earlyVoteWindowOpen(campaign) : false,
      isGlobal
        ? this.globalOfferPrecincts(organization, campaign)
        : requestedOfferPrecincts,
    ])

    const { votesNeededToWin, electionCode } = race
    const base = (
      isGlobal ? globalVariantOrder(earlyVoteWindow) : variants
    ).filter((variant) => variant !== ROBOCALL_FREE_OFFER_VARIANT)
    const ordered: RecommendedListVariant[] = offerPrecincts?.length
      ? [ROBOCALL_FREE_OFFER_VARIANT, ...base]
      : base
    if (ordered.length === 0) return []

    const district = await this.reads.resolveDistrict(
      eligible.districtId,
      eligible.dataset,
    )

    // A null filter is an ideology variant with no bucket to match
    // against; that null is how those variants hide.
    const drafts = ordered
      .map((variant) => ({
        variant,
        filter: withOfferPrecincts(
          variant,
          buildVariantFilter(variant, channel, ideologyBucket, electionCode),
          offerPrecincts,
        ),
      }))
      .filter((draft): draft is VariantDraft => draft.filter !== null)

    // One request is one warehouse aggregate, whatever the variant count: the
    // counts share a single scan, because a statement per variant is what put
    // a page view's whole fan-out on the warehouse at once.
    const sized = await this.sizeDrafts(
      organization,
      district,
      channel,
      drafts,
      votesNeededToWin,
      variant !== null,
    )

    // Nothing surviving is an outage, not an empty result set. Returning []
    // here would tell a candidate they have no recommendations while the
    // warehouse is down, with a warn line as the only trace. The first
    // failure already carries the peopleDb layer's own status — 502 for an
    // unavailable warehouse, 504 for a timeout — so it is rethrown rather
    // than re-coded into a third status for the same condition.
    //
    // The condition is "no draft succeeded", not "every draft failed". Those
    // differ whenever a variant returned null from `resolved.empty` — a
    // Postgres answer that an outage does not touch — and three of the five
    // intents have such a variant, so requiring equality left `event`,
    // `earlyVote` and `electionDay` returning [] mid-outage for any campaign
    // with no logged support answers, which is most of them. A genuinely
    // all-too-small result still returns [], because it has no failure.
    const firstFailure = sized.find(
      (outcome): outcome is SizeFailure =>
        outcome !== null && !isSized(outcome),
    )
    if (firstFailure && !sized.some(isSized)) throw firstFailure.error

    const costInCents = channel ? COST_IN_CENTS[channel] : null

    // Two intents can describe the same universe, so a global request would
    // otherwise show one list twice. Kept under the first intent in display
    // order; the same payload comparison as the saved-list dedupe.
    const seen: SavedDedupeFilter[] = []
    const distinct = sized.filter(isSized).filter((draft) => {
      if (findEquivalentFilter(draft.filter, seen) !== null) return false
      seen.push({ ...draft.filter, id: seen.length })
      return true
    })

    // `ordered` is already display order (registry order, or the global
    // early-vote order) and neither the map nor the filters above disturb it.
    return distinct.map(({ variant, filter, count }) => ({
      variant,
      intent: RECOMMENDED_LISTS_REGISTRY[variant].intent,
      filter,
      count,
      ...(votesNeededToWin ? { voteGoalShare: count / votesNeededToWin } : {}),
      // No price on the free offer: a cost on a card labelled free reads as
      // a charge.
      ...(costInCents && variant !== ROBOCALL_FREE_OFFER_VARIANT
        ? { estimatedCostCents: costInCents(count) }
        : {}),
      copy: fillCopy(variant, ideologyBucket ? { bucket: ideologyBucket } : {}),
      existingFilterId: findEquivalentFilter(filter, savedFilters),
    }))
  }

  // The universe itself for one variant — what the voter data page downloads
  // for a recommendation the candidate has not saved. No channel, so no
  // contactability cut, and no count: the route streams whoever matches.
  // Null is an ideology variant with no bucket to match against, the same
  // way such a variant hides from the cards.
  async globalFilterFor(
    organization: Organization,
    campaign: Campaign,
    variant: RecommendedListVariant,
  ): Promise<VoterFilterBase | null> {
    if (organization.slug.startsWith('eo-')) {
      throw new BadRequestException(
        'Recommended lists are not available for this organization',
      )
    }
    const [ideologyBucket, { electionCode }, offerPrecincts] =
      await Promise.all([
        RECOMMENDED_LISTS_REGISTRY[variant].requiresIdeologyBucket
          ? this.ideology.bucketForCampaign(campaign.id)
          : null,
        this.raceSizingContext(campaign),
        variant === ROBOCALL_FREE_OFFER_VARIANT
          ? this.freeOffer.resolveOffer(organization, campaign)
          : null,
      ])
    return withOfferPrecincts(
      variant,
      buildVariantFilter(variant, null, ideologyBucket, electionCode),
      offerPrecincts,
    )
  }

  // The voter data page's global set must not fail because the offer could
  // not be resolved (it is one card among many); a request for the offer
  // itself still does.
  private async globalOfferPrecincts(
    organization: Organization,
    campaign: Campaign,
  ): Promise<string[] | null> {
    try {
      return await this.freeOffer.resolveOffer(organization, campaign)
    } catch (error) {
      this.logger.warn(
        { err: error, campaignId: campaign.id },
        'Robocall free offer could not be resolved; leaving it out',
      )
      return null
    }
  }

  // The two things about the race that shape a recommendation: the vote goal
  // it is sized against, and the electorate it draws. One election-api call
  // for both, since they come off the same race row and a second round-trip
  // for the election code would double this request's only remote dependency.
  //
  // Both are null for every way the lookup can fail — no raceId on the
  // campaign, no Race row in election-api, an outage — and each is
  // independently null when the race row simply has no value. Null is a
  // supported outcome, not an error: a race we cannot price still gets
  // recommendations, it just loses `voteGoalShare` and its size floor, and
  // keeps the default propensity band.
  //
  // `win_number_effective` ASSUMES A SINGLE SEAT, so an at-large or
  // multi-seat race overstates it and the floor is correspondingly more
  // permissive there. Known and accepted — see
  // docs/features/recommended-lists.md.
  private async raceSizingContext(campaign: Campaign): Promise<{
    votesNeededToWin: number | null
    electionCode: ElectionCode | null
  }> {
    const parsed = CampaignRaceSchema.safeParse(campaign.details)
    const raceId = parsed.success ? (parsed.data.raceId ?? '').trim() : ''
    if (raceId.length === 0) {
      return { votesNeededToWin: null, electionCode: null }
    }

    try {
      const { winNumberEffective, electionCode } =
        await this.raceContextService.getRaceContext(raceId)
      return {
        votesNeededToWin:
          winNumberEffective && winNumberEffective > 0
            ? winNumberEffective
            : null,
        electionCode: electionCode ?? null,
      }
    } catch (error) {
      this.logger.warn(
        { err: error, campaignId: campaign.id, raceId },
        'Race context unavailable; omitting voteGoalShare and its size floor, ' +
          'and falling back to the default propensity band',
      )
      return { votesNeededToWin: null, electionCode: null }
    }
  }

  // Early-vote start from BallotReady when it has one. fetchMilestones never
  // throws (a failed lookup is null), and a null start falls back to two
  // weeks out inside isEarlyVoteWindowOpen, so a BallotReady outage moves
  // the window rather than hiding it.
  private async earlyVoteWindowOpen(campaign: Campaign): Promise<boolean> {
    const parsed = CampaignRaceSchema.safeParse(campaign.details)
    const raceId = parsed.success ? (parsed.data.raceId ?? '').trim() : ''
    const electionDate = parsed.success
      ? (parsed.data.electionDate ?? null)
      : null
    if (!electionDate) return false
    const milestones = raceId
      ? await this.ballotReady.fetchMilestones(raceId)
      : null
    return isEarlyVoteWindowOpen(
      new Date().toISOString().slice(0, 10),
      electionDate,
      milestones?.early_voting?.start ?? null,
    )
  }

  // Every draft's scope resolution is Postgres and election-db work, so it
  // still fans out; only the warehouse read is shared. A draft whose own
  // resolution fails is still just a lost card.
  private async resolveDraft(
    organization: Organization,
    channel: RecommendedListChannel | null,
    draft: VariantDraft,
  ): Promise<ResolvedDraft | SizeFailure | null> {
    try {
      // The same resolution a saved list gets before it is queried.
      // `convertVoterFileFilterToFilters` alone drops support status, so a
      // count without this would size six of the thirteen universes as if
      // they had no support-status predicate at all.
      const resolved = await this.contacts.resolveSavedFilterForQuery(
        organization,
        draft.filter,
      )
      // The support-status variants resolve to nobody until a campaign has
      // logged some outreach.
      if (resolved.empty) return null

      return {
        draft,
        scope: {
          filters: filtersSchema.parse(resolved.filters),
          idOverrides: resolved.idOverrides,
          affinityColumn: await this.contacts.affinityColumnFor(
            organization,
            resolved.filters,
          ),
        },
      }
    } catch (error) {
      return this.sizeFailure(error, draft.variant, channel)
    }
  }

  private async sizeDrafts(
    organization: Organization,
    district: DbxDistrict,
    channel: RecommendedListChannel | null,
    drafts: VariantDraft[],
    votesNeededToWin: number | null,
    explicitlyRequested: boolean,
  ): Promise<SizeOutcome[]> {
    const resolved = await Promise.all(
      drafts.map((draft) => this.resolveDraft(organization, channel, draft)),
    )

    if (channel === 'doorKnocking') {
      const doorKnocking = channel
      return Promise.all(
        resolved.map((draft) =>
          isResolved(draft)
            ? this.sizeByPrecinctRanking(
                district,
                doorKnocking,
                draft,
                votesNeededToWin,
                explicitlyRequested,
              )
            : draft,
        ),
      )
    }

    const counted = resolved.filter(isResolved)

    let countOutcomes: RecommendedListCountOutcome[] = []
    if (counted.length > 0) {
      try {
        countOutcomes = await this.reads.countsForFilters(
          district,
          counted.map(({ scope }) => scope),
        )
      } catch (error) {
        return resolved.map((draft) =>
          isResolved(draft)
            ? this.sizeFailure(error, draft.draft.variant, channel)
            : draft,
        )
      }
    }

    let next = 0
    return resolved.map((draft) => {
      if (!isResolved(draft)) return draft
      const outcome = countOutcomes[next++]
      if (!outcome || 'error' in outcome) {
        return this.sizeFailure(
          outcome?.error ?? new Error('Recommended list count missing'),
          draft.draft.variant,
          channel,
        )
      }
      const count = outcome.count
      return qualifies(
        count,
        channel,
        draft.draft.variant,
        votesNeededToWin,
        explicitlyRequested,
      )
        ? { ...draft.draft, count }
        : null
    })
  }

  private async sizeByPrecinctRanking(
    district: DbxDistrict,
    channel: RecommendedListChannel,
    { draft, scope }: ResolvedDraft,
    votesNeededToWin: number | null,
    explicitlyRequested: boolean,
  ): Promise<SizeOutcome> {
    try {
      // The ranking's own total already IS the count of the restricted
      // list, so a second count for the same population would only buy a
      // number that can disagree with this one.
      const ranked = await this.reads.rankPrecincts(
        district,
        scope.filters,
        scope.idOverrides,
        scope.affinityColumn,
      )
      if (
        !qualifies(
          ranked.totalVoters,
          channel,
          draft.variant,
          votesNeededToWin,
          explicitlyRequested,
        )
      ) {
        return null
      }
      return {
        variant: draft.variant,
        filter: {
          ...draft.filter,
          precincts: ranked.precincts.map(({ county, precinct }) =>
            encodePrecinctPair(county, precinct),
          ),
        },
        count: ranked.totalVoters,
      }
    } catch (error) {
      // One variant's failure costs that card, not the response -- the
      // rankings are independent and the survivors are still worth showing.
      return this.sizeFailure(error, draft.variant, channel)
    }
  }

  // Returns the failure rather than a bare null so the caller can still tell
  // "could not size" from "did not qualify" and refuse when every draft
  // failed.
  private sizeFailure(
    error: unknown,
    variant: RecommendedListVariant,
    channel: RecommendedListChannel | null,
  ): SizeFailure {
    this.logger.warn(
      { err: error, variant, channel },
      'Recommended list variant could not be sized',
    )
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    }
  }
}
