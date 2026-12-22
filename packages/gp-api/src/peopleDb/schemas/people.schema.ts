import {
  IdOverridesSchema,
  MAX_OVERLAP_SAVED_FILTER_SETS,
  MAX_PAGE,
  MAX_PAGINATION_OFFSET,
  MAX_RESULTS_PER_PAGE,
} from '@goodparty_org/contracts'
import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

import { filtersSchema, optionalFiltersSchema } from './filters.schema'
import { AFFINITY_COLUMNS } from '../affinityColumns.const'
import { EXCLUDABLE_VOTER_COLUMNS } from '../voter.select'

const withDistrictInput = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ districtId: z.guid() }).extend(shape)

// The column the independentAffinity filter reads for this campaign's
// experiment arm. Omitted = the pre-experiment column. Set by gp-api only.
const affinityColumnSchema = z.enum(AFFINITY_COLUMNS).optional()

export const listPeopleSchema = withDistrictInput({
  filters: filtersSchema,
  // Override-aware Voter Likelihood filtering (ENG-10838): a sibling of
  // `filters`, not a PeopleFilters field — gp-api resolves include/exclude
  // person-id sets from contact-status overrides and composes them as an OR
  // scoped to the voterStatus clause only (buildVoterFiltersSql). Omitted
  // when the org has no overrides, so the SQL stays byte-identical to today.
  idOverrides: IdOverridesSchema.optional(),
  // Contacts-made filtering (ENG-10839): a second, independent
  // request-level id-overrides sibling, unconditionally OR-composed at the
  // top level rather than scoped to a single filter clause (see
  // buildVoterFiltersSql). gp-api resolves it from the org's
  // contact_interaction_* row counts for the mixed "0 contacts + a specific
  // non-zero bucket" selection only — every other contacts-made selection
  // travels as a plain `filters.id` in/notIn instead.
  contactsMadeIdOverrides: IdOverridesSchema.optional(),
  affinityColumn: affinityColumnSchema,
  search: z.string().optional(),
  // resultsPerPage feeds `LIMIT ${take}` and page feeds `OFFSET ${skip}` in raw
  // SQL (people.service.ts), so this is the last line of defense against
  // extracting a whole district/state in one request or exhausting this shared
  // service's memory. Caps are shared with the gp-api edge schema via contracts;
  // page min(1) keeps the OFFSET non-negative and a finite max bounds its depth.
  resultsPerPage: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_RESULTS_PER_PAGE)
    .optional()
    .default(50),
  page: z.coerce.number().int().min(1).max(MAX_PAGE).optional().default(1),
  // Door-knocking de-dupes by physical household: one representative voter per
  // residence-address composite (see the household key in
  // databricks/databricksVoterSql.util.ts). Off → one row per
  // voter (the legacy behavior every other channel uses).
  groupByHousehold: z.coerce.boolean().optional().default(false),
  // Count distinct dialable landline numbers rather than people, matching the
  // numbers the robocall phonebook loads. Ungrouped count path only.
  distinctLandline: z.coerce.boolean().optional().default(false),
  // Count the distinct cell numbers a text's phone list would load. Ungrouped
  // count path only.
  distinctGeoTargetableCellPhone: z.coerce.boolean().optional().default(false),
  // Ten-digit cell numbers that count leaves out: numbers opted out of texts.
  excludeCellPhoneKeys: z.array(z.string().regex(/^\d{10}$/)).optional(),
  // The phone-list build pages the full audience to completion and never
  // reads totalResults, so skip the per-page COUNT — otherwise a large send
  // runs one full-scan count per page. Only honored on the ungrouped path.
  skipCount: z.coerce.boolean().optional().default(false),
  // Also count, of totalResults, the people only an import added (a Win
  // campaign with imported contacts). Ungrouped reads with the overlay only.
  countNewContacts: z.boolean().optional(),
  // Keyset paging for a reader draining a whole audience: rows after this
  // id, page ignored. Only honored on the ungrouped path.
  afterId: z.string().min(1).optional(),
})
  // Cap the effective SQL OFFSET ((page - 1) * resultsPerPage): the per-field
  // caps alone still permit a multi-hundred-million-row OFFSET.
  .refine(
    ({ page, resultsPerPage }) =>
      (page - 1) * resultsPerPage <= MAX_PAGINATION_OFFSET,
    {
      message: `Pagination offset (page × resultsPerPage) may not exceed ${MAX_PAGINATION_OFFSET}`,
      path: ['page'],
    },
  )

export class ListPeopleDTO extends createZodDto(listPeopleSchema) {}

export const downloadPeopleSchema = withDistrictInput({
  filters: filtersSchema,
  // See listPeopleSchema's idOverrides comment (ENG-10838) — same sibling
  // shape, threaded so a Voter-Likelihood-filtered download matches the
  // count/list membership.
  idOverrides: IdOverridesSchema.optional(),
  // See listPeopleSchema's contactsMadeIdOverrides comment (ENG-10839).
  contactsMadeIdOverrides: IdOverridesSchema.optional(),
  affinityColumn: affinityColumnSchema,
  // Mirror the list endpoint: door-knocking exports one row per physical
  // household so the CSV matches the on-screen de-duplicated list.
  groupByHousehold: z.coerce.boolean().optional().default(false),
  // Column-exclusion escape hatch for the caller's own visibility rules
  // (ENG-10696: gp-api sends this for `eo-` orgs to drop the party column).
  // The CSV is a Postgres COPY stream gp-api can't post-process, so the
  // projection itself must exclude it. Bounded to a known-safe enum — never
  // an arbitrary caller-supplied column name reaching raw SQL.
  excludeColumns: z.array(z.enum(EXCLUDABLE_VOTER_COLUMNS)).optional(),
})

export class DownloadPeopleDTO extends createZodDto(downloadPeopleSchema) {}

export class StatsDTO extends createZodDto(withDistrictInput({})) {}

// Filtered aggregates (COUNT/AVG age/AVG income) over a list-detail page's
// membership — distinct from GET /stats, which only serves the precomputed,
// unfiltered DistrictStats row (see StatsService).
export const aggregatesSchema = withDistrictInput({
  filters: filtersSchema,
  // A saved list's own stored search narrows it on every read that
  // materialises people (ENG-10518), so aggregates computed without it
  // describe a larger list than the one the holder sees — and than the one
  // every send path will actually reach.
  search: z.string().optional(),
  // See listPeopleSchema's idOverrides comment (ENG-10838).
  idOverrides: IdOverridesSchema.optional(),
  // See listPeopleSchema's contactsMadeIdOverrides comment (ENG-10839).
  contactsMadeIdOverrides: IdOverridesSchema.optional(),
  affinityColumn: affinityColumnSchema,
})

export class AggregatesDTO extends createZodDto(aggregatesSchema) {}

// Saved-list overlap count (ENG-10840): the current in-progress selection
// AND'd with the union of the org's saved lists. `filtersSchema` already
// transforms a raw PeopleFilters object into FilterData, so reusing it as an
// array element schema transforms every saved set the same way `filters`
// gets transformed — one saved-set-worth of the same pipeline the count path
// runs.
export const overlapCountSchema = withDistrictInput({
  filters: filtersSchema,
  // See listPeopleSchema's idOverrides comment (ENG-10838) — applies to the
  // current in-progress `filters` selection only. `savedFilterSets` entries
  // are deliberately NOT override-aware yet (see buildOverlapCountSql.utils.ts).
  idOverrides: IdOverridesSchema.optional(),
  // See listPeopleSchema's contactsMadeIdOverrides comment (ENG-10839) —
  // same current-selection-only scoping as idOverrides above.
  contactsMadeIdOverrides: IdOverridesSchema.optional(),
  search: z.string().optional(),
  savedFilterSets: z.array(filtersSchema).max(MAX_OVERLAP_SAVED_FILTER_SETS),
  affinityColumn: affinityColumnSchema,
})

export class OverlapCountDTO extends createZodDto(overlapCountSchema) {}

// The most filter sets one statement counts. Each set is a COUNT_IF in the
// one scan, so the cap bounds the statement's size, not its scans.
export const MAX_FILTER_SET_COUNTS = 25

// Many filter sets counted in one statement (buildFilterSetCountsSql).
// `filters` narrows the scan once and must be carried by every set too.
export const filterSetCountsSchema = withDistrictInput({
  filters: filtersSchema,
  sets: z
    .array(
      z.object({
        filters: filtersSchema,
        search: z.string().optional(),
        idOverrides: IdOverridesSchema.optional(),
        contactsMadeIdOverrides: IdOverridesSchema.optional(),
        affinityColumn: affinityColumnSchema,
      }),
    )
    .min(1)
    .max(MAX_FILTER_SET_COUNTS),
})

export class FilterSetCountsDTO extends createZodDto(filterSetCountsSchema) {}

const sampleWeightFactorsSchema = z.record(z.string(), z.number().positive())

export const sampleWeightsSchema = z.object({
  age: sampleWeightFactorsSchema,
  gender: sampleWeightFactorsSchema,
  tract: sampleWeightFactorsSchema,
  race: sampleWeightFactorsSchema,
  // A factor for every tract from one GEOID to another: a large district's
  // area (a county, or a run of its tracts in GEOID order) in a few binds,
  // where a factor per tract would pass the warehouse's parameter limit.
  tractRanges: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        factor: z.number().positive(),
      }),
    )
    .optional(),
  minWeight: z.number().positive(),
  maxWeight: z.number().positive(),
})
export type SampleWeights = z.infer<typeof sampleWeightsSchema>

export const samplePeopleSchema = withDistrictInput({
  size: z.coerce.number().int().min(1).max(10000).optional().default(500),
  hasCellPhone: z.coerce.boolean().optional(),
  excludeIds: z.array(z.guid()).optional(),
  // A sample drawn within an audience rather than the whole district: the
  // same scope a count or a list of these filters reads.
  filters: optionalFiltersSchema,
  idOverrides: IdOverridesSchema.optional(),
  contactsMadeIdOverrides: IdOverridesSchema.optional(),
  search: z.string().optional(),
  // Names the draw, so asking again with the same key takes the same people.
  // Without one the draw rotates every minute.
  seedKey: z.string().min(1).optional(),
  affinityColumn: affinityColumnSchema,
  // Set by gp-api only (the civic panel's census steering). Each person is
  // drawn with a weight: the product of their age band, gender and tract
  // factors, held within [minWeight, maxWeight]. A value with no factor
  // counts 1.
  weights: sampleWeightsSchema.optional(),
})

export class SamplePeopleDTO extends createZodDto(samplePeopleSchema) {}

export class GetPersonParamsDTO extends createZodDto(
  z.object({
    id: z.guid(),
  }),
) {}

export const getPersonQuerySchema = withDistrictInput({})

export class GetPersonQueryDTO extends createZodDto(getPersonQuerySchema) {}

export type ListPeopleSchema = z.infer<typeof listPeopleSchema>
export type DownloadPeopleSchema = z.infer<typeof downloadPeopleSchema>
