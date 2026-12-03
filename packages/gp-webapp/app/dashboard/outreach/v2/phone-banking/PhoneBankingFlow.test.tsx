import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { format } from 'date-fns'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { PHONE_BANKING_SCRIPT_MAX_LENGTH } from '@goodparty_org/contracts'
import type {
  OutreachDetail,
  PhoneBankingCreate,
  PhoneBankingScriptDraftRequest,
  ServePhoneBankingCreate,
  ServePhoneBankingScriptDraftRequest,
} from '@goodparty_org/contracts'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { router } from 'helpers/test-utils/router-mocking'
import {
  PhoneBankingFlow,
  SERVE_PHONE_BANKING_SURFACE,
} from './PhoneBankingFlow'

// The script field is a TokenField: its text lives in the editor TipTap
// hangs on the textbox, not in a `value`.
const scriptEditor = () =>
  (
    screen.getByRole('textbox', { name: 'Call script' }) as HTMLElement & {
      editor: Editor
    }
  ).editor
const scriptText = () => scriptEditor().getText({ blockSeparator: '\n' })
const typeScript = (text: string) =>
  act(() => {
    scriptEditor().commands.setContent(text)
  })

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

// Stubs the script step's dictation wiring — not exercised by these tests,
// but ScriptStep mounts it unconditionally (same precedent as
// SocialFlow.test.tsx's ComposeStep mock).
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

const panelFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock('app/shared/experiments/serveCitizenPanelsFlag', () => ({
  useServeCitizenPanelsFlag: () => panelFlag,
}))

// useListWizardCount (reached in the audience builder) reads the active org
// slug — same precedent as RobocallFlow.test.tsx.
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'test-org' }),
}))

const draftFor = ({
  purpose,
  tone,
  currentDraft,
}: PhoneBankingScriptDraftRequest | ServePhoneBankingScriptDraftRequest) =>
  currentDraft === undefined
    ? `AI script (${tone}) for ${purpose}`
    : `Improved (${tone}): ${currentDraft}`

const mockDraft = () => {
  const calls: PhoneBankingScriptDraftRequest[] = []
  api.mock('POST /v1/outreach/phone-banking/draft', ({ body }) => {
    calls.push(body)
    return { status: 200, data: { draft: draftFor(body) } }
  })
  return calls
}

const mockSavedLists = (lists: { id: number; name: string }[] = []) =>
  api.mock('GET /v1/voters/voter-file/filters', { status: 200, data: lists })

const mockCount = (count = 42) =>
  api.mock('POST /v1/contacts/count', { status: 200, data: { count } })

// phoneBanking reads reachability off the list-detail aggregate — same shape
// robocall reads its landline count from.
const mockListDetail = (phoneBankingCount: number | null) =>
  api.mock('GET /v1/contacts/list-detail', {
    status: 200,
    data: {
      demographics: { people: 20, avgAge: null, avgIncome: null },
      reachability: {
        sms: null,
        robocall: null,
        phoneBanking: phoneBankingCount,
        doorKnocking: null,
        email: 0,
        polls: null,
      },
      outreachHistory: [],
    },
  })

const mockCreateList = (id = 99, name = 'My audience') =>
  api.mock('POST /v1/voters/voter-file/filter', {
    status: 200,
    data: { id, name },
  })

const createResponse = {
  id: 5,
  name: 'Get out the vote',
  sheetCount: 1,
  entryCount: 12,
  personCount: 42,
  outreachId: 9,
  hasMore: false,
}

// No test here is about hover, and the pointer move user-event makes before
// every click fires a round of hover events (and re-renders) for nothing.
const user = userEvent.setup({
  skipHover: true,
  advanceTimers: (ms) => {
    if (vi.isFakeTimers()) vi.advanceTimersByTime(ms)
  },
})

// useListWizardCount debounces the builder count by 600ms. A fake clock that
// still ticks lets the builder tests skip that wait instead of sitting it out.
const useBuilderClock = () => vi.useFakeTimers({ shouldAdvanceTime: true })
const skipCountDebounce = () => act(() => vi.advanceTimersByTimeAsync(600))
afterEach(() => {
  vi.useRealTimers()
})

const openFlow = (onSaved?: (outreachId: number, name: string) => void) => {
  const onClose = vi.fn()
  render(
    <PhoneBankingFlow
      source="outreach_page"
      open
      onClose={onClose}
      onSaved={onSaved}
    />,
  )
  return { onClose }
}

const advanceToWho = async () => {
  await user.click(screen.getByText('Introduce myself to voters'))
  expect(
    (await screen.findAllByText('Who do you want to reach?')).length,
  ).toBeGreaterThan(0)
}

// Picks the (single, already-mocked) saved list from the "Choose a voter
// list" picker and advances Continue — the who step's default path now that
// there is no "All voters" default (ENG-10930).
const pickSavedListAndContinue = async (listName: string) => {
  await user.click(screen.getByText('Choose a voter list'))
  await user.click(await screen.findByText(listName))
  await user.click(
    await screen.findByRole('button', { name: /Continue \([\d,]+\)/ }),
  )
}

const advanceToScript = async () => {
  mockSavedLists([{ id: 3, name: 'Likely Dems' }])
  mockListDetail(10)
  await advanceToWho()
  await pickSavedListAndContinue('Likely Dems')
  expect(
    (await screen.findAllByText('Write your call script')).length,
  ).toBeGreaterThan(0)
}

const advanceToSheets = async () => {
  await advanceToScript()
  await waitFor(() => expect(scriptText()).not.toBe(''))
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  expect(
    (
      await screen.findAllByText(
        'How many call sheets would you like me to create?',
      )
    ).length,
  ).toBeGreaterThan(0)
}

describe('PhoneBankingFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSavedLists([])
    mockCount()
    // useElectedOffice fires on mount (no enable guard, via
    // useOutreachAudience); 404 => not an elected official.
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    // The who step's picker always asks for recommendations; these cases are
    // about the rest of the flow, so answer with none.
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [],
    })
    // Answered so it never reaches the network. Left unhandled it passes
    // through, fails, and retries on a ~1s backoff, re-rendering the builder
    // partway through a test. Precinct itself is covered by PrecinctFilter
    // and usePrecinctOptions.
    api.mock('GET /v1/contacts/precincts', {
      status: 200,
      data: { options: [], truncated: false },
    })
  })

  it('opens the who step with no default audience — Continue is disabled until a list is picked or built', async () => {
    openFlow()
    await advanceToWho()

    expect(screen.queryByText('Recommended list')).not.toBeInTheDocument()
    expect(screen.queryByText('All voters')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('sends voterFileFilterId (never inline filters) when a saved list is chosen, creates on sheets Continue, and shows the ready screen', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    const createCalls: PhoneBankingCreate[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: createResponse }
    })
    openFlow()

    expect(
      screen.getAllByText('What do you want to do?').length,
    ).toBeGreaterThan(0)
    await advanceToWho()

    // 10 reachable voters, no cost line — phone banking is free.
    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely Dems'))
    expect(
      await screen.findByText(/Reach 10 voters by phone banking/),
    ).toBeInTheDocument()
    await user.click(
      await screen.findByRole('button', { name: /Continue \(10\)/ }),
    )

    await screen.findAllByText('Write your call script')
    await waitFor(() => expect(scriptText()).not.toBe(''))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      (await screen.findAllByText('Your call sheet is ready')).length,
    ).toBeGreaterThan(0)
    expect(createCalls).toHaveLength(1)
    expect(createCalls[0]).toMatchObject({
      purpose: 'introduce_myself',
      sheetCount: 1,
      voterFileFilterId: 3,
    })
    expect(createCalls[0]).not.toHaveProperty('filters')
    expect(createCalls[0]).not.toHaveProperty('filterName')

    const downloadLink = screen.getByRole('link', {
      name: 'Download call sheet (PDF)',
    })
    expect(downloadLink).toHaveAttribute(
      'href',
      `/dashboard/outreach/phone-banking/print/${createResponse.id}/pdf`,
    )
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.Outreach.PhoneBanking.ListCreated,
      {
        product: 'win',
        filtersApplied: true,
        listSize: createResponse.personCount,
        purpose: 'introduce_myself',
      },
    )

    await user.click(downloadLink)
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.Outreach.PhoneBanking.SheetDownloaded,
      {
        product: 'win',
        listId: createResponse.id,
        contactCount: createResponse.personCount,
      },
    )

    await user.click(screen.getByRole('button', { name: 'Go to call list' }))
    // The envelope rides along: the list read carries none, and it is how
    // the caller page links to what people said on the list.
    expect(router.push).toHaveBeenCalledWith(
      `/dashboard/outreach/phone-banking/${createResponse.id}?outreachId=${createResponse.outreachId}`,
    )
  })

  it('sends the hear-from-voters question with the Win create', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    const createCalls: PhoneBankingCreate[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: createResponse }
    })
    openFlow()

    await user.click(
      await screen.findByRole('button', { name: /Hear from voters/i }),
    )
    const question = 'How do you feel about the road bond?'
    await user.type(await screen.findByLabelText('The question'), question)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText('Who do you want to reach?')
    await pickSavedListAndContinue('Likely Dems')

    await screen.findAllByText('Write your call script')
    await waitFor(() => expect(scriptText()).not.toBe(''))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(createCalls).toHaveLength(1))
    expect(createCalls[0]).toMatchObject({
      purpose: 'community_input',
      communityInputQuestion: question,
    })
  })

  // Win's create is strict, and a chat card's link is Serve's: none of it,
  // the check fields included, may reach the Win route.
  it("sends only a proposal link's key to the Win create", async () => {
    mockDraft()
    const createCalls: Record<string, unknown>[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: createResponse }
    })
    render(
      <PhoneBankingFlow
        source="outreach_page"
        open
        onClose={vi.fn()}
        proposalLink={{
          proposalKey: '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7',
          priorityId: 'priority-1',
          stepId: 'define',
          side: 'main',
        }}
      />,
    )
    await advanceToSheets()
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(createCalls).toHaveLength(1))
    expect(Object.keys(createCalls[0] ?? {}).sort()).toEqual([
      'name',
      'proposalKey',
      'purpose',
      'script',
      'sheetCount',
      'voterFileFilterId',
    ])
    expect(createCalls[0]?.proposalKey).toBe(
      '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7',
    )
  })

  it('offers a ZIP download link for a multi-sheet list', async () => {
    mockDraft()
    const multiSheetResponse = { ...createResponse, sheetCount: 3 }
    api.mock('POST /v1/phone-banking/lists', {
      status: 200,
      data: multiSheetResponse,
    })
    openFlow()
    await advanceToSheets()

    const sheetCountInput = screen.getByLabelText('Number of call sheets')
    await user.clear(sheetCountInput)
    await user.type(sheetCountInput, '3')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('Your call sheets are ready')

    const zipLink = screen.getByRole('link', {
      name: 'Download 3 call sheets (ZIP)',
    })
    expect(zipLink).toHaveAttribute(
      'href',
      `/dashboard/outreach/phone-banking/print/${multiSheetResponse.id}/pdf`,
    )
  })

  it('backspacing the sheet-count field to empty then typing a digit commits that digit, not the digit appended to a stale 1 (ENG-10940)', async () => {
    mockDraft()
    const createCalls: PhoneBankingCreate[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: { ...createResponse, sheetCount: 5 } }
    })
    openFlow()
    await advanceToSheets()

    const sheetCountInput = screen.getByLabelText(
      'Number of call sheets',
    ) as HTMLInputElement
    expect(sheetCountInput.value).toBe('1')

    await user.clear(sheetCountInput)
    expect(sheetCountInput.value).toBe('')

    await user.type(sheetCountInput, '5')
    expect(sheetCountInput.value).toBe('5')

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(createCalls).toHaveLength(1))
    expect(createCalls[0]).toMatchObject({ sheetCount: 5 })
  })

  it('normalizes trailing junk immediately when it parses to the value already committed (no permanent display desync)', async () => {
    mockDraft()
    openFlow()
    await advanceToSheets()

    const sheetCountInput = screen.getByLabelText(
      'Number of call sheets',
    ) as HTMLInputElement

    await user.clear(sheetCountInput)
    await user.type(sheetCountInput, '5')
    expect(sheetCountInput.value).toBe('5')

    // "5.9" still parses (via parseInt) to the already-committed 5, and
    // unlike a leading zero it's a well-formed float the number input won't
    // silently re-sanitize on its own — a fix that only re-syncs off a
    // sheetCount prop CHANGE would leave "5.9" on screen forever, since a
    // same-value commit never fires that effect.
    await user.type(sheetCountInput, '.9')
    expect(sheetCountInput.value).toBe('5')
  })

  it('snaps an out-of-range typed value back to the last committed value on blur, and never commits it', async () => {
    mockDraft()
    const createCalls: PhoneBankingCreate[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: createResponse }
    })
    openFlow()
    await advanceToSheets()

    const sheetCountInput = screen.getByLabelText(
      'Number of call sheets',
    ) as HTMLInputElement

    await user.clear(sheetCountInput)
    await user.type(sheetCountInput, '0')
    expect(sheetCountInput.value).toBe('0')
    await user.tab()
    expect(sheetCountInput.value).toBe('1')

    // Typing "99" commits its valid "9" prefix along the way (each keystroke
    // that parses in range propagates immediately), then the final
    // out-of-range "99" is never committed — blur snaps back to that last
    // valid prefix, not to whatever preceded this whole edit.
    await user.clear(sheetCountInput)
    await user.type(sheetCountInput, '99')
    expect(sheetCountInput.value).toBe('99')
    await user.tab()
    expect(sheetCountInput.value).toBe('9')

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(createCalls).toHaveLength(1))
    expect(createCalls[0]).toMatchObject({ sheetCount: 9 })
  })

  it('restores the last committed value when the field is left empty on blur', async () => {
    mockDraft()
    openFlow()
    await advanceToSheets()

    const sheetCountInput = screen.getByLabelText(
      'Number of call sheets',
    ) as HTMLInputElement
    await user.clear(sheetCountInput)
    expect(sheetCountInput.value).toBe('')
    await user.tab()
    expect(sheetCountInput.value).toBe('1')
  })

  it('shows the per-sheet capacity and computed coverage against the real reachable count', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    openFlow()
    await advanceToSheets()

    expect(
      screen.getByText('Each call sheet holds 60 numbers.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('1 sheet × 60 = up to 60 of your 10 reachable contacts'),
    ).toBeInTheDocument()
  })

  it('defaults the sheet count to cover a large audience, capped at 20, and warns when even the cap will not cover it', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Huge list' }])
    mockListDetail(2000)
    openFlow()
    await advanceToWho()
    await pickSavedListAndContinue('Huge list')
    await screen.findAllByText('Write your call script')
    await waitFor(() => expect(scriptText()).not.toBe(''))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )

    const sheetCountInput = screen.getByLabelText(
      'Number of call sheets',
    ) as HTMLInputElement
    // ceil(2000 / 60) = 34, capped at PHONE_BANKING_MAX_SHEET_COUNT.
    expect(sheetCountInput.value).toBe('20')
    expect(
      screen.getByText(
        '20 sheets × 60 = up to 1,200 of your 2,000 reachable contacts',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Up to 1,200 contacts will be on this call list. Anyone already called from this list is left off. If more remain, make another call list from it.',
      ),
    ).toBeInTheDocument()
  })

  it('shows no reconciliation numbers on a batch that exhausts the audience, even when the list-level count is larger', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Huge list' }])
    mockListDetail(2000)
    api.mock('POST /v1/phone-banking/lists', {
      status: 200,
      data: { ...createResponse, personCount: 1200 },
    })
    openFlow()
    await advanceToWho()
    await pickSavedListAndContinue('Huge list')
    await screen.findAllByText('Write your call script')
    await waitFor(() => expect(scriptText()).not.toBe(''))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await screen.findAllByText('Your call sheet is ready')
    // reachableCount (2,000) counts the whole saved list including prior
    // batches, so with hasMore: false the server says nothing remains — no
    // frozen-from arithmetic and no next-batch prompt.
    expect(screen.queryByText(/contacts frozen from/)).not.toBeInTheDocument()
    expect(
      screen.queryByText(/More reachable contacts remain/),
    ).not.toBeInTheDocument()
  })

  it('offers the next-batch path on the download step when contacts remain', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Huge list' }])
    mockListDetail(2000)
    api.mock('POST /v1/phone-banking/lists', {
      status: 200,
      data: { ...createResponse, personCount: 1200, hasMore: true },
    })
    openFlow()
    await advanceToWho()
    await pickSavedListAndContinue('Huge list')
    await screen.findAllByText('Write your call script')
    await waitFor(() => expect(scriptText()).not.toBe(''))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByText(/picks up where this one left off/),
    ).toBeInTheDocument()
  })

  it('offers the next-batch path even when the reachable count is unavailable', async () => {
    useBuilderClock()
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Huge list' }])
    mockListDetail(null)
    api.mock('POST /v1/phone-banking/lists', {
      status: 200,
      data: { ...createResponse, personCount: 1200, hasMore: true },
    })
    openFlow()
    await advanceToWho()

    // A null reachability leaf disables the picker's Continue, so reach the
    // download step through the builder path instead — reachableCount stays
    // null there, which is exactly the non-truncated branch under test.
    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    await user.click(screen.getByRole('button', { name: 'Democrat' }))
    await skipCountDebounce()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /Continue \(\d+\)/ }),
      ).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: /Continue \(\d+\)/ }))
    await screen.findAllByText('Name your list')
    await user.type(screen.getByLabelText('List name'), 'My audience')
    mockCreateList(99, 'My audience')
    await user.click(screen.getByRole('button', { name: 'Create list' }))
    await screen.findAllByText('Write your call script')
    await waitFor(() => expect(scriptText()).not.toBe(''))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByText(/More reachable contacts remain in this list/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/contacts frozen from/)).not.toBeInTheDocument()
  })

  it('shows no reconciliation copy on the download step when the audience was not truncated', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    api.mock('POST /v1/phone-banking/lists', {
      status: 200,
      data: { ...createResponse, personCount: 10 },
    })
    openFlow()
    await advanceToSheets()
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await screen.findAllByText('Your call sheet is ready')
    expect(screen.queryByText(/contacts frozen from/)).not.toBeInTheDocument()
  })

  it('renders the API 400 empty-audience message inline on the sheets step', async () => {
    mockDraft()
    api.mock('POST /v1/phone-banking/lists', {
      status: 400,
      data: {
        message: 'No matching voters with a phone number — widen the filters',
      },
    })
    openFlow()
    await advanceToSheets()

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByText(
        'No matching voters with a phone number — widen the filters',
      ),
    ).toBeInTheDocument()
    // Stays on the sheets step — no ready screen.
    expect(
      screen.getAllByText('How many call sheets would you like me to create?')
        .length,
    ).toBeGreaterThan(0)
  })

  it('drafts the script with purpose + tone, and Improve with AI sends currentDraft', async () => {
    const draftCalls = mockDraft()
    openFlow()
    await advanceToScript()

    await waitFor(() =>
      expect(draftCalls).toEqual([
        { purpose: 'introduce_myself', tone: 'warm' },
      ]),
    )
    await waitFor(() =>
      expect(scriptText()).toBe(
        draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
      ),
    )

    // Improve with AI is visible on a fresh AI draft — no manual-edit gate.
    expect(
      screen.getByRole('button', { name: /Improve with AI/ }),
    ).toBeInTheDocument()

    typeScript('My own words')
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )

    await waitFor(() =>
      expect(draftCalls).toEqual([
        { purpose: 'introduce_myself', tone: 'warm' },
        {
          purpose: 'introduce_myself',
          tone: 'warm',
          currentDraft: 'My own words',
        },
      ]),
    )
  })

  // A reply held until the candidate has acted, so the test can edit while
  // the call is still in flight.
  const mockHeldImprove = () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answered = { done: false }
    api.mock('POST /v1/outreach/phone-banking/draft', async ({ body }) => {
      if (body.currentDraft === undefined) {
        return { status: 200, data: { draft: draftFor(body) } }
      }
      await held
      answered.done = true
      return { status: 200, data: { draft: 'The AI rewrite.' } }
    })
    return { release, answered }
  }

  it('keeps what the candidate types while Improve is running', async () => {
    const { release, answered } = mockHeldImprove()
    openFlow()
    await advanceToScript()
    const initialDraft = draftFor({ purpose: 'introduce_myself', tone: 'warm' })
    await waitFor(() => expect(scriptText()).toBe(initialDraft))

    await user.click(
      await screen.findByRole('button', { name: 'Improve with AI' }),
    )
    act(() => {
      scriptEditor().commands.insertContentAt(
        initialDraft.length + 1,
        ' Sarah Chen will call at 5pm.',
      )
    })
    release()
    await waitFor(() => expect(answered.done).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(scriptText()).toMatch(/Sarah Chen will call at 5pm\./)
    expect(scriptText()).not.toMatch(/The AI rewrite/)
  })

  // A call the candidate edited past can still fail. Its error must not
  // come back over words they already fixed.
  it("keeps the candidate's words when a superseded call fails late", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answered = { done: false }
    api.mock('POST /v1/outreach/phone-banking/draft', async ({ body }) => {
      if (body.currentDraft === undefined) {
        return { status: 200, data: { draft: draftFor(body) } }
      }
      await held
      answered.done = true
      return {
        status: 502,
        data: { message: 'Phone banking draft generation failed' },
      }
    })
    openFlow()
    await advanceToScript()
    const initialDraft = draftFor({ purpose: 'introduce_myself', tone: 'warm' })
    await waitFor(() => expect(scriptText()).toBe(initialDraft))

    await user.click(
      await screen.findByRole('button', { name: 'Improve with AI' }),
    )
    act(() => {
      scriptEditor().commands.insertContentAt(
        initialDraft.length + 1,
        ' Sarah Chen will call at 5pm.',
      )
    })
    release()
    await waitFor(() => expect(answered.done).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(
      screen.queryByText(/We couldn.t draft your script just now/),
    ).not.toBeInTheDocument()
    expect(scriptText()).toMatch(/Sarah Chen will call at 5pm\./)
  })

  // Typing is the candidate taking over from the failed draft, as in the
  // other flows, so the card goes.
  it('clears the draft error once the candidate types', async () => {
    api.mock('POST /v1/outreach/phone-banking/draft', {
      status: 502,
      data: { message: 'Phone banking draft generation failed' },
    })
    openFlow()
    await advanceToScript()

    expect(
      await screen.findByText(/We couldn.t draft your script just now/),
    ).toBeInTheDocument()

    typeScript('This is Sarah Chen, calling about the roads.')

    await waitFor(() =>
      expect(
        screen.queryByText(/We couldn.t draft your script just now/),
      ).not.toBeInTheDocument(),
    )
  })

  // Custom never drafts, so only the purpose-change reset, not a keystroke,
  // can clear a stale error carried over from a different purpose.
  it('clears the draft error when switching to a custom purpose', async () => {
    api.mock('POST /v1/outreach/phone-banking/draft', {
      status: 502,
      data: { message: 'Phone banking draft generation failed' },
    })
    openFlow()
    await advanceToScript()
    expect(
      await screen.findByText(/We couldn.t draft your script just now/),
    ).toBeInTheDocument()

    // script -> who -> purpose.
    await user.click(screen.getByLabelText('Back'))
    await user.click(screen.getByLabelText('Back'))
    await screen.findByText('Write my own script')

    // Custom never drafts, so switching to it and picking the audience again
    // (backing off who discards the prior selection) returns to the script
    // step with no new draft call to clear the stale error on its own.
    await user.click(screen.getByText('Write my own script'))
    await pickSavedListAndContinue('Likely Dems')

    // Custom textarea shows and the stale error card is gone.
    expect(
      await screen.findByRole('textbox', { name: 'Call script' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/We couldn.t draft your script just now/),
    ).not.toBeInTheDocument()
  })

  it('Try again repeats an Improve that failed', async () => {
    const draftCalls: PhoneBankingScriptDraftRequest[] = []
    api.mock('POST /v1/outreach/phone-banking/draft', ({ body }) => {
      draftCalls.push(body)
      // The first call is the purpose's fresh draft; the second is the
      // candidate's Improve with AI click, which fails once.
      if (draftCalls.length === 2) {
        return {
          status: 502,
          data: { message: 'Phone banking draft generation failed' },
        }
      }
      return { status: 200, data: { draft: draftFor(body) } }
    })
    openFlow()
    await advanceToScript()
    await waitFor(() => expect(scriptText()).not.toBe(''))

    typeScript('My own words')
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )

    expect(
      await screen.findByText(/We couldn.t draft your script just now/),
    ).toBeInTheDocument()

    // Instructions written after the failure ride the retry.
    await user.type(
      screen.getByLabelText('Instructions for the AI'),
      'mention the school levy',
    )
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => expect(draftCalls).toHaveLength(3))
    expect(draftCalls[2]).toMatchObject({
      purpose: 'introduce_myself',
      tone: 'warm',
      currentDraft: 'My own words',
      instructions: 'mention the school levy',
    })
  })

  it('warns as the field nears its length limit and says when it reaches it', async () => {
    mockDraft()
    openFlow()
    await advanceToScript()
    await waitFor(() => expect(scriptText()).not.toBe(''))

    const nearLimitLength = Math.round(PHONE_BANKING_SCRIPT_MAX_LENGTH * 0.95)
    typeScript('a'.repeat(nearLimitLength))
    expect(
      await screen.findByText(
        `${PHONE_BANKING_SCRIPT_MAX_LENGTH - nearLimitLength} characters left`,
      ),
    ).toBeInTheDocument()

    typeScript('a'.repeat(PHONE_BANKING_SCRIPT_MAX_LENGTH))
    expect(
      await screen.findByText(
        `You've reached the ${PHONE_BANKING_SCRIPT_MAX_LENGTH.toLocaleString()}-character limit.`,
      ),
    ).toBeInTheDocument()

    const belowWarnLength = Math.round(PHONE_BANKING_SCRIPT_MAX_LENGTH * 0.5)
    typeScript('a'.repeat(belowWarnLength))
    await waitFor(() =>
      expect(screen.queryByText(/characters left/)).not.toBeInTheDocument(),
    )
    expect(screen.queryByText(/character limit/)).not.toBeInTheDocument()
  })

  it('sends trimmed instructions on Regenerate and Improve with AI, omitting them when blank', async () => {
    const draftCalls = mockDraft()
    openFlow()
    await advanceToScript()

    await waitFor(() => expect(draftCalls).toHaveLength(1))
    expect(draftCalls[0]).not.toHaveProperty('instructions')

    await user.type(
      screen.getByLabelText('Instructions for the AI'),
      '  mention the school levy  ',
    )
    await user.click(screen.getByRole('button', { name: /Regenerate/ }))
    await waitFor(() => expect(draftCalls).toHaveLength(2))
    expect(draftCalls[1]).toMatchObject({
      instructions: 'mention the school levy',
    })

    typeScript('My own words')
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )
    await waitFor(() => expect(draftCalls).toHaveLength(3))
    expect(draftCalls[2]).toMatchObject({
      currentDraft: 'My own words',
      instructions: 'mention the school levy',
    })
  })

  it('sends previousDraft on Regenerate and on a tone change, omitting it on first generation', async () => {
    const draftCalls = mockDraft()
    openFlow()
    await advanceToScript()

    await waitFor(() =>
      expect(scriptText()).toBe(
        draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
      ),
    )
    // First generation has nothing to reject.
    expect(draftCalls[0]).not.toHaveProperty('previousDraft')

    await user.click(screen.getByRole('button', { name: /Regenerate/ }))
    await waitFor(() => expect(draftCalls).toHaveLength(2))
    expect(draftCalls[1]).toMatchObject({
      previousDraft: draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    })

    await waitFor(() => expect(scriptText()).not.toBe(''))
    const scriptBeforeToneChange = scriptText()
    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() => expect(draftCalls).toHaveLength(3))
    expect(draftCalls[2]).toMatchObject({
      tone: 'direct',
      previousDraft: scriptBeforeToneChange,
    })
  })

  it("polishes the candidate's own script in a new tone rather than replacing it", async () => {
    const draftCalls = mockDraft()
    openFlow()
    await advanceToScript()

    await waitFor(() => expect(scriptText()).not.toBe(''))
    expect(draftCalls).toHaveLength(1)

    typeScript('My hand-edited script')

    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() => expect(draftCalls).toHaveLength(2))
    expect(draftCalls[1]).toEqual({
      purpose: 'introduce_myself',
      tone: 'direct',
      currentDraft: 'My hand-edited script',
    })
    await waitFor(() =>
      expect(scriptText()).toBe('Improved (direct): My hand-edited script'),
    )

    // A polish is still the candidate's words, so the next tone polishes
    // that in turn.
    await user.click(screen.getByRole('radio', { name: /Urgent/ }))
    await waitFor(() => expect(draftCalls).toHaveLength(3))
    expect(draftCalls[2]).toEqual({
      purpose: 'introduce_myself',
      tone: 'urgent',
      currentDraft: 'Improved (direct): My hand-edited script',
    })
  })
  it('clears instructions on a purpose re-pick, so the immediate draft for the new purpose omits them', async () => {
    const draftCalls = mockDraft()
    openFlow()
    await advanceToScript()
    await waitFor(() => expect(draftCalls).toHaveLength(1))

    await user.type(
      screen.getByLabelText('Instructions for the AI'),
      'mention the school levy',
    )

    // script -> who -> purpose (picker mode keeps the pick on the first Back,
    // then resets on the second — see PhoneBankingFlow's handleBack).
    await user.click(screen.getByLabelText('Back'))
    await user.click(screen.getByLabelText('Back'))
    expect(screen.getByText('Introduce myself to voters')).toBeInTheDocument()

    await user.click(screen.getByText('Persuade likely voters'))

    await waitFor(() => expect(draftCalls).toHaveLength(2))
    expect(draftCalls[1]).toMatchObject({
      purpose: 'persuade_voters',
      tone: 'warm',
    })
    expect(draftCalls[1]).not.toHaveProperty('instructions')

    await pickSavedListAndContinue('Likely Dems')
    await screen.findAllByText('Write your call script')
    expect(screen.getByLabelText('Instructions for the AI')).toHaveValue('')
  })

  it('auto-suggests the campaign name from the purpose on the script step, and an empty name blocks Continue', async () => {
    mockDraft()
    openFlow()
    await advanceToScript()

    const nameInput = screen.getByLabelText('Name')
    // The card copy is "Introduce myself to voters"; the name field gets the
    // purpose's own short suggestion instead.
    expect(nameInput).toHaveValue('Introduction calls')

    await user.clear(nameInput)
    await waitFor(() => expect(scriptText()).not.toBe(''))
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    await user.type(nameInput, 'GOTV calls')
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('does not auto-suggest a name for the custom purpose (the caller is writing their own script)', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    openFlow()
    await user.click(screen.getByText('Write my own script'))
    await pickSavedListAndContinue('Likely Dems')
    await screen.findAllByText('Write your call script')

    expect(screen.getByLabelText('Name')).toHaveValue('')
    typeScript('My own script')
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('disables Continue on the who step when the saved list count is unavailable', async () => {
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(null)
    openFlow()
    await advanceToWho()

    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely Dems'))

    expect(
      await screen.findByText("We couldn't count this list right now."),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('discards the selected list when backing off the who step', async () => {
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    openFlow()
    await advanceToWho()

    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely Dems'))
    await screen.findByRole('button', { name: /Continue \(10\)/ })

    // Back to purpose discards the pick; re-entering who is a fresh picker
    // with Continue disabled, not a resumed selection.
    await user.click(screen.getByLabelText('Back'))
    expect(screen.getByText('Introduce myself to voters')).toBeInTheDocument()
    await user.click(screen.getByText('Introduce myself to voters'))

    expect(await screen.findByText('Choose a voter list')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled(),
    )
  })

  it('keeps the selected list when backing from script into who (only backing OFF who discards it)', async () => {
    mockDraft()
    openFlow()
    await advanceToScript()

    await user.click(screen.getByLabelText('Back'))
    expect(await screen.findByText('Likely Dems')).toBeInTheDocument()
    expect(
      await screen.findByRole('button', { name: /Continue \(10\)/ }),
    ).toBeEnabled()
  })

  it('offers the full CRM filter vocabulary in the builder — not just voter likelihood/party/cell/landline', async () => {
    openFlow()
    await advanceToWho()

    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    expect(
      (await screen.findAllByText('Build a voter list')).length,
    ).toBeGreaterThan(0)

    // Dimensions the old 4-field inline builder never exposed.
    expect(screen.getByText('Ethnicity')).toBeInTheDocument()
    expect(screen.getByText('African American')).toBeInTheDocument()
    expect(screen.getByText('Language')).toBeInTheDocument()
    expect(screen.getByText('Spanish')).toBeInTheDocument()
    expect(screen.getByText('Household income range')).toBeInTheDocument()
    expect(screen.getByText('Marital status')).toBeInTheDocument()
    // The original four dimensions are still present too (parity, not loss).
    expect(screen.getByText('Voter likelihood')).toBeInTheDocument()
    expect(screen.getByText('Political party')).toBeInTheDocument()
  })

  // ENG-10948: phone banking dials whichever number a voter has (cell first),
  // so the cell phone/landline filter groups need to read as optional
  // narrowing rather than a reachability requirement.
  it('explains any-phone dialing above the filter builder', async () => {
    openFlow()
    await advanceToWho()

    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    expect(
      (await screen.findAllByText('Build a voter list')).length,
    ).toBeGreaterThan(0)

    expect(
      screen.getByText(
        'Phone banking calls whichever number a voter has, cell first. The cell phone and landline filters are optional narrowing.',
      ),
    ).toBeInTheDocument()
  })

  it('applies the any-phone overlay to the builder count but never to the saved list', async () => {
    useBuilderClock()
    mockDraft()
    const countBodies: Record<string, unknown>[] = []
    api.mock('POST /v1/contacts/count', ({ body }) => {
      countBodies.push(body)
      return { status: 200, data: { count: 50 } }
    })
    const createListCalls: Record<string, unknown>[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      createListCalls.push(body)
      return { status: 200, data: { id: 99, name: 'My audience' } }
    })
    openFlow()
    await advanceToWho()

    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    await user.click(screen.getByRole('button', { name: 'Democrat' }))
    await skipCountDebounce()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /Continue \(\d+\)/ }),
      ).toBeEnabled(),
    )
    expect(countBodies.at(-1)).toMatchObject({
      partyDemocrat: true,
      hasAnyPhone: true,
    })

    await user.click(screen.getByRole('button', { name: /Continue \(\d+\)/ }))
    await screen.findAllByText('Name your list')
    await user.type(screen.getByLabelText('List name'), 'My audience')
    await user.click(screen.getByRole('button', { name: 'Create list' }))
    await screen.findAllByText('Write your call script')

    expect(createListCalls[0]).toMatchObject({ partyDemocrat: true })
    // hasAnyPhone is a persisted filter column now, so the create payload
    // carries it explicitly like every other filter key. What must not leak
    // is the overlay's `true` — a saved list narrowed to people with a phone
    // would stop being reusable by other channels.
    expect(createListCalls[0]).toMatchObject({ hasAnyPhone: false })
  })

  it("shows how many of the list's contacts have a phone number when some don't", async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'All voters' }])
    mockListDetail(10)
    openFlow()
    await advanceToWho()

    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('All voters'))

    expect(
      await screen.findByText(
        "10 of this list's 20 contacts have a phone number and will be included.",
      ),
    ).toBeInTheDocument()
  })

  it('omits the phone-number delta when every contact has a phone', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'All voters' }])
    mockListDetail(20)
    openFlow()
    await advanceToWho()

    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('All voters'))
    await screen.findByRole('button', { name: /Continue \(20\)/ })

    expect(screen.queryByText(/have a phone number/)).not.toBeInTheDocument()
  })

  it('builds a custom audience via the builder → naming sub-states, persists it, and sends its id', async () => {
    useBuilderClock()
    mockDraft()
    mockCount(50)
    mockCreateList(99, 'My audience')
    const createCalls: PhoneBankingCreate[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: createResponse }
    })
    openFlow()
    await advanceToWho()

    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    await user.click(screen.getByRole('button', { name: 'Democrat' }))
    await skipCountDebounce()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /Continue \(\d+\)/ }),
      ).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: /Continue \(\d+\)/ }))

    expect(
      (await screen.findAllByText('Name your list')).length,
    ).toBeGreaterThan(0)
    await user.type(screen.getByLabelText('List name'), 'My audience')

    const createListCalls: Record<string, unknown>[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      createListCalls.push(body)
      return { status: 200, data: { id: 99, name: 'My audience' } }
    })
    await user.click(screen.getByRole('button', { name: 'Create list' }))

    await screen.findAllByText('Write your call script')
    expect(createListCalls[0]).toMatchObject({
      name: 'My audience',
      partyDemocrat: true,
    })

    await waitFor(() => expect(scriptText()).not.toBe(''))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(createCalls).toHaveLength(1))

    expect(createCalls[0]?.voterFileFilterId).toBe(99)
    expect(createCalls[0]).not.toHaveProperty('filters')
    expect(createCalls[0]).not.toHaveProperty('filterName')
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.Outreach.PhoneBanking.ListCreated,
      expect.objectContaining({ filtersApplied: true }),
    )
  })

  // ENG-10960: the step recommends reaching all voters, so the builder must
  // allow exactly that — zero filters selected → Continue enables once the
  // count settles, and the created list carries no criteria.
  it('builds an all-voters audience with no filters selected — Continue enables and the list persists criteria-free', async () => {
    useBuilderClock()
    mockDraft()
    mockCount(50)
    const createListCalls: Record<string, unknown>[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      createListCalls.push(body)
      return { status: 200, data: { id: 99, name: 'All voters' } }
    })
    const createCalls: PhoneBankingCreate[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: createResponse }
    })
    openFlow()
    await advanceToWho()

    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    await skipCountDebounce()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /Continue \(50\)/ }),
      ).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: /Continue \(50\)/ }))

    expect(
      (await screen.findAllByText('Name your list')).length,
    ).toBeGreaterThan(0)
    await user.type(screen.getByLabelText('List name'), 'All voters')
    await user.click(screen.getByRole('button', { name: 'Create list' }))

    await screen.findAllByText('Write your call script')
    const body = createListCalls[0]
    expect(body).toMatchObject({ name: 'All voters' })
    // No criteria: nothing the user didn't select may be sent as true, and
    // the optional narrowing arrays stay absent.
    const truthyKeys = Object.entries(body ?? {})
      .filter(([key, value]) => key !== 'name' && value === true)
      .map(([key]) => key)
    expect(truthyKeys).toEqual([])
    expect(body).not.toHaveProperty('supportStatus')
    expect(body).not.toHaveProperty('precincts')

    await waitFor(() => expect(scriptText()).not.toBe(''))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(createCalls).toHaveLength(1))
    expect(createCalls[0]?.voterFileFilterId).toBe(99)
  })

  it('notifies onSaved with the outreach id and name so the hub history can update without a refetch', async () => {
    mockDraft()
    api.mock('POST /v1/phone-banking/lists', {
      status: 200,
      data: createResponse,
    })
    const onSaved = vi.fn()
    openFlow(onSaved)
    await advanceToSheets()

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText('Your call sheet is ready')

    expect(onSaved).toHaveBeenCalledWith(
      createResponse.outreachId,
      createResponse.name,
      null,
    )
  })

  it('does not call onSaved when the create response has no outreachId', async () => {
    mockDraft()
    api.mock('POST /v1/phone-banking/lists', {
      status: 200,
      data: { ...createResponse, outreachId: null },
    })
    const onSaved = vi.fn()
    openFlow(onSaved)
    await advanceToSheets()

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText('Your call sheet is ready')

    expect(onSaved).not.toHaveBeenCalled()
  })

  // ENG-11020: the ?listId= deep link's list, handed over by the hub tile,
  // lands as the who step's selection.
  it('preselects the deep-linked list in the who step', async () => {
    mockDraft()
    mockSavedLists([{ id: 7, name: 'Supporters' }])
    mockListDetail(5)
    render(
      <PhoneBankingFlow
        source="outreach_page"
        open
        onClose={vi.fn()}
        preselectedListId={7}
      />,
    )
    await advanceToWho()

    // The picker trigger reads the selected list's name instead of its
    // "Choose a voter list" placeholder, and the reach count resolves for it.
    expect(await screen.findByText('Supporters')).toBeInTheDocument()
    expect(screen.queryByText('Choose a voter list')).not.toBeInTheDocument()
    expect(
      await screen.findByText(/Reach 5 voters by phone banking/),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('button', { name: /Continue \(5\)/ }),
    ).toBeEnabled()
  })

  // A chat card hands over its saved list and its script: once the list
  // resolves the flow lands on the script, with every step behind it.
  it('lands on the script when the list and the script are both handed over', async () => {
    mockDraft()
    mockSavedLists([{ id: 7, name: 'Supporters' }])
    mockListDetail(5)
    render(
      <PhoneBankingFlow
        source="campaign_manager"
        open
        onClose={vi.fn()}
        preselectedListId={7}
        initialScript="Hi, this is Jane calling about the library."
      />,
    )

    expect(
      (await screen.findAllByText('Write your call script')).length,
    ).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(
      (await screen.findAllByText('Who do you want to reach?')).length,
    ).toBeGreaterThan(0)
    expect(screen.getByText('Supporters')).toBeInTheDocument()
  })

  // A duplicate opens on `custom` with the copied script: going back to the
  // purpose and picking that same card again must keep the words.
  it('keeps a handed-over script when its purpose is picked again', async () => {
    mockDraft()
    mockSavedLists([{ id: 7, name: 'Supporters' }])
    mockListDetail(5)
    render(
      <PhoneBankingFlow
        source="duplicate"
        open
        onClose={vi.fn()}
        preselectedListId={7}
        initialScript="Hi, this is Jane calling about the library."
      />,
    )

    expect(
      (await screen.findAllByText('Write your call script')).length,
    ).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findAllByText('Who do you want to reach?')
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(await screen.findByText('Write my own script'))
    await pickSavedListAndContinue('Supporters')

    await screen.findByRole('textbox', { name: 'Call script' })
    expect(scriptText()).toBe('Hi, this is Jane calling about the library.')
  })

  it('lands on the who step when the script is handed over without a list', async () => {
    mockDraft()
    mockSavedLists([{ id: 7, name: 'Supporters' }])
    render(
      <PhoneBankingFlow
        source="campaign_manager"
        open
        onClose={vi.fn()}
        initialScript="Hi, this is Jane calling about the library."
      />,
    )

    expect(
      (await screen.findAllByText('Who do you want to reach?')).length,
    ).toBeGreaterThan(0)
    expect(await screen.findByText('Choose a voter list')).toBeInTheDocument()
  })

  it('lands on the purpose when nothing is handed over', async () => {
    openFlow()

    expect(
      await screen.findByText('Introduce myself to voters'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Who do you want to reach?')).toBeNull()
  })

  it('ignores a preselected id that matches no saved list', async () => {
    mockDraft()
    mockSavedLists([{ id: 7, name: 'Supporters' }])
    render(
      <PhoneBankingFlow
        source="outreach_page"
        open
        onClose={vi.fn()}
        preselectedListId={999}
      />,
    )
    await advanceToWho()

    // Prove the lists have resolved (the row renders in the picker) before
    // asserting nothing got selected — otherwise the placeholder assertion
    // passes vacuously while the fetch is still in flight.
    await user.click(screen.getByText('Choose a voter list'))
    expect(await screen.findByText('Supporters')).toBeInTheDocument()
    expect(screen.getByText('Choose a voter list')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('does not re-apply a preselected list the candidate backed out of', async () => {
    mockDraft()
    mockSavedLists([{ id: 7, name: 'Supporters' }])
    mockListDetail(5)
    render(
      <PhoneBankingFlow
        source="outreach_page"
        open
        onClose={vi.fn()}
        preselectedListId={7}
      />,
    )
    await advanceToWho()
    expect(
      await screen.findByText(/Reach 5 voters by phone banking/),
    ).toBeInTheDocument()

    // Backing off the who step discards the selection by design; re-entering
    // must not snap the dismissed list back.
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(screen.getByText('Introduce myself to voters'))

    expect(
      (await screen.findAllByText('Who do you want to reach?')).length,
    ).toBeGreaterThan(0)
    expect(screen.getByText('Choose a voter list')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })
})

// ENG-10986: the same flow, config-swapped to Serve's own purpose vocabulary
// and org-scoped endpoints. Nothing here is a new component — only the
// surface prop differs from the suite above.
describe('PhoneBankingFlow with the serve surface', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSavedLists([])
    mockCount()
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
  })

  const mockServeDraft = () => {
    const calls: ServePhoneBankingScriptDraftRequest[] = []
    api.mock('POST /v1/outreach/serve/phone-banking/draft', ({ body }) => {
      calls.push(body)
      return { status: 200, data: { draft: draftFor(body) } }
    })
    return calls
  }

  const openServeFlow = () => {
    const onClose = vi.fn()
    render(
      <PhoneBankingFlow
        source="outreach_page"
        open
        onClose={onClose}
        surface={SERVE_PHONE_BANKING_SURFACE}
      />,
    )
    return { onClose }
  }

  // The panel invite only goes out in the managed panel's texts.
  it('never offers the civic panel invite', async () => {
    panelFlag.enabled = true
    try {
      openServeFlow()
      expect(
        await screen.findByText('Explain a recent decision'),
      ).toBeInTheDocument()
      expect(screen.queryByText('Invite to your civic panel')).toBeNull()
    } finally {
      panelFlag.enabled = false
    }
  })

  it('renders the 6 serve cards and hits the serve routes with serve slugs', async () => {
    const draftCalls = mockServeDraft()
    const createCalls: ServePhoneBankingCreate[] = []
    api.mock('POST /v1/phone-banking/serve/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: createResponse }
    })
    openServeFlow()

    for (const label of [
      'Introduce myself to constituents',
      'Explain a recent decision',
      'Invite constituents to a local event',
      'Ask for community input',
      'Share a resource or service',
      'Write my own script',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }

    mockSavedLists([{ id: 3, name: 'Constituents near downtown' }])
    mockListDetail(10)
    await user.click(screen.getByText('Explain a recent decision'))
    await pickSavedListAndContinue('Constituents near downtown')
    await screen.findAllByText('Write your call script')

    await waitFor(() => expect(draftCalls).toHaveLength(1))
    expect(draftCalls[0]).toMatchObject({
      purpose: 'explain_decision',
      tone: 'warm',
    })

    // Name auto-suggestion fills from the serve record, not the card copy.
    expect(screen.getByLabelText('Name')).toHaveValue('Decision update calls')

    await waitFor(() => expect(scriptText()).not.toBe(''))
    expect(screen.queryByText(/volunteers/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )
    expect(screen.queryByText(/volunteers/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      (await screen.findAllByText('Your call sheet is ready')).length,
    ).toBeGreaterThan(0)
    expect(screen.queryByText(/volunteers/)).toBeNull()
    expect(createCalls).toHaveLength(1)
    expect(createCalls[0]).toMatchObject({
      purpose: 'explain_decision',
      voterFileFilterId: 3,
    })
  })

  // A civic panel short group's call list: the goal, the list and the
  // script are known, so the official reviews the script and creates.
  it('opens a civic panel invite on its script and creates from there', async () => {
    const draftCalls = mockServeDraft()
    const createCalls: ServePhoneBankingCreate[] = []
    api.mock('POST /v1/phone-banking/serve/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: createResponse }
    })
    mockSavedLists([{ id: 3, name: 'Call: People 65 and over' }])
    mockListDetail(130)
    render(
      <PhoneBankingFlow
        source="deep_link"
        open
        onClose={vi.fn()}
        surface={SERVE_PHONE_BANKING_SURFACE}
        preselectedListId={3}
        initialName="Call: People 65 and over"
        civicPanelInvite={{ script: 'You: Would you like to be one of them?' }}
      />,
    )

    expect(
      (await screen.findAllByText('Does this call script sound right?')).length,
    ).toBeGreaterThan(0)
    expect(
      screen.getAllByText(
        "You'll read this on each call. Edit anything you like.",
      ).length,
    ).toBeGreaterThan(0)
    expect(screen.queryByText(/volunteers/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(scriptText()).toBe('You: Would you like to be one of them?')
    expect(screen.getByLabelText('Name')).toHaveValue(
      'Call: People 65 and over',
    )

    const create = screen.getByRole('button', { name: 'Create call list' })
    await waitFor(() => expect(create).toBeEnabled())
    await user.click(create)

    expect(
      (await screen.findAllByText('Your call sheet is ready')).length,
    ).toBeGreaterThan(0)
    expect(draftCalls).toHaveLength(0)
    expect(createCalls[0]).toMatchObject({
      purpose: 'build_citizens_panel',
      voterFileFilterId: 3,
      name: 'Call: People 65 and over',
      script: 'You: Would you like to be one of them?',
      sheetCount: 3,
    })
  })

  it('says so when the civic panel call list is not found', async () => {
    mockServeDraft()
    mockSavedLists([{ id: 3, name: 'Somebody else' }])
    render(
      <PhoneBankingFlow
        source="deep_link"
        open
        onClose={vi.fn()}
        surface={SERVE_PHONE_BANKING_SURFACE}
        preselectedListId={99}
        initialName="Call: People 65 and over"
        civicPanelInvite={{ script: 'You: Hi.' }}
      />,
    )

    expect(
      await screen.findByText(
        "We couldn't find this call list. Close this and try again.",
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Create call list' }),
    ).toBeDisabled()
  })

  it('leaves the name empty with the CTA disabled for the custom purpose', async () => {
    mockServeDraft()
    mockSavedLists([{ id: 3, name: 'Constituents near downtown' }])
    mockListDetail(10)
    openServeFlow()

    await user.click(screen.getByText('Write my own script'))
    await pickSavedListAndContinue('Constituents near downtown')
    await screen.findAllByText('Write your call script')

    expect(screen.getByLabelText('Name')).toHaveValue('')
    typeScript('My own script')
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })
})

describe('PhoneBankingFlow event invite details', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    mockCount()
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [],
    })
    api.mock('GET /v1/contacts/precincts', {
      status: 200,
      data: { options: [], truncated: false },
    })
  })

  const detailsHeading = () =>
    screen.findByRole('heading', {
      level: 3,
      name: 'When and where is the event?',
    })

  it('asks for the details before drafting and sends them with the draft', async () => {
    const draftCalls = mockDraft()
    openFlow()

    await user.click(screen.getByText('Invite voters to a local event'))
    expect(await detailsHeading()).toBeInTheDocument()
    expect(draftCalls).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Date'), {
      target: { value: '2099-05-02' },
    })
    fireEvent.change(screen.getByLabelText('Start time'), {
      target: { value: '10:00' },
    })
    fireEvent.change(screen.getByLabelText('Location'), {
      target: { value: 'Riverside Park pavilion' },
    })
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(draftCalls).toHaveLength(1))
    expect(draftCalls[0]).toMatchObject({
      purpose: 'event_invite',
      event: {
        date: '2099-05-02',
        time: '10:00',
        location: 'Riverside Park pavilion',
      },
    })

    // Back through the details with nothing changed keeps the script.
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(await detailsHeading()).toBeInTheDocument()
    expect(screen.getByLabelText('Location')).toHaveValue(
      'Riverside Park pavilion',
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await pickSavedListAndContinue('Likely Dems')
    await screen.findAllByText('Write your call script')
    expect(draftCalls).toHaveLength(1)
  })

  it('fills the details from the next meeting on Serve', async () => {
    api.mock('GET /v1/meetings', {
      status: 200,
      data: {
        scheduleKnown: true,
        meetings: [
          {
            meetingDate: '2099-06-03',
            meetingTime: '18:00',
            meetingTimezone: 'America/Chicago',
            durationMinutes: 120,
            meetingName: 'City Council meeting',
            location: 'City Hall, 100 Main St',
            hasBriefing: false,
          },
          {
            meetingDate: '2099-05-20',
            meetingTime: '17:30',
            meetingTimezone: 'America/Chicago',
            durationMinutes: 120,
            meetingName: 'Budget workshop',
            location: 'Library annex',
            hasBriefing: true,
          },
          {
            meetingDate: '2001-01-01',
            meetingTime: '09:00',
            meetingTimezone: 'America/Chicago',
            durationMinutes: 60,
            meetingName: 'Old meeting',
            location: 'Nowhere',
            hasBriefing: true,
          },
        ],
      },
    })
    const draftCalls: ServePhoneBankingScriptDraftRequest[] = []
    api.mock('POST /v1/outreach/serve/phone-banking/draft', ({ body }) => {
      draftCalls.push(body)
      return { status: 200, data: { draft: draftFor(body) } }
    })
    render(
      <PhoneBankingFlow
        source="outreach_page"
        open
        onClose={vi.fn()}
        surface={SERVE_PHONE_BANKING_SURFACE}
      />,
    )

    await user.click(screen.getByText('Invite constituents to a local event'))
    expect(await detailsHeading()).toBeInTheDocument()

    await waitFor(() =>
      expect(screen.getByLabelText('Date')).toHaveValue('2099-05-20'),
    )
    expect(screen.getByLabelText('Start time')).toHaveValue('17:30')
    expect(screen.getByLabelText('Location')).toHaveValue('Library annex')
    expect(
      screen.getByText(/We filled in your next Budget workshop/),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(draftCalls).toHaveLength(1))
    expect(draftCalls[0]?.event).toEqual({
      date: '2099-05-20',
      time: '17:30',
      location: 'Library annex',
    })
  })

  it('opens on the details an agent handed in', async () => {
    const draftCalls = mockDraft()
    render(
      <PhoneBankingFlow
        source="outreach_page"
        open
        onClose={vi.fn()}
        initialEvent={{ date: '2099-07-04', location: 'Town square' }}
      />,
    )

    await user.click(screen.getByText('Invite voters to a local event'))
    expect(await detailsHeading()).toBeInTheDocument()
    expect(screen.getByLabelText('Date')).toHaveValue('2099-07-04')
    expect(screen.getByLabelText('Start time')).toHaveValue('')
    // A missing time holds Continue: an invite needs all three.
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Start time'), {
      target: { value: '12:00' },
    })
    expect(screen.getByLabelText('Location')).toHaveValue('Town square')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(draftCalls).toHaveLength(1))
    expect(draftCalls[0]?.event?.time).toBe('12:00')
  })
})

describe('PhoneBankingFlow saved drafts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSavedLists([])
    mockCount()
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [],
    })
    api.mock('GET /v1/contacts/precincts', {
      status: 200,
      data: { options: [], truncated: false },
    })
  })

  const draftDetail = (
    overrides: Partial<OutreachDetail> = {},
  ): OutreachDetail => ({
    id: 61,
    createdAt: new Date('2026-08-11T00:00:00Z'),
    updatedAt: new Date('2026-08-11T00:00:00Z'),
    campaignId: 1,
    outreachType: 'nativePhoneBanking' as const,
    projectId: null,
    name: 'Saturday calls',
    status: 'draft' as const,
    error: null,
    audienceRequest: null,
    script: 'Hi, this is Jane.',
    message: null,
    date: null,
    imageUrl: null,
    voterFileFilterId: 3,
    doorKnockingRouteId: null,
    phoneListId: null,
    identityId: null,
    didState: null,
    didNpaSubset: [],
    title: null,
    textCount: null,
    billableTextCount: null,
    campaignPlanDueDate: null,
    organizationSlug: null,
    archivedAt: null,
    draftState: {
      channel: 'phoneBanking' as const,
      step: 'sheets' as const,
      purpose: 'introduce_myself',
      tone: 'direct' as const,
      script: 'Hi, this is Jane.',
      ownWords: true,
      instructions: '',
      sheetCount: 2,
    },
    ...overrides,
  })

  it('names a write-my-own draft with the day it was started', async () => {
    mockDraft()
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    const creates: unknown[] = []
    api.mock('POST /v1/outreach/drafts', ({ body }) => {
      creates.push(body)
      return { status: 200, data: draftDetail() }
    })
    api.mock('PUT /v1/outreach/drafts/:id', ({ body }) => {
      creates.push(body)
      return { status: 200, data: draftDetail() }
    })
    const onClose = vi.fn()
    render(
      <PhoneBankingFlow
        source="outreach_page"
        open
        onClose={onClose}
        savesDrafts
      />,
    )
    await user.click(screen.getByText('Write my own script'))
    await pickSavedListAndContinue('Likely Dems')
    await screen.findAllByText('Write your call script')
    typeScript('My own script')

    await user.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(creates.at(-1)).toMatchObject({
      name: `Phone banking calls, ${format(new Date(), 'MMM d')}`,
    })
  })

  it('saves a draft leaving the script step and removes it on create', async () => {
    mockDraft()
    const creates: unknown[] = []
    api.mock('POST /v1/outreach/drafts', ({ body }) => {
      creates.push(body)
      return { status: 200, data: draftDetail() }
    })
    const lists: unknown[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      lists.push(body)
      return { status: 200, data: createResponse }
    })
    const onSaved = vi.fn()
    render(
      <PhoneBankingFlow
        source="outreach_page"
        open
        onClose={vi.fn()}
        onSaved={onSaved}
        savesDrafts
      />,
    )
    await advanceToSheets()

    await waitFor(() => expect(creates).toHaveLength(1))
    expect(creates[0]).toMatchObject({
      outreachType: 'nativePhoneBanking',
      voterFileFilterId: 3,
      draftState: { channel: 'phoneBanking', step: 'sheets' },
    })

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText('Your call sheet is ready')

    expect(lists[0]).toMatchObject({ sourceDraftOutreachId: 61 })
    expect(onSaved).toHaveBeenCalledWith(
      createResponse.outreachId,
      createResponse.name,
      61,
    )
  })

  it('reopens a draft on its step with its list and script', async () => {
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    const lists: unknown[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      lists.push(body)
      return { status: 200, data: createResponse }
    })
    render(
      <PhoneBankingFlow
        source="draft"
        open
        onClose={vi.fn()}
        savesDrafts
        resumeDraft={draftDetail()}
      />,
    )

    expect(
      (
        await screen.findAllByText(
          'How many call sheets would you like me to create?',
        )
      ).length,
    ).toBeGreaterThan(0)
    const next = screen.getByRole('button', { name: 'Continue' })
    await waitFor(() => expect(next).toBeEnabled())
    await user.click(next)
    await screen.findAllByText(/call sheets? (is|are) ready/)

    expect(lists[0]).toMatchObject({
      script: 'Hi, this is Jane.',
      sheetCount: 2,
      voterFileFilterId: 3,
      sourceDraftOutreachId: 61,
    })
  })

  it("keeps the draft's list when it saves before the lists load", async () => {
    let releaseLists: () => void = () => undefined
    const listsLoaded = new Promise<void>((resolve) => {
      releaseLists = resolve
    })
    api.mock('GET /v1/voters/voter-file/filters', async () => {
      await listsLoaded
      return { status: 200, data: [{ id: 3, name: 'Likely Dems' }] }
    })
    const updates: unknown[] = []
    api.mock('PUT /v1/outreach/drafts/:id', ({ body }) => {
      updates.push(body)
      return { status: 200, data: draftDetail() }
    })
    const onClose = vi.fn()
    render(
      <PhoneBankingFlow
        source="draft"
        open
        onClose={onClose}
        savesDrafts
        resumeDraft={draftDetail()}
      />,
    )

    await user.click(await screen.findByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(updates[0]).toMatchObject({ voterFileFilterId: 3 })
    releaseLists()
  })

  it("keeps a reopened draft's campaign-plan task on the list it creates", async () => {
    mockSavedLists([{ id: 3, name: 'Likely Dems' }])
    mockListDetail(10)
    const lists: unknown[] = []
    api.mock('POST /v1/phone-banking/lists', ({ body }) => {
      lists.push(body)
      return { status: 200, data: createResponse }
    })
    render(
      <PhoneBankingFlow
        source="draft"
        open
        onClose={vi.fn()}
        savesDrafts
        resumeDraft={draftDetail({ trackerTaskId: 'task-9' })}
      />,
    )

    const next = await screen.findByRole('button', { name: 'Continue' })
    await waitFor(() => expect(next).toBeEnabled())
    await user.click(next)
    await screen.findAllByText(/call sheets? (is|are) ready/)

    expect(lists[0]).toMatchObject({ trackerTaskId: 'task-9' })
  })

  it('asks for a list when the draft lost its own', async () => {
    mockSavedLists([{ id: 4, name: 'Other list' }])
    render(
      <PhoneBankingFlow
        source="draft"
        open
        onClose={vi.fn()}
        savesDrafts
        resumeDraft={draftDetail()}
      />,
    )

    expect(
      (await screen.findAllByText('Who do you want to reach?')).length,
    ).toBeGreaterThan(0)
  })
})
