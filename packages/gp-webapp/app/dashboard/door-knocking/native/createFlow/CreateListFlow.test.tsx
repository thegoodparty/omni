import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps, ReactElement } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import filterSections from 'app/dashboard/contacts/shared/filters.config'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import CreateListFlow from './CreateListFlow'
import type { SavedListOption } from './savedListOptions'
import type { PolygonRing } from '../VoterMapCanvas'
import type { TurfDraft } from '../turfDrafts'
import { DoorKnockingSurfaceProvider } from '../doorKnockingSurface'
import type { OutreachGateState } from 'app/dashboard/outreach/v2/gate/useOutreachGate'
import { gateRef } from 'app/dashboard/outreach/v2/gate/testing/mockReactiveGate'
import type { CreateDoorKnockingTurf } from '@goodparty_org/contracts'
import { DOOR_KNOCKING_TALKING_POINTS_MAX_LENGTH } from '@goodparty_org/contracts'

// The success screen's turf cards carry the assignee menu, which reads the
// viewer's organization; these tests render without an OrganizationProvider,
// whose absence throws.
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => undefined,
  useOrganizationRole: () => undefined,
}))
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({ successSnackbar: vi.fn(), errorSnackbar: vi.fn() }),
}))

vi.mock('helpers/analyticsHelper', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('helpers/analyticsHelper')>()
  return { ...actual, trackEvent: vi.fn() }
})

// Milestone 2's in-flow gate, driven directly the way PhoneBankingFlow's own
// gate suite drives it: the flag/membership plumbing behind the hook has its
// own tests, and the requirement clearing mid-upgrade is a behavior this file
// has to be able to stage. Ungated by default, so every other case here is
// the Pro candidate this flow shipped for.
vi.mock('app/dashboard/outreach/v2/gate/useOutreachGate', async () => {
  const { useMockOutreachGate } =
    await import('app/dashboard/outreach/v2/gate/testing/mockReactiveGate')
  return { useOutreachGate: useMockOutreachGate }
})

// Per-campaign pricing flag: off keeps the gate exactly as it was.
const planFlagRef = vi.hoisted(() => ({ enabled: false }))
vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({
    ready: true,
    enabled: planFlagRef.enabled,
  }),
}))

// Mounts real Stripe surfaces; the flow only owns whether the gate is on
// screen and what its completion runs, so the stand-in exposes both as
// buttons.
vi.mock('app/dashboard/pro-upgrade/components/ProUpgradeFlow', () => ({
  default: ({
    onComplete,
    onExit,
    onFirstStepBack,
  }: {
    onComplete: () => void
    onExit: () => void
    onFirstStepBack?: () => void
  }) => (
    <div data-testid="pro-upgrade-flow">
      {onFirstStepBack && (
        <button type="button" onClick={onFirstStepBack}>
          Wizard back
        </button>
      )}
      <button type="button" onClick={onComplete}>
        Finish upgrade
      </button>
      <button type="button" onClick={onExit}>
        Finish later
      </button>
    </div>
  ),
}))

const FREE_GATE: OutreachGateState = {
  enabled: true,
  resolved: true,
  requirement: 'pro',
  twoStep: false,
  membership: {
    tier: 'free',
    texting: 'needs_verification',
    pinDelivery: null,
    isElectedOffice: false,
  },
  tcrCompliance: null,
}

const PRO_GATE: OutreachGateState = {
  enabled: true,
  resolved: true,
  requirement: null,
  twoStep: false,
  membership: {
    tier: 'pro',
    texting: 'cleared',
    pinDelivery: null,
    isElectedOffice: false,
  },
  tcrCompliance: null,
}

const GATE_LINE =
  'Pro is needed to see voter names and addresses on this route.'

// mapbox-gl-draw hands back an open ring; save must close it before POSTing.
const OPEN_RING: PolygonRing = [
  [-87.66, 41.92],
  [-87.65, 41.92],
  [-87.65, 41.93],
]

// The one turf every test's campaign holds, unless the test says otherwise.
// Its polygon is `OPEN_RING`, the same shape `baseProps.ring` carries, so a
// create posts exactly the geometry these tests have always asserted on.
const DRAFT: TurfDraft = {
  clientId: 'draft-1',
  polygon: OPEN_RING,
  color: '#2563eb',
  name: 'Turf 1',
  assigneeId: null,
}

const turfStats = (stops: number, households: number) => ({
  stops,
  people: stops * 2,
  households,
  partyMix: [],
  ageMix: [],
})

const baseProps = {
  filters: {},
  onFiltersChange: vi.fn(),
  precincts: [],
  onPrecinctsChange: vi.fn(),
  votedStatus: [],
  onVotedStatusChange: vi.fn(),
  precinctOptions: {
    options: [],
    truncated: false,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  },
  onStepChange: vi.fn(),
  onClose: vi.fn(),
  source: 'outreach_page' as const,
  districtBounds: null as [[number, number], [number, number]] | null,
  districtHouseholds: 1500,
  districtHouseholdsPending: false,
  districtHouseholdsFailed: false,
  districtUnavailable: false,
  audienceEmpty: false,
  savedLists: [],
  allContactsHouseholds: 12000,
  ring: OPEN_RING,

  drawPointCount: 3,
  drawFullScreen: false,
  onDrawFullScreenChange: vi.fn(),
  mapChromeBottomPx: 16,
  onRestartDrawing: vi.fn(),
  color: '#2563eb',
  drawnStops: null,
  onStartKnocking: vi.fn(),
  isServeOrg: false,
  orgSlug: 'campaign-9',
  addressPreview: null,
  previewPending: false,
  previewFailed: false,
  previewStale: false,
  onShowAddresses: vi.fn(),
  onHideAddresses: vi.fn(),
  onRetryAddresses: vi.fn(),
  turfDrafts: [DRAFT],
  draftStats: new Map([
    [
      DRAFT.clientId,
      { stops: 14, people: 22, households: 9, partyMix: [], ageMix: [] },
    ],
  ]),
  activeDraftId: null as string | null,
  onSelectDraft: vi.fn(),
  onStartNewTurf: vi.fn(),
  onRemoveDraft: vi.fn(),
}

// What gp-api hands back for a created turf. Every count is a real number
// because the route exists by the time this response is written — the create
// transaction buys it — so there is no shape of turf with nothing to report.
const savedTurf = {
  id: 5,
  outreachId: 900,
  voterFileFilterId: 21,
  name: 'Tuesday evening',
  color: '#2563eb',
  geoPoly: {
    type: 'Polygon' as const,
    coordinates: [[...OPEN_RING, OPEN_RING[0] as [number, number]]],
  },
  stopCount: 9,
  doorCount: 9,
  peopleCount: 22,
  loggedCount: 0,
  knockedDoorCount: 0,
  routeSeconds: 1860,
  priorityId: null,
  purpose: null,
  completed: false,
  archivedAt: null,
  createdAt: new Date('2026-08-20T00:00:00Z'),
  updatedAt: new Date('2026-08-20T00:00:00Z'),
}

// Reaching the last step means having been on the one before it, because the
// campaign name the route step's title says is typed there. Two moves, exactly
// as a candidate makes them, and the rerender is the page's own `step` prop
// catching up with the advance the flow asked for.
// Walks from the name step to the draw step, which is where the flow now
// ends: the campaign is named before the polygon is drawn, and drawing is
// the last thing the candidate does. One Continue, not two — draw's own CTA
// is Create outreach and it is the caller's to press. `baseProps` already
// carries the one turf that gates it.
const advanceToDraw = (
  rerender: (ui: ReactElement) => void,
  props: Partial<ComponentProps<typeof CreateListFlow>> = {},
  campaignName = 'Tuesday evening',
) => {
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: campaignName },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  rerender(<CreateListFlow {...baseProps} {...props} step="draw" />)
}

// The flow opens on the goal cards, and both pre-draw stages live inside the
// orchestrator's single `filters` step — so a test about the audience walks
// through a goal card to reach it, exactly as a candidate does.
// Async because the picker face lands behind the recommendations skeleton:
// the who step holds both the saved lists and the recommendations query
// behind one landing skeleton, so the picker only exists once that settles.
const renderAtWho = async (
  props: Partial<ComponentProps<typeof CreateListFlow>> = {},
) => {
  const view = render(
    <CreateListFlow {...baseProps} step="filters" {...props} />,
  )
  fireEvent.click(screen.getByRole('button', { name: /Introduce myself/ }))
  await screen.findByRole('combobox', { name: 'All lists' })
  return view
}

// The control the who step opens on: one row naming the audience and its door
// count, labelled by the overline above it.
const audiencePicker = () => screen.getByRole('combobox', { name: 'All lists' })

// Choosing a list is open-then-pick. The rows only exist in the document while
// the panel is open, which is what leaves the step room for anything else.
const openPicker = () => fireEvent.click(audiencePicker())

const pickList = async (name: RegExp | string) => {
  openPicker()
  fireEvent.click(await screen.findByRole('option', { name }))
}

// The filter pills are the step's second face, behind the picker's "Create a
// new list" row: cutting an audience by hand is the alternative to picking one
// somebody already cut, not a way out of the flow.
const buildNewList = () => {
  openPicker()
  fireEvent.click(screen.getByRole('button', { name: /Create a new list/ }))
}

// Nothing here renders the drawing surface any more. What the flow puts on
// the uncovered map is the hint and the count pill, which `DrawFullScreen`
// owns and its own suite covers; Cancel, Save and the campaign's turfs moved
// into `TurfPanel`, which the PAGE mounts beside the map, so they are
// asserted in `TurfPanel.test.tsx` and in the page suite.

// The step heading is said twice on purpose — once sr-only as the sheet's
// accessible title, once in the body as the intro block — so a test that
// means the visible one has to say so.
const heading = (name: string) =>
  screen.getByRole('heading', { level: 3, name })

// The bar stepper no longer renders "Step X of Y" text at all — that
// prop was retired in favor of the ChannelBadge overline the header
// already carries. The stepper still exposes its position on the
// progressbar role's aria attributes, which is what these assertions
// actually mean: "the flow claims it is on step N of a Y-step run".
const expectStep = (currentStep: number, totalSteps: number) => {
  const stepper = screen.getByRole('progressbar', { name: 'Progress' })
  expect(stepper).toHaveAttribute('aria-valuenow', String(currentStep))
  expect(stepper).toHaveAttribute('aria-valuemax', String(totalSteps))
}

// The who step's picker always asks for recommendations. Every describe here
// is about the rest of the flow, so answer with none; the cards themselves are
// covered in CreateListFlow.recommendedLists.test.tsx.
beforeEach(() => {
  api.mock('GET /v1/campaigns/mine/recommended-lists', {
    status: 200,
    data: [],
  })
})

beforeEach(() => {
  gateRef.set(PRO_GATE)
})

describe('CreateListFlow', () => {
  beforeEach(() => {
    testQueryClient.clear()
    vi.clearAllMocks()
  })

  // The one write in the whole flow, and it happens at the very end. Every
  // step before Build route is client state: the filter POST that precedes it
  // is the reusable audience, and the turf POST is turf, route, stops and the
  // outreach envelope in one transaction on the far side.
  // Precinct values cannot live in the boolean pill draft, so a hand-cut
  // selection reaches the created list only if the create body spends the
  // separate prop. Without this the candidate picks precincts, the map and
  // the preview narrow by them, and the saved list targets the whole
  // district.
  it('creates the list with the hand-cut precinct selection', async () => {
    const bodies: unknown[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      bodies.push(body)
      return { status: 200, data: { id: 78 } }
    })
    api.mock('POST /v1/door-knocking/turfs', () => ({
      status: 200,
      data: { ...savedTurf, id: 6, voterFileFilterId: 78 },
    }))
    const props = {
      filters: { precincts: true },
      precincts: ['Laramie|14', 'Laramie|15'],
    }

    const { rerender } = render(
      <CreateListFlow {...baseProps} {...props} step="name" />,
    )
    advanceToDraw(rerender, props, 'Ward 1 evening')
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({
      name: 'Ward 1 evening',
      precincts: ['Laramie|14', 'Laramie|15'],
    })
  })

  // Voted in election is an array beside the boolean draft, like precincts,
  // so it reaches the created list only through the create body.
  it('creates the list with the Voted in election selection', async () => {
    const bodies: unknown[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      bodies.push(body)
      return { status: 200, data: { id: 79 } }
    })
    api.mock('POST /v1/door-knocking/turfs', () => ({
      status: 200,
      data: { ...savedTurf, id: 7, voterFileFilterId: 79 },
    }))
    const props = {
      filters: { partyDemocrat: true },
      votedStatus: ['unknown' as const],
    }

    const { rerender } = render(
      <CreateListFlow {...baseProps} {...props} step="name" />,
    )
    advanceToDraw(rerender, props, 'Not yet voted')
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({
      name: 'Not yet voted',
      votedStatus: ['unknown'],
    })
  })

  it('creates the voter list from the filter draft, then the campaign', async () => {
    const calls: Array<{ kind: string; body: unknown }> = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      calls.push({ kind: 'filter', body })
      return { status: 200, data: { id: 77 } }
    })
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      calls.push({ kind: 'turf', body })
      return {
        status: 200,
        data: { ...savedTurf, id: 5, voterFileFilterId: 77 },
      }
    })
    const props = {
      filters: { partyDemocrat: true },
    }

    const { rerender } = render(
      <CreateListFlow {...baseProps} {...props} step="name" />,
    )

    // Nothing has been written by the time the confirm step is done with —
    // Save is a move, not a save, which is what the single atomic commit at
    // the end of the flow costs this step's label in honesty.
    advanceToDraw(rerender, props, 'Lakeview blitz')
    expect(calls).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )
    expect(calls.map((call) => call.kind)).toEqual(['filter', 'turf'])
    expect(calls[0]?.body).toMatchObject({
      name: 'Lakeview blitz',
      partyDemocrat: true,
      partyRepublican: false,
    })
    expect(calls[1]?.body).toMatchObject({
      voterFileFilterId: 77,
      // The TURF's name, which is not the campaign's: one campaign holds
      // many turfs, and what the candidate typed on the name step titles
      // the campaign. gp-api writes `campaignName` onto the envelope, which
      // is what every history surface reads.
      name: 'Turf 1',
      campaignName: 'Lakeview blitz',
      geoPoly: {
        type: 'Polygon',
        coordinates: [
          [
            [-87.66, 41.92],
            [-87.65, 41.92],
            [-87.65, 41.93],
            [-87.66, 41.92],
          ],
        ],
      },
    })
    // One event per turf, because a campaign is cut into turfs and each is
    // its own list — and the figures are that turf's own. No travel mode on
    // it: nothing here chooses one any more, and a default reported as a
    // choice is worse than a silence.
    expect(trackEvent).toHaveBeenCalledWith(EVENTS.DoorKnocking.ListCreated, {
      product: 'win',
      stops: 14,
      people: 22,
      filterCount: 1,
    })
  })

  it('reuses the created filter when the route purchase is retried', async () => {
    let filterPosts = 0
    let turfPosts = 0
    api.mock('POST /v1/voters/voter-file/filter', () => {
      filterPosts += 1
      return { status: 200, data: { id: 88 } }
    })
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      turfPosts += 1
      if (turfPosts === 1) return { status: 500, data: {} }
      expect(body).toMatchObject({ voterFileFilterId: 88 })
      return {
        status: 200,
        data: { ...savedTurf, id: 6, voterFileFilterId: 88 },
      }
    })

    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {}, 'Retry turf')

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Building the route failed/,
      ),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )
    // One list total across both attempts — no orphan per retry.
    expect(filterPosts).toBe(1)
    expect(turfPosts).toBe(2)
  })

  // A people-db read that ran out of its 60-second ceiling. This is a 5xx, so
  // it used to be flattened into "Building the route failed — try again in a
  // moment" — and trying again in a moment is exactly what does not work: the
  // district is too big and the advice is to narrow it. Big districts are also
  // the ones with the most doors, so this lands on the candidates least able
  // to guess why.
  it('passes a voter-query timeout through instead of the generic failure', async () => {
    api.mock('POST /v1/voters/voter-file/filter', () => ({
      status: 200,
      data: { id: 91 },
    }))
    api.mock('POST /v1/door-knocking/turfs', () => ({
      status: 504,
      data: {
        message:
          'The voter query took too long to run. Narrow the audience and try again.',
        errorCode: 'VOTER_QUERY_TIMEOUT',
      },
    }))

    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {}, 'Slow turf')

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Narrow the audience and try again/,
      ),
    )
    expect(screen.getByRole('alert')).not.toHaveTextContent(
      /Building the route failed/,
    )
  })

  // The companion failure, and the one whose message exists precisely to deny
  // the reading the candidate would otherwise take.
  it('says an unreachable warehouse is not an empty district', async () => {
    api.mock('POST /v1/voters/voter-file/filter', () => ({
      status: 200,
      data: { id: 92 },
    }))
    api.mock('POST /v1/door-knocking/turfs', () => ({
      status: 502,
      data: {
        message:
          'Voter data is temporarily unavailable. This is a connection problem, not an empty district — try again shortly.',
        errorCode: 'VOTER_DATA_UNREACHABLE',
      },
    }))

    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {}, 'Unreachable turf')

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        /not an empty district/,
      ),
    )
  })

  // The other side of the rule, and the reason it keys on a code rather than
  // on the status: Geoapify also answers 502, and its messages are written for
  // a log. A candidate shown "Route optimization returned an unidentifiable
  // stop" learns nothing and cannot act.
  it('still hides a vendor 5xx behind the generic failure', async () => {
    api.mock('POST /v1/voters/voter-file/filter', () => ({
      status: 200,
      data: { id: 93 },
    }))
    api.mock('POST /v1/door-knocking/turfs', () => ({
      status: 502,
      data: { message: 'Route optimization returned an unidentifiable stop' },
    }))

    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {}, 'Vendor turf')

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Building the route failed/,
      ),
    )
    expect(screen.getByRole('alert')).not.toHaveTextContent(
      /unidentifiable stop/,
    )
  })

  // The rollback is a database rollback, not a loss of the candidate's work.
  // The flow is client state right up to the commit, so a failed purchase
  // leaves the polygon, the filters, the name, the colour, the mode and the
  // loop exactly where they were, and the retry above is one press away.
  it('keeps the step standing when the purchase fails', async () => {
    api.mock('POST /v1/voters/voter-file/filter', {
      status: 200,
      data: { id: 3 },
    })
    api.mock('POST /v1/door-knocking/turfs', {
      status: 400,
      data: { message: 'No matching voters inside this turf — widen the area' },
    })

    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {})
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    // A 4xx is something the candidate can act on and arrives with its own
    // instruction, so it is shown rather than swallowed by "try again in a
    // moment" — that advice belongs to a 5xx, where waiting really is the fix.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No matching voters inside this turf — widen the area',
    )
    expect(baseProps.onStepChange).not.toHaveBeenCalledWith('success')
    expect(
      screen.getByRole('button', { name: 'Create outreach' }),
    ).toBeEnabled()
    // And it reports no route build. Nothing here builds one — that event
    // belongs to the press at the door now (`StartKnockingDialog`).
    expect(trackEvent).not.toHaveBeenCalledWith(
      EVENTS.DoorKnocking.RouteBuildFailed,
      expect.anything(),
    )
  })

  // The one path that can put an over-cap turf on this step. The cap was
  // answered on the drawing surface and the candidate was told there — then
  // they stepped back to the who step and widened the audience, which
  // rewrites every committed turf's stop count. This is the press that pays
  // for the route, so it asks again rather than trusting what it was handed.
  it('refuses to create a campaign holding a turf over the stop cap', () => {
    const props = {
      draftStats: new Map([
        [
          DRAFT.clientId,
          {
            stops: 214,
            people: 430,
            households: 190,
            partyMix: [],
            ageMix: [],
          },
        ],
      ]),
    }

    const { rerender } = render(
      <CreateListFlow {...baseProps} {...props} step="name" />,
    )
    advanceToDraw(rerender, props)

    // Disabled rather than refusing, because the card beside it already
    // names which turf and why — a refusal would be a second explanation
    // of a problem that is on screen before the press is reached.
    expect(
      screen.getByRole('button', { name: 'Create outreach' }),
    ).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Over 150 stops. Draw this one smaller.',
    )
  })

  // An audience cut by hand used to be filed here, from a step that named it
  // and ended the flow. Door knocking has no ending that skips the boundary and
  // the route, so the who step writes nothing at all: the list is minted lazily
  // by the create transaction, under the campaign's own name. A flow abandoned
  // before Build route therefore leaves no half-made list in the CRM.
  it('writes nothing when a hand-cut audience continues to the talking-points step', async () => {
    let filterPosts = 0
    api.mock('POST /v1/voters/voter-file/filter', () => {
      filterPosts += 1
      return { status: 200, data: { id: 44 } }
    })
    const onStepChange = vi.fn()

    await renderAtWho({ filters: { partyDemocrat: true }, onStepChange })
    // Continue is disabled and unnumbered until an audience is picked;
    // pick All contacts to commit the hand-cut filter draft as the
    // audience the step is advancing on. The audience step now advances
    // to talking points, not directly to the draw step.
    await pickList(/All contacts/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))

    // Waited out rather than read straight back, so a POST that was fired and
    // is merely still in flight fails this rather than passing it.
    await waitFor(() => expect(onStepChange).toHaveBeenCalledWith('points'))
    expect(filterPosts).toBe(0)
  })

  // A Regenerate reply can land after the candidate has started editing the
  // talking points. `onTextChange` bumps `draftRequestRef` and resets the
  // pending draft mutation so that edit wins rather than being overwritten by
  // the stale reply.
  it('keeps a talking point typed while a reply is still in flight', async () => {
    const DRAFT = [
      '• Ask what they would fix around here first',
      '• Fix our roads with a real maintenance plan',
    ].join('\n')
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answered = { done: false }
    api.mock('POST /v1/outreach/door-knocking/draft', async ({ body }) => {
      if (body.previousDraft === undefined) {
        return { status: 200, data: { draft: DRAFT } }
      }
      await held
      answered.done = true
      return { status: 200, data: { draft: 'The AI reply.' } }
    })

    const { rerender } = await renderAtWho()
    await pickList(/All contacts/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(<CreateListFlow {...baseProps} step="points" />)

    const field = () =>
      screen.getByLabelText('Talking points') as HTMLElement & {
        editor: Editor
      }
    await waitFor(() =>
      expect(field().editor.getText({ blockSeparator: '\n' })).toBe(DRAFT),
    )

    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }))
    act(() => {
      const { editor } = field()
      // One short of the doc's end, which is inside the last paragraph: the
      // doc boundary itself would open a new one.
      editor.commands.insertContentAt(
        editor.state.doc.content.size - 1,
        ' Sarah Chen said the roads need work too.',
      )
    })

    release()
    await waitFor(() => expect(answered.done).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(field().editor.getText({ blockSeparator: '\n' })).toBe(
      `${DRAFT} Sarah Chen said the roads need work too.`,
    )
    expect(field().editor.getText({ blockSeparator: '\n' })).not.toContain(
      'The AI reply.',
    )
  })

  // A call the candidate edited past can still fail. Its error must not
  // come back over words they already fixed.
  it("keeps the candidate's words when a superseded call fails late", async () => {
    const DRAFT = [
      '• Ask what they would fix around here first',
      '• Fix our roads with a real maintenance plan',
    ].join('\n')
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answered = { done: false }
    api.mock('POST /v1/outreach/door-knocking/draft', async ({ body }) => {
      if (body.previousDraft === undefined) {
        return { status: 200, data: { draft: DRAFT } }
      }
      await held
      answered.done = true
      return {
        status: 502,
        data: { message: 'Door-knocking draft generation failed' },
      }
    })

    const { rerender } = await renderAtWho()
    await pickList(/All contacts/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(<CreateListFlow {...baseProps} step="points" />)

    const field = () =>
      screen.getByLabelText('Talking points') as HTMLElement & {
        editor: Editor
      }
    await waitFor(() =>
      expect(field().editor.getText({ blockSeparator: '\n' })).toBe(DRAFT),
    )

    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }))
    // Edit only once the call is actually pending, same as the candidate
    // editing mid-flight. The Regenerate button's own spinner is the signal.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Regenerate/ })).toBeDisabled(),
    )
    act(() => {
      const { editor } = field()
      editor.commands.insertContentAt(
        editor.state.doc.content.size - 1,
        ' Sarah Chen said the roads need work too.',
      )
    })

    release()
    await waitFor(() => expect(answered.done).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(
      screen.queryByText(/We couldn.t write your talking points/),
    ).not.toBeInTheDocument()
    expect(field().editor.getText({ blockSeparator: '\n' })).toBe(
      `${DRAFT} Sarah Chen said the roads need work too.`,
    )
  })

  // Typing is the candidate taking over from the failed draft, as in the
  // other flows, so the card goes.
  it('clears the draft error once the candidate types a talking point', async () => {
    api.mock('POST /v1/outreach/door-knocking/draft', {
      status: 502,
      data: { message: 'Door-knocking draft generation failed' },
    })

    const { rerender } = await renderAtWho()
    await pickList(/All contacts/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(<CreateListFlow {...baseProps} step="points" />)

    expect(
      await screen.findByText(/We couldn.t write your talking points/),
    ).toBeInTheDocument()

    act(() => {
      const { editor } = screen.getByLabelText(
        'Talking points',
      ) as HTMLElement & {
        editor: Editor
      }
      editor.commands.insertContent('Sarah Chen wants safer streets.')
    })

    await waitFor(() =>
      expect(
        screen.queryByText(/We couldn.t write your talking points/),
      ).not.toBeInTheDocument(),
    )
  })

  // Custom never drafts, so switching to it is the only other takeover that
  // can clear a stale error: the candidate never types a replacement, they
  // just say they'll write their own.
  it('clears the draft error when switching to a custom purpose', async () => {
    api.mock('POST /v1/outreach/door-knocking/draft', {
      status: 502,
      data: { message: 'Door-knocking draft generation failed' },
    })

    const { rerender } = await renderAtWho()
    await pickList(/All contacts/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(<CreateListFlow {...baseProps} step="points" />)

    expect(
      await screen.findByText(/We couldn.t write your talking points/),
    ).toBeInTheDocument()

    // Back to the purpose step: points -> who -> purpose. The first Back
    // leaves `filters`, which the page syncs back as a step prop; the second
    // is a stage change inside `filters` and needs no rerender.
    fireEvent.click(screen.getByLabelText('Back'))
    rerender(<CreateListFlow {...baseProps} step="filters" />)
    await screen.findByRole('combobox', { name: 'All lists' })
    fireEvent.click(screen.getByLabelText('Back'))
    await screen.findByRole('button', { name: 'Something else' })

    // Pick the write-my-own purpose and return to points. The who step's own
    // audience pick survives the purpose change, so Continue is already live.
    fireEvent.click(screen.getByRole('button', { name: 'Something else' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(<CreateListFlow {...baseProps} step="points" />)

    expect(
      screen.queryByText(/We couldn.t write your talking points/),
    ).not.toBeInTheDocument()
  })

  // Picking the same purpose again re-drafts nothing on arrival, so its
  // failed draft keeps the error card and its Try again.
  it('keeps the draft error when the same purpose is picked again', async () => {
    api.mock('POST /v1/outreach/door-knocking/draft', {
      status: 502,
      data: { message: 'Door-knocking draft generation failed' },
    })

    const { rerender } = await renderAtWho()
    await pickList(/All contacts/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(<CreateListFlow {...baseProps} step="points" />)

    expect(
      await screen.findByText(/We couldn.t write your talking points/),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Back'))
    rerender(<CreateListFlow {...baseProps} step="filters" />)
    await screen.findByRole('combobox', { name: 'All lists' })
    fireEvent.click(screen.getByLabelText('Back'))
    fireEvent.click(
      await screen.findByRole('button', { name: /Introduce myself/ }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(<CreateListFlow {...baseProps} step="points" />)

    expect(
      await screen.findByText(/We couldn.t write your talking points/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
  })

  // Try again has to repeat the call that failed rather than guessing from
  // the purpose. An Improve carries the candidate's own edited words as
  // `currentDraft`, so a Try again that fell back to a fresh draft would
  // throw those words away rather than retrying what they asked for.
  it('Try again repeats an Improve that failed', async () => {
    const DRAFT = [
      '• Ask what they would fix around here first',
      '• Fix our roads with a real maintenance plan',
    ].join('\n')
    const bodies: Array<{ currentDraft?: string; instructions?: string }> = []
    api.mock('POST /v1/outreach/door-knocking/draft', async ({ body }) => {
      bodies.push(body)
      // First call is the initial draft on arrival. Second is the Improve
      // the candidate presses, which fails. Third is Try again's retry.
      if (bodies.length === 1) return { status: 200, data: { draft: DRAFT } }
      if (bodies.length === 2) {
        return {
          status: 502,
          data: { message: 'Door-knocking draft generation failed' },
        }
      }
      return {
        status: 200,
        data: { draft: 'Edited by the retry.' },
      }
    })

    const { rerender } = await renderAtWho()
    await pickList(/All contacts/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(<CreateListFlow {...baseProps} step="points" />)

    const field = () =>
      screen.getByLabelText('Talking points') as HTMLElement & {
        editor: Editor
      }
    await waitFor(() =>
      expect(field().editor.getText({ blockSeparator: '\n' })).toBe(DRAFT),
    )

    const edited = 'Sarah Chen wants a real plan for the roads.'
    act(() => {
      field().editor.commands.setContent(edited)
    })

    fireEvent.click(screen.getByRole('button', { name: /Improve with AI/ }))
    await waitFor(() => expect(bodies).toHaveLength(2))
    // The first draft was fresh, with no prior words to carry.
    expect(bodies[0]).not.toHaveProperty('currentDraft')
    // The Improve carried the candidate's edited words.
    expect(bodies[1]?.currentDraft).toContain(edited)

    expect(
      await screen.findByText(/We couldn.t write your talking points/),
    ).toBeInTheDocument()

    // Instructions written after the failure ride the retry.
    fireEvent.change(screen.getByLabelText('Instructions for the AI'), {
      target: { value: 'mention the school levy' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    // The retry is the same Improve request, not a fresh draft: the
    // candidate's edited words ride along again rather than being dropped.
    await waitFor(() => expect(bodies).toHaveLength(3))
    expect(bodies[2]?.currentDraft).toBe(bodies[1]?.currentDraft)
    expect(bodies[2]?.instructions).toBe('mention the school levy')
    expect(bodies[2]?.currentDraft).toContain(edited)
  })

  // A field with a hard limit warns before it is reached rather than
  // silently refusing keystrokes, and says so plainly once it is reached.
  it('warns as the field nears its length limit and says when it reaches it', async () => {
    const DRAFT = [
      '• Ask what they would fix around here first',
      '• Fix our roads with a real maintenance plan',
    ].join('\n')
    api.mock('POST /v1/outreach/door-knocking/draft', {
      status: 200,
      data: { draft: DRAFT },
    })

    const { rerender } = await renderAtWho()
    await pickList(/All contacts/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(<CreateListFlow {...baseProps} step="points" />)

    const field = () =>
      screen.getByLabelText('Talking points') as HTMLElement & {
        editor: Editor
      }
    await waitFor(() =>
      expect(field().editor.getText({ blockSeparator: '\n' })).toBe(DRAFT),
    )

    const max = DOOR_KNOCKING_TALKING_POINTS_MAX_LENGTH

    // Below 90%: neither the warning nor the limit message shows.
    act(() => {
      field().editor.commands.setContent('a'.repeat(Math.floor(max * 0.5)))
    })
    expect(screen.queryByText(/characters left/)).toBeNull()
    expect(screen.queryByText(/character limit/)).toBeNull()

    // 90%+ of the limit: the warning shows, naming how many are left.
    const nearLimit = Math.ceil(max * 0.95)
    act(() => {
      field().editor.commands.setContent('a'.repeat(nearLimit))
    })
    expect(
      screen.getByText(`${(max - nearLimit).toLocaleString()} characters left`),
    ).toBeInTheDocument()

    // Exactly the limit: the warning is replaced by the reached message.
    act(() => {
      field().editor.commands.setContent('a'.repeat(max))
    })
    expect(
      screen.getByText(
        `You've reached the ${max.toLocaleString()}-character limit.`,
      ),
    ).toBeInTheDocument()
  })

  // The regression this line shipped with: two counts side by side, one
  // district-wide and one in-polygon, with nothing saying which was which. The
  // step still reports both — a candidate cutting turf needs to know how much
  // of the audience the boundary has taken — so each carries its own noun.
  it('drops the household pair the step opened with', () => {
    // It used to read "N matching households · M selected households", and
    // both halves were about ONE boundary — which is the thing this step
    // stopped being about. A single "selected" figure on a step that cuts
    // several turfs describes whichever turf is under the cursor while
    // reading as the campaign's total. The per-turf figures are on the cards.
    render(
      <CreateListFlow {...baseProps} step="draw" districtHouseholds={12000} />,
    )

    expect(screen.queryByText(/matching households/)).toBeNull()
    expect(screen.queryByText(/selected households/)).toBeNull()
  })

  it('stacks one card per turf under the preview, with that turf’s own counts', () => {
    render(
      <CreateListFlow
        {...baseProps}
        step="draw"
        turfDrafts={[
          DRAFT,
          { ...DRAFT, clientId: 'draft-2', name: 'Turf 2', color: '#16a34a' },
        ]}
        draftStats={
          new Map([
            [DRAFT.clientId, turfStats(14, 9)],
            ['draft-2', turfStats(40, 31)],
          ])
        }
      />,
    )

    // Text, not a row button: the step's cards never open, so nothing
    // selects them and the name is not a control.
    expect(screen.getByText('Turf 1')).toBeInTheDocument()
    expect(screen.getByText('Turf 2')).toBeInTheDocument()
    // Stops, the router's own unit and the one the 150 cap is stated in.
    // `turfStats(stops, households)` puts stops first.
    expect(screen.getByText(/^14 stops/)).toBeInTheDocument()
    expect(screen.getByText(/^40 stops/)).toBeInTheDocument()
  })

  // The CTA opens the drawing surface, and it says which of the two jobs it
  // is about to do — start the campaign's first turf, or add another.
  it('names the draw CTA for whether the campaign already holds a turf', () => {
    const { rerender } = render(
      <CreateListFlow {...baseProps} step="draw" turfDrafts={[]} />,
    )
    expect(
      screen.getByRole('button', { name: 'Draw turfs' }),
    ).toBeInTheDocument()

    rerender(<CreateListFlow {...baseProps} step="draw" />)
    expect(
      screen.getByRole('button', { name: 'Draw another turf' }),
    ).toBeInTheDocument()
  })

  // The design draws nothing under its preview, so neither do we: the knocking
  // estimate this step used to print is a metric in the details drawer, where
  // it can be stated against a real route rather than against a guess.
  it('keeps the draw step to the counts the design states', () => {
    render(<CreateListFlow {...baseProps} step="draw" />)

    expect(screen.queryByText(/of knocking/)).toBeNull()
    expect(screen.queryByText(/50 Democratic/)).toBeNull()
  })

  // Removed: `longWalk` soft warning and SOFT_STOP_LIMIT are gone; only the
  // 150 hard cap remains, enforced by the drawing surface's pill.

  // The who step's Continue carries the audience it is about to continue with.
  // It is the one number on the step that moves as a pill is toggled — the
  // picker's own door count is the unfiltered universe and stands still — so
  // reading the CTA as the picker's count would be reading the district as the
  // list.
  it('counts the filtered audience in the who step’s Continue, not the whole universe', async () => {
    await renderAtWho({
      districtHouseholds: 1500,
      allContactsHouseholds: 12000,
    })

    // Pick All contacts so the trigger commits to a selection — the
    // picker now shows a placeholder until the candidate has actively
    // picked, so a bare initial render reads as "Choose a voter list"
    // rather than the picked audience.
    await pickList(/All contacts/)

    expect(
      screen.getByRole('button', { name: 'Continue (1,500)' }),
    ).toBeEnabled()
    expect(audiencePicker()).toHaveTextContent('All contacts')
    expect(audiencePicker()).toHaveTextContent('12,000 doors')
  })

  it('shows an error and stops loading when a picked list has no count', async () => {
    await renderAtWho({
      savedLists: [
        { id: 4, name: 'Uncounted list', households: null, filters: {} },
      ],
    })
    await pickList(/Uncounted list/)

    const button = screen.getByRole('button', { name: 'Continue' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('data-loading', 'false')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'We couldn’t get this list’s size. Pick another list or try again.',
    )
  })

  it('refuses to continue from an audience holding nobody', async () => {
    await renderAtWho({ districtHouseholds: 0 })

    // Pick All contacts so the count-in-CTA is honestly zero rather than
    // the pre-pick placeholder state. Continue stays disabled — the
    // audience holds nobody — and reads the honest `(0)`.
    await pickList(/All contacts/)
    expect(screen.getByRole('button', { name: 'Continue (0)' })).toBeDisabled()
  })

  // The same disabled button, and a completely different fact. A count that has
  // not arrived is 0 here too, and printing it makes "we are still counting"
  // indistinguishable from "this district is empty" — for a wait whose p95 is
  // 34 seconds. Phone banking's identical CTA on this same shell already drops
  // to the bare word while it counts. The button's own `loading` spinner is
  // the only pack-pending signal on this step; the "Loading your voter map…"
  // sentence used to sit below it but leaked implementation ("voter map") into
  // a step whose question is "who do you want to reach".
  it('drops the count from the who step’s Continue while it is still pending', async () => {
    await renderAtWho({
      districtHouseholds: 0,
      districtHouseholdsPending: true,
    })

    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /Continue \(/ })).toBeNull()
    expect(screen.queryByText(/Loading your voter map/)).toBeNull()
  })

  // And a count that is never arriving. The pack does not retry, so the step is
  // otherwise a permanently disabled button with nothing on screen saying why —
  // the map region that carries this sentence is underneath this sheet.
  it('says why the who step is stuck when the pack failed', async () => {
    await renderAtWho({ districtHouseholds: 0, districtHouseholdsFailed: true })

    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /Continue \(/ })).toBeNull()
    expect(
      screen.getByText('The voter map could not load. Refresh to try again.'),
    ).toBeInTheDocument()
  })

  // The third way the count can be absent, and the one the other two get
  // wrong: no pack was ever requested, so it is neither arriving nor failed.
  // Told it was pending, this step promises a download that will never happen;
  // told it failed, it asks for a refresh that cannot help.
  it('says the office has no voter data rather than promising a download', async () => {
    await renderAtWho({ districtHouseholds: 0, districtUnavailable: true })

    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    expect(
      screen.getByText(/Voter data is not available for this office yet/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Loading your voter map/)).toBeNull()
    expect(screen.queryByText(/could not load/)).toBeNull()
  })

  // CHANGED DELIBERATELY: the flow no longer opens on the filters. `filters`
  // is the orchestrator's name for the whole pre-draw phase, and reaching the
  // draw step from an unfiltered draft is now two moves — pick a goal, then
  // continue past the audience.
  it('advances from the goal cards through the audience to the talking-points step', async () => {
    const onStepChange = vi.fn()
    await renderAtWho({ onStepChange })

    // Choosing a goal is a stage inside `filters`, so the orchestrator hears
    // nothing about it — it only needs to know when a shape is being cut.
    expect(onStepChange).not.toHaveBeenCalled()

    // The picker now requires an explicit pick before Continue enables and
    // the count returns in the label. The audience step now advances to
    // talking points, which sits before the draw step.
    await pickList(/All contacts/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    expect(onStepChange).toHaveBeenCalledWith('points')
  })

  // Labels are sourced from the config, not hardcoded: 'Contacts Made' was
  // renamed to 'Prior Contacts Made' days after this test landed, which would
  // have made a literal assertion pass while the group still rendered.
  const fieldLabel = (key: string) =>
    filterSections
      .flatMap((section) => section.fields)
      .find((field) => field.key === key)?.label

  it('offers the contacts-made group to a campaign', async () => {
    const contactsMadeLabel = fieldLabel('contacts_made')
    const partyLabel = fieldLabel('political_party')
    expect(contactsMadeLabel).toBeTruthy()
    expect(partyLabel).toBeTruthy()

    await renderAtWho()
    buildNewList()

    expect(screen.getByLabelText(contactsMadeLabel as string)).toBeTruthy()
    expect(screen.getByLabelText(partyLabel as string)).toBeTruthy()
  })

  // Every group visible by scrolling, which is the decision that keeps door
  // knocking off the SMS picker: no popover, no filter-builder sub-step, and
  // no "Add condition" button in front of pills that are already on screen.
  // The one press in front of them chooses between two audiences rather than
  // revealing a group — it is how a candidate says "none of my lists".
  it('shows every filter group at once, with nothing to press to reveal them', async () => {
    await renderAtWho()
    buildNewList()

    for (const field of filterSections.flatMap((section) => section.fields)) {
      expect(screen.getByLabelText(field.label)).toBeTruthy()
    }
    expect(screen.queryByRole('button', { name: /Add condition/i })).toBeNull()
  })

  // The filters are a face of the who step, not a screen of its own: leaving
  // them puts the picker back with the flow still on step two, so a candidate
  // who opened them by mistake is one press from the lists rather than one
  // press from the start of the flow.
  it('returns from the filter pills to the list picker without leaving the step', async () => {
    await renderAtWho()
    buildNewList()
    expect(
      screen.getByLabelText(fieldLabel('political_party') as string),
    ).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Back to lists' }))

    expect(audiencePicker()).toBeInTheDocument()
    expectStep(2, 5)
  })

  // The canvas puts Top issue first in the shared filter pool. We hold no
  // per-voter issue attribute anywhere — no Voter column, no key in
  // voterFilterBaseSchema, and filterDimensions.catalog.ts names it a blocked
  // dimension — so the group is omitted rather than faked. Asserted here
  // because the day someone adds it to the shared config is the day it appears
  // in this flow by accident.
  it('offers no top-issue filter', async () => {
    await renderAtWho()
    buildNewList()

    expect(screen.queryByLabelText(/top issue/i)).toBeNull()
  })

  // Removed: draw step body no longer renders the unpreviewable-filter
  // disclosure (design change — DrawStep is body-only inside
  // OutreachFlowShell). The who step still shows the disclosure for a picked
  // list, covered by the "discloses a picked list's unshadeable clauses" test.

  // Removed: the Undo button lives inside VoterMapCanvas's zoom/locate
  // cluster now (design change — one flex parent for all four map
  // controls). Its click behavior belongs to that component's tests,
  // which is where the mocked-canvas seam here would swallow it anyway.

  // Removed: the discard-shape dialog on the drawing surface is gone (design
  // change — Back on DrawFullScreen now closes the surface unconditionally,
  // keeping the shape).

  // The draw step is the one step rendered outside `OutreachFlowShell`, so its
  // X is the one X not already wired to the shell's confirm — and it is the
  // step standing over a drawn boundary. Left bare it closed the flow and
  // dropped the shape without asking, on the screen with the most to lose.
  it('asks the shell’s own question before the draw step’s X closes the flow', () => {
    const onClose = vi.fn()
    render(
      <CreateListFlow
        {...baseProps}
        step="draw"
        ring={null}
        drawPointCount={0}
        turfDrafts={[]}
        onClose={onClose}
      />,
    )

    // Nothing drawn and nothing chosen: the X is not a question. `baseProps`
    // carries a draft, and a committed turf is drawn work — so pristine has
    // to say so.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // A turf that has been committed is no longer the live ring, and the flow's
  // close clears the drafts — so a dirty check that only watched `ring` and
  // `drawPointCount` would drop every boundary already cut without asking.
  it('asks before closing on a committed turf with nothing under the cursor', () => {
    const onClose = vi.fn()
    render(
      <CreateListFlow
        {...baseProps}
        step="draw"
        ring={null}
        drawPointCount={0}
        onClose={onClose}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('confirms before the draw step’s X drops a drawn boundary', () => {
    const onClose = vi.fn()
    render(<CreateListFlow {...baseProps} step="draw" onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).not.toHaveBeenCalled()
    // The shell's words, not the drawing surface's — this abandons the whole
    // flow, audience and all, rather than just the shape.
    expect(screen.getByText('Discard changes?')).toBeInTheDocument()
    expect(
      screen.getByText('Your draft and selections will be lost.'),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // Removed: Undo (and the count pill) moved out of DrawFullScreen into
  // VoterMapCanvas's control cluster, so the click-through wrapper is
  // no longer this component's — see VoterMapCanvas for the map cluster's
  // own pointer-events semantics.

  // Removed: DoorsPanel / address preview left the draw step (design change —
  // draw step body is now the counts row plus the Geoapify preview card
  // only). The preview props still exist on CreateListFlowProps for now but
  // nothing on the draw step consumes them.

  // One full-width Continue, because there is one thing this step can do: name
  // the campaign and go on to the route. The pair it replaced — "Save and draw
  // another" beside "Save and exit" — both wrote a turf here, which is the
  // write that moved to the end of the flow. The label was renamed from Save
  // to Continue because nothing writes at this step.
  it('gives the name step a single Continue that advances rather than writes', async () => {
    let posts = 0
    api.mock('POST /v1/voters/voter-file/filter', () => {
      posts += 1
      return { status: 200, data: { id: 3 } }
    })
    const onStepChange = vi.fn()

    render(
      <CreateListFlow {...baseProps} step="name" onStepChange={onStepChange} />,
    )

    expect(screen.queryByRole('button', { name: /^Save and/ })).toBeNull()
    const cta = screen.getByRole('button', { name: 'Continue' })
    expect(cta).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Tuesday evening' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    // The draw step: the campaign is now named, so the flow moves on to
    // cutting the turfs that live in it.
    expect(onStepChange).toHaveBeenCalledWith('draw')
    expect(posts).toBe(0)
  })

  // The press that writes the campaign says so while it is writing and
  // cannot be pressed twice. It names what it creates rather than what it
  // spends — nothing is bought here any more.
  it('says Creating outreach while the write is in flight', async () => {
    let release: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    api.mock('POST /v1/voters/voter-file/filter', {
      status: 200,
      data: { id: 3 },
    })
    api.mock('POST /v1/door-knocking/turfs', async () => {
      await held
      return { status: 200 as const, data: savedTurf }
    })

    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {})
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    const creating = await screen.findByRole('button', {
      name: 'Creating outreach',
    })
    expect(creating).toBeDisabled()

    release!()
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )
  })

  // The colour a list is drawn in is auto-assigned rather than asked for: the
  // confirm step is one name field, and the colour stays editable in
  // `EditTurfDialog`, which is where a candidate looking at the map is when
  // they discover two rings they want to tell apart.
  it('saves the colour it is handed rather than asking for one', async () => {
    let turfBody: unknown = null
    api.mock('POST /v1/voters/voter-file/filter', {
      status: 200,
      data: { id: 3 },
    })
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      turfBody = body
      return { status: 200, data: savedTurf }
    })
    const props = {
      turfDrafts: [{ ...DRAFT, color: '#16a34a' }],
    }

    const { rerender } = render(
      <CreateListFlow {...baseProps} {...props} step="name" />,
    )

    // The name step asks about the CAMPAIGN, so no colour is offered on it:
    // a colour belongs to one turf, and the picker that sets it is on the
    // drawing surface where the ring wearing it is visible.
    expect(screen.queryByRole('button', { name: 'Green' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Blue' })).toBeNull()

    advanceToDraw(rerender, props)
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )
    // The turf is filed under its own colour, which is the one the map was
    // tinted with while it was being cut.
    expect(turfBody).toMatchObject({ color: '#16a34a' })
  })

  // The three Win-only groups, and each one is a real 400 rather than a
  // preference: gp-api rejects a contacts-made selection
  // (`assertNoContactsMadeFilterForElectedOffice`) and a party filter
  // (`assertNoPartyFilterForElectedOffice`) from an `eo-` org outright, so
  // offering either only ever surfaces as a failed knock — an address preview
  // that never answers, then a create that cannot buy its route, with nothing
  // on screen naming the pill responsible.
  //
  // Voter likelihood joins them for the product reason rather than a licensing
  // one: it is turnout propensity for a contested election, which is not a
  // question an office holder has.
  it('hides the Win-only groups from an elected official', async () => {
    const genderLabel = fieldLabel('gender')

    await renderAtWho({ isServeOrg: true })
    buildNewList()

    for (const key of ['contacts_made', 'political_party', 'voter_likely']) {
      expect(screen.queryByLabelText(fieldLabel(key) as string)).toBeNull()
    }
    // A neighbour that stays, so the absences above are the Win-only rule
    // rather than a face of the step that never opened.
    expect(screen.getByLabelText(genderLabel as string)).toBeTruthy()
  })
})

// The step machinery the canvas asks for: one path of six steps to a bought
// route. Everything here is about the stepper being FIXED — door knocking has
// no ending that skips the boundary and the route, so no choice of audience
// may renumber the flow underneath the candidate making it.
describe('CreateListFlow steps', () => {
  beforeEach(() => {
    testQueryClient.clear()
    vi.clearAllMocks()
  })

  const savedLists = [
    { id: 4, name: 'Precinct 2 homeowners', households: 820, filters: {} },
    { id: 9, name: 'Super voters', households: 1_240, filters: {} },
  ]

  it('opens on door knocking’s own goal cards, and picking one advances', () => {
    render(<CreateListFlow {...baseProps} step="filters" />)

    // Door knocking's own wording for the shared outreach purpose vocabulary
    // (docs/features/recommended-lists.md), not social's or phone banking's:
    // these goals are about a conversation on a doorstep and have no
    // equivalent on a channel that sends a message.
    expect(screen.getByText('Encourage early voting')).toBeInTheDocument()
    expect(screen.getByText('Turn out my supporters')).toBeInTheDocument()
    expectStep(1, 5)

    fireEvent.click(
      screen.getByRole('button', { name: /Encourage early voting/ }),
    )
    expect(heading('Who do you want to reach?')).toBeInTheDocument()
    expectStep(2, 5)
  })

  // The reported defect, walked end to end at the step it was reported from:
  // totalSteps was derived from the audience, so touching a single filter pill
  // renumbered the flow underneath the candidate — "Step 2 of 6" became
  // "Step 2 of 3", promising an ending that saved a list and stopped. Both
  // audiences are walked because the old branch keyed off exactly the
  // difference between them.
  it('stays five steps long whether the audience is picked or cut by hand', async () => {
    const onStepChange = vi.fn()
    const props = { ...baseProps, savedLists, onStepChange }

    const { rerender } = await renderAtWho(props)
    expectStep(2, 5)

    await pickList(/Super voters/)
    expectStep(2, 5)

    // The other audience: pills cut against the whole contact universe, with
    // no saved list behind them to shorten anything.
    buildNewList()
    rerender(
      <CreateListFlow
        {...props}
        step="filters"
        filters={{ partyDemocrat: true }}
      />,
    )
    expectStep(2, 5)

    // And it really does continue through the flow rather than ending on
    // its own — the stepper's promise and the flow's behaviour are the same
    // claim. From the audience step the flow now advances to talking
    // points, which is step 3 of 6.
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    expect(onStepChange).toHaveBeenLastCalledWith('points')

    rerender(
      <CreateListFlow
        {...props}
        step="points"
        filters={{ partyDemocrat: true }}
      />,
    )
    expectStep(3, 5)
  })

  // One name per pass through the flow, and it is the campaign's. A hand-cut
  // audience used to be named on a step of its own between the who step and
  // the map; it is now filed by the create transaction under the campaign
  // name, so nothing before the confirm step asks for one.
  it('asks for the campaign’s name and no other, however the audience was cut', async () => {
    const { rerender } = await renderAtWho({ filters: { partyDemocrat: true } })

    expect(screen.queryByLabelText('List name')).toBeNull()

    rerender(
      <CreateListFlow
        {...baseProps}
        step="name"
        filters={{ partyDemocrat: true }}
      />,
    )
    expect(screen.getByLabelText('Name')).toBeInTheDocument()
    expect(screen.queryByLabelText('List name')).toBeNull()
  })

  // Drawing is the last counted step now: the route step it used to precede
  // is gone, and the success screen sits outside the count with no stepper
  // at all.
  it('numbers the points, name and draw steps as the last three of five', () => {
    const { rerender } = render(
      <CreateListFlow {...baseProps} step="points" filters={{}} />,
    )
    expectStep(3, 5)

    rerender(<CreateListFlow {...baseProps} step="name" filters={{}} />)
    expectStep(4, 5)

    rerender(<CreateListFlow {...baseProps} step="draw" filters={{}} />)
    expectStep(5, 5)
  })

  // The #1385 lesson: a card label doubling as a default title renamed live
  // records. The suggestion is its own record, so it reads as a list name
  // rather than as the goal it came from.
  it('seeds the campaign name from the purpose when no list was named', () => {
    const { rerender } = render(
      <CreateListFlow {...baseProps} step="filters" />,
    )
    fireEvent.click(
      screen.getByRole('button', { name: /Turn out my supporters/ }),
    )
    rerender(<CreateListFlow {...baseProps} step="name" />)

    expect(screen.getByLabelText('Name')).toHaveValue('Turnout walk')
  })

  // Every row is a name over its own door count, in the unit the walk is
  // measured in, so how big each audience is can be read without picking it.
  // The whole contact universe leads, because it is what the flow starts on.
  it('counts every list in the picker, in doors, under its name', async () => {
    const onFiltersChange = vi.fn()
    await renderAtWho({
      savedLists,
      allContactsHouseholds: 12_000,
      onFiltersChange,
    })

    openPicker()
    const rows = await screen.findAllByRole('option')
    // The whole contact universe leads, because it is the audience the flow
    // opens on and the one every saved list is a narrowing of.
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('All contacts')
    expect(
      screen.getByRole('option', { name: /All contacts/ }),
    ).toHaveTextContent('12,000 doors')
    expect(
      screen.getByRole('option', { name: /Precinct 2 homeowners/ }),
    ).toHaveTextContent('820 doors')
    expect(
      screen.getByRole('option', { name: /Super voters/ }),
    ).toHaveTextContent('1,240 doors')

    fireEvent.click(screen.getByRole('option', { name: /Super voters/ }))

    // Picking a row closes the panel onto it, and lifts that list's own
    // filters into the draft.
    expect(audiencePicker()).toHaveTextContent('Super voters')
    expect(audiencePicker()).toHaveTextContent('1,240 doors')
    expect(onFiltersChange).toHaveBeenCalledWith({})
  })

  // The counts come from the pack, which decodes on its own schedule, so a row
  // waiting for one is the ordinary first frame rather than a broken list. It
  // is still pickable — the count is what the audience is, not whether it is.
  it('renders a list with no count yet rather than hiding it', async () => {
    await renderAtWho({
      savedLists: [
        { id: 4, name: 'Precinct 2', households: null, filters: {} },
      ],
      allContactsHouseholds: null,
    })

    openPicker()
    expect(
      await screen.findByRole('option', { name: 'Precinct 2' }),
    ).toBeTruthy()
    expect(screen.getByRole('option', { name: 'All contacts' })).toBeTruthy()
  })

  // Derek's dead end, as reported: a list cut by support status shades as the
  // whole district, so every count on the way to the boundary looked healthy
  // and the create refused at the end — with a message about widening the
  // AREA, which was the one thing that could not have helped. The audience is
  // empty for every polygon, and the server can say so before any drawing.
  //
  // The count stays on the button on purpose. It is the district figure and it
  // is still true about the district; contradicting it is the sentence's job,
  // and blanking it would leave the step with nothing to explain.
  it('refuses to leave the who step for an audience proven empty', async () => {
    const { rerender } = await renderAtWho({ savedLists })
    // The count only joins the button once an audience is actually picked, so
    // the pick is what makes this the reported situation rather than a fresh
    // step that happens to be disabled.
    await pickList(/Precinct 2 homeowners/)
    rerender(
      <CreateListFlow
        {...baseProps}
        step="filters"
        savedLists={savedLists}
        districtHouseholds={12_000}
        filters={{ supportStatus: true }}
        audienceEmpty
      />,
    )

    expect(
      screen.getByRole('button', { name: 'Continue (820)' }),
    ).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'No contacts match this list’s support status filters',
    )
  })

  // The same sentence from the pill-builder face, which has no list to cite.
  it('does not cite a list for a hand-built draft that resolves to nobody', async () => {
    await renderAtWho({
      districtHouseholds: 12_000,
      filters: { contactsMade0: true },
      audienceEmpty: true,
    })

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(
      'No contacts match your contacts made filters. Adjust them to continue.',
    )
    expect(alert).not.toHaveTextContent('list')
  })

  // The check is advisory and fails open, both while pending and on error —
  // `audienceEmpty` is false in both. A candidate must not be held out of
  // their own flow by a check that did not answer: the create's own refusal is
  // still behind this, so a missed empty audience is the status quo while a
  // false block is a list that cannot be cut at all.
  it('lets a candidate continue while the audience check has not answered', async () => {
    const { rerender } = await renderAtWho({ savedLists })
    await pickList(/Precinct 2 homeowners/)
    rerender(
      <CreateListFlow
        {...baseProps}
        step="filters"
        savedLists={savedLists}
        districtHouseholds={12_000}
        filters={{ supportStatus: true }}
        audienceEmpty={false}
      />,
    )

    expect(screen.getByRole('button', { name: 'Continue (820)' })).toBeEnabled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // Picking a list is two writes that have to happen together, and the second
  // one is what the preview reads. A list whose only narrowing is a clause the
  // draft cannot hold must still arrive marked, or the who step has nothing to
  // disclose and the map shades the district.
  it('lifts a picked list’s whole draft, marks and all', async () => {
    const onFiltersChange = vi.fn()
    await renderAtWho({
      savedLists: [
        {
          id: 4,
          name: 'Persuasion walk list',
          households: 12_000,
          filters: { supportStatus: true },
        },
      ],
      onFiltersChange,
    })

    await pickList(/Persuasion walk list/)

    expect(onFiltersChange).toHaveBeenCalledWith({ supportStatus: true })
  })

  // Editing a pill leaves the named list behind, so its own clauses go with
  // it: nothing can carry them onto the new list the flow is now offering to
  // save, and a disclosure about a filter that list will not apply is a lie in
  // the other direction.
  it('drops the marks when a pill edit leaves the named list behind', async () => {
    const onFiltersChange = vi.fn()
    await renderAtWho({
      savedLists,
      filters: { supportStatus: true, partyDemocrat: true },
      onFiltersChange,
    })
    buildNewList()

    fireEvent.click(screen.getByRole('button', { name: 'Republican' }))

    // The draft the pill wrote, not any of the writes that reached the filters
    // in the first place — an earlier call carrying no marks would satisfy a
    // looser assertion while the pill went on preserving them.
    const edited = onFiltersChange.mock.calls.at(-1)?.[0]
    expect(edited).not.toHaveProperty('supportStatus')
    expect(edited).toMatchObject({
      partyDemocrat: true,
      partyRepublican: true,
    })
  })

  // What OutreachFlowShell buys this flow: closing one someone has put work
  // into asks first, and a pristine one still closes on the first press.
  it('confirms a discard only once there is something to discard', () => {
    const onClose = vi.fn()
    // Pristine means no shape and no committed turf either — a boundary is
    // work however it got there, and `closeFlow` clears the drafts.
    const { rerender } = render(
      <CreateListFlow
        {...baseProps}
        step="filters"
        ring={null}
        drawPointCount={0}
        turfDrafts={[]}
        onClose={onClose}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    rerender(
      <CreateListFlow
        {...baseProps}
        step="filters"
        ring={null}
        drawPointCount={0}
        turfDrafts={[]}
        filters={{ partyDemocrat: true }}
        onClose={onClose}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Discard changes?')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  // A list picked on the who step already IS a `voter-file/filter`, and its id
  // is the one a turf attaches by. Filing a copy per shape would leave the CRM
  // holding a near-identical list for every turf cut from the same audience,
  // and the details sheet resolving turfs to lists nobody made.
  it('attaches the turf to the list that was picked, without copying it', async () => {
    let filterPosts = 0
    let turfBody: unknown = null
    api.mock('POST /v1/voters/voter-file/filter', () => {
      filterPosts += 1
      return { status: 200, data: { id: 999 } }
    })
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      turfBody = body
      return { status: 200, data: savedTurf }
    })
    // Nothing is deleted either: the cleanup ref means "a list this flow
    // minted", and the candidate's own list is not that.
    const deletes = vi.fn()
    api.mock('DELETE /v1/voters/voter-file/filter/:id', () => {
      deletes()
      return { status: 200, data: {} }
    })
    const props = { ...baseProps, savedLists }

    const { rerender } = await renderAtWho(props)
    await pickList(/Super voters/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,240)' }))

    rerender(<CreateListFlow {...props} step="name" />)
    advanceToDraw(rerender, props)
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )
    expect(filterPosts).toBe(0)
    expect(turfBody).toMatchObject({
      voterFileFilterId: 9,
      name: 'Turf 1',
      campaignName: 'Tuesday evening',
    })
    expect(deletes).not.toHaveBeenCalled()
  })

  // The suggestion follows the goal while the box is untouched, and stops the
  // moment it is typed in. #1385: a card label doubling as a default title is
  // how a copy correction renamed live campaigns.
  it('re-seeds the campaign name from a new goal, and never over a typed one', () => {
    const { rerender } = render(
      <CreateListFlow {...baseProps} step="filters" />,
    )
    fireEvent.click(
      screen.getByRole('button', { name: /Turn out my supporters/ }),
    )
    rerender(<CreateListFlow {...baseProps} step="name" />)
    expect(screen.getByLabelText('Name')).toHaveValue('Turnout walk')

    // Back to the goal cards, pick another, forward again.
    rerender(<CreateListFlow {...baseProps} step="filters" />)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(
      screen.getByRole('button', { name: /Encourage early voting/ }),
    )
    rerender(<CreateListFlow {...baseProps} step="name" />)
    expect(screen.getByLabelText('Name')).not.toHaveValue('Turnout walk')

    // One keystroke and the box is theirs: a third goal upstream leaves it.
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Tuesday evening' },
    })
    rerender(<CreateListFlow {...baseProps} step="filters" />)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(
      screen.getByRole('button', { name: /Turn out my supporters/ }),
    )
    rerender(<CreateListFlow {...baseProps} step="name" />)
    expect(screen.getByLabelText('Name')).toHaveValue('Tuesday evening')
  })

  // Back from the draw step returns to the name step, since the campaign is
  // named BEFORE the polygon is drawn — the campaign is the container the
  // turfs are cut into.
  it('returns from the draw step to the name step', async () => {
    const onStepChange = vi.fn()
    const savedLists = [
      { id: 4, name: 'Precinct 2 homeowners', households: 820, filters: {} },
    ]
    const props = { ...baseProps, savedLists, onStepChange }

    const { rerender } = await renderAtWho(props)
    // Pick a saved list to commit an audience and enable Continue.
    await pickList(/Precinct 2 homeowners/)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (820)' }))
    expect(onStepChange).toHaveBeenCalledWith('points')

    rerender(<CreateListFlow {...props} step="points" />)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onStepChange).toHaveBeenLastCalledWith('name')

    rerender(<CreateListFlow {...props} step="name" />)
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Precinct 2 walk' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onStepChange).toHaveBeenLastCalledWith('draw')

    rerender(<CreateListFlow {...props} step="draw" />)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(onStepChange).toHaveBeenLastCalledWith('name')
  })

  // Back from the route step walks straight up the post-name chain: route
  // → draw → name. The campaign name is still editable on the way through.
  // Drawing is the last step, so Back off it is the end of the walkback
  // rather than a rung in the middle of one.
  it('returns from the draw step to the name step, with the name still on it', () => {
    const onStepChange = vi.fn()
    const props = { onStepChange }

    const { rerender } = render(
      <CreateListFlow {...baseProps} {...props} step="name" />,
    )
    advanceToDraw(rerender, props, 'Lakeview blitz')

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(onStepChange).toHaveBeenLastCalledWith('name')

    // The name survives the round trip, which is the point of the flow staying
    // mounted for its whole length.
    rerender(<CreateListFlow {...baseProps} {...props} step="name" />)
    expect(screen.getByLabelText('Name')).toHaveValue('Lakeview blitz')
  })
})

// The other end of the outreach hub's door-knocking tile: a candidate who
// pressed "Door knocking" with a list selected arrives on `?listId=` and must
// not be asked for that list a second time. The param is never trusted — the
// picker's own rows are, because they are the only thing that knows which
// lists this org still has.
describe('CreateListFlow preselected list', () => {
  beforeEach(() => {
    testQueryClient.clear()
    vi.clearAllMocks()
  })

  const savedLists: SavedListOption[] = [
    { id: 4, name: 'Precinct 2 homeowners', households: 820, filters: {} },
    {
      id: 9,
      name: 'Super voters',
      households: 1_240,
      filters: { partyDemocrat: true },
    },
  ]

  it('opens the who step on the carried list, with its filters in the draft', async () => {
    const onFiltersChange = vi.fn()
    await renderAtWho({ savedLists, preselectedListId: 9, onFiltersChange })

    const picker = audiencePicker()
    expect(picker).toHaveTextContent('Super voters')
    expect(picker).toHaveTextContent('1,240 doors')
    // Seeded exactly as a click on the row seeds it — the pills and the map
    // say what the list says, not what the draft happened to hold.
    expect(onFiltersChange).toHaveBeenCalledWith({ partyDemocrat: true })
    // Arriving with the audience already chosen skips no step of the flow:
    // the boundary and the route are still ahead of it.
    expectStep(2, 5)
  })

  // The four ways a query param can be wrong that survive the parser — an id
  // that is simply not one of this org's lists (deleted, archived, another
  // org's, or invented) — all land here, and all of them must be nothing more
  // than a missed preselection.
  it('falls back to the ordinary flow when the id names no list of yours', async () => {
    const onFiltersChange = vi.fn()
    await renderAtWho({
      savedLists,
      preselectedListId: 12_345,
      filters: { partyDemocrat: true },
      onFiltersChange,
    })

    const picker = audiencePicker()
    // A missed preselection lands the candidate on the ordinary who
    // step with nothing committed — same placeholder text a fresh
    // arrival reads, not "All contacts" (which would look like a
    // preselection succeeded on the default row).
    expect(picker).toHaveTextContent('Choose a voter list')
    expect(onFiltersChange).not.toHaveBeenCalled()
    // A missed preselection is the ordinary flow and nothing else — same
    // audience the flow opens on, same six steps in front of it.
    expectStep(2, 5)
  })

  it('seeds the Voted in election pills from the carried list', async () => {
    const onVotedStatusChange = vi.fn()
    await renderAtWho({
      savedLists: [
        {
          id: 9,
          name: 'Not yet voted',
          households: 1_240,
          filters: { votedStatus: true },
          votedStatus: ['unknown'],
        },
      ],
      preselectedListId: 9,
      onVotedStatusChange,
    })

    expect(onVotedStatusChange).toHaveBeenCalledWith(['unknown'])
  })

  it('leaves the flow untouched with no list carried in', async () => {
    const onFiltersChange = vi.fn()
    await renderAtWho({ savedLists, onFiltersChange })

    // No pick, no preselect → the picker reads its placeholder rather
    // than defaulting to "All contacts" (which would falsely commit the
    // trigger to a selection the candidate never made).
    expect(audiencePicker()).toHaveTextContent('Choose a voter list')
    expect(onFiltersChange).not.toHaveBeenCalled()
  })

  // This flow is unmounted every time the create surface closes, so it cannot
  // remember that the arrival is spent. Reporting the moment it lands is what
  // lets the page above stop offering it back — and it is reported only when
  // the id really was applied, so a bad one leaves the page still holding it
  // for the rows that may yet arrive.
  it('reports the carried list the moment it is applied, and not before', async () => {
    const onPreselectApplied = vi.fn()
    await renderAtWho({ savedLists, preselectedListId: 9, onPreselectApplied })

    expect(onPreselectApplied).toHaveBeenCalledTimes(1)
  })

  it('reports nothing when the carried list names no list of yours', async () => {
    const onPreselectApplied = vi.fn()
    await renderAtWho({
      savedLists,
      preselectedListId: 12_345,
      onPreselectApplied,
    })

    expect(onPreselectApplied).not.toHaveBeenCalled()
  })

  // The picker is populated by a query, so an empty first render is the
  // ordinary case rather than a refusal — the preselect has to wait for it
  // instead of deciding the id is bad.
  it('applies the carried list once the picker’s rows arrive', async () => {
    const onFiltersChange = vi.fn()
    const props = { ...baseProps, preselectedListId: 9, onFiltersChange }

    const { rerender } = render(
      <CreateListFlow {...props} step="filters" savedLists={[]} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Introduce myself/ }))
    // Rows haven't arrived, preselect is still waiting → the picker
    // reads its placeholder rather than committing to a default.
    expect(
      await screen.findByRole('combobox', { name: 'All lists' }),
    ).toHaveTextContent('Choose a voter list')

    rerender(
      <CreateListFlow {...props} step="filters" savedLists={savedLists} />,
    )

    expect(audiencePicker()).toHaveTextContent('Super voters')
    expect(onFiltersChange).toHaveBeenCalledWith({ partyDemocrat: true })
  })

  // A seed, not a binding: the arrival is spent once applied, so a refetch
  // that hands back a fresh array cannot put the candidate's own pick back.
  it('does not re-apply over a list the candidate picked instead', async () => {
    const props = { ...baseProps, savedLists, preselectedListId: 9 }
    const { rerender } = render(<CreateListFlow {...props} step="filters" />)
    fireEvent.click(screen.getByRole('button', { name: /Introduce myself/ }))
    await screen.findByRole('combobox', { name: 'All lists' })

    await pickList(/Precinct 2 homeowners/)
    expect(audiencePicker()).toHaveTextContent('Precinct 2 homeowners')

    rerender(
      <CreateListFlow
        {...props}
        step="filters"
        savedLists={savedLists.map((list) => ({ ...list }))}
      />,
    )

    expect(audiencePicker()).toHaveTextContent('Precinct 2 homeowners')
    expect(audiencePicker()).not.toHaveTextContent('Super voters')
  })

  // A link that settles the purpose and its list goes straight on to the
  // talking points, drafted for it.
  it('lands a carried list and purpose on the talking points', async () => {
    const draftBodies: unknown[] = []
    api.mock('POST /v1/outreach/serve/door-knocking/draft', ({ body }) => {
      draftBodies.push(body)
      return { status: 200, data: { draft: '• Explain the vote' } }
    })
    const onStepChange = vi.fn()
    const props = {
      ...baseProps,
      savedLists,
      preselectedListId: 9,
      initialPurpose: 'explain_decision' as const,
      onStepChange,
    }

    const { rerender } = render(
      <DoorKnockingSurfaceProvider value={true}>
        <CreateListFlow {...props} step="filters" />
      </DoorKnockingSurfaceProvider>,
    )

    await waitFor(() => expect(onStepChange).toHaveBeenCalledWith('points'))
    rerender(
      <DoorKnockingSurfaceProvider value={true}>
        <CreateListFlow {...props} step="points" />
      </DoorKnockingSurfaceProvider>,
    )
    await waitFor(() => expect(draftBodies).toHaveLength(1))
    expect(draftBodies[0]).toMatchObject({ purpose: 'explain_decision' })
  })

  it('opens a duplicate on its list, keeps its talking points and names it a copy', async () => {
    let drafts = 0
    api.mock('POST /v1/outreach/door-knocking/draft', () => {
      drafts += 1
      return { status: 200, data: { draft: '• Something else' } }
    })
    const onStepChange = vi.fn()
    const props = {
      ...baseProps,
      savedLists,
      preselectedListId: 9,
      duplicateOf: {
        name: 'Duplicate - Ward walk',
        talkingPoints: '• Ask about the park',
      },
      onStepChange,
    }

    const { rerender } = render(<CreateListFlow {...props} step="filters" />)
    await waitFor(() =>
      expect(audiencePicker()).toHaveTextContent('Super voters'),
    )
    expect(onStepChange).not.toHaveBeenCalledWith('points')

    fireEvent.click(screen.getByRole('button', { name: /^Continue/ }))
    expect(onStepChange).toHaveBeenLastCalledWith('points')
    const { preselectedListId: _list, ...spent } = props
    rerender(<CreateListFlow {...spent} step="points" />)

    const field = screen.getByLabelText('Talking points') as HTMLElement & {
      editor: Editor
    }
    expect(field.editor.getText({ blockSeparator: '\n' })).toBe(
      '• Ask about the park',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onStepChange).toHaveBeenLastCalledWith('name')
    rerender(<CreateListFlow {...spent} step="name" />)
    expect(screen.getByLabelText('Name')).toHaveValue('Duplicate - Ward walk')
    expect(drafts).toBe(0)
  })

  // A civic panel short group's walk: the goal and the list are known, so
  // it opens on the invite's points, never drafted over, and Continue goes
  // straight to the map under the list's name.
  it('opens a civic panel invite on its points and skips the name', async () => {
    let drafts = 0
    api.mock('POST /v1/outreach/serve/door-knocking/draft', () => {
      drafts += 1
      return { status: 200, data: { draft: '• Something else' } }
    })
    const onStepChange = vi.fn()
    const props = {
      ...baseProps,
      savedLists,
      preselectedListId: 9,
      initialPurpose: 'build_citizens_panel' as const,
      initialTalkingPoints: '• Would you like to be one of them?',
      onStepChange,
    }

    const { rerender } = render(
      <DoorKnockingSurfaceProvider value={true}>
        <CreateListFlow {...props} step="filters" />
      </DoorKnockingSurfaceProvider>,
    )
    await waitFor(() => expect(onStepChange).toHaveBeenCalledWith('points'))
    // The page spends the carried list and purpose once the list is applied.
    const {
      preselectedListId: _list,
      initialPurpose: _purpose,
      initialTalkingPoints: _points,
      ...spent
    } = props
    rerender(
      <DoorKnockingSurfaceProvider value={true}>
        <CreateListFlow {...spent} step="points" />
      </DoorKnockingSurfaceProvider>,
    )

    expect(
      screen.getAllByText('Do these talking points sound right?').length,
    ).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    const field = screen.getByLabelText('Talking points') as HTMLElement & {
      editor: Editor
    }
    expect(field.editor.getText({ blockSeparator: '\n' })).toBe(
      '• Would you like to be one of them?',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onStepChange).toHaveBeenLastCalledWith('draw')
    rerender(
      <DoorKnockingSurfaceProvider value={true}>
        <CreateListFlow {...spent} step="draw" />
      </DoorKnockingSurfaceProvider>,
    )
    expect(
      screen.getAllByText('Where do you want to knock?').length,
    ).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(onStepChange).toHaveBeenLastCalledWith('points')
    expect(drafts).toBe(0)
  })

  // A priority card's walk arrives with its goal and the check's question,
  // so it lands on the talking points drafted from that question rather
  // than on an empty goal picker.
  it('lands a priority card on the talking points, with its goal and question', async () => {
    const draftBodies: unknown[] = []
    api.mock('POST /v1/outreach/serve/door-knocking/draft', ({ body }) => {
      draftBodies.push(body)
      return { status: 200, data: { draft: '\u2022 Ask about the drains' } }
    })
    const onStepChange = vi.fn()
    const props = {
      ...baseProps,
      savedLists,
      preselectedListId: 9,
      initialPurpose: 'community_input' as const,
      initialQuestion: 'Is flooding on your block the problem to fix first?',
      onStepChange,
    }

    const { rerender } = render(
      <DoorKnockingSurfaceProvider value={true}>
        <CreateListFlow {...props} step="filters" />
      </DoorKnockingSurfaceProvider>,
    )

    await waitFor(() => expect(onStepChange).toHaveBeenCalledWith('points'))
    rerender(
      <DoorKnockingSurfaceProvider value={true}>
        <CreateListFlow {...props} step="points" />
      </DoorKnockingSurfaceProvider>,
    )
    await waitFor(() => expect(draftBodies).toHaveLength(1))
    expect(draftBodies[0]).toMatchObject({
      purpose: 'community_input',
      communityInputQuestion:
        'Is flooding on your block the problem to fix first?',
    })
  })

  // Without its question the goal still has to ask for one: a blank question
  // is refused at the create.
  it('asks the question when the goal arrives without one', async () => {
    const onStepChange = vi.fn()
    render(
      <DoorKnockingSurfaceProvider value={true}>
        <CreateListFlow
          {...baseProps}
          savedLists={savedLists}
          preselectedListId={9}
          initialPurpose="community_input"
          onStepChange={onStepChange}
          step="filters"
        />
      </DoorKnockingSurfaceProvider>,
    )

    expect(await screen.findByLabelText('The question')).toHaveValue('')
    expect(onStepChange).not.toHaveBeenCalledWith('points')
  })

  it('stays on the who step when the carried list is not yours', async () => {
    const onStepChange = vi.fn()
    render(
      <DoorKnockingSurfaceProvider value={true}>
        <CreateListFlow
          {...baseProps}
          savedLists={savedLists}
          preselectedListId={12_345}
          initialPurpose="explain_decision"
          onStepChange={onStepChange}
          step="filters"
        />
      </DoorKnockingSurfaceProvider>,
    )

    expect(
      await screen.findByRole('combobox', { name: 'All lists' }),
    ).toBeInTheDocument()
    expect(onStepChange).not.toHaveBeenCalledWith('points')
  })

  // The whole point of carrying it: the turf attaches to the list the
  // candidate arrived with, rather than to a near-identical copy of it.
  it('attaches the turf to the carried list without copying it', async () => {
    let filterPosts = 0
    let turfBody: unknown = null
    api.mock('POST /v1/voters/voter-file/filter', () => {
      filterPosts += 1
      return { status: 200, data: { id: 999 } }
    })
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      turfBody = body
      return { status: 200, data: savedTurf }
    })
    const props = {
      ...baseProps,
      savedLists,
      preselectedListId: 9,
    }

    const { rerender } = await renderAtWho(props)
    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,240)' }))

    rerender(<CreateListFlow {...props} step="name" />)
    advanceToDraw(rerender, props)
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )
    expect(filterPosts).toBe(0)
    expect(turfBody).toMatchObject({ voterFileFilterId: 9 })
  })
})

// The goal cards are the shared outreach step (outreach/v2/PurposeStep), and
// door knocking is ONE route for both rails — so which vocabulary they carry
// is the surface's answer, not the route's.
describe('CreateListFlow purpose step', () => {
  beforeEach(() => {
    testQueryClient.clear()
    vi.clearAllMocks()
  })

  const renderPurpose = (serveMode: boolean) =>
    render(
      <DoorKnockingSurfaceProvider value={serveMode}>
        <CreateListFlow {...baseProps} step="filters" />
      </DoorKnockingSurfaceProvider>,
    )

  it('shows the Win goals on the Win surface', () => {
    renderPurpose(false)

    expect(screen.getByText('Persuade undecided voters')).toBeInTheDocument()
    expect(screen.getByText('Encourage early voting')).toBeInTheDocument()
    expect(screen.getByText('Turn out my supporters')).toBeInTheDocument()
    expect(screen.queryByText('Explain a recent decision')).toBeNull()
  })

  it('shows the Serve goals on the Serve surface', () => {
    renderPurpose(true)

    expect(screen.getByText('Explain a recent decision')).toBeInTheDocument()
    expect(screen.getByText('Ask for community input')).toBeInTheDocument()
    expect(screen.getByText('Share a resource or service')).toBeInTheDocument()
    // The three election-mechanics goals have no Serve meaning at all.
    expect(screen.queryByText('Persuade undecided voters')).toBeNull()
    expect(screen.queryByText('Encourage early voting')).toBeNull()
    expect(screen.queryByText('Turn out my supporters')).toBeNull()
  })

  // The community-input purpose is the only one that asks a question, and it
  // is the one the door's issue capture reads as the context for every memo.
  it('asks what the campaign wants to learn, and holds Continue until it does', async () => {
    renderPurpose(true)

    fireEvent.click(screen.getByText('Ask for community input'))

    const field = await screen.findByLabelText('The question')
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    fireEvent.change(field, { target: { value: 'Would you compost?' } })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
  })

  // Win's question-asking goal is the same slug as Serve's, under the Win
  // label, and it takes the same extra step.
  it('asks a candidate what they want to learn after Hear from voters', async () => {
    renderPurpose(false)

    fireEvent.click(screen.getByText('Hear from voters'))

    const field = await screen.findByLabelText('The question')
    expect(
      screen.getByRole('heading', {
        level: 3,
        name: 'What do you want to learn?',
      }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    fireEvent.change(field, { target: { value: 'How about the road bond?' } })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
  })

  // Continue only guards emptiness, so a question left over from an earlier
  // pick would ship as this campaign's rather than tripping the guard.
  it('does not carry a question over to a later purpose pick', async () => {
    renderPurpose(true)

    fireEvent.click(screen.getByText('Ask for community input'))
    fireEvent.change(await screen.findByLabelText('The question'), {
      target: { value: 'Would you compost?' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByText('Ask for community input'))

    expect(await screen.findByLabelText('The question')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  // Every channel offers the community feedback goal, as texts always have.
  it.each([
    [false, 'Hear from voters'],
    [true, 'Ask for community input'],
  ])('offers the community feedback goal (serve: %s)', (serveMode, label) => {
    renderPurpose(serveMode)
    expect(screen.getByText(label)).toBeInTheDocument()
  })

  // The per-card second line is gone with the bespoke card: no other channel
  // has one, and the step is now literally the other channels' component.
  it('draws a card as a label alone', () => {
    renderPurpose(false)

    expect(screen.getByText('Introduce myself')).toBeInTheDocument()
    expect(
      screen.queryByText('Meet voters who do not know you yet.'),
    ).toBeNull()
    expect(
      screen.queryByText('Talk with voters who could still swing your way.'),
    ).toBeNull()
  })

  // The flow renders the intro block once for the whole flow, so importing a
  // step that draws its own would say the stage title twice.
  it('draws the intro block once', () => {
    renderPurpose(false)

    expect(
      screen.getAllByRole('heading', {
        level: 3,
        name: 'What do you want to do?',
      }),
    ).toHaveLength(1)
  })

  // The confirm step's suggested name follows the surface too — a Serve goal
  // has no Win name suggestion to fall back on.
  it('suggests the Serve name for a Serve goal', () => {
    const { rerender } = render(
      <DoorKnockingSurfaceProvider value>
        <CreateListFlow {...baseProps} step="filters" />
      </DoorKnockingSurfaceProvider>,
    )
    fireEvent.click(
      screen.getByRole('button', { name: /Explain a recent decision/ }),
    )

    rerender(
      <DoorKnockingSurfaceProvider value>
        <CreateListFlow {...baseProps} step="name" />
      </DoorKnockingSurfaceProvider>,
    )

    expect(screen.getByLabelText('Name')).toHaveValue('Decision update walk')
  })
})

// The word for the people on the map. An elected official already represents
// them, so nothing here waits on an election to call them constituents — and
// this flow is where a Serve list is built, which makes it the first place the
// Win word would be read.
describe('CreateListFlow on the Serve surface', () => {
  beforeEach(() => {
    testQueryClient.clear()
    vi.clearAllMocks()
  })

  const renderServeAtWho = (
    props: Partial<ComponentProps<typeof CreateListFlow>> = {},
  ) => {
    const view = render(
      <DoorKnockingSurfaceProvider value>
        <CreateListFlow {...baseProps} step="filters" {...props} />
      </DoorKnockingSurfaceProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /Introduce myself/ }))
    return view
  }

  it('does not leak a "voter/constituent map" sentence into the who step', () => {
    renderServeAtWho({
      districtHouseholds: 0,
      districtHouseholdsPending: true,
    })

    // The pack-pending copy used to sit under the picker on Win as
    // "Loading your voter map…" and on Serve as "Loading your
    // constituent map…" — both leak implementation ("map") into a step
    // whose question is "who do you want to reach". Continue's own
    // `loading` spinner is the only pack-pending signal now.
    expect(screen.queryByText(/Loading your voter map/)).toBeNull()
    expect(screen.queryByText(/Loading your constituent map/)).toBeNull()
  })

  it('names the constituent map in both ways the count can be absent', () => {
    const { unmount } = renderServeAtWho({
      districtHouseholds: 0,
      districtHouseholdsFailed: true,
    })

    expect(
      screen.getByText(
        'The constituent map could not load. Refresh to try again.',
      ),
    ).toBeInTheDocument()
    unmount()

    renderServeAtWho({ districtHouseholds: 0, districtUnavailable: true })

    expect(
      screen.getByText(/Constituent data is not available for this office yet/),
    ).toBeInTheDocument()
  })

  // Removed: DoorsPanel is gone from the draw step (design change — no more
  // per-door people count in the create flow). The Serve-vs-Win constituent
  // wording still runs everywhere DoorsPanel is used (person sheet, walk
  // view).
})

// Milestone 2. The page used to refuse a free candidate outright; now the
// whole flow is theirs and the gate stands in front of the one paid write —
// Build route, which buys the Geoapify route and is the only call here
// gp-api refuses without Pro.
describe('CreateListFlow — the Pro gate', () => {
  beforeEach(() => {
    testQueryClient.clear()
    vi.clearAllMocks()
    planFlagRef.enabled = false
    gateRef.set(FREE_GATE)
  })

  const mockCreate = () => {
    const turfPosts: CreateDoorKnockingTurf[] = []
    api.mock('POST /v1/voters/voter-file/filter', {
      status: 200,
      data: { id: 44 },
    })
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      turfPosts.push(body)
      return { status: 200, data: { ...savedTurf, id: 12 } }
    })
    return turfPosts
  }

  it('with per-campaign pricing on: no banner or lock, and Join Pro to start knocking opens the dialog over the draw step', async () => {
    planFlagRef.enabled = true
    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    expect(screen.queryByText(GATE_LINE)).toBeNull()
    rerender(<CreateListFlow {...baseProps} step="draw" />)
    expect(screen.queryByText(GATE_LINE)).toBeNull()
    expect(
      screen.queryByRole('dialog', { name: 'Join Pro to start knocking' }),
    ).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create outreach' })).toBeNull()

    fireEvent.click(
      screen.getByRole('button', { name: 'Join Pro to start knocking' }),
    )

    const dialog = await screen.findByRole('dialog', {
      name: 'Join Pro to start knocking',
    })
    expect(document.querySelector('.lucide-lock')).toBeNull()
    expect(
      within(dialog).getByRole('link', { name: 'See all plans' }),
    ).toBeInTheDocument()

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Join Pro for $299' }),
    )
    await screen.findByTestId('pro-upgrade-flow')

    fireEvent.click(screen.getByRole('button', { name: 'Wizard back' }))

    expect(screen.queryByTestId('pro-upgrade-flow')).toBeNull()
    expect(
      await screen.findByRole('dialog', {
        name: 'Join Pro to start knocking',
      }),
    ).toBeInTheDocument()
  })

  it('shows the gate banner on the steps before the map for a free candidate', () => {
    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    expect(screen.getByText(GATE_LINE)).toBeInTheDocument()

    rerender(<CreateListFlow {...baseProps} step="points" />)
    expect(screen.getByText(GATE_LINE)).toBeInTheDocument()
  })

  // The draw stage is the one step with nothing under the footer to spare:
  // the map is the content and the shape is being cut against it, so the
  // banner would sit over the only thing the candidate is looking at.
  it('does not show the gate banner on the draw stage', () => {
    render(<CreateListFlow {...baseProps} step="draw" />)

    expect(screen.queryByText(GATE_LINE)).toBeNull()
  })

  it('free candidate: Build route opens the gate instead of buying the route', async () => {
    const turfPosts = mockCreate()
    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {}, 'Tuesday evening')

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()
    expect(turfPosts).toHaveLength(0)
  })

  it('free candidate: completing the gate builds the route once', async () => {
    const turfPosts = mockCreate()
    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {}, 'Tuesday evening')
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
    await screen.findByTestId('pro-upgrade-flow')

    fireEvent.click(screen.getByRole('button', { name: 'Finish upgrade' }))

    await waitFor(() => expect(turfPosts).toHaveLength(1))
    expect(
      baseProps.onStepChange.mock.calls.filter(([s]) => s === 'success'),
    ).toHaveLength(1)
  })

  it('free candidate: leaving the gate lands back on the route step', async () => {
    const turfPosts = mockCreate()
    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {}, 'Tuesday evening')
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
    await screen.findByTestId('pro-upgrade-flow')

    fireEvent.click(screen.getByRole('button', { name: 'Finish later' }))

    expect(
      await screen.findByRole('button', { name: 'Create outreach' }),
    ).toBeInTheDocument()
    expect(turfPosts).toHaveLength(0)
  })

  // The banner rides every step but the draw, so its explainer can open the
  // gate long before Build route. Finishing there must hand the candidate
  // back the step they were on, not buy the route behind their back.
  it('free candidate: upgrading from the banner writes nothing and keeps the step', async () => {
    const turfPosts = mockCreate()
    // From the name step, which is where the banner is: the draw step is
    // the one stage that hides it, so the explainer cannot be opened from
    // the press it guards.
    render(<CreateListFlow {...baseProps} step="name" />)

    fireEvent.click(screen.getByText(GATE_LINE))
    fireEvent.click(await screen.findByRole('button', { name: 'Join Pro' }))
    await screen.findByTestId('pro-upgrade-flow')

    act(() => gateRef.set(PRO_GATE))
    fireEvent.click(screen.getByRole('button', { name: 'Finish upgrade' }))

    // Back on the step it was opened from, with nothing written: finishing
    // the gate means whatever the gesture that opened it was about, and
    // this one was about reading the explainer.
    expect(await screen.findByLabelText('Name')).toBeInTheDocument()
    expect(turfPosts).toHaveLength(0)
  })

  it('Pro candidate: Build route buys the route with no gate and no banner', async () => {
    gateRef.set(PRO_GATE)
    const turfPosts = mockCreate()
    const { rerender } = render(<CreateListFlow {...baseProps} step="name" />)
    advanceToDraw(rerender, {}, 'Tuesday evening')
    expect(screen.queryByText(GATE_LINE)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() => expect(turfPosts).toHaveLength(1))
    expect(screen.queryByTestId('pro-upgrade-flow')).toBeNull()
  })
})

// One campaign, many turfs, one press. The anchor has to exist before
// anything can point at it, so the batch is not a flat `Promise.all` — and
// the failure modes below are the reason it is not a `Promise.all` at all.

describe('CreateListFlow multi-turf save', () => {
  beforeEach(() => {
    testQueryClient.clear()
    vi.clearAllMocks()
    // The toolbar's assignee control reads the org roster. Empty is the
    // ordinary answer for these tests — they are about the purchase — and
    // mocking it keeps the unhandled-request warning out of the run.
    api.mock('GET /v1/organizations/team', {
      status: 200,
      data: { members: [], pendingInvites: [] },
    })
  })

  const SECOND: TurfDraft = {
    clientId: 'draft-2',
    polygon: [
      [-87.7, 41.9],
      [-87.69, 41.9],
      [-87.69, 41.91],
    ],
    color: '#16a34a',
    name: 'Turf 2',
    assigneeId: 42,
  }

  const twoTurfs = { turfDrafts: [DRAFT, SECOND] }

  // Distinct envelope ids, so a body carrying `campaignOutreachId` can only
  // have got it from the turf that was actually bought first.
  const mockBatch = (
    overrides: { failSecond?: boolean; failSecondOnce?: boolean } = {},
  ): { turfs: Record<string, unknown>[]; assignments: unknown[] } => {
    const turfs: Record<string, unknown>[] = []
    const assignments: unknown[] = []
    api.mock('POST /v1/voters/voter-file/filter', {
      status: 200,
      data: { id: 77 },
    })
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      const sent = body as Record<string, unknown>
      turfs.push(sent)
      const secondTurfFails =
        sent.name === 'Turf 2' &&
        (overrides.failSecond ||
          // Once only, so the retry can be walked to its end.
          (overrides.failSecondOnce &&
            turfs.filter((t) => t.name === 'Turf 2').length === 1))
      if (secondTurfFails) {
        return { status: 502 as const, data: {} }
      }
      const index = turfs.length
      return {
        status: 200 as const,
        data: {
          ...savedTurf,
          id: 100 + index,
          outreachId: 900 + index,
          name: String(sent.name),
        },
      }
    })
    api.mock('POST /v1/outreach/:id/assignments', ({ body, params }) => {
      assignments.push({ ...(body as object), ...(params as object) })
      return {
        status: 200 as const,
        data: {
          userId: 42,
          name: 'Alex Rivera',
          role: 'volunteer' as const,
          createdAt: '2026-09-18T00:00:00.000Z',
          assignedByUserId: null,
          assignedByName: null,
          loggedCount: 0,
        },
      }
    })
    return { turfs, assignments }
  }

  const buildRoutes = async (
    props: Partial<ComponentProps<typeof CreateListFlow>>,
  ) => {
    const { rerender } = render(
      <CreateListFlow {...baseProps} {...props} step="name" />,
    )
    advanceToDraw(rerender, props, 'Fall canvass')
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
  }

  it('buys the anchor first, then hangs every other turf off it', async () => {
    const { turfs } = mockBatch()

    await buildRoutes({ ...twoTurfs })
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )

    expect(turfs).toHaveLength(2)
    // The anchor names no campaign to join, which is what makes it one.
    expect(turfs[0]).toMatchObject({
      name: 'Turf 1',
      campaignName: 'Fall canvass',
    })
    expect(turfs[0]).not.toHaveProperty('campaignOutreachId')
    // And the sibling points at the envelope the anchor's response named —
    // an id the client can learn nowhere else.
    expect(turfs[1]).toMatchObject({
      name: 'Turf 2',
      campaignName: 'Fall canvass',
      campaignOutreachId: 901,
    })
    // The handover is to the first turf's walk, which is the campaign's
    // anchor and the only turf this page can open.
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )
  })

  it('fires one creation event per turf, each with its own figures', async () => {
    mockBatch()

    await buildRoutes({
      ...twoTurfs,
      draftStats: new Map([
        [DRAFT.clientId, turfStats(14, 9)],
        [SECOND.clientId, turfStats(40, 31)],
      ]),
    })
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )

    const created = (trackEvent as ReturnType<typeof vi.fn>).mock.calls.filter(
      (call) => call[0] === EVENTS.DoorKnocking.ListCreated,
    )
    expect(created).toHaveLength(2)
    expect(created[0]?.[1]).toMatchObject({ stops: 14, people: 28 })
    expect(created[1]?.[1]).toMatchObject({ stops: 40, people: 80 })
  })

  const cardLink = {
    proposalKey: '3f6c1b2a-8d4e-5f70-9a1b-2c3d4e5f6a7b',
    priorityId: 'priority-7',
  }

  it('sends a Win card’s key on the anchor only, and its priority on every creation event', async () => {
    const { turfs } = mockBatch()

    await buildRoutes({ ...twoTurfs, proposalLink: cardLink })
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )

    expect(turfs[0]).toMatchObject({ proposalKey: cardLink.proposalKey })
    expect(turfs[0]).not.toHaveProperty('priorityId')
    expect(turfs[1]).not.toHaveProperty('proposalKey')

    const created = (trackEvent as ReturnType<typeof vi.fn>).mock.calls.filter(
      (call) => call[0] === EVENTS.Dashboard.VoterContact.CampaignCreated,
    )
    expect(created).toHaveLength(2)
    for (const call of created) {
      expect(call[1]).toMatchObject({ priorityId: 'priority-7' })
    }
  })

  it('sends a Serve card’s whole link on the anchor, so the walk counts toward the priority', async () => {
    const turfs: Record<string, unknown>[] = []
    api.mock('POST /v1/voters/voter-file/filter', {
      status: 200,
      data: { id: 77 },
    })
    api.mock('POST /v1/door-knocking/serve/turfs', ({ body }) => {
      turfs.push(body as Record<string, unknown>)
      return {
        status: 200 as const,
        data: {
          ...savedTurf,
          id: 100 + turfs.length,
          outreachId: 900 + turfs.length,
          name: String((body as Record<string, unknown>).name),
        },
      }
    })
    const props = { ...twoTurfs, proposalLink: cardLink }
    const { rerender } = render(
      <DoorKnockingSurfaceProvider value>
        <CreateListFlow {...baseProps} {...props} step="name" />
      </DoorKnockingSurfaceProvider>,
    )
    advanceToDraw(
      (ui) =>
        rerender(
          <DoorKnockingSurfaceProvider value>{ui}</DoorKnockingSurfaceProvider>,
        ),
      props,
      'Fall canvass',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )

    expect(turfs[0]).toMatchObject(cardLink)
    expect(turfs[1]).not.toHaveProperty('proposalKey')
    expect(turfs[1]).not.toHaveProperty('priorityId')
  })

  it('assigns each turf after its route, against its own envelope', async () => {
    const { assignments } = mockBatch()

    await buildRoutes({ ...twoTurfs })
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )

    // Only the turf that was given a canvasser, and against the envelope
    // that turf's own create returned.
    expect(assignments).toEqual([{ id: '902', assigneeUserId: 42 }])
  })

  it('keeps the turfs it bought when one of them fails', async () => {
    const onRemoveDraft = vi.fn()
    mockBatch({ failSecond: true })

    await buildRoutes({ ...twoTurfs, onRemoveDraft })

    // The anchor was bought and billed, so its draft is spent; the one that
    // failed stays in the list for the retry.
    await waitFor(() =>
      expect(onRemoveDraft).toHaveBeenCalledWith(DRAFT.clientId),
    )
    expect(onRemoveDraft).not.toHaveBeenCalledWith(SECOND.clientId)
    // And the flow stays on the draw step rather than moving to the
    // success screen, which would strand the turf that still has to be
    // written.
    expect(baseProps.onStepChange).not.toHaveBeenCalledWith('success')
    expect(
      await screen.findByText(/The turfs that were created are saved/),
    ).toBeInTheDocument()
  })

  it('does not mint a second anchor when the retry runs', async () => {
    const { turfs } = mockBatch({ failSecond: true })

    await buildRoutes({ ...twoTurfs, onRemoveDraft: vi.fn() })
    await waitFor(() => expect(turfs).toHaveLength(2))

    // Press again with the same drafts still on screen, which is what a
    // parent that has not re-rendered yet hands back.
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
    await waitFor(() => expect(turfs).toHaveLength(4))

    // Every turf in the retry names the anchor the first press paid for.
    // Without the ref the retry would create a second campaign, and nothing
    // in the product can merge two.
    expect(turfs[2]).toMatchObject({ campaignOutreachId: 901 })
    expect(turfs[3]).toMatchObject({ campaignOutreachId: 901 })
  })

  it('names every turf the campaign got, not only the retry’s', async () => {
    // A partial batch leaves the flow on the draw step with the turf that
    // failed still in the list, so the retry buys one turf and its success
    // screen would name one turf — of a campaign that holds two.
    const { turfs } = mockBatch({ failSecondOnce: true })
    const onRemoveDraft = vi.fn()

    const { rerender } = render(
      <CreateListFlow {...baseProps} {...twoTurfs} step="name" />,
    )
    advanceToDraw(rerender, twoTurfs, 'Fall canvass')
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
    await waitFor(() => expect(turfs).toHaveLength(2))

    // What the page does with the anchor's spent draft, which is what makes
    // the retry buy only what is still owed.
    const owed = { turfDrafts: [SECOND], onRemoveDraft }
    rerender(<CreateListFlow {...baseProps} {...owed} step="draw" />)
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )
    rerender(<CreateListFlow {...baseProps} {...owed} step="success" />)

    // Both turfs, each with its own knock control: the one the first press
    // bought and the one the retry did.
    expect(await screen.findByText('Turf 1')).toBeInTheDocument()
    expect(screen.getByText('Turf 2')).toBeInTheDocument()
  })

  // "Add turf" opens on the drawing surface, and the drawing surface is the
  // whole flow: the panel's Save writes from the map and goes back to the
  // campaign's drawer, with no draw step or success screen in between.
  const joinProps = {
    ...twoTurfs,
    campaignOutreachId: 555,
    siblingTurfs: [savedTurf],
  }
  const renderOnMap = (
    props: Partial<ComponentProps<typeof CreateListFlow>>,
  ) => {
    const onJoinSaveStateChange = vi.fn()
    const { rerender, container, unmount } = render(
      <CreateListFlow
        {...baseProps}
        {...props}
        step="draw"
        drawFullScreen
        onJoinSaveStateChange={onJoinSaveStateChange}
      />,
    )
    const pressSave = () =>
      rerender(
        <CreateListFlow
          {...baseProps}
          {...props}
          step="draw"
          drawFullScreen
          joinSaveRequest={1}
          onJoinSaveStateChange={onJoinSaveStateChange}
        />,
      )
    const leaveMap = () =>
      rerender(
        <CreateListFlow
          {...baseProps}
          {...props}
          step="draw"
          drawFullScreen={false}
          onJoinSaveStateChange={onJoinSaveStateChange}
        />,
      )
    return { pressSave, leaveMap, onJoinSaveStateChange, container, unmount }
  }

  it('joins an existing campaign when its drawing surface is saved', async () => {
    const { turfs } = mockBatch()
    const { pressSave, container } = renderOnMap(joinProps)

    pressSave()
    await waitFor(() => expect(baseProps.onClose).toHaveBeenCalled())

    // Both are siblings of the campaign, attached to its audience, and
    // neither names it: the campaign owns its name, and the server reads
    // its audience, purpose and card off the anchor.
    expect(turfs.map((body) => body.campaignOutreachId)).toEqual([555, 555])
    expect(turfs.map((body) => body.voterFileFilterId)).toEqual([21, 21])
    for (const body of turfs) expect(body).not.toHaveProperty('campaignName')
    expect(baseProps.onStepChange).not.toHaveBeenCalledWith('success')
    // Nothing of the flow's own sheet is ever drawn over the map.
    expect(container).toBeEmptyDOMElement()
  })

  it('stays on the map and reports why when a turf fails to save', async () => {
    mockBatch({ failSecond: true })
    const { pressSave, onJoinSaveStateChange, container } =
      renderOnMap(joinProps)

    pressSave()
    await waitFor(() =>
      expect(onJoinSaveStateChange).toHaveBeenLastCalledWith({
        pending: false,
        error: expect.stringContaining('Press Save to try the rest.'),
      }),
    )
    expect(baseProps.onClose).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })

  it('never deletes the campaign’s list when a save fails and is left', async () => {
    mockBatch({ failSecond: true })
    const deletes = vi.fn()
    api.mock('DELETE /v1/voters/voter-file/filter/:id', () => {
      deletes()
      return { status: 200, data: {} }
    })
    const { pressSave, onJoinSaveStateChange, unmount } = renderOnMap(joinProps)

    pressSave()
    await waitFor(() =>
      expect(onJoinSaveStateChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ error: expect.any(String) }),
      ),
    )
    unmount()
    // The cleanup's request is fire-and-forget, so give it time to land.
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(deletes).not.toHaveBeenCalled()
  })

  it('goes back to the campaign when its drawing surface closes', () => {
    const { turfs } = mockBatch()
    const { leaveMap } = renderOnMap({ ...joinProps, turfDrafts: [] })

    leaveMap()

    expect(baseProps.onClose).toHaveBeenCalled()
    expect(turfs).toHaveLength(0)
  })

  // Closing a walk started here reopens the campaign's details drawer, and
  // that drawer is keyed on the anchor. Handing over a sibling's own envelope
  // would open a drawer for a campaign of one, or none.
  it('starts a walk carrying the anchor, whichever turf is pressed', async () => {
    mockBatch()
    const props = { ...twoTurfs }
    const { rerender } = render(
      <CreateListFlow {...baseProps} {...props} step="name" />,
    )
    advanceToDraw(rerender, props, 'Fall canvass')
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))
    await waitFor(() =>
      expect(baseProps.onStepChange).toHaveBeenCalledWith('success'),
    )
    rerender(<CreateListFlow {...baseProps} {...props} step="success" />)

    await screen.findByText('Turf 2')
    const starts = screen.getAllByRole('button', { name: 'Start knocking' })
    expect(starts).toHaveLength(2)
    fireEvent.click(starts[1]!)

    expect(baseProps.onStartKnocking).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Turf 2', outreachId: 902 }),
      901,
    )
  })
})
