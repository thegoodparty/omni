'use client'

import { Button, ToggleGroup, ToggleGroupItem } from '@styleguide'
import filterSections from '../../shared/filters.config'
import {
  FILTER_GROUP_LABEL_CLASSNAME,
  PILL_TOGGLE_ITEM_CLASSNAME,
} from '../shared/constants'
import { sentenceCase } from '../shared/labels.util'
import {
  ANY_PHONE_FIELD,
  CIVIC_PANEL_FIELD,
  CIVIC_PANEL_JOINED_BY_FIELD,
  CIVIC_PANEL_JOINED_WHEN_FIELD,
  CONTACT_HISTORY_FIELD,
  LAST_ASKED_FIELD,
  LAST_ASKED_RANGE_FIELD,
  ANY_PHONE_FILTER_KEY,
  RECOMMENDED_LIST_FILTER_FIELDS,
  SPECIFIC_PHONE_FILTER_KEYS,
  WIN_ONLY_RECOMMENDED_FIELD_KEYS,
} from '../shared/recommendedListFilters.config'
import {
  SOURCE_OPTIONS,
  SUPPORT_STATUS_OPTIONS,
  VOTED_STATUS_OPTIONS,
  type PeopleFilterSource,
} from '../shared/activityConditionOptions'
import type { SupportStatusRollup } from '../shared/contacts-types'
import type { VotedStatus } from '@goodparty_org/contracts'
import {
  hasAnyVoterFileSelection,
  type VoterFileFilters,
} from '../shared/voterFileFilterTransform.util'
import DayRangeFilter from './DayRangeFilter'
import ImportedInFilter from './ImportedInFilter'
import PrecinctFilter from './PrecinctFilter'
import type { ImportedInOptionsResult } from './useImportedInOptions'
import type { PrecinctOptionsResult } from './usePrecinctOptions'

interface VoterFileStepProps {
  filters: VoterFileFilters
  onFiltersChange: (filters: VoterFileFilters) => void
  supportStatus: SupportStatusRollup[]
  onSupportStatusChange: (value: SupportStatusRollup[]) => void
  // "Voted in election", Win only. Optional: only Voter Data's Create a list
  // passes it, so the other surfaces that share this step don't gain it.
  votedStatus?: VotedStatus[]
  onVotedStatusChange?: (value: VotedStatus[]) => void
  // "Source": which people the list draws from. Optional for the same reason
  // as votedStatus. Win passes the voter file and imports (with Import
  // contacts on); Serve passes only the resident sign-up, and only when its
  // office has residents — the one value that can be true there.
  source?: PeopleFilterSource[]
  onSourceChange?: (value: PeopleFilterSource[]) => void
  sourceOptions?: typeof SOURCE_OPTIONS
  // "Imported in", Win and Serve: the org's imports by name. Optional for
  // the same reason as source; door knocking passes none. Shown once there
  // is an import to pick, or a saved one to remove.
  contactUploadIds?: string[]
  onContactUploadIdsChange?: (value: string[]) => void
  importedIn?: ImportedInOptionsResult
  precincts: string[]
  onPrecinctsChange: (value: string[]) => void
  // Fetched by the caller, not here: this component stays dumb (same reason
  // isElectedOfficial is resolved upstream), and both callers already own a
  // React Query context that a bare render of this component does not.
  precinctOptions: PrecinctOptionsResult
  isElectedOfficial: boolean
  // Whether to render the recommended-list groups. Visibility only: the keys
  // serialize either way (voterFileFilterTransform.util.ts). Defaults false
  // so the surfaces that share this step and must NOT gain these groups
  // (door-knocking's WhoStep, TurfDetailsSheet) stay unchanged.
  showRecommendedListFilters?: boolean
  // The civic panel groups (Serve) and Contact history (Win), behind
  // serve-citizen-panels. Resolved upstream for the same reason as
  // isElectedOfficial.
  showCitizenPanelFilters?: boolean
}

// filters.config.ts's "General Information" section key for Contacts Made:
// rendered directly ABOVE the hardcoded Support status block (ENG-10839,
// prototype order), and Win-only (stripped for Serve like political_party).
const CONTACTS_MADE_FIELD_KEY = 'contacts_made'

// The wizard renders every other filters.config.ts field BELOW Support
// status, in the Lovable prototype's order (ENG-10847; supersedes the
// ENG-10838 single-field pull-out). Support status is a hardcoded block with
// no config entry, so no filters.config.ts reorder could express this — and
// the config's section order must stay untouched anyway because
// door-knocking's WhoStep renders it directly. Fields the prototype
// doesn't have (gender, cell phone, landline) trail at the end; a config
// field missing from this array still renders, after the ordered set.
const FIELD_ORDER_BELOW_SUPPORT_STATUS = [
  'voter_likely',
  'early_vote',
  'political_party',
  'age',
  'marital_status',
  'children',
  'veteran_status',
  'homeowner',
  'business_owner',
  'education',
  'income_ranges',
  'language',
  'ethnicity',
  'independent_affinity',
  'ideology',
  'gender',
  'any_phone',
  'cell_phone',
  'landline',
]

// Step 2 of the voter-file branch (ENG-10721 locked-prototype parity): pill
// toggles over the same filters.config.ts sections/options the original
// checkbox rendering used — the filter dimensions and the backend payload
// shape (voterFileFilterTransform.util.ts) are unchanged, only the control
// chrome is new.
export default function VoterFileStep({
  filters,
  onFiltersChange,
  supportStatus,
  onSupportStatusChange,
  votedStatus = [],
  onVotedStatusChange,
  source = [],
  onSourceChange,
  sourceOptions = [],
  contactUploadIds = [],
  onContactUploadIdsChange,
  importedIn,
  precincts,
  onPrecinctsChange,
  precinctOptions,
  isElectedOfficial,
  showRecommendedListFilters = false,
  showCitizenPanelFilters = false,
}: VoterFileStepProps) {
  // Political party doesn't apply to an elected official's constituent file.
  // Contacts Made is Win-only the same way (campaign activity has no Serve
  // equivalent), and so is Voter Likelihood: an elected official serves
  // everyone in the district, so segmenting constituents by how reliably
  // they vote has no Serve meaning.
  const orderIndex = (key: string) => {
    const index = FIELD_ORDER_BELOW_SUPPORT_STATUS.indexOf(key)
    return index === -1 ? FIELD_ORDER_BELOW_SUPPORT_STATUS.length : index
  }

  // Affinity and ideology are Win-only for the same reason political party
  // is — gp-api 400s both for an eo- org, so neither may be selectable
  // there. Any-phone stays, being plain contactability. This strip is the
  // permanent product rule; showRecommendedListFilters is the flag.
  const recommendedListFields = showRecommendedListFilters
    ? [...RECOMMENDED_LIST_FILTER_FIELDS, ANY_PHONE_FIELD].filter(
        (field) =>
          !isElectedOfficial ||
          !WIN_ONLY_RECOMMENDED_FIELD_KEYS.includes(field.key),
      )
    : []

  const fieldsBelowSupportStatus = [
    ...filterSections.flatMap((section) => section.fields),
    ...recommendedListFields,
  ]
    .filter(
      (field) =>
        field.key !== CONTACTS_MADE_FIELD_KEY &&
        (!isElectedOfficial ||
          (field.key !== 'political_party' &&
            field.key !== 'voter_likely' &&
            field.key !== 'early_vote' &&
            field.key !== 'ethnicity')),
    )
    .sort((a, b) => orderIndex(a.key) - orderIndex(b.key))

  const contactsMadeField = filterSections
    .flatMap((section) => section.fields)
    .find((field) => field.key === CONTACTS_MADE_FIELD_KEY)

  const selectedOptionsForField = (
    options: Array<{ key: string; label: string }>,
  ): string[] =>
    options.filter((option) => filters[option.key]).map((option) => option.key)

  const handleFieldValueChange = (
    options: Array<{ key: string; label: string }>,
    values: string[],
  ) => {
    const selected = new Set(values)
    const updated = { ...filters }
    options.forEach((option) => {
      updated[option.key] = selected.has(option.key)
    })
    // "Has any phone" is the OR of cell and landline, which AND together, so
    // holding it alongside either narrows to the specific number and reads
    // as a bug. Whichever side the user just touched wins.
    if (updated[ANY_PHONE_FILTER_KEY]) {
      if (options.some((option) => option.key === ANY_PHONE_FILTER_KEY)) {
        SPECIFIC_PHONE_FILTER_KEYS.forEach((key) => {
          updated[key] = false
        })
      } else if (SPECIFIC_PHONE_FILTER_KEYS.some((key) => updated[key])) {
        updated[ANY_PHONE_FILTER_KEY] = false
      }
    }
    onFiltersChange(updated)
  }

  const hasAnySelection = hasAnyVoterFileSelection(
    filters,
    supportStatus,
    precincts,
    votedStatus,
    source,
    contactUploadIds,
  )

  const handleClearFilters = () => {
    onFiltersChange({})
    onSupportStatusChange([])
    onVotedStatusChange?.([])
    onSourceChange?.([])
    onContactUploadIdsChange?.([])
    onPrecinctsChange([])
  }

  const renderField = (
    field: {
      key: string
      label: string
      options: Array<{ key: string; label: string }>
    },
    below?: React.ReactNode,
  ) => {
    const selectedOptions = selectedOptionsForField(field.options)
    const allSelected = selectedOptions.length === field.options.length

    return (
      <div key={field.key} className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h4 className={FILTER_GROUP_LABEL_CLASSNAME}>
            {sentenceCase(field.label)}
          </h4>
          {field.options.length > 1 && (
            <Button
              type="button"
              variant="link"
              size="small"
              className="h-auto border-none p-0 text-xs"
              onClick={() =>
                handleFieldValueChange(
                  field.options,
                  allSelected ? [] : field.options.map((option) => option.key),
                )
              }
            >
              {allSelected ? 'Clear' : 'Select all'}
            </Button>
          )}
        </div>
        <ToggleGroup
          type="multiple"
          value={selectedOptions}
          onValueChange={(values) =>
            handleFieldValueChange(field.options, values)
          }
          aria-label={field.label}
          className="flex flex-wrap gap-2"
        >
          {field.options.map((option) => (
            <ToggleGroupItem
              key={option.key}
              value={option.key}
              className={PILL_TOGGLE_ITEM_CLASSNAME}
            >
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {below}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Filters</h3>
        {hasAnySelection && (
          <Button
            type="button"
            variant="link"
            size="small"
            className="h-auto border-none p-0 text-xs"
            onClick={handleClearFilters}
          >
            Clear filters
          </Button>
        )}
      </div>

      {onSourceChange && sourceOptions.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h4 className={FILTER_GROUP_LABEL_CLASSNAME}>Source</h4>
            <Button
              type="button"
              variant="link"
              size="small"
              className="h-auto border-none p-0 text-xs"
              onClick={() =>
                onSourceChange(
                  source.length === sourceOptions.length
                    ? []
                    : sourceOptions.map((option) => option.value),
                )
              }
            >
              {source.length === sourceOptions.length ? 'Clear' : 'Select all'}
            </Button>
          </div>
          <ToggleGroup
            type="multiple"
            value={source}
            onValueChange={(values) =>
              onSourceChange(values as PeopleFilterSource[])
            }
            aria-label="Source"
            className="flex flex-wrap gap-2"
          >
            {sourceOptions.map((option) => (
              <ToggleGroupItem
                key={option.value}
                value={option.value}
                className={PILL_TOGGLE_ITEM_CLASSNAME}
              >
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      )}

      {onContactUploadIdsChange &&
        importedIn &&
        (importedIn.options.length > 0 || contactUploadIds.length > 0) && (
          <ImportedInFilter
            importedIn={importedIn}
            selected={contactUploadIds}
            onChange={onContactUploadIdsChange}
          />
        )}

      {/* First group on the step after Win's Source, per the locked
          prototype: Precinct sits
          above Prior contacts made. Offered to Win and Serve alike — a
          precinct is a subdivision of the district an official already
          serves, so unlike party or voter likelihood it has a plain Serve
          meaning. */}
      <PrecinctFilter
        options={precinctOptions.options}
        selected={precincts}
        onChange={onPrecinctsChange}
        isLoading={precinctOptions.isLoading}
        isError={precinctOptions.isError}
        onRetry={precinctOptions.refetch}
        isServe={isElectedOfficial}
      />

      {!isElectedOfficial &&
        contactsMadeField &&
        renderField(contactsMadeField)}

      {/* Serve's own groups, where Win's prior contacts sit: the official's
          civic panel, how and when its members joined, and when the office
          last asked anyone. */}
      {showCitizenPanelFilters && isElectedOfficial && (
        <>
          {renderField(CIVIC_PANEL_FIELD)}
          {renderField(CIVIC_PANEL_JOINED_BY_FIELD)}
          <div className="flex flex-col gap-2">
            <h4 className={FILTER_GROUP_LABEL_CLASSNAME}>
              {CIVIC_PANEL_JOINED_WHEN_FIELD.label}
            </h4>
            <DayRangeFilter
              field={CIVIC_PANEL_JOINED_WHEN_FIELD}
              filters={filters}
              onFiltersChange={onFiltersChange}
            />
          </div>
          {renderField(
            LAST_ASKED_FIELD,
            <DayRangeFilter
              field={LAST_ASKED_RANGE_FIELD}
              filters={filters}
              onFiltersChange={onFiltersChange}
            />,
          )}
        </>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h4 className={FILTER_GROUP_LABEL_CLASSNAME}>Support status</h4>
          <Button
            type="button"
            variant="link"
            size="small"
            className="h-auto border-none p-0 text-xs"
            onClick={() =>
              onSupportStatusChange(
                supportStatus.length === SUPPORT_STATUS_OPTIONS.length
                  ? []
                  : SUPPORT_STATUS_OPTIONS.map((option) => option.value),
              )
            }
          >
            {supportStatus.length === SUPPORT_STATUS_OPTIONS.length
              ? 'Clear'
              : 'Select all'}
          </Button>
        </div>
        <ToggleGroup
          type="multiple"
          value={supportStatus}
          onValueChange={(values) =>
            onSupportStatusChange(values as SupportStatusRollup[])
          }
          aria-label="Support Status"
          className="flex flex-wrap gap-2"
        >
          {SUPPORT_STATUS_OPTIONS.map((option) => (
            <ToggleGroupItem
              key={option.value}
              value={option.value}
              className={PILL_TOGGLE_ITEM_CLASSNAME}
            >
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      {!isElectedOfficial && onVotedStatusChange && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h4 className={FILTER_GROUP_LABEL_CLASSNAME}>Voted in election</h4>
            <Button
              type="button"
              variant="link"
              size="small"
              className="h-auto border-none p-0 text-xs"
              onClick={() =>
                onVotedStatusChange(
                  votedStatus.length === VOTED_STATUS_OPTIONS.length
                    ? []
                    : VOTED_STATUS_OPTIONS.map((option) => option.value),
                )
              }
            >
              {votedStatus.length === VOTED_STATUS_OPTIONS.length
                ? 'Clear'
                : 'Select all'}
            </Button>
          </div>
          <ToggleGroup
            type="multiple"
            value={votedStatus}
            onValueChange={(values) =>
              onVotedStatusChange(values as VotedStatus[])
            }
            aria-label="Voted in election"
            className="flex flex-wrap gap-2"
          >
            {VOTED_STATUS_OPTIONS.map((option) => (
              <ToggleGroupItem
                key={option.value}
                value={option.value}
                className={PILL_TOGGLE_ITEM_CLASSNAME}
              >
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      )}

      {fieldsBelowSupportStatus.map((field) => renderField(field))}

      {/* Serve offers the same rest window as Last asked, above. */}
      {showCitizenPanelFilters &&
        !isElectedOfficial &&
        renderField(CONTACT_HISTORY_FIELD)}
    </div>
  )
}
