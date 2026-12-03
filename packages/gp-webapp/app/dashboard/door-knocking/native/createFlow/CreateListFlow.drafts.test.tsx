import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type {
  DoorKnockingDraftState,
  OutreachDetail,
} from '@goodparty_org/contracts'
import CreateListFlow from './CreateListFlow'
import type { PolygonRing } from '../VoterMapCanvas'
import type { TurfDraft } from '../turfDrafts'
import type { OutreachGateState } from 'app/dashboard/outreach/v2/gate/useOutreachGate'
import { gateRef } from 'app/dashboard/outreach/v2/gate/testing/mockReactiveGate'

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
vi.mock('app/dashboard/outreach/v2/gate/useOutreachGate', async () => {
  const { useMockOutreachGate } =
    await import('app/dashboard/outreach/v2/gate/testing/mockReactiveGate')
  return { useOutreachGate: useMockOutreachGate }
})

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

const OPEN_RING: PolygonRing = [
  [-87.66, 41.92],
  [-87.65, 41.92],
  [-87.65, 41.93],
]

const DRAFT_TURF: TurfDraft = {
  clientId: 'draft-1',
  polygon: OPEN_RING,
  color: '#2563eb',
  name: 'Turf 1',
  assigneeId: null,
}

const baseProps: ComponentProps<typeof CreateListFlow> = {
  step: 'filters',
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
  source: 'outreach_page',
  districtBounds: null,
  districtHouseholds: 1500,
  districtHouseholdsPending: false,
  districtHouseholdsFailed: false,
  districtUnavailable: false,
  audienceEmpty: false,
  savedLists: [],
  allContactsHouseholds: 12000,
  ring: OPEN_RING,
  addressPreview: null,
  previewPending: false,
  previewFailed: false,
  previewStale: false,
  onShowAddresses: vi.fn(),
  onHideAddresses: vi.fn(),
  onRetryAddresses: vi.fn(),
  drawPointCount: 3,
  drawFullScreen: false,
  onDrawFullScreenChange: vi.fn(),
  onRestartDrawing: vi.fn(),
  onStartKnocking: vi.fn(),
  isServeOrg: false,
  orgSlug: 'campaign-9',
  turfDrafts: [DRAFT_TURF],
  draftStats: new Map([
    [
      DRAFT_TURF.clientId,
      { stops: 14, people: 22, households: 9, partyMix: [], ageMix: [] },
    ],
  ]),
  onSelectDraft: vi.fn(),
  onRemoveDraft: vi.fn(),
}

const draftState = (
  overrides: Partial<DoorKnockingDraftState> = {},
): DoorKnockingDraftState => ({
  channel: 'doorKnocking',
  stage: 'name',
  purpose: 'introduce_myself',
  savedListId: 21,
  audiencePicked: true,
  filters: {},
  precincts: [],
  votedStatus: [],
  talkingPoints: '• Say hello',
  pointsEdited: true,
  instructions: '',
  name: 'Saturday walk',
  turfs: [],
  ...overrides,
})

const draftDetail = (state: DoorKnockingDraftState): OutreachDetail =>
  ({
    id: 61,
    outreachType: 'nativeDoorKnocking',
    name: 'Saturday walk',
    status: 'draft',
    voterFileFilterId: 21,
    draftState: state,
  }) as OutreachDetail

const createdDraft = {
  id: 61,
  name: 'Door knocking',
  status: 'draft',
} as OutreachDetail

const savedTurf = {
  id: 5,
  outreachId: 900,
  voterFileFilterId: 21,
  name: 'Turf 1',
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
  routeSeconds: 0,
  priorityId: null,
  purpose: null,
  completed: false,
  archivedAt: null,
  createdAt: new Date('2026-08-20T00:00:00Z'),
  updatedAt: new Date('2026-08-20T00:00:00Z'),
}

beforeEach(() => {
  testQueryClient.clear()
  vi.clearAllMocks()
  gateRef.set(PRO_GATE)
  api.mock('GET /v1/campaigns/mine/recommended-lists', {
    status: 200,
    data: [],
  })
})

describe('CreateListFlow drafts', () => {
  it('saves a draft once the candidate picks a goal', async () => {
    const bodies: unknown[] = []
    api.mock('POST /v1/outreach/drafts', ({ body }) => {
      bodies.push(body)
      return { status: 200, data: createdDraft }
    })
    render(<CreateListFlow {...baseProps} savesDrafts />)

    fireEvent.click(screen.getByRole('button', { name: /Introduce myself/ }))

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({
      outreachType: 'nativeDoorKnocking',
      draftState: {
        channel: 'doorKnocking',
        stage: 'who',
        purpose: 'introduce_myself',
        turfs: [{ name: 'Turf 1', color: '#2563eb', polygon: OPEN_RING }],
      },
    })
  })

  it('saves on Exit and closes without asking to discard', async () => {
    api.mock('POST /v1/outreach/drafts', {
      status: 200,
      data: createdDraft,
    })
    const updates: unknown[] = []
    api.mock('PUT /v1/outreach/drafts/:id', ({ body }) => {
      updates.push(body)
      return { status: 200, data: createdDraft }
    })
    const onClose = vi.fn()
    render(<CreateListFlow {...baseProps} savesDrafts onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: /Introduce myself/ }))
    await screen.findByRole('combobox', { name: 'All lists' })

    fireEvent.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(updates[0]).toMatchObject({
      draftState: { stage: 'who', purpose: 'introduce_myself' },
    })
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument()
  })

  it('saves nothing for a campaign without paid drafts', async () => {
    const bodies: unknown[] = []
    api.mock('POST /v1/outreach/drafts', ({ body }) => {
      bodies.push(body)
      return { status: 200, data: createdDraft }
    })
    render(<CreateListFlow {...baseProps} />)

    fireEvent.click(screen.getByRole('button', { name: /Introduce myself/ }))
    await screen.findByRole('combobox', { name: 'All lists' })

    expect(bodies).toHaveLength(0)
  })

  it('reopens a draft on its step with its name', () => {
    const state = draftState()
    render(
      <CreateListFlow
        {...baseProps}
        step="name"
        savesDrafts
        resumeDraft={draftDetail(state)}
      />,
    )

    expect(screen.getByLabelText('Name')).toHaveValue('Saturday walk')
  })

  it("keeps an accepted recommendation's precincts and support status", async () => {
    const updates: unknown[] = []
    api.mock('PUT /v1/outreach/drafts/:id', ({ body }) => {
      updates.push(body)
      return { status: 200, data: createdDraft }
    })
    const onClose = vi.fn()
    const state = draftState({
      savedListId: null,
      filters: { precincts: true, supportStatus: true },
      recommendedPrecincts: ['P-12'],
      recommendedSupportStatus: ['undecided'],
    })
    render(
      <CreateListFlow
        {...baseProps}
        step="name"
        savesDrafts
        onClose={onClose}
        resumeDraft={draftDetail(state)}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(updates[0]).toMatchObject({
      draftState: {
        recommendedPrecincts: ['P-12'],
        recommendedSupportStatus: ['undecided'],
      },
    })
  })

  it('names a something-else draft with the day it was started', async () => {
    const updates: unknown[] = []
    api.mock('PUT /v1/outreach/drafts/:id', ({ body }) => {
      updates.push(body)
      return { status: 200, data: createdDraft }
    })
    const onClose = vi.fn()
    const state = draftState({ purpose: 'custom', name: '' })
    render(
      <CreateListFlow
        {...baseProps}
        step="name"
        savesDrafts
        onClose={onClose}
        resumeDraft={{
          ...draftDetail(state),
          createdAt: new Date('2026-08-11T15:00:00'),
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(updates[0]).toMatchObject({ name: 'Door knocking list, Aug 11' })
  })

  it('reopens a hand-cut audience on its filters, not the list picker', async () => {
    const state = draftState({
      stage: 'who',
      savedListId: null,
      buildingList: true,
      filters: { audienceDemocrat: true },
    })
    render(
      <CreateListFlow
        {...baseProps}
        savesDrafts
        resumeDraft={draftDetail(state)}
      />,
    )

    expect(await screen.findByText('Filters')).toBeInTheDocument()
    expect(
      screen.queryByRole('combobox', { name: 'All lists' }),
    ).not.toBeInTheDocument()
  })

  it("keeps a reopened draft's tracker task on save and on the campaign", async () => {
    const updates: unknown[] = []
    api.mock('PUT /v1/outreach/drafts/:id', ({ body }) => {
      updates.push(body)
      return { status: 200, data: createdDraft }
    })
    const turfs: unknown[] = []
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      turfs.push(body)
      return { status: 200, data: savedTurf }
    })
    const state = draftState({ stage: 'draw' })
    render(
      <CreateListFlow
        {...baseProps}
        step="draw"
        savesDrafts
        resumeDraft={{ ...draftDetail(state), trackerTaskId: 'task-7' }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() => expect(turfs).toHaveLength(1))
    expect(turfs[0]).toMatchObject({ trackerTaskId: 'task-7' })
    for (const body of updates) {
      expect(body).toMatchObject({ trackerTaskId: 'task-7' })
    }
  })

  it('finishes the draft with the anchor turf it creates', async () => {
    const turfs: unknown[] = []
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      turfs.push(body)
      return { status: 200, data: savedTurf }
    })
    const state = draftState({ stage: 'draw' })
    render(
      <CreateListFlow
        {...baseProps}
        step="draw"
        savesDrafts
        resumeDraft={draftDetail(state)}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() => expect(turfs).toHaveLength(1))
    expect(turfs[0]).toMatchObject({
      voterFileFilterId: 21,
      campaignName: 'Saturday walk',
      talkingPoints: '• Say hello',
      sourceDraftOutreachId: 61,
    })
  })
})
