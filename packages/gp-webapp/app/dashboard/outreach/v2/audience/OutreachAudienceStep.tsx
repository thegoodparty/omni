'use client'

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button,
  Card,
  cn,
  Overline,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Skeleton,
} from '@styleguide'
import {
  CheckIcon,
  ChevronDownIcon,
  Loader2Icon,
  PlusIcon,
} from '@styleguide/components/ui/icons'
import type { OutreachType } from 'gpApi/types/outreach.types'
import {
  ROBOCALL_FREE_OFFER_VARIANT,
  type RecommendedList,
  type RecommendedListChannel,
} from '@goodparty_org/contracts'
import type {
  SegmentResponse,
  SupportStatusRollup,
} from 'app/dashboard/contacts/crm/shared/contacts-types'
import type { VoterFileFilters } from 'app/dashboard/contacts/crm/shared/voterFileFilterTransform.util'
import type { PrecinctOptionsResult } from 'app/dashboard/contacts/crm/wizard/usePrecinctOptions'
import type { ImportedInOptionsResult } from 'app/dashboard/contacts/crm/wizard/useImportedInOptions'
import VoterFileStep from 'app/dashboard/contacts/crm/wizard/VoterFileStep'
import NameStep from 'app/dashboard/contacts/crm/wizard/NameStep'
import { Intro } from '../social/Intro'
import { savedRecommendedListName } from 'app/dashboard/shared/robocallFreeOffer/freeOfferCopy'
import { FreeOfferLabel } from 'app/dashboard/shared/robocallFreeOffer/FreeOfferLabel'
import { FREE_OFFER_CARD_CLASS } from 'app/dashboard/shared/robocallFreeOffer/freeOfferStyles'
import { RecommendedListNameDrawer } from './RecommendedListNameDrawer'
import { type CountedReach, RecommendedListCard } from './RecommendedListCard'
import { WIN_NEW_CONTACTS_LABELS } from 'app/dashboard/shared/contactsLabels'
import { useServeCitizenPanelsFlag } from 'app/shared/experiments/serveCitizenPanelsFlag'
import type { CivicPanelAudience } from './useCivicPanelAudience'
import { CIVIC_PANEL_AUDIENCE_NAME } from './civicPanelAudienceList.util'
import { FILTER_GROUP_LABEL_CLASSNAME } from 'app/dashboard/contacts/crm/shared/constants'
import { importListUploadId, importPickerLists } from './universeList.util'
import { outreachCostCents } from 'app/dashboard/outreach/util/outreachPricing'

export type OutreachAudienceMode = 'picker' | 'filters' | 'name'

// Per-feature copy. The step is channel-agnostic; each flow passes the wording
// its channel needs (e.g. SMS "Message"/"mobile number" vs robocall
// "Call"/"landline") so the same component serves every outreach feature.
export interface OutreachAudienceCopy {
  pickerTitle: string
  // The subtitle under the picker title, e.g. "We recommend reaching all your
  // supporters to increase awareness."
  pickerBody: string
  // A link-styled button after the picker body, e.g. email's "Upload
  // contacts". Shown only when the step gets `onPickerBodyAction`.
  pickerBodyAction?: string
  filtersTitle: string
  filtersBody: string
  // Optional clarifying copy rendered above the filter groups, for a channel
  // whose dial/send logic needs explaining beyond the filter labels
  // themselves (e.g. phone banking calls whichever number a voter has, so
  // the cell/landline filters read as narrowing, not a reachability
  // requirement). Omitted entirely for channels with nothing to add.
  filtersHint?: string
  nameTitle: string
  nameBody: string
  // Verb + noun for the reachable-count line, so the channel controls the whole
  // phrasing: `${reachVerb} 1,204 ${reachNoun} for $X` — robocall
  // "Reach"/"supporters with landlines", SMS "Message"/"supporters".
  reachVerb: string
  reachNoun: string
  // Replaces the verb + noun line with one plain count, for a channel whose
  // reach does not split voters from new contacts (email).
  reachLine?: (count: number) => string
  // Optional reachable-of-total delta under the reach line, rendered only
  // when the list holds MORE people than this channel can reach — the list
  // size a candidate knows (and sees in the CRM) includes contacts with no
  // phone, so without this the smaller reach count reads as a bug
  // (ENG-10957). Channels with nothing to explain omit it.
  reachableOfTotalLine?: (reachableCount: number, totalCount: number) => string
  // Unit-cost line, e.g. "Each call costs".
  unitCostLabel: string
  // Shown for the whole-constituency row in place of its list name, for a
  // channel that reaches only some of it (email's "Everyone with an email").
  // The saved list keeps the CRM's name.
  universeLabel?: string
}

interface OutreachAudienceStepProps {
  channel: OutreachType | 'email'
  copy: OutreachAudienceCopy
  // A card the flow owns, rendered above the recommendations in picker mode.
  // Polls put their random-sample option here: it is an audience that is not a
  // saved list, so the list picker cannot express it.
  leadCard?: ReactNode
  mode: OutreachAudienceMode
  lists: SegmentResponse[]
  listsLoading: boolean
  selectedId: number | null
  onSelect: (id: number) => void
  // The whole-constituency row. Its name is the CRM's label for the same
  // audience, which is also the name of the saved list it resolves to, so
  // `selectedId` alone tells us whether it is the current selection.
  // Null until the elected-office query settles, because until then we do
  // not know whether this product calls them voters or constituents. The row
  // is withheld rather than guessed — a wrong label here becomes a wrongly
  // named saved list the moment it is picked.
  universeName: string | null
  // Which saved list IS the universe, resolved by the hook from its criteria
  // rather than from its name — a candidate may legitimately name a filtered
  // list "All voters", and matching on that would point this row at a
  // narrower audience than it promises.
  universeListId: number | null
  universeCount: number | null
  // Of universeCount, the new contacts an import added. Win names them next
  // to the voters; Serve never does.
  universeNewContactsCount?: number
  universeLoading: boolean
  // Resolves the row to a real saved list and returns its id; this step then
  // selects it through `onSelect`, so the universe goes down the exact path
  // every other row does.
  onSelectUniverse: () => Promise<number | null>
  universePending: boolean
  universeError: boolean
  // The whole-constituency row is the audience while nothing is picked
  // (email). The flow resolves it to a saved list on Continue.
  universeDefault?: boolean
  // Each saved list's reach for this channel, shown under its row once
  // counted. Absent or not a number shows nothing.
  listCounts?: ReadonlyMap<number, number | null>
  // Email's picker: the organization's imports under Your imports, each
  // selecting the saved list of that import alone, then only the lists
  // narrowed by an import under Your lists, then Create a new list. Absent
  // for every other channel, which lists every saved list.
  imports?: {
    options: { id: string; name: string }[]
    // Each import's reach for this channel, shown once counted.
    counts: ReadonlyMap<string, number | null>
    // Resolves the import to its list and returns the id; this step selects
    // it through `onSelect`, as the universe row does.
    onSelect: (upload: { id: string; name: string }) => Promise<number | null>
    pendingId: string | null
    error: boolean
  }
  onPickerBodyAction?: () => void
  // Reported so the hook can hold the whole-district count back until the
  // popover is actually up, and clear a previous failure on the way in.
  onPickerOpenChange: (open: boolean) => void
  onStartBuilder: () => void
  // Recommended lists (docs/features/recommended-lists.md), rendered above
  // "All lists" in picker mode only.
  recommendations: RecommendedList[]
  recommendationsLoading: boolean
  recommendationsError: boolean
  // Null for a channel with no recommended lists (email).
  recommendedListsChannel: RecommendedListChannel | null
  // A recommendation with no existingFilterId opens the naming drawer;
  // this fires when the candidate submits the drawer's name input. Seeds
  // the builder and creates the saved filter atomically, then the caller
  // advances the step (each flow attaches its own side effects). Throws
  // → the drawer catches and shows an inline error.
  onCreateRecommendedList: (
    recommendation: RecommendedList,
    name: string,
  ) => Promise<void>
  // Fired instead, on that same existingFilterId branch, so an accept of a
  // recommendation the candidate has taken before is still measured — it
  // never reaches `createList`, which is where the other kind is counted.
  onRecommendationReused: (recommendation: RecommendedList) => void
  // A recommendation chosen as the audience but not saved yet: its card
  // reads pressed and the shell's Continue saves it before advancing. Set by
  // the carried-in arrival below; a tap on a card still opens the naming
  // drawer, so the candidate can rename before saving.
  selectedRecommendation: RecommendedList | null
  onSelectRecommendation: (recommendation: RecommendedList) => void
  // Why a Continue that saves the selected recommendation failed, rendered
  // under the cards; the naming drawer carries its own message.
  createRecommendedListError?: string | null
  // A recommendation carried in from the voter data page (`?recommended=`),
  // already cut for this channel by useOutreachAudience. On arrival the step
  // selects the saved list it resolves to, or selects the card itself
  // (onSelectRecommendation) — the prototype lands with the list already
  // chosen, so nothing asks for a name — then reports it applied; the hook
  // remembers that across this step's unmounts. Listed under "Recommended
  // for you" whatever the purpose's own recommendations are, so the
  // candidate sees what they arrived with.
  preselectedRecommendation?: RecommendedList | null
  preselectedRecommendationApplied?: boolean
  onPreselectedRecommendationApplied?: () => void
  // Serve's civic panel as an audience, from useOutreachAudience: the first
  // card, members only. Null (or `show` false) leaves the step as it was.
  civicPanel?: CivicPanelAudience | null
  // Robocall's free election-eve offer: its list, shown in a "Free offer"
  // section of its own between the recommendations and the saved lists, and
  // never under "Recommended for you" (even when carried in). `note` is the
  // line under the heading; `onPicked` fires when its card is tapped.
  freeOffer?: {
    recommendation: RecommendedList
    note: string
    onPicked: () => void
  } | null
  // The saved list's reachable count for THIS channel (reachability[key] from
  // the list detail): null while loading or when the aggregate failed
  // server-side, in which case we show "couldn't count" rather than zero.
  reachableCount: number | null
  // Of reachableCount, the new contacts an import added, named like
  // universeNewContactsCount.
  reachableNewContactsCount?: number
  reachableLoading: boolean
  // The saved list's total people count, for copy.reachableOfTotalLine.
  // Optional so channels without the delta line pass nothing.
  selectedListTotal?: number | null
  // 0 for a free channel (phone banking) — the cost line and the per-contact
  // rate are omitted entirely rather than rendering "for $0.00".
  pricePerContact: number
  // In-flow list builder (the CRM wizard's dumb steps re-hosted here).
  builderFilters: VoterFileFilters
  onBuilderFiltersChange: (filters: VoterFileFilters) => void
  builderSupportStatus: SupportStatusRollup[]
  builderPrecincts: string[]
  onBuilderPrecinctsChange: (value: string[]) => void
  precinctOptions: PrecinctOptionsResult
  // The builder's "Imported in" group. Optional so a surface that leaves it
  // out keeps the builder as it was.
  builderContactUploadIds?: string[]
  onBuilderContactUploadIdsChange?: (value: string[]) => void
  importedIn?: ImportedInOptionsResult
  onBuilderSupportStatusChange: (value: SupportStatusRollup[]) => void
  builderName: string
  onBuilderNameChange: (name: string) => void
  // Gates party/voter-likely pills in the builder (VoterFileStep) for elected
  // officials; resolved by the feature via useOutreachAudience.
  isElectedOfficial: boolean
  builderCount: number | undefined
  builderCounting: boolean
  builderCapError: boolean
  builderCountErrorMessage: string | undefined
  // A secondary action under the price, on its own row (the Win text's
  // opt-out list).
  belowPrice?: ReactNode
  // For a channel whose reach is not the list's size (the Win text's
  // distinct, opt-out-scrubbed numbers): the count of a saved list, or of the
  // universe for null. The cards and the universe row read it, selected or
  // not, and reachableCount must come from the same count, so one audience
  // shows one number. Undefined keeps an option's own count.
  countedReach?: (listId: number | null) => CountedReach | undefined
}

const money = (n: number): string =>
  n.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

export const OutreachAudienceStep = ({
  channel,
  copy,
  leadCard,
  mode,
  lists,
  listsLoading,
  selectedId,
  onSelect,
  universeName,
  universeListId,
  universeCount,
  universeNewContactsCount = 0,
  universeLoading,
  onSelectUniverse,
  universePending,
  universeError,
  universeDefault = false,
  listCounts,
  imports,
  onPickerBodyAction,
  onPickerOpenChange,
  onStartBuilder,
  recommendations,
  recommendationsLoading,
  recommendationsError,
  recommendedListsChannel,
  onCreateRecommendedList,
  onRecommendationReused,
  selectedRecommendation,
  onSelectRecommendation,
  createRecommendedListError = null,
  preselectedRecommendation = null,
  preselectedRecommendationApplied = false,
  onPreselectedRecommendationApplied,
  freeOffer = null,
  civicPanel = null,
  reachableCount,
  reachableNewContactsCount = 0,
  reachableLoading,
  selectedListTotal = null,
  pricePerContact,
  builderFilters,
  onBuilderFiltersChange,
  builderSupportStatus,
  builderPrecincts,
  onBuilderPrecinctsChange,
  precinctOptions,
  builderContactUploadIds,
  onBuilderContactUploadIdsChange,
  importedIn,
  onBuilderSupportStatusChange,
  builderName,
  onBuilderNameChange,
  isElectedOfficial,
  builderCount,
  builderCounting,
  builderCapError,
  builderCountErrorMessage,
  belowPrice,
  countedReach,
}: OutreachAudienceStepProps) => {
  const [open, setOpen] = useState(false)
  const { enabled: citizenPanelsEnabled } =
    useServeCitizenPanelsFlag(isElectedOfficial)
  // The recommendation whose card the candidate tapped, opening the
  // naming drawer. Cleared on drawer close (cancel) or on a successful
  // submit; either way the picker returns to its default state.
  const [pendingRecommendation, setPendingRecommendation] =
    useState<RecommendedList | null>(null)
  // The picker sits inside OutreachSheet (vaul Drawer), and vaul installs
  // `react-remove-scroll` on <body>. A popover portalled to document.body
  // (Radix's default) lands OUTSIDE the drawer's scroll-allowed scope, so
  // wheel/touch events on the popover content are silently dropped. Portal
  // into an element inside the drawer's scope instead — this ref, placed on
  // the picker's own root div — and scroll works.
  const pickerRootRef = useRef<HTMLDivElement | null>(null)
  const civicPanelSelected =
    civicPanel !== null &&
    civicPanel.listId !== null &&
    civicPanel.listId === selectedId
  const showCivicPanel = civicPanel?.show === true
  const active = lists.find((l) => l.id === selectedId) ?? null
  // Both derived from the hook's resolved id, so this step cannot disagree
  // with the hook about which row is the universe.
  const universeResolved = universeListId !== null
  const universeSelected =
    (universeResolved && universeListId === selectedId) ||
    (universeDefault && selectedId === null)
  const universeLabel = copy.universeLabel ?? universeName
  // Derived once and read by BOTH the empty state and the rows below, so the
  // two cannot disagree: the universe has its own row at the top, so an org
  // whose only saved list IS the universe list has no ordinary rows to show
  // and does still owe the empty-state line.
  const otherLists = lists.filter(
    (list) =>
      list.id !== universeListId &&
      !(showCivicPanel && list.id === civicPanel?.listId),
  )
  const shownLists = imports
    ? importPickerLists(
        otherLists,
        selectedId,
        imports.options.map((upload) => upload.id),
      )
    : otherLists
  // The three nouns this step states itself, rather than reading from `copy`:
  // a surface's OutreachAudienceCopy covers the titles and bodies, but these
  // sit inside shared controls. Serve never says "voter", so they key off the
  // same flag that strips the Win-only filter fields below.
  const peopleNoun = isElectedOfficial ? 'constituents' : 'voters'
  const emptyPickerLabel = isElectedOfficial
    ? 'Choose a constituent list'
    : 'Choose a voter list'
  const pickerBody =
    copy.pickerBodyAction && onPickerBodyAction ? (
      <>
        {copy.pickerBody}{' '}
        <Button
          type="button"
          variant="link"
          className="inline h-auto p-0 font-medium text-primary"
          onClick={onPickerBodyAction}
        >
          {copy.pickerBodyAction}
        </Button>
      </>
    ) : (
      copy.pickerBody
    )
  // Totals keep the new contacts in, so the price stays the total's; only the
  // words split them out.
  const reachLine = (count: number, newContactsCount: number): string =>
    copy.reachLine
      ? copy.reachLine(count)
      : isElectedOfficial || newContactsCount <= 0
        ? `${copy.reachVerb} ${count.toLocaleString()} ${copy.reachNoun}`
        : count <= newContactsCount
          ? `${copy.reachVerb} ${WIN_NEW_CONTACTS_LABELS.newContacts(newContactsCount)}`
          : `${copy.reachVerb} ${(count - newContactsCount).toLocaleString()} ${copy.reachNoun} and ${WIN_NEW_CONTACTS_LABELS.newContacts(newContactsCount)}`

  const universeReach = countedReach?.(universeListId)
  const universeCountLine = universeReach
    ? universeReach.state === 'counting'
      ? 'Counting…'
      : universeReach.state === 'failed'
        ? "We couldn't count this list right now."
        : reachLine(universeReach.count, universeNewContactsCount)
    : universeLoading || universeCount === null
      ? 'Counting…'
      : reachLine(universeCount, universeNewContactsCount)
  const cardCountOverride = (recommendation: RecommendedList) => {
    const reach =
      recommendation.existingFilterId === null
        ? undefined
        : countedReach?.(recommendation.existingFilterId)
    return reach ? { reach, pricePerContact } : undefined
  }

  // The carried-in recommendation, applied once the picker can act on it:
  // its saved list selected when the picker has that row, the card itself
  // selected otherwise — an existingFilterId whose row is gone (deleted in
  // the CRM since) falls through to the card, which is what it described
  // anyway.
  // The hook's `applied` flag is the guard between renders; the ref covers
  // the same commit, since the callbacks below are fresh closures per render.
  const appliedVariantRef = useRef<string | null>(null)
  useEffect(() => {
    if (
      mode !== 'picker' ||
      !preselectedRecommendation ||
      preselectedRecommendationApplied ||
      appliedVariantRef.current === preselectedRecommendation.variant ||
      listsLoading ||
      recommendationsLoading
    ) {
      return
    }
    appliedVariantRef.current = preselectedRecommendation.variant
    const { existingFilterId } = preselectedRecommendation
    if (
      existingFilterId !== null &&
      lists.some((list) => list.id === existingFilterId)
    ) {
      onRecommendationReused(preselectedRecommendation)
      onSelect(existingFilterId)
    } else {
      onSelectRecommendation(preselectedRecommendation)
    }
    onPreselectedRecommendationApplied?.()
  }, [
    mode,
    preselectedRecommendation,
    preselectedRecommendationApplied,
    listsLoading,
    recommendationsLoading,
    lists,
    onRecommendationReused,
    onSelect,
    onSelectRecommendation,
    onPreselectedRecommendationApplied,
  ])

  const purposeCards =
    preselectedRecommendation &&
    !recommendations.some(
      (recommendation) =>
        recommendation.variant === preselectedRecommendation.variant,
    )
      ? [preselectedRecommendation, ...recommendations]
      : recommendations
  // The offer has its own section, so a carried-in offer card lands there.
  const cards = purposeCards.filter(
    (recommendation) => recommendation.variant !== ROBOCALL_FREE_OFFER_VARIANT,
  )

  // A tap on a recommendation: a list not saved yet opens the naming drawer,
  // one already saved is selected as it is.
  const pickRecommendation = (recommendation: RecommendedList) => {
    if (recommendation.existingFilterId === null) {
      setPendingRecommendation(recommendation)
      return
    }
    onRecommendationReused(recommendation)
    onSelect(recommendation.existingFilterId)
  }

  // One row shape for every saved list and import in the popover.
  const pickerRow = (row: {
    key: string | number
    name: string
    countLine?: string
    on: boolean
    pending?: boolean
    disabled?: boolean
    onClick: () => void
  }) => (
    <button
      key={row.key}
      type="button"
      disabled={row.disabled}
      onClick={row.onClick}
      className={cn(
        'flex w-full items-center justify-between gap-3 p-4 text-left transition-colors hover:bg-muted disabled:opacity-60',
        row.on && 'bg-muted',
      )}
    >
      <span className="min-w-0">
        <span className="block truncate font-medium text-foreground">
          {row.name}
        </span>
        {row.countLine !== undefined && (
          <span className="block text-sm text-muted-foreground">
            {row.countLine}
          </span>
        )}
      </span>
      {row.pending ? (
        <Loader2Icon className="size-5 shrink-0 animate-spin text-primary" />
      ) : (
        row.on && <CheckIcon className="size-5 shrink-0 text-primary" />
      )}
    </button>
  )
  const listRow = (list: SegmentResponse) => {
    const listCount = listCounts?.get(list.id)
    return pickerRow({
      key: list.id,
      name: list.name ?? `List ${list.id}`,
      countLine:
        typeof listCount === 'number' ? reachLine(listCount, 0) : undefined,
      on: list.id === selectedId,
      onClick: () => {
        onSelect(list.id)
        setOpen(false)
      },
    })
  }
  const createRow = (
    <button
      type="button"
      onClick={() => {
        setOpen(false)
        onStartBuilder()
      }}
      className="flex w-full items-center gap-3 p-4 text-left transition-colors hover:bg-muted"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-light">
        <PlusIcon className="size-4 text-primary" />
      </span>
      <span className="min-w-0">
        <span className="block font-medium text-primary">
          Create a new list
        </span>
        <span className="block text-sm text-muted-foreground">
          Build a custom audience
        </span>
      </span>
    </button>
  )

  if (mode === 'name') {
    return (
      <div className="space-y-6">
        <Intro channel={channel} title={copy.nameTitle} body={copy.nameBody} />
        <NameStep
          name={builderName}
          onNameChange={onBuilderNameChange}
          count={builderCount}
          isCounting={builderCounting}
          isCapError={builderCapError}
          countErrorMessage={builderCountErrorMessage}
          peopleNoun={peopleNoun}
        />
      </div>
    )
  }

  if (mode === 'filters') {
    return (
      <div className="space-y-6">
        <Intro
          channel={channel}
          title={copy.filtersTitle}
          body={copy.filtersBody}
        />
        {copy.filtersHint && (
          <p className="text-sm text-muted-foreground">{copy.filtersHint}</p>
        )}
        <VoterFileStep
          filters={builderFilters}
          onFiltersChange={onBuilderFiltersChange}
          supportStatus={builderSupportStatus}
          onSupportStatusChange={onBuilderSupportStatusChange}
          precincts={builderPrecincts}
          onPrecinctsChange={onBuilderPrecinctsChange}
          precinctOptions={precinctOptions}
          contactUploadIds={builderContactUploadIds}
          onContactUploadIdsChange={onBuilderContactUploadIdsChange}
          importedIn={importedIn}
          isElectedOfficial={isElectedOfficial}
          // Back from the name step lands here, and an accepted
          // recommendation writes independentAffinity / ideology* /
          // hasAnyPhone into the draft. Without this those criteria are
          // active and invisible — the transform is key-driven, not
          // render-driven, so they persist onto the created list and the
          // candidate has no control to clear them with.
          showRecommendedListFilters
          showCitizenPanelFilters={citizenPanelsEnabled}
        />
      </div>
    )
  }

  // Unified landing skeleton: keep the initial fetch of saved lists and the
  // recommendations query behind one silent skeleton rather than two
  // staggered spinners in different regions. The reachable-count fetch that
  // fires when a candidate picks a list stays inline on the trigger card —
  // it is a user-initiated follow-up, not part of the landing.
  const initialLoading = listsLoading || recommendationsLoading

  if (initialLoading) {
    return (
      <div className="space-y-6">
        <Intro channel={channel} title={copy.pickerTitle} body={pickerBody} />
        <div
          data-testid="outreach-audience-loading"
          aria-busy="true"
          aria-live="polite"
          className="space-y-6"
        >
          <div className="space-y-2">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-24 w-full rounded-xl" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-16 w-full rounded-xl" />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div ref={pickerRootRef} className="space-y-6">
      <Intro channel={channel} title={copy.pickerTitle} body={pickerBody} />

      {leadCard}

      {freeOffer && recommendedListsChannel && (
        <div className="space-y-2" data-testid="free-offer-section">
          <RecommendedListCard
            recommendation={freeOffer.recommendation}
            channel={recommendedListsChannel}
            className={FREE_OFFER_CARD_CLASS}
            overline={<FreeOfferLabel className="mb-1" />}
            countOverride={cardCountOverride(freeOffer.recommendation)}
            selected={
              selectedRecommendation?.variant ===
                freeOffer.recommendation.variant ||
              (freeOffer.recommendation.existingFilterId !== null &&
                freeOffer.recommendation.existingFilterId === selectedId)
            }
            onSelect={() => {
              freeOffer.onPicked()
              pickRecommendation(freeOffer.recommendation)
            }}
          />
          <p className="text-sm text-muted-foreground">{freeOffer.note}</p>
        </div>
      )}

      {(showCivicPanel ||
        recommendationsLoading ||
        recommendationsError ||
        cards.length > 0) && (
        <div className="space-y-2">
          <p className="text-xs font-bold uppercase text-primary">
            Recommended for you
          </p>
          {recommendationsLoading ? (
            <div
              data-testid="recommended-lists-loading"
              className="flex items-center gap-1.5 text-sm text-muted-foreground"
            >
              <Loader2Icon className="size-3.5 animate-spin" />
              Finding your best audiences…
            </div>
          ) : (
            <div className="space-y-2">
              {/* First: the official's own civic panel, members only. */}
              {civicPanel && showCivicPanel && (
                <Card
                  role="button"
                  tabIndex={0}
                  aria-pressed={civicPanelSelected}
                  aria-busy={civicPanel.pending}
                  data-testid="civic-panel-audience-card"
                  onClick={() => {
                    if (civicPanel.pending) return
                    if (civicPanel.listId !== null) {
                      onSelect(civicPanel.listId)
                      return
                    }
                    void civicPanel.resolve().then((id) => {
                      if (id !== null) onSelect(id)
                    })
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    event.currentTarget.click()
                  }}
                  className={cn(
                    'cursor-pointer flex-row items-center justify-between gap-3 p-4 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-primary-focus',
                    !civicPanelSelected && 'hover:border-primary/50',
                    civicPanelSelected && 'border-primary bg-primary/5',
                  )}
                >
                  <span className="min-w-0 space-y-1">
                    <span className="block font-medium text-foreground">
                      {CIVIC_PANEL_AUDIENCE_NAME}
                    </span>
                    <span className="block text-sm text-muted-foreground">
                      Only the constituents on your civic panel.
                    </span>
                    <span className="block text-sm text-muted-foreground">
                      {civicPanel.members.toLocaleString()} people
                    </span>
                  </span>
                  {civicPanel.pending ? (
                    <Loader2Icon className="size-5 shrink-0 animate-spin text-primary" />
                  ) : (
                    civicPanelSelected && (
                      <CheckIcon className="size-5 shrink-0 text-primary" />
                    )
                  )}
                </Card>
              )}
              {civicPanel?.error && !civicPanel.pending && (
                <p
                  data-testid="civic-panel-audience-error"
                  className="text-sm text-destructive"
                >
                  Couldn&apos;t build that list. Try again.
                </p>
              )}
              {/* The purpose's own cards failed to load; a carried-in card
                  came from its own query and is still worth showing. */}
              {recommendationsError && (
                <p
                  data-testid="recommended-lists-error"
                  className="text-sm text-destructive"
                >
                  We couldn&apos;t load recommendations right now.
                </p>
              )}
              {recommendedListsChannel &&
                cards.map((recommendation) => (
                  <RecommendedListCard
                    key={recommendation.variant}
                    recommendation={recommendation}
                    channel={recommendedListsChannel}
                    countOverride={cardCountOverride(recommendation)}
                    selected={
                      selectedRecommendation?.variant ===
                        recommendation.variant ||
                      (recommendation.existingFilterId !== null &&
                        recommendation.existingFilterId === selectedId)
                    }
                    onSelect={() => pickRecommendation(recommendation)}
                  />
                ))}
              {createRecommendedListError && pendingRecommendation === null && (
                <p
                  data-testid="recommended-list-create-error"
                  className="text-sm text-destructive"
                >
                  {createRecommendedListError}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <div className="space-y-2">
        <Overline>All lists</Overline>
        <Popover
          open={open}
          onOpenChange={(next) => {
            onPickerOpenChange(next)
            setOpen(next)
          }}
        >
          <PopoverTrigger asChild>
            <Card
              role="button"
              tabIndex={0}
              className="cursor-pointer flex-row items-center justify-between gap-3 p-4 transition-colors hover:border-primary/50"
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-foreground">
                  {listsLoading
                    ? 'Loading your lists…'
                    : ((universeSelected ? universeLabel : null) ??
                      active?.name ??
                      // When recommendations sit above the picker, the
                      // picker's role shifts to "here's where your saved
                      // lists are" — the primary control is the card up
                      // top. A plain "Choose a voter list" reads as
                      // instructing the candidate to ignore what they
                      // were just offered. Same conditional door
                      // knocking's WhoStep already applies.
                      (cards.length > 0 || showCivicPanel
                        ? 'View your lists here'
                        : emptyPickerLabel))}
                </p>
                {!active &&
                  universeSelected &&
                  (universeReach !== undefined ||
                    universeLoading ||
                    universeCount !== null) && (
                    <p className="text-sm text-muted-foreground">
                      {universeCountLine}
                    </p>
                  )}
                {active && (
                  <p className="text-sm text-muted-foreground">
                    {reachableLoading ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Loader2Icon className="size-3.5 animate-spin" />
                        Counting reachable {peopleNoun}…
                      </span>
                    ) : reachableCount !== null ? (
                      <>
                        {reachLine(reachableCount, reachableNewContactsCount)}
                        {pricePerContact > 0 &&
                          ` for $${money(outreachCostCents(reachableCount, pricePerContact) / 100)}`}
                      </>
                    ) : (
                      "We couldn't count this list right now."
                    )}
                  </p>
                )}
                {active &&
                  !reachableLoading &&
                  reachableCount !== null &&
                  selectedListTotal !== null &&
                  selectedListTotal > reachableCount &&
                  copy.reachableOfTotalLine && (
                    <p className="text-sm text-muted-foreground">
                      {copy.reachableOfTotalLine(
                        reachableCount,
                        selectedListTotal,
                      )}
                    </p>
                  )}
              </div>
              <ChevronDownIcon
                className={cn(
                  'size-5 shrink-0 text-muted-foreground transition-transform',
                  open && 'rotate-180',
                )}
              />
            </Card>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            sideOffset={4}
            // Portal into the picker's own root — see the ref declaration
            // above for why the default body portal breaks scroll here.
            container={pickerRootRef.current}
            className="max-h-80 w-[var(--radix-popover-trigger-width)] overflow-y-auto p-0"
          >
            <div className="divide-y divide-border">
              {/* First, as on the CRM lists index. Every audience picker owes
                  the candidate the option of their whole constituency, and
                  this was the one surface that did not offer it. */}
              {universeName !== null && (
                <button
                  type="button"
                  disabled={universePending}
                  onClick={() => {
                    if (universeListId !== null) {
                      setOpen(false)
                      onSelect(universeListId)
                      return
                    }
                    // The popover stays open across the create, for two
                    // reasons: the pending spinner lives inside it, and a
                    // failure has to land somewhere the candidate is still
                    // looking. Closing first made both invisible — a tap that
                    // silently did nothing.
                    //
                    // Selected through `onSelect` rather than inside the hook,
                    // so picking the universe clears a pressed recommendation
                    // and runs each flow's own audience-change side effects —
                    // SmsFlow's stale phone-list token above all. Bypassing it
                    // let a carried-in card be saved instead of everyone.
                    void onSelectUniverse().then((id) => {
                      if (id === null) return
                      onSelect(id)
                      setOpen(false)
                    })
                  }}
                  className={cn(
                    'flex w-full items-center justify-between gap-3 p-4 text-left transition-colors hover:bg-muted disabled:opacity-60',
                    universeSelected && 'bg-muted',
                  )}
                >
                  <span className="min-w-0">
                    <span className="block font-medium text-foreground">
                      {universeLabel}
                    </span>
                    <span className="block text-sm text-muted-foreground">
                      {universeCountLine}
                    </span>
                  </span>
                  {universePending ? (
                    <Loader2Icon className="size-5 shrink-0 animate-spin text-primary" />
                  ) : (
                    universeSelected && (
                      <CheckIcon className="size-5 shrink-0 text-primary" />
                    )
                  )}
                </button>
              )}
              {universeError && !universePending && (
                <p
                  data-testid="universe-create-error"
                  className="px-4 pb-4 text-sm text-destructive"
                >
                  Couldn&apos;t build that list. Try again.
                </p>
              )}
              {!imports && createRow}
              {!imports && otherLists.length === 0 && !listsLoading && (
                <p className="p-4 text-sm text-muted-foreground">
                  No saved lists yet.
                </p>
              )}
              {imports && imports.options.length > 0 && (
                <div role="group" aria-label="Your imports">
                  <p className={cn(FILTER_GROUP_LABEL_CLASSNAME, 'px-4 pt-3')}>
                    Your imports
                  </p>
                  {imports.options.map((upload) => {
                    const count = imports.counts.get(upload.id)
                    return pickerRow({
                      key: upload.id,
                      name: upload.name,
                      countLine:
                        typeof count === 'number'
                          ? reachLine(count, 0)
                          : undefined,
                      on:
                        active !== null &&
                        importListUploadId(active) === upload.id,
                      pending: imports.pendingId === upload.id,
                      disabled: imports.pendingId !== null,
                      onClick: () => {
                        // Open across the create, as for the universe row.
                        void imports.onSelect(upload).then((id) => {
                          if (id === null) return
                          onSelect(id)
                          setOpen(false)
                        })
                      },
                    })
                  })}
                  {imports.error && imports.pendingId === null && (
                    <p
                      data-testid="import-list-create-error"
                      className="px-4 pb-4 text-sm text-destructive"
                    >
                      Couldn&apos;t build that list. Try again.
                    </p>
                  )}
                </div>
              )}
              {imports && shownLists.length > 0 && (
                <div role="group" aria-label="Your lists">
                  <p className={cn(FILTER_GROUP_LABEL_CLASSNAME, 'px-4 pt-3')}>
                    Your lists
                  </p>
                  {shownLists.map(listRow)}
                </div>
              )}
              {!imports && otherLists.map(listRow)}
              {imports && createRow}
            </div>
          </PopoverContent>
        </Popover>
      </div>
      {belowPrice ? (
        <div className="flex flex-col items-start gap-3">
          {pricePerContact > 0 && (
            <p className="text-sm text-muted-foreground">
              {copy.unitCostLabel} ${pricePerContact.toFixed(3)}
            </p>
          )}
          {belowPrice}
        </div>
      ) : (
        pricePerContact > 0 && (
          <p className="text-sm text-muted-foreground">
            {copy.unitCostLabel} ${pricePerContact.toFixed(3)}
          </p>
        )
      )}
      <RecommendedListNameDrawer
        open={pendingRecommendation !== null}
        onOpenChange={(next) => {
          if (!next) setPendingRecommendation(null)
        }}
        defaultName={
          pendingRecommendation
            ? savedRecommendedListName(pendingRecommendation)
            : ''
        }
        onSubmit={async (name) => {
          if (!pendingRecommendation) return
          await onCreateRecommendedList(pendingRecommendation, name)
          setPendingRecommendation(null)
        }}
      />
    </div>
  )
}
