import {
  CIVIC_PANEL_SEGMENT,
  type CivicPanelPlaceKind,
  type UnderrepresentedGroup,
} from '@goodparty_org/contracts'

// Where the panel stands, for the page's lead card.
export type CivicPanelStage =
  | 'start'
  | 'building'
  | 'paused'
  | 'ready'
  | 'exhausted'

const count = (n: number): string => n.toLocaleString('en-US')

const askWhenever = (place: string | null): string =>
  `Ask them what they think whenever you want to hear from ${place ? `all of ${place}` : 'your whole district'}.`

// The petals and the bubble map compare two shares, side by side: a
// group's or an area's share of the district's residents, and its share of
// whoever the chart counts. The civic panel counts members; a priority's
// results count answers (ANSWER_SHARE_COPY in resultsCopy.ts).
export interface ShareChartCopy {
  groupsCaption: string
  areasCaption: Record<CivicPanelPlaceKind, string>
  groupsSummary: (aboutRight: number, total: number) => string
  // Under the count in the flower's center.
  centerLabel: string
  shares: (residents: string, counted: string) => string
  bloomLegend: Record<'low' | 'short' | 'met' | 'few', string>
  legendRing: string
  mapLegend: Record<'over' | 'under' | 'even', string>
  everyGroup: string
}

export const MEMBER_SHARE_COPY: ShareChartCopy = {
  groupsCaption:
    "Your civic panel should look like your district. Here's how each group compares.",
  areasCaption: {
    tract:
      "Your civic panel should look like your district. Here's how each area compares.",
    precinct:
      "Your civic panel should look like your district. Here's how each precinct compares.",
  },
  groupsSummary: (aboutRight, total) =>
    `${aboutRight} of ${total} groups are about right or more on your civic panel.`,
  centerLabel: 'about right',
  shares: (residents, members) =>
    `${residents} of residents, ${members} of members`,
  bloomLegend: {
    low: 'Joined much less',
    short: 'Joined a bit less',
    met: 'About right or more',
    few: 'Too few to tell',
  },
  legendRing: 'Your district',
  mapLegend: {
    under: 'Joined less',
    even: 'About right',
    over: 'Joined more',
  },
  everyGroup: 'Every group is about right or more.',
}

// A name that starts its line: a group, or a tract label like "around Calm
// Water Dr", which reads lower case mid-sentence.
export const capitalizeFirst = (words: string): string =>
  words.charAt(0).toUpperCase() + words.slice(1)

// A priority's title mid-sentence. One that opens on an acronym ("ADU
// rules") keeps it.
const lowerFirst = (words: string): string =>
  /^.[A-Z]/.test(words) ? words : words.charAt(0).toLowerCase() + words.slice(1)

// How many have joined, against the goal until they pass it: never "234 of
// 178". gp-api's home card (managedPanelProgressCardContent) says the same.
const joinedOfGoal = (members: number, goal: number): string =>
  members >= goal
    ? `${count(members)} ${members === 1 ? 'resident has' : 'residents have'} joined`
    : `${count(members)} of ${count(goal)} residents have joined`

export const CITIZENS_PANEL_PATH = '/dashboard/contacts/citizens-panel'

// Where the official came to the panel page from, for its Civic Panel Viewed event.
export const CIVIC_PANEL_ENTRY_PARAM = 'from'
export type CivicPanelEntry =
  | 'chief_of_staff_home'
  | 'chief_of_staff_chat'
  | 'contacts'
  | 'outreach'
export const civicPanelHref = (from: CivicPanelEntry): string =>
  `${CITIZENS_PANEL_PATH}?${CIVIC_PANEL_ENTRY_PARAM}=${from}`
// The page opened on a priority's gaps, from that priority's What we heard.
export const CIVIC_PANEL_PRIORITY_PARAM = 'priority'
// The built-in list under Constituent lists. The segment doubles as the list
// id in the path, the way "all" does for All constituents.
export const CITIZENS_PANEL_LIST_PATH = `/dashboard/contacts/lists/${CIVIC_PANEL_SEGMENT}`

export const SERVE_CITIZENS_PANEL_COPY = {
  title: 'Your civic panel',
  caption: 'Residents who said yes to being asked for their views.',
  members: 'Members',
  reachedRecently: 'Reached in the last 30 days',
  reachedRecentlyDetail: 'Texted, called or visited by your office.',
  askableNow: 'Ready to ask',
  askableNowDetail: 'Not contacted in the last 30 days',
  seePanel: 'See your civic panel',
  empty: 'Nobody has joined your civic panel yet.',
  loadError:
    "We couldn't load your civic panel. Refresh the page to try again.",
  backToContacts: 'Back to constituents',
  seeMembers: 'See members',
  membersLoading: 'Loading members…',
  membersError: "We couldn't load the members right now.",
  membersShown: (shown: number, total: number) =>
    `Showing the first ${count(shown)} of ${count(total)}.`,
  listTitle: 'Civic panel',
  listFilter: 'On your civic panel.',
  // Where the members live, over the map and the list of places.
  placesTitle: 'Where your civic panel members live',
  // A precinct as filed. A tract goes by its label, else `unnamedTract`.
  precinctName: (name: string) => `Precinct ${name}`,
  milestone: {
    firstYes: () => 'First yes',
    canCompare: (at: number) => `${at} members`,
    halfway: () => 'Halfway',
    full: () => 'Full civic panel',
  },
  milestoneState: {
    done: 'Done',
    next: 'Next',
    upcoming: 'Not yet',
  },
  milestonesLabel: "Your civic panel's milestones",
  seatsSummary: (filled: number, behind: number, one: string, many: string) =>
    behind > 0
      ? `Your district as 100 seats. ${filled} of 100 seats filled. ${behind} ${
          behind === 1 ? `${one} is` : `${many} are`
        } behind the rest.`
      : `Your district as 100 seats. ${filled} of 100 seats filled.`,
  legendEmpty: 'Empty seat',
  placesMapLabel: 'Map of where members live, compared with residents',
  bubbleMembers: (members: number) =>
    members === 1 ? '1 member' : `${members.toLocaleString()} members`,
  // A petal's name, short enough to sit around the flower.
  groupLabel: {
    age18to24: '18 to 24',
    age25to34: '25 to 34',
    age35to44: '35 to 44',
    age45to54: '45 to 54',
    age55to64: '55 to 64',
    age65plus: '65 and over',
    unreachedAreas: 'Unreached areas',
    men: 'Men',
    women: 'Women',
    white: 'White',
    black: 'Black',
    hispanic: 'Hispanic or Latino',
    asian: 'Asian',
  } satisfies Record<UnderrepresentedGroup, string>,
  // The page's lead card, by where the panel stands.
  hero: {
    start: {
      title: 'Your civic panel starts here',
      line: () => 'Every resident who says yes joins your civic panel.',
    },
    building: {
      title: 'Your civic panel is filling up',
      line: (members: number, goal: number, place: string | null) =>
        `${count(members)} ${place ? `${place} ` : ''}${members === 1 ? 'resident is' : 'residents are'} ready to share their views, on the way to ${count(goal)}.`,
    },
    // The home card says the same (gp-api's managedPanelProgressCardContent).
    paused: {
      title: 'Your civic panel is paused',
      line: (members: number, goal: number) =>
        members === 0
          ? 'Nobody has joined yet. Resume invites to start filling it.'
          : `${joinedOfGoal(members, goal)}. Resume invites to keep filling it.`,
    },
    ready: {
      title: 'Your civic panel is ready',
      line: (members: number, _goal: number, place: string | null) =>
        `${count(members)} ${place ? `${place} ` : ''}${members === 1 ? 'resident is' : 'residents are'} on your civic panel. ${askWhenever(place)}`,
    },
    exhausted: {
      title: 'Every resident we can text has an invite',
      line: (members: number, goal: number) =>
        `${joinedOfGoal(members, goal)} your civic panel.`,
    },
  } satisfies Record<
    CivicPanelStage,
    {
      title: string
      line: (members: number, goal: number, place: string | null) => string
    }
  >,
  // The hero's bar below lg, in place of the seats.
  joinedOfGoal: (members: number, goal: number) => joinedOfGoal(members, goal),
  firstJoinTitle: 'Who joins first',
  firstJoinLine: (firstInvites: string | null, place: string) =>
    `${firstInvites ? `Your first invites go out ${firstInvites}. ` : ''}As residents reply, they take their seats here, and you'll see which parts of ${place} we still need to hear from.`,
  nextTitle: "Who we're inviting next",
  nextTitleExhausted: 'Groups still short',
  nextLine: (place: string) =>
    `These groups have fewer seats than their share of ${place}, so the next invites lean toward them.`,
  nextLineExhausted: () =>
    'Everyone we can text has been invited. Reach these groups at the door or by phone.',
  // Opened on a priority: the groups it has not heard enough from.
  focusTitle: (priority: string) =>
    `Who we haven't heard from on ${lowerFirst(priority)}`,
  focusLine: 'Reach these groups at the door or by phone.',
  backToResults: 'Back to what we heard',
  // Each short group's two ways to reach it once the texts are done, and
  // the list each one saves.
  knockDoors: 'Knock doors',
  call: 'Call',
  reachListName: {
    door: (name: string) => `Knock doors: ${name}`,
    phone: (name: string) => `Call: ${name}`,
  },
  reachError: "We couldn't make that list. Try again.",
  reachNobody: 'Nobody there is left to reach this way.',
  groupSeats: (have: number, need: number) =>
    `${have} of ${need} ${need === 1 ? 'seat' : 'seats'}`,
  seeEveryGroup: 'See every group',
  // A full civic panel's members by age, gender and race, beside the place.
  makeupTitle: 'Your members by age, gender and race',
  makeupLine: 'Out of every 100 seats on your civic panel.',
  makeupKinds: { age: 'Age', gender: 'Gender', race: 'Race' },
  // A tract with no human name yet, never its number.
  unnamedTract: (place: string) => `A part of ${place}`,
  yourDistrict: 'your district',
  // The pinned chat bar's question on this page. "civic panel" never
  // breaks across its two lines on a phone.
  chatPlaceholder: 'Ask who still needs to join your civic\u00a0panel',
  // Once the civic panel is full there is no one left to recruit.
  chatPlaceholderFull: 'Ask what your civic\u00a0panel should weigh in\u00a0on',
  // Once every resident a text can reach has an invite: it can still be
  // asked, and filling the rest is the official's call.
  chatPlaceholderExhausted:
    'Ask what your civic\u00a0panel should weigh in on, or how to reach the\u00a0rest',
  // The one warning for a civic panel that ran out of texts short of its
  // goal, worded the same on this page, the Constituents section, the
  // priority and its results, and by the agents.
  shortOfGoal: {
    title: 'Your civic panel is short of its goal',
    line: (place: string | null) =>
      `What you hear may not reflect all of ${place ?? 'your district'}.`,
  },
  // How the members joined, under the hero's bar and seats. Members the
  // office added by hand count with the door (`joinedBySources`).
  joinedBy: {
    text: (n: number) => `${count(n)} by text`,
    door: (n: number) => `${count(n)} at the door`,
    phone: (n: number) => `${count(n)} by phone`,
  },
  joinedByLabel: 'How members joined',
} as const
