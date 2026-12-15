import {
  joinGroupNames,
  READ_REPRESENTATIVENESS_LABELS,
  underrepresentedGroupName,
  type ManagedCivicPanelStatus,
  type PriorityReadStatus,
  type UnderrepresentedGroup,
} from '@goodparty_org/contracts'
import { SERVE_CITIZENS_PANEL_COPY } from '../../contacts/citizens-panel/citizensPanelCopy'

const NO_ONE_ASKED = 'No one asked yet'
const FEW_MORE_OVERALL = 'Need a few more answers overall'

// Every group has its answers, but not yet the district's total: one
// answer counts in every group, so the groups fill before the total does.
const onlyTotalShort = (read: PriorityReadStatus): boolean =>
  read.status === 'notYetRepresentative' &&
  read.groupsTotal > 0 &&
  read.groupsHeard === read.groupsTotal

const groupList = (
  read: PriorityReadStatus,
  groups: readonly UnderrepresentedGroup[],
): string =>
  joinGroupNames(
    groups.map((group) => underrepresentedGroupName(group, read.status)),
  )

// A group nobody in has answered is still to hear from; one with a few
// answers needs more of them.
const shortLine = (read: PriorityReadStatus): string => {
  const unheard = read.underrepresented.filter((group) =>
    read.unheard?.includes(group),
  )
  const few = read.underrepresented.filter(
    (group) => !read.unheard?.includes(group),
  )
  if (unheard.length === 0) {
    return `Need a few more answers from ${groupList(read, few)}`
  }
  const still = `Still need to hear from ${groupList(read, unheard)}`
  return few.length === 0
    ? still
    : `${still}, and a few more answers from ${groupList(read, few)}`
}

// Shared by the priority page and its results page, so a read reads the
// same everywhere it shows.
export const READ_STATUS_COPY = {
  // Enough people have answered is a good read the census could not be
  // checked against, so it says nothing about which groups answered.
  goodLine: (read: PriorityReadStatus): string =>
    read.status === 'enoughAnswers'
      ? READ_REPRESENTATIVENESS_LABELS.enoughAnswers
      : "You've heard from every group",
  getAnswers: 'Get answers',
  noOneAsked: NO_ONE_ASKED,
  // Get answers is for a check that is out, a read that is still short, and
  // no follow-up text already on its way.
  canGetAnswers: (read: PriorityReadStatus): boolean =>
    read.checkOut === true &&
    !read.good &&
    !read.followUp &&
    !read.followUpSent,
  seeWhatWeHeard: 'See what we heard',
  whatWeHeard: 'What we heard',
  label: (read: PriorityReadStatus): string => {
    if (!read.good && !read.checkOut) return NO_ONE_ASKED
    return onlyTotalShort(read)
      ? FEW_MORE_OVERALL
      : READ_REPRESENTATIVENESS_LABELS[read.status]
  },
  // Whether the status line names groups, so a heading that already says
  // the total is short is not repeated under it.
  namesGroups: (read: PriorityReadStatus): boolean =>
    read.underrepresented.length > 0 && !onlyTotalShort(read),
  // The status, then the groups it is about, for the phone's one row and
  // the desktop rail alike.
  statusLine: (read: PriorityReadStatus): string => {
    if (read.good) return READ_STATUS_COPY.goodLine(read)
    if (!read.checkOut) return READ_STATUS_COPY.noOneAsked
    if (onlyTotalShort(read)) return FEW_MORE_OVERALL
    if (read.underrepresented.length === 0) {
      return READ_REPRESENTATIVENESS_LABELS[read.status]
    }
    return shortLine(read)
  },
  // The results page's heading over what was heard: whether it is a good
  // read, never whether it can be seen.
  readQuality: (read: PriorityReadStatus): string =>
    read.good ? 'This is a good read' : 'Not a good read yet',
  earlyCaveat: (place: string | null): string =>
    `What people said so far may not reflect all of ${place ?? 'your district'}.`,
  // A follow-up text paid for with the first: when it goes and to whom.
  followUp: (texts: number, date: string): string =>
    `Follow-up text to ${texts.toLocaleString()} people on ${date}`,
} as const

export const resultsHref = (priorityId: string): string =>
  `/dashboard/priorities/${encodeURIComponent(priorityId)}/results`

// The results page's Get answers goes back to the priority, which sends the
// agent the same hidden turn its own button does.
export const GET_ANSWERS_PARAM = 'getAnswers'

export const getAnswersHref = (priorityId: string): string =>
  `/dashboard/priorities/${encodeURIComponent(priorityId)}?${GET_ANSWERS_PARAM}=1`

// The dot beside a status, so the label is never read by colour alone.
export const READ_STATUS_DOT: Record<PriorityReadStatus['status'], string> = {
  tooEarly: 'bg-muted-foreground',
  notYetRepresentative: 'bg-destructive',
  gettingClose: 'bg-warning',
  representative: 'bg-primary',
  enoughAnswers: 'bg-primary',
}

// The civic panel GoodParty builds, under the read: the titles the civic
// panel page leads with, and how many residents have joined.
export const civicPanelStanding = (
  status: Exclude<ManagedCivicPanelStatus, 'stopped'>,
  members: number,
  goal: number,
  place: string | null,
): { title: string; line: string } => {
  const hero = SERVE_CITIZENS_PANEL_COPY.hero
  const joined = SERVE_CITIZENS_PANEL_COPY.joinedOfGoal(members, goal)
  switch (status) {
    case 'building':
      return { title: hero.building.title, line: joined }
    case 'paused':
      return { title: hero.paused.title, line: joined }
    case 'exhausted':
      return {
        title: SERVE_CITIZENS_PANEL_COPY.shortOfGoal.title,
        line: `${joined}, so what you hear may not reflect all of ${place ?? 'your district'}.`,
      }
    case 'ready':
      return {
        title: hero.ready.title,
        line: hero.ready.line(members, goal, place),
      }
  }
}
