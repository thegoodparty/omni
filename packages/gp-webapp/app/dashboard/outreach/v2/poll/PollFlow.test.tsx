import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { delay, http, HttpResponse } from 'msw'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api, mswServer } from 'helpers/test-utils/api-mocking'
import type { OutreachDetail } from '@goodparty_org/contracts'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { composePollMessage } from './pollCompose.util'
import { PollFlow } from './PollFlow'

// No test here is about hover, and the pointer move user-event makes before
// every click fires a round of hover events (and re-renders) for nothing.
let user: ReturnType<typeof userEvent.setup>
beforeEach(() => {
  user = userEvent.setup({ skipHover: true })
})

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

// The question field is a TokenField: its text lives in the editor TipTap
// hangs on the textbox, not in a `value`.
const questionEditor = () =>
  (
    screen.getByRole('textbox', { name: 'Poll question' }) as HTMLElement & {
      editor: Editor
    }
  ).editor
const questionText = () => questionEditor().getText({ blockSeparator: '\n' })
const typeQuestion = (text: string) =>
  act(() => {
    questionEditor().commands.setContent(text)
  })

const analyzeBias = (
  biasSpans: { start: number; end: number; reason: string }[],
) =>
  http.post('*/v1/polls/analyze-bias', () =>
    HttpResponse.json(
      {
        bias_spans: biasSpans,
        grammar_spans: [],
        rewritten_text: 'How do you feel about road repairs?',
      },
      { status: 201 },
    ),
  )

const createCheckoutSession = vi.fn(
  async (_type: string, _meta: Record<string, unknown>) => ({
    ok: true,
    // amount 0 keeps review on its free branch, the only one that renders in
    // jsdom (the paid card mounts real Stripe elements).
    data: { id: 'cs_1', clientSecret: '', amount: 0 },
  }),
)
vi.mock('app/dashboard/purchase/utils/purchaseFetch.utils', () => ({
  createCheckoutSession: (type: string, meta: Record<string, unknown>) =>
    createCheckoutSession(type, meta),
  completeCheckoutSession: vi.fn(async () => ({ ok: true })),
  completeFreePurchase: vi.fn(async () => ({ ok: true })),
}))

vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [null, vi.fn()],
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({
    slug: 'eo-jane-doe',
    district: {},
    positionName: 'City Council',
  }),
}))
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [
    { id: 1, firstName: 'Jane', lastName: 'Doe' },
    vi.fn(),
    false,
  ],
}))

// Tuesday, so Friday the 4th is the first open day inside the month.
const FROZEN_NOW = new Date('2026-09-01T12:00:00Z')

const draftBodies: Record<string, unknown>[] = []
const createBodies: Record<string, unknown>[] = []

const openFlow = () => {
  const onScheduled = vi.fn().mockResolvedValue(undefined)
  render(<PollFlow open onClose={vi.fn()} onScheduled={onScheduled} />)
  return { onScheduled }
}

const pickTopic = async (label: string) =>
  user.click(await screen.findByText(label))

const throughQuestion = async () => {
  await screen.findByRole('textbox', { name: 'Poll question' })
  await waitFor(() => expect(questionText()).not.toBe(''))
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await user.click(
    await screen.findByRole('button', { name: /^Friday, September 4(?!\d)/ }),
  )
  await user.click(screen.getByRole('button', { name: 'Continue' }))
}

describe('PollFlow', () => {
  beforeEach(() => {
    draftBodies.length = 0
    createBodies.length = 0
    createCheckoutSession.mockClear()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FROZEN_NOW)
    mswServer.use(analyzeBias([]))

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
    api.mock('GET /v1/contacts/stats', {
      status: 200,
      data: {
        districtId: 'd1',
        updatedAt: '2026-09-01T00:00:00Z',
        totalConstituents: 12000,
        totalConstituentsWithCellPhone: 10000,
        districtPopulation: null,
        buckets: {
          age: [],
          homeowner: [],
          education: [],
          presenceOfChildren: [],
          estimatedIncomeRange: [],
        },
      },
    })
    api.mock('GET /v1/elected-office/current', {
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
    })
    api.mock('GET /v1/contacts/precincts', {
      status: 200,
      data: { options: [], truncated: false },
    })
    api.mock('POST /v1/outreach/serve/poll/draft', ({ body }) => {
      draftBodies.push(body as unknown as Record<string, unknown>)
      return {
        status: 200,
        data: { question: 'How safe do you feel in your neighborhood?' },
      }
    })
    api.mock('POST /v1/outreach/serve/poll', ({ body }) => {
      createBodies.push(body as unknown as Record<string, unknown>)
      return {
        status: 200,
        data: { outreachId: 91, recipientCount: 2700, amountCents: 9450 },
      }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('drafts from the topic with the default tone and shows the question', async () => {
    openFlow()
    await pickTopic('Public safety')

    await user.click(await screen.findByRole('button', { name: /^Continue/ }))

    await screen.findByRole('textbox', { name: 'Poll question' })
    await waitFor(() =>
      expect(questionText()).toBe('How safe do you feel in your neighborhood?'),
    )
    expect(draftBodies).toEqual([{ topic: 'public_safety', tone: 'Neutral' }])
  })

  it('redrafts from the current question when the tone changes', async () => {
    openFlow()
    await pickTopic('Public safety')
    await user.click(await screen.findByRole('button', { name: /^Continue/ }))
    await screen.findByRole('textbox', { name: 'Poll question' })
    await waitFor(() => expect(questionText()).toMatch(/How safe/))

    await user.click(screen.getByRole('radio', { name: 'Warm' }))

    await waitFor(() => expect(draftBodies).toHaveLength(2))
    expect(draftBodies[1]).toEqual({
      topic: 'public_safety',
      tone: 'Warm',
      currentDraft: 'How safe do you feel in your neighborhood?',
    })
  })

  it("does not offer the previous topic's question as Undo on a new topic", async () => {
    api.mock('POST /v1/outreach/serve/poll/draft', ({ body }) => ({
      status: 200,
      data: {
        question:
          (body as { topic: string }).topic === 'housing'
            ? 'How affordable is housing where you live?'
            : 'How safe do you feel in your neighborhood?',
      },
    }))
    openFlow()
    await pickTopic('Public safety')
    await user.click(await screen.findByRole('button', { name: /^Continue/ }))
    await screen.findByRole('textbox', { name: 'Poll question' })
    await waitFor(() => expect(questionText()).toMatch(/How safe/))

    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(await screen.findByRole('button', { name: 'Back' }))
    await pickTopic('Housing')
    await user.click(await screen.findByRole('button', { name: /^Continue/ }))
    await screen.findByRole('textbox', { name: 'Poll question' })
    await waitFor(() => expect(questionText()).toMatch(/affordable/))

    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('offers Undo after Regenerate replaces the drafted question', async () => {
    let drafts = 0
    api.mock('POST /v1/outreach/serve/poll/draft', () => {
      drafts += 1
      return {
        status: 200,
        data: {
          question:
            drafts === 1
              ? 'How safe do you feel in your neighborhood?'
              : 'What would make your street feel safer?',
        },
      }
    })
    openFlow()
    await pickTopic('Public safety')
    await user.click(await screen.findByRole('button', { name: /^Continue/ }))
    await screen.findByRole('textbox', { name: 'Poll question' })
    await waitFor(() => expect(questionText()).toMatch(/How safe/))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Regenerate' }))
    await waitFor(() => expect(questionText()).toMatch(/street/))
    await user.click(screen.getByRole('button', { name: 'Undo' }))

    expect(questionText()).toBe('How safe do you feel in your neighborhood?')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('previews the greeting with a name, titles the step as a question, and suggests for the audience', async () => {
    openFlow()
    await pickTopic('Public safety')
    await user.click(await screen.findByRole('button', { name: /^Continue/ }))
    await screen.findByRole('textbox', { name: 'Poll question' })
    await waitFor(() => expect(questionText()).toMatch(/How safe/))

    expect(
      screen.getAllByText('What do you want to say?').length,
    ).toBeGreaterThan(0)
    expect(screen.getByText(/^Hi Sam, this is Jane Doe/)).toBeInTheDocument()
    expect(screen.queryByText(/first_name/)).toBeNull()
    expect(
      screen.getByText('Suggested for Random sample of constituents'),
    ).toBeInTheDocument()
    for (const tone of ['Neutral', 'Warm', 'Direct', 'Friendly']) {
      expect(
        screen.getByRole('radio', { name: tone }).querySelector('svg'),
      ).not.toBeNull()
    }
  })

  it('suggests nothing for a question the official writes themselves', async () => {
    openFlow()
    await pickTopic('Write my own')
    await user.click(await screen.findByRole('button', { name: /^Continue/ }))
    await screen.findByText('Your question')

    expect(screen.queryByText(/^Suggested for/)).toBeNull()
  })

  it('asks a question on the review step and keeps campaign out of the poll copy', async () => {
    openFlow()
    await pickTopic('Public safety')
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(2,767\)$/ }),
    )
    await throughQuestion()

    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: 'Ready to send your poll?',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Review your poll details and schedule your send.'),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('button', { name: 'Schedule poll' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/campaign/i)).toBeNull()
  })

  it('creates the poll for a sample audience', async () => {
    openFlow()
    await pickTopic('Public safety')
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(2,767\)$/ }),
    )
    await throughQuestion()

    await waitFor(() => expect(createBodies).toHaveLength(1))
    expect(createBodies[0]).toEqual({
      topic: 'public_safety',
      tone: 'Neutral',
      question: 'How safe do you feel in your neighborhood?',
      audience: { kind: 'sample', size: 2767 },
      scheduledLocalDate: '2026-09-04',
      biasOverridden: false,
    })
    await waitFor(() =>
      expect(createCheckoutSession).toHaveBeenCalledWith(
        'SERVE_TEXT',
        expect.objectContaining({ outreachId: 91 }),
      ),
    )
  })

  it('creates against a saved list when one is picked', async () => {
    openFlow()
    await pickTopic('Housing')
    await user.click(await screen.findByText('Choose a constituent list'))
    await user.click(await screen.findByText('Northside residents'))
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(1,200\)$/ }),
    )
    await throughQuestion()

    await waitFor(() => expect(createBodies).toHaveLength(1))
    expect(createBodies[0]).toMatchObject({
      topic: 'housing',
      audience: { kind: 'list', voterFileFilterId: 41 },
    })
  })

  it('copies a sent poll onto its list with its question, drafting nothing', async () => {
    render(
      <PollFlow
        open
        onClose={vi.fn()}
        onScheduled={vi.fn().mockResolvedValue(undefined)}
        source="duplicate"
        duplicateOf={{
          message: composePollMessage(
            'Should Main St. be repaved?',
            'Jane Q. Doe',
            'Mayor of Washington, D.C.',
          ),
          question: 'Should Main St. be repaved?',
          listId: 41,
        }}
      />,
    )

    await user.click(
      await screen.findByRole('button', { name: /^Continue \(1,200\)$/ }),
    )
    await screen.findByRole('textbox', { name: 'Poll question' })
    expect(questionText()).toBe('Should Main St. be repaved?')
    await throughQuestion()

    await waitFor(() => expect(createBodies).toHaveLength(1))
    expect(createBodies[0]).toMatchObject({
      topic: 'custom',
      question: 'Should Main St. be repaved?',
      audience: { kind: 'list', voterFileFilterId: 41 },
    })
    expect(draftBodies).toHaveLength(0)
  })

  it('writes a fresh poll after the flow is closed and reopened', async () => {
    const onScheduled = vi.fn().mockResolvedValue(undefined)
    const { rerender } = render(
      <PollFlow open onClose={vi.fn()} onScheduled={onScheduled} />,
    )
    await pickTopic('Public safety')
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(2,767\)$/ }),
    )
    await throughQuestion()
    await waitFor(() => expect(createBodies).toHaveLength(1))

    rerender(
      <PollFlow open={false} onClose={vi.fn()} onScheduled={onScheduled} />,
    )
    rerender(<PollFlow open onClose={vi.fn()} onScheduled={onScheduled} />)

    await pickTopic('Housing')
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(2,767\)$/ }),
    )
    await throughQuestion()

    await waitFor(() => expect(createBodies).toHaveLength(2))
    expect(createBodies[1]).toMatchObject({ topic: 'housing' })
  })

  it('does not count trailing whitespace against the question limit', async () => {
    openFlow()
    await pickTopic('Write my own')
    await user.click(await screen.findByRole('button', { name: /^Continue/ }))
    await screen.findByRole('textbox', { name: 'Poll question' })
    await typeQuestion(`${'a'.repeat(480)} `)

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByRole('button', { name: /^Friday, September 4(?!\d)/ }),
    ).toBeInTheDocument()
  })

  it('never runs two creates at once when Back and Continue race a slow create', async () => {
    let release: () => void = () => undefined
    let inFlight = 0
    let maxInFlight = 0
    api.mock('POST /v1/outreach/serve/poll', async ({ body }) => {
      createBodies.push(body as unknown as Record<string, unknown>)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      if (createBodies.length === 1) {
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      inFlight -= 1
      return {
        status: 200,
        data: {
          outreachId: 90 + createBodies.length,
          recipientCount: 2700,
          amountCents: 9450,
        },
      }
    })
    openFlow()
    await pickTopic('Public safety')
    await user.click(
      await screen.findByRole('button', { name: /^Continue \(2,767\)$/ }),
    )
    await throughQuestion()
    await waitFor(() => expect(createBodies).toHaveLength(1))

    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(await screen.findByRole('button', { name: 'Continue' }))
    release()

    await waitFor(() => expect(createBodies).toHaveLength(2))
    expect(maxInFlight).toBe(1)
  })

  describe('drafts', () => {
    const draftRow = (
      overrides: Partial<OutreachDetail> = {},
    ): OutreachDetail =>
      ({
        id: 55,
        createdAt: new Date('2026-08-28T00:00:00Z'),
        updatedAt: new Date('2026-08-28T00:00:00Z'),
        campaignId: null,
        outreachType: 'poll',
        projectId: null,
        name: 'Public safety poll',
        status: 'draft',
        error: null,
        audienceRequest: null,
        script: 'Do you feel safe walking at night?',
        message: null,
        date: null,
        imageUrl: null,
        voterFileFilterId: null,
        doorKnockingRouteId: null,
        phoneListId: null,
        identityId: null,
        didState: null,
        didNpaSubset: [],
        title: null,
        textCount: null,
        billableTextCount: null,
        campaignPlanDueDate: null,
        organizationSlug: 'eo-jane-doe',
        archivedAt: null,
        draftState: {
          channel: 'poll',
          step: 'schedule',
          topic: 'public_safety',
          tone: 'Neutral',
          drafted: true,
          question: 'Do you feel safe walking at night?',
          audience: { kind: 'sample', size: 2767 },
          scheduledLocalDate: '2026-09-04',
        },
        ...overrides,
      }) as OutreachDetail

    const draftCreates: Record<string, unknown>[] = []
    const draftUpdates: Record<string, unknown>[] = []
    beforeEach(() => {
      draftCreates.length = 0
      draftUpdates.length = 0
      api.mock('POST /v1/outreach/serve/drafts', ({ body }) => {
        draftCreates.push(body as unknown as Record<string, unknown>)
        return { status: 200, data: draftRow() }
      })
      api.mock('PUT /v1/outreach/serve/drafts/:id', ({ body }) => {
        draftUpdates.push(body as unknown as Record<string, unknown>)
        return { status: 200, data: draftRow() }
      })
    })

    const openDraftingFlow = (
      props: Partial<Parameters<typeof PollFlow>[0]> = {},
    ) => {
      const onClose = vi.fn()
      const onDraftSaved = vi.fn()
      render(
        <PollFlow
          open
          onClose={onClose}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          onDraftSaved={onDraftSaved}
          savesDrafts
          {...props}
        />,
      )
      return { onClose, onDraftSaved }
    }

    it('saves from the question step on and links the draft to the poll', async () => {
      openDraftingFlow()
      await pickTopic('Public safety')
      await user.click(
        await screen.findByRole('button', { name: /^Continue \(2,767\)$/ }),
      )
      expect(draftCreates).toHaveLength(0)
      await throughQuestion()

      await waitFor(() => expect(createBodies).toHaveLength(1))
      expect(draftCreates[0]).toMatchObject({
        outreachType: 'poll',
        name: 'Public safety poll',
        plannedRecipientCount: 2767,
        draftState: {
          channel: 'poll',
          step: 'schedule',
          topic: 'public_safety',
          question: 'How safe do you feel in your neighborhood?',
          audience: { kind: 'sample', size: 2767 },
        },
      })
      expect(draftUpdates[0]).toMatchObject({
        draftState: { scheduledLocalDate: '2026-09-04' },
      })
      expect(createBodies[0]).toMatchObject({ sourceDraftOutreachId: 55 })
    })

    it('keeps the draft on Exit', async () => {
      const { onClose, onDraftSaved } = openDraftingFlow()
      await pickTopic('Public safety')
      await user.click(
        await screen.findByRole('button', { name: /^Continue \(2,767\)$/ }),
      )
      await screen.findByRole('textbox', { name: 'Poll question' })
      await waitFor(() => expect(questionText()).not.toBe(''))
      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(draftCreates[0]).toMatchObject({
        draftState: { step: 'question' },
      })
      expect(onDraftSaved).toHaveBeenCalled()
      expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument()
    })

    it('saves nothing on Exit before the question step', async () => {
      const { onClose } = openDraftingFlow()
      await pickTopic('Public safety')
      await screen.findByRole('button', { name: /^Continue \(2,767\)$/ })
      // The question drafts in the background while the audience shows.
      await waitFor(() => expect(draftBodies).toHaveLength(1))
      await new Promise((resolve) => setTimeout(resolve, 50))
      await user.click(screen.getByRole('button', { name: /Exit/ }))

      expect(await screen.findByText('Discard changes?')).toBeInTheDocument()
      expect(draftCreates).toHaveLength(0)
      expect(onClose).not.toHaveBeenCalled()
    })

    it("keeps a reopened draft's send at the fixed hour", async () => {
      openDraftingFlow({ resumeDraft: draftRow() })
      await screen.findByRole('button', {
        name: /^Friday, September 4(?!\d)/,
      })
      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(draftUpdates).toHaveLength(1))
      const planned = new Date(draftUpdates[0]?.plannedSendAt as string)
      expect(planned.getHours()).toBe(11)
      expect(planned.getDate()).toBe(4)
    })

    it('asks again for a saved day that is now too soon to send', async () => {
      openDraftingFlow({
        resumeDraft: draftRow({
          draftState: {
            channel: 'poll',
            step: 'schedule',
            topic: 'public_safety',
            tone: 'Neutral',
            drafted: true,
            question: 'Do you feel safe walking at night?',
            audience: { kind: 'sample', size: 2767 },
            scheduledLocalDate: '2026-09-03',
          },
        }),
      })
      await screen.findByRole('button', { name: /Exit/ })
      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(draftUpdates).toHaveLength(1))
      expect(draftUpdates[0]?.plannedSendAt).toBeUndefined()
      expect(
        (draftUpdates[0]?.draftState as Record<string, unknown>)
          .scheduledLocalDate,
      ).toBeUndefined()
    })

    it('names a write-my-own draft with the day it was started', async () => {
      openDraftingFlow()
      await pickTopic('Write my own')
      await user.click(
        await screen.findByRole('button', { name: /^Continue \(2,767\)$/ }),
      )
      await screen.findByRole('textbox', { name: 'Poll question' })
      typeQuestion('Should the city add more bike lanes downtown?')
      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(draftCreates).toHaveLength(1))
      expect(draftCreates[0]).toMatchObject({ name: 'Poll, Sep 1' })
    })

    it('reopens a draft where it was left and finishes it', async () => {
      openDraftingFlow({ resumeDraft: draftRow() })

      expect(
        await screen.findByRole('button', {
          name: /^Friday, September 4(?!\d)/,
        }),
      ).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() => expect(createBodies).toHaveLength(1))
      expect(createBodies[0]).toMatchObject({
        topic: 'public_safety',
        question: 'Do you feel safe walking at night?',
        audience: { kind: 'sample', size: 2767 },
        scheduledLocalDate: '2026-09-04',
        sourceDraftOutreachId: 55,
      })
      expect(draftCreates).toHaveLength(0)
    })

    it('waits for a reopened list draft to find its list before review', async () => {
      let releaseLists: () => void = () => undefined
      const listsReady = new Promise<void>((resolve) => {
        releaseLists = resolve
      })
      mswServer.use(
        http.get('*/v1/voters/voter-file/filters', async () => {
          await listsReady
          await delay(10)
          return HttpResponse.json([{ id: 41, name: 'Northside residents' }])
        }),
      )
      openDraftingFlow({
        resumeDraft: draftRow({
          voterFileFilterId: 41,
          draftState: {
            channel: 'poll',
            step: 'schedule',
            topic: 'housing',
            tone: 'Neutral',
            drafted: false,
            question: 'Is housing affordable where you live?',
            audience: { kind: 'list', voterFileFilterId: 41 },
            scheduledLocalDate: '2026-09-04',
          },
        }),
      })

      await screen.findByRole('button', {
        name: /^Friday, September 4(?!\d)/,
      })
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
      releaseLists()
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Continue' }),
        ).not.toBeDisabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() => expect(createBodies).toHaveLength(1))
      expect(createBodies[0]).toMatchObject({
        audience: { kind: 'list', voterFileFilterId: 41 },
        sourceDraftOutreachId: 55,
      })
    })

    it("selects a reopened draft's saved list", async () => {
      openDraftingFlow({
        resumeDraft: draftRow({
          voterFileFilterId: 41,
          draftState: {
            channel: 'poll',
            step: 'question',
            topic: 'housing',
            tone: 'Neutral',
            drafted: false,
            question: 'Is housing affordable where you live?',
            audience: { kind: 'list', voterFileFilterId: 41 },
          },
        }),
      })

      await screen.findByRole('textbox', { name: 'Poll question' })
      expect(questionText()).toBe('Is housing affordable where you live?')
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(
        await screen.findByRole('button', {
          name: /^Friday, September 4(?!\d)/,
        }),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() => expect(createBodies).toHaveLength(1))
      expect(createBodies[0]).toMatchObject({
        audience: { kind: 'list', voterFileFilterId: 41 },
      })
      expect(draftUpdates.at(-1)).toMatchObject({ voterFileFilterId: 41 })
    })
  })

  describe('analytics', () => {
    const completedCalls = () =>
      vi
        .mocked(trackEvent)
        .mock.calls.filter(
          ([event]) =>
            event === EVENTS.Dashboard.VoterContact.CampaignCompleted,
        )
        .map(([, props]) => props as Record<string, unknown>)

    const schedule = async () => {
      await user.click(
        await screen.findByRole('button', { name: 'Schedule poll' }),
      )
      await waitFor(() => expect(completedCalls()).toHaveLength(1))
      return completedCalls()[0]!
    }

    beforeEach(() => {
      vi.mocked(trackEvent).mockClear()
    })

    it('reports the sent poll as a Serve text with its setup choices', async () => {
      openFlow()
      await pickTopic('Public safety')
      await user.click(
        await screen.findByRole('button', { name: /^Continue \(2,767\)$/ }),
      )
      await throughQuestion()

      expect(await schedule()).toEqual({
        medium: 'text',
        fanout: 'one-to-many',
        product: 'serve',
        outreachType: 'poll',
        recipientCount: 2700,
        voterContacts: 2700,
        sendDate: '2026-09-04',
        price: 0,
        outreachCampaignId: 91,
        audienceSource: 'sample',
        sentToCivicPanel: false,
        pollTopic: 'public_safety',
        pollTone: 'Neutral',
        sampleSize: 2767,
        questionSource: 'ai',
        hasImage: false,
        biasOverridden: false,
      })
    })

    it('reports a saved list and a question edited from the draft', async () => {
      openFlow()
      await pickTopic('Housing')
      await user.click(await screen.findByText('Choose a constituent list'))
      await user.click(await screen.findByText('Northside residents'))
      await user.click(
        await screen.findByRole('button', { name: /^Continue \(1,200\)$/ }),
      )
      await screen.findByRole('textbox', { name: 'Poll question' })
      await waitFor(() => expect(questionText()).toMatch(/How safe/))
      await typeQuestion('How safe do you feel on your street at night?')
      await throughQuestion()

      const props = await schedule()
      expect(props).toMatchObject({
        audienceSource: 'savedList',
        listId: 41,
        questionSource: 'ai_edited',
      })
      expect(props).not.toHaveProperty('sampleSize')
    })

    it("reports the official's own question with no tone", async () => {
      openFlow()
      await pickTopic('Write my own')
      await user.click(await screen.findByRole('button', { name: /^Continue/ }))
      await screen.findByRole('textbox', { name: 'Poll question' })
      await typeQuestion('Should the library stay open on Sundays?')
      await throughQuestion()

      const props = await schedule()
      expect(props).toMatchObject({
        pollTopic: 'custom',
        questionSource: 'own',
      })
      expect(props).not.toHaveProperty('pollTone')
    })

    it('records each stage of the flow as a poll on the text medium', async () => {
      openFlow()
      await pickTopic('Public safety')

      await waitFor(() =>
        expect(trackEvent).toHaveBeenCalledWith(
          EVENTS.Outreach.Flow.StepCompleted,
          expect.objectContaining({
            channel: 'poll',
            medium: 'text',
            step: 'topic',
          }),
        ),
      )
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.Outreach.Flow.StepViewed,
        expect.objectContaining({ channel: 'poll', step: 'audience' }),
      )
    })
  })
})
