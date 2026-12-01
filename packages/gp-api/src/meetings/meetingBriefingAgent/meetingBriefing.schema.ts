import { z } from 'zod'
import { differenceInCalendarDays, parseISO } from 'date-fns'

// The meeting_briefing experiment's input_schema, in gp-api's names, plus the
// run's own organization. `elected_office_id` is left out: the office that owns
// the location hint, the agenda upload and the dispatch is the run's
// organization's, and ElectedOffice.organizationSlug is unique.
//
// `meetingDate` is the target the caller chose from the official's
// meeting_schedule. The agent verifies it and never picks another.
export const MeetingBriefingInputSchema = z.object({
  organizationSlug: z.string().min(1),
  officialName: z.string().min(1),
  state: z.string().regex(/^[A-Z]{2}$/),
  meetingDate: z.iso.date(),
  meetingTime: z
    .string()
    .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/)
    .optional(),
  meetingTimezone: z.string().min(1).max(64).optional(),
  positionName: z.string().min(1).optional(),
  l2DistrictType: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
    .optional(),
  l2DistrictName: z.string().min(1).optional(),
  knownAgendaLocation: z.string().min(1).max(2000).optional(),
  // The user's own pasted URL. Never a presigned S3 URL: an uploaded file
  // arrives through the run's UserAgendaUpload row instead, which the tool
  // reads, so the model is never handed a bucket, a key or a signed link.
  agendaPacketUrl: z
    .string()
    .regex(/^https?:\/\//)
    .max(2048)
    .optional(),
  // Which submission of the official's own document this run was dispatched
  // for. Set only by the finalize that created the run, never by a caller, and
  // it is the only durable mark that a run read a user-supplied file: the
  // upload row is upserted on (office, date), so a replacement document
  // rewrites it and leaves the older run with nothing else to be recognised by.
  //
  // It is an id and not a location. No bucket, key or signed URL ever reaches
  // the model, and `readAgenda` reads the object through the run's own row —
  // this field only says which submission the run may speak for.
  //
  // `_input_files` is deliberately not in this schema: the PMF Engine's
  // envelope carries storage coordinates, and a native run must not be able to
  // name one.
  submissionId: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Internal. Which submission of the official's document this run was dispatched for.",
    ),
})
export type MeetingBriefingInput = z.infer<typeof MeetingBriefingInputSchema>

const isoDateTime = z.iso.datetime({ offset: true })

const SourceSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z
    .string()
    .regex(/^https?:\/\//)
    .nullish(),
  source_type: z.enum([
    'agenda_packet',
    'news',
    'government_website',
    'campaign',
    'haystaq',
  ]),
  retrieved_at: isoDateTime,
  retrieved_text_or_snapshot: z.string().min(1).max(50000),
  page_number: z.int().min(1).nullish(),
  section_heading: z.string().nullish(),
  article_date: z.iso.date().nullish(),
  article_type: z
    .enum([
      'reporting',
      'opinion',
      'editorial',
      'press_release',
      'government_communication',
    ])
    .nullish(),
  publisher: z.string().nullish(),
  haystaq_column: z.string().nullish(),
  score_value: z.number().min(0).max(100).nullish(),
  district_voters_n: z.int().min(0).nullish(),
  specific_claim_found: z.string().nullish(),
})

const DisplayConstituentSentimentSchema = z.strictObject({
  summary: z.string().min(1),
  detail: z.string().nullish(),
  district_note: z.string().nullish(),
  haystaq_column: z.string().regex(/^hs_[a-z0-9_]+$/),
  mean_score: z.number().min(0).max(100),
  score_direction: z.string().min(1),
  voter_count: z.int().min(0),
  haystaq_status: z.enum(['ok', 'no_match', 'city_mismatch', 'no_column']),
  source_ids: z.array(z.string().min(1)),
})

const RecentNewsEntrySchema = z.strictObject({
  headline: z.string().min(1),
  publication: z.string().min(1),
  article_type: z.enum([
    'reporting',
    'opinion',
    'editorial',
    'press_release',
    'government_communication',
  ]),
  // The QA gate rejects a missing or stale entry; the reminder here is the
  // same contract in the schema the model must satisfy.
  publication_date: z.iso.date(),
  url: z.string().regex(/^https?:\/\//),
  source_id: z.string().nullish(),
})

const BudgetImpactSchema = z.strictObject({
  summary: z.string().min(1),
  figures: z
    .array(
      z.strictObject({
        label: z.string().min(1),
        value: z.string().min(1),
        source_id: z.string().min(1),
      }),
    )
    .min(1),
  source_ids: z.array(z.string().min(1)),
})

const TalkingPointSchema = z.union([
  z.string().min(1),
  z.strictObject({ text: z.string().min(1), why: z.string().min(1) }),
])

const DisplaySchema = z.strictObject({
  summary: z.string().min(1),
  constituent_sentiment:
    DisplayConstituentSentimentSchema.nullable().optional(),
  recent_news: z
    .array(RecentNewsEntrySchema)
    .min(1)
    .max(3)
    .nullable()
    .optional(),
  budget_impact: BudgetImpactSchema.nullable().optional(),
  talking_points: z
    .array(TalkingPointSchema)
    .min(3)
    .max(5)
    .nullable()
    .optional(),
})

const RawContextChunkSchema = z.strictObject({
  chunk_id: z.string().min(1),
  item_id: z.string().regex(/^item_[0-9]{3}$/),
  item_title: z.string().min(1),
  tier: z.enum(['featured', 'queued', 'standard']),
  source_id: z.string().min(1),
  pages: z.array(z.int().min(1)).min(1),
  section_heading: z.string().nullish(),
  text: z.string().min(1),
})

const HaystaqDetailSchema = z.strictObject({
  haystaq_status: z.enum(['ok', 'no_match', 'city_mismatch', 'no_column']),
  haystaq_column: z
    .string()
    .regex(/^hs_[a-z0-9_]+$/)
    .nullish(),
  city_mean_score: z.number().min(0).max(100).nullish(),
  district_mean_score: z.number().min(0).max(100).nullish(),
  city_voter_count: z.int().min(0).nullish(),
  district_voter_count: z.int().min(0).nullish(),
  complementary_field: z.string().nullish(),
  query_executed: z.string().nullish(),
})

const NewsArticleSchema = z.strictObject({
  headline: z.string().min(1),
  publication: z.string().min(1),
  article_type: z.enum([
    'reporting',
    'opinion',
    'editorial',
    'press_release',
    'government_communication',
  ]),
  publication_date: z.iso.date().nullish(),
  url: z.string().regex(/^https?:\/\//),
  body_text: z.string(),
})

const BudgetDetailSchema = z.strictObject({
  figures: z
    .array(
      z.strictObject({
        label: z.string().min(1),
        value: z.string().min(1),
        verbatim_extract: z.string().min(1),
      }),
    )
    .min(1),
})

const FullTreatmentSchema = z.strictObject({
  haystaq_detail: HaystaqDetailSchema.nullable(),
  news_articles: z.array(NewsArticleSchema).nullable(),
  budget_detail: BudgetDetailSchema.nullable(),
})

const ResearchSchema = z.strictObject({
  raw_context: z.array(RawContextChunkSchema).min(1),
  full_treatment: FullTreatmentSchema.nullable(),
})

const ItemSchema = z.strictObject({
  id: z.string().regex(/^item_[0-9]{3}$/),
  item_number: z.string().nullish(),
  title: z.string().min(1),
  tier: z.enum(['featured', 'queued', 'standard']),
  vote_required: z.boolean(),
  tier_reason: z.array(z.string().min(1)).min(1),
  display: DisplaySchema,
  research: ResearchSchema,
})

const ClaimSchema = z.strictObject({
  claim_id: z.string().regex(/^claim_[0-9]{3}$/),
  item_id: z.string().regex(/^item_[0-9]{3}$/),
  section: z.enum([
    'overview',
    'constituent_sentiment',
    'recent_news',
    'budget_impact',
    'talking_points',
  ]),
  claim_text: z.string().min(1),
  claim_type: z.enum([
    'budget_number',
    'vote_count',
    'legal_citation',
    'staff_recommendation',
    'constituent_sentiment',
    'news_context',
    'historical_context',
    'inferred',
  ]),
  claim_weight: z.enum(['high', 'medium', 'low']),
  source_extracts: z.array(z.string().min(1).max(2000)).min(1).max(10),
  source_ids: z.array(z.string().min(1)).min(1),
  required_source_type: z.enum([
    'agenda_packet',
    'government_website',
    'news',
    'haystaq',
    'none',
  ]),
  route_if_unsupported: z.enum([
    'block_release',
    'omit_claim',
    'flag_as_inferred',
  ]),
})

const RequiredDataPointSchema = z.strictObject({
  name: z.string().min(1),
  scope: z.enum(['all_items', 'featured_queued', 'featured']),
  required: z.boolean(),
  citation_required: z.boolean(),
  allowed_source_types: z
    .array(
      z.enum([
        'agenda_packet',
        'news',
        'government_website',
        'campaign',
        'haystaq',
      ]),
    )
    .optional(),
  skip_reasons_allowed: z.array(z.string()).optional(),
})

const ExecutiveSummaryItemSchema = z.strictObject({
  item_id: z.string().regex(/^item_[0-9]{3}$/),
  title: z.string().min(1).max(100),
  overview: z.string().min(1).max(300),
  priority_id: z.string().nullish(),
  community_issue_id: z.string().nullish(),
})

const ExecutiveSummarySchema = z.strictObject({
  lead_in: z.string().min(1).max(300),
  items: z.array(ExecutiveSummaryItemSchema).max(5),
})

const RunDecisionSchema = z.strictObject({
  timestamp: isoDateTime,
  decision: z.string().min(1),
  reason: z.string().min(1),
})

const RunMetadataSchema = z.strictObject({
  agenda_packet_url: z.string().nullish(),
  discovered_agenda_location: z.string().max(2000).nullish(),
  agenda_availability: z
    .enum([
      'full_packet',
      'html_agenda',
      'partial',
      'not_published',
      'inferred_from_prior',
    ])
    .optional(),
  packet_stated_meeting_date: z.iso.date().nullish(),
  packet_date_verification: z
    .enum(['matched', 'mismatched', 'unavailable'])
    .optional(),
  source_bundle_retrieved_at: isoDateTime,
  briefing_version: z.string().optional(),
  run_decisions: z.array(RunDecisionSchema).optional(),
})

// The manifest's output_schema in one union rather than JSON-Schema `oneOf`,
// because the two arms differ by status and every downstream reader already
// switches on it. The checks the PMF Engine's qa/ gate ran deterministically
// live here as refinements: a schema-valid artifact whose status and content
// disagree, whose ids do not resolve, or whose extracts are not in their
// cited sources is the shape that gate existed to catch, and it is cheap and
// exact to hold in the schema the model must submit against.
const MeetingBriefingOutputBase = z.strictObject({
  experiment_id: z.string().min(1),
  briefing_type: z.enum([
    'city_council_meeting',
    'county_legislature_meeting',
    'school_board_meeting',
  ]),
  generated_at: isoDateTime,
  official_name: z.string().min(1),
  meeting_name: z.string().max(200),
  location: z.string().max(300),
  meeting_date: z.iso.date(),
  meeting_time: z.string(),
  meeting_timezone: z.string().max(64),
  estimated_read_minutes: z.int().min(0),
  executive_summary: ExecutiveSummarySchema,
  run_metadata: RunMetadataSchema,
  items: z.array(ItemSchema).min(1),
  claims: z.array(ClaimSchema).max(200),
  sources: z.array(SourceSchema),
  required_data_points: z.array(RequiredDataPointSchema),
  disclosure: z.string().min(1),
})

const READY_STATUSES = ['briefing_ready', 'agenda_provided_by_user'] as const
const PLACEHOLDER_STATUSES = [
  'awaiting_agenda',
  'no_meeting_found',
  'error',
] as const

// A ready briefing must name an agenda it actually read for this meeting.
// partial, not_published and inferred_from_prior all say this meeting's agenda
// was not read, which is the definition of the placeholder statuses.
const PUBLISHABLE_AVAILABILITY = new Set(['full_packet', 'html_agenda'])

// gp-api refuses a user packet dated further than this from the target slot:
// a holiday shift of a day or two passes, another meeting's packet does not.
const PACKET_DATE_TOLERANCE_DAYS = 3

// The unambiguous data-source internals: our modeled-sentiment column ids, the
// table, and the query column. They are forbidden in every reader-facing field,
// including a verbatim external snapshot, because none of them is ever the
// official's business. The ambiguous terms are held to the stricter set only
// where the artifact is describing OUR modeled data — an agenda or a news
// article may legitimately mention "L2" as a route code or "Databricks" as an
// IT vendor. Ported from the PMF Engine gate's own regression rule.
const ALWAYS_INTERNAL =
  /hs_[a-z0-9_]+|goodparty_data_catalog|int__l2\w*|Voters_Active/i
const CONSTITUENT_TERM = /\bhaystaq\b|\bdatabricks\b|\bl2\b|\bvoter file\b/i
const POSTURE_OVERRIDE = /posture override/i

// The discovery-channel depth rule: a placeholder owes the reader a trail
// showing it looked. Channel 0's two confirmed bails are the only way to skip
// channels 1-4, and each is status-gated so a mislabeled artifact (a
// no_meeting_found carrying the awaiting_agenda label) is not exempted.
const CHANNEL_PREFIX = /^channel_([1-4])_/
const REQUIRED_CHANNELS = [1, 2, 3, 4]
const STALE_SCHEDULE_REASONS = new Set(['no_meeting_on_target_date'])
const CHANNEL_0_BAIL_BY_STATUS: Record<string, string> = {
  awaiting_agenda: 'channel_0_confirmed_no_agenda_yet',
  no_meeting_found: 'channel_0_confirmed_no_meeting',
}

const DISCLOSURE_PHRASES = [
  'AI assistance',
  'may contain errors',
  'modeled estimate',
]

const normalize = (value: string): string =>
  value.replace(/\s+/g, ' ').trim().toLowerCase()

// The field a leak was found in, and the offending token, or null. `strict`
// adds the ambiguous constituent terms; it is on for our own modeled-data prose
// and for the constituent-data source, and off everywhere an artifact quotes
// somebody else's words.
const internalLeak = (text: string, strict: boolean): string | null =>
  ALWAYS_INTERNAL.exec(text)?.[0] ??
  (strict ? (CONSTITUENT_TERM.exec(text)?.[0] ?? null) : null)

// A placeholder's decision trail has to show the channels it tried. Returns the
// channel numbers it is missing.
const missingDiscoveryChannels = (
  status: string,
  decisions: { decision: string; reason: string }[],
): number[] => {
  if (
    status === 'no_meeting_found' &&
    decisions.some((d) => STALE_SCHEDULE_REASONS.has(d.reason))
  ) {
    return []
  }
  const expectedBail = CHANNEL_0_BAIL_BY_STATUS[status]
  if (
    expectedBail !== undefined &&
    decisions.some((d) => d.decision === expectedBail)
  ) {
    return []
  }
  const seen = new Set<number>()
  for (const decision of decisions) {
    const match = CHANNEL_PREFIX.exec(decision.decision)
    if (match?.[1] !== undefined) seen.add(Number(match[1]))
  }
  return REQUIRED_CHANNELS.filter((channel) => !seen.has(channel))
}

// Numbers that carry a decision or a cost, in the fields the official reads.
//
// A claim's `source_extracts` are already verified against its cited source, but
// the user-facing prose around them was not, and the eval caught three ways that
// goes wrong with real packets: "unanimously" restated as "6-0" (Hendersonville's
// packet has no vote count at all — it says "A unanimous vote of the Council
// followed. Motion carried."), a dollar figure derived from arithmetic nobody
// performed in the packet, and one figure of a conflicted pair silently chosen.
//
// So every money amount, percentage and vote count a reader sees must appear in
// a source the artifact cites. That is a substring test over the same normalized
// snapshots the claim check uses — deliberately narrow. It does not judge whether
// a number is TRUE, only whether the run could have read it.
const CURRENCY = /\$\s?\d[\d,]*(?:\.\d{1,2})?/g
const PERCENT = /\b\d+(?:\.\d+)?\s?%/g
// "6-0", "7-0", "5 to 2" — a vote tally. A bare hyphenated pair is common in
// dates and addresses, so this only matches digits small enough to be a tally.
const VOTE_TALLY = /\b\d{1,2}\s?(?:-|–|to)\s?\d{1,2}\b/g

// A requirement stated as a magnitude: "2 MW", "500 feet", "30 days", "1,000
// square feet". This is the shape the eval caught as invented — a Planning
// Board threshold of 2 MW and a 2030 compliance deadline that appear nowhere in
// the run's snapshots. The unit list is deliberately closed: it covers units a
// municipal packet states as a requirement, and a word like "council" or a
// section number is not in it.
const UNIT =
  /\b\d[\d,]*(?:\.\d+)?\s?(?:MW|kW|megawatts?|kilowatts?|miles?|mi|feet|ft|foot|yards?|meters?|metres?|sq\.?\s?ft|square feet|square miles|acres?|days?|weeks?|months?|years?|hours?|minutes?|units?|dwelling units?|stories|storeys|gallons?|tons?|pounds?|percent)\b/gi

// An explicit calendar date a reader could act on: "January 1, 2030",
// "Jan. 1, 2030", "1 January 2030", "2030-01-01", and the month/year form
// "by 2030". A bare year is not included — every packet quotes years for
// fiscal periods — but a month-name date and a month-year deadline are,
// because those are what a compliance requirement is stated as.
const CALENDAR_DATE =
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b|\b\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{4}\b/gi

const figuresIn = (text: string): string[] => [
  ...(text.match(CURRENCY) ?? []),
  ...(text.match(PERCENT) ?? []),
  ...(text.match(VOTE_TALLY) ?? []),
  ...(text.match(UNIT) ?? []),
  ...(text.match(CALENDAR_DATE) ?? []),
]

// A date is supported when the source states the same day in any of the forms
// above — "January 1, 2030" and "Jan. 1, 2030" and "2030-01-01" are one fact,
// not three. A month-year form matches a source that gives the full date, since
// the month and year are the claim.
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]

const dateParts = (
  figure: string,
): { year: string; month: number | null; day: number | null } | null => {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(figure)
  if (iso?.[1] !== undefined) {
    return { year: iso[1], month: Number(iso[2]), day: Number(iso[3]) }
  }
  const monthName = MONTHS.findIndex((name) =>
    figure.toLowerCase().includes(name.slice(0, 3)),
  )
  const year = /\b(\d{4})\b/.exec(figure)?.[1]
  if (monthName < 0 || year === undefined) return null
  const day = /(\d{1,2})(?:st|nd|rd|th)?(?!\s*,?\s*\d{4})/.exec(
    figure.replace(/\b\d{4}\b/, ''),
  )?.[1]
  return {
    year,
    month: monthName + 1,
    day: day === undefined ? null : Number(day),
  }
}

const dateAppearsIn = (figure: string, haystack: string): boolean => {
  const wanted = dateParts(figure)
  if (wanted === null) return false
  // Every date-shaped token in the source, in whatever form it uses.
  const candidates = haystack.match(CALENDAR_DATE) ?? []
  return candidates.some((candidate) => {
    const parts = dateParts(candidate)
    if (parts === null) return false
    if (parts.year !== wanted.year) return false
    if (
      wanted.month !== null &&
      parts.month !== null &&
      parts.month !== wanted.month
    ) {
      return false
    }
    if (wanted.day !== null && parts.day !== null && parts.day !== wanted.day) {
      return false
    }
    return true
  })
}

// A number "appears" only if the source prints it. Currency and percent are
// compared with spaces removed and casefolded, so "$1,063,027.81" matches
// "$1,063,027.81" but a derived "$1.06M" does not.
const figureAppearsIn = (figure: string, haystack: string): boolean => {
  if (dateParts(figure) !== null) return dateAppearsIn(figure, haystack)
  const needle = figure.replace(/\s+/g, '').toLowerCase()
  if (haystack.replace(/\s+/g, '').includes(needle)) return true
  // A vote tally in the packet may be written "7 to 0" or "7-0"; either way the
  // numbers are its evidence, so a reordering or an en-dash is not a new claim.
  const tally = /^(\d{1,2})\s?(?:-|–|to)\s?(\d{1,2})$/.exec(figure)
  if (tally?.[1] !== undefined && tally[2] !== undefined) {
    const flat = haystack.replace(/\s+/g, '')
    return (
      flat.includes(`${tally[1]}-${tally[2]}`) ||
      flat.includes(`${tally[1]}to${tally[2]}`) ||
      flat.includes(`${tally[2]}-${tally[1]}`)
    )
  }
  return false
}

const MeetingBriefingReadySchema = MeetingBriefingOutputBase.extend({
  briefing_status: z.enum(READY_STATUSES),
  meeting_time: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
  meeting_timezone: z.string().min(1).max(64),
}).superRefine((artifact, ctx) => {
  const itemsById = new Map(artifact.items.map((item) => [item.id, item]))
  const sourcesById = new Map(artifact.sources.map((src) => [src.id, src]))
  const itemIds = new Set(itemsById.keys())
  const sourceIds = new Set(sourcesById.keys())

  const availability = artifact.run_metadata.agenda_availability
  if (
    availability !== undefined &&
    !PUBLISHABLE_AVAILABILITY.has(availability)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['run_metadata', 'agenda_availability'],
      message: `a ready briefing cannot carry agenda_availability "${availability}"; use briefing_status "awaiting_agenda" so the slot stays open`,
    })
  }

  const stated = artifact.run_metadata.packet_stated_meeting_date
  const mismatched =
    artifact.run_metadata.packet_date_verification === 'mismatched' ||
    (stated !== null &&
      stated !== undefined &&
      Math.abs(
        differenceInCalendarDays(
          parseISO(stated),
          parseISO(artifact.meeting_date),
        ),
      ) > PACKET_DATE_TOLERANCE_DAYS)
  if (artifact.briefing_status === 'agenda_provided_by_user' && mismatched) {
    ctx.addIssue({
      code: 'custom',
      path: ['run_metadata', 'packet_date_verification'],
      message: `the agenda document states ${stated ?? 'another date'}, which is not this meeting's; a user-supplied packet for another meeting is refused, not published`,
    })
  }

  const disclosure = artifact.disclosure.toLowerCase()
  const missing = DISCLOSURE_PHRASES.filter(
    (phrase) => !disclosure.includes(phrase.toLowerCase()),
  )
  if (missing.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['disclosure'],
      message: `disclosure is missing the required phrases: ${missing.join(', ')}`,
    })
  }

  for (const [index, item] of artifact.items.entries()) {
    const path = ['items', index]
    if (item.display.summary.trim() === '') {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'display', 'summary'],
        message: 'every item needs a summary',
      })
    }
    for (const [chunkIndex, chunk] of item.research.raw_context.entries()) {
      if (!sourceIds.has(chunk.source_id)) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'research', 'raw_context', chunkIndex, 'source_id'],
          message: `raw context cites "${chunk.source_id}", which is not in sources[]`,
        })
      }
      if (!itemIds.has(chunk.item_id)) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'research', 'raw_context', chunkIndex, 'item_id'],
          message: `raw context is attributed to "${chunk.item_id}", which is not an item`,
        })
      }
    }
    if (item.display.recent_news) {
      for (const [newsIndex, entry] of item.display.recent_news.entries()) {
        const ageDays = differenceInCalendarDays(
          parseISO(artifact.meeting_date),
          parseISO(entry.publication_date),
        )
        // Both ends matter. `ageDays` is negative for an article published
        // AFTER the meeting, and a briefing written for a meeting cannot know
        // its outcome — the eval caught post-meeting "the council adopted it"
        // coverage presented as pre-meeting evidence.
        if (ageDays < 0) {
          ctx.addIssue({
            code: 'custom',
            path: [
              ...path,
              'display',
              'recent_news',
              newsIndex,
              'publication_date',
            ],
            message: `this article is dated ${Math.abs(ageDays)} days AFTER the meeting; a briefing prepared for a meeting cannot cite its outcome`,
          })
          continue
        }
        if (ageDays > 60) {
          ctx.addIssue({
            code: 'custom',
            path: [
              ...path,
              'display',
              'recent_news',
              newsIndex,
              'publication_date',
            ],
            message: `this article is ${ageDays} days before the meeting date; recent news must be within 60 days`,
          })
        }
      }
    }
    if (item.display.budget_impact) {
      for (const [
        figureIndex,
        figure,
      ] of item.display.budget_impact.figures.entries()) {
        if (!sourceIds.has(figure.source_id)) {
          ctx.addIssue({
            code: 'custom',
            path: [
              ...path,
              'display',
              'budget_impact',
              'figures',
              figureIndex,
              'source_id',
            ],
            message: `budget figure cites "${figure.source_id}", which is not in sources[]`,
          })
        }
      }
      for (const [
        idIndex,
        sourceId,
      ] of item.display.budget_impact.source_ids.entries()) {
        if (!sourceIds.has(sourceId)) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'display', 'budget_impact', 'source_ids', idIndex],
            message: `budget section cites "${sourceId}", which is not in sources[]`,
          })
        }
      }
    }
    if (item.display.constituent_sentiment) {
      for (const [
        idIndex,
        sourceId,
      ] of item.display.constituent_sentiment.source_ids.entries()) {
        if (!sourceIds.has(sourceId)) {
          ctx.addIssue({
            code: 'custom',
            path: [
              ...path,
              'display',
              'constituent_sentiment',
              'source_ids',
              idIndex,
            ],
            message: `sentiment section cites "${sourceId}", which is not in sources[]`,
          })
        }
      }
    }
    if (item.tier === 'featured') {
      if (
        !item.display.talking_points ||
        item.display.talking_points.length === 0
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'display', 'talking_points'],
          message: 'a featured item needs at least one talking point',
        })
      }
    }
    const reasons = item.tier_reason.join(' ').toLowerCase()
    if (reasons.includes('vote_required') && !item.vote_required) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'tier_reason'],
        message: 'tier_reason names vote_required while vote_required is false',
      })
    }
  }

  for (const [index, entry] of artifact.executive_summary.items.entries()) {
    const item = itemsById.get(entry.item_id)
    if (!item) {
      ctx.addIssue({
        code: 'custom',
        path: ['executive_summary', 'items', index, 'item_id'],
        message: `executive summary names "${entry.item_id}", which is not an item`,
      })
      continue
    }
    if (item.tier !== 'featured') {
      ctx.addIssue({
        code: 'custom',
        path: ['executive_summary', 'items', index, 'item_id'],
        message: `executive summary names "${entry.item_id}", which is ${item.tier}, not featured`,
      })
    }
    if (item.title !== entry.title) {
      ctx.addIssue({
        code: 'custom',
        path: ['executive_summary', 'items', index, 'title'],
        message: `title must equal items["${entry.item_id}"].title verbatim`,
      })
    }
  }

  // Everything the artifact cites, as one haystack: a number is supported if any
  // cited source prints it, which is the same leniency the claim check gives an
  // extract whose exact source id is awkward.
  const citedText = normalize(
    artifact.sources.map((src) => src.retrieved_text_or_snapshot).join(' \n '),
  )

  // Every money amount, percentage and vote tally a reader sees must appear in
  // what the run actually retrieved. See CURRENCY above for why this exists.
  const scanFigures = (
    path: string[],
    text: string,
    // The sources this text may draw on. A claim is held to the sources IT
    // cites, never to the whole briefing: the eval caught claim_010 citing
    // extracts that lacked the 2030 date it asserted, and a whole-document
    // haystack would have let it through on some other source's evidence.
    haystack: string = citedText,
    where = "this briefing's cited sources",
  ) => {
    for (const figure of figuresIn(text)) {
      if (figureAppearsIn(figure, haystack)) continue
      // The briefing's own meeting date is the slot, not a sourced fact: a
      // summary that says "On September 3, 2026, item 5.F ..." is naming the
      // meeting it is for, and refusing that would make ordinary agenda prose
      // unsubmittable. Only the artifact's own date is exempt, never another.
      if (
        dateParts(figure) !== null &&
        dateAppearsIn(figure, normalize(artifact.meeting_date))
      ) {
        continue
      }
      ctx.addIssue({
        code: 'custom',
        path,
        message: `${path.join('.')} states ${figure}, which appears in none of ${where}; quote it as the source prints it, or drop it`,
      })
    }
  }

  // The framing rules, on the same fields the PMF Engine's gate scanned. This
  // is the check that keeps hs_*, the table name and the vendor names out of
  // what the official reads, and it is the one the meetings module's own
  // AGENTS.md lists as previously unenforced.
  const scanText = (path: string[], text: string, strict: boolean) => {
    const leak = internalLeak(text, strict)
    if (leak !== null) {
      ctx.addIssue({
        code: 'custom',
        path,
        message: `${path.join('.')} exposes a data-source internal ("${leak}") to the official; describe constituent data in plain English as GoodParty.org's data`,
      })
    }
    if (POSTURE_OVERRIDE.test(text)) {
      ctx.addIssue({
        code: 'custom',
        path,
        message: `${path.join('.')} contains a "posture override" directive, which is internal authorization and never content`,
      })
    }
  }

  scanText(
    ['executive_summary', 'lead_in'],
    artifact.executive_summary.lead_in,
    false,
  )
  for (const [index, entry] of artifact.executive_summary.items.entries()) {
    scanText(
      ['executive_summary', 'items', String(index), 'overview'],
      entry.overview,
      false,
    )
    scanFigures(
      ['executive_summary', 'items', String(index), 'overview'],
      entry.overview,
    )
  }
  for (const [index, item] of artifact.items.entries()) {
    scanText(
      ['items', String(index), 'display', 'summary'],
      item.display.summary,
      false,
    )
    scanFigures(
      ['items', String(index), 'display', 'summary'],
      item.display.summary,
    )
    const sentiment = item.display.constituent_sentiment
    if (sentiment) {
      for (const key of [
        'summary',
        'detail',
        'score_direction',
        'district_note',
      ] as const) {
        const value = sentiment[key]
        if (typeof value === 'string') {
          scanText(
            ['items', String(index), 'display', 'constituent_sentiment', key],
            value,
            true,
          )
        }
      }
    }
    for (const [pointIndex, point] of (
      item.display.talking_points ?? []
    ).entries()) {
      if (typeof point === 'string') {
        scanText(
          [
            'items',
            String(index),
            'display',
            'talking_points',
            String(pointIndex),
          ],
          point,
          false,
        )
        continue
      }
      scanText(
        [
          'items',
          String(index),
          'display',
          'talking_points',
          String(pointIndex),
          'text',
        ],
        point.text,
        false,
      )
      scanText(
        [
          'items',
          String(index),
          'display',
          'talking_points',
          String(pointIndex),
          'why',
        ],
        point.why,
        false,
      )
    }
    const budget = item.display.budget_impact
    if (budget) {
      scanText(
        ['items', String(index), 'display', 'budget_impact', 'summary'],
        budget.summary,
        false,
      )
      scanFigures(
        ['items', String(index), 'display', 'budget_impact', 'summary'],
        budget.summary,
      )
      for (const [figureIndex, figure] of budget.figures.entries()) {
        scanFigures(
          [
            'items',
            String(index),
            'display',
            'budget_impact',
            'figures',
            String(figureIndex),
            'value',
          ],
          figure.value,
        )
      }
    }
  }
  for (const [index, source] of artifact.sources.entries()) {
    const strict = source.source_type === 'haystaq'
    scanText(['sources', String(index), 'name'], source.name, strict)
    scanText(
      ['sources', String(index), 'retrieved_text_or_snapshot'],
      source.retrieved_text_or_snapshot,
      strict,
    )
  }

  const normalizedSourceText = new Map(
    artifact.sources.map((src) => [
      src.id,
      normalize(src.retrieved_text_or_snapshot),
    ]),
  )
  for (const [index, claim] of artifact.claims.entries()) {
    const path = ['claims', index]
    // A claim's own prose carries the same figures its extracts do, and it is
    // what the reader copies into the room. Held to the sources it cites.
    const claimText = normalize(
      claim.source_ids
        .map((id) => sourcesById.get(id)?.retrieved_text_or_snapshot ?? '')
        .join(' \n '),
    )
    scanFigures(
      ['claims', String(index), 'claim_text'],
      claim.claim_text,
      claimText,
      'the sources this claim cites',
    )
    if (!itemIds.has(claim.item_id)) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'item_id'],
        message: `claim names "${claim.item_id}", which is not an item`,
      })
    }
    const citedTexts = claim.source_ids.map((id) =>
      normalizedSourceText.get(id),
    )
    for (const sourceId of claim.source_ids) {
      if (!sourceIds.has(sourceId)) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'source_ids'],
          message: `claim cites "${sourceId}", which is not in sources[]`,
        })
      }
    }
    for (const [extractIndex, extract] of claim.source_extracts.entries()) {
      const needle = normalize(extract)
      if (needle === '') continue
      const found = citedTexts.some(
        (text) => text !== undefined && text.includes(needle),
      )
      if (found) continue
      const head = needle.slice(0, 60)
      const partial =
        head.length >= 20 &&
        citedTexts.some((text) => text !== undefined && text.includes(head))
      if (partial) continue
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'source_extracts', extractIndex],
        message: `this extract appears in none of the claim's cited sources; quote the source verbatim, widen its snapshot, or drop the claim`,
      })
    }
  }
})

const PlaceholderItemSchema = z.strictObject({
  id: z.literal('item_001'),
  item_number: z.null(),
  title: z.string().min(1),
  tier: z.literal('standard'),
  vote_required: z.literal(false),
  tier_reason: z.tuple([z.literal('placeholder')]),
  display: z.strictObject({
    summary: z.string().min(1),
    constituent_sentiment: z.null(),
    recent_news: z.null(),
    budget_impact: z.null(),
    talking_points: z.null(),
  }),
  research: z.strictObject({
    raw_context: z.array(RawContextChunkSchema).min(1),
    full_treatment: z.null(),
  }),
})

const MeetingBriefingPlaceholderSchema = MeetingBriefingOutputBase.extend({
  briefing_status: z.enum(PLACEHOLDER_STATUSES),
  meeting_time: z.string().regex(/^(([01][0-9]|2[0-3]):[0-5][0-9])?$/),
  meeting_timezone: z.string().max(64),
  items: z.array(PlaceholderItemSchema).length(1),
  claims: z.array(ClaimSchema).max(0),
}).superRefine((artifact, ctx) => {
  const decisions = artifact.run_metadata.run_decisions ?? []
  if (decisions.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['run_metadata', 'run_decisions'],
      message: `briefing_status "${artifact.briefing_status}" must say what the run found; run_decisions[] is empty`,
    })
  }
  const disclosure = artifact.disclosure.toLowerCase()
  const missing = DISCLOSURE_PHRASES.filter(
    (phrase) => !disclosure.includes(phrase.toLowerCase()),
  )
  if (missing.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['disclosure'],
      message: `disclosure is missing the required phrases: ${missing.join(', ')}`,
    })
  }
  // A placeholder owes the reader a trail. `awaiting_agenda` and
  // `no_meeting_found` must show all four discovery channels, or one of the
  // two status-gated channel-0 bails, exactly as the PMF Engine's gate
  // required. This is what stops a run that checked one page from declaring
  // the agenda unpublished.
  if (
    artifact.briefing_status === 'awaiting_agenda' ||
    artifact.briefing_status === 'no_meeting_found'
  ) {
    const missing = missingDiscoveryChannels(
      artifact.briefing_status,
      decisions,
    )
    if (missing.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['run_metadata', 'run_decisions'],
        message: `briefing_status "${artifact.briefing_status}" is missing discovery channel attempts for ${missing.join(', ')}; each of channels 1-4 needs a run_decisions entry whose decision begins "channel_<N>_"`,
      })
    }
  }

  // The same framing scan the ready arm runs, over the fields a placeholder
  // carries: the summary it renders, and the sources that document what the
  // run looked at.
  const scanPlaceholder = (path: string[], text: string, strict: boolean) => {
    const leak = internalLeak(text, strict)
    if (leak !== null) {
      ctx.addIssue({
        code: 'custom',
        path,
        message: `${path.join('.')} exposes a data-source internal ("${leak}") to the official`,
      })
    }
    if (POSTURE_OVERRIDE.test(text)) {
      ctx.addIssue({
        code: 'custom',
        path,
        message: `${path.join('.')} contains a "posture override" directive, which is internal authorization and never content`,
      })
    }
  }
  scanPlaceholder(
    ['executive_summary', 'lead_in'],
    artifact.executive_summary.lead_in,
    false,
  )
  const placeholderItem = artifact.items[0]
  if (placeholderItem) {
    scanPlaceholder(
      ['items', '0', 'display', 'summary'],
      placeholderItem.display.summary,
      false,
    )
  }
  for (const [index, source] of artifact.sources.entries()) {
    const strict = source.source_type === 'haystaq'
    scanPlaceholder(['sources', String(index), 'name'], source.name, strict)
    scanPlaceholder(
      ['sources', String(index), 'retrieved_text_or_snapshot'],
      source.retrieved_text_or_snapshot,
      strict,
    )
  }

  const sourceIds = new Set(artifact.sources.map((src) => src.id))
  for (const [
    index,
    chunk,
  ] of artifact.items[0]?.research.raw_context.entries() ?? []) {
    if (!sourceIds.has(chunk.source_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['items', 0, 'research', 'raw_context', index, 'source_id'],
        message: `raw context cites "${chunk.source_id}", which is not in sources[]`,
      })
    }
  }
})

export const MeetingBriefingOutputSchema = z.union([
  MeetingBriefingReadySchema,
  MeetingBriefingPlaceholderSchema,
])
export type MeetingBriefingOutput = z.infer<typeof MeetingBriefingOutputSchema>

// The artifact every reader already takes (src/generated/agent-job-contracts.ts).
// The schema above has held the output to the manifest's bounds, so this is
// where the two spellings meet and nowhere else.
export const toMeetingBriefingArtifact = (
  output: MeetingBriefingOutput,
): PrismaJson.MeetingBriefingArtifact =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  output as unknown as PrismaJson.MeetingBriefingArtifact

// Kept beside the schema so a reader can ask the same question the dispatch
// gate and the qa/ gate asked without re-deriving the enum.
export const isPlaceholderStatus = (
  status: string | undefined,
): status is (typeof PLACEHOLDER_STATUSES)[number] =>
  status !== undefined &&
  (PLACEHOLDER_STATUSES as readonly string[]).includes(status)
