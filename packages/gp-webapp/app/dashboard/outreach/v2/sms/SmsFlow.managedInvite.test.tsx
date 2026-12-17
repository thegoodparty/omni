import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  addDays,
  differenceInCalendarDays,
  format,
  isWeekend,
  nextMonday,
  parseISO,
  startOfDay,
} from 'date-fns'
import { http, HttpResponse } from 'msw'
import { render } from 'helpers/test-utils/render'
import { api, mswServer } from 'helpers/test-utils/api-mocking'
import {
  CIVIC_PANEL_JOIN_LINE,
  MANAGED_CIVIC_PANEL_CONSENT_VERSION,
  type ApproveManagedCivicPanelInput,
  type OutreachDetail,
  type ServeSmsDraftRequest,
} from '@goodparty_org/contracts'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { SERVE_SMS_SURFACE, SmsFlow } from './SmsFlow'
import { managedInviteDraft, OPT_OUT_FOOTER } from './smsCompose.util'

vi.mock('app/shared/experiments/serveCitizenPanelsFlag', () => ({
  useServeCitizenPanelsFlag: () => ({ ready: true, enabled: true }),
}))
vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [null, vi.fn()],
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'eo-carla', district: {} }),
}))
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [
    { id: 1, firstName: 'Carla', lastName: 'Diaz' },
    vi.fn(),
    false,
  ],
}))

const DRAFT = managedInviteDraft({
  name: 'Carla Diaz',
  office: 'Maplewood City Council Member',
  place: 'Maplewood',
})

const messageText = () =>
  screen.getByRole('textbox', { name: 'Message body' }).textContent ?? ''

const open = (resumeDraft: OutreachDetail | null = null) => {
  const onSetUp = vi.fn()
  const onClose = vi.fn()
  const onScheduled = vi.fn().mockResolvedValue(undefined)
  const onDraftSaved = vi.fn().mockResolvedValue(undefined)
  render(
    <SmsFlow
      source="deep_link"
      open
      onClose={onClose}
      onScheduled={onScheduled}
      onDraftSaved={onDraftSaved}
      surface={SERVE_SMS_SURFACE}
      initialScript={DRAFT}
      resumeDraft={resumeDraft}
      managedInvite={{ place: 'Maplewood', onSetUp }}
    />,
  )
  return { onSetUp, onClose, onScheduled, onDraftSaved }
}

const SAVED_ID = 77

type SavedForm = Record<string, string> & { file?: string }

const submit = () =>
  screen.getByRole('button', { name: 'Set up my civic panel' })

// Tomorrow, or the Monday after when tomorrow falls on a weekend.
const earliestStart = () => {
  const tomorrow = addDays(startOfDay(new Date()), 1)
  return format(
    isWeekend(tomorrow) ? nextMonday(tomorrow) : tomorrow,
    'yyyy-MM-dd',
  )
}

const pickStartDate = () =>
  screen.getByRole('button', { name: 'Pick a start date' })

const toSchedule = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(pickStartDate())
  await screen.findAllByRole('heading', {
    name: 'When should your invites start going out?',
  })
}

describe('SmsFlow in its managed civic panel invite mode', () => {
  let requests: string[]
  let approvals: ApproveManagedCivicPanelInput[]
  let draftSaves: { method: string; form: SavedForm }[]
  let draftSaveStatus: number
  const record = ({ request }: { request: Request }) => {
    requests.push(`${request.method} ${new URL(request.url).pathname}`)
  }

  beforeEach(() => {
    requests = []
    approvals = []
    draftSaves = []
    draftSaveStatus = 200
    mswServer.events.on('request:start', record)
    // Multipart, which the typed mock cannot read.
    const saveDraft = async ({ request }: { request: Request }) => {
      const data = await request.formData()
      const form: SavedForm = {}
      data.forEach((value, key) => {
        // Multipart turns each line break into CRLF; gp-api turns it back.
        form[key] =
          typeof value === 'string' ? value.replace(/\r\n/g, '\n') : 'file'
      })
      draftSaves.push({ method: request.method, form })
      return HttpResponse.json(
        { id: SAVED_ID, status: 'draft' },
        { status: draftSaveStatus },
      )
    }
    mswServer.use(
      http.post('*/v1/outreach/serve/drafts', saveDraft),
      http.put('*/v1/outreach/serve/drafts/:id', saveDraft),
    )
    api.mock('POST /v1/contacts/civic-panel/managed', ({ body }) => {
      approvals.push(body)
      return { status: 200, data: { panel: null } }
    })
  })

  afterEach(() => {
    mswServer.events.removeListener('request:start', record)
    vi.clearAllMocks()
  })

  it('opens on the invite, with no audience or checkout step', async () => {
    open()

    expect(
      (
        await screen.findAllByRole('heading', {
          name: 'Does this invite sound like you?',
        })
      ).length,
    ).toBeGreaterThan(0)
    expect(
      screen.getByText(
        'It goes to Maplewood residents in your name. We send it and handle every reply.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Civic panel invite')).toBeInTheDocument()
    expect(messageText()).toContain('this is Carla Diaz, your Maplewood City')
    expect(screen.queryByText('Who do you want to reach?')).toBeNull()
    expect(screen.queryByText('When do you want to send?')).toBeNull()
    expect(screen.queryByText(/header image/)).toBeNull()
    expect(
      screen.queryByRole('checkbox', {
        name: /Ask them to join your civic panel/,
      }),
    ).toBeNull()
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
    expect(pickStartDate()).toBeEnabled()
    expect(
      screen.queryByRole('button', { name: 'Set up my civic panel' }),
    ).toBeNull()
    expect(screen.queryByText(/^By continuing/)).toBeNull()
  })

  it('asks when the invites start, opening on the earliest day', async () => {
    const user = userEvent.setup()
    open()
    await screen.findByRole('textbox', { name: 'Message body' })

    await toSchedule(user)

    expect(
      screen.getByText(
        "Taking office later? Pick a day after you're sworn in.",
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(/^Ready around the week of /)).toBeInTheDocument()
    expect(screen.queryByText(/Sends at 11:00 AM/)).toBeNull()
    expect(submit()).toBeEnabled()
  })

  it('goes back to the invite from the start date, keeping it open', async () => {
    const user = userEvent.setup()
    const { onClose } = open()
    await screen.findByRole('textbox', { name: 'Message body' })
    await toSchedule(user)

    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(
      await screen.findByRole('textbox', { name: 'Message body' }),
    ).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps the JOIN line and opt-out locked under the editable body', async () => {
    open()
    await screen.findByRole('textbox', { name: 'Message body' })

    expect(screen.getByTestId('managed-invite-locked-lines')).toHaveTextContent(
      `${CIVIC_PANEL_JOIN_LINE} ${OPT_OUT_FOOTER}`,
    )
    expect(messageText()).not.toContain('Reply JOIN')
    expect(messageText()).not.toContain('Reply STOP')
    expect(screen.getByText(/^\d+ chars$/)).toBeInTheDocument()
    expect(screen.queryByText(/ SMS$/)).toBeNull()
    expect(
      screen.getByRole('button', { name: /Improve with AI/ }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Dictate message' }),
    ).toBeInTheDocument()
  })

  it('approves the invite as written once a start date is picked', async () => {
    const user = userEvent.setup()
    const { onSetUp, onScheduled } = open()
    await screen.findByRole('textbox', { name: 'Message body' })
    await toSchedule(user)

    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(
      screen.getByText(
        'By continuing, you agree to GoodParty texting this invite to Maplewood residents in your name.',
      ),
    ).toBeInTheDocument()
    expect(submit()).toBeEnabled()
    await user.click(submit())

    await waitFor(() => expect(onSetUp).toHaveBeenCalledTimes(1))
    expect(approvals).toEqual([
      {
        inviteMessage: `${DRAFT}\n\n${CIVIC_PANEL_JOIN_LINE}\n${OPT_OUT_FOOTER}`,
        consentVersion: MANAGED_CIVIC_PANEL_CONSENT_VERSION,
        firstSendDate: earliestStart(),
      },
    ])
    expect(onScheduled).not.toHaveBeenCalled()
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.Contacts.CivicPanelInviteSubmitted,
      {
        edited: false,
        usedImproveWithAi: false,
        usedDictation: false,
        inviteSegments: Math.ceil(approvals[0]!.inviteMessage.length / 160),
        firstSendDate: earliestStart(),
        startDaysOut: differenceInCalendarDays(
          parseISO(earliestStart()),
          new Date(),
        ),
      },
    )
    // Its draft, saved on the way to the start date; never a list, a
    // checkout or a payment.
    expect(requests.filter((request) => request.startsWith('POST'))).toEqual([
      'POST /api/v1/outreach/serve/drafts',
      'POST /api/v1/contacts/civic-panel/managed',
    ])
    expect(requests.some((request) => /checkout|payment/.test(request))).toBe(
      false,
    )
  })

  it('moves a start day that became today to the earliest day instead of sending it', async () => {
    // Wednesday night: the step opens on Thursday.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 18, 23, 0) })
    try {
      const user = userEvent.setup()
      const { onSetUp } = open()
      await screen.findByRole('textbox', { name: 'Message body' })
      await toSchedule(user)

      // Left open past midnight, so Thursday is now today.
      vi.setSystemTime(new Date(2026, 10, 19, 9, 0))
      await user.click(submit())

      expect(approvals).toHaveLength(0)
      expect(onSetUp).not.toHaveBeenCalled()

      await user.click(submit())

      await waitFor(() => expect(onSetUp).toHaveBeenCalledTimes(1))
      expect(approvals[0]?.firstSendDate).toBe('2026-11-20')
    } finally {
      vi.useRealTimers()
    }
  })

  it('polishes the body and keeps the locked lines out of it', async () => {
    const user = userEvent.setup()
    const drafts: ServeSmsDraftRequest[] = []
    api.mock('POST /v1/outreach/serve/sms/draft', ({ body }) => {
      drafts.push(body)
      return {
        status: 200,
        data: {
          draft: (body.currentDraft ?? '').replace(
            'share their views',
            'weigh in',
          ),
        },
      }
    })
    open()
    await screen.findByRole('textbox', { name: 'Message body' })

    await user.click(screen.getByRole('button', { name: /Improve with AI/ }))

    await waitFor(() => expect(messageText()).toContain('weigh in'))
    expect(drafts[0]?.currentDraft).toContain(CIVIC_PANEL_JOIN_LINE)
    expect(messageText()).not.toContain('Reply JOIN')
    expect(messageText()).not.toContain('Reply STOP')

    await toSchedule(user)
    await user.click(submit())
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.Contacts.CivicPanelInviteSubmitted,
      expect.objectContaining({ edited: true, usedImproveWithAi: true }),
    )
  })

  it('says so when the approval fails, and stays open', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/contacts/civic-panel/managed', {
      status: 400,
      data: { message: 'Your invite is missing its join line.' },
    })
    const { onSetUp } = open()
    await screen.findByRole('textbox', { name: 'Message body' })
    await toSchedule(user)

    await user.click(submit())

    expect(
      await screen.findByText(
        "We couldn't set up your civic panel. Try again.",
      ),
    ).toBeInTheDocument()
    expect(onSetUp).not.toHaveBeenCalled()
  })

  it('leaves through Back without setting anything up', async () => {
    const user = userEvent.setup()
    const { onClose, onSetUp } = open()
    await screen.findByRole('textbox', { name: 'Message body' })

    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(onClose).toHaveBeenCalled()
    expect(onSetUp).not.toHaveBeenCalled()
    expect(approvals).toHaveLength(0)
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.Contacts.CivicPanelInviteReviewDismissed,
      { edited: false },
    )
  })

  it('saves the invite as a draft when closed, with no list or image', async () => {
    const user = userEvent.setup()
    const { onClose, onDraftSaved } = open()
    await screen.findByRole('textbox', { name: 'Message body' })

    await user.click(screen.getByRole('button', { name: 'Back' }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(draftSaves).toEqual([
      {
        method: 'POST',
        form: {
          outreachType: 'text',
          name: 'Civic panel invite',
          script: DRAFT,
          draftState: JSON.stringify({ channel: 'managed_invite' }),
        },
      },
    ])
    expect(onDraftSaved).toHaveBeenCalled()
  })

  it('reopens a saved invite on its words and start day, and saves it in place', async () => {
    const user = userEvent.setup()
    const day = addDays(startOfDay(new Date()), 10)
    const saved = {
      id: SAVED_ID,
      status: 'draft',
      script: `${DRAFT} My own words.`,
      plannedSendAt: new Date(`${format(day, 'yyyy-MM-dd')}T12:00:00Z`),
      draftState: { channel: 'managed_invite' },
    } as unknown as OutreachDetail
    const { onClose } = open(saved)
    await screen.findByRole('textbox', { name: 'Message body' })
    expect(messageText()).toContain('My own words.')

    await toSchedule(user)
    await waitFor(() => expect(draftSaves).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: 'Exit' }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(draftSaves.map((save) => save.method)).toEqual(['PUT', 'PUT'])
    expect(draftSaves[1]?.form.plannedSendAt).toBe(
      `${format(day, 'yyyy-MM-dd')}T12:00:00.000Z`,
    )
  })

  it('stays open and says so when the draft cannot be saved', async () => {
    const user = userEvent.setup()
    draftSaveStatus = 500
    const { onClose } = open()
    await screen.findByRole('textbox', { name: 'Message body' })

    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(
      await screen.findByText("Couldn't save your draft. Try again."),
    ).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('SmsFlow editing a managed civic panel invite already set up', () => {
  const OUTREACH_ID = 41
  let edits: { id: string; message: string }[]

  const openEdit = () => {
    const onSaved = vi.fn()
    const onClose = vi.fn()
    render(
      <SmsFlow
        source="outreach_page"
        open
        onClose={onClose}
        onScheduled={vi.fn().mockResolvedValue(undefined)}
        surface={SERVE_SMS_SURFACE}
        initialScript={DRAFT}
        managedInvite={{
          place: 'Maplewood',
          onSetUp: vi.fn(),
          edit: { outreachId: OUTREACH_ID, onSaved },
        }}
      />,
    )
    return { onSaved, onClose }
  }

  beforeEach(() => {
    edits = []
    api.mock(
      'PATCH /v1/outreach/serve/:id/civic-panel-invite',
      ({ body, params }) => {
        edits.push({ id: String(params.id), message: body.message })
        return { status: 200, data: { id: OUTREACH_ID } as OutreachDetail }
      },
    )
  })

  afterEach(() => vi.clearAllMocks())

  it('saves the words onto the row, with no start date or approval', async () => {
    const user = userEvent.setup()
    const { onSaved } = openEdit()
    await screen.findByRole('textbox', { name: 'Message body' })
    expect(
      screen.queryByRole('button', { name: 'Pick a start date' }),
    ).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(edits).toHaveLength(1)
    expect(edits[0]?.id).toBe(String(OUTREACH_ID))
    expect(edits[0]?.message).toContain(CIVIC_PANEL_JOIN_LINE)
    expect(edits[0]?.message).toContain(OPT_OUT_FOOTER)
  })

  it('says the invite is locked when gp-api answers 409', async () => {
    const user = userEvent.setup()
    api.mock('PATCH /v1/outreach/serve/:id/civic-panel-invite', {
      status: 409,
      data: { message: 'locked' },
    })
    const { onSaved } = openEdit()
    await screen.findByRole('textbox', { name: 'Message body' })

    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(
      await screen.findByText(
        'Your invites are already going out, so this invite can no longer change.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('saves no draft when closed', async () => {
    const user = userEvent.setup()
    const { onClose } = openEdit()
    await screen.findByRole('textbox', { name: 'Message body' })

    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(onClose).toHaveBeenCalled()
    expect(trackEvent).not.toHaveBeenCalledWith(
      EVENTS.Contacts.CivicPanelInviteReviewDismissed,
      expect.anything(),
    )
  })
})
