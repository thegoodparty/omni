import pageMetaData from 'helpers/metadataHelper'
import candidateAccess from '../shared/candidateAccess'
import { fetchUserCampaign } from 'app/onboarding/shared/getCampaign'
import NativeDoorKnockingPage from './native/NativeDoorKnockingPage'
import { parsePositiveListId } from 'app/dashboard/outreach/util/parsePositiveListId.util'
import { parseRecommendedListVariant } from 'app/dashboard/outreach/util/parseRecommendedListVariant.util'
import type {
  OutreachFlowSource,
  OutreachLaunchSource,
} from 'app/dashboard/outreach/util/outreachAnalytics'
import { ProposalLinkSchema } from '@goodparty_org/contracts'
import { parseTrackerOrigin } from 'app/dashboard/outreach/util/composeOutreachHref.util'
import { parseWalkableAreaParam } from './native/walkableAreaParam'
import { SERVE_DOOR_KNOCKING_PURPOSE_VALUES } from './native/createFlow/serveDoorKnockingPurposes'
import { COMMUNITY_INPUT_QUESTION_MAX_LENGTH } from '@goodparty_org/contracts'

// The surfaces that link here with `?create=1` and say where they are.
// Allowlisted so the query string cannot put an arbitrary value into
// analytics.
const CREATE_SOURCES: OutreachFlowSource[] = [
  'outreach_page',
  'voter_data',
  'campaign_plan',
  'campaign_manager',
  'duplicate',
]

// The agent surfaces that open this page's create flow. Allowlisted for the
// same reason as the sources above.
const LAUNCH_SOURCES: OutreachLaunchSource[] = [
  'expand_panel',
  'priorities',
  'chief_of_staff',
  'campaign_manager',
]

const meta = pageMetaData({
  title: 'Door Knocking | GoodParty.org',
  description: 'Door Knocking',
  slug: '/dashboard/door-knocking',
})
export const metadata = meta

export const dynamic = 'force-dynamic'

interface PageParams {
  searchParams: Promise<{
    listId?: string
    recommended?: string
    walkTurfId?: string
    outreachId?: string
    create?: string
    campaignOutreachId?: string
    source?: string
    proposalKey?: string
    priorityId?: string
    stepId?: string
    side?: string
    trackerTaskId?: string
    phase?: string
    purpose?: string
    question?: string
    area?: string
    launchSource?: string
    draftId?: string
    duplicate?: string
  }>
}

export default async function Page({
  searchParams,
}: PageParams): Promise<React.JSX.Element> {
  await candidateAccess()

  const [
    {
      listId,
      recommended,
      walkTurfId,
      outreachId,
      create,
      campaignOutreachId,
      source,
      proposalKey,
      priorityId,
      stepId,
      side,
      trackerTaskId,
      phase,
      purpose,
      question,
      area,
      launchSource,
      draftId,
      duplicate,
    },
    campaign,
  ] = await Promise.all([searchParams, fetchUserCampaign()])

  // Carries a saved list from the outreach hub's door-knocking tile so the
  // create flow's who step opens on it. The same parser the outreach page
  // uses, so the "ignore anything that isn't a positive integer" rule cannot
  // drift between the two landing pages: a missing or malformed id leaves the
  // page exactly as it was before the param existed, and an id that no longer
  // resolves to one of this org's lists is dropped downstream by the picker.
  const preselectedListId = parsePositiveListId(listId)
  // The hub tile's other carry: a voter data page recommendation not saved
  // yet. Same stance — an unknown variant is dropped, never an error.
  const preselectedRecommendedVariant = parseRecommendedListVariant(recommended)

  // A priority chat card's link, so the walk it starts puts that card's check
  // out. All or nothing: a link that does not parse is dropped, and the walk
  // is created as any other.
  const proposalLink = ProposalLinkSchema.safeParse({
    proposalKey,
    priorityId,
    stepId,
    side,
  })

  const childProps = {
    pathname: '/dashboard/door-knocking',
    campaign,
    preselectedListId,
    preselectedRecommendedVariant,
    // "Continue knocking" on an outreach row. A turf rather than a list, and
    // it opens that turf's walk rather than the create flow — the two params
    // name different nouns and do different things, which is why they are two.
    // Same positive-integer rule as `listId`, and for the same reason: an id
    // that names nothing is dropped downstream rather than handled here.
    walkTurfId: parsePositiveListId(walkTurfId),
    // Which row sent us, so closing that walk reopens its drawer.
    fromOutreachId: parsePositiveListId(outreachId),
    // The outreach hub's door-knocking tile asks to start a walk, so it
    // arrives with the create flow already open rather than on the rail.
    // Exactly `'1'` — anything else is somebody's stray query string, and the
    // page it would open a modal over is perfectly usable without one.
    openCreateFlow: create === '1',
    // Where the `?create=1` link was pressed, for the flow's stage events and
    // its Pro gate.
    createSource: CREATE_SOURCES.find((value) => value === source),
    // "Add another turf" from the campaign drawer — the id of the anchor
    // Outreach the new turf should join. Same positive-integer rule as the
    // list/turf ids above; the drawer never sends anything else, and a
    // malformed value is dropped rather than opening a broken flow.
    campaignOutreachId: parsePositiveListId(campaignOutreachId),
    ...(proposalLink.success &&
      proposalLink.data.proposalKey && { proposalLink: proposalLink.data }),
    // The campaign-plan task whose button opened the flow, so the task is
    // marked done once the walk is created. Dropped unless both halves parse.
    trackerTaskId: parseTrackerOrigin(trackerTaskId, phase)?.trackerTaskId,
    // A link's purpose and walkable area, which becomes the turf's
    // boundary. A Serve
    // purpose the flow does not know, or an area that is not a box, is
    // dropped, and the flow asks as usual.
    initialPurpose: SERVE_DOOR_KNOCKING_PURPOSE_VALUES.find(
      (value) => value === purpose,
    ),
    // A priority card's question, for the community input purpose it
    // carries. Blank is no question, and the flow asks for one.
    initialQuestion:
      question?.trim().slice(0, COMMUNITY_INPUT_QUESTION_MAX_LENGTH) ||
      undefined,
    prefillArea: parseWalkableAreaParam(area),
    // The agent surface that sent the official here, for the Outreach events.
    launchSource: LAUNCH_SOURCES.find((value) => value === launchSource),
    // A saved draft's row in outreach history ("Finish outreach"). The page
    // reads the draft and opens the create flow where it was left.
    resumeDraftId: parsePositiveListId(draftId),
    // A campaign's Duplicate in outreach history: its list and talking
    // points, never its turfs.
    duplicateOutreachId: parsePositiveListId(duplicate),
  }

  return <NativeDoorKnockingPage {...childProps} />
}
