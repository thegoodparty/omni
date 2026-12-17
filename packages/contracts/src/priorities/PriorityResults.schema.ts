import { z } from 'zod'

// What a priority's outreach brought back, pooled across every send linked to
// it (GET /v1/priorities/:id/results): the reach, the themes across every
// channel, where respondents live, and how the groups who answered compare
// with the district.

export const PRIORITY_RESULTS_CHANNELS = [
  'text',
  'phoneBanking',
  'doorKnocking',
  'social',
] as const
export const PriorityResultsChannelSchema = z.enum(PRIORITY_RESULTS_CHANNELS)
export type PriorityResultsChannel = z.infer<
  typeof PriorityResultsChannelSchema
>

export const PriorityResultsSendSchema = z.object({
  outreachId: z.number().int(),
  name: z.string().nullable(),
  channel: PriorityResultsChannelSchema,
  date: z.string().nullable(),
  // People the send reached (texted, called, knocked). Null for a post,
  // which has no audience to count.
  reached: z.number().int().nullable(),
  responded: z.number().int().nullable(),
})
export type PriorityResultsSend = z.infer<typeof PriorityResultsSendSchema>

// Whether enough voices stand behind a theme: strong when every group the
// read counts (the results page's "who you're hearing from") has at least
// THEME_VOICES_PER_GROUP of the theme's people, fair when at least half the
// groups do, thin when fewer.
export const ThemeVoicesSchema = z.enum(['strong', 'fair', 'thin'])
export type ThemeVoices = z.infer<typeof ThemeVoicesSchema>
export const THEME_VOICES_PER_GROUP = 3

// One theme from the priority's latest pooled synthesis run, most people
// first. `people` is distinct people counted now: confirmed notes and
// replies, so someone who texted twice counts once. `voices` is absent when
// the district could not be read.
export const PriorityThemeSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  people: z.number().int(),
  voices: ThemeVoicesSchema.optional(),
})
export type PriorityTheme = z.infer<typeof PriorityThemeSchema>

// What people said behind one theme, for the results page's theme view
// (GET /v1/priorities/:id/results/themes/:themeId/comments). The words only:
// nothing about who said them, so no name, number, address or person id
// ever rides along. A `reply` is a resident's own text; a `note` is a
// canvasser's summary of a door or phone conversation, never quoted as the
// resident's words. Oldest first.
export const PriorityThemeCommentKindSchema = z.enum(['reply', 'note'])
export type PriorityThemeCommentKind = z.infer<
  typeof PriorityThemeCommentKindSchema
>

export const PriorityThemeCommentSchema = z.object({
  text: z.string(),
  kind: PriorityThemeCommentKindSchema,
})
export type PriorityThemeComment = z.infer<typeof PriorityThemeCommentSchema>

export const PriorityThemeCommentsSchema = z.object({
  themeId: z.string(),
  comments: z.array(PriorityThemeCommentSchema),
})
export type PriorityThemeComments = z.infer<typeof PriorityThemeCommentsSchema>

// How much the whole read can be leaned on, with the theme cards' labels
// (Strong signal, Solid signal, Low signal): strong when every major group of
// the read has at least three answers, some when at least half do, low when
// fewer.
export const PrioritySignalSchema = z.enum(['strong', 'some', 'low'])
export type PrioritySignal = z.infer<typeof PrioritySignalSchema>

export const PRIORITY_SIGNAL_LABELS: Record<PrioritySignal, string> = {
  strong: 'Strong signal',
  some: 'Solid signal',
  low: 'Low signal',
}

// The signal said in a line, by the home card and the agents alike.
export const PRIORITY_SIGNAL_LINES: Record<PrioritySignal, string> = {
  strong: "Strong signal: we've heard from every group",
  some: "Solid signal: we've heard from most groups",
  low: "Low signal: we haven't heard from most groups yet",
}

// How far a priority's answers have got toward a read of every major group
// in the district: no voices from some, or too few from some.
// `enoughAnswers` is a good read the census could not be checked against, so
// it makes no claim about who answered. gp-api no longer reports
// `gettingClose`; it stays so the enum only ever grows.
export const ReadRepresentativenessSchema = z.enum([
  'tooEarly',
  'notYetRepresentative',
  'gettingClose',
  'representative',
  'enoughAnswers',
])
export type ReadRepresentativeness = z.infer<
  typeof ReadRepresentativenessSchema
>

// The statuses gp-api's groupReadStatus calls `good`.
export const GOOD_READ_STATUSES: readonly ReadRepresentativeness[] = [
  'representative',
  'enoughAnswers',
]

export const UnderrepresentedGroupSchema = z.enum([
  'age18to24',
  'age25to34',
  'age35to44',
  'age45to54',
  'age55to64',
  'age65plus',
  'unreachedAreas',
  'men',
  'women',
  'white',
  'black',
  'hispanic',
  'asian',
])
export type UnderrepresentedGroup = z.infer<typeof UnderrepresentedGroupSchema>

// How a group is named in a sentence, in the app and by the agents alike:
// "Need a few more answers from people 65 and over". Each name reads whole
// in a list joined with "and", so none ends on a clause of its own.
export const UNDERREPRESENTED_GROUP_NAMES: Record<
  UnderrepresentedGroup,
  string
> = {
  age18to24: 'people 18 to 24',
  age25to34: 'people 25 to 34',
  age35to44: 'people 35 to 44',
  age45to54: 'people 45 to 54',
  age55to64: 'people 55 to 64',
  age65plus: 'people 65 and over',
  unreachedAreas: 'people in some parts of your district',
  men: 'men',
  women: 'women',
  white: 'white residents',
  black: 'Black residents',
  hispanic: 'Hispanic or Latino residents',
  asian: 'Asian residents',
}

// Once every neighborhood has been heard from, the ones still named are the
// ones the model is unsure of, not ones nobody answered in.
export const UNSURE_AREAS_NAME = 'people in a few neighborhoods'

export const underrepresentedGroupName = (
  group: UnderrepresentedGroup,
  status: ReadRepresentativeness,
): string =>
  group === 'unreachedAreas' && status === 'gettingClose'
    ? UNSURE_AREAS_NAME
    : UNDERREPRESENTED_GROUP_NAMES[group]

// Groups named together in one sentence: "men", "men and women", or
// "people 65 and over, men and women".
export const joinGroupNames = (names: readonly string[]): string =>
  names.length <= 2
    ? names.join(' and ')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

// The status's name wherever it shows, in the app and from the agents.
export const READ_REPRESENTATIVENESS_LABELS: Record<
  ReadRepresentativeness,
  string
> = {
  tooEarly: 'Waiting to hear back',
  notYetRepresentative: 'A few groups need more answers',
  gettingClose: 'Still unsure what some groups think',
  representative: 'Every group heard',
  enoughAnswers: 'Enough people have answered',
}

// Grid squares about 400m on a side at US latitudes: a few blocks, so one
// square never stands for one household. The results page bins answers on
// it, and the area of a district not reached yet is drawn from it.
export const DISTRICT_GRID_CELL_DEGREES = 0.004

// Cells about 170m (a tenth of a mile) on a side at US latitudes, for the
// bubble maps of where people are: fine enough that a bubble can stand for
// one person, coarse enough that it covers a block or so of homes, never
// one. The map clusters cells where they are dense and stops zooming in
// before one cell is wider than a few houses.
export const PLACE_BUBBLE_CELL_DEGREES = 0.0015

// One cell of a bubble map, at the cell's center, never a person's point or
// id. `people` is how many of the people mapped live in it, `share` their
// share of all of them, `districtShare` the district's residents it stands
// for: its own, and its part (by residents) of the cells in its half-mile
// square nobody mapped lives in. Shares are fractions, so a cluster of
// cells sums them to compare its people with its residents. A row with no
// people (`people` 0, `share` 0) is a half-mile or wider square nobody
// mapped lives in, residents only: summed into the clusters around it and
// never drawn.
// `areaShare` and `areaDistrictShare` are the same two shares over the
// half-mile square around a cell with people, which a bubble standing
// alone is colored by: a tenth-mile cell holds too few residents to
// expect even one person in it.
export const PlaceBubbleSchema = z.object({
  lat: z.number(),
  lng: z.number(),
  people: z.number().int().nonnegative(),
  share: z.number(),
  districtShare: z.number(),
  areaShare: z.number().optional(),
  areaDistrictShare: z.number().optional(),
})
export type PlaceBubble = z.infer<typeof PlaceBubbleSchema>

// Whether a priority has heard from every major group in the district:
// answers pooled across texts, calls and doors, at least three from each
// major group (3% or more of the district by age, neighborhood, race when it
// can be named, and gender), and the district's answersNeeded heard in all.
// gp-api's groupReadStatus decides `good`: representative, or
// answersNeeded() met when the district could not be read. `needed` is the
// larger of the district's answersNeeded and the answers so far plus those
// still missing for every major group to have three: a floor, not a
// promise. `groupsHeard` of
// `groupsTotal` major groups have their three; both are 0 when the district
// could not be read.
export const PriorityReadStatusSchema = z.object({
  answers: z.number().int().nonnegative(),
  needed: z.number().int().positive(),
  groupsHeard: z.number().int().nonnegative().default(0),
  groupsTotal: z.number().int().nonnegative().default(0),
  // Of the groups not yet heard, how many belong to the groups named in
  // `underrepresented`: the ones the read needs answers from next. Absent
  // from reads served before it existed.
  groupsNext: z.number().int().nonnegative().optional(),
  // People toward a balanced read: `representativeAnswers` counts each
  // answer only while its group is within its share of
  // `representativeNeeded`, the district's floor, so the extra answers of a
  // group heard plenty never fill a seat. The seats and bar show these.
  // Absent from reads served before they existed.
  representativeAnswers: z.number().int().nonnegative().optional(),
  representativeNeeded: z.number().int().positive().optional(),
  good: z.boolean(),
  status: ReadRepresentativenessSchema,
  // The one or two groups holding the read back, the one to hear from
  // first leading. Empty once representative.
  underrepresented: z.array(UnderrepresentedGroupSchema).max(2),
  // The groups in `underrepresented` nobody in has answered yet, so the
  // line says "Still need to hear from" them rather than asking for more
  // answers. Absent from reads served before it existed.
  unheard: z.array(UnderrepresentedGroupSchema).max(2).optional(),
  // A follow-up text paid for and not sent yet: when it goes out and how
  // many it texts. Absent when there is none.
  followUp: z
    .object({
      scheduledLocalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      texts: z.number().int().positive(),
    })
    .optional(),
  // A check is out: something sent to residents on any channel, counted
  // from checkout. Absent means nobody has been asked yet, so there is
  // nothing to get answers on.
  checkOut: z.boolean().optional(),
  // The follow-up text has gone out. With it, a short read is closed with
  // doors and calls, never a third text.
  followUpSent: z.boolean().optional(),
  // Every send that went out on the priority asked a civic panel GoodParty
  // has run out of texts for, short of its goal but with enough members to
  // ask. Before a good read, what it heard is shown with a warning rather
  // than held back: better to hear from someone than no one.
  shortCivicPanel: z.boolean().optional(),
  // The results overview's signal, decided by the same rule so the two
  // never disagree. Null with too few answers in all, or when the district
  // could not be read. Absent from reads served before it existed.
  signal: PrioritySignalSchema.nullable().optional(),
  // The sends on the priority someone answered, oldest first, so the
  // priority page can tell the agent about results it has not heard yet.
  // Absent from reads served before it existed.
  answeredOutreachIds: z.array(z.number().int().positive()).optional(),
})
export type PriorityReadStatus = z.infer<typeof PriorityReadStatusSchema>

// Shares are fractions, 0.25 is 25%. The page draws from them and never
// prints a share.
// `answers` is the people in the group with a coded answer, and
// `answersTotal` everyone with a coded answer on its dimension, so the page
// can say "4 of 48". Absent from results served before they existed.
export const PriorityResultsGroupSchema = z.object({
  group: UnderrepresentedGroupSchema,
  districtShare: z.number(),
  answerShare: z.number(),
  answers: z.number().int().optional(),
  answersTotal: z.number().int().optional(),
})
export type PriorityResultsGroup = z.infer<typeof PriorityResultsGroupSchema>

// A major part of the district the read counts by: a census tract, or in a
// large district an area of tracts. `label` is its human name ("West
// Asheville"), absent until it has one, when the page calls it a part of
// the place; never a tract number. Shares only, like groups, so no one's
// home is shown.
export const PriorityResultsPlaceSchema = z.object({
  key: z.string(),
  label: z.string().optional(),
  districtShare: z.number(),
  answerShare: z.number(),
  answers: z.number().int().optional(),
  answersTotal: z.number().int().optional(),
})
export type PriorityResultsPlace = z.infer<typeof PriorityResultsPlaceSchema>

// The top of the results page: what was asked, how many answered, and what
// the answers came to.
//
// `question` is a short plain paraphrase of what the send asked, written once
// per send by a model ("Should Fulshear keep its current waste provider or
// switch?"), from the most recent send that has one. Null until written.
//
// `questionType` is `choice` when the answers were grouped by the options the
// question offered, else `open_ended`.
export const PriorityQuestionTypeSchema = z.enum(['choice', 'open_ended'])
export type PriorityQuestionType = z.infer<typeof PriorityQuestionTypeSchema>

// One option of a choice question: its short label (the page's bar list
// truncates near 24 characters), the distinct people who gave it, and their
// share of everyone who gave one of the options, a fraction. Most first.
export const PriorityAnswerShareSchema = z.object({
  label: z.string(),
  people: z.number().int().nonnegative(),
  share: z.number(),
})
export type PriorityAnswerShare = z.infer<typeof PriorityAnswerShareSchema>

// What the answers came to. `clear`: a choice question's top option holds at
// least 60% of the answers, or on an open-ended question one theme was raised
// by at least a third of respondents; `headline` names that option or theme.
// `split`: enough answers, but nothing clears that bar. `not_enough`: fewer
// answers in all than the district's answersNeeded. Only the answers decide
// it: who is still missing (`gaps`) never changes it.
export const PriorityOutcomeKindSchema = z.enum([
  'clear',
  'split',
  'not_enough',
])
export type PriorityOutcomeKind = z.infer<typeof PriorityOutcomeKindSchema>

export const PriorityOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('clear'), headline: z.string() }),
  z.object({ kind: z.literal('split') }),
  z.object({ kind: z.literal('not_enough') }),
])
export type PriorityOutcome = z.infer<typeof PriorityOutcomeSchema>

export const CompassDirectionSchema = z.enum([
  'east',
  'northeast',
  'north',
  'northwest',
  'west',
  'southwest',
  'south',
  'southeast',
])
export type CompassDirection = z.infer<typeof CompassDirectionSchema>

// An area's name in parts, so a list of them can write each one short.
// `name` is the neighborhood, or the street the area is named from, never
// with "around" ("Fulshear Lake Trce"). `street` tells two areas of one
// neighborhood apart, and `direction` says which way it lies from the
// others still named alike.
export const PriorityResultsAreaNameSchema = z.object({
  name: z.string(),
  street: z.string().optional(),
  direction: CompassDirectionSchema.optional(),
})
export type PriorityResultsAreaName = z.infer<
  typeof PriorityResultsAreaNameSchema
>

// An area written short for a list, its street and direction in
// parentheses: "Fulshear Lake Trce (southwest)".
export const shortAreaName = ({
  name,
  street,
  direction,
}: PriorityResultsAreaName): string => {
  const detail = [street, direction].filter(Boolean).join(', ')
  return detail ? `${name} (${detail})` : name
}

// Who the read still needs to hear from: every major area and group short of
// three answers, largest first. `areas` are neighborhood names, never a
// tract number; `unnamedAreas` counts the ones with no name yet. `groups`
// are plain words ("people 18 to 24"). `areaNames` are the same areas as
// `areas`, in order, in parts; absent from results served before it.
export const PriorityResultsGapsSchema = z.object({
  areas: z.array(z.string()),
  areaNames: z.array(PriorityResultsAreaNameSchema).optional(),
  unnamedAreas: z.number().int().nonnegative(),
  groups: z.array(z.string()),
})
export type PriorityResultsGaps = z.infer<typeof PriorityResultsGapsSchema>

export const PriorityResultsOverviewSchema = z.object({
  question: z.string().nullable(),
  summary: z.string().nullable().optional(),
  questionType: PriorityQuestionTypeSchema,
  counts: z.object({
    // Distinct people the sends asked (texted, called, knocked).
    sentTo: z.number().int().nonnegative(),
    // Distinct people who answered, as `respondents.total`.
    responded: z.number().int().nonnegative(),
    // Distinct people who opted out in reply to a text send. Null when no
    // send could carry an opt-out reply (calls and doors only).
    optedOut: z.number().int().nonnegative().nullable(),
  }),
  // A choice question's options, most first. Empty on an open-ended one.
  answers: z.array(PriorityAnswerShareSchema),
  // Null while there are enough answers but none has been grouped yet: the
  // first themes are still being written.
  outcome: PriorityOutcomeSchema.nullable(),
  // Null on `not_enough`, and when the district could not be read.
  signal: PrioritySignalSchema.nullable(),
  gaps: PriorityResultsGapsSchema,
})
export type PriorityResultsOverview = z.infer<
  typeof PriorityResultsOverviewSchema
>

export const PriorityResultsSchema = z.object({
  priorityId: z.string(),
  readStatus: PriorityReadStatusSchema,
  sends: z.array(PriorityResultsSendSchema),
  respondents: z.object({
    total: z.number().int(),
    // Distinct people per channel. Someone heard by text and at the door
    // counts once in each, so the channels can add up to more than total.
    byChannel: z.object({
      text: z.number().int(),
      phoneBanking: z.number().int(),
      doorKnocking: z.number().int(),
    }),
    joinedCivicPanel: z.number().int(),
  }),
  themes: z.array(PriorityThemeSchema),
  // A pooled run is in flight: the themes shown are the previous run's.
  summarizing: z.boolean(),
  // Each major group the read counts (age band, gender, and race when it may
  // be named): its share of the district and of the coded answers. Empty
  // when the district could not be read.
  groups: z.array(PriorityResultsGroupSchema),
  // Each major tract or area, the same way. Empty when the district could
  // not be read.
  places: z.array(PriorityResultsPlaceSchema),
  // Where respondents live, as bubbles on cells of the district. Empty
  // while the counts are being worked out, or when the district could not
  // be read. Absent from results served before it existed.
  bubbles: z.array(PlaceBubbleSchema).optional(),
  // The page top. Absent from results served before it existed.
  overview: PriorityResultsOverviewSchema.optional(),
  // Always empty. Kept for one release so a page still on the previous
  // webapp bundle reads no points instead of crashing; remove after.
  points: z.array(z.never()),
})
export type PriorityResults = z.infer<typeof PriorityResultsSchema>
