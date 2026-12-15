import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { api } from 'helpers/test-utils/api-mocking'
import {
  createP2pPhoneList,
  getP2pPhoneListBuildStatus,
} from 'helpers/createP2pPhoneList'
import { createOutreach } from 'helpers/createOutreach'
import type { TcrCompliance } from 'helpers/types'
import type { OutreachDetail } from '@goodparty_org/contracts'
import { SERVE_SMS_SURFACE, SmsFlow } from './SmsFlow'
import { serveSmsScheduledAt } from './ServeSmsScheduleStep'
import {
  SMS_GREETING_PREVIEW,
  SERVE_SMS_SAMPLE_FIRST_NAME,
} from './smsCompose.util'

// No test here is about hover, and the pointer move user-event makes before
// every click fires a round of hover events (and re-renders) for nothing.
let user: ReturnType<typeof userEvent.setup>
beforeEach(() => {
  user = userEvent.setup({ skipHover: true })
})

// The Serve send path: everything SmsFlow does BELOW compose when the
// surface is Serve. The assertions that matter most here are the negative
// ones — that no Peerly phone list is derived, that no campaignId and no
// scheduledLocalTime reach the create — because those are what prove the
// flow's early-return guards actually route instead of falling through into
// the live Win sequence.

// The gate has its own tests; here the flow's own path is under test, so the
// hook is the shared ungated stand-in.
// A paid flow saves its draft as it goes; these tests are about the send.
import {
  createOutreachDraft,
  updateOutreachDraft,
} from 'helpers/createOutreachDraft'
vi.mock('helpers/createOutreachDraft', () => ({
  createOutreachDraft: vi.fn(async () => ({
    draft: { id: 77 },
    conflictId: null,
  })),
  updateOutreachDraft: vi.fn(async () => ({ id: 77 })),
}))

vi.mock('../gate/useOutreachGate', async () => {
  const { useMockOutreachGate } =
    await import('../gate/testing/mockReactiveGate')
  return { useOutreachGate: useMockOutreachGate }
})

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

vi.mock('app/dashboard/shared/dictation/useDictationAppend', () => ({
  useDictationAppend: () => ({
    status: 'idle' as const,
    error: null,
    partialTranscript: '',
    active: false,
    busy: false,
    start: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
  }),
}))

// Untyped clientFetch helpers, so module-mocked rather than MSW-mocked.
// Mocked to SUCCEED on purpose: a Serve run that accidentally reached them
// would otherwise fail for the wrong reason, and the point is to assert they
// were never reached at all.
vi.mock('helpers/createP2pPhoneList', () => ({
  createP2pPhoneList: vi.fn(async () => ({
    ok: true,
    token: 'tok-1',
    buildId: 'build-1',
  })),
  getP2pPhoneListBuildStatus: vi.fn(async () => ({
    buildStatus: 'ready',
    phoneListId: 77,
    leadsLoaded: 1200,
    excludedOptedOutCount: 3,
    excludedDuplicatePhoneCount: 1,
  })),
}))

vi.mock('helpers/createOutreach', () => ({
  createOutreach: vi.fn(async () => ({ id: 55 })),
}))

const uploadFileToS3 = vi.fn(async () => 'https://assets.test/headshot.png')
vi.mock('@shared/utils/s3Upload', () => ({
  uploadFileToS3: (...args: unknown[]) => uploadFileToS3(...(args as [])),
}))

const createCheckoutSession = vi.fn(
  async (_type: string, _meta: Record<string, unknown>) => ({
    ok: true,
    // amount 0 keeps the review step on its free branch, which is the only
    // one that renders in jsdom (the paid card mounts real Stripe elements).
    // The checkout session is still created, which is what is under test.
    data: { id: 'cs_1', clientSecret: '', amount: 0 },
  }),
)
vi.mock('app/dashboard/purchase/utils/purchaseFetch.utils', () => ({
  createCheckoutSession: (type: string, meta: Record<string, unknown>) =>
    createCheckoutSession(type, meta),
  completeCheckoutSession: vi.fn(async () => ({ ok: true })),
  completeFreePurchase: vi.fn(async () => ({ ok: true })),
}))

// An elected official has no campaign row; a candidate does. Mutable so one
// file can prove both halves of "SERVE_TEXT on Serve, TEXT on Win".
const campaignState = vi.hoisted(() => ({
  campaign: null as Record<string, unknown> | null,
}))
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [campaignState.campaign, vi.fn()],
}))

// positionName is what the Serve identification sentence names the office
// from — deliberately carrying the " - District 3" suffix and the
// ungrammatical "City Council", so the test proves grammarizeOfficeName runs.
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({
    slug: 'eo-jane-doe',
    district: {},
    positionName: 'City Council - District 3',
  }),
}))
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [
    { id: 1, firstName: 'Jane', lastName: 'Doe' },
    vi.fn(),
    false,
  ],
}))

const TCR_FIXTURE = {
  id: 'tcr-1',
  ein: '84-3917265',
  postalAddress: '1 Main St, Austin, TX 78634',
  committeeName: 'Friends of Jane',
  candidateName: 'Jane Doe',
  websiteDomain: '',
  filingUrl: 'https://example.org/filing',
  phone: '15551234567',
  email: 'jane@example.org',
  createdAt: new Date(),
  updatedAt: new Date(),
  campaignId: 1,
} satisfies TcrCompliance

// Tuesday, so the first day the Serve calendar leaves open (+3 => Friday the
// 4th) stays inside the month and its day number addresses one cell.
const FROZEN_NOW = new Date('2026-09-01T12:00:00Z')

const WIN_DAY = /^Saturday, September 5(?!\d)/

let isElectedOfficial = true

const attachImage = async () => {
  const file = new File(['x'.repeat(100)], 'headshot.png', {
    type: 'image/png',
  })
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  await user.upload(input, file)
  // FileReader hands the image over a tick after upload resolves.
  await screen.findByRole('button', { name: 'Remove image' })
}

const openServeFlow = (
  extra: Partial<React.ComponentProps<typeof SmsFlow>> = {},
) => {
  const onScheduled = vi.fn().mockResolvedValue(undefined)
  render(
    <SmsFlow
      open
      onClose={vi.fn()}
      onScheduled={onScheduled}
      surface={SERVE_SMS_SURFACE}
      source="outreach_page"
      {...extra}
    />,
  )
  return { onScheduled }
}

// Drives purpose -> audience -> compose -> schedule -> review on Serve.
const runServeToReview = async () => {
  await user.click(await screen.findByText('Explain a recent decision'))
  await user.click(await screen.findByText('Choose a constituent list'))
  await user.click(await screen.findByText('Northside residents'))
  await user.click(
    await screen.findByRole('button', { name: /^Continue \(1,200\)$/ }),
  )
  await screen.findByText(/drafted body/)
  await attachImage()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
  )
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await user.click(
    await screen.findByRole('button', { name: /^Friday, September 4(?!\d)/ }),
  )
  await user.click(screen.getByRole('button', { name: 'Continue' }))
}

describe('SmsFlow serve send path', () => {
  beforeEach(() => {
    campaignState.campaign = null
    isElectedOfficial = true
    createCheckoutSession.mockClear()
    uploadFileToS3.mockClear()
    vi.mocked(createP2pPhoneList).mockClear()
    vi.mocked(getP2pPhoneListBuildStatus).mockClear()
    vi.mocked(createOutreach).mockClear()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FROZEN_NOW)

    api.mock('GET /v1/voters/voter-file/filters', {
      status: 200,
      data: [{ id: 41, name: 'Northside residents' }],
    })
    api.mock('GET /v1/contacts/list-detail', {
      status: 200,
      data: {
        demographics: { people: 1500, avgAge: null, avgIncome: null },
        reachability: {
          sms: 1200,
          robocall: null,
          phoneBanking: null,
          doorKnocking: null,
          email: 0,
          polls: null,
        },
        outreachHistory: [],
      },
    })
    api.mock('GET /v1/elected-office/current', () =>
      isElectedOfficial
        ? {
            status: 200,
            data: {
              id: 'eo-1',
              swornInDate: null,
              electedDate: null,
              termStartDate: null,
              termEndDate: null,
              termLengthDays: null,
              isActive: true,
              party: null,
              pledgedAt: null,
              onboardingCompletedAt: null,
              selfReported: true,
              onboardingStep: null,
              campaignId: null,
            },
          }
        : { status: 404, data: { message: 'No elected office' } },
    )
    api.mock('GET /v1/contacts/precincts', {
      status: 200,
      data: { options: [], truncated: false },
    })
    api.mock('GET /v1/outreach', { status: 200, data: [] })
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [],
    })
    api.mock('POST /v1/outreach/serve/sms/draft', {
      status: 200,
      data: { draft: 'drafted body' },
    })
    api.mock('POST /v1/outreach/sms/draft', {
      status: 200,
      data: { draft: 'drafted body' },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('never derives a Peerly phone list and never uses the win create', async () => {
    const bodies: Record<string, unknown>[] = []
    api.mock('POST /v1/outreach/serve/sms', ({ body }) => {
      bodies.push(body as unknown as Record<string, unknown>)
      return {
        status: 200,
        data: {
          outreachId: 91,
          recipientCount: 1180,
          excludedOptedOutCount: 15,
          excludedDuplicateCount: 5,
        },
      }
    })
    openServeFlow()
    await runServeToReview()

    await waitFor(() => expect(bodies).toHaveLength(1))

    // The assertion the guards exist for. A Serve send has no Peerly
    // identity to send under, so the phone-list derivation must never run —
    // on the audience step, on the name step, or anywhere else.
    expect(createP2pPhoneList).not.toHaveBeenCalled()
    expect(getP2pPhoneListBuildStatus).not.toHaveBeenCalled()
    // Win's campaign-scoped draft create likewise.
    expect(createOutreach).not.toHaveBeenCalled()
  })

  it('creates through the serve endpoint with no campaignId and no send time', async () => {
    const bodies: Record<string, unknown>[] = []
    api.mock('POST /v1/outreach/serve/sms', ({ body }) => {
      bodies.push(body as unknown as Record<string, unknown>)
      return {
        status: 200,
        data: {
          outreachId: 91,
          recipientCount: 1180,
          excludedOptedOutCount: 15,
          excludedDuplicateCount: 5,
        },
      }
    })
    openServeFlow()
    await runServeToReview()

    await waitFor(() => expect(bodies).toHaveLength(1))
    const body = bodies[0]!

    expect(body).toMatchObject({
      // A calendar day. The send hour is fixed at 11am local, so it is not
      // the client's to send.
      scheduledLocalDate: '2026-09-04',
      voterFileFilterId: 41,
      imageUrl: 'https://assets.test/headshot.png',
    })
    expect(body.message).toContain('{{first_name}}')
    expect(body.message).toContain('Reply STOP to opt out.')
    // Nobody edited the AI's draft, so it is stored as the message.
    expect(body.aiDraft).toBe(body.message)
    expect(body.name).toEqual(expect.stringContaining('Northside residents'))

    // The two Win-only fields, named explicitly: a Serve org has no campaign
    // row, and the 11am send hour is a constant rather than a choice.
    expect(body).not.toHaveProperty('campaignId')
    expect(body).not.toHaveProperty('scheduledLocalTime')
    expect(body).not.toHaveProperty('phoneListId')

    // Server-derived counts, not client ones: the pay step quotes what the
    // create came back with.
    expect(await screen.findByText('1,180')).toBeInTheDocument()
    expect(await screen.findByText('15')).toBeInTheDocument()
  })

  it("saves an office's text as a draft and names it on the send", async () => {
    vi.mocked(createOutreachDraft).mockClear()
    const bodies: Record<string, unknown>[] = []
    api.mock('POST /v1/outreach/serve/sms', ({ body }) => {
      bodies.push(body as unknown as Record<string, unknown>)
      return {
        status: 200,
        data: {
          outreachId: 91,
          recipientCount: 1180,
          excludedOptedOutCount: 15,
          excludedDuplicateCount: 5,
        },
      }
    })
    openServeFlow()
    await runServeToReview()

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(vi.mocked(createOutreachDraft).mock.calls[0]?.[0]).toMatchObject({
      outreachType: 'text',
      voterFileFilterId: 41,
    })
    expect(
      vi.mocked(createOutreachDraft).mock.calls[0]?.[0],
    ).not.toHaveProperty('trackerTaskId')
    expect(bodies[0]).toMatchObject({ sourceDraftOutreachId: 77 })
  })

  it("keeps a reopened draft's send at the office's fixed hour", async () => {
    vi.mocked(updateOutreachDraft).mockClear()
    const planned = serveSmsScheduledAt(new Date(2026, 8, 4))
    openServeFlow({
      resumeDraft: {
        id: 77,
        outreachType: 'text',
        status: 'draft',
        name: 'Northside residents',
        script:
          'Hi {{first_name}}, the park opens Saturday. Reply STOP to opt out.',
        voterFileFilterId: 41,
        plannedSendAt: planned,
      } as unknown as OutreachDetail,
    })
    await screen.findByRole('button', { name: /^Friday, September 4(?!\d)/ })

    await user.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(updateOutreachDraft).toHaveBeenCalled())
    const saved = vi.mocked(updateOutreachDraft).mock.calls.at(-1)?.[1] as {
      plannedSendAt?: Date
    }
    expect(saved.plannedSendAt?.getTime()).toBe(planned.getTime())
  })

  // A report back card opens on its own purpose with its message written.
  // The create marks the send as a report back, and nothing asks the people
  // already asked to join the panel.
  it('creates a report back on the send it answers, never asking to join', async () => {
    vi.mocked(createOutreachDraft).mockClear()
    const bodies: Record<string, unknown>[] = []
    api.mock('POST /v1/outreach/serve/sms', ({ body }) => {
      bodies.push(body as unknown as Record<string, unknown>)
      return {
        status: 200,
        data: {
          outreachId: 92,
          recipientCount: 236,
          excludedOptedOutCount: 0,
          excludedDuplicateCount: 0,
        },
      }
    })
    openServeFlow({
      initialPurpose: 'report_back',
      initialScript:
        'this is Jane, your City Council Member. Thanks for answering. Most of you named parking near the school.',
      preselectedListId: 41,
      reportBackForOutreachId: 77,
      proposalLink: { proposalKey: '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7' },
    })
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(1,200\)$/ }),
    )
    await screen.findByText(/Most of you named parking/)
    expect(screen.queryByText(/Reply JOIN/)).toBeNull()
    expect(
      screen.queryByRole('checkbox', { name: /join your civic panel/i }),
    ).toBeNull()
    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('button', { name: /^Friday, September 4(?!\d)/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({
      reportBackForOutreachId: 77,
      voterFileFilterId: 41,
      proposalKey: '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7',
    })
    expect(bodies[0]?.message).not.toContain('Reply JOIN')
    expect(bodies[0]?.name).toEqual(expect.stringContaining('Northside'))
    // A report back is written from its card, never kept as a draft.
    expect(createOutreachDraft).not.toHaveBeenCalled()
    expect(bodies[0]).not.toHaveProperty('sourceDraftOutreachId')
  })

  // The calendar opens a day later for round 2, as the create requires. A
  // priority's text ends on the residents' calls to action together: its
  // reply line, then the opt-out directly under it, with no civic panel line.
  it("carries a round 2 card's size onto the create", async () => {
    const bodies: Record<string, unknown>[] = []
    api.mock('POST /v1/outreach/serve/sms', ({ body }) => {
      bodies.push(body as unknown as Record<string, unknown>)
      return {
        status: 200,
        data: {
          outreachId: 93,
          recipientCount: 300,
          excludedOptedOutCount: 0,
          excludedDuplicateCount: 0,
        },
      }
    })
    openServeFlow({
      initialScript:
        'this is Jane, your City Council Member. Is parking near the school the problem to fix first? Reply YES or NO.',
      preselectedListId: 41,
      roundTwoSize: 300,
      proposalLink: {
        proposalKey: '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7',
        priorityId: 'priority-1',
      },
    })
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(1,200\)$/ }),
    )
    await screen.findByText(/parking near the school/)
    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(
      await screen.findByRole('button', { name: /^Monday, September 7(?!\d)/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(vi.mocked(createOutreachDraft).mock.calls.at(-1)?.[0]).toMatchObject(
      {
        outreachType: 'text',
        proposalKey: '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7',
        draftState: {
          channel: 'text',
          priorityId: 'priority-1',
          roundTwoSize: 300,
        },
      },
    )
    expect(bodies[0]).toMatchObject({
      roundTwoSize: 300,
      voterFileFilterId: 41,
      sourceDraftOutreachId: 77,
    })
    expect(bodies[0]).not.toHaveProperty('priorityId')
    expect(bodies[0]).not.toHaveProperty('proposalKey')
    expect(bodies[0]?.message).toMatch(
      /first\? Reply YES or NO\.\nReply STOP to opt out\.$/,
    )
    expect(bodies[0]?.message).not.toContain('Reply JOIN')
  })

  // The one screen that promises a preview used to show the raw merge
  // token. It now reads like the text a constituent receives — and the
  // create payload still carries the token, which is what fulfilment
  // merges against.
  it('previews with a stand-in name while the sent script keeps the token', async () => {
    const bodies: Record<string, unknown>[] = []
    api.mock('POST /v1/outreach/serve/sms', ({ body }) => {
      bodies.push(body as unknown as Record<string, unknown>)
      return {
        status: 200,
        data: {
          outreachId: 91,
          recipientCount: 1180,
          excludedOptedOutCount: 0,
          excludedDuplicateCount: 0,
        },
      }
    })
    openServeFlow()
    await runServeToReview()

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]!.message).toContain('{{first_name}}')

    await user.click(
      await screen.findByRole('button', { name: 'Preview message' }),
    )
    expect(
      await screen.findByText(`Hello ${SERVE_SMS_SAMPLE_FIRST_NAME},`, {
        exact: false,
      }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/\{\{first_name\}\}/)).toBeNull()
    expect(screen.getByText(SMS_GREETING_PREVIEW.caption)).toBeInTheDocument()

    // Display-only: nothing re-sent, and the payload above is unchanged.
    expect(bodies).toHaveLength(1)
  })

  // The tracker origin is the join key between a campaign-tracker task and
  // the outreach it produced. Serve has no tracker deep link into SMS yet, so
  // nothing exercises this in the app — which is exactly why it needs a test:
  // the prop existed on SmsFlow and simply was not threaded into the Serve
  // hook, and that is invisible until the hub wires one up.
  it('carries a tracker origin onto the Serve campaign created event', async () => {
    api.mock('POST /v1/outreach/serve/sms', {
      status: 200,
      data: {
        outreachId: 91,
        recipientCount: 1180,
        excludedOptedOutCount: 0,
        excludedDuplicateCount: 0,
      },
    })
    // The module-level mock accumulates across this file's tests.
    vi.mocked(trackEvent).mockClear()
    openServeFlow({ tracker: { trackerTaskId: 'task_42', phase: 'gotv' } })
    await runServeToReview()

    await waitFor(() =>
      expect(
        vi
          .mocked(trackEvent)
          .mock.calls.filter(
            ([name]) => name === EVENTS.Dashboard.VoterContact.CampaignCreated,
          ),
      ).toHaveLength(1),
    )
    const [, props] = vi
      .mocked(trackEvent)
      .mock.calls.find(
        ([name]) => name === EVENTS.Dashboard.VoterContact.CampaignCreated,
      )!
    // Both halves or neither — a phase with no task names nothing joinable.
    expect(props).toMatchObject({
      medium: 'text',
      product: 'serve',
      trackerTaskId: 'task_42',
      phase: 'gotv',
      audienceSource: 'savedList',
    })
  })

  // CaS counts sends to a civic panel off this, so it cannot be the
  // hardcoded `savedList` Serve used to send.
  it('reports a panel-only list as civicPanel on the campaign created event', async () => {
    api.mock('GET /v1/voters/voter-file/filters', {
      status: 200,
      data: [{ id: 41, name: 'Northside residents', civicPanelMember: true }],
    })
    api.mock('POST /v1/outreach/serve/sms', {
      status: 200,
      data: {
        outreachId: 91,
        recipientCount: 1180,
        excludedOptedOutCount: 0,
        excludedDuplicateCount: 0,
      },
    })
    vi.mocked(trackEvent).mockClear()
    openServeFlow()
    await runServeToReview()

    await waitFor(() =>
      expect(
        vi
          .mocked(trackEvent)
          .mock.calls.find(
            ([name]) => name === EVENTS.Dashboard.VoterContact.CampaignCreated,
          ),
      ).toBeDefined(),
    )
    const [, props] = vi
      .mocked(trackEvent)
      .mock.calls.find(
        ([name]) => name === EVENTS.Dashboard.VoterContact.CampaignCreated,
      )!
    expect(props).toMatchObject({
      product: 'serve',
      audienceSource: 'civicPanel',
    })
  })

  it('checks out as SERVE_TEXT', async () => {
    api.mock('POST /v1/outreach/serve/sms', {
      status: 200,
      data: {
        outreachId: 91,
        recipientCount: 1180,
        excludedOptedOutCount: 0,
        excludedDuplicateCount: 0,
      },
    })
    openServeFlow()
    await runServeToReview()

    await waitFor(() => expect(createCheckoutSession).toHaveBeenCalled())
    expect(createCheckoutSession).toHaveBeenCalledWith(
      'SERVE_TEXT',
      expect.objectContaining({
        outreachId: 91,
        contactCount: 1180,
        outreachType: 'text',
        campaignId: undefined,
      }),
    )
  })

  it('surfaces a failed create instead of stranding the pay step', async () => {
    api.mock('POST /v1/outreach/serve/sms', {
      status: 500,
      data: { message: 'boom' },
    })
    openServeFlow()
    await runServeToReview()

    expect(
      await screen.findByText(
        /We couldn.t set up your purchase\. Go back a step and try again\./,
      ),
    ).toBeInTheDocument()
    // No checkout session is opened for a send that was never persisted.
    expect(createCheckoutSession).not.toHaveBeenCalled()
  })

  it('identifies the official by the office they hold, grammarized', async () => {
    openServeFlow()

    await user.click(await screen.findByText('Explain a recent decision'))
    await user.click(await screen.findByText('Choose a constituent list'))
    await user.click(await screen.findByText('Northside residents'))
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(1,200\)$/ }),
    )

    // "City Council - District 3" -> "City Council Member": the district
    // suffix is dropped and the noun is made a person, by polls' own
    // grammarizeOfficeName rather than by anything re-derived here.
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(/this is Jane Doe, your City Council Member\./),
    )
    expect(
      screen.getByRole('textbox', { name: 'Message body' }),
    ).not.toHaveTextContent(/candidate for|District 3/)

    // A second tone, to prove the wiring is tone-keyed and not a constant.
    // (All four are pinned in smsCompose.util.test.ts.)
    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(/Jane Doe here, your City Council Member\./),
    )
  })

  // The official asked to be named in full every time, so a carried-in body
  // with a sender placeholder opens on the full-name intro, not "Jane".
  it('opens a carried-in placeholder body on the full name', async () => {
    openServeFlow({
      initialPurpose: 'report_back',
      initialScript:
        'Hi, this is [Your Name] from the City. Thanks for answering.',
      preselectedListId: 41,
      reportBackForOutreachId: 77,
    })
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(1,200\)$/ }),
    )
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(
        /this is Jane Doe, your City Council Member\. Thanks for answering\./,
      ),
    )
    expect(
      screen.getByRole('textbox', { name: 'Message body' }),
    ).not.toHaveTextContent(/\[Your Name\]/)
  })
})

// The other half of the checkout assertion, in the same file so the two
// cannot drift apart. Everything below compose on Win is untouched by this
// change; this pins the one line that had to learn a second value.
describe('SmsFlow win send path (unchanged)', () => {
  beforeEach(() => {
    campaignState.campaign = {
      id: 9,
      isPro: true,
      hasFreeTextsOffer: false,
      ownerName: 'Jane Doe',
      details: { normalizedOffice: 'City Council' },
    }
    isElectedOfficial = false
    createCheckoutSession.mockClear()
    vi.mocked(createP2pPhoneList).mockClear()
    vi.mocked(createOutreach).mockClear()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FROZEN_NOW)

    api.mock('GET /v1/voters/voter-file/filters', {
      status: 200,
      data: [{ id: 41, name: 'Likely voters' }],
    })
    api.mock('GET /v1/contacts/list-detail', {
      status: 200,
      data: {
        demographics: { people: 1500, avgAge: null, avgIncome: null },
        reachability: {
          sms: 1200,
          robocall: null,
          phoneBanking: null,
          doorKnocking: null,
          email: 0,
          polls: null,
        },
        outreachHistory: [],
      },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    api.mock('GET /v1/contacts/precincts', {
      status: 200,
      data: { options: [], truncated: false },
    })
    api.mock('GET /v1/outreach', { status: 200, data: [] })
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [],
    })
    api.mock('POST /v1/outreach/sms/draft', {
      status: 200,
      data: { draft: 'drafted body' },
    })
    api.mock('POST /v1/p2p/phone-list/count', {
      status: 200,
      data: { count: 1200 },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('still derives a phone list, creates via createOutreach, and checks out as TEXT', async () => {
    render(
      <SmsFlow
        source="outreach_page"
        open
        onClose={vi.fn()}
        onScheduled={vi.fn().mockResolvedValue(undefined)}
        tcrCompliance={TCR_FIXTURE}
      />,
    )

    await user.click(await screen.findByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await screen.findByText(/Message 1,200 voters/)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Continue$/ })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: /^Continue$/ }))

    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(/this is Jane Doe, candidate for City Council\./),
    )
    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(screen.getByText('Pick a date'))
    await user.click(await screen.findByRole('button', { name: WIN_DAY }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(createCheckoutSession).toHaveBeenCalled())
    expect(createP2pPhoneList).toHaveBeenCalled()
    expect(createOutreach).toHaveBeenCalledWith(
      expect.objectContaining({ campaignId: 9, scheduledLocalTime: '10:00' }),
      expect.anything(),
      expect.any(Function),
    )
    expect(createCheckoutSession).toHaveBeenCalledWith(
      'TEXT',
      expect.objectContaining({ outreachType: 'p2p', campaignId: 9 }),
    )
  })
})
